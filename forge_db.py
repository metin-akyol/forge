"""The Forge: data layer shared by the web app (forge.py), the hosted API
(api/index.py) and the Claude connector (forge_mcp.py).

Storage backends:
  * Hosted: Postgres (Neon) when DATABASE_URL / POSTGRES_URL is set. Needs pg8000.
  * Local:  one SQLite file (default ~/ForgeData/forge.db, override with FORGE_DATA_DIR).
The same SQL runs on both through a small adapter (`?` placeholders, dict-like rows).
Canonical units in the database are kg, km, cm and minutes; the UI converts.
"""
import contextlib
import datetime as dt
import glob
import json
import os
import sqlite3

SCHEMA_VERSION = 2
EXPORT_FORMAT = "the-forge-export"
EXPORT_VERSION = 1

NUTRIENTS = ["kcal", "protein_g", "carbs_g", "fat_g", "fiber_g", "sugar_g", "sodium_mg"]
NUTRIENT_LABELS = {
    "kcal": "Calories", "protein_g": "Protein", "carbs_g": "Carbs", "fat_g": "Fat",
    "fiber_g": "Fiber", "sugar_g": "Sugar", "sodium_mg": "Sodium",
}
NUTRIENT_UNITS = {"kcal": "kcal", "protein_g": "g", "carbs_g": "g", "fat_g": "g",
                  "fiber_g": "g", "sugar_g": "g", "sodium_mg": "mg"}
MEALS = ["breakfast", "lunch", "dinner", "snack", "drink"]
FOOD_SOURCES = ["label", "manual", "estimate", "claude"]
SOURCE_LABELS = {"label": "From label", "manual": "You entered",
                 "estimate": "Generic estimate", "claude": "Claude estimate"}

KG_PER_LB = 0.45359237
KM_PER_MI = 1.609344

DEFAULT_QUOTES = [
    "Show up. The fire does the rest.",
    "Small reps, stacked daily, become strength.",
    "You don't need a perfect day. You need today's session.",
    "Heat, hammer, repeat.",
    "Consistency is the quiet kind of intensity.",
    "Rest is part of the forge, not a break from it.",
    "Log it honestly. Progress needs real numbers.",
    "Strong is built one ordinary day at a time.",
    "Finish the set in front of you.",
    "Today's effort is tomorrow's baseline.",
]

DEFAULT_SETTINGS = {
    "onboarded": False,
    "start_date": None,
    "weight_unit": "lb",
    "distance_unit": "mi",
    "goals": {k: {"mode": "off", "target": None} for k in NUTRIENTS},
    "goal_streak": None,          # nutrient key whose goal defines the "Goal day" streak
    "rest_days_count": False,     # False: rest days neither extend nor break the Forge streak
    "logging_min_entries": 1,     # entries needed for a day to count as "logged"
    "quotes_enabled": True,
    "quotes": DEFAULT_QUOTES,
    "plate_note": "",
    "rest_timer_sec": 60,
    "timezone": None,             # IANA name, filled in from the browser; used for "today" on the server
    # Body profile for the baseline (non-workout) burn estimate. Nothing is assumed: the
    # baseline stays unknown until sex, height and age are set.
    "profile": {"sex": None, "height_cm": None, "age": None, "activity": 1.2},
}

TABLES = {
    "settings": ["key", "value"],
    "exercises": ["id", "name", "kind", "track", "notes", "archived", "created_at", "updated_at"],
    "routines": ["id", "name", "kind", "color", "minutes", "met", "days", "notes", "position",
                 "archived", "created_at", "updated_at"],
    "routine_items": ["id", "routine_id", "exercise_id", "position", "sets", "reps", "weight_kg",
                      "duration_min", "distance_km", "notes"],
    "foods": ["id", "name", "serving"] + NUTRIENTS + ["source", "source_note", "favorite",
                                                      "archived", "created_at", "updated_at"],
    "saved_meals": ["id", "name", "meal", "favorite", "archived", "created_at", "updated_at"],
    "saved_meal_items": ["id", "saved_meal_id", "food_id", "servings"],
    "sessions": ["id", "date", "routine_id", "name", "status", "started_at", "ended_at",
                 "duration_min", "kcal_override", "met", "notes", "source", "created_at",
                 "updated_at", "deleted_at"],
    "session_sets": ["id", "session_id", "exercise_id", "position", "reps", "weight_kg",
                     "duration_min", "distance_km", "rest_sec", "done", "notes"],
    "food_entries": ["id", "date", "time", "meal", "name", "portion", "servings"] + NUTRIENTS +
                    ["source", "confidence", "assumptions", "notes", "status", "food_id",
                     "saved_meal_id", "created_at", "updated_at", "deleted_at"],
    "measurements": ["id", "date", "kind", "value", "unit", "notes", "created_at", "updated_at",
                     "deleted_at"],
    "day_plans": ["date", "routine_ids"],
    "snapshots": ["id", "ts", "reason", "data"],
    "audit_log": ["id", "ts", "actor", "tbl", "row_id", "action", "before", "after"],
}
# Insert order that respects foreign keys (used by import).
TABLE_ORDER = ["settings", "exercises", "routines", "routine_items", "foods", "saved_meals",
               "saved_meal_items", "sessions", "session_sets", "food_entries", "measurements",
               "day_plans", "audit_log"]

SCHEMA_V1 = """
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE exercises(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'strength',
  track TEXT NOT NULL DEFAULT '["reps","weight"]', notes TEXT,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT, updated_at TEXT);
CREATE TABLE routines(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT, color TEXT, minutes REAL, met REAL,
  days TEXT NOT NULL DEFAULT '[]', notes TEXT, position INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT, updated_at TEXT);
CREATE TABLE routine_items(
  id INTEGER PRIMARY KEY, routine_id INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id), position INTEGER NOT NULL DEFAULT 0,
  sets INTEGER, reps INTEGER, weight_kg REAL, duration_min REAL, distance_km REAL, notes TEXT);
CREATE TABLE foods(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, serving TEXT,
  kcal REAL, protein_g REAL, carbs_g REAL, fat_g REAL, fiber_g REAL, sugar_g REAL, sodium_mg REAL,
  source TEXT NOT NULL DEFAULT 'manual', source_note TEXT, favorite INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT, updated_at TEXT);
CREATE TABLE saved_meals(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, meal TEXT, favorite INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT, updated_at TEXT);
CREATE TABLE saved_meal_items(
  id INTEGER PRIMARY KEY,
  saved_meal_id INTEGER NOT NULL REFERENCES saved_meals(id) ON DELETE CASCADE,
  food_id INTEGER NOT NULL REFERENCES foods(id), servings REAL NOT NULL DEFAULT 1);
CREATE TABLE sessions(
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, routine_id INTEGER REFERENCES routines(id),
  name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'done', started_at TEXT, ended_at TEXT,
  duration_min REAL, kcal_override REAL, met REAL, notes TEXT, source TEXT DEFAULT 'app',
  created_at TEXT, updated_at TEXT, deleted_at TEXT);
CREATE INDEX sessions_date ON sessions(date);
CREATE TABLE session_sets(
  id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id), position INTEGER NOT NULL DEFAULT 0,
  reps INTEGER, weight_kg REAL, duration_min REAL, distance_km REAL, rest_sec INTEGER,
  done INTEGER NOT NULL DEFAULT 0, notes TEXT);
CREATE TABLE food_entries(
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, time TEXT, meal TEXT NOT NULL, name TEXT NOT NULL,
  portion TEXT, servings REAL,
  kcal REAL, protein_g REAL, carbs_g REAL, fat_g REAL, fiber_g REAL, sugar_g REAL, sodium_mg REAL,
  source TEXT NOT NULL DEFAULT 'manual', confidence TEXT, assumptions TEXT, notes TEXT,
  status TEXT NOT NULL DEFAULT 'logged', food_id INTEGER, saved_meal_id INTEGER,
  created_at TEXT, updated_at TEXT, deleted_at TEXT);
CREATE INDEX food_entries_date ON food_entries(date);
CREATE TABLE measurements(
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, kind TEXT NOT NULL, value REAL NOT NULL,
  unit TEXT NOT NULL, notes TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
CREATE TABLE day_plans(date TEXT PRIMARY KEY, routine_ids TEXT NOT NULL);
CREATE TABLE audit_log(
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, actor TEXT NOT NULL, tbl TEXT NOT NULL,
  row_id INTEGER, action TEXT NOT NULL, before TEXT, after TEXT);
"""

SCHEMA_V2 = """
CREATE TABLE snapshots(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, reason TEXT NOT NULL, data TEXT NOT NULL);
"""

# Each migration takes a connection and brings the schema from version N-1 to N.
MIGRATIONS = {1: lambda conn: conn.executescript(SCHEMA_V1),
              2: lambda conn: conn.executescript(SCHEMA_V2)}


# ---------------------------------------------------------------- paths & connection

def data_dir():
    d = os.environ.get("FORGE_DATA_DIR") or os.path.join(os.path.expanduser("~"), "ForgeData")
    os.makedirs(os.path.join(d, "backups"), exist_ok=True)
    return d


def db_path():
    return os.path.join(data_dir(), "forge.db")


def backups_dir():
    return os.path.join(data_dir(), "backups")


def pg_url():
    return (os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL")
            or os.environ.get("NEON_DATABASE_URL") or "").strip()


def hosted():
    return bool(pg_url())


class Row(dict):
    """A dict that also allows row[0]-style access, like sqlite3.Row."""
    def __getitem__(self, k):
        if isinstance(k, int):
            return list(self.values())[k]
        return dict.__getitem__(self, k)


class _Cursor:
    def __init__(self, cur, lastrowid=None):
        self._cur = cur
        self.lastrowid = lastrowid
        self._cols = [d[0] for d in cur.description] if cur.description else None

    def _row(self, t):
        return None if t is None else Row(zip(self._cols, t))

    def fetchone(self):
        return self._row(self._cur.fetchone()) if self._cols else None

    def fetchall(self):
        return [self._row(t) for t in self._cur.fetchall()] if self._cols else []

    def __iter__(self):
        return iter(self.fetchall())


class Conn:
    """Uniform connection: `?` placeholders and Row results on SQLite and Postgres."""
    def __init__(self, raw, kind):
        self.raw, self.kind = raw, kind

    def execute(self, sql, params=()):
        params = [int(p) if isinstance(p, bool) or (isinstance(p, float) and p.is_integer()) else p
                  for p in params]
        cur = self.raw.cursor()
        if self.kind == "pg":
            sql = sql.replace("%", "%%").replace("?", "%s")
        cur.execute(sql, params)
        return _Cursor(cur, getattr(cur, "lastrowid", None))

    def executescript(self, script):
        if self.kind == "pg":
            script = (script.replace("INTEGER PRIMARY KEY", "SERIAL PRIMARY KEY")
                      .replace(" REAL", " DOUBLE PRECISION").replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ")
                      .replace("CREATE INDEX ", "CREATE INDEX IF NOT EXISTS ")
                      .replace("IF NOT EXISTS IF NOT EXISTS", "IF NOT EXISTS"))
            for stmt in [x.strip() for x in script.split(";")]:
                if stmt:
                    self.raw.cursor().execute(stmt)
        else:
            self.raw.executescript(script)

    def upsert(self, tbl, keycol, data):
        keys = list(data)
        sets = ",".join("%s=excluded.%s" % (k, k) for k in keys if k != keycol)
        self.execute("INSERT INTO %s(%s) VALUES(%s) ON CONFLICT(%s) DO UPDATE SET %s" % (
            tbl, ",".join(keys), ",".join("?" * len(keys)), keycol, sets), [data[k] for k in keys])

    def table_exists(self, name):
        if self.kind == "pg":
            q = "SELECT count(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name=?"
        else:
            q = "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?"
        return self.execute(q, (name,)).fetchone()[0] > 0

    def commit(self):
        self.raw.commit()

    def rollback(self):
        self.raw.rollback()

    def close(self):
        self.raw.close()


def _pg_connect():
    import ssl
    import urllib.parse
    import pg8000.dbapi
    u = urllib.parse.urlparse(pg_url())
    q = urllib.parse.parse_qs(u.query)
    ssl_ctx = None
    if (q.get("sslmode") or ["require"])[0] != "disable":
        ssl_ctx = ssl.create_default_context()
    raw = pg8000.dbapi.connect(user=urllib.parse.unquote(u.username or ""),
                               password=urllib.parse.unquote(u.password or ""),
                               host=u.hostname, port=u.port or 5432,
                               database=(u.path or "/").lstrip("/") or "postgres",
                               ssl_context=ssl_ctx, timeout=20)
    return Conn(raw, "pg")


def connect(path=None):
    if path is None and hosted():
        return _pg_connect()
    raw = sqlite3.connect(path or db_path(), timeout=10)
    raw.execute("PRAGMA foreign_keys = ON")
    raw.execute("PRAGMA busy_timeout = 10000")
    raw.execute("PRAGMA journal_mode = WAL")
    conn = Conn(raw, "sqlite")
    return conn


_TZ = {"name": None}


@contextlib.contextmanager
def db():
    """Open, migrate if needed, yield a connection, commit (or roll back on error)."""
    conn = connect()
    try:
        ensure_schema(conn)
        r = conn.execute("SELECT value FROM settings WHERE key='timezone'").fetchone()
        _TZ["name"] = json.loads(r[0]) if r else None
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _now_dt():
    name = _TZ["name"] or os.environ.get("FORGE_TZ")
    if name:
        try:
            from zoneinfo import ZoneInfo
            return dt.datetime.now(ZoneInfo(name)).replace(tzinfo=None)
        except Exception:
            pass
    return dt.datetime.now()


def now():
    return _now_dt().isoformat(timespec="seconds")


def today():
    return _now_dt().date().isoformat()


def schema_version(conn):
    if not conn.table_exists("meta"):
        return 0
    r = conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
    return int(r[0]) if r else 0


def ensure_schema(conn):
    v = schema_version(conn)
    if v == SCHEMA_VERSION:
        return
    if v > SCHEMA_VERSION:
        raise RuntimeError("This database was written by a newer version of The Forge "
                           "(schema %d > %d). Update the app; nothing was changed." % (v, SCHEMA_VERSION))
    fresh = v == 0 and not conn.table_exists("settings")
    if not fresh:
        backup(conn, "pre-migration-v%d" % v)
    for target in range(v + 1, SCHEMA_VERSION + 1):
        MIGRATIONS[target](conn)
        if conn.kind == "pg":
            conn.execute("CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)")
        conn.upsert("meta", "key", {"key": "schema_version", "value": str(target)})
    if fresh:
        seed(conn)
    conn.commit()


# ---------------------------------------------------------------- backups

def snapshot(conn, reason, keep_daily=30):
    """Hosted backups: a full export stored as JSON inside the database."""
    conn.execute("INSERT INTO snapshots(ts, reason, data) VALUES(?,?,?)",
                 (now(), reason, json.dumps(export_all(conn), default=str)))
    if reason == "daily":
        old = conn.execute("SELECT id FROM snapshots WHERE reason='daily' ORDER BY id DESC").fetchall()[keep_daily:]
        for r in old:
            conn.execute("DELETE FROM snapshots WHERE id=?", (r[0],))
    return "snapshot"


def daily_snapshot(conn):
    if conn.kind != "pg":
        return None
    r = conn.execute("SELECT count(*) FROM snapshots WHERE reason='daily' AND ts LIKE ?", (today() + "%",)).fetchone()
    if r[0]:
        return None
    return snapshot(conn, "daily")


def list_snapshots(conn):
    return [dict(r) for r in conn.execute(
        "SELECT id, ts, reason, length(data) AS bytes FROM snapshots ORDER BY id DESC LIMIT 60")]


def restore_snapshot(conn, sid):
    r = conn.execute("SELECT data FROM snapshots WHERE id=?", (sid,)).fetchone()
    if not r:
        raise KeyError("snapshot not found")
    return import_all(conn, json.loads(r[0]))


def backup(conn, reason="manual"):
    if conn.kind == "pg":
        return snapshot(conn, reason)
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    path = os.path.join(backups_dir(), "forge-%s-%s.db" % (stamp, reason))
    dest = sqlite3.connect(path)
    with dest:
        conn.raw.backup(dest)
    dest.close()
    return path


def daily_backup(keep=30):
    """One automatic backup per calendar day; keeps the newest `keep` daily files."""
    pattern = os.path.join(backups_dir(), "forge-%s-*-daily.db" % dt.date.today().strftime("%Y%m%d"))
    if glob.glob(pattern):
        return None
    if hosted() or not os.path.exists(db_path()):
        return None
    conn = connect()
    try:
        path = backup(conn, "daily")
    finally:
        conn.close()
    dailies = sorted(glob.glob(os.path.join(backups_dir(), "forge-*-daily.db")))
    for old in dailies[:-keep]:
        os.remove(old)
    return path


def list_backups():
    out = []
    for p in sorted(glob.glob(os.path.join(backups_dir(), "forge-*.db")), reverse=True):
        out.append({"file": os.path.basename(p), "path": p, "bytes": os.path.getsize(p)})
    return out


def restore_db_file(src):
    """Replace the live database with a backup .db file (the live one is backed up first)."""
    test = sqlite3.connect(src)
    try:
        test.execute("SELECT count(*) FROM settings").fetchone()
    finally:
        test.close()
    conn = connect()
    try:
        safety = backup(conn, "pre-restore")
        srcconn = sqlite3.connect(src)
        srcconn.backup(conn.raw)
        srcconn.close()
    finally:
        conn.close()
    return safety


# ---------------------------------------------------------------- generic row helpers

def _dict(r):
    return dict(r) if r is not None else None


def get_row(conn, tbl, rid):
    return _dict(conn.execute("SELECT * FROM %s WHERE id=?" % tbl, (rid,)).fetchone())


def audit(conn, actor, tbl, rid, action, before=None, after=None):
    conn.execute("INSERT INTO audit_log(ts, actor, tbl, row_id, action, before, after) VALUES(?,?,?,?,?,?,?)",
                 (now(), actor, tbl, rid, action,
                  json.dumps(before) if before is not None else None,
                  json.dumps(after) if after is not None else None))


def _clean(tbl, data):
    cols = set(TABLES[tbl]) - {"id", "created_at", "updated_at"}
    return {k: v for k, v in data.items() if k in cols}


def insert(conn, tbl, data, actor="app", log=True):
    data = _clean(tbl, data)
    if "created_at" in TABLES[tbl]:
        data["created_at"] = data["updated_at"] = now()
    keys = list(data.keys())
    sql = "INSERT INTO %s(%s) VALUES(%s)" % (tbl, ",".join(keys), ",".join("?" * len(keys)))
    if conn.kind == "pg":
        rid = conn.execute(sql + " RETURNING id", [data[k] for k in keys]).fetchone()[0]
    else:
        rid = conn.execute(sql, [data[k] for k in keys]).lastrowid
    if log:
        audit(conn, actor, tbl, rid, "create", None, get_row(conn, tbl, rid))
    return rid


def update(conn, tbl, rid, data, actor="app", log=True):
    before = get_row(conn, tbl, rid)
    if before is None:
        raise KeyError("%s %s not found" % (tbl, rid))
    data = _clean(tbl, data)
    if not data:
        return before
    if "updated_at" in TABLES[tbl]:
        data["updated_at"] = now()
    conn.execute("UPDATE %s SET %s WHERE id=?" % (tbl, ",".join("%s=?" % k for k in data)),
                 list(data.values()) + [rid])
    after = get_row(conn, tbl, rid)
    if log:
        changed = {k: [before.get(k), after.get(k)] for k in data if before.get(k) != after.get(k) and k != "updated_at"}
        if changed:
            audit(conn, actor, tbl, rid, "update", before, after)
    return after


def soft_delete(conn, tbl, rid, actor="app"):
    before = get_row(conn, tbl, rid)
    if before is None:
        raise KeyError("%s %s not found" % (tbl, rid))
    conn.execute("UPDATE %s SET deleted_at=? WHERE id=?" % tbl, (now(), rid))
    audit(conn, actor, tbl, rid, "delete", before, None)


def restore_row(conn, tbl, rid, actor="app"):
    if tbl not in TABLES or "deleted_at" not in TABLES[tbl]:
        raise ValueError("%s rows can't be restored" % tbl)
    conn.execute("UPDATE %s SET deleted_at=NULL WHERE id=?" % tbl, (rid,))
    audit(conn, actor, tbl, rid, "restore", None, get_row(conn, tbl, rid))


# ---------------------------------------------------------------- settings

def get_settings(conn):
    s = json.loads(json.dumps(DEFAULT_SETTINGS))
    for r in conn.execute("SELECT key, value FROM settings"):
        s[r["key"]] = json.loads(r["value"])
    # Fill any nutrients added to defaults later.
    for k in NUTRIENTS:
        s["goals"].setdefault(k, {"mode": "off", "target": None})
    return s


def setting(conn, key):
    return get_settings(conn).get(key)


def set_settings(conn, values, actor="app"):
    before = get_settings(conn)
    for k, v in values.items():
        if k not in DEFAULT_SETTINGS:
            raise ValueError("Unknown setting: %s" % k)
        conn.upsert("settings", "key", {"key": k, "value": json.dumps(v)})
    changed = {k: v for k, v in values.items() if before.get(k) != v}
    if changed:
        audit(conn, actor, "settings", None, "update", {k: before.get(k) for k in changed}, changed)
    return get_settings(conn)


# ---------------------------------------------------------------- seed data

def seed(conn):
    """First-run content: your routines and the two breakfast items you described.
    Food numbers are generic approximations (source='estimate'), not label values."""
    log = False
    ex = {}
    for name, kind, track, notes in [
        ("Insanity session", "cardio", ["duration"], "Which video you did can go in the notes."),
        ("Bicep curl", "strength", ["reps", "weight"], None),
        ("Glute workout", "strength", ["duration"], None),
        ("Ab workout", "core", ["duration"], None),
    ]:
        ex[name] = insert(conn, "exercises", {"name": name, "kind": kind, "track": json.dumps(track),
                                              "notes": notes}, log=log)
    # Weekdays: 0 = Monday ... 6 = Sunday.
    # MET values are approximate category values (worth verifying against the
    # Compendium of Physical Activities); they are only used for burn estimates.
    routines = [
        ("Insanity", "cardio", "#ff6b2c", 40, 8.0, [0, 1, 2, 3, 4, 5],
         [("Insanity session", {"duration_min": 40})]),
        ("Abs", "core", "#ffc14d", 10, 3.8, [0, 1, 2, 3, 4, 5],
         [("Ab workout", {"duration_min": 10})]),
        ("Biceps", "strength", "#e8473f", 15, 3.5, [0, 2, 4],
         [("Bicep curl", {"sets": 3, "reps": 12})]),
        ("Glutes", "strength", "#c0398f", 10, 5.0, [1, 3, 5],
         [("Glute workout", {"duration_min": 10})]),
    ]
    for pos, (name, kind, color, minutes, met, days, items) in enumerate(routines):
        rid = insert(conn, "routines", {"name": name, "kind": kind, "color": color, "minutes": minutes,
                                        "met": met, "days": json.dumps(days), "position": pos}, log=log)
        for ipos, (exname, target) in enumerate(items):
            d = {"routine_id": rid, "exercise_id": ex[exname], "position": ipos}
            d.update(target)
            insert(conn, "routine_items", d, log=log)

    note = ("Generic approximate values written when The Forge was set up (based on typical "
            "USDA-style figures for an average-sized item). Not from your labels; edit to match.")
    foods = {}
    for name, serving, n in [
        ("Tomato", "1 medium (~120 g)", [22, 1.1, 4.8, 0.2, 1.5, 3.2, 6]),
        ("Avocado", "1 medium (~150 g flesh)", [240, 3.0, 12.8, 22.0, 10.0, 1.0, 10]),
        ("Jalapeño", "1 pepper (~14 g)", [4, 0.1, 0.9, 0.1, 0.4, 0.6, 0]),
        ("Banana", "1 medium (~118 g)", [105, 1.3, 27.0, 0.4, 3.1, 14.4, 1]),
        ("Milk, 2%", "1 cup (240 ml)", [122, 8.1, 11.7, 4.8, 0, 12.3, 115]),
        ("Peanut butter", "1 tbsp (16 g)", [94, 3.6, 3.1, 8.1, 1.0, 1.5, 73]),
        ("Protein powder", "1 scoop", [120, 24.0, 3.0, 1.5, None, None, None]),
    ]:
        d = {"name": name, "serving": serving, "source": "estimate", "favorite": 0,
             "source_note": note if name != "Protein powder" else
             "Placeholder for a typical whey scoop. Brands vary a lot; copy your label's numbers in."}
        d.update(dict(zip(NUTRIENTS, n)))
        foods[name] = insert(conn, "foods", d, log=log)
    for mname, meal, items in [
        ("Avocado & tomato breakfast", "breakfast", [("Tomato", 1), ("Avocado", 1), ("Jalapeño", 1)]),
        ("Protein shake", "breakfast", [("Protein powder", 1), ("Milk, 2%", 1), ("Banana", 3),
                                        ("Peanut butter", 1)]),
    ]:
        mid = insert(conn, "saved_meals", {"name": mname, "meal": meal, "favorite": 1}, log=log)
        for fname, servings in items:
            insert(conn, "saved_meal_items", {"saved_meal_id": mid, "food_id": foods[fname],
                                              "servings": servings}, log=log)


# ---------------------------------------------------------------- catalog (routines, exercises, foods)

def routines(conn, include_archived=False):
    q = "SELECT * FROM routines %s ORDER BY position, id" % ("" if include_archived else "WHERE archived=0")
    out = []
    for r in conn.execute(q):
        d = dict(r)
        d["days"] = json.loads(d["days"] or "[]")
        d["items"] = [dict(i) for i in conn.execute(
            "SELECT ri.*, e.name AS exercise_name, e.track AS track, e.kind AS exercise_kind "
            "FROM routine_items ri JOIN exercises e ON e.id=ri.exercise_id "
            "WHERE routine_id=? ORDER BY position, ri.id", (d["id"],))]
        for i in d["items"]:
            i["track"] = json.loads(i["track"])
        out.append(d)
    return out


def exercises(conn, include_archived=False):
    q = "SELECT * FROM exercises %s ORDER BY lower(name)" % ("" if include_archived else "WHERE archived=0")
    out = []
    for r in conn.execute(q):
        d = dict(r)
        d["track"] = json.loads(d["track"])
        out.append(d)
    return out


def save_routine(conn, data, actor="app"):
    """Create or update a routine with its items (items are replaced as a whole)."""
    fields = {k: data.get(k) for k in ["name", "kind", "color", "minutes", "met", "notes", "position"] if k in data}
    if "days" in data:
        fields["days"] = json.dumps(sorted(set(int(x) for x in data["days"])))
    if not (fields.get("name") or data.get("id")):
        raise ValueError("A routine needs a name")
    if data.get("id"):
        rid = int(data["id"])
        update(conn, "routines", rid, fields, actor)
    else:
        if "position" not in fields:
            fields["position"] = (conn.execute("SELECT coalesce(max(position),0)+1 FROM routines").fetchone()[0])
        rid = insert(conn, "routines", fields, actor)
    if "items" in data:
        conn.execute("DELETE FROM routine_items WHERE routine_id=?", (rid,))
        for pos, it in enumerate(data["items"] or []):
            insert(conn, "routine_items", {
                "routine_id": rid, "exercise_id": int(it["exercise_id"]), "position": pos,
                "sets": _int(it.get("sets")), "reps": _int(it.get("reps")), "weight_kg": it.get("weight_kg"),
                "duration_min": it.get("duration_min"), "distance_km": it.get("distance_km"),
                "notes": it.get("notes")}, actor, log=False)
    return rid


def duplicate_routine(conn, rid, actor="app"):
    src = [r for r in routines(conn, True) if r["id"] == rid]
    if not src:
        raise KeyError("routine not found")
    r = src[0]
    return save_routine(conn, {"name": r["name"] + " (copy)", "kind": r["kind"], "color": r["color"],
                               "minutes": r["minutes"], "met": r["met"], "notes": r["notes"], "days": [],
                               "items": r["items"]}, actor)


def foods(conn, include_archived=False):
    q = "SELECT * FROM foods %s ORDER BY favorite DESC, lower(name)" % (
        "" if include_archived else "WHERE archived=0")
    return [dict(r) for r in conn.execute(q)]


def saved_meals(conn, include_archived=False):
    q = "SELECT * FROM saved_meals %s ORDER BY favorite DESC, lower(name)" % (
        "" if include_archived else "WHERE archived=0")
    out = []
    for r in conn.execute(q):
        d = dict(r)
        d["items"] = [dict(i) for i in conn.execute(
            "SELECT smi.*, f.name AS food_name, f.serving AS serving FROM saved_meal_items smi "
            "JOIN foods f ON f.id=smi.food_id WHERE saved_meal_id=? ORDER BY smi.id", (d["id"],))]
        tot, unknown = _sum_items(conn, d["items"])
        d["totals"], d["unknown"] = tot, unknown
        out.append(d)
    return out


def _sum_items(conn, items):
    tot = {k: 0.0 for k in NUTRIENTS}
    unknown = {k: 0 for k in NUTRIENTS}
    for it in items:
        f = get_row(conn, "foods", it["food_id"])
        for k in NUTRIENTS:
            if f[k] is None:
                unknown[k] += 1
            else:
                tot[k] += f[k] * (it["servings"] or 1)
    return tot, unknown


def save_saved_meal(conn, data, actor="app"):
    fields = {k: data[k] for k in ["name", "meal", "favorite"] if k in data}
    if data.get("id"):
        mid = int(data["id"])
        update(conn, "saved_meals", mid, fields, actor)
    else:
        if not fields.get("name"):
            raise ValueError("A saved meal needs a name")
        mid = insert(conn, "saved_meals", fields, actor)
    if "items" in data:
        conn.execute("DELETE FROM saved_meal_items WHERE saved_meal_id=?", (mid,))
        for it in data["items"]:
            insert(conn, "saved_meal_items", {"saved_meal_id": mid, "food_id": int(it["food_id"]),
                                              "servings": float(it.get("servings") or 1)}, actor, log=False)
    return mid


def food_from_entry(conn, entry_id, actor="app"):
    """Save a logged entry as a reusable food (one serving = what was logged)."""
    e = get_row(conn, "food_entries", entry_id)
    if e is None:
        raise KeyError("food entry not found")
    d = {"name": e["name"], "serving": e["portion"] or "1 serving", "favorite": 1,
         "source": e["source"], "source_note": e["assumptions"]}
    for k in NUTRIENTS:
        d[k] = e[k]
    fid = insert(conn, "foods", d, actor)
    update(conn, "food_entries", entry_id, {"food_id": fid}, actor, log=False)
    return fid


def saved_meal_from_entries(conn, name, entry_ids, meal=None, actor="app"):
    items = []
    for eid in entry_ids:
        e = get_row(conn, "food_entries", int(eid))
        if e is None:
            raise KeyError("food entry %s not found" % eid)
        fid = e["food_id"] or food_from_entry(conn, e["id"], actor)
        items.append({"food_id": fid, "servings": 1})
        meal = meal or e["meal"]
    return save_saved_meal(conn, {"name": name, "meal": meal, "favorite": 1, "items": items}, actor)


# ---------------------------------------------------------------- food logging

def _num(v):
    if v is None or v == "" or v == "?":
        return None
    return float(v)


def _int(v):
    v = _num(v)
    return None if v is None else int(round(v))


def log_food(conn, entry, actor="app"):
    e = dict(entry)
    e.setdefault("date", today())
    if not e.get("meal") or e["meal"] not in MEALS:
        raise ValueError("meal must be one of %s" % ", ".join(MEALS))
    if not (e.get("name") or "").strip():
        raise ValueError("Each food entry needs a name")
    if e.get("source", "manual") not in FOOD_SOURCES:
        raise ValueError("source must be one of %s" % ", ".join(FOOD_SOURCES))
    for k in NUTRIENTS:
        e[k] = _num(e.get(k))
        if e[k] is not None and e[k] < 0:
            raise ValueError("%s can't be negative" % k)
    e.setdefault("status", "logged")
    return insert(conn, "food_entries", e, actor)


def log_saved_food(conn, food_id, servings=1, meal="snack", date=None, time=None, actor="app"):
    f = get_row(conn, "foods", int(food_id))
    if f is None:
        raise KeyError("food not found")
    servings = float(servings or 1)
    e = {"date": date or today(), "time": time, "meal": meal, "name": f["name"],
         "portion": ("%s × %s" % (_fmt(servings), f["serving"])) if f["serving"] else None,
         "servings": servings, "source": f["source"], "food_id": f["id"],
         "assumptions": f["source_note"]}
    for k in NUTRIENTS:
        e[k] = None if f[k] is None else round(f[k] * servings, 2)
    return log_food(conn, e, actor)


def log_saved_meal(conn, meal_id, servings=1, meal=None, date=None, time=None, actor="app"):
    m = [x for x in saved_meals(conn, True) if x["id"] == int(meal_id)]
    if not m:
        raise KeyError("saved meal not found")
    m = m[0]
    ids = []
    for it in m["items"]:
        eid = log_saved_food(conn, it["food_id"], (it["servings"] or 1) * float(servings or 1),
                             meal or m["meal"] or "snack", date, time, actor)
        update(conn, "food_entries", eid, {"saved_meal_id": m["id"], "notes": "Part of “%s”" % m["name"]},
               actor, log=False)
        ids.append(eid)
    return ids


def copy_day_food(conn, from_date, to_date, meal=None, actor="app"):
    q = "SELECT * FROM food_entries WHERE date=? AND deleted_at IS NULL AND status='logged'"
    args = [from_date]
    if meal:
        q += " AND meal=?"
        args.append(meal)
    ids = []
    for r in conn.execute(q, args).fetchall():
        d = dict(r)
        for k in ["id", "created_at", "updated_at", "deleted_at"]:
            d.pop(k, None)
        d["date"] = to_date
        ids.append(insert(conn, "food_entries", d, actor))
    return ids


def resolve_pending(conn, pending_id, items, actor="claude"):
    p = get_row(conn, "food_entries", int(pending_id))
    if p is None or p["status"] != "pending" or p["deleted_at"]:
        raise ValueError("No open pending note with id %s" % pending_id)
    ids = []
    for it in items:
        d = {"date": p["date"], "time": p["time"], "meal": p["meal"]}
        d.update(it)
        d.setdefault("notes", "From note: %s" % p["name"])
        ids.append(log_food(conn, d, actor))
    update(conn, "food_entries", p["id"], {"status": "resolved", "deleted_at": now()}, actor)
    return ids


def food_entries(conn, start, end=None, include_pending=True):
    end = end or start
    q = ("SELECT * FROM food_entries WHERE date BETWEEN ? AND ? AND deleted_at IS NULL "
         "AND status IN (%s) ORDER BY date, coalesce(time,'99'), id" % (
             "'logged','pending'" if include_pending else "'logged'"))
    return [dict(r) for r in conn.execute(q, (start, end))]


def food_totals(entries):
    logged = [e for e in entries if e["status"] == "logged"]
    tot = {k: 0.0 for k in NUTRIENTS}
    unknown = {k: 0 for k in NUTRIENTS}
    by_meal = {}
    by_source = {}
    for e in logged:
        for k in NUTRIENTS:
            if e[k] is None:
                unknown[k] += 1
            else:
                tot[k] += e[k]
        if e["kcal"] is not None:
            by_meal[e["meal"]] = by_meal.get(e["meal"], 0) + e["kcal"]
            by_source[e["source"]] = by_source.get(e["source"], 0) + e["kcal"]
    return {"totals": {k: round(v, 1) for k, v in tot.items()}, "unknown": unknown,
            "entries": len(logged), "pending": len(entries) - len(logged),
            "kcal_by_meal": by_meal, "kcal_by_source": by_source}


def goal_status(goals, totals):
    """Per nutrient: None (no goal), or a dict describing progress. Purely arithmetic."""
    out = {}
    for k in NUTRIENTS:
        g = goals.get(k) or {}
        if g.get("mode") in ("min", "max") and g.get("target"):
            val = totals["totals"][k]
            met = val >= g["target"] if g["mode"] == "min" else val <= g["target"]
            out[k] = {"mode": g["mode"], "target": g["target"], "value": val, "met": met,
                      "incomplete": totals["unknown"][k] > 0 or totals["pending"] > 0}
        else:
            out[k] = None
    return out


# ---------------------------------------------------------------- workouts

def latest_bodyweight_kg(conn, date):
    r = conn.execute("SELECT value FROM measurements WHERE kind='bodyweight' AND deleted_at IS NULL "
                     "AND date<=? ORDER BY date DESC, id DESC LIMIT 1", (date,)).fetchone()
    if r is None:
        r = conn.execute("SELECT value FROM measurements WHERE kind='bodyweight' AND deleted_at IS NULL "
                         "ORDER BY date, id LIMIT 1").fetchone()
    return r[0] if r else None


def session_burn(conn, s, routine_met=None, bw=None):
    """Estimated kcal: your override if set, else MET × bodyweight(kg) × hours. None if unknown."""
    if s.get("kcal_override") is not None:
        return {"kcal": s["kcal_override"], "basis": "entered"}
    met = s.get("met") or routine_met
    bw = bw if bw is not None else latest_bodyweight_kg(conn, s["date"])
    if not (met and bw and s.get("duration_min")):
        return {"kcal": None, "basis": "unknown"}
    return {"kcal": round(met * bw * s["duration_min"] / 60.0), "basis": "estimate"}


def sessions(conn, start, end=None, with_sets=True):
    end = end or start
    rmet = {r["id"]: r["met"] for r in conn.execute("SELECT id, met FROM routines")}
    out = []
    for r in conn.execute("SELECT * FROM sessions WHERE date BETWEEN ? AND ? AND deleted_at IS NULL "
                          "ORDER BY date, coalesce(started_at, created_at), id", (start, end)):
        s = dict(r)
        s["burn"] = session_burn(conn, s, rmet.get(s["routine_id"]))
        if with_sets:
            s["sets"] = session_sets(conn, s["id"])
        out.append(s)
    return out


def session_sets(conn, sid):
    rows = conn.execute("SELECT ss.*, e.name AS exercise_name, e.track AS track FROM session_sets ss "
                        "JOIN exercises e ON e.id=ss.exercise_id WHERE session_id=? ORDER BY position, ss.id",
                        (sid,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["track"] = json.loads(d["track"])
        out.append(d)
    return out


def _routine(conn, rid):
    rs = [r for r in routines(conn, True) if r["id"] == int(rid)]
    if not rs:
        raise KeyError("routine not found")
    return rs[0]


def quick_complete(conn, routine_id, date=None, duration_min=None, notes=None, kcal_override=None,
                   actor="app"):
    """One-tap 'Done': records the routine as completed at its default duration."""
    r = _routine(conn, routine_id)
    return insert(conn, "sessions", {
        "date": date or today(), "routine_id": r["id"], "name": r["name"], "status": "done",
        "duration_min": float(duration_min) if duration_min not in (None, "") else r["minutes"],
        "met": r["met"], "notes": notes, "kcal_override": _num(kcal_override),
        "ended_at": now(), "source": actor}, actor)


def _last_sets_for(conn, exercise_id, before_session=None):
    r = conn.execute("SELECT ss.session_id FROM session_sets ss JOIN sessions s ON s.id=ss.session_id "
                     "WHERE ss.exercise_id=? AND s.deleted_at IS NULL AND s.status='done' AND ss.done=1 "
                     "%s ORDER BY s.date DESC, s.id DESC LIMIT 1" % (
                         "AND s.id<>%d" % before_session if before_session else ""),
                     (exercise_id,)).fetchone()
    if not r:
        return []
    return [dict(x) for x in conn.execute("SELECT * FROM session_sets WHERE session_id=? AND exercise_id=? "
                                          "AND done=1 ORDER BY position, id", (r[0], exercise_id))]


def start_session(conn, routine_id=None, date=None, name=None, actor="app"):
    """Start a live session; sets are pre-filled from your last session (else the routine targets)."""
    r = _routine(conn, routine_id) if routine_id else None
    sid = insert(conn, "sessions", {
        "date": date or today(), "routine_id": r["id"] if r else None,
        "name": name or (r["name"] if r else "Workout"), "status": "in_progress",
        "started_at": now(), "met": r["met"] if r else None, "source": actor}, actor)
    pos = 0
    for it in (r["items"] if r else []):
        last = _last_sets_for(conn, it["exercise_id"])
        if last:
            rows = [{"reps": x["reps"], "weight_kg": x["weight_kg"], "duration_min": x["duration_min"],
                     "distance_km": x["distance_km"]} for x in last]
        else:
            n = it["sets"] or 1
            rows = [{"reps": it["reps"], "weight_kg": it["weight_kg"], "duration_min": it["duration_min"],
                     "distance_km": it["distance_km"]} for _ in range(n)]
        for row in rows:
            row.update({"session_id": sid, "exercise_id": it["exercise_id"], "position": pos, "done": 0})
            insert(conn, "session_sets", row, actor, log=False)
            pos += 1
    return sid


def save_session(conn, sid, data, actor="app"):
    """Update session fields and (optionally) replace its sets."""
    fields = {k: data[k] for k in ["date", "name", "status", "duration_min", "kcal_override", "notes",
                                   "started_at", "ended_at", "routine_id", "met"] if k in data}
    for k in ["duration_min", "kcal_override", "met"]:
        if k in fields:
            fields[k] = _num(fields[k])
    update(conn, "sessions", sid, fields, actor)
    if "sets" in data:
        before = session_sets(conn, sid)
        conn.execute("DELETE FROM session_sets WHERE session_id=?", (sid,))
        for pos, st in enumerate(data["sets"]):
            insert(conn, "session_sets", {
                "session_id": sid, "exercise_id": int(st["exercise_id"]), "position": pos,
                "reps": _int(st.get("reps")), "weight_kg": _num(st.get("weight_kg")),
                "duration_min": _num(st.get("duration_min")), "distance_km": _num(st.get("distance_km")),
                "rest_sec": _int(st.get("rest_sec")), "done": 1 if st.get("done") else 0,
                "notes": st.get("notes")}, actor, log=False)
        after = session_sets(conn, sid)
        if json.dumps(before, default=str) != json.dumps(after, default=str):
            audit(conn, actor, "session_sets", sid, "update", before, after)
    return get_row(conn, "sessions", sid)


def finish_session(conn, sid, duration_min=None, actor="app"):
    s = get_row(conn, "sessions", sid)
    if s is None:
        raise KeyError("session not found")
    if duration_min in (None, ""):
        if s["started_at"]:
            elapsed = (dt.datetime.now() - dt.datetime.fromisoformat(s["started_at"])).total_seconds() / 60
            duration_min = round(max(elapsed, 1), 1)
    return save_session(conn, sid, {"status": "done", "ended_at": now(),
                                    "duration_min": duration_min}, actor)


def exercise_history(conn, exercise_id):
    out = []
    for s in conn.execute(
            "SELECT DISTINCT s.id, s.date, s.name FROM sessions s JOIN session_sets ss ON ss.session_id=s.id "
            "WHERE ss.exercise_id=? AND s.deleted_at IS NULL AND s.status='done' ORDER BY s.date, s.id",
            (exercise_id,)):
        sets = [dict(x) for x in conn.execute(
            "SELECT * FROM session_sets WHERE session_id=? AND exercise_id=? AND done=1", (s["id"], exercise_id))]
        if not sets:
            continue
        reps = [x["reps"] for x in sets if x["reps"] is not None]
        wts = [x["weight_kg"] for x in sets if x["weight_kg"] is not None]
        vol = sum((x["reps"] or 0) * (x["weight_kg"] or 0) for x in sets)
        out.append({"session_id": s["id"], "date": s["date"], "sets": len(sets),
                    "total_reps": sum(reps) if reps else None,
                    "max_weight_kg": max(wts) if wts else None,
                    "volume_kg": vol if wts and reps else None,
                    "duration_min": sum(x["duration_min"] or 0 for x in sets) or None,
                    "distance_km": sum(x["distance_km"] or 0 for x in sets) or None})
    return out


def routine_history(conn, routine_id):
    return [dict(r) for r in conn.execute(
        "SELECT id, date, duration_min, notes FROM sessions WHERE routine_id=? AND deleted_at IS NULL "
        "AND status='done' ORDER BY date, id", (routine_id,))]


# ---------------------------------------------------------------- measurements

def log_measurement(conn, kind, value, unit, date=None, notes=None, actor="app"):
    """Bodyweight is stored in kg; waist etc. in cm; anything else as given."""
    value = float(value)
    unit = (unit or "").lower()
    if kind == "bodyweight":
        if unit in ("lb", "lbs"):
            value, unit = value * KG_PER_LB, "kg"
        elif unit != "kg":
            raise ValueError("bodyweight unit must be lb or kg")
    elif unit in ("in", "inch", "inches"):
        value, unit = value * 2.54, "cm"
    return insert(conn, "measurements", {"date": date or today(), "kind": kind, "value": round(value, 3),
                                         "unit": unit, "notes": notes}, actor)


def measurements(conn, kind=None):
    q = "SELECT * FROM measurements WHERE deleted_at IS NULL %s ORDER BY date, id" % (
        "AND kind=?" if kind else "")
    return [dict(r) for r in conn.execute(q, (kind,) if kind else ())]


# ---------------------------------------------------------------- plan, day summaries, streaks

def _dates(start, end):
    d, e = dt.date.fromisoformat(start), dt.date.fromisoformat(end)
    while d <= e:
        yield d.isoformat()
        d += dt.timedelta(days=1)


def start_date(conn):
    s = setting(conn, "start_date")
    if s:
        return s
    r = conn.execute("SELECT min(d) FROM (SELECT min(date) d FROM sessions UNION SELECT min(date) FROM "
                     "food_entries) AS x").fetchone()[0]
    return r or today()


def planned_routines(conn, date, active=None, start=None):
    """Routine ids planned for a date. Past days are frozen the first time they're computed,
    so editing your schedule later doesn't rewrite history."""
    t = today()
    start = start or start_date(conn)
    if date < start:
        return []
    if date < t:
        r = conn.execute("SELECT routine_ids FROM day_plans WHERE date=?", (date,)).fetchone()
        if r:
            return json.loads(r[0])
    if active is None:
        active = routines(conn)
    wd = dt.date.fromisoformat(date).weekday()
    ids = [r["id"] for r in active if wd in r["days"]]
    if date < t:
        conn.upsert("day_plans", "date", {"date": date, "routine_ids": json.dumps(ids)})
    return ids


def day_summaries(conn, start, end):
    s = get_settings(conn)
    first = start_date(conn)
    active = routines(conn)
    names = {r["id"]: r["name"] for r in routines(conn, True)}
    sess = sessions(conn, start, end, with_sets=False)
    food = food_entries(conn, start, end)
    t = today()
    out = {}
    for d in _dates(start, end):
        planned = planned_routines(conn, d, active, first)
        ds = [x for x in sess if x["date"] == d and x["status"] == "done"]
        done_rids = sorted(set(x["routine_id"] for x in ds if x["routine_id"]))
        fe = [x for x in food if x["date"] == d]
        ft = food_totals(fe)
        missing = [rid for rid in planned if rid not in done_rids]
        if d < first:
            status = "before"
        elif d > t:
            status = "future"
        elif not planned:
            status = "rest"
        elif not missing:
            status = "full"
        elif d == t:
            status = "today"
        elif done_rids:
            status = "partial"
        else:
            status = "missed"
        burn = [x["burn"]["kcal"] for x in ds if x["burn"]["kcal"] is not None]
        out[d] = {
            "date": d, "status": status, "planned": planned, "done": done_rids, "missing": missing,
            "planned_names": [names.get(i, "?") for i in planned],
            "sessions": len(ds), "minutes": round(sum(x["duration_min"] or 0 for x in ds), 1),
            "burn_kcal": sum(burn) if burn else None, "burn_partial": len(burn) < len(ds),
            "food": ft, "logged": ft["entries"] + ft["pending"] >= max(1, s["logging_min_entries"]),
            "goals": goal_status(s["goals"], ft),
        }
    return out


STREAK_DEFS = {
    "forge": ("Full Forge days",
              "A day counts when every session planned for it is done. Rest days (nothing planned) "
              "neither extend nor break it, unless you turn on 'rest days count'. Today only breaks "
              "the streak once it's over."),
    "active": ("Training days",
               "A planned day counts if you did at least one session. Rest days are skipped."),
    "logging": ("Logging days",
                "A day counts when you logged at least {n} food entr{y} (pending notes count). "
                "Every day is eligible, including rest days."),
    "goal": ("Goal days",
             "A day counts when your {label} goal was met by what you logged, with no pending notes. "
             "Unlogged days don't count."),
}


def _streak(days, verdict):
    """days oldest→newest; verdict(day) -> 'hit' | 'miss' | 'skip'. Today's miss never breaks."""
    t = today()
    cur, best, run, total = 0, 0, 0, 0
    for d in days:
        v = verdict(d)
        if v == "miss" and d["date"] == t:
            v = "skip"
        if v == "hit":
            run += 1
            total += 1
            best = max(best, run)
        elif v == "miss":
            run = 0
    cur = run
    return {"current": cur, "best": best, "total": total}


def streaks(conn, upto=None):
    s = get_settings(conn)
    upto = upto or today()
    first = start_date(conn)
    if first > upto:
        first = upto
    days = list(day_summaries(conn, first, upto).values())

    def forge(d):
        if d["status"] == "rest":
            return "hit" if s["rest_days_count"] else "skip"
        return "hit" if d["status"] == "full" else ("skip" if d["status"] in ("before", "future") else "miss")

    def active(d):
        if d["status"] == "rest":
            return "skip"
        return "hit" if d["sessions"] else "miss"

    def logging(d):
        return "hit" if d["logged"] else "miss"

    out = {}
    for key, fn in [("forge", forge), ("active", active), ("logging", logging)]:
        title, rule = STREAK_DEFS[key]
        n = s["logging_min_entries"]
        out[key] = dict(_streak(days, fn), title=title,
                        rule=rule.format(n=n, y="y" if n == 1 else "ies"))
    gk = s.get("goal_streak")
    if gk and (s["goals"].get(gk) or {}).get("mode") in ("min", "max"):
        def goal(d):
            g = d["goals"].get(gk)
            if not d["logged"] or not g or d["food"]["pending"]:
                return "miss"
            return "hit" if g["met"] else "miss"
        title, rule = STREAK_DEFS["goal"]
        out["goal"] = dict(_streak(days, goal), title=title,
                           rule=rule.format(label=NUTRIENT_LABELS[gk].lower()))
    out["milestones"] = milestones(out["forge"])
    return out


def milestones(forge):
    streak_marks = [3, 7, 14, 30, 60, 100, 200, 365]
    total_marks = [1, 10, 25, 50, 100, 200, 365, 500]
    return {
        "streak_earned": [m for m in streak_marks if forge["best"] >= m],
        "streak_next": next((m for m in streak_marks if forge["best"] < m), None),
        "total_earned": [m for m in total_marks if forge["total"] >= m],
        "total_next": next((m for m in total_marks if forge["total"] < m), None),
    }


def week_rings(conn, date=None):
    d = dt.date.fromisoformat(date or today())
    mon = d - dt.timedelta(days=d.weekday())
    sun = mon + dt.timedelta(days=6)
    sums = day_summaries(conn, mon.isoformat(), sun.isoformat())
    out = []
    for r in routines(conn):
        target = sum(1 for x in sums.values() if r["id"] in x["planned"]) or len(r["days"])
        done = sum(1 for x in sums.values() if r["id"] in x["done"])
        out.append({"routine_id": r["id"], "name": r["name"], "color": r["color"], "done": done,
                    "target": target})
    return {"week_start": mon.isoformat(), "days": list(sums.values()), "rings": out}


# ---------------------------------------------------------------- insights (descriptive only)

def _fmt(x, nd=0):
    if x is None:
        return "?"
    if nd == 0:
        return "{:,}".format(int(round(x)))
    s = ("{:,.%df}" % nd).format(x)
    return s.rstrip("0").rstrip(".") if "." in s else s


def insights(conn, end=None, days=7):
    end = end or today()
    start = (dt.date.fromisoformat(end) - dt.timedelta(days=days - 1)).isoformat()
    first = start_date(conn)
    if start < first:
        start = first
    sums = [x for x in day_summaries(conn, start, end).values()]
    s = get_settings(conn)
    n = len(sums)
    facts, notes = [], []
    if n == 0:
        return {"start": start, "end": end, "days": 0, "facts": [], "notes": []}
    logged = [d for d in sums if d["food"]["entries"] > 0]
    complete = [d for d in logged if d["food"]["pending"] == 0]
    planned_days = [d for d in sums if d["planned"] and d["status"] != "future"]
    planned_n = sum(len(d["planned"]) for d in planned_days)
    done_n = sum(len([r for r in d["done"] if r in d["planned"]]) for d in planned_days)
    full = sum(1 for d in sums if d["status"] == "full")
    minutes = sum(d["minutes"] for d in sums)

    facts.append("Food logged on %d of %d days." % (len(logged), n))
    pend = sum(d["food"]["pending"] for d in sums)
    if pend:
        facts.append("%d pending note%s not yet turned into nutrition numbers." % (pend, "" if pend == 1 else "s"))
    if planned_n:
        facts.append("Planned sessions done: %d of %d. Full Forge days: %d." % (done_n, planned_n, full))
    facts.append("Training time: %s min." % _fmt(minutes))
    burns = [d["burn_kcal"] for d in sums if d["burn_kcal"]]
    if burns:
        facts.append("Estimated training burn: about %s kcal (rough MET-based estimate)." % _fmt(sum(burns)))

    if complete:
        for k in ["kcal", "protein_g", "fiber_g"]:
            vals = [d["food"]["totals"][k] for d in complete]
            unk = sum(1 for d in complete if d["food"]["unknown"][k])
            avg = sum(vals) / len(vals)
            line = "Average %s on %d fully logged day%s: %s %s" % (
                NUTRIENT_LABELS[k].lower(), len(complete), "" if len(complete) == 1 else "s",
                _fmt(avg), NUTRIENT_UNITS[k])
            if unk:
                line += " (at least; some items had no %s value)" % NUTRIENT_LABELS[k].lower()
            facts.append(line + ".")
        for k in NUTRIENTS:
            g = s["goals"].get(k) or {}
            if g.get("mode") in ("min", "max") and g.get("target"):
                met = sum(1 for d in complete if d["goals"][k] and d["goals"][k]["met"])
                word = "at least" if g["mode"] == "min" else "at most"
                notes.append("%s goal (%s %s %s) met on %d of %d fully logged days." % (
                    NUTRIENT_LABELS[k], word, _fmt(g["target"]), NUTRIENT_UNITS[k], met, len(complete)))
        meal_kcal = {}
        for d in complete:
            for m, v in d["food"]["kcal_by_meal"].items():
                meal_kcal[m] = meal_kcal.get(m, 0) + v
        tot = sum(meal_kcal.values())
        if tot > 0:
            top = max(meal_kcal, key=meal_kcal.get)
            notes.append("%s accounted for about %d%% of logged calories on those days." % (
                top.capitalize(), round(100 * meal_kcal[top] / tot)))
        src = {}
        for d in complete:
            for k2, v in d["food"]["kcal_by_source"].items():
                src[k2] = src.get(k2, 0) + v
        est = src.get("claude", 0) + src.get("estimate", 0)
        if tot > 0 and est / tot > 0.25:
            notes.append("About %d%% of those calories are estimates (Claude or generic), not label values, "
                         "so treat totals as approximate." % round(100 * est / tot))
    bw = measurements(conn, "bodyweight")
    bw_in = [m for m in bw if start <= m["date"] <= end]
    if len(bw_in) >= 2:
        diff = bw_in[-1]["value"] - bw_in[0]["value"]
        unit = s["weight_unit"]
        conv = (1 / KG_PER_LB) if unit == "lb" else 1
        facts.append("Bodyweight: %s → %s %s across %d weigh-ins (day-to-day changes are mostly water and food "
                     "timing)." % (_fmt(bw_in[0]["value"] * conv, 1), _fmt(bw_in[-1]["value"] * conv, 1), unit,
                                   len(bw_in)))
    caveat = ("These are counts and averages of what you logged. Unlogged meals or days make totals look "
              "lower than they were. Patterns here don't show cause and effect, and this isn't medical advice.")
    return {"start": start, "end": end, "days": n, "facts": facts, "notes": notes, "caveat": caveat}


# ---------------------------------------------------------------- today bundle

def quote_for(s, date):
    if not s.get("quotes_enabled") or not s.get("quotes"):
        return None
    qs = [q for q in s["quotes"] if q.strip()]
    if not qs:
        return None
    return qs[dt.date.fromisoformat(date).toordinal() % len(qs)]


ACTIVITY_LEVELS = {1.2: "Mostly sitting (desk job)", 1.3: "Some walking or standing",
                   1.4: "On my feet most of the day"}


def baseline_burn(profile, bw_kg):
    """Estimated kcal burned on a day with no workout: Mifflin-St Jeor resting rate times a
    non-exercise activity factor. Workouts are added separately, so the factor covers daily life
    only. Typical error for one person is around ±10%. Returns (kcal or None, missing fields)."""
    p = profile or {}
    missing = [k for k in ("sex", "height_cm", "age") if not p.get(k)]
    if not bw_kg:
        missing.append("bodyweight")
    if missing:
        return None, missing
    bmr = 10 * bw_kg + 6.25 * float(p["height_cm"]) - 5 * float(p["age"]) + (5 if p["sex"] == "male" else -161)
    return round(bmr * float(p.get("activity") or 1.2)), []


def energy(conn, date, s, summ, totals):
    """Fuel in vs estimated burn for one day. Burn = baseline (no workout) + logged workouts."""
    bw = latest_bodyweight_kg(conn, date)
    base, missing = baseline_burn(s.get("profile"), bw)
    training = summ["burn_kcal"] or 0
    eaten = totals["totals"]["kcal"]
    burned = (base or 0) + training
    return {"eaten": eaten, "eaten_partial": bool(totals["unknown"]["kcal"] or totals["pending"]),
            "baseline": base, "baseline_missing": missing, "training": training,
            "training_partial": summ["burn_partial"], "burned": burned,
            "net": round(eaten - burned) if base is not None else None, "bodyweight_kg": bw}


def day_detail(conn, date):
    s = get_settings(conn)
    summ = day_summaries(conn, date, date)[date]
    entries = food_entries(conn, date)
    totals = food_totals(entries)
    return {"date": date, "summary": summ, "sessions": sessions(conn, date),
            "food": entries, "totals": totals, "goals": goal_status(s["goals"], totals),
            "energy": energy(conn, date, s, summ, totals),
            "measurements": [m for m in measurements(conn) if m["date"] == date]}


def today_bundle(conn, date=None):
    date = date or today()
    s = get_settings(conn)
    return {"date": date, "day": day_detail(conn, date), "week": week_rings(conn, date),
            "streaks": streaks(conn), "quote": quote_for(s, date),
            "bodyweight_kg": latest_bodyweight_kg(conn, date)}


# ---------------------------------------------------------------- audit & deleted

def audit_entries(conn, limit=200):
    out = []
    for r in conn.execute("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (limit,)):
        d = dict(r)
        d["before"] = json.loads(d["before"]) if d["before"] else None
        d["after"] = json.loads(d["after"]) if d["after"] else None
        out.append(d)
    return out


def deleted_items(conn, limit=100):
    out = []
    for tbl, label in [("food_entries", "name"), ("sessions", "name"), ("measurements", "kind")]:
        q = "SELECT id, date, %s AS label, deleted_at FROM %s WHERE deleted_at IS NOT NULL" % (label, tbl)
        if tbl == "food_entries":
            q += " AND status<>'resolved'"
        for r in conn.execute(q + " ORDER BY deleted_at DESC LIMIT ?", (limit,)):
            d = dict(r)
            d["tbl"] = tbl
            out.append(d)
    out.sort(key=lambda x: x["deleted_at"], reverse=True)
    return out[:limit]


# ---------------------------------------------------------------- export / import

def export_all(conn):
    out = {"format": EXPORT_FORMAT, "version": EXPORT_VERSION, "schema_version": SCHEMA_VERSION,
           "exported_at": now(),
           "units_note": "Weights in kg, distances in km, lengths in cm, durations in minutes. "
                         "Nutrient values are totals for the entry as logged; null means unknown.",
           "tables": {}}
    for t in TABLE_ORDER:
        out["tables"][t] = [dict(r) for r in conn.execute("SELECT * FROM %s" % t)]
    return out


def import_all(conn, data):
    """Replace all data with an export file's contents. A backup is made first."""
    if not isinstance(data, dict) or data.get("format") != EXPORT_FORMAT:
        raise ValueError("Not a Forge export file (missing format: %s)" % EXPORT_FORMAT)
    if int(data.get("version", 0)) > EXPORT_VERSION:
        raise ValueError("This export is from a newer version of The Forge.")
    tables = data.get("tables") or {}
    for t in tables:
        if t not in TABLES:
            raise ValueError("Unknown table in export: %s" % t)
    path = backup(conn, "pre-import")
    sqlite = conn.kind == "sqlite"
    if sqlite:
        conn.execute("PRAGMA foreign_keys = OFF")
    try:
        for t in reversed(TABLE_ORDER):
            conn.execute("DELETE FROM %s" % t)
        counts = {}
        for t in TABLE_ORDER:
            rows = tables.get(t) or []
            for row in rows:
                row = {k: v for k, v in row.items() if k in TABLES[t]}
                if not row:
                    continue
                keys = list(row)
                conn.execute("INSERT INTO %s(%s) VALUES(%s)" % (t, ",".join(keys), ",".join("?" * len(keys))),
                             [row[k] for k in keys])
            counts[t] = len(rows)
            if not sqlite and "id" in TABLES[t]:
                conn.execute("SELECT setval(pg_get_serial_sequence('%s', 'id'), "
                             "COALESCE((SELECT MAX(id) FROM %s), 0) + 1, false)" % (t, t))
        audit(conn, "app", "import", None, "import", None, {"counts": counts, "backup": path})
        conn.commit()
    finally:
        if sqlite:
            conn.execute("PRAGMA foreign_keys = ON")
    return {"counts": counts, "backup": path}
