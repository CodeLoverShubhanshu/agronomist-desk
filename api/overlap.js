const { query } = require('../lib/db');
const { requireUser, send, readBody, route } = require('../lib/auth');

// POST /api/overlap {phones: ["9876543210", ...], ids: ["LN-123", ...], user?: agronomistId}
// Which of these farmers are already on ANOTHER agronomist's desk (the same farmers the admin "Farmers" tab shows)?
// An agronomist checks for their own desk. The admin passes the agronomist the list is being uploaded to as `user`.
// Answer: {found: {"<10-digit phone or lens id>": [{id, name}, ...]}}  (read-only, nothing is changed)
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res); if (!me) return;
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  const b = await readBody(req);
  const uid = me.role === 'admin' ? Number(b.user) : me.id;
  const clean = v => (Array.isArray(v) ? v : []).map(x => String(x == null ? '' : x).trim()).filter(Boolean).slice(0, 6000);
  const phones = [...new Set(clean(b.phones).map(p => p.replace(/\D/g, '').slice(-10)).filter(p => p.length === 10))];
  const ids = [...new Set(clean(b.ids))];
  if (!phones.length && !ids.length) return send(res, 200, { found: {} });
  // every farmer on every other agronomist's desk: the farmers in their saved report, plus the farmers in their call lists
  // (a list an admin just added is on the desk before the agronomist's own report is saved)
  const { rows } = await query(
    `SELECT x.uid, x.uname, x.ph, x.fid FROM (
       SELECT u.id AS uid, u.name AS uname, right(regexp_replace(COALESCE(f->>'phone', ''), '\\D', '', 'g'), 10) AS ph, f->>'id' AS fid
         FROM desk_state s JOIN users u ON u.id = s.user_id
         CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.report->'farmers') = 'array' THEN s.report->'farmers' ELSE '[]'::jsonb END) f
        WHERE u.role = 'agronomist' AND u.id <> $3
       UNION ALL
       SELECT u.id, u.name, right(regexp_replace(COALESCE(f->>'phone', ''), '\\D', '', 'g'), 10), f->>'id'
         FROM desk_state s JOIN users u ON u.id = s.user_id
         CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.state->'uploads') = 'array' THEN s.state->'uploads' ELSE '[]'::jsonb END) up
         CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(up->'farmers') = 'array' THEN up->'farmers' ELSE '[]'::jsonb END) f
        WHERE u.role = 'agronomist' AND u.id <> $3 AND COALESCE(up->>'removed', 'false') <> 'true'
     ) x WHERE x.ph = ANY($1::text[]) OR x.fid = ANY($2::text[])`,
    [phones, ids, Number.isFinite(uid) ? uid : -1]);
  const found = {};
  rows.forEach(r => {
    const keys = [];
    if (r.ph && phones.includes(r.ph)) keys.push(r.ph);
    if (r.fid && ids.includes(r.fid)) keys.push(r.fid);
    keys.forEach(k => { const a = found[k] = found[k] || []; if (!a.some(z => z.id === r.uid)) a.push({ id: r.uid, name: r.uname }) });
  });
  send(res, 200, { found });
});
