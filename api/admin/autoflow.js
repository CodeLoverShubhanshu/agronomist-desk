const { requireUser, send, readBody, route } = require('../../lib/auth');
const af = require('../../lib/autoflow');

// AI Agri Automations (super admin only).
// GET ?op=flow&district=&per=      → the boxes and their counts (per = today | yday | 7 | 30 | all | d:YYYY-MM-DD)
// GET ?op=node&node=&f=&q=&offset= → the farmers behind one box
// POST {kind:'active', op:'begin'|'part'|'finish', rows} → replace the active farmer list (own table; desks are not changed)
// POST {kind:'onboard', rows}                            → add / update new onboard farmers (own table)
// GET ?op=plan&asof=&agros=1,2&newPer=20&add=k..&remove=k.. → overlap check (overlap[] lists each overlapping Call first farmer; add / remove are the admin's choices) + each agronomist's list (Call first split equally + 20 new onboard each)
// POST {kind:'lists', asof, agros, newPer, add, remove}   → upload those lists to the agronomists' desks (like the admin's "Upload call list")
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res, 'admin'); if (!me) return;
  if (!me.superadmin) return send(res, 403, { error: 'Only the super admin can open AI Agri Automations.' });
  if (req.method === 'POST') { const b = await readBody(req); return send(res, 200, b.kind === 'lists' ? await af.commit(b, me) : await af.upload(b, me)) }
  const p = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  send(res, 200, p.op === 'node' ? await af.node(p) : p.op === 'plan' ? await af.plan(p) : await af.flow(p));
});
