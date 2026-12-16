const crypto = require('crypto');
const { send, route } = require('../lib/auth');
const { activeFunnel } = require('../lib/autoflow');
const { feedRow } = require('../lib/funnel-feed');

// GET /api/active-funnel?district=&limit=&offset=   header: x-api-key: <ACTIVE_FUNNEL_API_KEY>  (or Authorization: Bearer <key>)
// Read-only. district defaults to Barabanki, like the Active farmers box; district=all for every district.
// The key is taken from a header only, so it does not end up in links and request logs.
const hash = s => crypto.createHash('sha256').update(String(s)).digest();
module.exports = route(async (req, res) => {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(res, 405, { error: 'Use GET.' }) }
  const want = (process.env.ACTIVE_FUNNEL_API_KEY || '').trim();
  const got = String(req.headers['x-api-key'] || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')).trim();
  if (want.length < 24 || !got || !crypto.timingSafeEqual(hash(got), hash(want))) return send(res, 401, { error: 'Missing or wrong API key.' });
  const q = new URL(req.url, 'http://x').searchParams, d = (q.get('district') || 'Barabanki').trim();
  const { day, district, rows } = await activeFunnel(/^all$/i.test(d) ? '' : d);
  const limit = Math.min(Math.max(parseInt(q.get('limit'), 10) || 500, 1), 1000), offset = Math.max(parseInt(q.get('offset'), 10) || 0, 0);
  send(res, 200, { as_of: day, district: district || 'All', total: rows.length, offset, limit, data: rows.slice(offset, offset + limit).map(feedRow) });
});
