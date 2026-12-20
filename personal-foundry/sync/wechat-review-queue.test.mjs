import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  listPendingWechatReviews as list, persistWechatReviewQueue as save, resolveWechatReview as resolve,
} from './wechat-action-review.mjs';

const one = { kind: 'tasks', reason: 'pending_request', sourceNos: [2, 1], origin: 'model', evidenceId: 'e1' };
const two = { kind: 'events', reason: 'tentative_class_window', sourceNos: [2], origin: 'source', evidenceId: 'e2',
  startAt: '2026-12-18T18:00:00+08:00', endAt: '2026-12-18T19:00:00+08:00' };
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'wechat-queue-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, queue: join(dir, 'wechat-review-queue') };
}

test('successive, repeated and empty syncs preserve private evidence pointers across restarts', async t => {
  const { dir, queue } = await fixture(t);
  assert.deepEqual(await list(dir), []);
  assert.deepEqual(await readdir(dir), []);
  assert.deepEqual(await save(dir, [{ ...one, text: 'private', notes: 'private' }]), { added: 1, duplicates: 0 });
  const [first] = await list(dir);
  assert.equal((await stat(queue)).mode & 0o777, 0o700);
  const path = join(queue, first.id + '.json');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(path, 'utf8'), /private/);
  assert.deepEqual(await save(dir, [two, { ...one, sourceNos: [1, 2] }]), { added: 1, duplicates: 1 });
  await save(dir, []);
  assert.deepEqual((await list(dir)).find(x => x.id === first.id), first);
  assert.equal(await resolve(dir, first.id), true);
  assert.equal(await resolve(dir, first.id), false);
  await save(dir, [one, two]);
  const left = await list(dir);
  assert.equal(left.length, 1);
  assert.equal(left[0].startAt, two.startAt);
  await assert.rejects(resolve(dir, '../not-an-id'));
  await assert.rejects(resolve(dir, '0'.repeat(64)));
});

test('concurrent processes cannot overwrite one another, resurrect a resolution, or duplicate work', async t => {
  const { dir } = await fixture(t);
  const url = new URL('./wechat-action-review.mjs', import.meta.url);
  const code = `import {persistWechatReviewQueue} from ${JSON.stringify(url.href)};
    await persistWechatReviewQueue(process.argv[1], JSON.parse(process.argv[2]));`;
  const run = i => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, dir,
    JSON.stringify([one, { ...two, evidenceId: 'unique-' + i }])]);
  await Promise.all([1, 2, 3].map(run));
  const all = await list(dir);
  assert.equal(all.length, 4);
  const item = all.find(r => r.evidenceId === one.evidenceId);
  await Promise.all([resolve(dir, item.id), run(2)]);
  assert.equal((await list(dir)).length, 3);
});

test('an incomplete temp is invisible, corrupt records are not overwritten and bad input cannot partly publish', async t => {
  const { dir, queue } = await fixture(t);
  await assert.rejects(save(dir, [one, { ...two, reason: 'private message' }]));
  assert.deepEqual(await list(dir), []);
  await save(dir, [one]);
  await writeFile(join(queue, '.orphan.tmp'), '{');
  const [first] = await list(dir);
  await writeFile(join(queue, first.id + '.json'), 'private');
  await assert.rejects(list(dir), /Invalid private WeChat/);
  await assert.rejects(save(dir, [one]), /Invalid private WeChat/);
  await assert.rejects(resolve(dir, first.id), /Invalid private WeChat/);
  assert.equal(await readFile(join(queue, first.id + '.json'), 'utf8'), 'private');
});

test('symlink queues and corrupt resolution markers fail closed', async t => {
  const { dir, queue } = await fixture(t);
  await symlink(dir, queue);
  await assert.rejects(save(dir, [one]));
  await rm(queue);
  await save(dir, [one]);
  const [first] = await list(dir);
  await writeFile(join(queue, first.id + '.done'), '{}', { mode: 0o600 });
  await assert.rejects(list(dir));
  await assert.rejects(resolve(dir, first.id));
});

test('unbound or self-referencing peers leave private segment-local action pointers before checkpointing', async t => {
  const { actionPeerOrReview } = await import('./sync-personal-life.mjs');
  const { dir } = await fixture(t);
  const self = { type: 'Person', id: 'person-self' };
  const verified = { type: 'Person', id: 'peer' };
  const observations = new Map([['a', 'one\ntwo'], ['b', 'three\nfour']]);
  const row = { evidenceId: 'b', sourceNos: [3, 4] };
  const extraction = { review: [] };
  for (const kind of ['commitments', 'events']) {
    const resolvePeer = (peer, target) => actionPeerOrReview(kind, row, 'private-alias', (key, evidenceId) => {
      assert.equal(key, 'private-alias');
      assert.equal(evidenceId, 'b');
      return peer;
    }, self, observations, target);
    const count = extraction.review.length;
    assert.equal(resolvePeer(verified, extraction), verified);
    assert.equal(resolvePeer(undefined, null), undefined);
    assert.equal(extraction.review.length, count);
    for (const peer of [undefined, self]) {
      assert.equal(resolvePeer(peer, extraction), undefined);
      assert.deepEqual(extraction.review.at(-1), {
        kind, reason: 'unresolved_peer', origin: 'source', evidenceId: 'b', sourceNos: [1, 2],
      });
    }
  }
  assert.deepEqual(await save(dir, extraction.review), { added: 2, duplicates: 2 });
  const pending = await list(dir);
  assert.deepEqual(pending.map(item => item.kind).sort(), ['commitments', 'events']);
  assert.equal(JSON.stringify(pending).includes('private-alias'), false);
});
