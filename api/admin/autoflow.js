const { requireUser, send, readBody, route } = require('../../lib/auth');
const af = require('../../lib/autoflow');

// AI Agri Automations (super admin only).
// GET ?op=flow&district=&per=      → the boxes and their counts (per = today | yday | 7 | 30 | all | d:YYYY-MM-DD)
// GET ?op=node&node=&f=&q=&offset= → the farmers behind one box
// GET ?op=export&district=          → every farmer in the flow, all columns, as a CSV download (full phone numbers: super admin only)
// POST {kind:'active', op:'begin'|'part'|'finish', rows} → replace the active farmer list (own table; desks are not changed)
// POST {kind:'onboard', rows}                            → add / update new onboard farmers (own table)
// GET ?op=plan&asof=&agros=1,2&newPer=20&allowOther=0   → overlap check + each agronomist's list (Call first split equally + 20 new onboard each)
// POST {kind:'lists', asof, agros, newPer, allowOther}   → upload those lists to the agronomists' desks (like the admin's "Upload call list")
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res, 'admin'); if (!me) return;
  if (!me.superadmin) return send(res, 403, { error: 'Only the super admin can open AI Agri Automations.' });
  if (req.method === 'POST') { const b = await readBody(req); return send(res, 200, b.kind === 'lists' ? await af.commit(b, me) : await af.upload(b, me)) }
  const p = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  if (p.op === 'export') {   // every farmer in the flow (district filter applies), all columns, as a CSV download
    const x = await af.exportCsv(p);
    res.statusCode = 200; res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', 'attachment; filename="' + x.name + '"'); return res.end(x.csv);
  }
  send(res, 200, p.op === 'node' ? await af.node(p) : p.op === 'plan' ? await af.plan(p) : await af.flow(p));
});
