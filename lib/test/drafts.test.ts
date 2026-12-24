import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDraftKeeper, draftKey, editToRestore, loadDraft, MAX_AGE_MS, pruneDrafts, type DraftArea } from '../drafts.js';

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

const A = draftKey('http://shop.test/a?x=1');
const B = draftKey('http://shop.test/b');

function keeperFor(area: DraftArea) {
  const state = { text: '', shots: [] as { kind: string; dataUrl: string }[], key: A };
  const keeper = createDraftKeeper(area, () => state.key, () => ({ text: state.text, shots: [...state.shots] }));
  const type = async (text: string) => {
    state.text = text;
    keeper.changed();
    keeper.flush();
    await keeper.settled();
  };
  return { state, keeper, type };
}

test('a new note has a key per address, an edit one per note', () => {
  assert.equal(A, draftKey('http://shop.test/a?x=1#top'));
  assert.notEqual(A, draftKey('http://shop.test/a?x=2'));
  assert.equal(draftKey('http://shop.test/a?x=1', '0007'), draftKey('http://shop.test/a', '0007'));
  assert.notEqual(A, B);
  assert.notEqual(A, draftKey('http://shop.test/a', '0007'));
});

test('keeps the text until it is cleared', async () => {
  const { area, data } = memory();
  const { keeper, type } = keeperFor(area);
  await type('hello');
  assert.equal((await loadDraft(area, A))?.text, 'hello');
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
  assert.equal((await loadDraft(area, A))?.text, 'typed');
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

test('the draft follows the page address, but never replaces another draft', async () => {
  const { area, data } = memory();
  const { state, type } = keeperFor(area);
  await type('one');
  state.key = B;
  await type('one more');
  assert.deepEqual(Object.keys(data), [B]);

  const other = keeperFor(area);
  await other.type('two');
  other.state.key = B;
  await other.type('two more');
  assert.equal((await loadDraft(area, B))?.text, 'one more');
  assert.equal((await loadDraft(area, A))?.text, 'two more');
});

test('gives up screenshots before it gives up the text', async () => {
  const big = memory();
  const first = keeperFor(big.area);
  first.state.shots = [{ kind: '+1', dataUrl: 'x'.repeat(2_000_001) }];
  await first.type('text');
  assert.deepEqual([(await loadDraft(big.area, A))?.text, (await loadDraft(big.area, A))?.shots], ['text', []]);

  const small = memory(1000);
  const { state, type } = keeperFor(small.area);
  state.shots = [{ kind: '+1', dataUrl: 'x'.repeat(2000) }];
  await type('text');
  assert.equal((await loadDraft(small.area, A))?.text, 'text');
});

test('a damaged draft counts as none, and storage errors do not throw', async () => {
  const { area, data } = memory();
  data[A] = { text: 5 };
  assert.equal(await loadDraft(area, A), null);
  const broken: DraftArea = {
    get: () => Promise.reject(new Error('gone')),
    set: () => Promise.reject(new Error('gone')),
    remove: () => Promise.reject(new Error('gone')),
  };
  assert.equal(await loadDraft(broken, A), null);
  await keeperFor(broken).type('x');
});

test('prune removes only old drafts', async () => {
  const { area, data } = memory();
  data.sfxTokens = { a: 'secret' };
  data[A] = { text: 'old', shots: [], savedAt: 0 };
  data[B] = { text: 'new', shots: [], savedAt: MAX_AGE_MS };
  await pruneDrafts(area, MAX_AGE_MS + 1);
  assert.deepEqual(Object.keys(data).sort(), [B, 'sfxTokens'].sort());
});

test('an edit comes back only for the text it was made from', () => {
  const draft = { text: 'my change', base: 'original', shots: [], savedAt: 1 };
  assert.equal(editToRestore(draft, 'original'), 'restore');
  assert.equal(editToRestore(draft, 'another note with the same number'), 'outdated');
  assert.equal(editToRestore({ ...draft, base: undefined }, 'original'), 'outdated');
  assert.equal(editToRestore(draft, 'my change'), 'none');
  assert.equal(editToRestore(null, 'original'), 'none');
});

test('screenshots of all drafts together are limited, the oldest go first', async () => {
  const { area, data } = memory();
  const shots = [{ kind: '+1', dataUrl: 'x'.repeat(1_900_000) }];
  data[A] = { text: 'oldest', shots, savedAt: 1 };
  data[B] = { text: 'older', shots, savedAt: 2 };
  const key = draftKey('http://shop.test/c');
  const keeper = createDraftKeeper(area, () => key, () => ({ text: 'new', shots }));
  keeper.changed();
  keeper.flush();
  await keeper.settled();
  assert.deepEqual((await loadDraft(area, A))?.shots, []);
  assert.equal((await loadDraft(area, A))?.text, 'oldest');
  assert.equal((await loadDraft(area, B))?.shots.length, 1);
  assert.equal((await loadDraft(area, key))?.shots.length, 1);
});
