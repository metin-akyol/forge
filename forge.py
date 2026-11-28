#!/usr/bin/env python3
"""The Forge: web app server + command-line tools.

Runs two ways:
  * Locally (SQLite, standard library only):  python3 forge.py
  * Hosted on Vercel (Postgres/Neon):         api/index.py reuses Handler from this file.
When hosted, every /api call needs a login cookie, except the Claude connector at
/api/mcp/<secret token>.

  python3 forge.py                 start the app on http://127.0.0.1:4242 and open the browser
  python3 forge.py --lan           also reachable from your phone on the same Wi-Fi
  python3 forge.py export FILE     write a JSON export
  python3 forge.py import FILE     replace all data with a JSON export (backs up first)
  python3 forge.py backup          make a backup copy of the database now
  python3 forge.py restore FILE    replace the database with a backup .db file (backs up first)
  python3 forge.py setup-claude    show (or with --write, install) the Claude Desktop connector config
  python3 forge.py where           print where your data lives
"""
import argparse
import datetime as dt
import hashlib
import hmac
import json
import mimetypes
import os
import socket
import sys
import secrets
import threading
import time
import traceback
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import forge_db as F

APP_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(APP_DIR, "public")
COOKIE = "forge_session"
SESSION_DAYS = 180
CLAUDE_CONFIG = os.path.expanduser("~/Library/Application Support/Claude/claude_desktop_config.json")


class ApiError(Exception):
    def __init__(self, msg, code=400):
        super().__init__(msg)
        self.code = code


# ---------------------------------------------------------------- routes

def mcp_config():
    return {"mcpServers": {"forge": {"command": sys.executable,
                                     "args": [os.path.join(APP_DIR, "forge_mcp.py")]}}}


def r_bootstrap(conn, q, body, host=None):
    hosted = F.hosted()
    out = {"settings": F.get_settings(conn), "routines": F.routines(conn),
            "exercises": F.exercises(conn), "foods": F.foods(conn), "saved_meals": F.saved_meals(conn),
            "today": F.today(), "meals": F.MEALS, "nutrients": F.NUTRIENTS,
            "nutrient_labels": F.NUTRIENT_LABELS, "nutrient_units": F.NUTRIENT_UNITS,
            "source_labels": F.SOURCE_LABELS,
            "mode": "hosted" if hosted else "local"}
    if hosted:
        out["mcp_url"] = "https://%s/api/mcp/%s" % (host or "your-site.vercel.app", mcp_token(conn))
    else:
        out["paths"] = {"data_dir": F.data_dir(), "db": F.db_path(), "backups": F.backups_dir(),
                        "app_dir": APP_DIR, "claude_config": CLAUDE_CONFIG}
        out["mcp_config"] = mcp_config()
    return out


# ---------------------------------------------------------------- auth (hosted mode)

def auth_required():
    return F.hosted() or os.environ.get("FORGE_AUTH") == "1"


def meta_get(conn, key):
    r = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return r[0] if r else None


def meta_set(conn, key, value):
    conn.upsert("meta", "key", {"key": key, "value": value})


def _pw_hash(pw, salt_hex):
    return hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), bytes.fromhex(salt_hex), 240000).hex()


def set_password(conn, pw):
    if len(pw or "") < 8:
        raise ApiError("Use at least 8 characters.")
    salt = secrets.token_hex(16)
    meta_set(conn, "auth_salt", salt)
    meta_set(conn, "auth_hash", _pw_hash(pw, salt))
    meta_set(conn, "session_secret", secrets.token_hex(32))  # rotating this signs everyone out


def check_password(conn, pw):
    salt, h = meta_get(conn, "auth_salt"), meta_get(conn, "auth_hash")
    return bool(salt and h and hmac.compare_digest(_pw_hash(pw or "", salt), h))


def make_session(conn):
    exp = str(int(time.time()) + SESSION_DAYS * 86400)
    sig = hmac.new(meta_get(conn, "session_secret").encode(), exp.encode(), hashlib.sha256).hexdigest()
    return exp + "." + sig


def valid_session(conn, value):
    secret = meta_get(conn, "session_secret")
    if not (secret and value and "." in value):
        return False
    exp, sig = value.split(".", 1)
    good = hmac.new(secret.encode(), exp.encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, good) and exp.isdigit() and int(exp) > time.time()


def mcp_token(conn):
    t = meta_get(conn, "mcp_token")
    if not t:
        t = secrets.token_urlsafe(24)
        meta_set(conn, "mcp_token", t)
    return t


def _date(q, key="date"):
    v = (q.get(key) or [None])[0]
    if not v:
        return F.today()
    try:
        dt.date.fromisoformat(v)
    except ValueError:
        raise ApiError("Bad date: %s" % v)
    return v


def _id(parts, i):
    try:
        return int(parts[i])
    except (IndexError, ValueError):
        raise ApiError("Missing or bad id", 404)


def route(method, path, q, body, conn, host=None):
    p = [x for x in path.split("/") if x][1:]  # drop 'api'
    head = p[0] if p else ""

    if method == "GET":
        if head == "bootstrap":
            return r_bootstrap(conn, q, body, host)
        if head == "today":
            F.daily_snapshot(conn)
            return F.today_bundle(conn, _date(q))
        if head == "day":
            return F.day_detail(conn, _date(q))
        if head == "range":
            return list(F.day_summaries(conn, _date(q, "start"), _date(q, "end")).values())
        if head == "streaks":
            return F.streaks(conn)
        if head == "insights":
            return F.insights(conn, _date(q, "end"), int((q.get("days") or ["7"])[0]))
        if head == "exercise_history":
            return F.exercise_history(conn, _id(p, 1))
        if head == "routine_history":
            return F.routine_history(conn, _id(p, 1))
        if head == "measurements":
            return F.measurements(conn, (q.get("kind") or [None])[0])
        if head == "sessions":
            return F.sessions(conn, _date(q, "start"), _date(q, "end"), with_sets=False)
        if head == "session":
            s = F.get_row(conn, "sessions", _id(p, 1))
            if not s:
                raise ApiError("Session not found", 404)
            s["sets"] = F.session_sets(conn, s["id"])
            return s
        if head == "audit":
            return F.audit_entries(conn, int((q.get("limit") or ["200"])[0]))
        if head == "deleted":
            return F.deleted_items(conn)
        if head == "backups":
            return F.list_snapshots(conn) if conn.kind == "pg" else F.list_backups()
        if head == "export":
            return F.export_all(conn)

    if method == "POST":
        if head == "settings":
            return F.set_settings(conn, body)
        if head == "routines":
            if len(p) == 3 and p[2] == "duplicate":
                return {"id": F.duplicate_routine(conn, _id(p, 1))}
            if len(p) == 3 and p[2] == "archive":
                F.update(conn, "routines", _id(p, 1), {"archived": 1})
                return {"ok": True}
            return {"id": F.save_routine(conn, body)}
        if head == "exercises":
            d = dict(body)
            if "track" in d:
                d["track"] = json.dumps(d["track"])
            if d.get("id"):
                F.update(conn, "exercises", int(d["id"]), d)
                return {"id": int(d["id"])}
            if not (d.get("name") or "").strip():
                raise ApiError("An exercise needs a name")
            return {"id": F.insert(conn, "exercises", d)}
        if head == "sessions":
            sub = p[1] if len(p) > 1 else ""
            if sub == "quick":
                return {"id": F.quick_complete(conn, body["routine_id"], body.get("date"),
                                               body.get("duration_min"), body.get("notes"),
                                               body.get("kcal_override"))}
            if sub == "start":
                return {"id": F.start_session(conn, body.get("routine_id"), body.get("date"), body.get("name"))}
            sid = _id(p, 1)
            if len(p) == 3 and p[2] == "finish":
                return F.finish_session(conn, sid, body.get("duration_min"))
            return F.save_session(conn, sid, body)
        if head == "food_entries":
            sub = p[1] if len(p) > 1 else ""
            if sub == "from_food":
                return {"id": F.log_saved_food(conn, body["food_id"], body.get("servings", 1), body["meal"],
                                               body.get("date"), body.get("time"))}
            if sub == "from_meal":
                return {"ids": F.log_saved_meal(conn, body["meal_id"], body.get("servings", 1), body.get("meal"),
                                                body.get("date"), body.get("time"))}
            if sub == "copy_day":
                return {"ids": F.copy_day_food(conn, body["from_date"], body["to_date"], body.get("meal"))}
            if sub == "":
                return {"id": F.log_food(conn, body)}
            eid = _id(p, 1)
            if len(p) == 3 and p[2] == "save_as_food":
                return {"id": F.food_from_entry(conn, eid)}
            d = dict(body)
            for k in F.NUTRIENTS:
                if k in d:
                    d[k] = F._num(d[k])
            F.update(conn, "food_entries", eid, d)
            return {"id": eid}
        if head == "foods":
            d = dict(body)
            for k in F.NUTRIENTS:
                if k in d:
                    d[k] = F._num(d[k])
            if d.get("id"):
                F.update(conn, "foods", int(d["id"]), d)
                return {"id": int(d["id"])}
            if not (d.get("name") or "").strip():
                raise ApiError("A food needs a name")
            return {"id": F.insert(conn, "foods", d)}
        if head == "saved_meals":
            if len(p) > 1 and p[1] == "from_entries":
                return {"id": F.saved_meal_from_entries(conn, body["name"], body["entry_ids"], body.get("meal"))}
            return {"id": F.save_saved_meal(conn, body)}
        if head == "measurements":
            return {"id": F.log_measurement(conn, body["kind"], body["value"], body["unit"], body.get("date"),
                                            body.get("notes"))}
        if head == "restore":
            F.restore_row(conn, p[1], _id(p, 2))
            return {"ok": True}
        if head == "import":
            return F.import_all(conn, body)
        if head == "backup":
            return {"path": F.backup(conn, "manual")}
        if head == "snapshots" and len(p) == 3 and p[2] == "restore":
            return F.restore_snapshot(conn, _id(p, 1))

    if method == "DELETE":
        rid = _id(p, 1)
        if head in ("food_entries", "sessions", "measurements"):
            F.soft_delete(conn, head, rid)
            return {"ok": True}
        if head in ("foods", "saved_meals", "exercises", "routines"):
            F.update(conn, head, rid, {"archived": 1})
            return {"ok": True}

    raise ApiError("Not found: %s %s" % (method, path), 404)


# ---------------------------------------------------------------- HTTP plumbing

class Handler(BaseHTTPRequestHandler):
    server_version = "TheForge/1"

    def log_message(self, fmt, *args):
        if os.environ.get("FORGE_LOG"):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _send(self, code, payload, ctype="application/json", extra=None):
        data = payload if isinstance(payload, bytes) else json.dumps(payload, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def _path(self):
        """Effective /api path (Vercel may hand us the rewritten /api/index?__p=... form)."""
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        path = u.path
        if path.rstrip("/") in ("/api/index", "/api/index.py") and q.get("__p"):
            path = "/api/" + q.pop("__p")[0].lstrip("/")
        return path, q

    def _cookie(self, name):
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return v
        return None

    def _set_cookie(self, value, max_age):
        secure = "; Secure" if (self.headers.get("X-Forwarded-Proto") or "").startswith("https") else ""
        return {"Set-Cookie": "%s=%s; Path=/; Max-Age=%d; HttpOnly; SameSite=Lax%s" % (COOKIE, value, max_age, secure)}

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def _auth_route(self, method, sub, body, conn):
        has_pw = bool(meta_get(conn, "auth_hash"))
        if sub == "" and method == "GET":
            ok = (not auth_required()) or valid_session(conn, self._cookie(COOKIE))
            return 200, {"required": auth_required(), "setup_needed": auth_required() and not has_pw,
                         "authed": ok, "mode": "hosted" if F.hosted() else "local"}, None
        if sub == "setup" and method == "POST":
            if has_pw:
                raise ApiError("A password is already set. Log in instead.", 403)
            set_password(conn, body.get("password"))
            return 200, {"ok": True}, self._set_cookie(make_session(conn), SESSION_DAYS * 86400)
        if sub == "login" and method == "POST":
            if not check_password(conn, body.get("password")):
                time.sleep(1.0)
                raise ApiError("That password doesn't match.", 401)
            return 200, {"ok": True}, self._set_cookie(make_session(conn), SESSION_DAYS * 86400)
        if sub == "logout" and method == "POST":
            return 200, {"ok": True}, self._set_cookie("", 0)
        if not valid_session(conn, self._cookie(COOKIE)):
            raise ApiError("Log in first.", 401)
        if sub == "password" and method == "POST":
            if not check_password(conn, body.get("current")):
                raise ApiError("Current password doesn't match.", 401)
            set_password(conn, body.get("password"))
            return 200, {"ok": True}, self._set_cookie(make_session(conn), SESSION_DAYS * 86400)
        if sub == "rotate_connector" and method == "POST":
            meta_set(conn, "mcp_token", secrets.token_urlsafe(24))
            return 200, {"ok": True}, None
        raise ApiError("Not found", 404)

    def _mcp(self, method, token):
        """Claude connector over HTTPS (MCP 'streamable HTTP', stateless JSON responses)."""
        import forge_mcp
        if method != "POST":
            return self._send(405, {"error": "Use POST"}, extra={"Allow": "POST"})
        with F.db() as conn:
            good = meta_get(conn, "mcp_token")
        if not (good and token and hmac.compare_digest(token, good)):
            return self._send(404, {"error": "Not found"})
        try:
            msg = self._body()
        except ValueError:
            return self._send(400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}})
        if isinstance(msg, list):
            out = [r for r in (forge_mcp.handle(m) for m in msg) if r is not None]
        else:
            out = forge_mcp.handle(msg)
        if not out:
            self.send_response(202)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        return self._send(200, out)

    def _api(self, method):
        path, q = self._path()
        parts = [x for x in path.split("/") if x]
        if len(parts) >= 2 and parts[1] == "mcp":
            return self._mcp(method, parts[2] if len(parts) > 2 else None)
        if method in ("POST", "PUT"):
            try:
                body = self._body()
            except ValueError:
                return self._send(400, {"error": "Body is not valid JSON"})
        else:
            body = {}
        try:
            extra = None
            with F.db() as conn:
                if len(parts) >= 2 and parts[1] == "auth":
                    code, res, extra = self._auth_route(method, parts[2] if len(parts) > 2 else "", body, conn)
                elif path.rstrip("/") == "/api/health":
                    res = {"ok": True, "db": conn.kind, "schema": F.schema_version(conn)}
                else:
                    if auth_required() and not valid_session(conn, self._cookie(COOKIE)):
                        raise ApiError("Log in first.", 401)
                    res = route(method, path, q, body, conn, self.headers.get("X-Forwarded-Host") or self.headers.get("Host"))
            if path == "/api/export":
                extra = {"Content-Disposition": 'attachment; filename="forge-export-%s.json"' % F.today()}
            self._send(200, res, extra=extra)
        except ApiError as e:
            self._send(e.code, {"error": str(e)})
        except (ValueError, KeyError) as e:
            self._send(400, {"error": str(e).strip("'\"")})
        except Exception as e:  # pragma: no cover
            traceback.print_exc()
            self._send(500, {"error": "Server error: %s" % e})

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path.startswith("/api/"):
            return self._api("GET")
        rel = u.path.lstrip("/") or "index.html"
        full = os.path.normpath(os.path.join(STATIC_DIR, rel))
        if not full.startswith(STATIC_DIR) or not os.path.isfile(full):
            full = os.path.join(STATIC_DIR, "index.html")
        with open(full, "rb") as fh:
            data = fh.read()
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        self._send(200, data, ctype)

    def do_POST(self):
        self._api("POST")

    def do_DELETE(self):
        self._api("DELETE")

    def do_PUT(self):
        self._api("PUT")


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


def serve(args):
    with F.db():
        pass  # create / migrate before serving
    b = F.daily_backup()
    host = "0.0.0.0" if args.lan else "127.0.0.1"
    httpd = ThreadingHTTPServer((host, args.port), Handler)
    url = "http://127.0.0.1:%d" % args.port
    print("The Forge is running at %s" % url)
    if args.lan:
        ip = lan_ip()
        print("On your phone (same Wi-Fi): http://%s:%d" % (ip or "<this-mac's-ip>", args.port))
        print("Note: anyone on this Wi-Fi network can open it while it runs.")
    print("Data: %s" % F.db_path())
    if b:
        print("Daily backup: %s" % b)
    print("Press Ctrl+C to stop.")
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


def setup_claude(args):
    cfg = mcp_config()
    if not args.write:
        print("Add this to %s (merge into any existing \"mcpServers\"):\n" % CLAUDE_CONFIG)
        print(json.dumps(cfg, indent=2))
        print("\nOr run:  python3 forge.py setup-claude --write   (backs up the existing file first)")
        print("For Claude Code:  claude mcp add forge -- %s %s" % (sys.executable,
                                                                   os.path.join(APP_DIR, "forge_mcp.py")))
        return
    existing = {}
    if os.path.exists(CLAUDE_CONFIG):
        with open(CLAUDE_CONFIG) as fh:
            raw = fh.read()
        existing = json.loads(raw) if raw.strip() else {}
        bak = CLAUDE_CONFIG + ".bak-" + dt.datetime.now().strftime("%Y%m%d-%H%M%S")
        with open(bak, "w") as fh:
            fh.write(raw)
        print("Backed up existing config to %s" % bak)
    else:
        os.makedirs(os.path.dirname(CLAUDE_CONFIG), exist_ok=True)
    existing.setdefault("mcpServers", {})["forge"] = cfg["mcpServers"]["forge"]
    with open(CLAUDE_CONFIG, "w") as fh:
        json.dump(existing, fh, indent=2)
    print("Wrote the 'forge' connector to %s. Quit and reopen Claude Desktop to load it." % CLAUDE_CONFIG)


def main():
    ap = argparse.ArgumentParser(description="The Forge")
    ap.add_argument("--port", type=int, default=4242)
    ap.add_argument("--lan", action="store_true", help="listen on your local network too")
    ap.add_argument("--no-browser", action="store_true")
    sub = ap.add_subparsers(dest="cmd")
    e = sub.add_parser("export")
    e.add_argument("file")
    i = sub.add_parser("import")
    i.add_argument("file")
    sub.add_parser("backup")
    r = sub.add_parser("restore")
    r.add_argument("file")
    sc = sub.add_parser("setup-claude")
    sc.add_argument("--write", action="store_true")
    sub.add_parser("where")
    args = ap.parse_args()

    if args.cmd == "export":
        with F.db() as conn:
            data = F.export_all(conn)
        with open(args.file, "w") as fh:
            json.dump(data, fh, indent=1, default=str)
        print("Exported to %s" % args.file)
    elif args.cmd == "import":
        with open(args.file) as fh:
            data = json.load(fh)
        with F.db() as conn:
            res = F.import_all(conn, data)
        print("Imported. Previous data backed up to %s" % res["backup"])
    elif args.cmd == "backup":
        with F.db() as conn:
            print("Backup written: %s" % F.backup(conn, "manual"))
    elif args.cmd == "restore":
        print("Restored. Previous data backed up to %s" % F.restore_db_file(args.file))
    elif args.cmd == "setup-claude":
        setup_claude(args)
    elif args.cmd == "where":
        print("Database: %s\nBackups:  %s" % (F.db_path(), F.backups_dir()))
    else:
        serve(args)


if __name__ == "__main__":
    main()
