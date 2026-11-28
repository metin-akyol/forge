# The Forge

A personal training and nutrition log. It's hosted on Vercel with a Neon Postgres database and protected by a password. It can also run entirely on a Mac with SQLite and no installs.

- **Today:** what's planned, one-tap **✓ Done** for each workout, your streaks, nutrition so far, and quick-log buttons for regular meals.
- **Train:** routines with weekly schedules, plus live sessions with a timer, set-by-set logging, rest timer and pre-fill from your last session.
- **Fuel:** a daily food log by meal, totals against optional goals, and saved foods and meals. Every entry is tagged with where its numbers came from.
- **History:** a month calendar, the detail for any day, and weekly summaries.
- **Progress:** streaks with their rules, descriptive insights, charts (calories, protein, training minutes, bodyweight), and exercise progress.
- **Claude Desktop connector:** describe a meal in plain words and Claude estimates it and writes it to your log.

## Hosted (Vercel + Neon), the main setup

- **Page:** the files in `public/` are served as a static site.
- **API:** every `/api/*` request goes to one Python function, `api/index.py`, which reuses the same server code as local mode.
- **Data:** lives in Neon Postgres. The function reads the connection string from `DATABASE_URL` or `POSTGRES_URL`, which the Vercel–Neon integration sets. Dependencies are in `requirements.txt` (`pg8000`, a pure-Python Postgres driver, and `tzdata`).
- **Nothing runs between requests.**

**First visit:** the site asks you to choose a password. Do this right after the first deploy, because until a password is set, whoever opens the URL first can set it. Sessions last 180 days. Changing the password signs out every other device.

**Claude connector:** Settings shows a private URL in the form `https://<your-site>/api/mcp/<secret>`. Add it in Claude under **Settings → Connectors → Add custom connector**. It then works from Claude on desktop and on your phone.
- The secret in the URL is the only thing protecting the connector, so treat the URL like a password.
- **New URL** in Settings revokes the old one immediately.
- I tested the endpoint with MCP JSON-RPC requests, but not yet from inside Claude. Whether claude.ai accepts a custom connector without OAuth is worth checking when you add it.

**Backups when hosted:**
- A full snapshot is stored inside the database once a day (last 30 kept), plus one before every import or restore. You can restore them from Settings.
- Neon also keeps its own point-in-time history; check what your plan includes.
- Download a JSON export now and then as well.

**Timezone:** Vercel's clock runs on UTC. The browser sends your timezone, and "today" on the server follows it.

## Run it locally (optional)

```bash
cd ~/git/forge
python3 forge.py            # opens http://127.0.0.1:4242
```

Or double-click **`Forge.command`** in Finder. The first time, macOS may ask you to allow it: right-click → Open.

Stop it with Ctrl+C. Other options:

| Command | What it does |
|---|---|
| `python3 forge.py --lan` | Also serves to your phone on the same Wi-Fi (the address is printed). Anyone on that network can open it while it runs. |
| `python3 forge.py --port 5000` | Use a different port |
| `python3 forge.py where` | Print where the data lives |
| `python3 forge.py export FILE.json` | Export everything |
| `python3 forge.py import FILE.json` | Replace all data with an export (backs up first) |
| `python3 forge.py backup` | Back up now |
| `python3 forge.py restore FILE.db` | Restore a backup database (backs up the current one first) |
| `python3 forge.py setup-claude [--write]` | Show, or install, the Claude Desktop connector config |

## Where your data lives

- **Database:** `~/ForgeData/forge.db` (one SQLite file). Set `FORGE_DATA_DIR` to use a different folder.
- **Backups:** `~/ForgeData/backups/`
  - One automatic backup each day the app starts; the last 30 are kept.
  - One before every import, restore or schema upgrade; these are never pruned.
- The data folder is outside this repository, so git never sees your logs.
- Upgrades: the schema version is stored in the database. A newer app migrates it forward only after taking a backup. An older app refuses to open a newer database rather than damage it.

## Log food with Claude Desktop

1. Run `python3 forge.py setup-claude --write`. This adds a `forge` entry to `~/Library/Application Support/Claude/claude_desktop_config.json` and backs up the existing file first. To do it by hand instead, run `python3 forge.py setup-claude` and paste the JSON it prints.
2. Quit and reopen Claude Desktop. The Forge tools should appear in the connectors/tools menu.
3. Talk to it:
   - "Breakfast: my avocado & tomato breakfast and the protein shake." (uses your saved meals)
   - "Dinner was 3 plates of chicken biryani with raita."
   - "Did Insanity and abs."
   - "Weighed 184.2 lb this morning."
   - "Resolve my pending meals." (fills in notes you jotted in the app)
   - "How was my protein this week?"
   - "Change the rice in tonight's dinner to 1 cup."

Claude splits a meal into items, estimates each one, and writes them with the source **Claude estimate**, a confidence level and its assumptions. Unknown nutrients are stored as unknown, never as 0.

**Plate calibration.** Settings → Claude logging holds a free-text note that Claude reads before estimating, for example "a full plate is about 1.5 cups rice + 1 cup curry". For multi-plate dinners, this improves estimates more than anything else.

**Privacy.** The Forge sends nothing anywhere. When you use the connector, what you tell Claude and what it reads through the tools (your day's log, for example) becomes part of that Claude conversation, like any other chat. The web app doesn't need to be running for the connector to work: both use the same database file.

The connector is `forge_mcp.py`, an MCP server written against the stdio JSON-RPC protocol using only the standard library. I tested it by piping JSON-RPC messages through it, not inside Claude Desktop itself.

## How the numbers work

- **Sources.** Every food value is labelled **From label**, **You entered**, **Generic estimate** or **Claude estimate**. A blank field means unknown. Totals that include unknowns are shown as "≥".
- **Pending notes.** These are food you jotted down without numbers. They count toward the logging streak but not toward totals, and the app says when a day's totals are incomplete.
- **Seeded foods.** The breakfast items and shake ingredients are generic approximations, not your labels. Edit the protein powder and milk with your labels' numbers to make the shake accurate.
- **Calories burned.** Your own number if you enter one (for example from a heart-rate monitor); otherwise MET × bodyweight (kg) × hours.
  - The MET values on each routine are rough category values (Insanity 8, abs 3.8, curls 3.5, glutes 5). They're worth checking against the Compendium of Physical Activities, and you can edit them per routine.
  - With no bodyweight logged, the burn shows as unknown.
- **Insights** are counts and averages of what you logged. Averages use only fully logged days (food logged and no pending notes).

### Streaks (each one shown separately, never combined into a score)

| Streak | A day counts when… |
|---|---|
| **Full Forge days** | every session planned for that day is done. Rest days (nothing planned) are skipped unless you turn on "rest days count". Today only breaks it once the day is over. |
| **Training days** | a planned day has at least one session. |
| **Logging days** | at least N food entries were logged (N is configurable; pending notes count). |
| **Goal days** (optional) | the goal you pick (for example calories at most X) was met, with no pending notes. |

Badges are earned at Full Forge streak lengths of 3, 7, 14, 30, 60, 100, 200 and 365 days. Separate badges are earned for total Full Forge days.

Past days' plans are frozen when they're first computed, so editing your schedule later doesn't rewrite your history.

### Your seeded schedule

| Routine | Days | Default |
|---|---|---|
| Insanity | Mon–Sat | 40 min |
| Abs | Mon–Sat | 10 min |
| Biceps | Mon, Wed, Fri | 3×12 curls (about 15 min) |
| Glutes | Tue, Thu, Sat | 10 min |

Sunday is a rest day. You can change any of this in Train → Edit.

## Edits and deletes

Every create, edit and delete, whether made in the app or by Claude, is recorded with before and after values in **Settings → Change log**. Deleted entries can be brought back from **Settings → Recently deleted**. Each delete in the UI also offers a few seconds of **Undo**.

## Export format

**Settings → Export**, or `python3 forge.py export`, writes a single JSON file:

```json
{
  "format": "the-forge-export",
  "version": 1,
  "schema_version": 1,
  "exported_at": "2026-11-27T21:00:00",
  "units_note": "...",
  "tables": {
    "settings": [{"key": "...", "value": "<json>"}],
    "exercises": [...], "routines": [...], "routine_items": [...],
    "foods": [...], "saved_meals": [...], "saved_meal_items": [...],
    "sessions": [...], "session_sets": [...], "food_entries": [...],
    "measurements": [...], "day_plans": [...], "audit_log": [...]
  }
}
```

- Each table is a list of row objects whose keys match the columns in `forge_db.py` (`TABLES`).
- Units are kg, km, cm and minutes.
- Nutrients are `kcal`, `protein_g`, `carbs_g`, `fat_g`, `fiber_g`, `sugar_g` and `sodium_mg`, as totals for the entry. `null` means unknown.
- Soft-deleted rows are included with `deleted_at` set.

Importing replaces everything with the file's contents, after an automatic backup.

## Files

| File | Purpose |
|---|---|
| `forge.py` | Web server (local and hosted), login, connector endpoint, command-line tool |
| `forge_db.py` | Schema, migrations, all data logic |
| `forge_mcp.py` | Claude Desktop connector (MCP over stdio) |
| `public/` | The UI (plain HTML, CSS and JS; fonts self-hosted, nothing loaded from other sites) |
| `api/index.py`, `vercel.json`, `requirements.txt`, `.python-version` | Vercel deployment |
| `Forge.command` | Double-click launcher |

## Limitations

- There's no food database or barcode scanner. Values come from you, your labels, saved foods or Claude's estimates.
- Phone access needs `--lan` and the same Wi-Fi network. Out of the house, jot nothing, or tell Claude later.
- Exercise progress charts only cover sessions logged set by set (**Start live**). One-tap **Done** sessions count toward streaks and minutes but carry no sets, reps or weight.
- Changing a routine's schedule affects today and future days. Past days keep the plan they had, but only from when the app first computed them.
