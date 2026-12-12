// Keep only the named agronomists active. Every other agronomist:
//   1. their callbacks, undecided and pending calls are cleared (same as the admin "Clear callbacks and pending calls"
//      tool: a full copy goes to the audit log as 'queue_cleared', the desk gets state.adminClear)
//   2. their login is switched off (active = false, signed out everywhere)
// Nothing else is deleted: calls, orders, farmers and POP stay in the database.
//
//   node scripts/keep-only-agronomists.js            → dry run: shows who is kept / switched off and what would be cleared
//   node scripts/keep-only-agronomists.js --apply    → does it
const { query } = require('../lib/db');
const { openItems, istDay } = require('../lib/clear-queue');

const KEEP = ['Anamika', 'Garima Tiwari', 'Harsh', 'Himanshu Singh', 'Jyoti Verma', 'Raj', 'Shaumya'];
const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

(async () => {
  const apply = process.argv.includes('--apply');
  const { rows } = await query(`SELECT u.id, u.name, u.username, u.active, s.state, s.report FROM users u LEFT JOIN desk_state s ON s.user_id = u.id WHERE u.role = 'agronomist' ORDER BY u.name`);
  const keepSet = new Set(KEEP.map(norm));
  const kept = rows.filter(r => keepSet.has(norm(r.name)));
  const missing = KEEP.filter(k => !kept.some(r => norm(r.name) === norm(k)));
  if (missing.length) { console.error('Not found by name, stopping: ' + missing.join(', ')); process.exit(1) }
  const off = rows.filter(r => !keepSet.has(norm(r.name)));
  const now = new Date(), today = istDay(now), types = ['Callback', 'Undecided', 'Pending call'];
  const mark = { at: now.toISOString(), day: today, by: 'Super admin (script)', types };

  console.log('Kept active (' + kept.length + '): ' + kept.map(r => r.name + (r.active ? '' : ' [already off]')).join(', '));
  console.log('Switched off (' + off.length + '):');
  for (const r of off) {
    const items = openItems(r.state || {}, r.report || {}, today);
    const c = t => items.filter(x => x.type === t).length;
    console.log(`  ${r.name} (${r.username})${r.active ? '' : ' [already off]'}: ${c('Callback')} callbacks, ${c('Undecided')} undecided, ${c('Pending call')} pending calls`);
    if (!apply) continue;
    await query(`INSERT INTO audit_log (user_id, action, detail) VALUES (NULL, 'queue_cleared', $1::jsonb)`, [JSON.stringify({ agronomist: r.id, name: r.name, mark, items })]);
    await query(`UPDATE desk_state SET state = jsonb_set(CASE WHEN jsonb_typeof(state) = 'object' THEN state ELSE '{}'::jsonb END, '{adminClear}', $2::jsonb), updated_at = now() WHERE user_id = $1`, [r.id, JSON.stringify(mark)]);
    await query(`UPDATE users SET active = false, session_ver = session_ver + 1 WHERE id = $1`, [r.id]);
    await query(`INSERT INTO audit_log (user_id, action, detail) VALUES (NULL, 'user_updated', $1::jsonb)`, [JSON.stringify({ id: r.id, fields: ['active'], by: 'keep-only-agronomists script' })]);
  }
  console.log(apply ? 'Done.' : 'Dry run only. Run again with --apply to do it.');
  process.exit(0);
})().catch(e => { console.error(e.message); process.exit(1) });
