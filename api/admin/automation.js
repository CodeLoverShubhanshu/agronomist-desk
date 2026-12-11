const { requireUser, send, route } = require('../../lib/auth');
const { snapshot } = require('../../lib/automation');

// GET /api/admin/automation → AI Agri Automations snapshot (funnel counts, callback locks, priority engine, today's plan).
// Super admin only. Read-only: nothing on any desk is changed.
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res, 'admin'); if (!me) return;
  if (!me.superadmin) return send(res, 403, { error: 'Only the super admin can open AI Agri Automations.' });
  if (req.method !== 'GET') return send(res, 405, { error: 'Use GET' });
  send(res, 200, await snapshot({ district: new URL(req.url, 'http://x').searchParams.get('district') || '' }));
});
