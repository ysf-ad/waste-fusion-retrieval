// Multi-item prototype: one Jev call counts the separate objects and boxes each
// one; the client crops the boxes and each crop gets the normal exact decision.
// Box questions are TypeSafe "dreamer-ready" (not production-grade) features.
export const MAX_ITEMS = 4;
const ORDINALS = ['leftmost', '2nd from the left', '3rd from the left', '4th from the left'];
const COUNTS = { zero: 0, one: 1, two: 2, three: 3, four_plus: 4 };

export function locateQuestions() {
  const questions = {
    count: { type: 'choice', instructions: 'How many separate objects that someone might throw away are in `photo`? Count each distinct physical object once. Ignore hands, people, furniture, walls, floors and background.',
      criteria: { zero: 'None', one: 'One', two: 'Two', three: 'Three', four_plus: 'Four or more' } },
  };
  ORDINALS.forEach((ordinal, index) => {
    questions[`obj_${index + 1}`] = { type: 'box', instructions: `the ${ordinal} separate disposable object in \`photo\` (ignore hands, people, furniture and background)` };
  });
  return questions;
}

const area = b => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
export function overlap(a, b) {
  const inter = area({ left: Math.max(a.left, b.left), right: Math.min(a.right, b.right), top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) });
  const union = area(a) + area(b) - inter;
  return union > 0 ? inter / union : 0;
}
function validBox(box) {
  if (!box || typeof box !== 'object') return false;
  const values = ['top', 'bottom', 'left', 'right'].map(key => box[key]);
  return values.every(v => Number.isFinite(v) && v >= 0 && v <= 1) && box.left < box.right && box.top < box.bottom && area(box) >= 0.0004;
}

// Keeps at most `count` boxes, drops duplicates (same object boxed twice) and
// returns them left to right. A missing/invalid count yields no objects.
export function parseLocate(answers) {
  const count = answers?.count;
  const expected = Object.hasOwn(COUNTS, count?.choice) ? COUNTS[count.choice] : null;
  if (expected === null) throw Object.assign(new Error('Invalid item count from the model.'), { status: 502 });
  const candidates = [];
  for (let i = 1; i <= Math.min(expected, MAX_ITEMS); i++) {
    const answer = answers[`obj_${i}`];
    if (!validBox(answer?.box)) continue;
    const box = { top: answer.box.top, bottom: answer.box.bottom, left: answer.box.left, right: answer.box.right };
    const confidence = Number.isFinite(answer.confidence) ? answer.confidence : null;
    const duplicate = candidates.findIndex(other => overlap(other.box, box) > 0.5);
    if (duplicate === -1) candidates.push({ box, confidence });
    else if ((confidence ?? 0) > (candidates[duplicate].confidence ?? 0)) candidates[duplicate] = { box, confidence };
  }
  candidates.sort((a, b) => a.box.left - b.box.left);
  return { count: expected, count_label: count.choice, count_probability: count.probabilities?.[count.choice] ?? null,
    more_than_max: count.choice === 'four_plus', objects: candidates };
}
