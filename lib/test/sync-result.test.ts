import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncFailure, type SyncStatus } from '../sync-result.js';

/** The host's answers, one per question; the last one is repeated. */
function host(...answers: Array<SyncStatus | null | Error>) {
  let asked = 0;
  const ask = async () => {
    const answer = answers[Math.min(asked++, answers.length - 1)];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { ask, asked: () => asked };
}
const now = async () => undefined;

test('the first failure is told, not only after the next note', async () => {
  const { ask } = host(null, { ok: false, error: 'Please tell me who you are', at: 120 });
  assert.equal(await syncFailure(ask, undefined, 100, now), 'Please tell me who you are');
});

test('a problem that is solved is not told again', async () => {
  const { ask, asked } = host({ ok: false, error: 'old', at: 50 }, { ok: true, at: 130 });
  assert.equal(await syncFailure(ask, 'old', 100, now), undefined);
  assert.equal(asked(), 2, 'waits for the sync of this note');
});

test('no answer in a minute, or an extension that was reloaded: the previous failure is told', async () => {
  assert.equal(await syncFailure(host({ ok: false, error: 'old', at: 50 }).ask, 'old', 100, now), 'old');
  assert.equal(await syncFailure(host(new Error('Extension context invalidated')).ask, 'old', 100, now), 'old');
  assert.equal(await syncFailure(host({ ok: true, at: 0 }).ask, undefined, 100, now), undefined);
});

test('a folder without git is no failure', async () => {
  assert.equal(await syncFailure(host({ ok: false, error: 'not a git repository', at: 101 }).ask, undefined, 100, now), undefined);
});

test('a slow failure, such as a sign-in that is refused, is told soon after it happened', async () => {
  let clock = 0;
  const failsAt = 22;
  const ask = async () => (clock < failsAt ? null : { ok: false, error: 'Authentication failed', at: 100 + failsAt });
  assert.equal(await syncFailure(ask, undefined, 100, async (seconds) => { clock += seconds; }), 'Authentication failed');
  assert.ok(clock <= failsAt + 3, `told after ${clock} s`);
});
