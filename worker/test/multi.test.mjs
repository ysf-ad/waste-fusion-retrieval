import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDeployedHandler } from '../src/deployment.mjs';
import { locateQuestions, parseLocate, overlap, MAX_ITEMS, MAX_SLOTS } from '../src/multi.mjs';

const items = JSON.parse(await readFile(new URL('../src/items.json', import.meta.url), 'utf8'));
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
const entry = (left, right, top = .2, bottom = .8, confidence = .8, found = .95) => ({ box: { left, right, top, bottom }, found, confidence });
const boxes = (list, extra = {}) => ({ type: 'boxes', boxes: list, count: list.length, at_least: false, presence: list.map(b => b.found), ...extra });

test('locate schema: two Liquid boxes questions with bounded slots', () => {
  const q = locateQuestions();
  assert.deepEqual(Object.keys(q), ['objs', 'objs2']);
  for (const key of ['objs', 'objs2']) { assert.equal(q[key].type, 'boxes'); assert.equal(q[key].max, MAX_SLOTS); assert.match(q[key].instructions, /`photo`/); }
});

test('parseLocate merges both questions and removes the same object boxed twice', () => {
  const a = boxes([entry(.1, .3, .2, .8, .9), entry(.6, .8, .2, .6, .7)]);
  const b = boxes([entry(.11, .32, .22, .82, .6), entry(.4, .5, .3, .7, .5)]);
  const r = parseLocate([a, b]);
  assert.equal(r.detected, 3);
  assert.deepEqual(r.objects.map(o => o.box.left), [.1, .4, .6]);
  assert.throws(() => parseLocate([a, { type: 'choice' }]), /Invalid detection response/);
});

test('parseLocate removes a fragment that mostly lies inside a better box', () => {
  const r = parseLocate(boxes([entry(.5, .9, .1, .9, .9), entry(.55, .65, .3, .5, .3), entry(.1, .2, .1, .3, .8)]));
  assert.equal(r.objects.length, 2);
});

test('parseLocate sorts left to right and reports counts', () => {
  const r = parseLocate(boxes([entry(.6, .8), entry(.1, .3), entry(.4, .5)]));
  assert.deepEqual(r.objects.map(o => o.box.left), [.1, .4, .6]);
  assert.equal(r.detected, 3); assert.equal(r.shown, 3); assert.equal(r.truncated, false); assert.equal(r.dense, false); assert.equal(r.whole_photo, false);
});

test('parseLocate drops duplicates, nested boxes, absent and invalid slots', () => {
  const r = parseLocate(boxes([
    entry(.1, .3, .2, .8, .9), entry(.11, .31, .2, .8, .5),            // duplicate of the first (higher score kept)
    entry(.5, .9, .1, .9, .9), entry(.6, .7, .3, .5, .2),              // second is nested inside the first
    entry(.0, .05, .0, .1, .9, .2),                                    // model says absent (found < .5)
    entry(.8, .7), { box: { left: 0, right: 2, top: 0, bottom: 1 }, found: 1, confidence: 1 }, { found: 1 }, // invalid
  ]));
  assert.equal(r.objects.length, 2);
  assert.deepEqual(r.objects.map(o => o.box.left), [.1, .5]);
  assert.equal(r.objects[0].confidence, .9, 'higher-scoring duplicate kept');
});

test('parseLocate keeps a valid low-confidence item but drops tiny zero-confidence leftovers', () => {
  const r = parseLocate(boxes([entry(.1, .2, .1, .2, .01), entry(.5, .52, .5, .52, 0), entry(.7, .72, .5, .53, .02)]));
  assert.equal(r.objects.length, 1, 'only the .01-confidence item with a sensible size is kept');
  assert.equal(r.objects[0].box.left, .1);
});

test('parseLocate caps at the best MAX_ITEMS items and flags truncation', () => {
  // Seven well-separated items (a tidy table): truncated, but not a pile.
  const list = Array.from({ length: 7 }, (_, i) => entry(i * .14, i * .14 + .1, .2, .5 + i * .02, .3 + i * .1));
  const r = parseLocate(boxes(list));
  assert.equal(r.detected, 7); assert.equal(r.shown, MAX_ITEMS); assert.equal(r.truncated, true); assert.equal(r.dense, false);
  const kept = new Set(r.objects.map(o => o.confidence));
  for (const dropped of [.3, .4]) assert.equal(kept.has(dropped), false, 'lowest-scoring items are the ones dropped');
  assert.deepEqual([...r.objects].map(o => o.box.left), [...r.objects].map(o => o.box.left).sort((a, b) => a - b));
  const full = boxes(Array.from({ length: MAX_SLOTS }, (_, i) => entry(i * .12, i * .12 + .1)), { at_least: true });
  assert.equal(parseLocate(full).truncated, true, 'model used every slot, so there may be more');
});

test('parseLocate flags a pile only when boxes mostly overlap each other', () => {
  const pile = Array.from({ length: 6 }, (_, i) => entry(.1 + i * .05, .4 + i * .05, .2, .8, .6 + i * .01));
  // Staggered overlapping boxes survive de-duplication only when they overlap partially.
  const staggered = Array.from({ length: 6 }, (_, i) => entry(i * .16, i * .16 + .26, .2, .8, .5 + i * .02));
  assert.equal(parseLocate(boxes(staggered)).dense, true);
  assert.equal(parseLocate(boxes(pile)).dense, false, 'near-identical boxes collapse into fewer items instead');
});

test('parseLocate flags a single box covering the whole photo and handles no items', () => {
  assert.equal(parseLocate(boxes([entry(0, 1, 0, .95)])).whole_photo, true);
  const none = parseLocate(boxes([]));
  assert.deepEqual([none.detected, none.shown, none.objects.length], [0, 0, 0]);
  assert.throws(() => parseLocate({ type: 'choice' }), /Invalid detection response/);
  assert.throws(() => parseLocate(undefined), /Invalid detection response/);
  assert.equal(overlap({ left: 0, right: 1, top: 0, bottom: 1 }, { left: 0, right: 1, top: 0, bottom: 1 }), 1);
});

function limiter() { const calls = []; return { calls, limit: async key => { calls.push(key); return { success: true }; } }; }
const env = extra => ({ WASTEWIZARD_ALLOW_PUBLIC: 'true', TYPESAFE_API_KEY: 'test', LIQUID_API_KEY: 'test', DECISION_PROVIDER: 'jev', AI_IP_LIMITER: limiter(), AI_GLOBAL_LIMITER: limiter(), ...extra });
const post = (path, body) => new Request(`https://benny.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('POST /api/multi/locate makes one Liquid boxes call and returns parsed objects', async () => {
  const seen = [];
  const handler = createDeployedHandler(items, async options => {
    seen.push(options);
    return { answers: { objs: boxes([entry(.5, .9), entry(.05, .3)]) }, usage: { input_tokens: 2000 } };
  });
  const e = env();
  const response = await handler(post('/api/multi/locate', { image: JPEG }), e);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].provider, 'd1.2');
  assert.equal(seen[0].questions.objs.type, 'boxes');
  assert.equal(data.shown, 2); assert.deepEqual(data.objects.map(o => o.box.left), [.05, .5]);
  assert.equal(e.AI_IP_LIMITER.calls.length, 1, 'locate counts as one analysis');
});

test('POST /api/multi/locate is unavailable without a Liquid key and rejects bad images', async () => {
  const handler = createDeployedHandler(items);
  const e = env(); delete e.LIQUID_API_KEY;
  const unavailable = await handler(post('/api/multi/locate', { image: JPEG }), e);
  assert.equal(unavailable.status, 503); assert.equal((await unavailable.json()).code, 'multi_unavailable');
  const withMock = createDeployedHandler(items, async () => { throw new Error('must not call'); });
  assert.equal((await withMock(post('/api/multi/locate', { image: 'nope' }), env())).status, 400);
  assert.equal((await withMock(post('/api/multi/locate', { image: JPEG }), env({ MULTI_LOCATE_MODEL: 'jev' }))).status, 503);
});

test('POST /api/multi/locate surfaces provider failure without a partial answer', async () => {
  const handler = createDeployedHandler(items, async () => ({ answers: {} }));
  const response = await handler(post('/api/multi/locate', { image: JPEG }), env());
  assert.equal(response.status, 502);
  assert.equal((await response.json()).status, 'manual_review');
});

test('health advertises multi-item only with a Liquid key and the Jev decision provider', async () => {
  const handler = createDeployedHandler(items);
  const get = async values => (await handler(new Request('https://benny.example/api/health'), values)).json();
  assert.equal((await get({ TYPESAFE_API_KEY: 'k' })).multi_item, false);
  assert.equal((await get({ TYPESAFE_API_KEY: 'k', LIQUID_API_KEY: 'k' })).multi_item, true);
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
  for (const crops of [[], Array(MAX_ITEMS + 1).fill(JPEG), [1], 'x']) {
    assert.equal((await handler(post('/api/multi/classify', { crops }), env())).status, 400, JSON.stringify(crops).slice(0, 20));
  }
});
