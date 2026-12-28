// AI Agri Automations for the super admin: the call flow as boxes, with the farmers behind each box.
// Reads the agronomist desks (SELECT only). The two uploads (active farmer list, Bolna AI leads) are kept in their own
// table, auto_kv: nothing on any desk is added, changed or removed.
const { query } = require('./db');
const R = require('./callback-rules');
const core = require('./priority-core');
const POP = require('./pop.json');

const cfg = core.getConfig();   // missed calls: 1st → wait 1 day ×0.7, 2nd → wait 2 days ×0.4, 3rd in a row → WhatsApp for 14 days (priority-core DEFAULT_CFG.z)
const STAGES = core.buildStageIndex(POP);

const istDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10) };
const arr = v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];
const obj = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const str = v => v == null ? '' : String(v).trim();
const digits = p => str(p).replace(/\D/g, '').slice(-10);
const distKey = d => str(d).replace(/\s+/g, ' ').toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase()) || 'Not known';
const isCall = l => l && ['Call', 'Visit'].includes(l.ch);
const starts = (s, L) => L.find(t => str(s).toLowerCase().startsWith(t.toLowerCase()));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fd = s => s && /^\d{4}-\d{2}-\d{2}/.test(s) ? (+s.slice(8, 10)) + ' ' + MON[+s.slice(5, 7) - 1] : '–';
const mask = v => { const d = str(v).replace(/\D/g, ''); return d.length >= 10 && /^[+\d\s\-()]+$/.test(str(v)) ? 'XXXXXX' + d.slice(-4) : v };
const chip = (t, c) => ({ t, c });
const matchQ = (q, ...vals) => !q || vals.some(v => str(v).toLowerCase().includes(q));
const paginate = (rows, p) => { const limit = Math.min(+p.limit || 50, 200), offset = Math.max(+p.offset || 0, 0); return { total: rows.length, offset, limit, rows: rows.slice(offset, offset + limit) } };
const locDay = s => { if (!s) return ''; const t = String(s); return /T/.test(t) ? istDay(t) : t.slice(0, 10) };

// ---------- separate storage for the uploads ----------
let kvReady = null;
const kvInit = () => kvReady || (kvReady = query(`CREATE TABLE IF NOT EXISTS auto_kv (k TEXT PRIMARY KEY, v JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`).catch(e => { kvReady = null; throw e }));
async function kvGet(k) { await kvInit(); const { rows } = await query(`SELECT v FROM auto_kv WHERE k = $1`, [k]); return rows[0] ? rows[0].v : null }
async function kvSet(k, v) { await kvInit(); await query(`INSERT INTO auto_kv (k, v) VALUES ($1, $2::jsonb) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = now()`, [k, JSON.stringify(v)]) }

// ---------- period (day-wise, like the Overview) ----------
function period(per, day) {
  if (per === 'today' || !per) return { from: day, to: day, label: 'today', one: day };
  if (per === 'yday') { const d = addDays(day, -1); return { from: d, to: d, label: 'yesterday', one: d } }
  if (/^d:\d{4}-\d{2}-\d{2}$/.test(per)) { const d = per.slice(2); return { from: d, to: d, label: 'on ' + fd(d), one: d } }
  if (per === 'all') return { from: '0000-00-00', to: '9999-99-99', label: 'all time' };
  const n = Math.max(1, Math.min(365, +per || 7)); return { from: addDays(day, -(n - 1)), to: day, label: 'last ' + n + ' days' };
}

// ---------- what a snapshot reads, kept in memory between requests ----------
// The desks and the two uploaded lists are many MB together. Each request first asks the database for a short stamp per desk / list
// (xmin: Postgres changes it on every write to the row) and downloads only those whose stamp changed, so nothing shown is ever old.
// Kept as text and parsed afresh for every request, so one request can never alter what the next one sees.
const MEM = { desk: new Map(), kv: new Map() };
let memTurn = Promise.resolve();   // one at a time: two requests arriving together share one download
const DESK_SQL = `SELECT s.xmin::text AS x, s.state->'newFup' AS nf, s.state->'fup' AS fo, s.state->'adminFupClear' AS fcl, s.state->'adminClear' AS acl, s.state->'undecided' AS und, s.state->'log' AS lg,
       s.report->'farmers' AS rf, s.report->'orders' AS ro,
       (SELECT jsonb_agg(jsonb_build_object('id', x->'id', 'name', x->'name', 'phone', x->'phone', 'village', x->'village', 'district', x->'district', 'crop', x->'crop', 'variety', x->'variety', 'sow', x->'sow', 'acres', x->'acres'))
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.state->'uploads') = 'array' THEN s.state->'uploads' ELSE '[]'::jsonb END) e
          CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e->'farmers') = 'array' THEN e->'farmers' ELSE '[]'::jsonb END) x) AS uf, s.state->'addedF' AS af,
       CASE WHEN jsonb_typeof(s.state->'uploads') <> 'array' THEN NULL ELSE
         (SELECT jsonb_agg(jsonb_build_object('id', e->'id', 'name', e->'name', 'at', e->'at', 'removed', e->'removed', 'info', e->'info', 'seeded', e->'seeded',
            'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object('fid', x->'fid', 'pri', x->'pri', 'reason', x->'reason')) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e->'rows') = 'array' THEN e->'rows' ELSE '[]'::jsonb END) x), '[]'::jsonb)))
          FROM jsonb_array_elements(s.state->'uploads') e) END AS ups
     FROM desk_state s WHERE s.user_id = $1`;
async function kvText(k) {
  await kvInit(); const have = MEM.kv.get(k);
  const { rows } = await query(`SELECT xmin::text AS x, CASE WHEN xmin::text = $2 THEN NULL ELSE v END AS v FROM auto_kv WHERE k = $1`, [k, have ? have.x : '']);
  if (!rows[0]) { MEM.kv.delete(k); return 'null' }
  if (!have || have.x !== rows[0].x) MEM.kv.set(k, { x: rows[0].x, t: JSON.stringify(rows[0].v) });
  return MEM.kv.get(k).t;
}
async function readAll() {
  const { rows: us } = await query(`SELECT u.id, u.name, u.active, u.target, s.xmin::text AS x FROM users u LEFT JOIN desk_state s ON s.user_id = u.id WHERE u.role = 'agronomist' ORDER BY u.active DESC, u.name`);
  const ids = new Set(us.map(u => u.id)); [...MEM.desk.keys()].forEach(id => { if (!ids.has(id)) MEM.desk.delete(id) });
  for (const u of us) {
    if (!u.x) { MEM.desk.delete(u.id); continue }
    const have = MEM.desk.get(u.id); if (have && have.x === u.x) continue;
    const { rows } = await query(DESK_SQL, [u.id]);
    if (rows[0]) { const { x, ...d } = rows[0]; MEM.desk.set(u.id, { x, t: JSON.stringify(d) }) } else MEM.desk.delete(u.id);
  }
  return { us, t: us.map(u => (MEM.desk.get(u.id) || {}).t || '{}'), active: await kvText('active_list'), onboard: await kvText('onboard_list') };
}
async function loadAll() {
  const run = memTurn.then(readAll); memTurn = run.catch(() => {}); const m = await run;
  return { desks: m.us.map((u, i) => Object.assign({ id: u.id, name: u.name, active: u.active, target: u.target }, JSON.parse(m.t[i]))), active: JSON.parse(m.active), onboard: JSON.parse(m.onboard) };
}

// ---------- one snapshot of everything ----------
async function snapshot({ district = 'Barabanki', per = 'today', asof = '' } = {}) {
  const day = istDay(), lockFrom = addDays(day, -R.CB_EXPIRE_DAYS), want = district ? distKey(district) : '', P = period(per, day);
  const { desks, active, onboard } = await loadAll();

  const F = new Map(), dists = new Map();   // unique farmer (10-digit phone, else id) → record
  const keyOf = (phone, id) => digits(phone).length === 10 ? digits(phone) : 'id:' + str(id);
  const put = (src, f) => {
    const k = keyOf(f.phone, f.id); let r = F.get(k);
    if (!r) { r = { k, id: str(f.id), name: str(f.name), phone: str(f.phone), village: str(f.village), district: str(f.district), crop: str(f.crop), variety: str(f.variety), sow: str(f.sow), acres: f.acres,
      source: str(f.source), croptype: str(f.croptype), lc0: '', lo0: '', ord0: 0, onb0: null, onbd0: '', conn0: '', miss0: null, ordDates: [], elseAt: '', srcs: new Set(), ags: new Set(), agIds: new Set(), desk: new Map(), lane: 'active', why: '', ordered: false, orders: 0, lastOrder: '', last: '', missed: 0, connected: null }; F.set(k, r) }
    r.srcs.add(src); ['name', 'village', 'district', 'crop', 'variety', 'sow', 'source', 'croptype'].forEach(x => { if (!r[x] && str(f[x])) r[x] = str(f[x]) }); if (r.acres == null && f.acres != null) r.acres = f.acres;
    if (str(f.lastCalled) > r.lc0) { r.lc0 = str(f.lastCalled); r.conn0 = str(f.connected); r.miss0 = f.missed != null && f.missed !== '' ? +f.missed : null }   // the sheet's call result goes with its last-called date
    if (str(f.lastOrder) > r.lo0) r.lo0 = str(f.lastOrder); if (+f.orders > r.ord0) r.ord0 = +f.orders;
    if (r.onb0 == null && f.onb != null && f.onb !== '') r.onb0 = +f.onb; if (str(f.onbdate) && (!r.onbd0 || str(f.onbdate) < r.onbd0)) r.onbd0 = str(f.onbdate);
    return r;
  };
  // 1. uploaded active farmer list (district: Barabanki unless the sheet says otherwise). New onboard farmers are a pool of their own (30% of each list).
  const listRecs = []; arr(active && active.rows).forEach(x => listRecs.push({ x, r: put('Active list', Object.assign({}, x, { district: x.district || 'Barabanki' })) }));
  // 1b. new onboard farmers join the same pool (same phone counts once): they get a lane from the desks like everyone else, so a locked or
  //     out-of-flow farmer drops out, and the priority engine scores everyone whose crop and sowing date it can read
  arr(onboard && onboard.rows).forEach(x => { const r = put('New onboard', Object.assign({}, x, { sow: x.sow || x.dos, acres: x.acres != null ? x.acres : x.land, district: x.district || 'Barabanki', onbdate: x.onbdate || x.at || '' })); });

  // 2. every desk: farmers, calls, callbacks, undecided, orders, today's lists
  const AG = [], calls = [], lists = [], cbOpen = [], cbExp = [], undAll = [], swOff = [], orders = [];
  const order = { out: 0, callback: 1, senior: 2, undecided: 3, active: 4 };
  for (const a of desks) {
    const handAdded = new Set(arr(a.af).map(f => f.id)), fo = obj(a.fo), log = arr(a.lg), fs = arr(a.rf), ords = arr(a.ro).filter(o => !/cancel|return/i.test(o.status || ''));
    const target = (obj(a.target).calls | 0) || R.DEFAULT_TARGET, cap = Math.max(1, Math.floor(target * R.CB_SHARE));
    const byId = new Map();
    // farmers in lists already uploaded to this desk (the desk's saved report can be older than the last upload)
    const seenF = new Set(fs.map(f => f.id)); arr(a.uf).concat(arr(a.af)).forEach(f => { if (f.id && !seenF.has(f.id)) { seenF.add(f.id); fs.push(f) } });
    fs.forEach(f => { if (!f.id) return; const r = put('Desk', { id: f.id, name: f.name, phone: f.phone, village: f.village, district: f.district, crop: /^crop not known$/i.test(str(f.crop)) ? '' : f.crop, variety: f.variety, sow: f.sow, acres: f.acres, source: handAdded.has(f.id) ? 'Agronomist' : '' }); r.ags.add(a.name); r.agIds.add(a.id); if (!r.desk.has(a.id)) r.desk.set(a.id, { fid: f.id, tag: '' }); byId.set(f.id, r) });
    const A = { id: a.id, name: a.name, active: a.active, target, cap, byId };
    const cl = new Map(); log.filter(isCall).forEach(l => { if (!l.f) return; calls.push(Object.assign({ ag: a.name, agId: a.id, r: byId.get(l.f) }, l)); (cl.get(l.f) || cl.set(l.f, []).get(l.f)).push(l) });
    ords.forEach(o => { const r = byId.get(o.f); if (!r) return; orders.push({ r, f: o.f, date: str(o.date).slice(0, 10), value: +o.value || 0, ag: a.name, agId: a.id }); r.ordered = true; r.orders++; r.ordDates.push(str(o.date).slice(0, 10)); if ((o.date || '') > r.lastOrder) r.lastOrder = o.date || '' });
    A.orders = ords;
    const acl = obj(a.acl), aclT = acl.at ? Date.parse(acl.at) || 0 : 0, aclTy = Array.isArray(acl.types) ? acl.types : ['Callback', 'Undecided', 'Pending call'];
    const fcl = new Map(), fclOut = new Map(); arr(a.fcl).forEach(c => { if (c && c.f && c.at) { fcl.set(c.f, Math.max(fcl.get(c.f) || 0, Date.parse(c.at) || 0)); if (c.out && str(c.at) > str(fclOut.get(c.f))) fclOut.set(c.f, str(c.at)) } });
    arr(a.nf).forEach(x0 => { const x = Object.assign({}, x0, obj(fo[x0.id])); if (!x.f || x.status === 'done') return; const r = byId.get(x.f);
      const ts = /^N\d+$/.test(str(x.id)) ? +str(x.id).slice(1) : 0; if (fcl.has(x.f) && (!ts || ts < fcl.get(x.f))) return; if (aclT && aclTy.includes('Callback') && (!ts || ts < aclT)) return;   // released by the admin (the desk closes it when it opens)
      if (/^switched off/i.test(str(x.reason || x.why))) { if (r) swOff.push({ r, ag: a.name }); return }   // switched off: out of the flow, no lock
      const it = Object.assign({ ag: a.name, agId: a.id, r }, x);
      if (x.due && x.due < lockFrom) { cbExp.push(it); return } cbOpen.push(it) });
    arr(a.und).forEach(u => { if (!u.f) return; if (u.ni && !u.closed && fclOut.has(u.f) && str(u.at).slice(0, 10) <= fclOut.get(u.f).slice(0, 10)) return;   // out of flow, put back in the funnel by the admin
      if (u.closed) { if (u.senior || starts(u.reason || str(u.note).split(':')[0], R.UND_SENIOR)) { const r = byId.get(u.f); if (r && str(u.at) > str(r.bsoDone)) r.bsoDone = str(u.at) } return }
      undAll.push(Object.assign({ ag: a.name, agId: a.id, r: byId.get(u.f) }, u)) });
    arr(a.ups).filter(u => !u.removed && !u.info && !u.seeded && u.at).forEach(u => { const d = locDay(u.at); arr(u.rows).forEach(x => lists.push({ day: d, fid: x.fid, pri: x.pri, reason: x.reason, list: u.name, ag: a.name, agId: a.id, r: byId.get(x.fid) })) });
    AG.push(A);
  }
  // last call and missed calls in a row, across every desk (same phone = same farmer), so moving to another agronomist does not reset the count
  const callsOf = new Map(); calls.forEach(c => { if (c.r) (callsOf.get(c.r) || callsOf.set(c.r, []).get(c.r)).push(c) });
  const hm = c => { const m = /(\d+):(\d+)\s*(am|pm)?/i.exec(str(c.at)); if (!m) return c.hr != null ? String(c.hr).padStart(2, '0') + ':00' : ''; let h = +m[1] % 12; if (/pm/i.test(m[3] || '')) h += 12; else if (!m[3] && c.hr != null) h = +c.hr; return String(h).padStart(2, '0') + ':' + m[2] };
  callsOf.forEach((L, r) => { L.sort((x, y) => (str(x.d) + hm(x)).localeCompare(str(y.d) + hm(y))); const last = L[L.length - 1];
    r.last = str(last.d); let t = 0; for (let i = L.length - 1; i >= 0 && L[i].out === 'Not reachable'; i--) t++; r.missed = t; r.connected = last.out !== 'Not reachable'; r.released = !!last.released; r.lastHr = last.hr });
  // last thing logged for a farmer on each desk (shown on the new list so the agronomist knows where they left off)
  const tagOf = (r, agId, t, when) => { if (!r) return; const d = r.desk.get(agId); if (d && (!d.when || when >= d.when)) { d.tag = t; d.when = when } };
  calls.forEach(c => tagOf(c.r, c.agId, c.out + (c.topic && c.topic !== 'Other' ? ' · ' + c.topic : '') + (c.note ? ': ' + str(c.note).slice(0, 80) : '') + ' (' + fd(c.d) + ')', str(c.d) + 'a'));
  undAll.forEach(u => tagOf(u.r, u.agId, 'Undecided · ' + (u.reason || str(u.note).slice(0, 80)) + ' (' + fd(u.at) + ')', str(u.at) + 'b'));
  // still pending on that desk: on a list there and not called since that list
  lists.forEach(x => { const d = x.r && x.r.desk.get(x.agId); if (d && x.day > (d.listDay || '')) d.listDay = x.day });
  calls.forEach(c => { const d = c.r && c.r.desk.get(c.agId); if (d && str(c.d) > (d.callDay || '')) d.callDay = str(c.d) });
  [...cbOpen, ...cbExp].forEach(x => tagOf(x.r, x.agId, 'Callback · ' + (x.reason || x.why || 'call back') + ' (due ' + fd(x.due) + ')', str(x.due || '') + 'c'));
  // 3. lanes: out of flow > callback (locked) > senior (BSO) > undecided (back in funnel) > active
  const setLane = (r, lane, why, ag) => { if (r && order[lane] < order[r.lane]) { r.lane = lane; r.why = why; r.owner = ag } };
  undAll.forEach(u => { const topic = u.reason || str(u.note).split(':')[0]; if (!u.ni && u.r && starts(topic, ['Already bought', 'Buys from local shop']) && str(u.at) > u.r.elseAt) u.r.elseAt = str(u.at).slice(0, 10) });
  undAll.forEach(u => { const topic = u.reason || str(u.note).split(':')[0];
    if (u.ni) setLane(u.r, 'out', u.oof || starts(topic, R.NOT_REACHABLE_OUT) ? 'Not reachable' : 'Not interested', u.ag);
    else if (u.senior || starts(topic, R.UND_SENIOR)) setLane(u.r, 'senior', topic, u.ag); else setLane(u.r, 'undecided', topic, u.ag) });
  swOff.forEach(x => setLane(x.r, 'out', 'Not reachable', x.ag));
  cbOpen.forEach(x => setLane(x.r, 'callback', x.due <= day ? 'Due ' + fd(x.due) : 'Booked ' + fd(x.due), x.ag));
  // farmers who came back into the active funnel on their own: callback date gone, released after a 2nd callback ask, BSO done, order wait over
  cbExp.forEach(x => { if (x.r && x.r.lane === 'active' && !x.r.back) x.r.back = 'Callback date gone (' + fd(x.due) + ')' });
  const ow = addDays(day, -cfg.z.orderDays), ow30 = addDays(day, -30);
  F.forEach(r => { if (r.lane !== 'active' && r.lane !== 'undecided') return;
    if (!r.back && r.released) r.back = 'Released after a 2nd callback ask';
    if (!r.back && r.bsoDone) r.back = 'Senior / BSO done (' + fd(r.bsoDone) + ')';
    if (!r.back && r.lastOrder && r.lastOrder < ow && r.lastOrder >= ow30) r.back = 'Order wait over (ordered ' + fd(r.lastOrder) + ')' });

  // 4. district filter
  const all = [...F.values()]; all.forEach(r => { const d = distKey(r.district); dists.set(d, (dists.get(d) || 0) + 1) });
  const inD = r => !want || (r && distKey(r.district) === want);
  const farmers = all.filter(inD);

  // 5. priority engine over the active funnel
  // scored as of the day picked on the Priority box (k counts from that day); today by default
  const scoreDay = /^\d{4}-\d{2}-\d{2}$/.test(str(asof)) ? asof : day;
  const today = (() => { const [y, m, d] = scoreDay.split('-').map(Number); return new Date(y, m - 1, d) })();
  const mx = (a, b) => str(a) > str(b) ? str(a) : str(b);
  // orders: the sheet's count, plus desk orders placed after the sheet was uploaded (earlier desk orders are already in the sheet); no sheet → desk orders
  const sheetDay = S0 => S0 && S0.at ? locDay(S0.at) : '', listDay = sheetDay(active);
  const ordersOf = r => r.srcs.has('Active list') && listDay ? r.ord0 + r.ordDates.filter(d => d > listDay).length : Math.max(r.orders, r.ord0);
  farmers.forEach(r => { if (r.lane !== 'active' && r.lane !== 'undecided') return;
    const deskNewer = !!r.last && r.last >= r.lc0;   // the last call on a desk is newer than the sheet's: its result counts, else the sheet's
    const sc = core.scoreFarmer({ id: r.id, name: r.name, source: r.source, crop: r.crop, variety: r.variety, croptype: r.croptype, land: r.acres, defland: 1, dos: r.sow, lastcalled: mx(r.last, r.lc0),
      connected: deskNewer ? (r.connected === false ? 'no' : '') : r.conn0, missed: deskNewer ? r.missed : r.miss0, lastorder: mx(r.lastOrder, r.lo0), orders: ordersOf(r),
      onb: r.onb0, onbdate: r.onbd0, boughtelse: r.elseAt }, STAGES, today);
    r.s = sc; r.noPop = r.s.checks.includes('Crop not in POP data') || r.s.checks.includes('Crop missing'); r.waMissed = r.connected === false && r.missed >= cfg.z.maxMissed && sc.gate === 0 });
  return { day, scoreDay, today, listRecs, all, P, want, dists, farmers, AG, orders: orders.filter(o => inD(o.r)), calls: calls.filter(c => inD(c.r)),
    lists: lists.filter(x => inD(x.r)), cbOpen: cbOpen.filter(x => inD(x.r)), cbExp: cbExp.filter(x => inD(x.r)), undAll: undAll.filter(x => inD(x.r)), active, onboard };
}

const fmt0 = n => (+n || 0).toLocaleString('en-IN');
const tierOf = r => r.s && !r.noPop ? r.s.tier : '';
// Why the tab's tiers differ from scoring the uploaded sheet alone (the "Farmer call priority" page)
function compareSheet(S) {
  if (!S.listRecs.length) return null;
  const T = ['Call first', 'Call next', 'Capacity only', 'Skip'], sheet = Object.fromEntries(T.map(t => [t, 0])), here = Object.fromEntries(T.map(t => [t, 0]));
  const why = { district: 0, callback: 0, senior: 0, out: 0, noPop: 0, newer: 0, filled: 0, dup: 0 }, seen = new Set();
  S.listRecs.forEach(({ x, r }) => {
    const sh = core.scoreFarmer({ id: x.id, source: x.source, crop: x.crop, variety: x.variety, croptype: x.croptype, land: x.acres, dos: x.sow, lastcalled: x.lastCalled, lastorder: x.lastOrder, orders: x.orders, connected: x.connected, missed: x.missed, onb: x.onb, onbdate: x.onbdate }, STAGES, S.today);
    sheet[sh.tier]++;
    if (seen.has(r.k)) { why.dup++; return } seen.add(r.k);
    if (S.want && distKey(r.district) !== S.want) { why.district++; return }
    if (r.lane === 'callback' || r.lane === 'senior' || r.lane === 'out') { why[r.lane]++; return }
    if (!r.s) return; if (r.noPop) { why.noPop++; return }
    if (r.s.tier !== sh.tier) { if (str(r.last) > str(x.lastCalled) || str(r.lastOrder) > str(x.lastOrder) || r.orders > (+x.orders || 0)) why.newer++; else why.filled++ }
  });
  S.farmers.forEach(r => { if (r.s && !r.noPop) here[r.s.tier]++ });
  const extra = S.farmers.filter(r => r.s && !r.noPop && !r.srcs.has('Active list')).length;
  return { sheet, here, rows: S.listRecs.length, extra, why };
}
// new onboard farmers: POP = crop, variety, sowing date, land
const popState = x => { const n = [x.crop, x.variety, x.dos, x.land != null && x.land !== '' ? 1 : ''].filter(v => str(v)).length; return [n === 4 ? 'full' : n ? 'part' : 'none', n] };
const onboardRows = S => arr(S.onboard && S.onboard.rows).filter(x => !S.want || distKey(x.district || 'Barabanki') === S.want);
const p10 = v => digits(v).slice(-10);
// new onboard farmers shown inside Active farmers (kept as their own uploaded list, not merged): those already in the funnel count once
const onboardExtra = (S, AF) => { const have = new Set(); AF.forEach(r => { if (p10(r.phone).length === 10) have.add(p10(r.phone)); have.add('id:' + str(r.id)) });
  return onboardRows(S).filter(x => !(p10(x.phone).length === 10 ? have.has(p10(x.phone)) : have.has('id:' + str(x.id)))) };
const desksOf = S => { const m = new Map(); S.farmers.forEach(r => { if (r.ags.size && digits(r.phone)) m.set(digits(r.phone), [...r.ags].join(', ')) }); return m };
const inPer = (d, P) => d && d >= P.from && d <= P.to;

async function flow(p) {
  const S = await snapshot(p), FF = S.farmers, P = S.P;
  const n = L => FF.filter(L).length, act = r => r.lane === 'active' || r.lane === 'undecided';
  const callsP = S.calls.filter(c => inPer(c.d, P)), listP = S.lists.filter(x => inPer(x.day, P));
  const ordersP = S.AG.reduce((t, a) => t + a.orders.filter(o => inPer(o.date, P) && (!S.want || (a.byId.get(o.f) && distKey(a.byId.get(o.f).district) === S.want))).length, 0);
  const sum = { farmers: FF.length, active: n(act), undecided: n(r => r.lane === 'undecided'), callback: n(r => r.lane === 'callback'), senior: n(r => r.lane === 'senior'), out: n(r => r.lane === 'out'),
    ordered: n(r => r.ordered), notInterested: n(r => r.lane === 'out' && r.why === 'Not interested'), notReachable: n(r => r.lane === 'out' && r.why === 'Not reachable'),
    dueToday: S.cbOpen.filter(x => x.due <= S.day).length, rolled: S.AG.reduce((t, a) => { const d = S.cbOpen.filter(x => x.agId === a.id && x.due <= S.day).length; return t + Math.max(0, d - a.cap) }, 0),
    onDesks: FF.filter(r => r.ags.size).length };
  return { day: S.day, period: P, district: S.want, districts: [...S.dists.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n), summary: sum,
    uploads: { active: S.active ? { fileName: S.active.fileName, at: S.active.at, rows: S.active.rows.length } : null, onboard: S.onboard ? { fileName: S.onboard.fileName, at: S.onboard.at, rows: S.onboard.rows.length } : null },
    boxes: { master: FF.length, active: sum.active, funnel: sum.active, priority: n(r => act(r) && tierOf(r) === 'Call first'), callNext: n(r => act(r) && tierOf(r) === 'Call next'), capacity: n(r => act(r) && tierOf(r) === 'Capacity only'), scoreDay: S.scoreDay, onboard: onboardRows(S).length,
      today: new Set(listP.map(x => x.ag + '|' + x.fid)).size, desks: S.AG.filter(a => a.active).length, outcomes: callsP.length, orders: ordersP,
      bolna: n(r => act(r) && r.noPop), whatsapp: n(r => act(r) && (tierOf(r) === 'Capacity only' || r.waMissed)), out: sum.out, callbacks: S.cbOpen.length, senior: sum.senior } };
}

// "Make the lists": the agronomists and the tiers (with their counts) an admin can pick from
const LIST_TIERS = ['Call first', 'Call next', 'Capacity only'], TIER_PRI = { 'Call first': 'high', 'Call next': 'med', 'Capacity only': 'low' };
const builderOf = S => ({ agronomists: S.AG.filter(a => a.active).map(a => ({ id: a.id, name: a.name })), newPer: 20, tiers: LIST_TIERS.map(t => ({ key: t, n: S.farmers.filter(r => r.s && !r.noPop && r.s.tier === t).length })) });

const NODES = {
  master(S, p) {
    const q = str(p.q).toLowerCase(), f = p.f || 'all', srcs = ['Desk', 'Active list', 'New onboard'];
    const keep = r => f === 'all' || r.srcs.has(f);
    const rows = S.farmers.filter(r => keep(r) && matchQ(q, r.id, r.name, r.village, r.crop, r.phone)).map(r => [r.id, r.name, r.phone, r.village || '–', r.district || '–', r.crop || '–', [...r.srcs].join(' · '), [...r.ags].join(', ') || '–']);
    return { title: 'Farmer data', blurb: 'Every farmer the flow knows: farmers on the agronomist desks and the uploaded active farmer list. A farmer on two desks or in two lists counts once (same phone).',
      summary: srcs.map(s => ({ label: s, value: S.farmers.filter(r => r.srcs.has(s)).length })),
      filters: [{ key: 'all', label: 'All', n: S.farmers.length }, ...srcs.map(s => ({ key: s, label: s, n: S.farmers.filter(r => r.srcs.has(s)).length }))], f,
      columns: ['ID', 'Farmer', 'Phone', 'Village', 'District', 'Crop', 'From', 'Agronomist'], ...paginate(rows, p) };
  },
  active(S, p) {
    // only farmers who can be called: callbacks (locked), senior / BSO and out-of-flow farmers drop out by themselves and come back when the lock ends
    const q = str(p.q).toLowerCase(), f = p.f || 'all', A = S.active, AF = S.farmers.filter(r => r.lane === 'active' || r.lane === 'undecided');
    const L = { all: () => true, desk: r => r.ags.size > 0, notdesk: r => !r.ags.size, back: r => !!r.back, undecided: r => r.lane === 'undecided' };
    const lab = r => r.back ? chip('Back · ' + r.back, 'blue') : r.lane === 'undecided' ? chip('Undecided, back in funnel' + (r.why ? ' · ' + r.why : ''), 'green') : isOB(r) ? chip('New onboard · not on a desk yet', 'warm') : chip(r.ags.size ? 'Active' : 'Active · not on a desk yet', 'green');
    const OB = onboardRows(S), on = desksOf(S), isOB = r => r.srcs.has('New onboard') && !r.srcs.has('Active list') && !r.srcs.has('Desk'), obIn = AF.filter(isOB).length, obLocked = S.farmers.filter(r => r.srcs.has('New onboard') && !(r.lane === 'active' || r.lane === 'undecided')).length;
    const obRow = x => { const [k, n] = popState(x), d = on.get(digits(x.phone)); return [x.id, x.name, x.phone || '–', x.village || '–', x.crop || '–', x.dos ? fd(x.dos) : '–', x.land ?? '–', d || '–', '–', chip('New onboard · POP ' + n + '/4', k === 'full' ? 'green' : k === 'part' ? 'warm' : 'mute')] };
    const fr = r => [r.id, r.name, r.phone, r.village || '–', r.crop || '–', r.sow ? fd(r.sow) : '–', r.acres ?? '–', [...r.ags].join(', ') || '–', fd(r.last), lab(r)];
    const mq = x => matchQ(q, x.id, x.name, x.village, x.crop, x.phone);
    const rows = f === 'onboard' ? AF.filter(r => isOB(r) && mq(r)).map(fr) : f === 'funnel' ? AF.filter(r => !isOB(r) && mq(r)).map(fr) : AF.filter(r => (L[f] || L.all)(r) && mq(r)).map(fr);
    const locked = S.farmers.filter(r => r.lane === 'callback' || r.lane === 'senior').length, out = S.farmers.filter(r => r.lane === 'out').length;
    return { title: 'Active farmers · active funnel', blurb: 'Only farmers who can be called right now. Updated live: a farmer on a callback or with the senior agronomist (BSO) drops out, and comes back by themselves when the callback date is gone, after a 2nd callback ask, when BSO is done or when the order wait ends. '
      + fmt0(locked) + ' locked and ' + fmt0(out) + ' out of the flow are not in this list. '
      + (A ? 'Active farmer list: ' + A.fileName + ' (' + A.rows.length.toLocaleString('en-IN') + ' rows, uploaded ' + new Date(A.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) + '), plus the farmers on the desks. ' : 'No active farmer list uploaded yet: these are the farmers on the agronomist desks. ')
      + 'Uploading a sheet replaces the previous list; desks are not changed. New onboard farmers (' + fmt0(OB.length) + ' uploaded) are part of this one pool and counted once (same phone): ' + fmt0(obIn) + ' can be called, ' + fmt0(obLocked) + ' are locked or out on a desk. The priority engine scores all of them; those it cannot read (no crop or sowing date) fill the 20 new onboard places of each list.',
      upload: 'active', upload2: 'onboard', summary: [{ label: 'Active farmers (all)', value: AF.length }, { label: 'From the active list / desks', value: AF.length - obIn }, { label: 'New onboard (callable)', value: obIn }, { label: 'Came back by themselves', value: AF.filter(L.back).length }, { label: 'Not on a desk yet', value: AF.filter(L.notdesk).length }, { label: 'Locked / out (not listed)', value: locked + out }],
      filters: [{ key: 'all', label: 'All active', n: AF.length }, { key: 'funnel', label: 'Active list / desks', n: AF.length - obIn }, { key: 'onboard', label: 'New onboard', n: obIn }].concat([['back', 'Came back'], ['undecided', 'Undecided back'], ['desk', 'On a desk'], ['notdesk', 'Not on a desk']].map(([k, l]) => ({ key: k, label: l, n: AF.filter(L[k]).length }))), f,
      columns: ['ID', 'Farmer', 'Phone', 'Village', 'Crop', 'Sowing', 'Land', 'Agronomist', 'Last called', 'Where now'], ...paginate(rows, p) };
  },
  priority(S, p) {
    const q = str(p.q).toLowerCase(), f = p.f || 'Call first', T = ['Call first', 'Call next', 'Capacity only', 'Skip'];
    const pool = S.farmers.filter(r => r.s && !r.noPop), cnt = t => pool.filter(r => r.s.tier === t).length;
    // Call first → orders: Call first farmers given on the lists in the period, and whether they ordered on or after the list day
    const P = S.P, isCF = x => /^(Call first|Callback · Call first|Reloaded · Call first|Callback · Call first)/.test(str(x.reason)) || /Call first · priority/.test(str(x.reason));
    const seenL = new Set(), CF = S.lists.filter(x => inPer(x.day, P) && isCF(x) && x.r).filter(x => { const k = x.agId + '|' + x.fid; if (seenL.has(k)) return false; seenL.add(k); return true }).sort((a, b) => b.day < a.day ? -1 : b.day > a.day ? 1 : 0);
    const ordOf = x => S.orders.filter(o => o.r === x.r && o.date >= x.day).sort((a, b) => a.date < b.date ? -1 : 1), calledOf = x => S.calls.some(c => c.r === x.r && c.agId === x.agId && str(c.d) >= x.day);
    const cfOrd = CF.filter(x => ordOf(x).length), cfVal = cfOrd.reduce((t, x) => t + ordOf(x).reduce((u, o) => u + o.value, 0), 0), cfCalled = CF.filter(calledOf);
    if (f === 'Orders') {
      const days = [...new Set(CF.map(x => x.day))].sort().reverse(), byDay = days.map(d => { const L = CF.filter(x => x.day === d), O = L.filter(x => ordOf(x).length); return fd(d) + ': ' + fmt0(O.length) + ' of ' + fmt0(L.length) + ' ordered' }).join(' · ');
      // farmers who ordered first, then called, then the rest; newest list day first inside each group
      const rank = x => ordOf(x).length ? 0 : calledOf(x) ? 1 : 2;
      const rows = CF.filter(x => matchQ(q, x.fid, x.r.name, x.r.crop, x.ag)).sort((a, b) => rank(a) - rank(b) || (b.day < a.day ? -1 : b.day > a.day ? 1 : 0)).map((x, i) => { const O = ordOf(x), v = O.reduce((t, o) => t + o.value, 0);
        return [i + 1, fd(x.day), x.r.id || x.fid, x.r.name || '–', x.ag, x.r.crop || '–', str(x.reason).split(' · ').slice(0, 2).join(' · '), calledOf(x) ? chip('Called', 'blue') : chip('Not called yet', 'mute'),
          O.length ? chip('Ordered ' + fd(O[0].date) + (O.length > 1 ? ' (+' + (O.length - 1) + ')' : '') + (v ? ' · ₹' + v.toLocaleString('en-IN') : ''), 'green') : chip('No order', 'mute')] });
      return { title: 'Call first → orders · ' + P.label, blurb: 'Call first farmers given on the call lists ' + P.label + ', and whether they ordered on or after the day they were listed (any agronomist). Change the period at the top (Today, Yesterday, 7 days, 30 days, All). '
        + (days.length ? 'By list day: ' + byDay + '.' : 'No Call first lists in this period.'), asof: S.scoreDay,
        summary: [{ label: 'Call first given', value: CF.length }, { label: 'Called', value: cfCalled.length }, { label: 'Ordered', value: cfOrd.length }, { label: 'Conversion %', value: CF.length ? Math.round(cfOrd.length * 1000 / CF.length) / 10 : 0 }, { label: 'Order value ₹', value: cfVal }],
        filters: T.map(t => ({ key: t, label: t, n: cnt(t) })).concat([{ key: 'Orders', label: 'Call first → orders', n: cfOrd.length }]), f,
        columns: ['#', 'List day', 'ID', 'Farmer', 'Agronomist', 'Crop', 'Why listed', 'Called', 'Order'], ...paginate(rows, p) };
    }
    const rows = pool.filter(r => r.s.tier === f && matchQ(q, r.id, r.name, r.village, r.crop)).sort((a, b) => b.s.priority - a.s.priority || (a.s.k ?? 999) - (b.s.k ?? 999))
      .map((r, i) => [i + 1, r.id, r.name, r.crop || '–', r.s.current || '–', r.s.next ? r.s.next + (r.s.k != null ? ' in ' + r.s.k + ' d' : '') : '–', r.s.priority, chip(r.s.tier, r.s.tier === 'Call first' ? 'hot' : r.s.tier === 'Call next' ? 'warm' : 'mute'), r.s.checks.filter(c => /ordered|called|connected|missed|No POP stage/i.test(c)).join(' · ') || '–', [...r.ags].join(', ') || '–']);
    const all = S.farmers.filter(r => r.s), chk = {}, miss = {};
    all.forEach(r => { r.s.checks.forEach(c => { const k = /^Source '/.test(c) ? 'Source … scored ' + c.split('scored ')[1] : /^Crop type '.*read as Vegetable$/.test(c) ? "Crop type … read as Vegetable" : /^Crop type .*from the crop$/.test(c) ? 'Crop type ' + (/missing/.test(c) ? 'missing' : '…') + ', read as ' + c.split('read as ')[1] : c; chk[k] = (chk[k] || 0) + 1 });
      if (r.noPop) { const c = r.crop || 'Crop not known'; miss[c] = (miss[c] || 0) + 1 } });
    const isOB = r => r.srcs.has('New onboard') && !r.srcs.has('Active list') && !r.srcs.has('Desk'), lockedOut = S.farmers.filter(r => !r.s).length;
    const who = 'Scored here: ' + fmt0(pool.length) + ' farmers (' + fmt0(pool.filter(r => !isOB(r)).length) + ' from the active list / desks, ' + fmt0(pool.filter(isOB).length) + ' new onboard). Left out: '
      + fmt0(lockedOut) + ' locked or out of the flow, and ' + fmt0(all.filter(r => r.noPop).length) + ' with no crop or a crop not in the POP data (they go to the new onboard places to fill POP). ';
    return { builder: builderOf(S), title: 'Priority engine · as of ' + fd(S.scoreDay), blurb: who + 'Priority = T × (' + cfg.w.l + '·L + ' + cfg.w.s + '·S + ' + cfg.w.r + '·R) × z for every active farmer who is not locked (callbacks and senior / BSO checks are left out). k (days to the next POP stage) counts from the day picked below: ' + cfg.t.ranges.map(g => g.from + '–' + g.to + ' days T ' + cfg.t[g.p]).join(', ') + ', any other k T ' + cfg.t.far + ' (a day in two ranges takes the higher). Call first ≥ ' + cfg.tiers.first + '; Call next ≥ ' + cfg.tiers.next + '; Capacity only > 0 (also in the WhatsApp box); Skip = 0. Pick which of these go on the call lists in "Make the lists" below.',
      asof: S.scoreDay, compare: compareSheet(S), scored: all.length, tiered: pool.length, noPop: all.filter(r => r.noPop).length, issues: all.filter(r => r.s.checks.length).length, checks: Object.entries(chk).sort((a, b) => b[1] - a[1]).map(([t, n]) => ({ t, n })), missing: Object.entries(miss).sort((a, b) => b[1] - a[1]).map(([t, n]) => ({ t, n })),
      summary: T.map(t => ({ label: t, value: cnt(t) })), filters: T.map(t => ({ key: t, label: t, n: cnt(t) })).concat([{ key: 'Orders', label: 'Call first → orders', n: cfOrd.length }]), f,
      columns: ['#', 'ID', 'Farmer', 'Crop', 'Stage now', 'Next stage', 'Priority', 'Tier', 'Why held back', 'Agronomist'], ...paginate(rows, p) };
  },
  onboard(S, p) {
    const q = str(p.q).toLowerCase(), f = p.f || 'all', B = S.onboard, L = onboardRows(S), on = desksOf(S);
    const cnt = k => L.filter(x => k === 'all' || popState(x)[0] === k).length, LB = { full: ['POP complete', 'green'], part: ['POP half filled', 'warm'], none: ['No POP yet', 'mute'] };
    const rows = L.filter(x => (f === 'all' || popState(x)[0] === f) && matchQ(q, x.id, x.name, x.crop, x.village, x.phone)).map(x => { const [k, n] = popState(x), d = on.get(digits(x.phone));
      return [x.id, x.name, x.phone || '–', x.village || '–', x.crop || '–', x.variety || '–', x.dos ? fd(x.dos) : '–', x.land ?? '–', chip(LB[k][0] + ' · ' + n + '/4', LB[k][1]), d ? chip('On desk · ' + d, 'blue') : chip('Not on a list yet', 'mute')] });
    return { title: 'New onboard farmers', blurb: (B ? 'Last upload: ' + B.fileName + ', ' + new Date(B.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) + '. ' : 'No new onboard farmers uploaded yet. ')
      + 'Newly onboarded farmers whose POP is half filled (crop known, variety, sowing date or land still missing). They fill 30% of each call list, next to the 70% from the priority engine; the agronomist completes the POP on the call. New uploads are added (same Farmer ID or phone is updated).',
      upload: 'onboard', summary: [{ label: 'New onboard', value: L.length }, { label: 'POP half filled', value: cnt('part') }, { label: 'POP complete', value: cnt('full') }, { label: 'Already on a desk', value: L.filter(x => on.has(digits(x.phone))).length }],
      filters: [{ key: 'all', label: 'All', n: cnt('all') }, { key: 'part', label: 'POP half filled', n: cnt('part') }, { key: 'full', label: 'POP complete', n: cnt('full') }, { key: 'none', label: 'No POP yet', n: cnt('none') }], f,
      columns: ['ID', 'Farmer', 'Phone', 'Village', 'Crop', 'Variety', 'DOS', 'Land', 'POP', 'Call list'], ...paginate(rows, p) };
  },
  today(S, p) {
    const q = str(p.q).toLowerCase(), f = p.f || 'all', P = S.P, L = S.lists.filter(x => inPer(x.day, P));
    const done = new Map(); S.calls.filter(c => inPer(c.d, P)).forEach(c => done.set(c.ag + '|' + c.f, c.out));
    const names = [...new Set(L.map(x => x.ag))].sort(), cnt = a => L.filter(x => a === 'all' || x.ag === a).length;
    const rows = L.filter(x => (f === 'all' || x.ag === f) && matchQ(q, x.fid, x.r && x.r.name, x.r && x.r.crop, x.list)).map((x, i) => { const o = done.get(x.ag + '|' + x.fid);
      return [i + 1, fd(x.day), x.fid, (x.r && x.r.name) || '–', x.ag, (x.r && x.r.crop) || '–', chip({ high: 'High', med: 'Medium', low: 'Low' }[x.pri] || 'Medium', x.pri === 'high' ? 'hot' : x.pri === 'low' ? 'mute' : 'warm'), x.list || '–', o ? chip(o, o === 'Ordered' ? 'green' : o === 'Not reachable' ? 'hot' : 'blue') : chip('To call', 'mute')] });
    return { builder: builderOf(S), title: "Call lists · " + P.label, blurb: 'Lists uploaded to the agronomist desks ' + P.label + ', farmer by farmer, with the latest call result. Each agronomist sees only their own list. Change the day at the top.',
      summary: [{ label: 'Farmers on lists', value: L.length }, { label: 'Called', value: L.filter(x => done.has(x.ag + '|' + x.fid)).length }, { label: 'Still to call', value: L.filter(x => !done.has(x.ag + '|' + x.fid)).length }],
      filters: [{ key: 'all', label: 'All desks', n: cnt('all') }, ...names.map(a => ({ key: a, label: a, n: cnt(a) }))], f,
      columns: ['#', 'List day', 'ID', 'Farmer', 'Agronomist', 'Crop', 'Priority', 'List', 'Result'], ...paginate(rows, p) };
  },
  desks(S, p) {
    const P = S.P, dIn = (a, fid) => { const r = a.byId.get(fid); return !S.want || (r && distKey(r.district) === S.want) };
    const rows = S.AG.map(a => { const c = S.calls.filter(x => x.agId === a.id && inPer(x.d, P)), con = c.filter(x => x.out !== 'Not reachable'), due = S.cbOpen.filter(x => x.agId === a.id && x.due <= S.day).length;
      return [a.name + (a.active ? '' : ' (off)'), a.target, c.length, con.length, a.orders.filter(o => inPer(o.date, P) && dIn(a, o.f)).length, S.cbOpen.filter(x => x.agId === a.id).length, due + ' / cap ' + a.cap, Math.max(0, due - a.cap), S.lists.filter(x => x.agId === a.id && inPer(x.day, P)).length] });
    return { title: 'Agronomist desks · ' + P.label, blurb: 'Calls, connected calls and orders ' + P.label + '. Callbacks due today come first on each list, at most 40% of the agronomist\'s call target; the rest roll to tomorrow.',
      summary: [{ label: 'Agronomists', value: S.AG.filter(a => a.active).length }, { label: 'Calls', value: S.calls.filter(x => inPer(x.d, P)).length }, { label: 'Connected', value: S.calls.filter(x => inPer(x.d, P) && x.out !== 'Not reachable').length }],
      columns: ['Agronomist', 'Call target', 'Calls', 'Connected', 'Orders', 'Open callbacks', 'Due today', 'Roll to tomorrow', 'On lists'], ...paginate(rows, p) };
  },
  outcomes(S, p) {
    const q = str(p.q).toLowerCase(), f = p.f || 'all', P = S.P, C = S.calls.filter(c => inPer(c.d, P)), outs = ['Ordered', 'Callback', 'Undecided', 'Not interested', 'Not reachable'];
    const goes = c => c.out === 'Ordered' ? 'Active funnel' : c.out === 'Callback' ? (c.released ? 'Active funnel (released)' : 'Callback queue') : c.out === 'Not interested' ? 'Out of flow'
      : c.out === 'Not reachable' ? (/out of the flow/.test(c.note || '') ? 'Out of flow' : /missed calls in a row/.test(c.note || '') ? 'WhatsApp (' + cfg.z.missRest + ' days)' : 'Next day') : starts(c.topic, R.UND_SENIOR) ? 'Senior (BSO)' : starts(c.topic, R.UND_OUT) ? 'Out of flow' : 'Active funnel';
    const cnt = o => C.filter(c => o === 'all' || c.out === o).length;
    const rows = C.filter(c => (f === 'all' || c.out === f) && matchQ(q, c.f, c.r && c.r.name, c.ag, c.note)).sort((a, b) => str(b.d + (b.at || '')).localeCompare(str(a.d + (a.at || ''))))
      .map(c => [fd(c.d) + (c.at ? ', ' + c.at : ''), c.f, (c.r && c.r.name) || '–', c.ag, chip(c.out, c.out === 'Ordered' ? 'green' : c.out === 'Callback' ? 'warm' : c.out === 'Not interested' ? 'mute' : c.out === 'Not reachable' ? 'hot' : 'blue'), goes(c), c.note || '–']);
    // which time of day farmers pick up: calls by the hour they were made, and the share that connected
    const SL = [['Before 12 PM', h => h < 12], ['12–4 PM', h => h >= 12 && h < 16], ['4 PM and later', h => h >= 16]];
    const byHr = SL.map(([lbl, inS]) => { const L = C.filter(c => c.hr != null && c.hr !== '' && inS(+c.hr)), ok = L.filter(c => c.out !== 'Not reachable').length; return { lbl, n: L.length, pct: L.length ? Math.round(ok * 100 / L.length) : null } });
    const hrTxt = byHr.filter(x => x.n).map(x => x.lbl + ': ' + x.pct + '% picked up (' + fmt0(x.n) + ' calls)').join(' · ');
    return { title: 'Call outcomes · ' + P.label, blurb: 'What the agronomists logged ' + P.label + ', and where each farmer goes next.' + (hrTxt ? ' By time of day: ' + hrTxt + '.' : ''), byHour: byHr,
      summary: outs.map(o => ({ label: o, value: cnt(o) })).concat(byHr.filter(x => x.n).map(x => ({ label: 'Picked up % · ' + x.lbl, value: x.pct }))),
      filters: [{ key: 'all', label: 'All', n: cnt('all') }, ...outs.map(o => ({ key: o, label: o, n: cnt(o) }))], f, columns: ['When', 'ID', 'Farmer', 'Agronomist', 'Outcome', 'Goes to', 'Note'], ...paginate(rows, p) };
  },
  bolna(S, p) { const q = str(p.q).toLowerCase(), L = S.farmers.filter(r => r.s && r.noPop && matchQ(q, r.id, r.name, r.crop));
    return { title: 'Bolna AI · no POP', blurb: 'Active farmers whose crop is missing or has no POP data. The Bolna AI call collects crop, variety, sowing date and land once.', summary: [{ label: 'Farmers', value: L.length }],
      columns: ['ID', 'Farmer', 'Phone', 'Village', 'Crop', 'Agronomist'], ...paginate(L.map(r => [r.id, r.name, r.phone, r.village || '–', r.crop || '(no crop)', [...r.ags].join(', ') || '–']), p) } },
  whatsapp(S, p) { const q = str(p.q).toLowerCase(), f = p.f || 'all', act = r => r.lane === 'active' || r.lane === 'undecided';
    const cap = S.farmers.filter(r => act(r) && tierOf(r) === 'Capacity only'), mis = S.farmers.filter(r => act(r) && r.waMissed), all = [...new Set([...mis, ...cap])];
    const L = (f === 'missed' ? mis : f === 'capacity' ? cap : all).filter(r => matchQ(q, r.id, r.name, r.crop)).sort((a, b) => (b.waMissed ? 1 : 0) - (a.waMissed ? 1 : 0) || b.s.priority - a.s.priority);
    return { title: 'WhatsApp · capacity only and 3 missed calls', blurb: 'Priority above 0 but not Call first or Call next, and farmers whose last ' + cfg.z.maxMissed + ' calls in a row did not connect (off the call lists for ' + cfg.z.missRest + ' days, then one more try at a different time): a WhatsApp message instead of a call. Sending is not connected yet; the list is ready.',
      summary: [{ label: 'Farmers', value: all.length }, { label: cfg.z.maxMissed + ' missed calls in a row', value: mis.length }, { label: 'Capacity only', value: cap.length }],
      filters: [{ key: 'all', label: 'All', n: all.length }, { key: 'missed', label: cfg.z.maxMissed + '+ missed calls', n: mis.length }, { key: 'capacity', label: 'Capacity only', n: cap.length }], f,
      columns: ['ID', 'Farmer', 'Phone', 'Village', 'Crop', 'Priority', 'Why'], ...paginate(L.map(r => [r.id, r.name, r.phone, r.village || '–', r.crop || '–', r.s.priority, r.waMissed ? chip(r.missed + ' missed calls in a row · last ' + fd(r.last), 'hot') : chip('Capacity only', 'mute')]), p) } },
  out(S, p) { const q = str(p.q).toLowerCase(), f = p.f || 'all', L = S.farmers.filter(r => r.lane === 'out'), cnt = k => L.filter(r => k === 'all' || r.why === k).length;
    return { title: 'Out of flow (closed)', blurb: 'Not interested, asked not to call, not a farmer, no reason given; or not reachable (wrong number, number not in use). Never called again.',
      summary: [{ label: 'Not interested', value: cnt('Not interested') }, { label: 'Not reachable', value: cnt('Not reachable') }],
      filters: [{ key: 'all', label: 'All', n: cnt('all') }, { key: 'Not interested', label: 'Not interested', n: cnt('Not interested') }, { key: 'Not reachable', label: 'Not reachable', n: cnt('Not reachable') }], f,
      columns: ['ID', 'Farmer', 'Phone', 'Village', 'Crop', 'Agronomist', 'Last called', 'Why'], ...paginate(L.filter(r => (f === 'all' || r.why === f) && matchQ(q, r.id, r.name, r.crop)).map(r => [r.id, r.name, r.phone, r.village || '–', r.crop || '–', r.owner || '–', fd(r.last), chip(r.why, 'mute')]), p) } },
  callbacks(S, p) {
    const q = str(p.q).toLowerCase(), f = p.f || 'all', d = S.day;
    const L = [...S.cbOpen.map(x => Object.assign({ st: x.due < d ? 'overdue' : x.due === d ? 'today' : 'upcoming' }, x)), ...S.cbExp.map(x => Object.assign({ st: 'expired' }, x))];
    const cnt = k => L.filter(x => k === 'all' ? x.st !== 'expired' : x.st === k).length, lbl = { overdue: ['Overdue', 'hot'], today: ['Due today', 'warm'], upcoming: ['Upcoming', 'green'], expired: ['Date gone · lock off', 'mute'] };
    const rows = L.filter(x => (f === 'all' ? x.st !== 'expired' : x.st === f) && matchQ(q, x.f, x.r && x.r.name, x.ag)).sort((a, b) => (a.due || '') < (b.due || '') ? -1 : 1)
      .map(x => [x.f, (x.r && x.r.name) || '–', (x.r && x.r.crop) || '–', x.ag, fd(x.due) + (x.time ? ', ' + x.time : ''), chip(...lbl[x.st]), x.why || x.reason || '–']);
    return { title: 'Callback queue (locked)', blurb: `Locked to the agronomist who set it, date at most ${R.CB_MAX_DAYS} days ahead. Due callbacks are at most ${Math.round(R.CB_SHARE * 100)}% of the day (rest roll over, oldest first). A 2nd ask again, or ${R.CB_EXPIRE_DAYS} days past the date without a call, lets go of the lock.`,
      summary: [{ label: 'Open', value: cnt('all') }, { label: 'Due today', value: cnt('today') }, { label: 'Overdue', value: cnt('overdue') }, { label: 'Date gone', value: cnt('expired') }],
      filters: [['all', 'All open'], ['today', 'Due today'], ['overdue', 'Overdue'], ['upcoming', 'Upcoming'], ['expired', 'Date gone']].map(([k, l]) => ({ key: k, label: l, n: cnt(k) })), f,
      columns: ['ID', 'Farmer', 'Crop', 'Agronomist', 'Call back on', 'Status', 'Reason'], ...paginate(rows, p) };
  },
  senior(S, p) { const q = str(p.q).toLowerCase(), L = S.farmers.filter(r => r.lane === 'senior' && matchQ(q, r.id, r.name, r.crop));
    return { title: 'Senior → BSO', blurb: 'Undecided because the price feels high, a trust issue or the farmer needs a demo: the senior agronomist (BSO) follows up, then the farmer is back in the active funnel.', summary: [{ label: 'Referred', value: L.length }],
      columns: ['ID', 'Farmer', 'Phone', 'Crop', 'Agronomist', 'Reason'], ...paginate(L.map(r => [r.id, r.name, r.phone, r.crop || '–', r.owner || '–', r.why]), p) } }
};

// ---------- build each agronomist's list: the picked tiers (Call first by default; split equally, highest priority first) + 20 new onboard farmers each ----------
function buildPlan(S, o) {
  const selIds = new Set(String(o.agros || '').split(',').map(Number).filter(Boolean)), sel = S.AG.filter(a => a.active && selIds.has(a.id));
  const np = o.newPer === undefined || o.newPer === null || o.newPer === '' ? 20 : +o.newPer, newPer = isFinite(np) ? Math.max(0, Math.min(200, Math.round(np))) : 20;
  const yes = v => v === true || v === '1' || v === 1, allowOther = yes(o.allowOther), takeBack = yes(o.takeBack), reload = yes(o.reload), cbPri = yes(o.cbPri);
  // tiers on the lists; none sent = Call first. maxPer: most priority farmers per agronomist, 0 = no limit
  const tiers = o.tiers == null ? ['Call first'] : LIST_TIERS.filter(t => String(o.tiers).split(',').includes(t)), mp = +o.maxPer, maxPer = isFinite(mp) && mp > 0 ? Math.min(500, Math.round(mp)) : 0;
  const full = a => !!maxPer && a.cf >= maxPer;
  const byPhone = new Map(); S.all.forEach(r => { const d = digits(r.phone); if (d.length === 10) byPhone.set(d, r) });
  const agName = new Map(S.AG.map(a => [a.id, a.name]));
  const out = sel.map(a => ({ id: a.id, name: a.name, rows: [], cf: 0, byTier: {}, back: 0, nw: 0, cb: 0, rl: 0 })), byAg = new Map(out.map(a => [a.id, a]));
  const skip = { onSelected: 0, pending: 0, takenBack: 0, onOther: 0, noPhone: 0, reloaded: 0, callbacks: 0, overMax: 0 }, onOtherBy = {}, taken = new Set();
  const pool = S.farmers.filter(r => r.s && !r.noPop && tiers.includes(r.s.tier)).sort((a, b) => b.s.priority - a.s.priority || (a.s.k ?? 999) - (b.s.k ?? 999));
  const add = (A, r, x) => { A.cf++; A.byTier[r.s.tier] = (A.byTier[r.s.tier] || 0) + 1; A.rows.push(Object.assign({ tier: r.s.tier }, x)) };
  const reasonOf = r => r.s.tier + ' · priority ' + r.s.priority + (r.s.next ? ' · ' + r.s.next + (r.s.k != null ? ' in ' + r.s.k + (r.s.k === 1 ? ' day' : ' days') : '') : '');
  // inside the list: a farmer who had a callback goes to the agronomist who held it (when ticked), tagged Callback
  const cbOwner = new Map(); arr(S.cbExp).concat(arr(S.cbOpen)).forEach(x => { if (x.r && (!cbOwner.has(x.r) || str(x.due) > str(cbOwner.get(x.r).due))) cbOwner.set(x.r, x) });
  // one tier at a time, so a lower tier only takes the places a higher one left
  if (out.length) tiers.forEach(tier => { const fresh = [];
  pool.filter(r => r.s.tier === tier).forEach(r => {
    const ph = digits(r.phone); if (ph.length !== 10) { skip.noPhone++; return } if (taken.has(ph)) return;
    const cx = cbPri && cbOwner.get(r), CA = cx && byAg.get(cx.agId);
    if (CA) { if (full(CA)) { skip.overMax++; return } const d = r.desk.get(cx.agId) || {}; taken.add(ph); skip.callbacks++; CA.cb++;
      add(CA, r, { kind: 'cb', ph, fid: d.fid || cx.f, f: { name: r.name, crop: r.crop }, reason: 'Callback · ' + reasonOf(r) + (cx.why ? ' · Callback was: ' + str(cx.why).slice(0, 80) : '') + (cx.due ? ' (' + fd(cx.due) + ')' : '') }); return }
    const R = byPhone.get(ph) || r, ids = [...R.agIds], mine = ids.filter(id => selIds.has(id));
    if (mine.length) {
      if (!takeBack) { skip.onSelected++; return }
      const d0 = R.desk.get(mine[0]) || {}, pend = d0.listDay && d0.listDay >= (d0.callDay || '');
      if (pend && !reload) { skip.pending++; return }   // already on a list there, not called yet
      if (full(byAg.get(mine[0]))) { skip.overMax++; return }
      if (pend) { const A = byAg.get(mine[0]); taken.add(ph); skip.reloaded++; A.rl++;   // reloaded onto the new list (the desk shows the farmer once)
        add(A, r, { kind: 'reload', ph, fid: d0.fid, f: { name: r.name, crop: r.crop }, reason: 'Reloaded · ' + reasonOf(r) + ' · was waiting on an earlier list' }); return }
      // put back on the same agronomist: their old callbacks / undecided are closed, the new list says where they left off
      const A = byAg.get(mine[0]), d = R.desk.get(mine[0]) || {}; taken.add(ph); skip.takenBack++; A.back++;
      add(A, r, { kind: 'back', ph, fid: d.fid, f: { name: r.name, crop: r.crop }, reason: reasonOf(r) + (d.tag ? ' · Last time: ' + d.tag : '') }); return }
    if (ids.length && !allowOther) { skip.onOther++; ids.forEach(id => { const n = agName.get(id) || '?'; onOtherBy[n] = (onOtherBy[n] || 0) + 1 }); return }
    taken.add(ph); fresh.push(r) });
  // fresh farmers go to whoever has the fewest so far, so every list ends up the same size
  fresh.forEach(r => { const A = out.reduce((m, a) => a.cf < m.cf ? a : m, out[0]), ph = digits(r.phone); if (full(A)) { taken.delete(ph); skip.overMax++; return }
    add(A, r, { kind: 'cf', ph, f: { id: r.id, name: r.name, phone: ph, village: r.village, district: r.district, crop: r.crop, variety: r.variety || r.s.popVariety || '', sow: r.sow, acres: r.acres }, reason: reasonOf(r) }) }) });
  const ob = onboardRows(S), obSkip = { onSelected: 0, onOther: 0, locked: 0 };
  let j = 0, left = out.length * newPer;
  for (const x of ob) { if (!left || !out.length) break; const ph = digits(x.phone); if (ph.length !== 10 || taken.has(ph)) continue;
    const r = byPhone.get(ph), ids = r ? [...r.agIds] : []; if (r && r.lane !== 'active' && r.lane !== 'undecided') { obSkip.locked++; continue }
    if (ids.some(id => selIds.has(id))) { obSkip.onSelected++; continue } if (ids.length && !allowOther) { obSkip.onOther++; continue }
    let A = null; for (let t = 0; t < out.length; t++) { const c = out[(j + t) % out.length]; if (c.nw < newPer) { A = c; j = (j + t + 1) % out.length; break } } if (!A) break;
    taken.add(ph); A.nw++; left--; const miss = ['crop', 'variety', 'dos', 'land'].filter(k => !str(x[k])).map(k => k === 'dos' ? 'sowing date' : k);
    A.rows.push({ kind: 'new', ph, f: { id: x.id, name: x.name, phone: ph, village: x.village, district: x.district, crop: x.crop, variety: x.variety, sow: x.dos, acres: x.land }, reason: 'New onboard farmer' + (miss.length ? ' · fill POP: ' + miss.join(', ') : '') }) }
  return { asof: S.scoreDay, newPer, allowOther, takeBack, reload, cbPri, tiers, maxPer, poolBy: Object.fromEntries(tiers.map(t => [t, pool.filter(r => r.s.tier === t).length])), cbCallFirst: pool.filter(r => cbOwner.has(r)).length, poolCallFirst: pool.length, poolOnboard: ob.length, skip, onOtherBy, obSkip, agronomists: out };
}
async function plan(p) {
  const P = buildPlan(await snapshot(p), p);
  return Object.assign({}, P, { agronomists: P.agronomists.map(a => ({ id: a.id, name: a.name, priority: a.cf, byTier: a.byTier, back: a.back, callbacks: a.cb, reloaded: a.rl, onboard: a.nw, total: a.rows.length,
    sample: a.rows.slice(0, 5).map(r => [r.f.name || r.f.id || '', mask(r.ph), r.f.crop || '–', r.kind === 'new' ? 'New onboard' : r.kind === 'back' ? r.tier + ', put back' : r.kind === 'cb' ? 'Callback, now ' + r.tier : r.kind === 'reload' ? 'Reloaded' : r.tier]) })) });
}
async function commit(b, me) {
  const P = buildPlan(await snapshot(b), b), now = new Date(), stamp = now.getTime().toString(36), done = [];
  const appendList = async (agId, entry) => {
    await query(`INSERT INTO desk_state (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [agId]);
    await query(`UPDATE desk_state SET state = jsonb_set(CASE WHEN jsonb_typeof(state) = 'object' THEN state ELSE '{}'::jsonb END, '{uploads}',
         (CASE WHEN jsonb_typeof(state->'uploads') = 'array' THEN state->'uploads' ELSE '[]'::jsonb END) || jsonb_build_array($2::jsonb)), updated_at = now() WHERE user_id = $1`, [agId, JSON.stringify(entry)]);
    await query(`INSERT INTO audit_log (user_id, action, detail) VALUES (NULL, 'admin_upload', $1::jsonb)`, [JSON.stringify({ user: agId, list: entry.name, farmers: entry.rows.length, by: me.name, auto: true })]) };
  const recOf = (r, list) => ({ id: 'AA-' + (str(r.f.id) || r.ph), name: r.f.name || 'Farmer', phone: r.ph, village: r.f.village || '', district: r.f.district || '', pin: '', crop: r.f.crop || null, variety: r.f.variety || null, sow: r.f.sow || null,
    acres: r.f.acres != null && r.f.acres !== '' ? +r.f.acres || 0 : null, state: 'Uttar Pradesh', orders: 0, value: 0, bought: [], lensPop: [], sample: false, uploaded: true, list });
  for (const a of P.agronomists) {
    if (!a.rows.length) continue;
    const by = { id: me.id, name: me.name, role: 'admin' }, cfRows = a.rows.filter(r => r.kind !== 'new'), nwRows = a.rows.filter(r => r.kind === 'new');
    if (cfRows.length) {
      const name = 'Priority list · ' + fd(P.asof) + ' · ' + P.tiers.filter(t => a.byTier[t]).map(t => a.byTier[t] + ' ' + t.toLowerCase()).join(', '), farmers = [], rows = [];
      cfRows.forEach(r => { if (r.kind === 'back' || r.kind === 'reload' || r.kind === 'cb') { rows.push({ fid: r.fid, reason: r.reason, pri: TIER_PRI[r.tier], priTxt: r.kind === 'cb' ? 'Callback · ' + r.tier : r.tier, type: 'mine', src: 'Priority' }); return }
        const rec = recOf(r, name); farmers.push(rec); rows.push({ fid: rec.id, reason: r.reason, pri: TIER_PRI[r.tier], priTxt: r.tier, type: 'new', src: 'Priority' }) });
      await appendList(a.id, { id: 'AP' + stamp + '-' + a.id, name, at: now.toISOString(), rows, farmers, counts: { mine: rows.length - farmers.length, lens: 0, new: farmers.length, skip: 0 }, source: 'Priority', hasPri: true, by });
      const back = cfRows.filter(r => r.kind === 'back' || r.kind === 'cb');
      if (back.length) await query(`UPDATE desk_state SET state = jsonb_set(state, '{adminFupClear}', (CASE WHEN jsonb_typeof(state->'adminFupClear') = 'array' THEN state->'adminFupClear' ELSE '[]'::jsonb END) || $2::jsonb), updated_at = now() WHERE user_id = $1`,
        [a.id, JSON.stringify(back.map(r => ({ f: r.fid, at: now.toISOString(), by: me.name })))]);
    }
    if (nwRows.length) {
      const name = 'New onboard list · ' + fd(P.asof) + ' · ' + nwRows.length + ' farmers', farmers = [], rows = [];
      nwRows.forEach(r => { const rec = recOf(r, name); farmers.push(rec); rows.push({ fid: rec.id, reason: r.reason, pri: 'med', priTxt: 'New onboard', type: 'new', src: 'New onboard' }) });
      await appendList(a.id, { id: 'AN' + stamp + '-' + a.id, name, at: now.toISOString(), rows, farmers, counts: { mine: 0, lens: 0, new: rows.length, skip: 0 }, source: 'New onboard', hasPri: true, by });
    }
    done.push({ name: a.name, priority: a.cf, byTier: a.byTier, back: a.back, callbacks: a.cb, reloaded: a.rl, onboard: a.nw, total: a.rows.length });
  }
  return { uploaded: done, asof: P.asof, skip: P.skip, obSkip: P.obSkip };
}
const r0 = a => a.cf && a.nw ? 'Priority (call first), New onboard' : a.cf ? 'Priority (call first)' : 'New onboard';

async function node(p) {
  const fn = NODES[p.node]; if (!fn) throw new Error('Unknown box: ' + p.node);
  const out = fn(await snapshot(p), p);
  out.rows = out.rows.map(row => row.map(c => c && typeof c === 'object' ? c : mask(c)));   // phone numbers never leave the server in full
  return out;
}

// ---------- uploads ----------
// dates as the sheet writes them: 2026-11-05, 05/11/2026, 5-Nov-2026, 5 Nov 2026, Nov 5, 2026, or an Excel day number (45966); day before month
const MONS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const toISO = v => { const t = str(v); if (!t) return '';
  const m = /^([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{2,4})$/.exec(t), mi = m ? MONS.indexOf(m[1].slice(0, 3).toLowerCase()) : -1;
  const d = mi >= 0 ? core.ymd(+m[3] < 100 ? +m[3] + 2000 : +m[3], mi + 1, +m[2]) : core.parseDate(typeof v === 'number' ? v : t.replace(/[ T]\d{1,2}:\d{2}.*$/, ''));
  return d ? d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') : '' };
const numOr = v => { const n = parseFloat(str(v).replace(/[^0-9.]/g, '')); return isFinite(n) ? n : null };
function cleanRow(x) { return { id: str(x.id).replace(/\.0$/, ''), name: str(x.name), phone: digits(x.phone), village: str(x.village), district: str(x.district), crop: str(x.crop), variety: str(x.variety),
  sow: toISO(x.dos || x.sow), dos: toISO(x.dos || x.sow), acres: numOr(x.land || x.acres), land: numOr(x.land || x.acres), source: str(x.source),
  croptype: str(x.croptype), lastCalled: toISO(x.lastcalled || x.lastCalled), lastOrder: toISO(x.lastorder || x.lastOrder), orders: numOr(x.orders) || 0,
  onb: numOr(x.onb), onbdate: toISO(x.onbdate), connected: str(x.connected), missed: numOr(x.missed) } }

async function upload(b, me) {
  const by = me.name || 'Super admin';
  if (b.kind === 'active') {
    if (b.op === 'begin') { await kvSet('active_upload', { id: Date.now().toString(36), fileName: str(b.fileName).slice(0, 120), at: new Date().toISOString(), by, rows: [] }); return { ok: true } }
    const cur = await kvGet('active_upload'); if (!cur) throw new Error('Start the upload again.');
    if (b.op === 'part') { arr(b.rows).forEach(x => { const r = cleanRow(x); if (r.id || r.phone) cur.rows.push(r) }); if (cur.rows.length > 120000) throw new Error('The list is too long.'); await kvSet('active_upload', cur); return { ok: true, rows: cur.rows.length } }
    if (b.op === 'finish') { const prev = await kvGet('active_list'); if (prev) await kvSet('active_list_prev', prev); await kvSet('active_list', cur); await kvSet('active_upload', { done: true }); return { ok: true, rows: cur.rows.length } }
  }
  if (b.kind === 'onboard') {
    const B = (await kvGet('onboard_list')) || { rows: [] }, idx = new Map(); B.rows.forEach((x, i) => { if (x.id) idx.set('i:' + x.id, i); if (x.phone) idx.set('p:' + x.phone, i) });
    const out = { created: 0, updated: 0, full: 0, part: 0, none: 0 };
    arr(b.rows).forEach(x => { const r = cleanRow(x); if (!r.id && !r.phone) return; r.at = istDay();
      const i = r.id && idx.has('i:' + r.id) ? idx.get('i:' + r.id) : r.phone && idx.has('p:' + r.phone) ? idx.get('p:' + r.phone) : -1;
      if (i >= 0) { const o = B.rows[i]; Object.keys(r).forEach(k => { if (r[k] !== '' && r[k] != null) o[k] = r[k] }); out.updated++; out[popState(o)[0]]++ }
      else { if (r.id) idx.set('i:' + r.id, B.rows.length); if (r.phone) idx.set('p:' + r.phone, B.rows.length); B.rows.push(r); out.created++; out[popState(r)[0]]++ } });
    if (B.rows.length > 120000) throw new Error('The list is too long.');
    B.fileName = str(b.fileName).slice(0, 120) || B.fileName; B.at = new Date().toISOString(); B.by = by; await kvSet('onboard_list', B); return out;
  }
  throw new Error('Unknown upload.');
}

// ---------- download: every farmer in the flow (the "Farmers in the flow" count), all columns, as CSV ----------
const LANE = { active: 'Active', undecided: 'Undecided (back in funnel)', callback: 'Callback (locked)', senior: 'Senior / BSO', out: 'Out of flow' };
const csvCell = v => { const t = v == null ? '' : String(v); return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t };
async function exportCsv(p) {
  const S = await snapshot(p), act = r => r.lane === 'active' || r.lane === 'undecided';
  const head = ['Farmer ID', 'Name', 'Phone', 'Village', 'District', 'Crop', 'Variety', 'Sowing date', 'Land (acres)', 'Crop type', 'Source', 'From', 'On desks of', 'Desk farmer IDs',
    'Where now', 'Why', 'Locked / closed by', 'Came back', 'Last called', 'Last call connected', 'Missed calls in a row', 'Last order', 'Orders on desks', 'Orders in sheet', 'Bought elsewhere on',
    'In WhatsApp box', 'Priority', 'Tier', 'Days to next stage (k)', 'Stage now', 'Next stage', 'T', 'L', 'S', 'R', 'z', 'Checks'];
  const rows = S.farmers.slice().sort((a, b) => (b.s ? b.s.priority : -1) - (a.s ? a.s.priority : -1) || str(a.name).localeCompare(str(b.name))).map(r => {
    const sc = r.s, noTier = !sc || r.noPop;
    return [r.id, r.name, digits(r.phone) || r.phone, r.village, r.district, r.crop, r.variety, r.sow, r.acres, sc ? sc.cropType : r.croptype, r.source, [...r.srcs].join(' · '), [...r.ags].join(', '),
      [...r.desk.values()].map(d => d.fid).join(', '), LANE[r.lane] || r.lane, r.why, r.owner || '', r.back || '', mxs(r.last, r.lc0),
      r.connected === true ? 'Yes' : r.connected === false ? 'No' : r.conn0 || '', r.missed || (r.miss0 != null ? r.miss0 : ''), mxs(r.lastOrder, r.lo0), r.orders, r.ord0, r.elseAt,
      act(r) && (r.waMissed || (sc && !r.noPop && sc.tier === 'Capacity only')) ? 'Yes' : '',
      noTier ? '' : sc.priority, !sc ? '' : r.noPop ? 'Not tiered (no crop / crop not in POP)' : sc.tier, sc && sc.k != null ? sc.k : '', sc ? sc.current : '', sc ? sc.next : '',
      sc ? sc.T : '', sc ? sc.L : '', sc ? sc.S : '', sc ? sc.R : '', sc ? sc.gate : '', sc ? sc.checks.join(' | ') : ''] });
  const name = 'farmers-in-flow-' + (S.want || 'all').toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + S.day + '.csv';
  return { name, rows: rows.length, csv: '\ufeff' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') };   // BOM: Excel reads Hindi names
}
const mxs = (a, b) => str(a) > str(b) ? str(a) : str(b);

// the same farmers as the Active farmers box, in a fixed order so pages do not overlap
async function activeFunnel(district) {
  const S = await snapshot({ district });
  return { day: S.day, district: S.want, rows: S.farmers.filter(r => r.lane === 'active' || r.lane === 'undecided').sort((a, b) => a.k < b.k ? -1 : a.k > b.k ? 1 : 0) };
}

module.exports = { flow, node, upload, plan, commit, activeFunnel, exportCsv };
