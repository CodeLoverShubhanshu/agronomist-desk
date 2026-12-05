const { audit } = require('../lib/db');
const { requireUser, send, readBody, route } = require('../lib/auth');

// POST /api/clienterror {msg, stack, view, farmer, crop} → the desk could not draw a page: keep the error in the audit log
// so the admin / developer can see exactly what failed. Nothing else is changed.
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res); if (!me) return;
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  const b = await readBody(req), s = (v, n) => String(v == null ? '' : v).slice(0, n);
  await audit(me.id, 'client_error', { msg: s(b.msg, 300), stack: s(b.stack, 900), view: s(b.view, 40), farmer: s(b.farmer, 60), crop: s(b.crop, 80), form: s(b.form, 400) }).catch(() => {});
  return send(res, 200, { ok: true });
});
