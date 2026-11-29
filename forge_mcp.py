#!/usr/bin/env python3
"""The Forge: Claude connector (MCP server over stdio). Python 3.9+ standard library only.

Claude Desktop starts this process itself (see README). It reads and writes the
same database as the web app, so you don't need the web app running to log by chat.
Protocol: newline-delimited JSON-RPC 2.0 on stdin/stdout (Model Context Protocol).
"""
import json
import sys
import traceback

import forge_db as F

SERVER_INFO = {"name": "the-forge", "version": "1.0.0"}
DEFAULT_PROTOCOL = "2025-06-18"

NUTRIENT_PROPS = {
    "kcal": {"type": ["number", "null"], "description": "Calories for this entry as eaten (not per 100 g)."},
    "protein_g": {"type": ["number", "null"]},
    "carbs_g": {"type": ["number", "null"]},
    "fat_g": {"type": ["number", "null"]},
    "fiber_g": {"type": ["number", "null"]},
    "sugar_g": {"type": ["number", "null"]},
    "sodium_mg": {"type": ["number", "null"]},
}
ITEM_SCHEMA = {
    "type": "object",
    "properties": dict({
        "name": {"type": "string", "description": "What was eaten, e.g. 'Chicken curry with rice'."},
        "meal": {"type": "string", "enum": F.MEALS},
        "portion": {"type": "string", "description": "Portion as described, e.g. '2 plates (~3 cups)'."},
        "date": {"type": "string", "description": "YYYY-MM-DD; defaults to today."},
        "time": {"type": "string", "description": "HH:MM, optional."},
        "source": {"type": "string", "enum": ["claude", "label", "manual"],
                   "description": "'claude' for your estimate; 'label' if the user read numbers off a label; "
                                  "'manual' if the user dictated exact numbers."},
        "confidence": {"type": "string", "enum": ["low", "medium", "high"]},
        "assumptions": {"type": "string",
                        "description": "Short note on portion/recipe assumptions behind the estimate."},
        "notes": {"type": "string"},
    }, **NUTRIENT_PROPS),
    "required": ["name", "meal"],
}

TOOLS = [
    {"name": "get_today",
     "description": "Today's (or a given date's) plan and status: planned workouts and which are done, food logged "
                    "with totals vs goals, pending notes, streaks, units, and the user's plate calibration note. "
                    "Call this first when the user asks how they're doing or before logging food.",
     "inputSchema": {"type": "object", "properties": {"date": {"type": "string"}}}},
    {"name": "log_food",
     "description": "Log one or more food/drink entries. Split a meal into its main components, one item each. "
                    "Use null (never 0) for any nutrient you can't reasonably estimate. Set source='claude' for "
                    "your estimates and include assumptions. Log directly, then tell the user what you logged "
                    "in a compact table with the day's new totals.",
     "inputSchema": {"type": "object", "properties": {"items": {"type": "array", "items": ITEM_SCHEMA}},
                     "required": ["items"]}},
    {"name": "find_saved",
     "description": "Search the user's saved foods and saved meals (e.g. 'shake', 'breakfast'). Prefer these "
                    "over fresh estimates when the user mentions something they eat regularly.",
     "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}}},
    {"name": "log_saved",
     "description": "Log a saved food or saved meal by id (from find_saved), optionally scaled by servings.",
     "inputSchema": {"type": "object", "properties": {
         "kind": {"type": "string", "enum": ["food", "meal"]}, "id": {"type": "integer"},
         "servings": {"type": "number"}, "meal": {"type": "string", "enum": F.MEALS},
         "date": {"type": "string"}, "time": {"type": "string"}}, "required": ["kind", "id"]}},
    {"name": "save_food",
     "description": "Save a reusable food (per one serving) for one-tap logging later. Only when the user asks, "
                    "or offer it when they say they eat something often.",
     "inputSchema": {"type": "object", "properties": dict({
         "name": {"type": "string"}, "serving": {"type": "string"},
         "source": {"type": "string", "enum": ["claude", "label", "manual"]},
         "source_note": {"type": "string"}}, **NUTRIENT_PROPS), "required": ["name", "serving"]}},
    {"name": "list_food",
     "description": "List logged food entries (with ids) for a date or date range.",
     "inputSchema": {"type": "object", "properties": {"start": {"type": "string"}, "end": {"type": "string"}}}},
    {"name": "update_food_entry",
     "description": "Correct a logged food entry by id. Only pass the fields that change. The change is recorded "
                    "in the app's change log.",
     "inputSchema": {"type": "object", "properties": dict({
         "id": {"type": "integer"}, "name": {"type": "string"}, "meal": {"type": "string", "enum": F.MEALS},
         "portion": {"type": "string"}, "date": {"type": "string"}, "time": {"type": "string"},
         "assumptions": {"type": "string"}, "confidence": {"type": "string"},
         "source": {"type": "string", "enum": F.FOOD_SOURCES}}, **NUTRIENT_PROPS), "required": ["id"]}},
    {"name": "delete_food_entry",
     "description": "Delete a food entry by id (it can be restored in the app under Settings → Recently deleted).",
     "inputSchema": {"type": "object", "properties": {"id": {"type": "integer"}}, "required": ["id"]}},
    {"name": "list_pending",
     "description": "Pending food notes the user jotted in the app without nutrition numbers.",
     "inputSchema": {"type": "object", "properties": {"days": {"type": "integer",
                                                                "description": "Look back this many days (default 14)."}}}},
    {"name": "resolve_pending",
     "description": "Turn a pending note into real entries: estimate its items and pass them here. The note is "
                    "replaced by the items (same date/meal unless given).",
     "inputSchema": {"type": "object", "properties": {"pending_id": {"type": "integer"},
                                                      "items": {"type": "array", "items": ITEM_SCHEMA}},
                     "required": ["pending_id", "items"]}},
    {"name": "list_routines",
     "description": "The user's workout routines with ids, weekly schedule (0=Mon..6=Sun) and default minutes.",
     "inputSchema": {"type": "object", "properties": {}}},
    {"name": "log_workout",
     "description": "Mark a routine as done (e.g. 'did Insanity and abs'). Uses the routine's default duration "
                    "unless duration_min is given. kcal_override only if the user has a number from a device.",
     "inputSchema": {"type": "object", "properties": {
         "routine": {"type": "string", "description": "Routine name or id."},
         "date": {"type": "string"}, "duration_min": {"type": "number"}, "notes": {"type": "string"},
         "kcal_override": {"type": "number"}}, "required": ["routine"]}},
    {"name": "delete_workout",
     "description": "Delete a logged workout session by id (restorable in the app).",
     "inputSchema": {"type": "object", "properties": {"id": {"type": "integer"}}, "required": ["id"]}},
    {"name": "log_measurement",
     "description": "Log bodyweight (unit lb or kg) or another measurement such as waist (in or cm).",
     "inputSchema": {"type": "object", "properties": {
         "kind": {"type": "string", "description": "'bodyweight', 'waist', or another name."},
         "value": {"type": "number"}, "unit": {"type": "string"}, "date": {"type": "string"},
         "notes": {"type": "string"}}, "required": ["kind", "value", "unit"]}},
    {"name": "get_history",
     "description": "Per-day summaries (workouts planned/done, minutes, food totals) for a date range, plus "
                    "descriptive insights. Use for 'how was my week' questions.",
     "inputSchema": {"type": "object", "properties": {"start": {"type": "string"}, "end": {"type": "string"}},
                     "required": ["start", "end"]}},
]


def instructions():
    with F.db() as conn:
        s = F.get_settings(conn)
    plate = s.get("plate_note") or "(none set; the user can add one in Settings → Claude logging)"
    return (
        "The Forge is the user's private fitness and nutrition log. Tools here read and write it.\n"
        "Food logging: when the user describes something they ate, check find_saved for regulars first; "
        "otherwise estimate each component and call log_food directly (no need to ask first), then show a "
        "compact table of what you logged plus the day's totals. Mark estimates source='claude' with honest "
        "confidence and a short assumptions note. Use null for unknown nutrients, never 0. Don't invent label "
        "data. If a portion is genuinely unclear and would change the estimate a lot, log your best estimate "
        "with confidence 'low' and say what would sharpen it.\n"
        "Plates: the user often eats several plates at dinner. Their plate calibration note: %s\n"
        "Workouts: 'did Insanity' etc. maps to log_workout with the routine name.\n"
        "Tone: descriptive and non-judgmental. No medical advice or diagnoses. Totals only reflect what was "
        "logged; say so when the day looks incomplete." % plate)


def _today_payload(conn, date=None):
    b = F.today_bundle(conn, date)
    s = F.get_settings(conn)
    day = b["day"]
    return {
        "date": b["date"],
        "workouts_planned": day["summary"]["planned_names"],
        "workouts_done": [{"id": x["id"], "name": x["name"], "minutes": x["duration_min"]}
                          for x in day["sessions"] if x["status"] == "done"],
        "full_forge_day": day["summary"]["status"] == "full",
        "food": [{"id": e["id"], "meal": e["meal"], "name": e["name"], "portion": e["portion"], "kcal": e["kcal"],
                  "protein_g": e["protein_g"], "source": e["source"], "status": e["status"]} for e in day["food"]],
        "totals": day["totals"]["totals"], "unknown_counts": day["totals"]["unknown"],
        "pending_notes": day["totals"]["pending"],
        "goals": {k: v for k, v in day["goals"].items() if v},
        "energy": dict(day["energy"], note="Estimates. burned = baseline (Mifflin-St Jeor x daily-life factor, "
                       "no workout) + MET-based workout burn; net = eaten - burned. baseline is null until "
                       "sex, height and age are set in Settings."),
        "streaks": {k: {"current": v["current"], "best": v["best"], "rule": v["rule"]}
                    for k, v in b["streaks"].items() if k != "milestones"},
        "units": {"weight": s["weight_unit"], "distance": s["distance_unit"]},
        "plate_note": s.get("plate_note") or None,
    }


def _match_routine(conn, ref):
    rs = F.routines(conn)
    if isinstance(ref, int) or (isinstance(ref, str) and ref.isdigit()):
        for r in rs:
            if r["id"] == int(ref):
                return r
    ref_l = str(ref).strip().lower()
    for r in rs:
        if r["name"].lower() == ref_l:
            return r
    hits = [r for r in rs if ref_l in r["name"].lower() or r["name"].lower() in ref_l]
    if len(hits) == 1:
        return hits[0]
    raise ValueError("No single routine matches %r. Routines: %s" % (ref, ", ".join(r["name"] for r in rs)))


def call_tool(name, a):
    with F.db() as conn:
        if name == "get_today":
            return _today_payload(conn, a.get("date"))
        if name == "log_food":
            ids = []
            for it in a.get("items") or []:
                it = dict(it)
                it.setdefault("source", "claude")
                ids.append(F.log_food(conn, it, "claude"))
            dates = sorted(set(F.get_row(conn, "food_entries", i)["date"] for i in ids)) or [F.today()]
            return {"logged_ids": ids, "day_totals": {d: F.food_totals(F.food_entries(conn, d)) for d in dates}}
        if name == "find_saved":
            q = (a.get("query") or "").lower()
            fs = [f for f in F.foods(conn) if q in f["name"].lower()]
            ms = [m for m in F.saved_meals(conn) if q in m["name"].lower() or
                  any(q in i["food_name"].lower() for i in m["items"])]
            return {"foods": [{k: f[k] for k in ["id", "name", "serving", "source"] + F.NUTRIENTS} for f in fs],
                    "meals": [{"id": m["id"], "name": m["name"], "meal": m["meal"], "totals": m["totals"],
                               "items": ["%s × %s" % (i["servings"], i["food_name"]) for i in m["items"]]}
                              for m in ms]}
        if name == "log_saved":
            if a["kind"] == "food":
                ids = [F.log_saved_food(conn, a["id"], a.get("servings", 1), a.get("meal") or "snack",
                                        a.get("date"), a.get("time"), "claude")]
            else:
                ids = F.log_saved_meal(conn, a["id"], a.get("servings", 1), a.get("meal"), a.get("date"),
                                       a.get("time"), "claude")
            d = F.get_row(conn, "food_entries", ids[0])["date"]
            return {"logged_ids": ids, "day_totals": F.food_totals(F.food_entries(conn, d))}
        if name == "save_food":
            d = dict(a)
            d.setdefault("source", "claude")
            d["favorite"] = 1
            for k in F.NUTRIENTS:
                d[k] = F._num(d.get(k))
            return {"food_id": F.insert(conn, "foods", d, "claude")}
        if name == "list_food":
            st = a.get("start") or F.today()
            return F.food_entries(conn, st, a.get("end") or st)
        if name == "update_food_entry":
            d = dict(a)
            eid = int(d.pop("id"))
            for k in F.NUTRIENTS:
                if k in d:
                    d[k] = F._num(d[k])
            return F.update(conn, "food_entries", eid, d, "claude")
        if name == "delete_food_entry":
            F.soft_delete(conn, "food_entries", int(a["id"]), "claude")
            return {"deleted": int(a["id"])}
        if name == "list_pending":
            import datetime as dt
            start = (dt.date.today() - dt.timedelta(days=int(a.get("days") or 14))).isoformat()
            return [e for e in F.food_entries(conn, start, F.today()) if e["status"] == "pending"]
        if name == "resolve_pending":
            items = []
            for it in a["items"]:
                it = dict(it)
                it.setdefault("source", "claude")
                items.append(it)
            return {"logged_ids": F.resolve_pending(conn, a["pending_id"], items, "claude")}
        if name == "list_routines":
            return [{"id": r["id"], "name": r["name"], "days": r["days"], "minutes": r["minutes"]}
                    for r in F.routines(conn)]
        if name == "log_workout":
            r = _match_routine(conn, a["routine"])
            sid = F.quick_complete(conn, r["id"], a.get("date"), a.get("duration_min"), a.get("notes"),
                                   a.get("kcal_override"), "claude")
            return {"session_id": sid, "routine": r["name"], "today": _today_payload(conn, a.get("date"))}
        if name == "delete_workout":
            F.soft_delete(conn, "sessions", int(a["id"]), "claude")
            return {"deleted": int(a["id"])}
        if name == "log_measurement":
            return {"id": F.log_measurement(conn, a["kind"], a["value"], a["unit"], a.get("date"),
                                            a.get("notes"), "claude")}
        if name == "get_history":
            sums = F.day_summaries(conn, a["start"], a["end"])
            days = [{"date": d["date"], "status": d["status"], "planned": d["planned_names"],
                     "minutes": d["minutes"], "food_totals": d["food"]["totals"],
                     "food_entries": d["food"]["entries"], "pending": d["food"]["pending"]}
                    for d in sums.values()]
            import datetime as dt
            n = (dt.date.fromisoformat(a["end"]) - dt.date.fromisoformat(a["start"])).days + 1
            return {"days": days, "insights": F.insights(conn, a["end"], n)}
    raise ValueError("Unknown tool: %s" % name)


def handle(msg):
    mid = msg.get("id")
    method = msg.get("method")
    params = msg.get("params") or {}
    if method == "initialize":
        return {"jsonrpc": "2.0", "id": mid, "result": {
            "protocolVersion": params.get("protocolVersion") or DEFAULT_PROTOCOL,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": SERVER_INFO, "instructions": instructions()}}
    if method in ("notifications/initialized", "notifications/cancelled") or mid is None:
        return None
    if method == "ping":
        return {"jsonrpc": "2.0", "id": mid, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}}
    if method == "tools/call":
        try:
            res = call_tool(params.get("name"), params.get("arguments") or {})
            text = json.dumps(res, default=str, ensure_ascii=False)
            return {"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": text}],
                                                            "isError": False}}
        except Exception as e:
            traceback.print_exc(file=sys.stderr)
            return {"jsonrpc": "2.0", "id": mid, "result": {
                "content": [{"type": "text", "text": "Error: %s" % e}], "isError": True}}
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "Method not found: %s" % method}}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            out = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}
        else:
            out = handle(msg)
        if out is not None:
            sys.stdout.write(json.dumps(out, default=str) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
