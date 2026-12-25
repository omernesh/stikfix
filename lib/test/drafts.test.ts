import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDraftKeeper, draftPlace, editToRestore, dropDrafts, MAX_AGE_MS, pruneDrafts, takeDraft, type Draft, type DraftArea } from '../drafts.js';

function memory(maxChars = Infinity) {
  const data: Record<string, unknown> = {};
  const area: DraftArea = {
    get: async (key) => (key === null ? { ...data } : key in data ? { [key]: data[key] } : {}),
    set: async (items) => {
      if (JSON.stringify(items).length > maxChars) throw new Error('quota');
      Object.assign(data, items);
    },
    remove: async (keys) => { for (const key of [keys].flat()) delete data[key]; },
  };
  return { data, area };
}

const A = draftPlace('http://shop.test/a?x=1');
const B = draftPlace('http://shop.test/b');

const load = (area: DraftArea, place: string) => takeDraft(area, place, { busy: [] });
const at = (place: string, requestId = 'r1') => `${place}|${requestId}`;
const kept = (text: string, more: Partial<Draft> = {}): Draft => ({ text, shots: [], requestId: 'r1', place: A, savedAt: 1, ...more });

function keeperFor(area: DraftArea, requestId = 'r1', tabId?: number, from?: Draft) {
  const state = { text: '', shots: [] as { kind: string; dataUrl: string }[], key: A };
  const keeper = createDraftKeeper(area, () => state.key, () => requestId, () => ({ text: state.text, shots: [...state.shots] }), tabId, from);
  const type = async (text: string) => {
    state.text = text;
    keeper.changed();
    keeper.flush();
    await keeper.settled();
  };
  return { state, keeper, type };
}

test('a new note has a key per address, an edit one per note', () => {
  assert.equal(A, draftPlace('http://shop.test/a?x=1#top'));
  assert.notEqual(A, draftPlace('http://shop.test/a?x=2'));
  assert.equal(draftPlace('http://shop.test/a?x=1', '0007'), draftPlace('http://shop.test/a', '0007'));
  assert.notEqual(A, B);
  assert.notEqual(A, draftPlace('http://shop.test/a', '0007'));
});

test('keeps the text until it is cleared', async () => {
  const { area, data } = memory();
  const { keeper, type } = keeperFor(area);
  await type('hello');
  assert.equal((await load(area, A))?.text, 'hello');
  keeper.clear();
  await keeper.settled();
  assert.deepEqual(data, {});
});

test('typing saves by itself after a moment', async () => {
  const { area } = memory();
  const { state, keeper } = keeperFor(area);
  state.text = 'typed';
  keeper.changed();
  await new Promise((resolve) => setTimeout(resolve, 400));
  await keeper.settled();
  assert.equal((await load(area, A))?.text, 'typed');
});

test('nothing is written after clear, even when a save was waiting', async () => {
  const { area, data } = memory();
  const { state, keeper } = keeperFor(area);
  state.text = 'sent';
  keeper.changed();
  keeper.flush();
  keeper.clear();
  keeper.changed();
  keeper.flush();
  await keeper.settled();
  assert.deepEqual(data, {});
});

test('emptying the note removes its draft', async () => {
  const { area, data } = memory();
  const { type } = keeperFor(area);
  await type('x');
  await type('  ');
  assert.deepEqual(data, {});
});

test('the draft follows the page address, and never replaces another draft', async () => {
  const { area, data } = memory();
  const { state, type } = keeperFor(area);
  await type('one');
  state.key = B;
  await type('one more');
  assert.deepEqual(Object.keys(data), [at(B)]);

  const other = keeperFor(area, 'r2');
  await other.type('two');
  other.state.key = B;
  await other.type('two more');
  assert.deepEqual(Object.keys(data).sort(), [at(B), at(B, 'r2')]);
  assert.deepEqual([data[at(B)], data[at(B, 'r2')]].map((d) => (d as Draft).text), ['one more', 'two more']);
});

test('a restored draft also moves when the address changes before it is saved again', async () => {
  const { area, data } = memory();
  await keeperFor(area).type('one');
  const restored = keeperFor(area, 'r1', 1, (await load(area, A))!);
  restored.state.key = B;
  await restored.type('one');
  assert.deepEqual(Object.keys(data), [at(B)]);
  const again = keeperFor(area, 'r1', 1, (await load(area, B))!);
  again.state.key = A;
  again.keeper.clear();
  await again.keeper.settled();
  assert.deepEqual(data, {});
});

test('gives up screenshots before it gives up the text', async () => {
  const big = memory();
  const first = keeperFor(big.area);
  first.state.shots = [{ kind: '+1', dataUrl: 'x'.repeat(2_000_001) }];
  await first.type('text');
  assert.deepEqual([(await load(big.area, A))?.text, (await load(big.area, A))?.shots], ['text', []]);

  const small = memory(1000);
  const { state, type } = keeperFor(small.area);
  state.shots = [{ kind: '+1', dataUrl: 'x'.repeat(2000) }];
  await type('text');
  assert.equal((await load(small.area, A))?.text, 'text');
});

test('a damaged draft counts as none, and storage errors do not throw', async () => {
  const { area, data } = memory();
  data[at(A)] = { ...kept(''), text: 5 };
  assert.equal(await load(area, A), null);
  const broken: DraftArea = {
    get: () => Promise.reject(new Error('gone')),
    set: () => Promise.reject(new Error('gone')),
    remove: () => Promise.reject(new Error('gone')),
  };
  assert.equal(await load(broken, A), null);
  await keeperFor(broken).type('x');
});

test('prune removes only old drafts', async () => {
  const { area, data } = memory();
  data.sfxTokens = { a: 'secret' };
  data[at(A)] = kept('old', { savedAt: 0 });
  data[at(B)] = kept('new', { savedAt: MAX_AGE_MS });
  await pruneDrafts(area, MAX_AGE_MS + 1);
  assert.deepEqual(Object.keys(data).sort(), [at(B), 'sfxTokens'].sort());
});

test('an edit comes back only for the text it was made from', () => {
  const draft = kept('my change', { base: 'original' });
  assert.equal(editToRestore(draft, 'original'), 'restore');
  assert.equal(editToRestore(draft, 'another note with the same number'), 'outdated');
  assert.equal(editToRestore({ ...draft, base: undefined }, 'original'), 'outdated');
  assert.equal(editToRestore(draft, 'my change'), 'none');
  assert.equal(editToRestore(null, 'original'), 'none');
});

test('screenshots of all drafts together are limited, the oldest go first', async () => {
  const { area, data } = memory();
  const shots = [{ kind: '+1', dataUrl: 'x'.repeat(1_900_000) }];
  data[at(A)] = kept('oldest', { shots });
  data[at(B)] = kept('older', { shots, savedAt: 2 });
  const key = draftPlace('http://shop.test/c');
  const keeper = createDraftKeeper(area, () => key, () => 'r3', () => ({ text: 'new', shots }));
  keeper.changed();
  keeper.flush();
  await keeper.settled();
  assert.deepEqual((await load(area, A))?.shots, []);
  assert.equal((await load(area, A))?.text, 'oldest');
  assert.equal((await load(area, B))?.shots.length, 1);
  assert.equal((await load(area, key))?.shots.length, 1);
});

test('two tabs on one page keep a draft each', async () => {
  const { area, data } = memory();
  const one = keeperFor(area, 'r1', 1);
  const two = keeperFor(area, 'r2', 2);
  await one.type('from tab one');
  await two.type('from tab two');
  const reload = async (tabId: number) => (await takeDraft(area, A, { tabId, busy: [3 - tabId] }))?.text;
  assert.deepEqual([await reload(1), await reload(2)], ['from tab one', 'from tab two']);
  // Sending one keeps the other, and a new note in the first tab does not take it.
  one.keeper.clear();
  await one.keeper.settled();
  assert.deepEqual(Object.keys(data), [at(A, 'r2')]);
  assert.equal(await reload(1), undefined);
});

test('the draft of a closed tab goes to the tab that asks first', async () => {
  const { area } = memory();
  await keeperFor(area, 'r1', 1).type('older');
  await keeperFor(area, 'r2', 7).type('mine');
  assert.equal((await takeDraft(area, A, { tabId: 7, busy: [] }))?.text, 'mine');
  assert.equal((await takeDraft(area, A, { tabId: 8, busy: [7] }))?.text, 'older');
  assert.equal(await takeDraft(area, A, { tabId: 9, busy: [7, 8] }), null);
});

test('deleting a note forgets all edits of it, and nothing else', async () => {
  const { area, data } = memory();
  const seven = draftPlace('http://shop.test/a', '0007');
  data[at(seven)] = kept('edit');
  data[at(seven, 'r2')] = kept('edit in another tab', { requestId: 'r2' });
  data[at(A)] = kept('new note');
  await dropDrafts(area, seven);
  assert.deepEqual(Object.keys(data), [at(A)]);
});
