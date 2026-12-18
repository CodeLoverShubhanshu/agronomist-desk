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
  // {action:'findOrders', q} → orders for farmers whose name or phone matches q, on every desk now, in the daily backup copies
  //   (last 3 days) and in desk-reset backups; each says whether it is on the desk now. {action:'restoreOrder', user, order, farmer}
  //   puts one back on that desk (state + the report the admin reads). No version bump: the open desk keeps saving and keeps it.
  if (b.action === 'findOrders') {
    const q = String(b.q || '').trim(); if (q.length < 3) return send(res, 400, { error: 'Type at least 3 letters of the farmer name or phone.' });
    const like = '%' + q.replace(/[%_\\]/g, '') + '%';
    const pick = (src) => `SELECT u.id AS uid, u.name AS ag, ${src.label} AS src, ${src.at} AS at,
        (SELECT COALESCE(jsonb_agg(DISTINCT f), '[]'::jsonb) FROM (
           SELECT f FROM jsonb_array_elements(CASE WHEN jsonb_typeof(x.state->'uploads') = 'array' THEN x.state->'uploads' ELSE '[]'::jsonb END) up,
             jsonb_array_elements(CASE WHEN jsonb_typeof(up->'farmers') = 'array' THEN up->'farmers' ELSE '[]'::jsonb END) f
           UNION ALL SELECT f FROM jsonb_array_elements(CASE WHEN jsonb_typeof(x.state->'addedF') = 'array' THEN x.state->'addedF' ELSE '[]'::jsonb END) f) z
         WHERE f->>'name' ILIKE $1 OR f->>'phone' ILIKE $1) AS farmers,
        CASE WHEN jsonb_typeof(x.state->'newOrders') = 'array' THEN x.state->'newOrders' ELSE '[]'::jsonb END AS orders,
        CASE WHEN jsonb_typeof(x.state->'ord') = 'object' THEN x.state->'ord' ELSE '{}'::jsonb END AS ord
      FROM ${src.from} JOIN users u ON u.id = ${src.uid} WHERE x.state::text ILIKE $1`;
    const { rows } = await query([
      pick({ label: `'Desk now'`, at: 'x.updated_at', from: 'desk_state x', uid: 'x.user_id' }),
      pick({ label: `'Backup ' || to_char(x.day, 'DD Mon')`, at: 'x.saved_at', from: 'desk_snapshots x', uid: 'x.user_id' }),
      pick({ label: `'Desk reset backup'`, at: 'a.at', from: `(SELECT detail->'state' AS state, (detail->>'agronomist')::int AS ag, at FROM audit_log WHERE action = 'desk_reset_backup') a CROSS JOIN LATERAL (SELECT a.state) x`, uid: 'a.ag' })
    ].join(' UNION ALL ') + ' ORDER BY at DESC', [like]);
    const now = {}; rows.filter(r => r.src === 'Desk now').forEach(r => { now[r.uid] = new Set((r.orders || []).map(o => o && o.id)) });
    const seen = new Set(), out = [];
    rows.forEach(r => { const F = {}; (r.farmers || []).forEach(f => { if (f && f.id) F[f.id] = f });
      (r.orders || []).forEach(o => { if (!o || !o.id || !F[o.f]) return; const k = r.uid + '|' + o.id; if (seen.has(k)) return; seen.add(k);
        const st = Object.assign({}, o, (r.ord || {})[o.id] || {});
        out.push({ user: r.uid, agronomist: r.ag, from: r.src, savedAt: r.at, onDesk: !!(now[r.uid] && now[r.uid].has(o.id)), order: o, status: st.status, farmer: F[o.f] }) }) });
    const farmers = []; rows.filter(r => r.src === 'Desk now').forEach(r => (r.farmers || []).forEach(f => farmers.push({ user: r.uid, agronomist: r.ag, id: f.id, name: f.name, phone: f.phone, village: f.village })));
    return send(res, 200, { orders: out, farmers });
  }
  if (b.action === 'restoreOrder') {
    const uid = Number(b.user), o = b.order, f = b.farmer;
    if (!uid || !o || !o.id || !o.f || !Array.isArray(o.items)) return send(res, 400, { error: 'Pick an order to restore.' });
    const cur = (await query(`SELECT state, report FROM desk_state WHERE user_id = $1`, [uid])).rows[0];
    if (!cur) return send(res, 404, { error: 'Desk not found.' });
    const S = cur.state && typeof cur.state === 'object' ? cur.state : {}, arr = v => Array.isArray(v) ? v : [];
    if (arr(S.newOrders).some(x => x && x.id === o.id)) return send(res, 200, { ok: true, already: true });
    S.newOrders = arr(S.newOrders).concat([o]);
    const has = arr(S.uploads).some(u => arr(u.farmers).some(x => x && x.id === o.f)) || arr(S.addedF).some(x => x && x.id === o.f);
    if (!has && f && f.id === o.f) S.addedF = arr(S.addedF).concat([Object.assign({}, f, { added: true })]);
    const R = cur.report && typeof cur.report === 'object' ? cur.report : null;
    if (R) { const items = o.items.map(x => [x[0], x[1], Math.round(Number(x[2]) * Number(x[1]) || 0)]);
      R.orders = arr(R.orders).filter(x => x && x.id !== o.id).concat([{ id: o.id, f: o.f, name: (f && f.name) || '', phone: (f && f.phone) || '', date: o.date, status: o.status || 'Placed', store: o.store, disc: o.disc || 0,
        urgent: !!o.urgent, approval: !!o.approval, fromCall: !!o.fromCall, items, value: Math.round(items.reduce((t, x) => t + x[2], 0) * (1 - (Number(o.disc) || 0) / 100)), sec: o.sec || null }]) }
    await query(`UPDATE desk_state SET state = $2::jsonb, report = COALESCE($3::jsonb, report), updated_at = now() WHERE user_id = $1`, [uid, JSON.stringify(S), R ? JSON.stringify(R) : null]);
    await audit(me.id, 'order_restored', { user: uid, id: o.id, f: o.f });
    return send(res, 200, { ok: true });
  }
  if (b.action === 'clientErrors') {   // pages the desk could not draw, newest first (last 14 days)
    const { rows } = await query(`SELECT a.at, u.name, a.detail FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.action = 'client_error' AND a.at > now() - interval '14 days' ORDER BY a.at DESC LIMIT 500`);
    return send(res, 200, { errors: rows.map(r => Object.assign({ at: r.at, name: r.name || '' }, r.detail || {})) });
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
  // Release chosen farmers' callbacks on one agronomist's desk (they go back to the active farmers). Uses state.adminFupClear,
  // which the desk applies when it opens and the server keeps on every save. A copy goes to the audit log.
  if (b.action === 'releaseFarmers') {
    const uid = Number(b.user), fs = [...new Set((Array.isArray(b.farmers) ? b.farmers : []).map(String).filter(Boolean))];
    if (!uid || !fs.length) return send(res, 400, { error: 'Pick an agronomist and at least one farmer.' });
    const at = new Date().toISOString(), entries = fs.map(f => Object.assign({ f, at, by: me.name, why: String(b.why || 'Released by admin').slice(0, 120) }, b.out ? { out: true } : {}));
    await query(`INSERT INTO audit_log (user_id, action, detail) VALUES ($1, 'callbacks_released', $2::jsonb)`, [me.id, JSON.stringify({ agronomist: uid, why: b.why || '', out: !!b.out, farmers: fs })]);
    await query(`UPDATE desk_state SET state = jsonb_set(CASE WHEN jsonb_typeof(state) = 'object' THEN state ELSE '{}'::jsonb END, '{adminFupClear}',
      (CASE WHEN jsonb_typeof(state->'adminFupClear') = 'array' THEN state->'adminFupClear' ELSE '[]'::jsonb END) || $2::jsonb), updated_at = now() WHERE user_id = $1`, [uid, JSON.stringify(entries)]);
    return send(res, 200, { ok: true, released: fs.length });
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
