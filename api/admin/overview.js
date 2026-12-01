const { query } = require('../../lib/db');
const { requireUser, send, publicUser, route } = require('../../lib/auth');

// Call lists on a desk: name, upload time, who uploaded, and the farmers in it (ids only), for the admin's day report.
const listsOf = up => (Array.isArray(up) ? up : []).filter(u => u && !u.seeded && !u.info && Array.isArray(u.rows)).map(u => ({
  id: u.id, name: u.name, at: u.at, removed: !!u.removed, by: u.by && u.by.role === 'admin' ? 'admin' : 'agronomist',
  counts: u.counts || {}, source: u.source || '', fids: u.rows.map(x => x && x.fid).filter(Boolean) }));

// Cattle entries saved on the desk: farmer id -> cows + buffaloes + goats in the latest entry.
const cattleOf = c => { const o = {}; if (c && typeof c === 'object') Object.entries(c).forEach(([id, L]) => { const x = Array.isArray(L) && L[L.length - 1]; if (x) o[id] = (+x.cow || 0) + (+x.buf || 0) + (+x.goat || 0) }); return o };

// Every agronomist with the report their desk last saved (calls, orders, farmers, lists, queue).
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res, 'admin'); if (!me) return;
  // ?have=<user id>.<desk version>,... → desks the admin page already holds at that version come back without report, lists and cattle
  // (the page keeps its copy). This is most of the data: the admin page refreshes every few minutes and on every action.
  const have = {}; String(new URL(req.url, 'http://x').searchParams.get('have') || '').split(',').forEach(x => { const [i, v] = x.split('.'); if (+i && v !== undefined) have[+i] = +v });
  // Call lists are summarised in the database (ids, names, dates, farmer ids) so the uploaded farmer records never leave it.
  const { rows } = await query(
    `SELECT u.*, s.version, s.updated_at AS saved_at, s.state->'adminClear' AS clear,
       (s.version IS NOT NULL AND s.version = ($1::jsonb->>(u.id::text))::int) AS same,
       CASE WHEN s.version = ($1::jsonb->>(u.id::text))::int THEN NULL ELSE s.report END AS report,
       CASE WHEN s.version = ($1::jsonb->>(u.id::text))::int THEN NULL ELSE s.state->'cattle' END AS cattle,
       CASE WHEN s.version = ($1::jsonb->>(u.id::text))::int OR jsonb_typeof(s.state->'uploads') <> 'array' THEN NULL ELSE
         (SELECT jsonb_agg(jsonb_build_object('id', e->'id', 'name', e->'name', 'at', e->'at', 'removed', e->'removed', 'by', e->'by', 'seeded', e->'seeded', 'info', e->'info',
            'counts', e->'counts', 'source', e->'source', 'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object('fid', x->'fid')) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e->'rows') = 'array' THEN e->'rows' ELSE '[]'::jsonb END) x), '[]'::jsonb)))
          FROM jsonb_array_elements(s.state->'uploads') e) END AS uploads
     FROM users u LEFT JOIN desk_state s ON s.user_id = u.id
     WHERE u.role = 'agronomist' ORDER BY u.active DESC, u.name`, [JSON.stringify(have)]);
  const logins = await query(`SELECT a.at, a.action, u.name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.action IN ('login','login_failed') ORDER BY a.at DESC LIMIT 40`);
  send(res, 200, {
    me: publicUser(me), now: new Date().toISOString(),
    agronomists: rows.map(r => Object.assign(publicUser(r), { version: r.version || 0, saved_at: r.saved_at, clear: r.clear && typeof r.clear === 'object' ? r.clear : null },
      r.same ? { same: true } : { report: r.report || null, lists: listsOf(r.uploads), cattle: cattleOf(r.cattle) })),
    logins: logins.rows,
  });
});
