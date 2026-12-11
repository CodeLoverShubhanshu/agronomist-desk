// Ported verbatim from Priority_Intelligence_final.html (CORE-START..CORE-END). Do not edit the logic here without updating the HTML too.
const DAY = 86400000;
const norm = s => String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9]/g, "");

const FARMER_COLS = {
  id: ["farmersid", "farmerid", "id"],
  name: ["farmername", "name"],
  source: ["source", "sourcetype", "onboardingtag", "onboardingsource", "ordersource", "tag"],
  phone: ["phoneno", "phone", "phonenumber", "mobile", "mobileno"],
  crop: ["crop", "cropname"],
  variety: ["variety", "cropvariety", "seedvariety"],
  croptype: ["croptype"],
  ncrops: ["noofcrops", "numberofcrops"],
  defland: ["defaultlandsize", "defaultland"],
  land: ["landsize", "landsizeacre", "landsizeacres", "landsizeinacres", "landacres", "land", "acres", "acre"],
  dos: ["dos", "cropdos", "dateofsowing", "sowingdate", "cropsowingdate"],
  lastcalled: ["lastcalled", "lastcalldate", "lastcalledon"],
  connected: ["lastcallconnected", "callconnected", "connected", "lastcallstatus", "callstatus"],
  missed: ["missedattempts", "missedattemptssincelastconnect", "missedcalls", "unansweredcalls", "attemptssinceconnect"],
  lastorder: ["lastordercalldate", "lastordercall", "lastorderdate", "lastorder", "lastorderon", "lastordereddate"],
  orders: ["noofordersinthewindow", "noofordersinwindow", "ordersinwindow", "ordersinthewindow", "totalorders", "nooforders", "orders"],
  aov: ["aov", "averageordervalue"],
  k: ["kvalue", "k"],
  t: ["tscore", "t"],
  l: ["lscore", "l"],
  s: ["sscore", "s"],
  r: ["rscore", "r"],
  onb: ["daysafteronboarding", "daysonboarded", "onboardingdays", "daysonboard", "daysafteronboard"],
  onbdate: ["onboardedat", "onboardingdate", "onboardeddate", "dateofonboarding", "onboardedon"],
  gate: ["gate", "z", "zscore", "zvalue"],
  priority: ["priorityscore", "priority"]
};
const REQUIRED = ["crop", "croptype", "land", "dos"];
const STAGE_COLS = {
  crop: ["crop", "cropname", "cropid"],
  variety: ["variety", "varietyname"],
  isdefault: ["isdefaultvariety", "defaultvariety", "isdefault", "default"],
  code: ["stagecode", "code"],
  stage: ["stage", "stagename", "stageno", "stagenumber", "stageid", "name"],
  start: ["startday", "start", "dasstart", "startdas", "fromday", "from", "stagestartday"],
  end: ["endday", "end", "dasend", "enddas", "today", "to", "stageendday"]
};

function mapHeaders(headers, spec) {
  const map = {};
  const keys = headers.map(norm);
  for (const field in spec) {
    for (const alias of spec[field]) {
      const i = keys.indexOf(alias);
      if (i >= 0) { map[field] = headers[i]; break; }
    }
  }
  return map;
}

function ymd(y, m, d) {
  const dt = new Date(y, m - 1, d);
  return (dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d) ? dt : null;
}
function parseDate(v) {
  if (v == null || v === "") return null;
  if (v instanceof Date) return isNaN(v) ? null : ymd(v.getFullYear(), v.getMonth() + 1, v.getDate());
  if (typeof v === "number") {
    if (v < 20000 || v > 80000) return null;
    const u = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * DAY);
    return ymd(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate());
  }
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return parseDate(Number(s));
  let m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})/);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; return ymd(y, +m[2], +m[1]); }
  m = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3,})[\s-,]*(\d{2,4})$/);
  if (m) {
    const mi = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].indexOf(m[2].slice(0,3).toLowerCase());
    let y = +m[3]; if (y < 100) y += 2000;
    if (mi >= 0) return ymd(y, mi + 1, +m[1]);
  }
  return null;
}
const daysBetween = (a, b) => Math.round((a - b) / DAY);
const fmtDate = d => d ? String(d.getDate()).padStart(2, "0") + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + d.getFullYear() : "";
function num(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v;
  const m = String(v).replace(/,/g, "").match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}
const CROP_ALIASES = {
  rice: "paddy", dhan: "paddy", dhaan: "paddy", gehu: "wheat", gehun: "wheat", gehoon: "wheat",
  aloo: "potato", alu: "potato", tamatar: "tomato", mirch: "chilli", mirchi: "chilli", chili: "chilli", greenchilli: "chilli",
  sarso: "mustard", sarson: "mustard", rai: "mustard", pea: "greenpea", peas: "greenpea", matar: "greenpea",
  arhar: "tur", toor: "tur", pigeonpea: "tur", moong: "greengram", mung: "greengram", urad: "blackgram",
  bajra: "pearlmillet", jowar: "greatmillet", sorghum: "greatmillet", makka: "maize", corn: "maize",
  makhana: "foxnut", bhindi: "okra", ladyfinger: "okra", baingan: "brinjal", eggplant: "brinjal",
  gobhi: "cauliflower", phoolgobhi: "cauliflower", bandgobhi: "cabbage", pattagobhi: "cabbage",
  pyaz: "onion", pyaaz: "onion", lahsun: "garlic", adrak: "ginger", haldi: "turmeric", ganna: "sugarcane",
  kapas: "cotton", karela: "bittergourd", lauki: "bottlegourd", ghiya: "bottlegourd", kheera: "cucumber", khira: "cucumber",
  kaddu: "pumpkin", tarbooj: "watermelon", tarbuj: "watermelon", kharbuja: "muskmelon", kharbooja: "muskmelon",
  parwal: "pointedgourd", torai: "spongegourd", tori: "spongegourd", mooli: "radish", gajar: "carrot",
  dhaniya: "coriander", jeera: "cumin", masoor: "lentil", til: "sesame", moongphali: "groundnut", mungfali: "groundnut",
  soyabean: "soybean", kela: "banana", seb: "apple", pudina: "peppermint", mentha: "peppermint", mint: "peppermint"
};
function cropKey(c) { return norm(c).replace(/[0-9]/g, ""); }
function cropKeys(c) {
  let k = cropKey(c);
  if (k.length > 4 && k.endsWith("crop")) k = k.slice(0, -4);
  const out = [k];
  if (k.endsWith("oes")) out.push(k.slice(0, -2));
  else if (k.endsWith("s")) out.push(k.slice(0, -1));
  for (const x of out.slice()) if (CROP_ALIASES[x]) out.push(CROP_ALIASES[x]);
  return out;
}
const isYes = v => v === true || v === 1 || /^(yes|y|true|1)$/i.test(String(v == null ? "" : v).trim());

function buildStageIndex(rows) {
  const idx = new Map();
  for (const r of rows) {
    const start = num(r.start);
    if (!r.crop || start == null) continue;
    let end = num(r.end);
    if (end == null || end < start) end = start;
    const ck = cropKey(r.crop);
    if (!idx.has(ck)) idx.set(ck, { name: String(r.crop).trim(), varieties: new Map(), defaultKey: null, firstKey: null });
    const entry = idx.get(ck);
    const vname = r.variety == null ? "" : String(r.variety).trim();
    const vk = norm(vname);
    if (!entry.varieties.has(vk)) entry.varieties.set(vk, { name: vname, raw: [] });
    if (entry.firstKey == null) entry.firstKey = vk;
    if (isYes(r.isdefault) && entry.defaultKey == null) entry.defaultKey = vk;
    const code = r.code == null ? "" : String(r.code).trim();
    const sname = r.stage == null ? "" : String(r.stage).trim();
    const label = [code, sname].filter(Boolean).join(" ") || "Stage";
    entry.varieties.get(vk).raw.push({ code, label, start, end });
  }
  for (const entry of idx.values()) {
    for (const v of entry.varieties.values()) {
      v.raw.sort((a, b) => a.start - b.start || a.end - b.end);
      const merged = [];
      for (const st of v.raw) {
        const last = merged[merged.length - 1];
        if (last && st.code && last.code === st.code) last.end = Math.max(last.end, st.end);
        else merged.push({ ...st });
      }
      v.stages = merged;
      delete v.raw;
    }
  }
  return idx;
}
function stagesFor(idx, crop, variety) {
  let entry = null;
  for (const k of cropKeys(crop)) if (idx.has(k)) { entry = idx.get(k); break; }
  if (!entry) return null;
  const vk = norm(variety);
  if (vk && entry.varieties.has(vk)) return { stages: entry.varieties.get(vk).stages, variety: entry.varieties.get(vk).name, fallback: false, popCrop: entry.name };
  const dk = entry.defaultKey != null ? entry.defaultKey : entry.firstKey;
  const v = entry.varieties.get(dk);
  return { stages: v.stages, variety: v.name, fallback: !!vk, popCrop: entry.name };
}

function cropTypeOf(v) {
  const k = norm(v);
  if (!k) return { type: "Vegetable", known: false };
  if (k.startsWith("fruit")) return { type: "Fruit", known: true };
  if (k.startsWith("veg")) return { type: "Vegetable", known: true };
  if (/^(normal|field|cereal|grain|paddy|wheat|rice|pulse|oilseed|mustard)/.test(k)) return { type: "Normal", known: true };
  return { type: "Vegetable", known: false };
}
const DEFAULT_CFG = {
  // Farmer call priority rules (12 Dec 2026): Priority = T × (0.55·L + 0.1·S + 0.35·R) × z
  t: { hiMax: 3, hi: 10, medMax: 7, med: 8, lowMax: 14, low: 6, far: 2 },
  l: { b1: 2, b2: 5, Fruit: [6, 9, 10], Vegetable: [5, 8, 9], Normal: [2, 4, 7] },
  s: { BSO: 10, Referral: 8, Bolna: 7, Agronomist: 9, Other: 6 },
  r: { none: 5, midMax: 2, mid: 7, hi: 10, newDays: 30, newScore: 7 },
  w: { l: 0.55, s: 0.1, r: 0.35 },
  z: { orderDays: 7, callDays: 3, maxMissed: 3 },
  tiers: { first: 40, next: 20 }
};
const cloneCfg = c => JSON.parse(JSON.stringify(c));
let CFG = cloneCfg(DEFAULT_CFG);
function validateCfg(c) {
  const errs = [];
  if (!c || !c.t || !c.l || !c.s || !c.w || !c.z || !c.tiers || !c.r || c.w.s == null || c.w.r == null || c.r.none == null || c.r.midMax == null) return ["Rules are incomplete."];
  const nums = [];
  const walk = (o, path) => { for (const k in o) { const v = o[k]; if (Array.isArray(v)) v.forEach((x, i) => nums.push([path + k + "[" + i + "]", x])); else if (typeof v === "object") walk(v, path + k + "."); else nums.push([path + k, v]); } };
  walk(c, "");
  if (nums.some(([, v]) => typeof v !== "number" || !isFinite(v) || v < 0)) errs.push("Every value must be a number of 0 or more.");
  const t = c.t;
  if (!(t.hiMax < t.medMax && t.medMax < t.lowMax)) errs.push("T bands must increase: High < Medium < Low upper limits.");
  if ([t.hi, t.med, t.low, t.far].some(v => v > 10)) errs.push("T scores must be 0–10.");
  if (!(c.l.b1 < c.l.b2)) errs.push("Land bands must increase: first limit below the second.");
  if (["Fruit", "Vegetable", "Normal"].some(k => c.l[k].some(v => v > 10))) errs.push("L scores must be 0–10.");
  if (Object.values(c.s).some(v => v > 10)) errs.push("S scores must be 0–10.");
  if (Math.abs(c.w.l + c.w.s + c.w.r - 1) > 0.001) errs.push("L, S and R weights must add up to 1.");
  if ([c.r.none, c.r.mid, c.r.hi, c.r.newScore].some(v => !(v >= 0 && v <= 10))) errs.push("R scores must be 0–10.");
  if (!(c.r.midMax >= 1)) errs.push("R: the mid band must cover at least 1 order.");
  if (!(c.z.orderDays >= 0 && c.z.callDays >= 0)) errs.push("z wait days must be 0 or more.");
  if (!(c.z.maxMissed >= 1)) errs.push("Missed calls before WhatsApp must be at least 1.");
  if (!(c.tiers.first > c.tiers.next && c.tiers.next > 0)) errs.push("Tier cut-offs: Call first must be above Call next, and Call next above 0.");
  return errs;
}
function sourceScore(v) {
  const k = norm(v);
  if (k.includes("bso")) return { s: CFG.s.BSO, known: true };
  if (k.includes("refer")) return { s: CFG.s.Referral, known: true };
  if (k.includes("bolna")) return { s: CFG.s.Bolna, known: true };
  if (k.includes("agro")) return { s: CFG.s.Agronomist, known: true };
  return { s: CFG.s.Other, known: false };
}
function tScore(k) {
  const t = CFG.t;
  if (k == null || k < 0) return 0;
  if (k <= t.hiMax) return t.hi;
  if (k <= t.medMax) return t.med;
  if (k <= t.lowMax) return t.low;
  return t.far;
}
function lScore(type, acres) {
  const band = acres <= CFG.l.b1 ? 0 : acres <= CFG.l.b2 ? 1 : 2;
  return CFG.l[type][band];
}
function isNo(v) { return /^(n|no|false|0|not connected|notconnected|missed|unanswered|no answer|noanswer|busy|failed)$/i.test(String(v == null ? "" : v).trim()); }
function zScore(lastOrderRaw, lastCalledRaw, today, checks, connectedRaw, missedRaw) {
  const lo = parseDate(lastOrderRaw);
  const lc = parseDate(lastCalledRaw);
  if (lastCalledRaw != null && lastCalledRaw !== "" && !lc) checks.push("Last called not a date");
  const callAge = lc ? daysBetween(today, lc) : null;
  const pl = n => n + " day" + (n === 1 ? "" : "s");
  const missed = num(missedRaw);
  if (missed != null && missed >= CFG.z.maxMissed) return { z: 0, reason: "z: " + missed + " missed calls in a row; move to WhatsApp" };
  const notConnected = isNo(connectedRaw);
  if (notConnected) return { z: 1, reason: lc ? "Last call not connected; retry at a different time" : "" };
  if (lastOrderRaw != null && lastOrderRaw !== "" && !lo) checks.push("Last order not a date");
  const orderAge = lo ? daysBetween(today, lo) : null;
  if (orderAge != null && orderAge >= 0 && orderAge <= CFG.z.orderDays) return { z: 0, reason: "z: ordered " + pl(orderAge) + " ago; callable after day " + CFG.z.orderDays };
  if (callAge != null && callAge >= 0 && callAge <= CFG.z.callDays) return { z: 0, reason: "z: called " + pl(callAge) + " ago; callable after day " + CFG.z.callDays };
  return { z: 1, reason: "" };
}
function rScore(orders, daysOnBooks) {
  const r = CFG.r;
  const n = orders != null && orders > 0 ? orders : 0;
  let v = n === 0 ? r.none : n <= r.midMax ? r.mid : r.hi;
  const isNew = daysOnBooks != null && daysOnBooks >= 0 && daysOnBooks <= r.newDays;
  if (isNew) v = Math.max(v, r.newScore);
  return { R: v, rate: n, isNew };
}
function tierOf(p) {
  if (p >= CFG.tiers.first) return "Call first";
  if (p >= CFG.tiers.next) return "Call next";
  if (p > 0) return "Capacity only";
  return "Skip";
}

function scoreFarmer(f, stageIdx, today) {
  const checks = [];
  let k = null, current = "", next = "";
  const dos = parseDate(f.dos);
  const pop = f.crop ? stagesFor(stageIdx, f.crop, f.variety) : null;
  const stages = pop ? pop.stages : null;
  if (!f.crop) checks.push("Crop missing");
  else if (!pop) checks.push("Crop not in POP data");
  else if (pop.fallback) checks.push("Variety '" + f.variety + "' not in POP, used " + (pop.variety || "default"));
  if (f.dos == null || f.dos === "") checks.push("DOS missing");
  else if (!dos) checks.push("DOS not a date");
  if (dos && stages) {
    const age = daysBetween(today, dos);
    if (age < 0) {
      k = -age; current = "Pre-sowing"; next = stages.length ? stages[0].label : "Sowing";
      checks.push("Pre-sowing: sowing in " + k + " day" + (k === 1 ? "" : "s"));
    } else {
      for (const st of stages) if (st.start <= age && age <= st.end) current = st.label;
      const nx = stages.find(st => st.start >= age);
      if (nx) { k = nx.start - age; next = nx.label; }
      else checks.push("No POP stage ahead");
    }
  }
  const T = tScore(k);
  const ct = cropTypeOf(f.croptype);
  if (!ct.known) checks.push(f.croptype ? "Crop type '" + f.croptype + "' read as Vegetable" : "Crop type missing, read as Vegetable");
  let acres = num(f.land);
  if (acres == null && num(f.defland) != null) { acres = num(f.defland); checks.push("Land size blank, used default land size"); }
  if (acres == null) { checks.push("Land size missing, read as ≤ 3 ac"); acres = 0; }
  const L = lScore(ct.type, acres);
  const src = sourceScore(f.source);
  if (!src.known) checks.push(f.source ? "Source '" + f.source + "' scored 5" : "Source missing, scored 5");
  const S = src.s;
  const { z, reason } = zScore(f.lastorder, f.lastcalled, today, checks, f.connected, f.missed);
  const gate = z;
  if (reason) checks.push(reason);
  const ord = num(f.orders);
  let onbDays = num(f.onb);
  if (onbDays == null && f.onbdate) { const od = parseDate(f.onbdate); if (od) onbDays = daysBetween(today, od); }
  const rr = rScore(ord, onbDays);
  const Rv = rr.R;
  if (rr.isNew) checks.push("New farmer: onboarded " + onbDays + " days ago");
  const worth = CFG.w.l * L + CFG.w.s * S + CFG.w.r * Rv;
  const priority = Math.round(T * worth * gate * 10) / 10;
  return { k, current, next, popVariety: pop ? pop.variety : "", T, L, S, R: Rv, gate, priority, tier: tierOf(priority), cropType: ct.type, acres, checks };
}

function rankRows(scored) {
  return scored.slice().sort((a, b) =>
    b.r.priority - a.r.priority ||
    (a.r.k == null ? 999 : a.r.k) - (b.r.k == null ? 999 : b.r.k) ||
    b.r.acres - a.r.acres);
}

function setConfig(c) { const errs = validateCfg(c); if (errs.length) throw new Error(errs.join(" ")); CFG = c; }
function getConfig() { return cloneCfg(CFG); }

module.exports = {
  parseDate, daysBetween, fmtDate, num, buildStageIndex, stagesFor, scoreFarmer, rankRows,
  tierOf, DEFAULT_CFG, validateCfg, setConfig, getConfig, ymd
};
