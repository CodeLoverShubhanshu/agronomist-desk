const { query, audit } = require('../../lib/db');
const { requireUser, send, readBody, hashPassword, publicUser, route } = require('../../lib/auth');

const cleanTarget = t => {
  if (!t || typeof t !== 'object') return null;
  const o = {}; ['calls', 'orders', 'revenue', 'pop'].forEach(k => { const n = Number(t[k]); if (n > 0) o[k] = Math.round(n) });
  return Object.keys(o).length ? o : null;
};

// GET list · POST create agronomist · PATCH {id, ...changes} or {id, action:'resetDesk'}
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res, 'admin'); if (!me) return;
  if (req.method === 'GET') {
    const { rows } = await query(`SELECT * FROM users ORDER BY role, active DESC, name`);
    return send(res, 200, { users: rows.map(publicUser) });
  }
  const b = await readBody(req);
  if (req.method === 'POST') {
    const username = String(b.username || '').trim().toLowerCase(), name = String(b.name || '').trim(), pw = String(b.password || '');
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) return send(res, 400, { error: 'Username: 3–32 letters, numbers, dot, dash or underscore.' });
    if (!name) return send(res, 400, { error: 'Enter the agronomist’s name.' });
    if (pw.length < 8) return send(res, 400, { error: 'Password needs at least 8 characters.' });
    const ex = await query(`SELECT 1 FROM users WHERE username = $1`, [username]);
    if (ex.rows.length) return send(res, 409, { error: 'That username is taken.' });
    const { rows } = await query(
      `INSERT INTO users (username, name, role, pass_hash, hub, phone, target) VALUES ($1, $2, 'agronomist', $3, $4, $5, $6::jsonb) RETURNING *`,
      [username, name, await hashPassword(pw), String(b.hub || 'Lucknow hub').trim(), String(b.phone || '').trim(), JSON.stringify(cleanTarget(b.target))]);
    await query(`INSERT INTO desk_state (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [rows[0].id]);
    await audit(me.id, 'user_created', { id: rows[0].id, username });
    return send(res, 200, { user: publicUser(rows[0]) });
  }
  // POST/PATCH {action:'clearQueue', ids:[...], dry} → callbacks, undecided and pending calls on these desks.
  // dry: only list them (for the CSV). Otherwise the same list is kept in the audit log and the desk is marked:
  // state.adminClear = {at, day}. The desk clears everything set before that moment when it opens, and every
  // save keeps the mark, so a tab opened earlier cannot bring them back. Nothing else on the desk changes.
  // {action:'clearedLog'} → everything the clear tool removed (copy kept in the audit log), newest clear first
  // {action:'queueAll'} → every agronomist's callbacks, undecided and pending calls: open now, cleared by the admin, and done / closed
  if (b.action === 'queueAll') {
    const { openItems, istDay } = require('../../lib/clear-queue');
    const arr = v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];
    const today = istDay(new Date());
    const { rows } = await query(`SELECT u.id, u.name, s.state, s.report FROM users u LEFT JOIN desk_state s ON s.user_id = u.id WHERE u.role = 'agronomist' ORDER BY u.name`);
    const agronomists = rows.map(r => {
      const S = r.state || {}, fo = S.fup && typeof S.fup === 'object' ? S.fup : {}, C = S.adminClear && S.adminClear.at ? S.adminClear : null;
      const U = JSON.parse(JSON.stringify(S)); U.fup = U.fup || {};   // the desk as before any admin clear
      Object.values(U.fup).forEach(o => { if (o && o.cleared) { delete o.status; delete o.cleared } });
      arr(U.undecided).forEach(u => { if (u.cleared) u.closed = false });
      arr(U.uploads).forEach(u => { if (u.cleared || (C && u.removed && u.at && istDay(u.at) < C.day)) u.removed = false });
      const types = C ? (C.types || ['Callback', 'Undecided', 'Pending call']) : [];
      const items = openItems(U, r.report || {}, C ? C.day : today).map(x => Object.assign({ status: types.includes(x.type) ? 'Cleared by admin' : 'Open' }, x));
      const nm = {}; items.forEach(x => { nm[x.f] = { name: x.name, phone: x.phone, village: x.village } });
      arr(r.report && r.report.farmers).forEach(f => { nm[f.id] = nm[f.id] || { name: f.name, phone: f.phone, village: f.village } });
      arr(S.uploads).forEach(u => arr(u.farmers).forEach(f => { nm[f.id] = nm[f.id] || { name: f.name, phone: f.phone, village: f.village } }));
      arr(S.newFup).forEach(x => { const o = fo[x.id] || {}; if (o.status === 'done' && !o.cleared) items.push(Object.assign({ status: 'Done', type: 'Callback', f: x.f, due: o.due || x.due || '', time: x.time || '', note: x.why || '', since: /^N\d+$/.test(x.id) ? istDay(+x.id.slice(1)) : '' }, nm[x.f] || {})) });
      arr(S.undecided).forEach(u => { if ((u.closed && !u.cleared) || u.ni) items.push(Object.assign({ status: u.ni ? 'Not interested' : 'Closed', type: 'Undecided', f: u.f, due: u.back || '', time: '', note: u.note || u.why || '', since: u.at || '' }, nm[u.f] || {})) });
      return { id: r.id, name: r.name, items };
    });
    return send(res, 200, { today, agronomists });
  }
  if (b.action === 'clearedLog') {
    const { rows } = await query(`SELECT at, detail FROM audit_log WHERE action = 'queue_cleared' ORDER BY at DESC LIMIT 200`);
    return send(res, 200, { clears: rows.map(r => ({ at: r.at, agronomist: r.detail && r.detail.agronomist, name: r.detail && r.detail.name, types: r.detail && r.detail.mark && r.detail.mark.types, items: (r.detail && r.detail.items) || [] })) });
  }
  if (b.action === 'clearQueue') {
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Boolean);
    if (!ids.length) return send(res, 400, { error: 'Pick at least one agronomist.' });
    const { openItems, istDay } = require('../../lib/clear-queue');
    const now = new Date(), today = istDay(now);
    const { rows } = await query(`SELECT u.id, u.name, s.state, s.report FROM users u LEFT JOIN desk_state s ON s.user_id = u.id WHERE u.role = 'agronomist' AND u.id = ANY($1::int[])`, [ids]);
    const ALL = ['Callback', 'Undecided', 'Pending call'], types = (Array.isArray(b.types) ? b.types : ALL).filter(t => ALL.includes(t));
    if (!types.length) return send(res, 400, { error: 'Pick what to clear: callbacks, undecided or pending calls.' });
    const out = rows.map(r => ({ id: r.id, name: r.name, items: openItems(r.state || {}, r.report || {}, today).filter(x => types.includes(x.type)) }));
    if (b.dry) return send(res, 200, { today, agronomists: out });
    const mark = { at: now.toISOString(), day: today, by: me.name, types };
    for (const r of out) {
      await query(`INSERT INTO audit_log (user_id, action, detail) VALUES ($1, 'queue_cleared', $2::jsonb)`, [me.id, JSON.stringify({ agronomist: r.id, name: r.name, mark, items: r.items })]);
      await query(`UPDATE desk_state SET state = jsonb_set(CASE WHEN jsonb_typeof(state) = 'object' THEN state ELSE '{}'::jsonb END, '{adminClear}', $2::jsonb), updated_at = now() WHERE user_id = $1`, [r.id, JSON.stringify(mark)]);
    }
    return send(res, 200, { today, mark, agronomists: out });
  }
  if (req.method === 'PATCH') {
    const id = Number(b.id);
    const { rows: found } = await query(`SELECT * FROM users WHERE id = $1`, [id]);
    const u = found[0]; if (!u) return send(res, 404, { error: 'User not found.' });
    if (b.action === 'resetDesk') {
      if (u.role !== 'agronomist') return send(res, 400, { error: 'Only agronomist desks can be reset.' });
      // keep a full copy of the desk in the audit log before clearing it
      await query(`INSERT INTO audit_log (user_id, action, detail)
                   SELECT $2, 'desk_reset_backup', jsonb_build_object('agronomist', user_id, 'version', version, 'state', state, 'report', report) FROM desk_state WHERE user_id = $1`, [id, me.id]);
      await query(`UPDATE desk_state SET state = '{}'::jsonb, report = NULL, version = version + 1, updated_at = now() WHERE user_id = $1`, [id]);
      await audit(me.id, 'desk_reset', { id });
      return send(res, 200, { ok: true });
    }
    const sets = [], vals = [id];
    const put = (col, v, cast = '') => { vals.push(v); sets.push(`${col} = $${vals.length}${cast}`) };
    if (b.name !== undefined) { if (!String(b.name).trim()) return send(res, 400, { error: 'Name cannot be empty.' }); put('name', String(b.name).trim()) }
    if (b.hub !== undefined) put('hub', String(b.hub).trim());
    if (b.phone !== undefined) put('phone', String(b.phone).trim());
    if (b.target !== undefined) put('target', JSON.stringify(cleanTarget(b.target)), '::jsonb');
    if (b.active !== undefined) {
      if (u.id === me.id && !b.active) return send(res, 400, { error: 'You cannot switch off your own login.' });
      put('active', !!b.active); sets.push('session_ver = session_ver + 1');
    }
    if (b.password) {
      if (String(b.password).length < 8) return send(res, 400, { error: 'Password needs at least 8 characters.' });
      put('pass_hash', await hashPassword(b.password)); sets.push('session_ver = session_ver + 1', 'failed = 0', 'locked_until = NULL');
    }
    if (!sets.length) return send(res, 400, { error: 'Nothing to change.' });
    const { rows } = await query(`UPDATE users SET ${[...new Set(sets)].join(', ')} WHERE id = $1 RETURNING *`, vals);
    await audit(me.id, 'user_updated', { id, fields: Object.keys(b).filter(k => k !== 'password' && k !== 'id').concat(b.password ? ['password'] : []) });
    return send(res, 200, { user: publicUser(rows[0]) });
  }
  send(res, 405, { error: 'Method not allowed' });
});
