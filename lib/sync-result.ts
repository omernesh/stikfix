/**
 * How git sync went for a note that was just saved. The host answers a Send before it syncs,
 * so the page asks a little later. Without this the first failure stayed unnoticed until the
 * next note, and a problem that was solved showed up once more. No DOM or chrome access.
 */

export interface SyncStatus {
  ok: boolean;
  error?: string;
  /** When the sync ended, by the clock of this computer. 0: not from a sync. */
  at: number;
}

/** Recorded by the host for a folder without git: nothing to sync, not a failure. */
const NO_REPO = 'not a git repository';

/** Pauses between the questions, in seconds: about a minute in all. */
const PAUSES = [1, 1, 2, ...Array<number>(19).fill(3)];

/**
 * Why the notes did not go out, or undefined if they did. `before` is the failure of the
 * previous sync: it counts only if this one says nothing within a minute.
 */
export async function syncFailure(
  ask: () => Promise<SyncStatus | null | undefined>,
  before: string | undefined,
  sentAt = 0,
  sleep = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000)),
): Promise<string | undefined> {
  for (const pause of PAUSES) {
    await sleep(pause);
    const status = await ask().catch(() => null);
    if (!status || status.at === 0 || status.at < sentAt) continue;
    return status.ok || status.error === NO_REPO ? undefined : status.error;
  }
  return before;
}
