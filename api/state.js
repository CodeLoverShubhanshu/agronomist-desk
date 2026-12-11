const { query, audit } = require('../lib/db');
const { requireUser, send, readBody, publicUser, route } = require('../lib/auth');

// GET  /api/state            → my desk (agronomist)
// GET  /api/state?user=ID    → one agronomist's desk, read-only (admin)
// PUT  /api/state {state, report, version} → save my desk; 409 if it changed elsewhere since `version`
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res); if (!me) return;
  if (req.method === 'GET') {
    let uid = me.id, owner = me;
    const asId = new URL(req.url, 'http://x').searchParams.get('user');
    if (asId) {
      if (me.role !== 'admin') return send(res, 403, { error: 'Only the admin can open another desk.' });
      const { rows } = await query(`SELECT * FROM users WHERE id = $1 AND role = 'agronomist'`, [Number(asId)]);
      if (!rows[0]) return send(res, 404, { error: 'Agronomist not found.' });
      owner = rows[0]; uid = owner.id;
    } else if (me.role !== 'agronomist') return send(res, 400, { error: 'Admin has no desk of its own. Open an agronomist desk from the admin page.' });
    await query(`INSERT INTO desk_state (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [uid]);
    const { rows } = await query(`SELECT state, version, updated_at FROM desk_state WHERE user_id = $1`, [uid]);
    return send(res, 200, { state: rows[0].state || {}, version: rows[0].version, updated_at: rows[0].updated_at, owner: publicUser(owner), readOnly: owner.id !== me.id, viewer: publicUser(me) });
  }
  if (req.method === 'PUT' || req.method === 'POST') {
    if (me.role !== 'agronomist') return send(res, 403, { error: 'Read-only view: changes are not saved.' });
    const b = await readBody(req);
    if (!b.state || typeof b.state !== 'object' || Array.isArray(b.state)) return send(res, 400, { error: 'Nothing to save.' });
    // Orders are never lost: an order already saved on this desk that this save does not carry (an older tab or device,
    // "Keep this tab's version", a reset in the browser) is kept, in the state and in the report the admin reads.
    let kept = [], keptOrd = {}, keptFarmers = [];
    try {
      const cur = (await query(`SELECT state->'newOrders' AS o, state->'ord' AS d, state->'addedF' AS a, state->'uploads' AS u FROM desk_state WHERE user_id = $1`, [me.id])).rows[0];
      const arr = v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];
      const mine = arr(b.state.newOrders), have = new Map(mine.map(o => [o.id, o]));
      const sig = o => o.f + '|' + o.date + '|' + JSON.stringify(arr(o.items).map(x => [x[0], x[1]]));
      // a different order saved by another tab under the same ID is kept too, under a new ID
      kept = cur ? arr(cur.o).filter(o => o.id && o.f && Array.isArray(o.items)).map(o => {
        const m = have.get(o.id); if (!m) return o; if (sig(m) === sig(o)) return null;
        let k = 2; while (have.has(o.id + '-' + k)) k++; const n = Object.assign({}, o, { id: o.id + '-' + k }); have.set(n.id, n);
        if (cur.d && cur.d[o.id]) cur.d[n.id] = cur.d[o.id]; return n }).filter(o => o && !(have.get(o.id) && have.get(o.id) !== o && sig(have.get(o.id)) === sig(o))) : [];
      kept = kept.filter(o => !mine.some(m => m.id === o.id));
      if (kept.length) {
        b.state.newOrders = mine.concat(kept);
        const od = b.state.ord && typeof b.state.ord === 'object' && !Array.isArray(b.state.ord) ? b.state.ord : (b.state.ord = {});
        kept.forEach(o => { if (cur.d && cur.d[o.id] && !od[o.id]) { od[o.id] = cur.d[o.id]; keptOrd[o.id] = cur.d[o.id] } });
        const fh = new Set(); arr(b.state.uploads).forEach(u => arr(u.farmers).forEach(f => fh.add(f.id))); arr(b.state.addedF).forEach(f => fh.add(f.id));
        const pool = arr(cur.a).concat(...arr(cur.u).map(u => arr(u.farmers)));
        kept.forEach(o => { if (fh.has(o.f)) return; const f = pool.find(x => x.id === o.f); if (f) { const g = Object.assign({}, f, { added: true }); (b.state.addedF = arr(b.state.addedF)).push(g); keptFarmers.push(g); fh.add(f.id) } });
        if (b.report && typeof b.report === 'object') {
          const R = arr(b.report.orders), rh = new Set(R.map(o => o.id)), nm = {}; arr(b.report.farmers).concat(pool).forEach(f => { if (f && f.id && !nm[f.id]) nm[f.id] = f });
          kept.forEach(o0 => { if (rh.has(o0.id)) return; const o = Object.assign({}, o0, keptOrd[o0.id] || (cur.d && cur.d[o0.id]) || {}), f = nm[o.f] || {};
            const items = o.items.map(x => [x[0], x[1], Math.round(Number(x[2]) * Number(x[1]) || 0)]);
            R.push({ id: o.id, f: o.f, name: f.name || '', phone: f.phone || '', date: o.date, status: o.status, store: o.store, disc: o.disc || 0, urgent: !!o.urgent, approval: !!o.approval, fromCall: !!o.fromCall, items, value: Math.round(items.reduce((t, x) => t + x[2], 0) * (1 - (Number(o.disc) || 0) / 100)), sec: o.sec || null }) });
          b.report.orders = R;
        }
        audit(me.id, 'orders_kept', { ids: kept.map(o => o.id) }).catch(() => {});
      }
    } catch (e) { console.error('keep orders', e.message) }
    const st = JSON.stringify(b.state), rp = b.report && typeof b.report === 'object' ? JSON.stringify(b.report) : null;
    const force = b.force === true;
    const { rows } = await query(
      // Admin changes are merged into every save, so a desk tab opened earlier never loses them (and is never blocked by them):
      // call lists the admin added are kept, and lists the admin removed from the queue stay removed.
      `WITH cur AS (SELECT state FROM desk_state WHERE user_id = $1),
       keep AS (
         SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) AS lists FROM desk_state d,
           jsonb_array_elements(CASE WHEN jsonb_typeof(d.state->'uploads') = 'array' THEN d.state->'uploads' ELSE '[]'::jsonb END) e
         WHERE d.user_id = $1 AND e->'by'->>'role' = 'admin'
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof($2::jsonb->'uploads') = 'array' THEN $2::jsonb->'uploads' ELSE '[]'::jsonb END) i WHERE i->>'id' = e->>'id')),
       rm AS (SELECT CASE WHEN jsonb_typeof(c.state->'adminRemoved') = 'array' THEN c.state->'adminRemoved' ELSE '[]'::jsonb END AS ids,
                        COALESCE(c.state->'adminClear', $2::jsonb->'adminClear', 'null'::jsonb) AS clr,
                        CASE WHEN jsonb_typeof(c.state->'adminFupClear') = 'array' THEN c.state->'adminFupClear' ELSE COALESCE($2::jsonb->'adminFupClear', 'null'::jsonb) END AS fcl FROM cur c)
       UPDATE desk_state SET
         state = jsonb_set(jsonb_set($2::jsonb, '{uploads}',
             COALESCE((SELECT jsonb_agg(CASE WHEN rm.ids ? (e->>'id') THEN e || '{"removed": true}'::jsonb ELSE e END)
                       FROM jsonb_array_elements((CASE WHEN jsonb_typeof($2::jsonb->'uploads') = 'array' THEN $2::jsonb->'uploads' ELSE '[]'::jsonb END) || keep.lists) e), '[]'::jsonb)),
           '{adminRemoved}', rm.ids) || CASE WHEN jsonb_typeof(rm.clr) = 'object' THEN jsonb_build_object('adminClear', rm.clr) ELSE '{}'::jsonb END
             || CASE WHEN jsonb_typeof(rm.fcl) = 'array' THEN jsonb_build_object('adminFupClear', rm.fcl) ELSE '{}'::jsonb END,
         report = COALESCE($3::jsonb, report), version = version + 1, updated_at = now()
       FROM keep, rm
       WHERE user_id = $1 AND ($5 OR version = $4) RETURNING version, updated_at, jsonb_array_length(keep.lists) AS kept, rm.ids AS removed`,
      [me.id, st, rp, Number(b.version) || 0, force]);
    if (!rows[0]) {
      const cur = await query(`SELECT state, version, updated_at FROM desk_state WHERE user_id = $1`, [me.id]);
      if (!cur.rows[0]) {
        const ins = await query(`INSERT INTO desk_state (user_id, state, report, version) VALUES ($1, $2::jsonb, $3::jsonb, 1) RETURNING version, updated_at`, [me.id, st, rp]);
        return send(res, 200, ins.rows[0]);
      }
      return send(res, 409, { error: 'This desk was changed in another tab or device.', version: cur.rows[0].version, updated_at: cur.rows[0].updated_at });
    }
    // one backup copy per agronomist per day (the last save of that day)
    query(`INSERT INTO desk_snapshots (user_id, day, state, report, version) VALUES ($1, (now() AT TIME ZONE 'Asia/Kolkata')::date, $2::jsonb, $3::jsonb, $4)
           ON CONFLICT (user_id, day) DO UPDATE SET state = EXCLUDED.state, report = COALESCE(EXCLUDED.report, desk_snapshots.report), version = EXCLUDED.version, saved_at = now()`,
      [me.id, st, rp, rows[0].version]).catch(e => console.error('snapshot', e.message));
    // keep only the last 3 days of backup copies, so the free database does not fill up
    if (Math.random() < 0.05) query(`DELETE FROM desk_snapshots WHERE day < (now() AT TIME ZONE 'Asia/Kolkata')::date - 3`).catch(() => {});
    if (force) audit(me.id, 'save_forced', { version: rows[0].version });
    const out = { version: rows[0].version, updated_at: rows[0].updated_at };
    if (rows[0].kept > 0) out.adminLists = rows[0].kept;
    if (kept.length) { out.keptOrders = kept; out.keptOrd = keptOrd; out.keptFarmers = keptFarmers }
    if (Array.isArray(rows[0].removed) && rows[0].removed.length) out.removedLists = rows[0].removed;
    return send(res, 200, out);
  }
  send(res, 405, { error: 'Method not allowed' });
});
