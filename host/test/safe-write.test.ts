import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editNote } from '../src/read-note.js';
import { createFile, removeLeftovers, replaceFile } from '../src/safe-write.js';
import { writeNote } from '../src/write-note.js';
import type { AnnotationPayload } from '../src/types.js';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const NOTE: AnnotationPayload = {
  mode: 'free',
  comment: 'my note',
  page: { url: 'https://example.com', title: 'Example' },
  viewport: { width: 1, height: 1, devicePixelRatio: 1 },
  screenshots: [{ kind: '+1', dataUrl: PNG }, { kind: '+2', dataUrl: PNG }],
} as AnnotationPayload;

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'stikfix-safe-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const fail = (code: string) => async () => { throw Object.assign(new Error(code), { code }); };

test('an edit that cannot be written leaves the old note as it was', async (t) => {
  const { file } = await writeNote(dir, NOTE, 1);
  const before = readFileSync(file, 'utf8');
  const open = t.mock.method(fsPromises, 'open', fail('ENOSPC'));
  syncBuiltinESMExports();
  try {
    await assert.rejects(editNote(dir, '0001', 'new text'), { code: 'ENOSPC' });
  } finally {
    open.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('an edit leaves nothing but the note behind', async () => {
  const { file } = await writeNote(dir, NOTE, 1);
  const files = readdirSync(dir);
  await editNote(dir, '0001', 'new text');
  assert.match(readFileSync(file, 'utf8'), /new text/);
  assert.deepEqual(readdirSync(dir), files);
});

test('a note that another program holds open is still saved', async () => {
  const path = join(dir, 'a.md');
  writeFileSync(path, 'old');
  await replaceFile(path, 'new', fail('EPERM'));
  assert.equal(readFileSync(path, 'utf8'), 'new');
  assert.deepEqual(readdirSync(dir), ['a.md']);
});

test('any other failure keeps the old content and removes the new', async () => {
  const path = join(dir, 'a.md');
  writeFileSync(path, 'old');
  await assert.rejects(replaceFile(path, 'new', fail('ENOSPC')), /ENOSPC/);
  assert.equal(readFileSync(path, 'utf8'), 'old');
  assert.deepEqual(readdirSync(dir), ['a.md']);
});

test('createFile never overwrites', async () => {
  const path = join(dir, 'a.md');
  await createFile(path, 'one');
  await assert.rejects(createFile(path, 'two'), { code: 'EEXIST' });
  assert.equal(readFileSync(path, 'utf8'), 'one');
});

test('a new file has its name only when it is complete', async () => {
  const path = join(dir, 'a.md');
  await createFile(path, 'text', async (temp) => {
    assert.equal(readFileSync(temp, 'utf8'), 'text');
    assert.deepEqual(readdirSync(dir).filter((name) => !/^\.a\.md\..*\.tmp$/.test(name)), []);
    writeFileSync(path, 'came first');
    throw Object.assign(new Error('taken'), { code: 'EEXIST' });
  }).then(() => assert.fail('it replaced a file'), (err) => assert.equal(err.code, 'EEXIST'));
  assert.equal(readFileSync(path, 'utf8'), 'came first');
  assert.deepEqual(readdirSync(dir), ['a.md']);
});

test('a new file is also saved on a drive without links', async () => {
  const path = join(dir, 'a.md');
  await createFile(path, 'text', fail('EPERM'));
  assert.equal(readFileSync(path, 'utf8'), 'text');
  assert.deepEqual(readdirSync(dir), ['a.md']);
});

test('a new note that fails halfway leaves nothing of itself, and spares files of others', async (t) => {
  // The second screenshot's name is taken, as when two hosts write to one folder.
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 2, 3, 4, 5) });
  const taken = '0001-20260102-030405+2.png';
  writeFileSync(join(dir, taken), 'not mine');
  await assert.rejects(writeNote(dir, NOTE, 1), { code: 'EEXIST' });
  assert.deepEqual(readdirSync(dir), [taken]);
  assert.equal(readFileSync(join(dir, taken), 'utf8'), 'not mine');
});

test('leftovers of an ended host are deleted, and nothing else', async () => {
  const id = '3f0c1f0e-0000-4000-8000-000000000000';
  const old = [`.0002-20260101-100000.md.${id}.tmp`, `..stikfix-sent.${id}.tmp`];
  const stay = ['0001-20260101-100000.md', '.0003-mine.tmp', `.other.${id}.tmp`];
  const young = `.0004-20260101-100000.md.${id}.tmp`;
  for (const name of [...old, ...stay, young]) writeFileSync(join(dir, name), 'x');
  const before = new Date(Date.now() - 3_600_000);
  for (const name of [...old, ...stay]) utimesSync(join(dir, name), before, before);
  await removeLeftovers(dir);
  assert.deepEqual(readdirSync(dir).sort(), [...stay, young].sort());
  await removeLeftovers(join(dir, 'missing'));
});
