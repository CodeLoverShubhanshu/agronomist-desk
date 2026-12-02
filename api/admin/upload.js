const { query, audit } = require('../../lib/db');
const { requireUser, send, readBody, route } = require('../../lib/auth');

// POST /api/admin/upload {user, upload} → adds one call list to an agronomist's desk.
// The list is appended to that desk's saved uploads on the server, so nothing else in the desk is overwritten.
// POST /api/admin/upload {user, remove: listId} → takes one call list out of that agronomist's call queue (marks it removed).
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res, 'admin'); if (!me) return;
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  const b = await readBody(req), uid = Number(b.user), u = b.upload;
  const { rows: who } = await query(`SELECT id, name FROM users WHERE id = $1 AND role = 'agronomist'`, [uid]);
  if (!who[0]) return send(res, 404, { error: 'Agronomist not found.' });
  // POST {user, order, farmer} → the admin places an order on this agronomist's desk (state + the report the overview reads).
  // No version bump: the agronomist's open desk keeps saving, and every save keeps orders already on the server.
  if (b.order) {
    const o = b.order, f = b.farmer, arr = v => Array.isArray(v) ? v : [];
    if (!o.id || !o.f || !Array.isArray(o.items) || !o.items.length) return send(res, 400, { error: 'Add at least one product to the order.' });
    const items0 = o.items.filter(x => Array.isArray(x) && x[0] && Number(x[1]) > 0).map(x => [String(x[0]), Math.round(Number(x[1])), Number(x[2]) || 0]);
    if (!items0.length) return send(res, 400, { error: 'Add at least one product to the order.' });
    const cur = (await query(`SELECT state, report FROM desk_state WHERE user_id = $1`, [uid])).rows[0];
    if (!cur) return send(res, 404, { error: 'This desk has not been opened yet.' });
    const S = cur.state && typeof cur.state === 'object' ? cur.state : {};
    let id = String(o.id); const used = new Set(arr(S.newOrders).map(x => x && x.id)); let k = 2; while (used.has(id)) id = String(o.id) + '-' + k++;
    const ord = { id, f: String(o.f), date: String(o.date || '').slice(0, 10), items: items0, status: 'Placed', store: o.store || null, pref: o.pref || null, urgent: !!o.urgent, urgentWhy: '',
      disc: Number(o.disc) || 0, approval: false, fromCall: false, byAdmin: me.name, at: new Date().toISOString() };
    S.newOrders = arr(S.newOrders).concat([ord]);
    S.log = arr(S.log).concat([{ f: ord.f, d: ord.date, ch: 'Note', topic: 'Order', out: 'Order placed by admin', note: id + ': ' + items0.map(x => x[1] + ' × ' + x[0]).join(', ') + ' (placed by ' + me.name + ')', by: 'Admin ' + me.name }]);
    const has = arr(S.uploads).some(u => arr(u.farmers).some(x => x && x.id === ord.f)) || arr(S.addedF).some(x => x && x.id === ord.f);
    if (!has && f && f.id === ord.f) S.addedF = arr(S.addedF).concat([Object.assign({}, f, { added: true })]);
    const R = cur.report && typeof cur.report === 'object' ? cur.report : { orders: [] };
    const items = items0.map(x => [x[0], x[1], Math.round(x[2] * x[1])]);
    R.orders = arr(R.orders).concat([{ id, f: ord.f, name: (f && f.name) || '', phone: (f && f.phone) || '', date: ord.date, status: 'Placed', store: ord.store, disc: ord.disc, urgent: ord.urgent, approval: false, fromCall: false,
      items, value: Math.round(items.reduce((t, x) => t + x[2], 0) * (1 - ord.disc / 100)), sec: null, byAdmin: me.name }]);
    const { rows } = await query(`UPDATE desk_state SET state = $2::jsonb, report = $3::jsonb, updated_at = now() WHERE user_id = $1 RETURNING version, updated_at`, [uid, JSON.stringify(S), JSON.stringify(R)]);
    await audit(me.id, 'admin_order', { user: uid, id, f: ord.f, items: items0 });
    return send(res, 200, { version: rows[0].version, updated_at: rows[0].updated_at, order: ord, owner: who[0].name });
  }
  if (b.remove) {
    const mark = col => `CASE WHEN jsonb_typeof(${col}->'uploads') = 'array' THEN jsonb_set(${col}, '{uploads}',
        COALESCE((SELECT jsonb_agg(CASE WHEN e->>'id' = $2 THEN e || '{"removed": true}'::jsonb ELSE e END) FROM jsonb_array_elements(${col}->'uploads') e), '[]'::jsonb)) ELSE ${col} END`;
    const { rows } = await query(
      // no version bump: the agronomist's open desk keeps saving; the removal is re-applied on each of their saves (state.adminRemoved)
      `UPDATE desk_state SET state = jsonb_set(${mark('state')}, '{adminRemoved}',
           (CASE WHEN jsonb_typeof(state->'adminRemoved') = 'array' THEN state->'adminRemoved' ELSE '[]'::jsonb END) || jsonb_build_array($2::text)),
         report = ${mark('report')}, updated_at = now()
       WHERE user_id = $1 AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(state->'uploads') = 'array' THEN state->'uploads' ELSE '[]'::jsonb END) e WHERE e->>'id' = $2)
       RETURNING version, updated_at`, [uid, String(b.remove)]);
    if (!rows[0]) return send(res, 404, { error: 'That call list is not on this desk any more. Reload the page.' });
    await audit(me.id, 'admin_list_removed', { user: uid, list: String(b.remove) });
    return send(res, 200, { version: rows[0].version, updated_at: rows[0].updated_at, removed: true, owner: who[0].name });
  }
  if (!u || typeof u !== 'object' || !u.id || !Array.isArray(u.rows) || !Array.isArray(u.farmers) || !u.rows.length)
    return send(res, 400, { error: 'This call list has no farmers to add.' });
  if (u.rows.length > 5000) return send(res, 400, { error: 'This list is too long (more than 5000 rows). Split it into smaller files.' });
  const entry = { id: String(u.id), name: String(u.name || 'Call list'), at: new Date().toISOString(), rows: u.rows, farmers: u.farmers,
    counts: u.counts && typeof u.counts === 'object' ? u.counts : {}, source: String(u.source || '').slice(0, 80), by: { id: me.id, name: me.name, role: 'admin' }, ...(u.info ? { info: true } : {}) };
  await query(`INSERT INTO desk_state (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [uid]);
  const { rows } = await query(
    `UPDATE desk_state SET
       state = jsonb_set(CASE WHEN jsonb_typeof(state) = 'object' THEN state ELSE '{}'::jsonb END, '{uploads}',
         (CASE WHEN jsonb_typeof(state->'uploads') = 'array' THEN state->'uploads' ELSE '[]'::jsonb END) || jsonb_build_array($2::jsonb)),
       updated_at = now()   -- no version bump: the agronomist's open desk keeps saving, and their saves keep this list
     WHERE user_id = $1 RETURNING version, updated_at`, [uid, JSON.stringify(entry)]);
  await audit(me.id, 'admin_upload', { user: uid, list: entry.name, farmers: entry.rows.length });
  send(res, 200, { version: rows[0].version, updated_at: rows[0].updated_at, added: entry.rows.length, owner: who[0].name });
});
