const { requireUser, send, readBody, route } = require('../../lib/auth');
const af = require('../../lib/autoflow');

// AI Agri Automations (super admin only).
// GET ?op=flow&district=&per=      → the boxes and their counts (per = today | yday | 7 | 30 | all | d:YYYY-MM-DD)
// GET ?op=node&node=&f=&q=&offset= → the farmers behind one box
// POST {kind:'active', op:'begin'|'part'|'finish', rows} → replace the active farmer list (own table; desks are not changed)
// POST {kind:'bolna', rows}                              → add / update Bolna AI leads (own table)
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res, 'admin'); if (!me) return;
  if (!me.superadmin) return send(res, 403, { error: 'Only the super admin can open AI Agri Automations.' });
  if (req.method === 'POST') return send(res, 200, await af.upload(await readBody(req), me));
  const p = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  send(res, 200, p.op === 'node' ? await af.node(p) : await af.flow(p));
});
