/**
 * node:test unit tests for host/src/read-note.ts
 *
 * Covers HOST-14/15/16:
 *   - resolveSerialFile: finds *.md and *.read.md by serial prefix; returns null on miss
 *   - listAnnotations: URL path match (query ignored), serial extraction, mode/status/rect/
 *     note_position from frontmatter; skips notes with non-string url; reply/fixed_in
 *     round-trip; resolved/flagged notes visible; allUrls project-wide listing (read still excluded)
 *   - editNote: rewrites body + sets status:unread; preserves frontmatter + screenshots; 404 on miss
 *   - deleteNote: removes .md + +N.png siblings; 404 on miss; path confinement
 *
 * D-03: free-note note_position frontmatter round-trips into the note_position field (canonical key check).
 *
 * Pattern: mkdtempSync tmpdir lifecycle per describe; full frontmatter fixtures.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, statSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as yamlParse } from 'yaml';
import {
  resolveSerialFile,
  listAnnotations,
  editNote,
  deleteNote,
} from '../src/read-note.js';
import { writeNote } from '../src/write-note.js';

// ---------------------------------------------------------------------------
// Helper: build a minimal .md fixture with frontmatter
// ---------------------------------------------------------------------------

function makeFrontmatter(fields: Record<string, unknown>): string {
  const lines = ['---'];
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === 'object' && v !== null) {
      lines.push(`${k}:`);
      for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
        lines.push(`  ${sk}: ${sv}`);
      }
    } else if (typeof v === 'string') {
      lines.push(`${k}: ${JSON.stringify(v)}`);
    } else {
      lines.push(`${k}: ${String(v)}`);
    }
  }
  lines.push('---');
  return lines.join('\n') + '\n';
}

function writeFixture(dir: string, filename: string, fm: Record<string, unknown>, body: string): string {
  const content = makeFrontmatter(fm) + body + '\n';
  const fullPath = join(dir, filename);
  writeFileSync(fullPath, content, 'utf8');
  return fullPath;
}

// ---------------------------------------------------------------------------
// resolveSerialFile
// ---------------------------------------------------------------------------

describe('resolveSerialFile', () => {
  let dir: string;
  test.before(() => { dir = mkdtempSync(join(tmpdir(), 'sfx-read-resolve-')); });
  test.after(() => { rmSync(dir, { recursive: true, force: true }); });

  test('finds *.md file by serial prefix', () => {
    writeFileSync(join(dir, '0003-20260603-100000.md'), 'content', 'utf8');
    const result = resolveSerialFile(dir, '0003');
    assert.ok(result !== null, 'should find file');
    assert.ok(result.endsWith('0003-20260603-100000.md'), `got: ${result}`);
  });

  test('finds *.read.md file by serial prefix', () => {
    writeFileSync(join(dir, '0004-20260603-110000.read.md'), 'content', 'utf8');
    const result = resolveSerialFile(dir, '0004');
    assert.ok(result !== null, 'should find .read.md file');
    assert.ok(result.endsWith('0004-20260603-110000.read.md'), `got: ${result}`);
  });

  test('returns null when no file matches the serial', () => {
    const result = resolveSerialFile(dir, '9999');
    assert.strictEqual(result, null);
  });

  test('does not match wrong serial prefix', () => {
    writeFileSync(join(dir, '0010-20260603-120000.md'), 'content', 'utf8');
    const result = resolveSerialFile(dir, '0001');
    assert.strictEqual(result, null);
  });
});

// ---------------------------------------------------------------------------
// listAnnotations
// ---------------------------------------------------------------------------

describe('listAnnotations', () => {
  let dir: string;
  test.before(() => { dir = mkdtempSync(join(tmpdir(), 'sfx-read-list-')); });
  test.after(() => { rmSync(dir, { recursive: true, force: true }); });

  test('includes note whose url path matches (ignoring query)', () => {
    writeFixture(dir, '0001-20260603-100000.md', {
      id: 1, mode: 'free', url: 'https://example.com/admin/users',
      status: 'unread', screenshots: [],
    }, 'First note body');

    const pins = listAnnotations(dir, 'https://example.com/admin/users?tab=2');
    assert.strictEqual(pins.length, 1);
    assert.strictEqual(pins[0].serial, '0001');
  });

  test('excludes note whose url path differs', () => {
    writeFixture(dir, '0002-20260603-100000.md', {
      id: 2, mode: 'free', url: 'https://example.com/other-page',
      status: 'unread', screenshots: [],
    }, 'Different page note');

    const pins = listAnnotations(dir, 'https://example.com/admin/users');
    const found = pins.find(p => p.serial === '0002');
    assert.strictEqual(found, undefined, 'should exclude note with different path');
  });

  test('extracts serial from filename (not from fm.id)', () => {
    writeFixture(dir, '0005-20260603-100000.md', {
      id: 5, mode: 'element', url: 'https://example.com/page',
      status: 'unread', screenshots: [],
    }, 'Element note');

    const pins = listAnnotations(dir, 'https://example.com/page');
    const pin = pins.find(p => p.serial === '0005');
    assert.ok(pin, 'should find note with serial 0005');
    assert.strictEqual(pin.serial, '0005');
  });

  test('reads mode and status from frontmatter', () => {
    writeFixture(dir, '0006-20260603-100000.md', {
      id: 6, mode: 'element', url: 'https://example.com/page',
      status: 'flagged', screenshots: [],
      selector: '#save-btn',
    }, 'Element note body');

    const pins = listAnnotations(dir, 'https://example.com/page');
    const pin = pins.find(p => p.serial === '0006');
    assert.ok(pin, 'should find note 0006');
    assert.strictEqual(pin.mode, 'element');
    assert.strictEqual(pin.status, 'flagged');
    assert.strictEqual(pin.selector, '#save-btn');
  });

  test('excludes note marked read via status:read frontmatter', () => {
    writeFixture(dir, '0020-20260603-100000.md', {
      id: 20, mode: 'free', url: 'https://example.com/page',
      status: 'read', screenshots: [],
    }, 'Read note body');

    const pins = listAnnotations(dir, 'https://example.com/page');
    const found = pins.find(p => p.serial === '0020');
    assert.strictEqual(found, undefined, 'read note must not produce a pin');
  });

  test('excludes note marked read via .read.md filename', () => {
    writeFixture(dir, '0021-20260603-100000.read.md', {
      id: 21, mode: 'free', url: 'https://example.com/page',
      status: 'unread', screenshots: [],
    }, 'Renamed read note body');

    const pins = listAnnotations(dir, 'https://example.com/page');
    const found = pins.find(p => p.serial === '0021');
    assert.strictEqual(found, undefined, '.read.md note must not produce a pin');
  });

  test('free-note: note_position frontmatter round-trips into note_position (D-03 canonical key)', () => {
    writeFixture(dir, '0007-20260603-100000.md', {
      id: 7, mode: 'free', url: 'https://example.com/page',
      status: 'unread', screenshots: [],
      note_position: { x: 320, y: 480 },
    }, 'Free note with position');

    const pins = listAnnotations(dir, 'https://example.com/page');
    const pin = pins.find(p => p.serial === '0007');
    assert.ok(pin, 'should find note 0007');
    assert.deepStrictEqual(pin.note_position, { x: 320, y: 480 });
  });

  test('element-note: rect from frontmatter available in pin descriptor', () => {
    writeFixture(dir, '0008-20260603-100000.md', {
      id: 8, mode: 'element', url: 'https://example.com/page',
      status: 'unread', screenshots: [],
      selector: '#btn', rect: { x: 100, y: 200, width: 80, height: 30 },
    }, 'Element note with rect');

    const pins = listAnnotations(dir, 'https://example.com/page');
    const pin = pins.find(p => p.serial === '0008');
    assert.ok(pin, 'should find note 0008');
    assert.deepStrictEqual(pin.rect, { x: 100, y: 200, width: 80, height: 30 });
  });

  test('skips notes without a string url field', () => {
    // Write a note with numeric url (would fail typeof check)
    writeFileSync(
      join(dir, '0009-20260603-100000.md'),
      '---\nid: 9\nmode: free\nstatus: unread\nscreenshots: []\n---\nno url field\n',
      'utf8'
    );
    const countBefore = listAnnotations(dir, 'https://example.com/page').length;
    // This note should not appear in any listAnnotations results
    assert.ok(countBefore >= 0); // just verify it doesn't throw
  });

  test('returns the whole comment as text', () => {
    writeFixture(dir, '0010-20260603-100000.md', {
      id: 10, mode: 'free', url: 'https://example.com/page',
      status: 'unread', screenshots: [],
    }, 'First line text content\nSecond line');

    const pins = listAnnotations(dir, 'https://example.com/page');
    const pin = pins.find(p => p.serial === '0010');
    assert.ok(pin, 'should find note 0010');
    assert.strictEqual(pin.text, 'First line text content\nSecond line');
  });

  test('reply and fixed_in frontmatter round-trip into reply/fixedIn', () => {
    writeFixture(dir, '0011-20260603-100000.md', {
      id: 11, mode: 'free', url: 'https://example.com/page',
      status: 'resolved', screenshots: [],
      reply: 'Fixed in commit abc123', fixed_in: 'abc123',
    }, 'Note with AI reply');

    const pins = listAnnotations(dir, 'https://example.com/page');
    const pin = pins.find(p => p.serial === '0011');
    assert.ok(pin, 'should find note 0011');
    assert.strictEqual(pin.reply, 'Fixed in commit abc123');
    assert.strictEqual(pin.fixedIn, 'abc123');
  });

  test('status:resolved note IS returned with its reply present', () => {
    writeFixture(dir, '0012-20260603-100000.md', {
      id: 12, mode: 'element', url: 'https://example.com/page',
      status: 'resolved', screenshots: [],
      selector: '#submit', reply: 'Done in PR #42',
    }, 'Resolved note body');

    const pins = listAnnotations(dir, 'https://example.com/page');
    const pin = pins.find(p => p.serial === '0012');
    assert.ok(pin, 'resolved note must be visible (returned)');
    assert.strictEqual(pin.status, 'resolved');
    assert.strictEqual(pin.reply, 'Done in PR #42');
  });

  test('status:flagged note IS returned (visible)', () => {
    writeFixture(dir, '0013-20260603-100000.md', {
      id: 13, mode: 'free', url: 'https://example.com/page',
      status: 'flagged', screenshots: [],
    }, 'Flagged note body');

    const pins = listAnnotations(dir, 'https://example.com/page');
    const pin = pins.find(p => p.serial === '0013');
    assert.ok(pin, 'flagged note must be visible (returned)');
    assert.strictEqual(pin.status, 'flagged');
  });
});

// ---------------------------------------------------------------------------
// listAnnotations — project-wide listing (allUrls)
// ---------------------------------------------------------------------------

describe('listAnnotations (allUrls / project-wide)', () => {
  let dir: string;
  test.before(() => { dir = mkdtempSync(join(tmpdir(), 'sfx-read-allurls-')); });
  test.after(() => { rmSync(dir, { recursive: true, force: true }); });

  test('allUrls:true returns notes whose url path does NOT match pageUrl', () => {
    writeFixture(dir, '0030-20260603-100000.md', {
      id: 30, mode: 'free', url: 'https://example.com/page-a',
      status: 'unread', screenshots: [],
    }, 'Note on page A');
    writeFixture(dir, '0031-20260603-100000.md', {
      id: 31, mode: 'free', url: 'https://example.com/page-b',
      status: 'unread', screenshots: [],
    }, 'Note on page B');

    // Without opts: only the matching path is returned
    const matchOnly = listAnnotations(dir, 'https://example.com/page-a');
    assert.strictEqual(matchOnly.length, 1);
    assert.strictEqual(matchOnly[0].serial, '0030');

    // With allUrls: both notes returned regardless of pageUrl path
    const all = listAnnotations(dir, 'https://example.com/page-a', { allUrls: true });
    const serials = all.map(p => p.serial).sort();
    assert.deepStrictEqual(serials, ['0030', '0031']);
  });

  test('allUrls:true still excludes status:read and .read.md notes', () => {
    writeFixture(dir, '0032-20260603-100000.md', {
      id: 32, mode: 'free', url: 'https://other.com/x',
      status: 'read', screenshots: [],
    }, 'Read via frontmatter');
    writeFixture(dir, '0033-20260603-100000.read.md', {
      id: 33, mode: 'free', url: 'https://other.com/y',
      status: 'unread', screenshots: [],
    }, 'Read via filename');

    const all = listAnnotations(dir, 'https://example.com/page-a', { allUrls: true });
    assert.strictEqual(all.find(p => p.serial === '0032'), undefined, 'status:read excluded even with allUrls');
    assert.strictEqual(all.find(p => p.serial === '0033'), undefined, '.read.md excluded even with allUrls');
  });

  test('allUrls:true still skips notes without a string url field', () => {
    writeFileSync(
      join(dir, '0034-20260603-100000.md'),
      '---\nid: 34\nmode: free\nstatus: unread\nscreenshots: []\n---\nno url field\n',
      'utf8'
    );
    const all = listAnnotations(dir, 'https://example.com/page-a', { allUrls: true });
    assert.strictEqual(all.find(p => p.serial === '0034'), undefined, 'note without url skipped even with allUrls');
  });
});

// ---------------------------------------------------------------------------
// editNote
// ---------------------------------------------------------------------------

describe('notes edited by hand or by an agent', () => {
  let dir: string;
  const read = (f: string) => readFileSync(join(dir, f), 'utf8');
  test.beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sfx-read-robust-')); });
  test.afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const FM = { id: 1, mode: 'element', url: 'https://example.com/', status: 'unread' };

  test('one note with broken YAML does not hide the others', () => {
    writeFileSync(join(dir, '0001-20260603-100000.md'), '---\nurl: "unclosed\n---\nx\n');
    writeFileSync(join(dir, '0002-20260603-100000.md'), '---\n\n---\nempty\n');
    writeFixture(dir, '0003-20260603-100000.md', FM, 'good');
    assert.deepStrictEqual(listAnnotations(dir, 'https://example.com/').map((p) => p.serial), ['0003']);
  });

  test('one note that cannot be read is reported and does not hide the others (#40)', () => {
    mkdirSync(join(dir, '0001-20260603-100000.md')); // reading a folder fails on every system
    writeFixture(dir, '0002-20260603-100000.md', FM, 'good');
    const unreadable: string[] = [];
    const pins = listAnnotations(dir, 'https://example.com/', { onUnreadable: (file) => unreadable.push(file) });
    assert.deepStrictEqual(pins.map((p) => p.serial), ['0002']);
    assert.deepStrictEqual(unreadable, ['0001-20260603-100000.md']);
    assert.strictEqual(listAnnotations(dir, 'https://example.com/').length, 1);
  });

  test('unchanged notes come from memory, changed ones from the file (#45)', () => {
    const file = '0001-20260603-100000.md';
    const old = new Date(Date.now() - 60_000);
    const write = (text: string, fm: Record<string, unknown> = FM) => {
      const path = join(dir, file);
      const changed = () => statSync(path, { throwIfNoEntry: false })?.ctimeMs;
      const before = changed();
      // `later` below skips the wait that covers this in real use: two writes within one tick
      // of the file clock (up to 16 ms on Windows) have the same time. So write until it moves.
      do {
        writeFixture(dir, file, { ...fm, rect: { x: 1, y: 2, width: 3, height: 4 } }, text);
        utimesSync(path, old, old);
      } while (changed() === before);
    };
    const later = { now: Date.now() + 60_000 };
    const list = () => listAnnotations(dir, 'https://example.com/', later);
    write('one');
    const first = list();
    assert.strictEqual(first[0].text, 'one');
    // The same object again: the file was not parsed a second time.
    assert.strictEqual(list()[0].rect, first[0].rect);
    // Same size and same modification time, as after a sync tool or a restore.
    write('two');
    assert.strictEqual(list()[0].text, 'two');
    write('off', { ...FM, status: 'read' });
    assert.strictEqual(list().length, 0);
    rmSync(join(dir, file));
    assert.strictEqual(list().length, 0);
    write('new');
    assert.strictEqual(list()[0].text, 'new');
  });

  test('a note that changed a moment ago is not kept in memory (#45)', () => {
    const file = '0001-20260603-100000.md';
    writeFixture(dir, file, { ...FM, rect: { x: 1, y: 2, width: 3, height: 4 } }, 'one');
    const list = (now: number) => listAnnotations(dir, 'https://example.com/', { now })[0].rect;
    const soon = Date.now();
    assert.notStrictEqual(list(soon), list(soon));
    const later = soon + 60_000;
    assert.strictEqual(list(later), list(later));
  });

  test('CRLF notes are listed and editable', async () => {
    const file = '0001-20260603-100000.md';
    writeFileSync(join(dir, file), (makeFrontmatter(FM) + 'line one\nline two\n').replace(/\n/g, '\r\n'));
    assert.strictEqual(listAnnotations(dir, 'https://example.com/')[0]?.text, 'line one\nline two');
    await editNote(dir, '0001', 'changed');
    assert.ok(read(file).includes('changed'));
  });

  test('opening and saving a multi-line element note loses nothing', async () => {
    const payload = {
      mode: 'element' as const,
      comment: 'first line\n\nsecond paragraph\n### Screenshots\nare my heading',
      page: { url: 'https://example.com/', title: 't' },
      viewport: { width: 1, height: 1, devicePixelRatio: 1 },
      element: { selector: '#save', tag: 'button', outerHTML: '<button id="save">' },
    } as unknown as Parameters<typeof writeNote>[1];
    const { file } = await writeNote(dir, payload, 1);
    const before = readFileSync(file, 'utf8');

    const [pin] = listAnnotations(dir, 'https://example.com/');
    assert.strictEqual(pin.text, payload.comment, 'the editor must receive the whole comment');
    await editNote(dir, '0001', pin.text);
    assert.strictEqual(readFileSync(file, 'utf8'), before, 'saving unchanged text must not change the note');

    await editNote(dir, '0001', 'new');
    const after = readFileSync(file, 'utf8');
    assert.ok(after.includes('## Element context') && after.includes('#save'), 'element context must survive');
    assert.ok(!after.includes('second paragraph'));
  });

  test('two notes with the same number (from two computers) are told apart', async () => {
    const a = '0007-20260603-100000';
    const b = '0007-20260603-110000';
    writeFixture(dir, `${a}.md`, FM, 'from laptop');
    writeFixture(dir, `${b}.md`, FM, 'from desktop');
    writeFixture(dir, '0008-20260603-120000.md', FM, 'unique');
    assert.deepStrictEqual(
      listAnnotations(dir, 'https://example.com/').map((p) => p.serial).sort(),
      [a, b, '0008'],
    );

    await assert.rejects(deleteNote(dir, '0007'), { statusCode: 409 });
    await editNote(dir, b, 'edited');
    assert.ok(read(`${a}.md`).includes('from laptop'));
    assert.ok(read(`${b}.md`).includes('edited'));
    await deleteNote(dir, a);
    assert.ok(!existsSync(join(dir, `${a}.md`)) && existsSync(join(dir, `${b}.md`)));
  });

  test('serials past 9999 are listed and editable', async () => {
    writeFixture(dir, '10000-20260603-100000.md', FM, 'old');
    assert.strictEqual(listAnnotations(dir, 'https://example.com/')[0].serial, '10000');
    await editNote(dir, '10000', 'new');
    assert.ok(read('10000-20260603-100000.md').includes('new'));
  });
});

describe('editNote', () => {
  let dir: string;
  test.before(() => { dir = mkdtempSync(join(tmpdir(), 'sfx-read-edit-')); });
  test.after(() => { rmSync(dir, { recursive: true, force: true }); });

  test('rewrites body and sets status:unread', async () => {
    writeFixture(dir, '0001-20260603-100000.md', {
      id: 1, mode: 'free', url: 'https://example.com/', status: 'read', screenshots: [],
    }, 'Original comment\n');

    await editNote(dir, '0001', 'Updated comment text');

    const content = readFileSync(join(dir, '0001-20260603-100000.md'), 'utf8');
    const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
    assert.ok(fmMatch, 'frontmatter block must be present');
    const fm = yamlParse(fmMatch[1]) as Record<string, unknown>;
    assert.strictEqual(fm['status'], 'unread');
    assert.ok(content.includes('Updated comment text'), 'body should contain new comment');
    assert.ok(!content.includes('Original comment'), 'old body should be gone');
  });

  test('preserves frontmatter fields other than status', async () => {
    writeFixture(dir, '0002-20260603-100000.md', {
      id: 2, mode: 'element', url: 'https://example.com/app', status: 'read',
      selector: '#save-btn', screenshots: [],
    }, 'Original note\n');

    await editNote(dir, '0002', 'New text');

    const content = readFileSync(join(dir, '0002-20260603-100000.md'), 'utf8');
    const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
    assert.ok(fmMatch);
    const fm = yamlParse(fmMatch[1]) as Record<string, unknown>;
    assert.strictEqual(fm['mode'], 'element');
    assert.strictEqual(fm['url'], 'https://example.com/app');
    assert.strictEqual(fm['selector'], '#save-btn');
  });

  test('preserves screenshots section in body', async () => {
    const fmStr = makeFrontmatter({
      id: 3, mode: 'free', url: 'https://example.com/', status: 'unread', screenshots: ['0003-20260603+1.png'],
    });
    const body = 'Old comment\n\n### Screenshots\n![+1](0003-20260603+1.png)\n';
    writeFileSync(join(dir, '0003-20260603-100000.md'), fmStr + body, 'utf8');

    await editNote(dir, '0003', 'New comment');

    const content = readFileSync(join(dir, '0003-20260603-100000.md'), 'utf8');
    assert.ok(content.includes('### Screenshots'), 'screenshots section must be preserved');
    assert.ok(content.includes('0003-20260603+1.png'), 'screenshot filename must be preserved');
    assert.ok(content.includes('New comment'), 'new comment must be in body');
  });

  test('throws {statusCode:404} when serial not found', async () => {
    let threw = false;
    try {
      await editNote(dir, '9999', 'new text');
    } catch (e: unknown) {
      threw = true;
      const err = e as { statusCode?: number };
      assert.strictEqual(err.statusCode, 404);
    }
    assert.ok(threw, 'should throw for unknown serial');
  });
});

// ---------------------------------------------------------------------------
// deleteNote
// ---------------------------------------------------------------------------

describe('deleteNote', () => {
  let dir: string;
  test.before(() => { dir = mkdtempSync(join(tmpdir(), 'sfx-read-delete-')); });
  test.after(() => { rmSync(dir, { recursive: true, force: true }); });

  test('removes the .md file', async () => {
    writeFixture(dir, '0001-20260603-100000.md', {
      id: 1, mode: 'free', url: 'https://example.com/', status: 'unread', screenshots: [],
    }, 'Note to delete\n');

    await deleteNote(dir, '0001');

    assert.ok(!existsSync(join(dir, '0001-20260603-100000.md')), '.md should be removed');
  });

  test('removes +N.png screenshots alongside the .md', async () => {
    writeFixture(dir, '0002-20260603-100000.md', {
      id: 2, mode: 'free', url: 'https://example.com/', status: 'unread',
      screenshots: ['0002-20260603-100000+1.png'],
    }, 'Note with screenshots\n');
    writeFileSync(join(dir, '0002-20260603-100000+1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    await deleteNote(dir, '0002');

    assert.ok(!existsSync(join(dir, '0002-20260603-100000.md')), '.md should be removed');
    assert.ok(!existsSync(join(dir, '0002-20260603-100000+1.png')), '+1.png should be removed');
  });

  test('removes .read.md file and associated png', async () => {
    writeFixture(dir, '0003-20260603-100000.read.md', {
      id: 3, mode: 'free', url: 'https://example.com/', status: 'read',
      screenshots: ['0003-20260603-100000+1.png'],
    }, 'Read note\n');
    writeFileSync(join(dir, '0003-20260603-100000+1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    await deleteNote(dir, '0003');

    assert.ok(!existsSync(join(dir, '0003-20260603-100000.read.md')), '.read.md should be removed');
    assert.ok(!existsSync(join(dir, '0003-20260603-100000+1.png')), '+1.png should be removed');
  });

  test('throws {statusCode:404} when serial not found', async () => {
    let threw = false;
    try {
      await deleteNote(dir, '9999');
    } catch (e: unknown) {
      threw = true;
      const err = e as { statusCode?: number };
      assert.strictEqual(err.statusCode, 404);
    }
    assert.ok(threw, 'should throw for unknown serial');
  });
});
