/* AI Agri Automations (super admin): the call flow as boxes. Click a box to see the farmers behind it.
   Active farmers and New onboard farmers take an upload. Counts follow the district and the day picked at the top, and refresh every minute. */
window.AutoFlow = (function () {
  'use strict';
  var root = null, S = {node: 'active', f: '', q: '', offset: 0, dist: 'Barabanki', per: 'today', asof: '', sel: null, newPer: 20, allowOther: false, takeBack: true, add: {}, rem: {}, plan: null, planBusy: false, planMsg: ''}, flow = null, data = null, busy = false, msg = '', timer = null, qTimer = null, loadSeq = 0, flowSeq = 0;
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c] }) };
  var fmt = function (n) { return (+n || 0).toLocaleString('en-IN') };
  var G = '#2B5E45', DEEP = '#1F4A35', MINT = '#E4F1E9', LINE = '#DFE6E2', MUTED = '#61706A';
  var W = 180, H = 96;
  var MY = 190, SY = 430;   /* main row, side row */
  var BOX = [
    {id: 'active', x: 40, y: MY, n: '1', t: 'Active farmers', s: 'upload the list', c: 'active', u: 'farmers'},
    {id: 'priority', x: 300, y: MY, n: '2', t: 'Priority engine', s: '@asof', c: 'priority', u: 'call first'},
    {id: 'onboard', x: 545, y: 20, w: 210, n: '', t: 'New onboard farmers', s: '20 per agronomist · POP half', c: 'onboard', u: 'farmers', top: 1},
    {id: 'today', x: 560, y: MY, n: '3', t: 'Call lists', s: '@per', c: 'today', u: 'farmers'},
    {id: 'desks', x: 820, y: MY, n: '4', t: 'Agronomist desks', s: 'A1 … AN', c: 'desks', u: 'agronomists'},
    {id: 'outcomes', x: 1080, y: MY, n: '5', t: 'Call outcome', s: '@per', c: 'outcomes', u: 'calls'},
    {id: 'whatsapp', x: 300, y: SY, n: '', t: 'WhatsApp', s: 'capacity only · daily', c: 'whatsapp', u: 'farmers', side: 1},
    {id: 'out', x: 560, y: SY, n: '', t: 'Out of flow', s: 'not interested, closed', c: 'out', u: 'farmers', side: 1},
    {id: 'callbacks', x: 820, y: SY, n: '', t: 'Callback queue', s: 'locked to the owner', c: 'callbacks', u: 'open', side: 1},
    {id: 'senior', x: 1080, y: SY, n: '', t: 'Senior → BSO', s: 'price · trust · demo', c: 'senior', u: 'referred', side: 1}
  ];
  function css() {
    if (document.getElementById('afCss')) return;
    var st = document.createElement('style'); st.id = 'afCss';
    st.textContent = '.af{margin-top:14px;display:flex;flex-direction:column;gap:14px}.af .card{background:#fff;border:1px solid ' + LINE + ';border-radius:16px;padding:16px 18px}'
      + '.afh{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.afh h2{margin:0;font:600 20px Outfit,Mukta,system-ui,sans-serif;color:' + DEEP + '}.afh .sp{flex:1}.afh .sub{color:' + MUTED + ';font-size:14px}'
      + '.afb{border:0;background:' + G + ';color:#fff;border-radius:10px;padding:9px 14px;font:600 15px Mukta,system-ui,sans-serif;cursor:pointer}.afb:disabled{opacity:.6}.afb.ghost{background:#fff;color:' + G + ';border:1px solid ' + G + '}'
      + '.afsvg{width:100%;height:auto;display:block}.afbox{cursor:pointer}.afbox rect.bg{fill:#fff;stroke:' + LINE + ';stroke-width:1.5;transition:all .15s}.afbox:hover rect.bg{stroke:' + G + ';stroke-width:2.5;filter:drop-shadow(0 4px 10px rgba(43,94,69,.25))}'
      + '.afbox.sel rect.bg{fill:' + MINT + ';stroke:' + G + ';stroke-width:3}.afbox.side rect.bg{fill:#FBFCFB}.afbox.side.sel rect.bg{fill:' + MINT + '}'
      + '.afbox text{font-family:Mukta,system-ui,sans-serif;pointer-events:none}.aft{font-weight:700;font-size:16px;fill:#1D2A24}.afs{font-size:12.5px;fill:' + MUTED + '}.afc{font:700 26px Outfit,Mukta,system-ui,sans-serif;fill:' + G + '}.afu{font-size:12px;fill:' + MUTED + '}'
      + '.afe{fill:none;stroke:' + G + ';stroke-width:2.2}.afe.dash{stroke-dasharray:7 6;animation:afd 1.2s linear infinite}.afe.ret{stroke:#A7B8AE}@keyframes afd{to{stroke-dashoffset:-26}}.afl{font:500 12px Mukta,system-ui,sans-serif;fill:' + MUTED + '}'
      + '.afch{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 0}.afch button{border:1px solid ' + LINE + ';background:#fff;border-radius:999px;padding:6px 12px;font:500 14px Mukta,system-ui,sans-serif;cursor:pointer;color:#1D2A24}.afch button[aria-pressed=true]{background:' + G + ';color:#fff;border-color:' + G + '}.afch b{margin-left:4px}'
      + '.afk{display:flex;gap:10px;flex-wrap:wrap;margin:10px 0 0}.afk div{background:' + MINT + ';border-radius:12px;padding:8px 14px;min-width:96px}.afk b{display:block;font:700 22px Outfit,Mukta,system-ui,sans-serif;color:' + DEEP + '}.afk span{font-size:13px;color:' + MUTED + '}'
      + '.aftb{overflow:auto;margin-top:12px;border:1px solid ' + LINE + ';border-radius:12px}.aftb table{border-collapse:collapse;width:100%;font-size:14px}.aftb th{position:sticky;top:0;background:#F3F6F4;text-align:left;padding:8px 10px;color:' + MUTED + ';font-weight:600;white-space:nowrap}.aftb td{padding:7px 10px;border-top:1px solid #EEF2EF;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis}.aftb tr:hover td{background:#FAFCFB}'
      + '.afy{display:inline-block;border-radius:999px;padding:2px 10px;font-size:13px;font-weight:600}.afy.green{background:#E4F1E9;color:' + DEEP + '}.afy.warm{background:#FFF1DD;color:#9A5B07}.afy.hot{background:#FCEBEC;color:#C9353A}.afy.mute{background:#EEF1EF;color:' + MUTED + '}.afy.blue{background:#E6EFFB;color:#2457A6}'
      + '.afq{display:flex;gap:10px;align-items:center;margin-top:12px;flex-wrap:wrap}.afq input{font:inherit;border:1px solid ' + LINE + ';border-radius:10px;padding:8px 12px;min-width:240px}.afp{margin-left:auto;display:flex;gap:8px;align-items:center;color:' + MUTED + ';font-size:14px}.afp button{border:1px solid ' + LINE + ';background:#fff;border-radius:8px;padding:5px 12px;cursor:pointer;font:inherit}.afp button:disabled{opacity:.4;cursor:default}';
    document.head.appendChild(st);
  }


  function asofLabel() { var d = S.asof || (flow && flow.boxes.scoreDay) || ''; return d ? (+d.slice(8, 10)) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+d.slice(5, 7) - 1] : 'today' }
  function perLabel() { return flow ? flow.period.label : ({today: 'today', yday: 'yesterday', '7': 'last 7 days', '30': 'last 30 days', all: 'all time'})[S.per] || S.per.slice(2) }
  function edge(d, cls, label, lx, ly, anchor) {
    return '<path class="afe ' + (cls || '') + '" d="' + d + '" marker-end="url(#afa' + (cls === 'dash ret' ? 'r' : '') + ')"/>' + (label ? '<text class="afl" x="' + lx + '" y="' + ly + '"' + (anchor ? ' text-anchor="' + anchor + '"' : '') + '>' + esc(label) + '</text>' : '');
  }
  function svg() {
    var MAIN = BOX.filter(function (b) { return !b.side && !b.top }), B = {}; BOX.forEach(function (b) { B[b.id] = b });
    var cx = function (b) { return b.x + (b.w || W) / 2 }, my = MY + H / 2, mb = MY + H, st = SY;
    var h = '<svg class="afsvg" viewBox="0 0 1300 600" role="img" aria-label="Call flow: active farmers, priority engine (70%) and new onboard farmers (30%) into the call lists, agronomist desks, call outcome, and the side lanes"><defs>'
      + '<marker id="afa" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="' + G + '"/></marker>'
      + '<marker id="afar" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#A7B8AE"/></marker></defs>';
    for (var i = 0; i < MAIN.length - 1; i++) h += edge('M' + (MAIN[i].x + W) + ',' + my + ' L' + (MAIN[i + 1].x - 2) + ',' + my, 'dash', i === 1 ? 'call first' : '', (MAIN[i].x + W + MAIN[i + 1].x) / 2, my - 8, 'middle');
    var pr = B.priority, ou = B.outcomes, tl = B.today;
    h += edge('M' + cx(B.onboard) + ',' + (20 + H) + ' V' + (MY - 4), 'dash', '+ 20 each', cx(B.onboard) + 8, (20 + H + MY) / 2 + 4, 'start');
    h += edge('M' + cx(pr) + ',' + mb + ' V' + (st - 2), 'dash', 'capacity only', cx(pr) + 8, (mb + st) / 2, 'start');
    h += edge('M' + cx(ou) + ',' + mb + ' V' + (mb + 50) + ' H' + cx(B.out) + ' V' + (st - 2), 'dash', 'not interested · not reachable', cx(B.out) + 8, mb + 42, 'start');
    h += edge('M' + cx(B.callbacks) + ',' + (mb + 50) + ' V' + (st - 2), 'dash', 'callback', cx(B.callbacks) - 8, (mb + 50 + st) / 2 + 10, 'end');
    h += edge('M' + cx(ou) + ',' + (mb + 50) + ' V' + (st - 2), 'dash', 'price / trust', cx(ou) + 8, (mb + 50 + st) / 2 + 10, 'start');
    h += edge('M' + (cx(B.callbacks) + 24) + ',' + (st - 2) + ' V' + (mb + 4), 'dash', 'due date · same agronomist', cx(B.callbacks) + 32, mb + 26, 'start');
    h += edge('M' + (ou.x + W) + ',' + my + ' H1296 V580 H' + cx(B.active) + ' V' + (mb + 4), 'dash ret', 'Ordered · Undecided · BSO done · callback released → back to the active farmers, scored again every day', 680, 572, 'middle');
    BOX.forEach(function (b) {
      var c = flow ? flow.boxes[b.c] : null, val = c == null ? '…' : fmt(c), sub = b.s === '@per' ? perLabel() : b.s === '@asof' ? 'call first · as of ' + asofLabel() : b.s;
      h += '<g class="afbox' + (b.side ? ' side' : '') + (S.node === b.id ? ' sel' : '') + '" data-node="' + b.id + '" role="button" tabindex="0" aria-label="' + esc(b.t) + '"><rect class="bg" x="' + b.x + '" y="' + b.y + '" width="' + (b.w || W) + '" height="' + H + '" rx="14"/>'
        + (b.n ? '<circle cx="' + cx(b) + '" cy="' + b.y + '" r="11" fill="' + G + '"/><text x="' + cx(b) + '" y="' + (b.y + 4) + '" text-anchor="middle" font-size="12" font-weight="700" fill="#fff">' + b.n + '</text>' : '')
        + '<text class="aft" x="' + (b.x + 14) + '" y="' + (b.y + 28) + '">' + esc(b.t) + '</text><text class="afs" x="' + (b.x + 14) + '" y="' + (b.y + 46) + '">' + esc(sub) + '</text>'
        + '<text class="afc" x="' + (b.x + 14) + '" y="' + (b.y + 80) + '">' + val + '</text><text class="afu" x="' + (b.x + 14 + String(val).length * 16.5 + 8) + '" y="' + (b.y + 80) + '">' + esc(b.u) + '</text></g>';
    });
    return h + '</svg>';
  }
  function cell(v) { return v && typeof v === 'object' ? '<span class="afy ' + esc(v.c) + '">' + esc(v.t) + '</span>' : esc(v); }
  function kpis() {
    if (!flow) return '';
    var s = flow.summary, pc = function (a, b) { return b ? Math.round(100 * a / b) + '%' : '–' };
    var K = [['b', 'Farmers in the flow', s.farmers, fmt(s.onDesks) + ' on agronomist desks (a farmer on 2 desks counts once)'], ['g', 'Active funnel', s.active, (s.activeFarmers != null ? 'of ' + fmt(s.activeFarmers) + ' active farmers (crop, land, sowing date)' : pc(s.active, s.farmers) + ' of farmers') + ' · ' + fmt(s.undecided) + ' undecided back'],
      ['v', 'Callbacks locked', s.callback, fmt(s.dueToday) + ' due today · ' + fmt(s.rolled) + ' roll over'], ['w', 'Senior check (BSO)', s.senior, 'price, trust or demo'],
      ['r', 'Out of flow (closed)', s.out, fmt(s.notInterested) + ' not interested · ' + fmt(s.notReachable) + ' not reachable'], ['g', 'Farmers who ordered', s.ordered, fmt(flow.boxes.orders) + ' orders ' + perLabel()]];
    return '<div class="kpis" style="margin:12px 0 4px">' + K.map(function (k) { return '<div class="kpi ' + k[0] + '"><span>' + k[1] + '</span><b class="num">' + fmt(k[2]) + '</b><small>' + esc(k[3]) + '</small></div>' }).join('') + '</div>';
  }
  function upInfo(kind) { var U = flow && flow.uploads && flow.uploads[kind]; return U && U.rows ? '<span class="sub"><b>Current list:</b> ' + esc(U.fileName || 'uploaded list') + ' · ' + fmt(U.rows) + ' farmers' + (U.at ? ' · ' + new Date(U.at).toLocaleString('en-IN', {day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'}) : '') + '</span><button class="afb ghost" data-rmlist="' + kind + '" type="button"' + (busy ? ' disabled' : '') + '>Remove list</button>' : '<span class="sub"><b>No list uploaded.</b></span>' }
  function detail() {
    var d = data; if (!d) return '<p class="afh sub">Loading…</p>';
    var h = '<div class="afh"><h2>' + esc(d.title) + '</h2><span class="sub">' + (d.total != null ? fmt(d.total) + ' rows' : '') + '</span></div><p class="sub" style="margin:6px 0 0;color:' + MUTED + '">' + esc(d.blurb) + '</p>';
    if (d.upload === 'active') h += '<div class="afq"><button class="afb" data-up="active" type="button"' + (busy ? ' disabled' : '') + '>Upload active farmer list</button><input type="file" id="afile-active" accept=".xlsx,.xls,.xlsm,.csv" hidden>' + upInfo('active') + '</div><div class="afq" style="margin-top:4px"><span class="sub">Excel or CSV with Farmer ID, name, phone, village, district, crop, variety, DOS, land, source. Replaces the previous list.</span></div>';
    if (d.upload === 'onboard') h += '<div class="afq"><button class="afb" data-up="onboard" type="button"' + (busy ? ' disabled' : '') + '>Upload new onboard farmers</button><input type="file" id="afile-onboard" accept=".xlsx,.xls,.xlsm,.csv" hidden>' + upInfo('onboard') + '</div><div class="afq" style="margin-top:4px"><span class="sub">Excel or CSV with Farmer ID, name, phone, village, crop, variety, DOS and land. Half-filled POP is fine; the agronomist completes it on the call. A new upload adds to the current list (same Farmer ID or phone is updated): to start fresh, Remove list first.</span></div>';
    if (d.asof) {
      h += '<div class="afq" style="align-items:flex-end"><label class="sub" style="display:flex;flex-direction:column;gap:4px">Score as of (k counts from this day)<input type="date" id="afasof" value="' + esc(S.asof || d.asof) + '" style="min-width:0"></label><button class="afb" id="afgen" type="button">Generate priority</button>'
        + '<span class="sub">Scored ' + fmt(d.scored) + ' farmers as of ' + esc(d.asof.split('-').reverse().join('-')) + '. Set tomorrow\'s date to prepare tomorrow\'s list.</span></div>';
      if (d.compare) { var C = d.compare, W = C.why, T = ['Call first', 'Call next', 'Capacity only', 'Skip'];
        var R = [[W.callback, 'locked on a callback (not scored)'], [W.senior, 'with the senior agronomist / BSO (not scored)'], [W.out, 'out of the flow (not scored)'], [W.noPop, 'crop missing or not in POP (counted apart here, Skip on the sheet)'],
          [W.newer, 'moved tier: the desk has a newer call or order than the sheet (z = 0 for 3 / 7 days)'], [W.filled, 'moved tier: crop, sowing date or land filled on the desk'], [W.district, 'not in ' + esc(S.dist || 'this district')], [W.dup, 'listed twice in the sheet (same phone)']].filter(function (x) { return x[0] });
        h += '<div class="aftb" style="margin-top:10px"><table><thead><tr><th></th>' + T.map(function (t) { return '<th>' + t + '</th>' }).join('') + '</tr></thead><tbody>'
          + '<tr><td>Your sheet alone (' + fmt(C.rows) + ' rows, like the priority page)</td>' + T.map(function (t) { return '<td>' + fmt(C.sheet[t]) + '</td>' }).join('') + '</tr>'
          + '<tr><td><b>Here, with the desks</b></td>' + T.map(function (t) { return '<td><b>' + fmt(C.here[t]) + '</b></td>' }).join('') + '</tr></tbody></table></div>'
          + '<p class="sub" style="margin:8px 0 0">Why they differ: ' + (R.length ? R.map(function (x) { return '<b>' + fmt(x[0]) + '</b> ' + x[1] }).join(' · ') : 'no difference') + (C.extra ? ' · <b>' + fmt(C.extra) + '</b> farmers on the desks but not in the sheet are scored here too' : '') + '.</p>' }
      if (d.checks && d.checks.length) h += '<details style="margin-top:10px"><summary class="sub" style="cursor:pointer"><b>Rows to check</b> · ' + fmt(d.issues) + ' farmers have a data issue. They are still scored.</summary><div class="afch">' + d.checks.map(function (c) { return '<span class="afy mute" style="font-weight:500">' + esc(c.t) + ' · ' + fmt(c.n) + '</span>' }).join('') + '</div></details>';
      if (d.missing && d.missing.length) h += '<details style="margin-top:6px"><summary class="sub" style="cursor:pointer"><b>Crops missing from POP data</b> · these farmers get no k value and score 0</summary><div class="afch">' + d.missing.map(function (c) { return '<span class="afy warm" style="font-weight:500">' + esc(c.t) + ' · ' + fmt(c.n) + '</span>' }).join('') + '</div></details>';
    }
    if (d.builder) h += builder(d.builder);
    if (d.summary) h += '<div class="afk">' + d.summary.map(function (k) { return '<div><b>' + fmt(k.value) + '</b><span>' + esc(k.label) + '</span></div>' }).join('') + '</div>';
    if (d.filters) h += '<div class="afch">' + d.filters.map(function (f) { return '<button type="button" data-f="' + esc(f.key) + '" aria-pressed="' + (d.f === f.key) + '">' + esc(f.label) + '<b>' + fmt(f.n) + '</b></button>' }).join('') + '</div>';
    h += '<div class="afq"><input id="afq" type="search" placeholder="Search name, ID, village or crop" value="' + esc(S.q) + '">'
      + '<span class="afp"><button type="button" data-pg="-1"' + (d.offset <= 0 ? ' disabled' : '') + '>Previous</button>' + (d.total ? (d.offset + 1) + '–' + Math.min(d.offset + d.rows.length, d.total) + ' of ' + fmt(d.total) : 'No rows') + '<button type="button" data-pg="1"' + (d.offset + d.limit >= d.total ? ' disabled' : '') + '>Next</button></span></div>';
    h += '<div class="aftb"><table><thead><tr>' + d.columns.map(function (c) { return '<th>' + esc(c) + '</th>' }).join('') + '</tr></thead><tbody>'
      + (d.rows.length ? d.rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + cell(c) + '</td>' }).join('') + '</tr>' }).join('') : '<tr><td colspan="' + d.columns.length + '" style="padding:18px;color:' + MUTED + '">Nothing here right now.</td></tr>') + '</tbody></table></div>';
    return h;
  }
  function builder(B) {
    if (!S.sel) S.sel = {};
    var P = S.plan, any = B.agronomists.some(function (a) { return S.sel[a.id] });
    var h = '<div class="card" style="margin-top:12px;background:#F7FAF8"><div class="afh"><h2 style="font-size:17px">Make the lists</h2><span class="sub">Call first farmers (priority as of ' + esc(asofLabel()) + ') split equally + new onboard farmers for each agronomist you tick. Check overlap, then Add or Remove any overlapping farmer before you upload.</span></div>'
      + '<div class="afch">' + B.agronomists.map(function (a) { return '<button type="button" data-agsel="' + a.id + '" aria-pressed="' + !!S.sel[a.id] + '">' + esc(a.name) + '</button>' }).join('') + '<button type="button" data-agall="1">All</button><button type="button" data-agall="0">None</button></div>'
      + '<div class="afq"><label class="sub" style="display:flex;align-items:center;gap:6px">New onboard per agronomist <input type="number" id="afnewper" min="0" max="200" value="' + S.newPer + '" style="min-width:0;width:80px"></label>'
      + '<button class="afb ghost" id="afplan" type="button"' + (any && !S.planBusy ? '' : ' disabled') + '>Check overlap</button>'
      + '<button class="afb" id="afcommit" type="button"' + (P && P.agronomists.some(function (a) { return a.total }) && !S.planBusy ? '' : ' disabled') + '>' + (P ? 'Upload lists to ' + P.agronomists.filter(function (a) { return a.total }).length + ' agronomist' + (P.agronomists.filter(function (a) { return a.total }).length === 1 ? '' : 's') : 'Upload lists') + '</button></div>';
    if (S.planMsg) h += '<p class="sub" style="margin:8px 0 0;color:' + G + '">' + esc(S.planMsg) + '</p>';
    if (P) {
      var OV = P.overlap || [], inN = OV.filter(function (x) { return x.inList }).length;
      var WHY = {mine: 'On their desk, called before', pending: 'On their list, not called yet', other: 'With another agronomist'};
      h += '<p class="sub" style="margin:10px 0 0"><b>' + fmt(P.poolCallFirst) + '</b> Call first · <b>' + fmt(OV.length) + '</b> overlap (<b>' + fmt(inN) + '</b> added, <b>' + fmt(OV.length - inN) + '</b> left out)' + (P.skip.noPhone ? ' · ' + fmt(P.skip.noPhone) + ' no phone' : '') + '</p>';
      if (OV.length) h += '<div class="afq" style="margin-top:6px"><button type="button" class="afb ghost" data-ovall="add"' + (S.planBusy ? ' disabled' : '') + '>Add all</button><button type="button" class="afb ghost" data-ovall="rem"' + (S.planBusy ? ' disabled' : '') + '>Remove all</button></div>'
        + '<div class="aftb" style="max-height:320px;overflow:auto"><table><thead><tr><th>Farmer</th><th>Crop</th><th>Already with</th><th>Status</th><th>On list</th><th></th></tr></thead><tbody>'
        + OV.map(function (x) { return '<tr><td><b>' + esc(x.name || x.id) + '</b>' + (x.id ? ' <span class="sub">' + esc(x.id) + '</span>' : '') + '</td><td>' + esc(x.crop || '–') + '</td><td>' + esc(x.with) + '</td><td>' + esc(WHY[x.why] || '') + '</td><td>' + (x.inList ? '<span class="afy green">Added</span>' : '<span class="afy mute">Left out</span>') + '</td><td><button type="button" class="afb' + (x.inList ? ' ghost' : '') + '" data-ov="' + esc(x.key) + '" data-ovdo="' + (x.inList ? 'rem' : 'add') + '"' + (S.planBusy ? ' disabled' : '') + '>' + (x.inList ? 'Remove' : 'Add') + '</button></td></tr>' }).join('') + '</tbody></table></div>';
      h += ''
        + '<div class="aftb"><table><thead><tr><th>Agronomist</th><th>Call first</th><th>of which put back</th><th>New onboard</th><th>List</th><th>First farmers</th></tr></thead><tbody>'
        + P.agronomists.map(function (a) { return '<tr><td><b>' + esc(a.name) + '</b></td><td>' + fmt(a.callFirst) + '</td><td>' + fmt(a.back) + '</td><td>' + fmt(a.onboard) + (a.onboard < P.newPer ? ' <span class="afy warm">short</span>' : '') + '</td><td><b>' + fmt(a.total) + '</b></td><td>' + a.sample.map(function (r) { return esc(r[0]) + ' (' + esc(r[3]) + ')' }).join(', ') + '</td></tr>' }).join('') + '</tbody></table></div>';
    }
    return h + '</div>';
  }
  function selIds() { return Object.keys(S.sel || {}).filter(function (k) { return S.sel[k] }).join(',') }
  function readBuilder() { var n = document.getElementById('afnewper'); if (n) S.newPer = Math.max(0, Math.min(200, Math.round(+n.value || 0))) }
  function keys(o) { return Object.keys(o || {}).filter(function (k) { return o[k] }).join(',') }
  function runPlan() {
    readBuilder(); S.planBusy = true; S.planMsg = S.plan ? 'Updating…' : 'Checking overlap…'; draw();
    api('/api/admin/autoflow?op=plan' + qs() + '&agros=' + selIds() + '&newPer=' + S.newPer + '&allowOther=' + (S.allowOther ? 1 : 0) + '&takeBack=' + (S.takeBack ? 1 : 0) + '&add=' + keys(S.add) + '&remove=' + keys(S.rem)).then(function (j) { S.plan = j; S.planMsg = '' }).catch(function (e) { S.planMsg = 'Could not check: ' + e.message }).then(function () { S.planBusy = false; draw() });
  }
  function runCommit() {
    var P = S.plan; if (!P) return; var L = P.agronomists.filter(function (a) { return a.total });
    if (!confirm('Upload these lists now?\n\n' + L.map(function (a) { return a.name + ': ' + a.callFirst + ' call first' + (a.back ? ' (' + a.back + ' put back)' : '') + ' + ' + a.onboard + ' new onboard = ' + a.total }).join('\n') + (P.skip.takenBack ? '\n\n' + P.skip.takenBack + ' farmers already on these desks go back on the same agronomist\'s list (old callback / undecided removed).' : '') + '\n\nEach list is added to that agronomist\'s call queue, like "Upload call list" on the admin desk. The overlap is checked again just before saving.')) return;
    S.planBusy = true; S.planMsg = 'Uploading the lists…'; draw();
    api('/api/admin/autoflow', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({kind: 'lists', district: S.dist, asof: S.asof, agros: selIds(), newPer: S.newPer, allowOther: S.allowOther, takeBack: S.takeBack, add: keys(S.add), remove: keys(S.rem)})})
      .then(function (j) { S.add = {}; S.rem = {}; S.planMsg = 'Uploaded: ' + (j.uploaded.length ? j.uploaded.map(function (a) { return a.name + ' ' + a.total + ' (' + a.callFirst + ' call first + ' + a.onboard + ' new)' }).join(' · ') : 'nothing to upload') + '. The agronomists see the list when they open or refresh their desk.'; S.plan = null })
      .catch(function (e) { S.planMsg = 'Upload failed: ' + e.message }).then(function () { S.planBusy = false; S.per = 'today'; reload() });
  }
  function controls() {
    var D = flow ? flow.districts : [{name: 'Barabanki'}], all = flow ? flow.districts.reduce(function (t, d) { return t + d.n }, 0) : null;
    if (S.dist && !D.some(function (d) { return d.name === S.dist })) D = D.concat([{name: S.dist, n: 0}]);
    var P = [['today', 'Today'], ['yday', 'Yesterday'], ['7', '7 days'], ['30', '30 days'], ['all', 'All']];
    return '<div class="afh" style="margin-top:10px;gap:10px"><label class="sub" style="display:flex;align-items:center;gap:6px">District <select id="afdist" style="font:inherit;padding:6px 8px;border:1px solid ' + LINE + ';border-radius:8px">'
      + '<option value=""' + (S.dist ? '' : ' selected') + '>All districts' + (all != null ? ' (' + fmt(all) + ')' : '') + '</option>'
      + D.map(function (d) { return '<option value="' + esc(d.name) + '"' + (d.name === S.dist ? ' selected' : '') + '>' + esc(d.name) + (d.n != null ? ' (' + fmt(d.n) + ')' : '') + '</option>' }).join('') + '</select></label>'
      + '<div class="afch" style="margin:0">' + P.map(function (p) { return '<button type="button" data-afper="' + p[0] + '" aria-pressed="' + (S.per === p[0]) + '">' + p[1] + '</button>' }).join('')
      + '<input type="date" id="afday" value="' + (S.per.indexOf('d:') === 0 ? S.per.slice(2) : '') + '" style="font:inherit;border:1px solid ' + LINE + ';border-radius:999px;padding:4px 10px" aria-label="Pick a day"></div></div>';
  }
  function draw() {
    if (!root) return;
    var keepQ = document.activeElement && document.activeElement.id === 'afq', pos = keepQ ? document.activeElement.selectionStart : 0;
    root.innerHTML = '<div class="af"><div class="card"><div class="afh"><h2>AI Agri Automations</h2><span class="sub">' + (flow ? (S.dist ? esc(S.dist) + ' farmers' : 'All districts') + ' · ' + esc(perLabel()) + ' · live, refreshes every minute · ' + new Date().toLocaleTimeString('en-IN', {hour: 'numeric', minute: '2-digit'}) : 'Loading…') + '</span><span class="sp"></span>'
      + '<a class="afb ghost" href="/flow" target="_blank" rel="noopener" style="text-decoration:none">Animated version</a><button class="afb" id="afref" type="button"' + (busy ? ' disabled' : '') + '>Refresh</button></div>'
      + controls() + kpis()
      + (msg ? '<p style="margin:8px 0 0;color:' + G + '">' + esc(msg) + '</p>' : '') + '<p class="sub" style="margin:6px 0 8px;color:' + MUTED + '">Click any box to see the farmers behind it. Active farmers and New onboard farmers take an upload. Nothing on the agronomist desks is changed from here.</p>' + svg() + '</div><div class="card" id="afdetail">' + detail() + '</div></div>';
    if (keepQ) { var q = document.getElementById('afq'); if (q) { q.focus(); try { q.setSelectionRange(pos, pos) } catch (e) {} } }
  }
  function api(u, opt) { return fetch(u, Object.assign({credentials: 'same-origin', cache: 'no-store'}, opt || {})).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Error'); return j }) }) }
  function qs() { return '&district=' + encodeURIComponent(S.dist) + '&per=' + encodeURIComponent(S.per) + (S.asof ? '&asof=' + S.asof : '') }
  function loadFlow() { var seq = ++flowSeq; return api('/api/admin/autoflow?op=flow' + qs()).then(function (j) { if (seq !== flowSeq) return; flow = j; draw() }).catch(function (e) { msg = 'Could not load: ' + e.message; draw() }) }
  function loadNode() {
    var seq = ++loadSeq, u = '/api/admin/autoflow?op=node&node=' + encodeURIComponent(S.node) + qs() + '&offset=' + S.offset + '&limit=50' + (S.f ? '&f=' + encodeURIComponent(S.f) : '') + (S.q ? '&q=' + encodeURIComponent(S.q) : '');
    return api(u).then(function (j) { if (seq !== loadSeq) return; data = j; if (S.f === '' && j.f) S.f = j.f; draw() }).catch(function (e) { if (seq !== loadSeq) return; data = {title: 'Could not load', blurb: e.message, columns: [], rows: [], total: 0, offset: 0, limit: 50}; draw() });
  }
  function reload() { loadFlow(); loadNode() }
  function pick(id) { S.node = id; S.f = ''; S.q = ''; S.offset = 0; data = null; draw(); loadNode(); var d = document.getElementById('afdetail'); if (d && d.scrollIntoView) d.scrollIntoView({behavior: 'smooth', block: 'start'}) }
  function onClick(e) {
    if (!root || !root.contains(e.target)) return;
    var bx = e.target.closest('[data-node]'); if (bx) return pick(bx.getAttribute('data-node'));
    var pe = e.target.closest('[data-afper]'); if (pe) { S.per = pe.getAttribute('data-afper'); S.offset = 0; return reload() }
    var f = e.target.closest('[data-f]'); if (f) { S.f = f.getAttribute('data-f'); S.offset = 0; return loadNode() }
    var pg = e.target.closest('[data-pg]'); if (pg) { S.offset = Math.max(0, S.offset + 50 * (+pg.getAttribute('data-pg'))); return loadNode() }
    var ag = e.target.closest('[data-agsel]'); if (ag) { var id = ag.getAttribute('data-agsel'); S.sel[id] = !S.sel[id]; S.plan = null; S.add = {}; S.rem = {}; S.planMsg = ''; return draw() }
    var aa = e.target.closest('[data-agall]'); if (aa) { var on = aa.getAttribute('data-agall') === '1'; S.sel = {}; if (on && data && data.builder) data.builder.agronomists.forEach(function (a) { S.sel[a.id] = true }); S.plan = null; S.add = {}; S.rem = {}; S.planMsg = ''; return draw() }
    var ov = e.target.closest('[data-ov]'); if (ov) { var k = ov.getAttribute('data-ov'); if (ov.getAttribute('data-ovdo') === 'add') { S.add[k] = true; delete S.rem[k] } else { S.rem[k] = true; delete S.add[k] } return runPlan() }
    var oa = e.target.closest('[data-ovall]'); if (oa && S.plan) { var doAdd = oa.getAttribute('data-ovall') === 'add'; (S.plan.overlap || []).forEach(function (x) { if (doAdd) { S.add[x.key] = true; delete S.rem[x.key] } else { S.rem[x.key] = true; delete S.add[x.key] } }); return runPlan() }
    if (e.target.id === 'afplan') return runPlan();
    if (e.target.id === 'afcommit') return runCommit();
    if (e.target.id === 'afgen') { var dv = document.getElementById('afasof'); S.asof = dv && dv.value ? dv.value : ''; S.plan = null; return reload() }
    var rm = e.target.closest('[data-rmlist]'); if (rm) return removeList(rm.getAttribute('data-rmlist'));
    var up = e.target.closest('[data-up]'); if (up) { var fi = document.getElementById('afile-' + up.getAttribute('data-up')); if (fi) { fi.value = ''; fi.click() } return }
    if (e.target.id === 'afref') return reload();
  }
  /* ---- read an Excel or CSV file in the browser ---- */
  function loadXLSX() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    return new Promise(function (ok, no) { var sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
      sc.onload = function () { window.XLSX ? ok(window.XLSX) : no(new Error('Excel reader did not load')) }; sc.onerror = function () { no(new Error('Excel reader could not be loaded. Check the internet.')) }; document.head.appendChild(sc) });
  }
  var p2 = function (n) { return String(n).padStart(2, '0') };
  function cellOf(XL, c) {
    if (!c || c.v == null) return '';
    if (c.t === 'n' && c.z && XL.SSF.is_date(c.z)) { if (c.v < 367) return Math.round(c.v * 100) / 100; var d = XL.SSF.parse_date_code(c.v); return d.y + '-' + p2(d.m) + '-' + p2(d.d) }
    if (c.t === 'b' || c.t === 'e') return '';
    return typeof c.v === 'string' ? c.v.trim() : c.v;
  }
  function readTab(XL, ws, name) {
    var A = [], rg = ws['!ref'] ? XL.utils.decode_range(ws['!ref']) : null;
    if (rg) for (var R = rg.s.r; R <= rg.e.r; R++) { var row = []; for (var C = rg.s.c; C <= rg.e.c; C++) row.push(cellOf(XL, ws[XL.utils.encode_cell({r: R, c: C})])); if (row.some(function (c) { return c !== '' })) A.push(row) }
    var best = 0, bn = -1; for (var i = 0; i < Math.min(12, A.length); i++) { var n = A[i].filter(function (c) { return typeof c === 'string' && c && isNaN(+c) }).length; if (n > bn) { bn = n; best = i } }
    return {name: name, header: (A[best] || []).map(function (c) { return String(c) }), data: A.slice(best + 1)};
  }
  /* column names, as the "Farmer call priority" page reads them (header lowercased, only letters and digits kept), so the same sheet gives the same scores */
  var COLS = {id: ['farmersid', 'farmerid', 'id', 'farmercode', 'farmerscode'], name: ['farmername', 'name', 'farmersname'], phone: ['phoneno', 'phone', 'phonenumber', 'mobile', 'mobileno', 'contact', 'contactno'],
    village: ['village', 'villagename', 'gaon'], district: ['district', 'districtname'], crop: ['crop', 'cropname'], variety: ['variety', 'cropvariety', 'seedvariety'],
    dos: ['dos', 'cropdos', 'dateofsowing', 'sowingdate', 'cropsowingdate'], land: ['landsize', 'landsizeacre', 'landsizeacres', 'landsizeinacres', 'landacres', 'land', 'acres', 'acre'],
    source: ['source', 'sourcetype', 'onboardingtag', 'onboardingsource', 'ordersource', 'tag'], croptype: ['croptype'], lastcalled: ['lastcalled', 'lastcalldate', 'lastcalledon'],
    lastorder: ['lastordercalldate', 'lastordercall', 'lastorderdate', 'lastorder', 'lastorderon', 'lastordereddate'], orders: ['noofordersinthewindow', 'noofordersinwindow', 'ordersinwindow', 'ordersinthewindow', 'totalorders', 'nooforders', 'orders']};
  var normH = function (h) { return String(h).toLowerCase().replace(/[^a-z0-9]/g, '') };
  function mapRows(t) {
    var Hd = t.header.map(normH), ix = {};
    Object.keys(COLS).forEach(function (k) { ix[k] = -1; COLS[k].some(function (n) { var i = Hd.indexOf(n); if (i >= 0) { ix[k] = i; return true } return false }) });
    return {ix: ix, rows: t.data.map(function (r) { var o = {}; Object.keys(ix).forEach(function (k) { o[k] = ix[k] >= 0 && r[ix[k]] != null ? r[ix[k]] : '' }); return o }).filter(function (o) { return String(o.id) !== '' || String(o.phone) !== '' })};
  }
  async function upload(kind, file) {
    busy = true; msg = 'Reading ' + file.name + '…'; draw();
    try {
      var XL = await loadXLSX(), wb = XL.read(await file.arrayBuffer(), {type: 'array', cellNF: true});
      var tabs = wb.SheetNames.map(function (n) { return readTab(XL, wb.Sheets[n], n) }).map(function (t) { var m = mapRows(t); m.name = t.name; return m });
      var t = tabs.filter(function (m) { return m.ix.id >= 0 || m.ix.phone >= 0 }).sort(function (a, b) { return b.rows.length - a.rows.length })[0];
      if (!t || !t.rows.length) throw new Error('No tab with a Farmer ID or phone column and farmer rows was found.');
      var miss = ['name', 'phone', 'crop', 'dos', 'land'].filter(function (k) { return t.ix[k] < 0 });
      var what = kind === 'active' ? 'active farmer list' : 'new onboard farmers';
      if (!confirm('Upload ' + file.name + ' as the ' + what + '?\n\nTab "' + t.name + '": ' + fmt(t.rows.length) + ' farmers.' + (miss.length ? '\nColumns not found: ' + miss.join(', ') + '.' : '') + '\n\n' + (kind === 'active' ? 'This replaces the previous active farmer list. ' : 'Farmers are added; the same Farmer ID or phone is updated. ') + 'Agronomist desks are not changed.')) { busy = false; msg = ''; return draw() }
      var post = function (b) { return api('/api/admin/autoflow', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(b)}) }, CH = 2000;
      if (kind === 'active') {
        await post({kind: 'active', op: 'begin', fileName: file.name});
        for (var i = 0; i < t.rows.length; i += CH) { msg = 'Uploading ' + fmt(Math.min(i + CH, t.rows.length)) + ' of ' + fmt(t.rows.length) + '…'; draw(); await post({kind: 'active', op: 'part', rows: t.rows.slice(i, i + CH)}) }
        var fz = await post({kind: 'active', op: 'finish'}); msg = 'Done: ' + fmt(fz.rows) + ' farmers in the active farmer list.';
        S.node = 'active';
      } else {
        var tot = {created: 0, updated: 0, full: 0, part: 0, none: 0};
        for (var j = 0; j < t.rows.length; j += CH) { msg = 'Uploading ' + fmt(Math.min(j + CH, t.rows.length)) + ' of ' + fmt(t.rows.length) + '…'; draw(); var rr = await post({kind: 'onboard', fileName: file.name, rows: t.rows.slice(j, j + CH)}); Object.keys(tot).forEach(function (k) { tot[k] += rr[k] || 0 }) }
        msg = 'Done: ' + fmt(tot.created) + ' new onboard farmers added, ' + fmt(tot.updated) + ' updated · POP half filled ' + fmt(tot.part) + ', complete ' + fmt(tot.full) + ', none ' + fmt(tot.none) + '.';
        S.node = 'onboard';
      }
      S.f = ''; S.q = ''; S.offset = 0; data = null;
    } catch (x) { msg = 'Upload failed: ' + x.message }
    busy = false; reload();
  }
  function removeList(kind) {
    var U = flow && flow.uploads && flow.uploads[kind], what = kind === 'active' ? 'active farmer list' : 'new onboard farmers list';
    if (!confirm('Remove the ' + what + (U ? ' (' + (U.fileName || 'uploaded list') + ', ' + fmt(U.rows) + ' farmers)' : '') + '?\n\nOnly this uploaded list is removed. Agronomist desks, calls, callbacks and orders are not changed. A backup copy is kept.\n\nThen upload the new list.')) return;
    busy = true; msg = 'Removing the list…'; draw();
    api('/api/admin/autoflow', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({kind: kind, op: 'clear'})})
      .then(function (j) { msg = 'Removed: ' + fmt(j.removed) + ' farmers from the ' + what + '. Upload the new list now.'; S.plan = null; data = null })
      .catch(function (x) { msg = 'Could not remove: ' + x.message }).then(function () { busy = false; reload() });
  }
  function onKey(e) { if ((e.key === 'Enter' || e.key === ' ') && root && root.contains(e.target) && e.target.closest && e.target.closest('[data-node]')) { e.preventDefault(); pick(e.target.closest('[data-node]').getAttribute('data-node')) } }
  function onChange(e) {
    if (!root || !root.contains(e.target)) return;
    if (e.target.id === 'afile-active' && e.target.files && e.target.files[0]) return upload('active', e.target.files[0]);
    if (e.target.id === 'afile-onboard' && e.target.files && e.target.files[0]) return upload('onboard', e.target.files[0]);
    if (e.target.id === 'afdist') { S.dist = e.target.value; S.offset = 0; S.plan = null; return reload() }
    if (e.target.id === 'afnewper' || e.target.id === 'afallow' || e.target.id === 'afback') { readBuilder(); S.plan = null; S.planMsg = ''; return draw() }
    if (e.target.id === 'afday' && e.target.value) { S.per = 'd:' + e.target.value; S.offset = 0; return reload() }
  }
  function onInput(e) { if (e.target.id === 'afq' && root && root.contains(e.target)) { S.q = e.target.value; S.offset = 0; clearTimeout(qTimer); qTimer = setTimeout(loadNode, 350) } }
  var bound = false;
  return {
    mount: function (el) {
      css(); root = el; if (!bound) { document.addEventListener('click', onClick); document.addEventListener('keydown', onKey); document.addEventListener('input', onInput); document.addEventListener('change', onChange); bound = true }
      draw(); if (!flow) loadFlow(); if (!data) loadNode();
      clearInterval(timer); timer = setInterval(function () { if (root && document.body.contains(root) && !busy && !S.planBusy) { loadFlow(); if (!S.q && S.node !== 'today') loadNode() } }, 60000);
    },
    unmount: function () { root = null; clearInterval(timer) }
  };
})();
