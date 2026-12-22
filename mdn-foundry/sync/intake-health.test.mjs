import assert from 'node:assert/strict';
import test from 'node:test';
import { readIntakeHealth } from './collect-comm-intake.mjs';

test('retry only a timed out health GET once', async () => {
  for (const mode of ['recover', 'timeout', 'forbidden', 'other']) {
    let calls = 0;
    const run = readIntakeHealth(async (...args) => {
      calls++;
      assert.deepEqual(args, ['/health', undefined, 35000]);
      if (mode === 'other') throw new Error('unavailable');
      if (mode === 'forbidden') return { status: 403 };
      if (calls === 1 || mode === 'timeout') throw new DOMException('late', 'TimeoutError');
      return { status: 200, data: { status: 'ok' } };
    });
    if (mode === 'recover') assert.deepEqual(await run, { status: 'ok' });
    else await assert.rejects(run, /late|HTTP 403|unavailable/);
    assert.equal(calls, ['recover', 'timeout'].includes(mode) ? 2 : 1);
  }
});
