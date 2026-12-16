// The active funnel as plain rows for other systems (api/active-funnel.js). Read-only; no names, phones or ids.
const core = require('./priority-core');
const POP = require('./pop.json');
const STAGES = core.buildStageIndex(POP);

// Crop type when the uploaded sheet leaves it blank. Crops not in the POP data stay null, never guessed.
const TYPES = {
  Normal: ['Paddy', 'Wheat', 'Maize', 'Great Millet', 'Pearl Millet', 'Black Gram', 'Green Gram', 'Lentil', 'Tur', 'Soybean', 'Groundnut', 'Mustard', 'Sesame', 'Cotton', 'Sugarcane', 'Peppermint', 'Foxnut', 'Cumin', 'Coriander', 'Ginger', 'Turmeric'],
  Vegetable: ['Beans', 'Green Pea', 'Bitter Gourd', 'Bottle Gourd', 'Cucumber', 'Pumpkin', 'Sponge Gourd', 'Pointed gourd', 'Brinjal', 'Chilli', 'Tomato', 'Potato', 'Cabbage', 'Cauliflower', 'Onion', 'Garlic', 'Carrot', 'Radish', 'Okra'],
  Fruit: ['Apple', 'Banana', 'Muskmelon', 'Watermelon'],
};
const TYPE_OF = new Map(Object.entries(TYPES).flatMap(([t, L]) => L.map(c => [c, t])));
const sheetType = v => { const k = String(v || '').trim(); return /^fruit/i.test(k) ? 'Fruit' : /^veg/i.test(k) ? 'Vegetable' : /^(normal|field|cereal|grain|pulse|oilseed)/i.test(k) ? 'Normal' : null };
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

// land in acres; blank, zero or unreadable (a date in the land column is stored as 1899 or 18991231) is null
const land = v => { const t = String(v == null ? '' : v).trim(), m = /^(\d+(?:\.\d+)?)\s*(acres?|ac)?$/i.exec(t); return m && +m[1] > 0 && +m[1] < 1000 ? +m[1] : null };

// window = sowing to the last day of the crop's last POP stage (its variety, else the crop's default variety); expiry = sowing date + window
function feedRow(r) {
  const pop = r.crop ? core.stagesFor(STAGES, r.crop, r.variety) : null, dos = core.parseDate(r.sow);
  const days = pop && pop.stages.length ? Math.max(...pop.stages.map(s => s.end)) : null;
  return {
    crop: r.crop || null,
    land_acres: land(r.acres),
    crop_type: sheetType(r.croptype) || (pop && TYPE_OF.get(pop.popCrop)) || null,
    sowing_date: dos ? iso(dos) : null,
    total_duration_days: days,
    expiry_date: dos && days != null ? iso(new Date(dos.getFullYear(), dos.getMonth(), dos.getDate() + days)) : null,
  };
}
module.exports = { feedRow, TYPE_OF, STAGES };
