// Multi-item prototype. One Liquid d1.2 `boxes` call finds every separate object
// (a Jev positional-box version was tested on realistic photos and returned
// mostly misplaced boxes); the client crops each box and every crop then gets the
// normal Jev exact catalog decision.
export const MAX_ITEMS = 5;
export const MAX_SLOTS = 8;
export const LOCATE_MODEL = 'd1.2';

// Two phrasings in one call, merged and de-duplicated. On realistic photos the
// "any object" question misses large items on trays (a meal, a big bottle) while
// the packaging question finds them; together they cover clean and cluttered scenes.
export function locateQuestions() {
  return {
    objs: { type: 'boxes', max: MAX_SLOTS,
      instructions: 'Every separate object in `photo` that someone might throw away. One box per physical object; a bowl with food in it, a bottle with its cap, or a cutlery packet is one object. Ignore hands, people, furniture, walls, floors and background.' },
    objs2: { type: 'boxes', max: MAX_SLOTS,
      instructions: 'Every food container, tray, bowl, cup, bottle, can, bag, wrapper, cutlery item or other packaging in `photo`, including large ones and ones partly covered. One box per physical object. Ignore hands, people, furniture and background.' },
  };
}

const area = b => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
function intersection(a, b) {
  return area({ left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) });
}
export function overlap(a, b) {
  const inter = intersection(a, b), union = area(a) + area(b) - inter;
  return union > 0 ? inter / union : 0;
}
// Share of the smaller box that lies inside the other (nested boxes score ~1).
export function containment(a, b) {
  const smaller = Math.min(area(a), area(b));
  return smaller > 0 ? intersection(a, b) / smaller : 0;
}
function validBox(box) {
  if (!box || typeof box !== 'object') return false;
  const values = ['top', 'bottom', 'left', 'right'].map(key => box[key]);
  return values.every(v => Number.isFinite(v) && v >= 0 && v <= 1) && box.left < box.right && box.top < box.bottom && area(box) >= 0.0004;
}
// Higher is better. Box confidence is often ~0 for a valid but awkwardly framed
// item, so it only softly weights the ranking.
export const rank = o => o.found * (0.3 + o.confidence) * Math.sqrt(area(o.box));

const touches = (a, b) => overlap(a, b) > 0.12 || containment(a, b) > 0.3;

// answers: one Liquid `boxes` answer, or a list of them (merged). Returns the best
// MAX_ITEMS objects left to right plus how many were detected, for honest
// "showing 4 of N" messaging.
export function parseLocate(answers) {
  const list = (Array.isArray(answers) ? answers : [answers]).filter(a => a !== undefined && a !== null);
  if (!list.length || list.some(a => a.type !== 'boxes' || !Array.isArray(a.boxes))) {
    throw Object.assign(new Error('Invalid detection response from the model.'), { status: 502 });
  }
  const found = [];
  for (const entry of list.flatMap(a => a.boxes)) {
    if (!validBox(entry?.box)) continue;
    const presence = Number.isFinite(entry.found) ? entry.found : 1;
    if (presence < 0.5) continue;
    const confidence = Number.isFinite(entry.confidence) ? Math.min(1, Math.max(0, entry.confidence)) : 0;
    const box = { top: entry.box.top, bottom: entry.box.bottom, left: entry.box.left, right: entry.box.right };
    // Tiny zero-confidence slots are leftovers, not items.
    if (confidence < 0.05 && area(box) < 0.008) continue;
    found.push({ box, confidence, found: presence });
  }
  const kept = [];
  for (const candidate of found.sort((a, b) => rank(b) - rank(a))) {
    // The two questions often box the same thing twice, a little differently.
    // Nested boxes of similar size are the same object framed twice. A much smaller
    // box inside a big one (a fork on a foam tray, a lid on a cup) is its own item.
    const clash = kept.some(other => overlap(other.box, candidate.box) > 0.45 ||
      (containment(other.box, candidate.box) > 0.7 && area(candidate.box) / area(other.box) > 0.4));
    if (!clash) kept.push(candidate);
  }
  const objects = kept.slice(0, MAX_ITEMS).sort((a, b) => a.box.left - b.box.left);
  const detected = kept.length;
  const atLeast = list.some(a => a.at_least === true && a.boxes.length >= MAX_SLOTS);
  // Overlapping or crowded boxes: each box is less reliable.
  const touching = kept.filter((item, i) => kept.some((other, j) => i !== j && touches(item.box, other.box))).length;
  return { detected, shown: objects.length, truncated: detected > MAX_ITEMS || atLeast,
    dense: detected >= 4 && touching / detected >= 0.34,
    whole_photo: objects.length === 1 && area(objects[0].box) >= 0.8,
    model_count: Math.max(...list.map(a => Number.isFinite(a.count) ? a.count : 0), detected), objects };
}
