import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDeployedHandler } from '../src/deployment.mjs';
import { locateQuestions, parseLocate, overlap, MAX_ITEMS } from '../src/multi.mjs';

const items = JSON.parse(await readFile(new URL('../src/items.json', import.meta.url), 'utf8'));
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
const box = (left, right, top = .2, bottom = .8, confidence = .8) => ({ type: 'box', box: { left, right, top, bottom }, confidence });
const count = (choice, p = .9) => ({ type: 'choice', choice, probabilities: { zero: 0, one: 0, two: 0, three: 0, four_plus: 0, [choice]: p } });

test('locate schema: one count question and four box slots, within provider limits', () => {
  const q = locateQuestions();
  assert.deepEqual(Object.keys(q), ['count', 'obj_1', 'obj_2', 'obj_3', 'obj_4']);
  assert.equal(q.count.type, 'choice');
  for (let i = 1; i <= MAX_ITEMS; i++) { assert.equal(q[`obj_${i}`].type, 'box'); assert.match(q[`obj_${i}`].instructions, /`photo`/); }
});

test('parseLocate keeps only the counted boxes, drops duplicates and sorts left to right', () => {
  const r = parseLocate({ count: count('three'), obj_1: box(.6, .8), obj_2: box(.1, .3), obj_3: box(.11, .31, .2, .8, .95), obj_4: box(.4, .5) });
  assert.equal(r.count, 3);
  assert.equal(r.objects.length, 2, 'obj_3 duplicates obj_2');
  assert.deepEqual(r.objects.map(o => o.box.left), [.11, .6], 'higher-confidence duplicate kept, sorted');
  assert.equal(r.objects[0].confidence, .95);
});

test('parseLocate: zero items, invalid boxes and four-plus', () => {
  assert.deepEqual(parseLocate({ count: count('zero'), obj_1: box(.1, .2) }).objects, []);
  const bad = parseLocate({ count: count('two'), obj_1: box(.5, .4), obj_2: { box: { left: 0, right: 2, top: 0, bottom: 1 } } });
  assert.equal(bad.objects.length, 0);
  const many = parseLocate({ count: count('four_plus'), obj_1: box(0, .2), obj_2: box(.25, .45), obj_3: box(.5, .7), obj_4: box(.75, .95) });
  assert.equal(many.objects.length, 4); assert.equal(many.more_than_max, true);
  assert.throws(() => parseLocate({ count: { choice: 'lots' } }), /Invalid item count/);
  assert.equal(overlap({ left: 0, right: 1, top: 0, bottom: 1 }, { left: 0, right: 1, top: 0, bottom: 1 }), 1);
});

function limiter() { const calls = []; return { calls, limit: async key => { calls.push(key); return { success: true }; } }; }
const env = extra => ({ WASTEWIZARD_ALLOW_PUBLIC: 'true', TYPESAFE_API_KEY: 'test', DECISION_PROVIDER: 'jev', AI_IP_LIMITER: limiter(), AI_GLOBAL_LIMITER: limiter(), ...extra });
const post = (path, body) => new Request(`https://benny.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('POST /api/multi/locate makes one box call and returns parsed objects', async () => {
  const seen = [];
  const handler = createDeployedHandler(items, async options => {
    seen.push(options);
    return { answers: { count: count('two'), obj_1: box(.5, .9), obj_2: box(.05, .3), obj_3: box(0, .1), obj_4: box(0, .1) }, usage: { input_tokens: 2959 } };
  });
  const e = env();
  const response = await handler(post('/api/multi/locate', { image: JPEG }), e);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].questions.obj_1.type, 'box');
  assert.equal(data.count, 2);
  assert.deepEqual(data.objects.map(o => o.box.left), [.05, .5]);
  assert.equal(e.AI_IP_LIMITER.calls.length, 1, 'locate counts as one analysis');
});

test('POST /api/multi/locate requires Jev and a real image', async () => {
  const handler = createDeployedHandler(items, async () => { throw new Error('must not call'); });
  assert.equal((await handler(post('/api/multi/locate', { image: JPEG }), env({ DECISION_PROVIDER: 'd1.2' }))).status, 400);
  assert.equal((await handler(post('/api/multi/locate', { image: 'nope' }), env())).status, 400);
});

test('POST /api/multi/classify runs each crop through the exact decision in parallel and rate-limits per crop', async () => {
  let calls = 0;
  const handler = createDeployedHandler(items, async ({ questions }) => {
    calls++;
    const answers = {};
    for (const [id, q] of Object.entries(questions)) {
      const keys = Object.keys(q.criteria);
      const pick = id === 'subject' ? 'single_item' : id === 'match' || id.startsWith('items_') ? keys.find(k => k !== 'none') : keys.includes('unknown') ? 'unknown' : keys.includes('check') ? 'check' : keys[0];
      answers[id] = { choice: pick, probabilities: Object.fromEntries(keys.map(k => [k, k === pick ? .97 : .03 / (keys.length - 1)])) };
    }
    return { answers, usage: { input_tokens: 10 } };
  });
  const e = env();
  const response = await handler(post('/api/multi/classify', { crops: [JPEG, JPEG, JPEG] }), e);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.items.length, 3);
  for (const item of data.items) { assert.equal(item.http_status, 200); assert.equal(item.status, 'catalog_match'); assert.ok(item.selected_item); }
  assert.equal(calls, 6, 'two exact calls per crop');
  assert.equal(e.AI_IP_LIMITER.calls.length, 3, 'each crop counts as one analysis');
});

test('POST /api/multi/classify rejects empty, too many, or non-string crops', async () => {
  const handler = createDeployedHandler(items, async () => { throw new Error('must not call'); });
  for (const crops of [[], [JPEG, JPEG, JPEG, JPEG, JPEG], [1], 'x']) {
    assert.equal((await handler(post('/api/multi/classify', { crops }), env())).status, 400, JSON.stringify(crops).slice(0, 20));
  }
});
