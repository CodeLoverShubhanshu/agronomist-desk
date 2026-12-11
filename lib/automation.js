// AI Agri Automations for the super admin: one read-only snapshot of the call flow over every agronomist desk.
// Reads desk_state only (SELECT). Nothing is written, added or removed.
const { query } = require('./db');
const R = require('./callback-rules');
const core = require('./priority-core');
const POP = require('./pop.json');

// Engine rules: the priority page's defaults, except the "3 missed calls → WhatsApp" rule, which is off in this flow.
const cfg = core.getConfig(); cfg.z.maxMissed = 100000; core.setConfig(cfg);
const STAGES = core.buildStageIndex(POP);

const istDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
const addDays = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10) };
const arr = v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];
const obj = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const phoneKey = (p, id, ag) => { const d = String(p || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? d : ag + ':' + id };
const isCall = l => l && ['Call', 'Visit'].includes(l.ch);
const starts = (s, L) => L.find(t => String(s || '').toLowerCase().startsWith(t.toLowerCase()));

// Lanes of the flow, in the order they win when one farmer is on more than one desk.
const LANES = [
  ['out', 'Out of flow (closed)'],
  ['callback', 'Callback · locked to agronomist'],
  ['senior', 'Senior check (BSO)'],
  ['undecided', 'Undecided · back in active funnel'],
  ['active', 'Active funnel']
];
const RANK = Object.fromEntries(LANES.map(([k], i) => [k, i]));

const distKey = d => String(d || '').trim().replace(/\s+/g, ' ').toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase()) || 'Not known';

async function snapshot({ district = '' } = {}) {
  const want = district ? distKey(district) : '', dists = new Map();
  const today = istDay(), lockFrom = addDays(today, -R.CB_EXPIRE_DAYS);
  const { rows } = await query(
    `SELECT u.id, u.name, u.active, u.target, s.updated_at,
       s.state->'newFup' AS nf, s.state->'fup' AS fo, s.state->'undecided' AS und, s.state->'log' AS lg,
       s.report->'farmers' AS rf, s.report->'orders' AS ro
     FROM users u LEFT JOIN desk_state s ON s.user_id = u.id WHERE u.role = 'agronomist' ORDER BY u.active DESC, u.name`);

  const all = new Map();            // unique farmer (phone) → best record
  const agros = [], sources = {}, scoredActive = [];
  for (const a of rows) {
    const fo = obj(a.fo), log = arr(a.lg), farmers = arr(a.rf), orders = arr(a.ro).filter(o => !/cancel|return/i.test(o.status || ''));
    const target = (obj(a.target).calls | 0) || R.DEFAULT_TARGET, cap = Math.max(1, Math.floor(target * R.CB_SHARE));
    // calls per farmer, oldest first
    const calls = new Map(); log.filter(isCall).forEach(l => { if (!l.f) return; (calls.get(l.f) || calls.set(l.f, []).get(l.f)).push(l) });
    calls.forEach(L => L.sort((x, y) => String(x.d + (x.at || '')).localeCompare(String(y.d + (y.at || '')))));
    const ordOf = new Map(); orders.forEach(o => { const e = ordOf.get(o.f) || { n: 0, last: '' }; e.n++; if ((o.date || '') > e.last) e.last = o.date || ''; ordOf.set(o.f, e) });
    // callbacks: open ones within the lock window are locked; older ones have expired (date gone → active funnel)
    const cbOpen = new Map(), cbExp = new Set();
    arr(a.nf).forEach(x0 => { const x = Object.assign({}, x0, obj(fo[x0.id])); if (!x.f || x.status === 'done') return;
      if (x.due && x.due < lockFrom) { cbExp.add(x.f); return }
      const ex = cbOpen.get(x.f); if (!ex || (x.due || '') < (ex.due || '')) cbOpen.set(x.f, x) });
    const undOpen = new Map(); arr(a.und).forEach(u => { if (!u.closed && u.f) undOpen.set(u.f, u) });

    const A = { id: a.id, name: a.name, active: a.active, target, cap, saved: a.updated_at, farmers: 0, lanes: { out: 0, callback: 0, senior: 0, undecided: 0, active: 0 },
      ordered: 0, expired: 0, released: 0, dueToday: 0, shownToday: 0, rolled: 0, futureCb: 0, notInterested: 0, notReachableOut: 0 };
    const due = [];
    for (const f of farmers) {
      if (!f.id) continue;
      const dk = distKey(f.district), pk = phoneKey(f.phone, f.id, a.id); if (!dists.has(dk)) dists.set(dk, new Set()); dists.get(dk).add(pk);
      if (want && dk !== want) continue;
      A.farmers++;
      const L = calls.get(f.id) || [], last = L[L.length - 1], o = ordOf.get(f.id);
      let tail = 0; for (let i = L.length - 1; i >= 0 && L[i].out === 'Not reachable'; i--) tail++;
      let cbRow = 0; { const C = L.filter(l => l.out !== 'Not reachable'); for (let i = C.length - 1; i >= 0 && C[i].out === 'Callback'; i--) cbRow++ }
      const u = undOpen.get(f.id), cb = cbOpen.get(f.id), topic = u ? (u.reason || String(u.note || '').split(':')[0]) : '';
      let lane = 'active', why = '';
      if (u && u.ni) { lane = 'out'; why = u.oof || starts(topic, R.NOT_REACHABLE_OUT) ? 'Not reachable' : 'Not interested'; if (why === 'Not reachable') A.notReachableOut++; else A.notInterested++ }
      else if (cb) { lane = 'callback'; why = cb.due <= today ? 'Due' : 'Booked ' + cb.due; if (cb.due <= today) due.push(cb); else A.futureCb++ }
      else if (u && (u.senior || starts(topic, R.UND_SENIOR))) { lane = 'senior'; why = topic }
      else if (u) { lane = 'undecided'; why = topic }
      if (lane === 'active') { if (cbExp.has(f.id)) { A.expired++; why = 'Callback date gone' } else if (last && last.released) { A.released++; why = '2nd callback ask, released' } }
      if (o) A.ordered++;
      A.lanes[lane]++;
      const src = f.listSrc || f.list || 'Not from a list'; sources[src] = sources[src] || { total: 0, out: 0, callback: 0, senior: 0, undecided: 0, active: 0 }; sources[src].total++; sources[src][lane]++;
      const k = phoneKey(f.phone, f.id, a.id), prev = all.get(k);
      const rec = { lane, why, ag: a.name, ordered: !!o, f, last: last ? last.d : '', missed: tail, connected: last ? last.out !== 'Not reachable' : null, orders: o ? o.n : 0, lastOrder: o ? o.last : '' };
      if (!prev || RANK[lane] < RANK[prev.lane]) all.set(k, Object.assign(rec, { ordered: rec.ordered || !!(prev && prev.ordered) }));
      else if (o) prev.ordered = true;
    }
    due.sort((x, y) => (x.due || '').localeCompare(y.due || ''));
    A.dueToday = due.length; A.shownToday = Math.min(due.length, cap); A.rolled = Math.max(0, due.length - cap);
    agros.push(A);
  }

  // Priority engine over the active funnel (unique farmers)
  const tiers = { 'Call first': 0, 'Call next': 0, 'Capacity only': 0, Skip: 0 }; let noPop = 0;
  const todayDate = (() => { const [y, m, d] = today.split('-').map(Number); return new Date(y, m - 1, d) })();
  for (const r of all.values()) {
    if (r.lane !== 'active' && r.lane !== 'undecided') continue;
    const f = r.f, s = core.scoreFarmer({ id: f.id, name: f.name, source: f.listSrc || '', crop: f.crop, variety: f.variety, croptype: '', land: f.acres, dos: f.sow,
      lastcalled: r.last, connected: r.connected === false ? 'no' : '', missed: r.missed, lastorder: r.lastOrder, orders: r.orders }, STAGES, todayDate);
    if (s.checks.includes('Crop not in POP data') || s.checks.includes('Crop missing')) { noPop++; continue }
    tiers[s.tier]++; if (s.tier === 'Call first' || s.tier === 'Call next') scoredActive.push({ id: f.id, name: f.name, ag: r.ag, crop: f.crop, tier: s.tier, priority: s.priority, next: s.next, k: s.k });
  }
  scoredActive.sort((a, b) => b.priority - a.priority || (a.k ?? 999) - (b.k ?? 999));

  // Today's lists as the flow would build them: callbacks first (cap 40%), fresh Call first / Call next split equally
  const act = agros.filter(a => a.active), pool = scoredActive.length; let left = pool;
  const plan = act.map(a => ({ name: a.name, target: a.target, cap: a.cap, callbacks: a.shownToday, rolled: a.rolled, freshSlots: Math.max(0, a.target - a.shownToday), fresh: 0 }));
  let go = true; while (go && left > 0) { go = false; for (const p of plan) { if (left > 0 && p.fresh < p.freshSlots) { p.fresh++; left--; go = true } } }

  const tot = { farmers: all.size, out: 0, callback: 0, senior: 0, undecided: 0, active: 0, ordered: 0 };
  for (const r of all.values()) { tot[r.lane]++; if (r.ordered) tot.ordered++ }
  const sum = k => agros.reduce((t, a) => t + a[k], 0);
  return {
    today, district: want, districts: [...dists.entries()].map(([name, set]) => ({ name, farmers: set.size })).sort((a, b) => b.farmers - a.farmers), rules: R, lanes: LANES, totals: tot,
    detail: { expired: sum('expired'), released: sum('released'), notInterested: sum('notInterested'), notReachableOut: sum('notReachableOut'), futureCallbacks: sum('futureCb'),
      dueToday: sum('dueToday'), shownToday: sum('shownToday'), rolled: sum('rolled'), onDesks: sum('farmers') },
    engine: { tiers, noPop, pool, top: scoredActive.slice(0, 30) },
    agronomists: agros, plan,
    sources: Object.entries(sources).map(([name, v]) => Object.assign({ name }, v)).sort((a, b) => b.total - a.total)
  };
}

module.exports = { snapshot };
