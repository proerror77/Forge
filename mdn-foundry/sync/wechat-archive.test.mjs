import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { prepareBackfill } from './wechat-archive.mjs';

const now = Date.parse('2026-12-16T01:00:00Z');
const day = 86_400_000;
const key = 'wx:private-chat';
const iso = ms => new Date(ms).toISOString();
const row = (id, ts = now - 1000) => ({ id, occurredAt: iso(ts), text: 'private-' + id, direction: 'inbound' });

function setup(t) {
  const base = mkdtempSync(join(tmpdir(), 'wx-archive-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, 'state'), inbox = join(base, 'inbox'), snapshotPath = join(base, 'shared.json');
  const archive = join(dir, 'archive'), queue = join(dir, 'candidates.json');
  mkdirSync(inbox);
  const run = (params = {}) => prepareBackfill({ dir, inbox, snapshotPath, now, ...params });
  const snapshot = (messages, stale = false, generatedAtMs = now) => writeFileSync(snapshotPath, JSON.stringify({
    generatedAtMs, channelStatus: { wechat: 'ok' }, channelMeta: {
      wechat: { stale, checkedChatCount: 28, staleChatCount: stale ? 27 : 0, unknownShards: stale ? ['missing'] : [],
        ftsFailureCount: 0, warnings: ['private-warning'] },
    },
    channels: { wechat: [{ rawKey: key, peerName: 'private-display', messages }], gmail: ['private-gmail'] },
  }));
  const contents = () => JSON.parse(readFileSync(queue)).channels.wechat[0].messages.map(m => m.id);
  return { run, snapshot, contents, archive, inbox, queue, snapshotPath, base, dir };
}

test('rotation stores only real WeChat rows and is independent of capture metadata, order and previews', async t => {
  const { run, snapshot, archive, queue } = setup(t);
  const a = row('a'), b = row('b');
  snapshot([a, b, { ...row('summary'), fromSessionSummary: true }], false, now - 100);
  assert.equal((await run()).archiveCount, 1);
  snapshot([b, a], true);
  const result = await run();
  assert.equal(result.archiveCount, 1);
  assert.equal(result.coverage.staleChatCount, 27);
  assert.equal(result.coverage.unknownShardCount, 1);
  assert.equal(existsSync(queue), false);
  assert.doesNotMatch(JSON.stringify(result), /private-/);
  const file = join(archive, readdirSync(archive)[0]);
  assert.equal(statSync(archive).mode & 0o777, 0o700);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private-(warning|gmail|summary|display)/);
});

test('archive restores a regressed head, never rolling-window losses, and a repeat is a no-op', async t => {
  const { run, snapshot, contents, queue, snapshotPath } = setup(t);
  const old = row('old', now - 9000), base = row('base', now - 6000), late = row('late', now - 3000);
  snapshot([old, base, late], false, now - 2000);
  await run();
  snapshot([base], true);
  const original = readFileSync(snapshotPath);
  const result = await run({ run: true });
  assert.equal(result.historySourceCount, 1);
  assert.equal(result.candidates, 1);
  assert.equal(result.staged, 1);
  assert.equal(result.queuePath, queue);
  assert.deepEqual(contents(), ['late']);
  const bytes = readFileSync(queue);
  assert.equal((await run({ run: true })).status, 'no_change');
  assert.deepEqual(readFileSync(queue), bytes);
  assert.deepEqual(readFileSync(snapshotPath), original);
  snapshot([late], true);
  assert.equal((await run({ run: true })).sourceCount, 0);
});

test('a still open gap accepts independent historical exports with the requested lookback, even after head recovery', async t => {
  const { run, snapshot, contents, inbox, snapshotPath } = setup(t);
  snapshot([row('latest')]);
  const original = readFileSync(snapshotPath);
  const exported = [row('week', now - 6 * day), row('month', now - 29 * day), row('expired', now - 32 * day)];
  writeFileSync(join(inbox, 'rows.jsonl'), exported.map(msg => JSON.stringify({ rawKey: key, ...msg })).join('\n'));
  writeFileSync(join(inbox, 'rows.json'), JSON.stringify({ channels: { wechat: [{ rawKey: key, messages: exported }] } }));
  assert.equal((await run({ run: true })).status, 'healthy');
  const open = { run: true, activeGap: true };
  const first = await run(open);
  assert.equal(first.inboxSourceCount, 2);
  assert.equal(first.coverage.gap, false);
  assert.equal(first.candidates, 0);
  assert.equal((await run({ ...open, days: 7 })).staged, 1);
  assert.equal((await run({ ...open, days: 30 })).staged, 1);
  assert.deepEqual(contents(), ['month', 'week']);
  assert.deepEqual(readFileSync(snapshotPath), original);
});

test('age, bytes and count bounds remove only recognized archives', async t => {
  const { run, snapshot, archive } = setup(t);
  snapshot([row('a', now - 31 * day)], false, now - 31 * day);
  assert.equal((await run()).archiveCount, 1);
  const foreign = join(archive, 'unrelated.json');
  writeFileSync(foreign, 'untouched');
  snapshot([row('b')], false, now);
  assert.equal((await run({ now: now + day })).archiveCount, 1);
  snapshot([row('c')], false, now + day);
  const r = await run({ now: now + day, maxArchives: 1 });
  assert.equal(r.archiveCount, 1);
  assert.match(readFileSync(join(archive, readdirSync(archive).find(f => f.startsWith('wechat-'))), 'utf8'), /private-c/);
  snapshot([row('d')], false, now + 2 * day);
  assert.equal((await run({ now: now + 2 * day, maxBytes: r.archiveBytes })).archiveCount, 1);
  const oversized = await run({ now: now + 2 * day, maxBytes: 1 });
  assert.equal(oversized.archiveSkipped, true);
  assert.equal(oversized.archiveBytes, 0);
  assert.equal(readFileSync(foreign, 'utf8'), 'untouched');
});

test('missing, malformed or symlink inputs fail closed without exposing content', async t => {
  const { run, snapshot, archive, inbox, snapshotPath, queue, base } = setup(t);
  const offline = await run({ run: true });
  assert.equal(offline.status, 'waiting_snapshot');
  assert.equal(offline.coverage.gap, true);
  snapshot([row('real')], true);
  const link = join(inbox, 'private-file.json');
  symlinkSync(snapshotPath, link);
  await assert.rejects(run({ run: true }), error => !/private-|inbox/.test(error.message));
  await assert.rejects(run({ snapshotPath: link }));
  rmSync(link);
  writeFileSync(link, '{"private-malformed":');
  await assert.rejects(run({ run: true }), error => !/private-/.test(error.message));
  assert.equal(existsSync(queue), false);
  const bad = join(base, 'bad');
  symlinkSync(archive, bad);
  await assert.rejects(run({ dir: bad }));
  const impostor = join(archive, 'wechat-v1-' + 'a'.repeat(64) + '.json');
  writeFileSync(impostor, 'private-untouched', { mode: 0o600 });
  await assert.rejects(run({ maxBytes: 1 }));
  assert.equal(readFileSync(impostor, 'utf8'), 'private-untouched');
});

test('incident-specific queue excludes older events and cannot overwrite state', async t => {
  const { run, snapshot, dir, queue } = setup(t);
  snapshot([row('old', now - 5000), row('current')], false, now - 500);
  await run();
  snapshot([row('baseline', now - 9000)], true);
  const queuePath = join(dir, 'wx-gap-123-candidates.json');
  await run({ run: true, queuePath, sinceMs: now - 3000 });
  assert.deepEqual(JSON.parse(readFileSync(queuePath)).channels.wechat[0].messages.map(m => m.id), ['current']);
  assert.equal(existsSync(queue), false);
  await assert.rejects(run({ queuePath: join(dir, 'state.json') }));
});

test('only a matching full export with coverage of the outage can certify completeness', async t => {
  const { run, snapshot, inbox } = setup(t);
  snapshot([row('base', now - 5000)]);
  const { scopeHash } = await run();
  const file = join(inbox, 'full.json');
  const data = JSON.stringify({ channels: { wechat: [{ rawKey: key, messages: [row('base', now - 5000), row('a')] }] } });
  writeFileSync(file, data);
  const { createHash } = await import('node:crypto');
  const proof = { format: 'wechat-complete-v1', sha256: createHash('sha256').update(data).digest('hex'),
    from: iso(now - 6000), through: iso(now), messageCount: 2 };
  const options = { run: true, activeGap: true, expectedScopeHash: scopeHash, gapOpenedAt: iso(now - 2000) };
  assert.equal((await run(options)).completeCoverage, false);
  writeFileSync(file + '.coverage', JSON.stringify(proof));
  assert.equal((await run(options)).completeCoverage, false); // only one of 28 checked chats
  const doc = JSON.parse(readFileSync(join(inbox, '..', 'shared.json')));
  doc.channelMeta.wechat.checkedChatCount = 1;
  writeFileSync(join(inbox, '..', 'shared.json'), JSON.stringify(doc));
  const certified = await run(options);
  assert.equal(certified.completeCoverage, true);
  assert.equal(certified.queueCount, 2);
  assert.equal((await run({ ...options, gapOpenedAt: iso(now - 7000) })).completeCoverage, false);
  writeFileSync(file, data + ' ');
  assert.equal((await run(options)).completeCoverage, false);
});
