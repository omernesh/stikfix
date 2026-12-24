/**
 * File writes that never leave a half-written note behind.
 */

import { randomUUID } from 'node:crypto';
import { link, open, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const RENAME_TRIES = 5;
const RENAME_WAIT_MS = 60;

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code;

/** The name neither ends in .md nor starts with a serial, so it is never taken for a note. */
const tempFor = (path: string) => join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);

/**
 * Write a file that must not exist yet. It gets its name only once it is complete, so a host
 * that is ended in the middle (Windows ends it at once) leaves no half note.
 */
export async function createFile(path: string, data: string | Buffer, name = link): Promise<void> {
  const temp = tempFor(path);
  try {
    await writeNew(temp, data);
    // Unlike rename, link never replaces a file that is there.
    await name(temp, path);
  } catch (err) {
    // Not every drive has links (exFAT, some network drives).
    if (codeOf(err) === 'EEXIST' || codeOf(err) === 'ENOSPC') throw err;
    await writeNew(path, data);
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

/** If writing fails, no part of the file stays. */
async function writeNew(path: string, data: string | Buffer): Promise<void> {
  const handle = await open(path, 'wx'); // EEXIST: someone else's file, leave it alone
  try {
    await handle.writeFile(data);
    await handle.close();
  } catch (err) {
    await handle.close().catch(() => undefined);
    await rm(path, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Replace a file's content. The new content is complete on the disk before the old one goes,
 * so a full disk or a crash leaves the old file as it was.
 */
export async function replaceFile(path: string, data: string, move = rename): Promise<void> {
  const temp = tempFor(path);
  try {
    const handle = await open(temp, 'wx');
    try {
      await handle.writeFile(data, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let attempt = 1; ; attempt++) {
      try {
        return await move(temp, path);
      } catch (err) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(err) ?? '')) throw err;
        // Windows refuses while an editor, a virus scanner or OneDrive holds the note open.
        // Writing into it usually still works then, and the disk has just shown it has room.
        if (attempt === RENAME_TRIES) return await writeFile(path, data, 'utf8');
        await new Promise((resolve) => setTimeout(resolve, RENAME_WAIT_MS));
      }
    }
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}
