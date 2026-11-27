const { query } = require('../../lib/db');
const { requireUser, send, publicUser, route } = require('../../lib/auth');

// Call lists on a desk: name, upload time, who uploaded, and the farmers in it (ids only), for the admin's day report.
const listsOf = up => (Array.isArray(up) ? up : []).filter(u => u && !u.seeded && Array.isArray(u.rows)).map(u => ({
  id: u.id, name: u.name, at: u.at, removed: !!u.removed, by: u.by && u.by.role === 'admin' ? 'admin' : 'agronomist',
  counts: u.counts || {}, source: u.source || '', fids: u.rows.map(x => x && x.fid).filter(Boolean) }));

// Cattle entries saved on the desk: farmer id -> cows + buffaloes + goats in the latest entry.
const cattleOf = c => { const o = {}; if (c && typeof c === 'object') Object.entries(c).forEach(([id, L]) => { const x = Array.isArray(L) && L[L.length - 1]; if (x) o[id] = (+x.cow || 0) + (+x.buf || 0) + (+x.goat || 0) }); return o };

// Every agronomist with the report their desk last saved (calls, orders, farmers, lists, queue).
module.exports = route(async (req, res) => {
  const me = await requireUser(req, res, 'admin'); if (!me) return;
  const { rows } = await query(
    `SELECT u.*, s.report, s.version, s.updated_at AS saved_at, s.state->'uploads' AS uploads, s.state->'cattle' AS cattle, s.state->'adminClear' AS clear
     FROM users u LEFT JOIN desk_state s ON s.user_id = u.id
     WHERE u.role = 'agronomist' ORDER BY u.active DESC, u.name`);
  const logins = await query(`SELECT a.at, a.action, u.name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.action IN ('login','login_failed') ORDER BY a.at DESC LIMIT 40`);
  send(res, 200, {
    me: publicUser(me), now: new Date().toISOString(),
    agronomists: rows.map(r => Object.assign(publicUser(r), { report: r.report || null, version: r.version || 0, saved_at: r.saved_at, lists: listsOf(r.uploads), cattle: cattleOf(r.cattle), clear: r.clear && typeof r.clear === 'object' ? r.clear : null })),
    logins: logins.rows,
  });
});
