// Callbacks, undecided calls and pending calls (uncalled farmers from call lists of earlier days) on one desk.
// Used by the admin "Clear callbacks and pending calls" action: first to list them (for the CSV), then to clear them.
const istDay = d => { const t = new Date(new Date(d).getTime() + 330 * 60000); return isNaN(t) ? String(d || '').slice(0, 10) : t.toISOString().slice(0, 10) };
const arr = v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];

function openItems(state, report, today) {
  const S = state && typeof state === 'object' ? state : {}, R = report && typeof report === 'object' ? report : {};
  const fupOver = S.fup && typeof S.fup === 'object' ? S.fup : {};
  const names = {};
  arr(S.uploads).forEach(u => arr(u.farmers).forEach(f => { if (f.id) names[f.id] = names[f.id] || { name: f.name, phone: f.phone, village: f.village } }));
  arr(R.farmers).forEach(f => { if (f.id) names[f.id] = Object.assign({}, names[f.id], { name: f.name || (names[f.id] || {}).name, phone: f.phone || (names[f.id] || {}).phone, village: f.village || (names[f.id] || {}).village }) });
  const nm = id => names[id] || {};
  const out = [];
  arr(S.newFup).forEach(x0 => { const x = Object.assign({}, x0, fupOver[x0.id] || {}); if (!x.f || x.status === 'done') return;
    out.push({ type: 'Callback', f: x.f, ...nm(x.f), due: x.due || '', time: x.time || '', note: x.why || x.reason || '', since: x.id && /^N\d+$/.test(x.id) ? istDay(+x.id.slice(1)) : '' }) });
  arr(S.undecided).forEach(u => { if (u.closed || u.ni || !u.f) return;
    out.push({ type: 'Undecided', f: u.f, ...nm(u.f), due: u.back || '', time: '', note: u.note || u.why || '', since: u.at || '' }) });
  const notInt = new Set(arr(S.undecided).filter(u => u.ni && !u.closed).map(u => u.f));
  const calls = arr(S.log).filter(l => ['Call', 'Visit'].includes(l.ch) && l.out !== 'Not reachable');
  const seen = new Set();
  arr(S.uploads).filter(u => !u.removed && u.at && istDay(u.at) < today).forEach(u => { const day = istDay(u.at);
    arr(u.rows).forEach(r => { const f = r.fid; if (!f || seen.has(f) || notInt.has(f) || calls.some(l => l.f === f && l.d >= day)) return; seen.add(f);
      out.push({ type: 'Pending call', f, ...nm(f), due: day, time: '', note: r.reason || r.problem || ('From list: ' + (u.name || '')), since: day, list: u.name || '' }) }) });
  return out;
}

module.exports = { openItems, istDay };
