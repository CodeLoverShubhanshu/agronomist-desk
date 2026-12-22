# Gramik Agronomist Desk — production

The same agronomist desk (call queue, call list upload with automatic POP, call brief, outcomes, orders,
callbacks, After calls, Dark stores, My profile), now with:

- **Individual logins** – each agronomist signs in and sees only their own desk. A new agronomist starts with **0 calls**.
- **Database** – everything the agronomist does (uploaded lists, farmers, crop details/POP, calls, outcomes, orders,
  callbacks, undecided) is saved to Postgres under their login, automatically, a second after each change.
- **Admin desk** (`/admin`) – the admin login sees every agronomist: calls, connected rate, orders and value,
  POPs filled, queues, overdue callbacks, all farmers, call lists and callbacks, with CSV downloads; can open any
  agronomist's desk read-only; and creates/edits logins, resets passwords, switches logins off, sets targets.

## Pages
| URL | Who | What |
|---|---|---|
| `/` | everyone | Sign in. Agronomists go to `/desk`, admin goes to `/admin` |
| `/desk` | agronomist | The desk (unchanged flow) |
| `/admin` | admin | Admin desk |
| `/desk?as=ID` | admin | An agronomist's desk, read-only |

## Deploy on Vercel (about 10 minutes)
1. Put this folder in a GitHub repo (or use `vercel` CLI from this folder). Import it in Vercel → **Framework preset: Other**. No build command needed.
2. In the Vercel project → **Storage** → **Create database** → **Neon (Postgres)** → connect it to the project.
   This adds `DATABASE_URL` automatically.
3. Project → **Settings → Environment Variables**, add:
   - `SESSION_SECRET` = a long random string (64 characters)
   - `ADMIN_USERNAME` = e.g. `admin`
   - `ADMIN_PASSWORD` = a strong password
   - `ADMIN_NAME` = your name (optional)
4. **Redeploy** (Deployments → ⋯ → Redeploy) so the variables are picked up.
5. Open the site, sign in with the admin username/password → **Agronomists** tab → **Add agronomist** five times.
   Share each username + password with the agronomist. They sign in at the same address.

Tables are created automatically on first start. Nothing else to run.

## Run on your computer (local database)
```
npm install
npm run dev
```
Open http://localhost:3000 — sign in as `admin` / `admin@123` (local default; set ADMIN_PASSWORD in `.env` to change).
Without `DATABASE_URL` the data is stored in `.data/pglite` (a real Postgres engine in a folder). To use your
Neon database locally too, put its `DATABASE_URL` in `.env`.

## How the data is stored
| Table | What |
|---|---|
| `users` | logins (admin + agronomists), hashed passwords (scrypt), hub, phone, targets, on/off |
| `desk_state` | one row per agronomist: their whole desk (`state`, JSON) + a summary for the admin (`report`, JSON) + `version` |
| `desk_snapshots` | daily backup copy of every desk (last save of each day, India time) |
| `audit_log` | sign-ins, wrong passwords, login changes, desk clears (with a full copy of the cleared desk) |

SQL views for reporting straight from the database: `v_calls`, `v_orders`, `v_farmers`, e.g.
`SELECT agronomist, count(*) FROM v_calls WHERE day = '2026-11-09' GROUP BY 1;`

## Safety built in
- Passwords hashed; sessions are signed, HttpOnly cookies (7 days). Changing a password or switching a login off signs that person out everywhere.
- 8 wrong passwords lock that login for 10 minutes.
- If the internet drops, changes stay on the device and are sent when it is back. If the same desk is open in two
  tabs/devices, the second save is stopped and the agronomist chooses which version to keep — nothing is silently overwritten.
- The admin's view of an agronomist desk is read-only.

## Still example data
Weather forecast and dark-store stock are the built-in example data, as before. The built-in sample farmers, orders and the
sample Lens records were removed, so uploaded farmers are matched only against the agronomist's own farmers; crop, variety and
sowing date in the uploaded list create the POP.

## AI Agri Automations (super admin) and the call flow
- **Super admin login**: set `SUPERADMIN_USERNAME` and `SUPERADMIN_PASSWORD` (12+ characters) in Vercel → Settings → Environment Variables. Not stored in the database.
  The super admin sees the admin desk exactly as the admin does, plus the **AI Agri Automations** tab (`public/auto-flow.js`, `/api/admin/autoflow`, `lib/autoflow.js`):
  the call flow as boxes: active farmers → priority engine (70% of each list, locked callbacks left out) → call lists (+ new onboard farmers, 30%, POP half
  filled) → agronomist desks → call outcome, and the side lanes WhatsApp, out of flow, callback queue, senior → BSO. Click a box for its farmers. District filter
  (Barabanki by default) and day filter (today, yesterday, 7 / 30 days, all, a picked day); refreshes every minute. **Active farmers** takes an upload of the
  active farmer list (replaces the previous one) and **New onboard farmers** takes uploads of newly onboarded farmers (added / updated). Uploads are kept in
  their own table `auto_kv`. **Priority engine** box: pick a day and "Generate priority" (k counts from that day); it shows the tiers, rows to check and crops
  missing from POP. **Call lists** box → "Make the lists": tick agronomists, "Check overlap" (farmers already on a ticked agronomist's desk are left out; farmers
  on another agronomist's desk too, unless that box is ticked), then "Upload lists": each ticked agronomist gets an equal share of the Call first farmers plus
  20 new onboard farmers, added to their desk like the admin's "Upload call list" (two lists: source "Priority" and source "New onboard").
  With "put back" ticked, a Call first farmer already on a ticked agronomist's desk (and not still pending on a list there) goes back on that same agronomist's
  list: their old callbacks / undecided are closed (state.adminFupClear, applied by the desk on open and kept on every save) and the list row says where they
  left off ("Last time: Callback · Family approval (due 7 Dec)"). This is the only action in the tab that writes to the desks. The super admin can read the team chat but not write in it. Changing the
  password in Vercel and redeploying signs the super admin out. `/flow` is the animated flow.
- **Callback flow** (`lib/callback-rules.js`, same numbers as `CBR` in `public/desk.html`): 1 · lock: a callback stays with the agronomist who logged it, date at most
  7 days ahead · 3 · daily list: due callbacks come first, at most 40% of the agronomist's call target, the rest roll to tomorrow, oldest first · 4 · expiry: asking
  for a callback again a 2nd time (3rd callback in a row), or the date gone (not called within 3 days after it), lets go of the lock → active funnel.
- **Undecided**: back in the active funnel (buys from local shop, already sown, call cut, wait for next stage, already bought), to the senior agronomist / BSO
  (price feels high, trust issue, needs demo), or out of the flow (no reason given, not interested, asked not to call, not a farmer).
- **Not connected**: busy / no answer → next day only (no same-day reschedule). Missed calls in a row are counted across every desk (same phone): after the 1st the farmer
  waits 1 day and scores ×0.7, after the 2nd waits 2 days and scores ×0.4, the 3rd moves them to WhatsApp for 14 days by itself (the desk books no callback and
  takes them off its call lists), then one more try at ×0.4. A recent order still holds the farmer back after a call that did not connect. The busy form suggests the
  next try at another time of day (around the hour the farmer picked up before, else the other half of the day); Call outcomes shows the share picked up by time of day.
  Not reachable (wrong number, number not in use) → out of the flow.
- **Crop names**: the priority engine also matches crop names with extra words ("Hybrid Paddy", "Paddy Basmati", "Arhar Dal"), crop names in Hindi (धान, गेहूं), local
  names for every POP crop (gehu, sarso, nenua, bhutta, kakdi …) and small spelling mistakes ("Whaet", "Tomatto"; shown under Rows to check as "read as … (spelling)").
  Common crops that are not in the POP data (chana, barley, mango, palak …) are never guessed as another crop.
  The "Scored" line on the Priority box says how many farmers have no crop or a crop not in the POP data (they are not in the tiers).
- Old callbacks are not deleted: callbacks past their date simply stop showing in the queue (lock off).

## Download the farmer list
AI Agri Automations → **Download farmer list (CSV)** under "Farmers in the flow": every farmer in the flow for the district picked at the top (a farmer on two desks once),
with 37 columns: ID, name, full phone, village, district, crop, variety, sowing date, land, crop type, source, where they come from, desks, where now and why, last call and its
result, missed calls in a row, orders, priority, tier, stage now / next, T, L, S, R, z and the checks. Super admin only (`/api/admin/autoflow?op=export&district=`).

## How active farmers are scored
- **Crop type**: from the sheet; when it is blank, from the crop (paddy, wheat, maize, millets, mustard, pulses, oilseeds, cotton, sugarcane, mint, foxnut, cumin → Normal;
  apple, banana → Fruit; the rest Vegetable). Shown under Rows to check as "read as … from the crop".
- **Source**: from the sheet (BSO, Referral, Bolna, Agronomist). A farmer only on a desk has no source (scored as Other), except farmers the agronomist added by hand (Agronomist).
- **Orders**: the sheet's order count plus desk orders placed after the sheet was uploaded (earlier desk orders are already in the sheet). Cancelled and returned orders do not count.
- **Last call**: whichever is newer, the desk's last call or the sheet's last-called date, with its result (connected, missed calls in a row).
- **New farmer**: onboarding date or days after onboarding from the sheet; new onboard farmers count from the day they were uploaded.
- **Bought elsewhere**: "Already bought" or "Buys from local shop" on a call holds the farmer back 7 days, like an order.
- **Upload dates**: 2026-11-05, 05/11/2026, 5-Nov-2026, 5 Nov 2026, Nov 5, 2026 and Excel day numbers are read (day before month).

## Active funnel API
`GET /api/active-funnel` with header `x-api-key: <ACTIVE_FUNNEL_API_KEY>` (set in Vercel). Optional: `district` (Barabanki by default, `all` for every
district), `limit` (500, at most 1000), `offset`. Each row: `crop`, `land_acres`, `crop_type`, `sowing_date`, `total_duration_days` (sowing to the end of the last POP stage),
`expiry_date` (sowing date + duration). Unknown values are `null`. No names, phones or ids. Change the key in Vercel and redeploy to cut off the old one.

## Files
```
public/index.html   sign-in page
public/desk.html    agronomist desk (your desk + boot loader that loads/saves via the API)
public/admin.html   admin desk
api/                Vercel serverless functions: login, logout, me, state, admin/overview, admin/users
lib/db.js           database (Postgres or local PGlite), schema, views
lib/auth.js         passwords, sessions, helpers
scripts/dev-server.js  local server
```
