import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createReconcileClient, personalInteractionWriter, reconcileMessages } from './wechat-reconcile.mjs';
import { makePeerFingerprint } from './collect-comm-intake.mjs';

const now = Date.parse('2026-12-15T12:00:00+08:00');
const at = new Date(now - 86400000).toISOString();
const msg = (id, text = '测试消息', extra = {}) => ({ id, text, direction: 'inbound', occurredAt: at, ...extra });
const chat = (name, ...messages) => ({ channel: 'wechat', rawKey: 'wx:' + name, messages });
const claim = { channel: 'wechat', relationshipClass: 'internal' };
const intake = (name, extra = {}) => ({
  channel: 'wechat', peerFingerprint: makePeerFingerprint('wechat', 'wx:' + name),
  relationshipClass: 'existing_client', confirmationState: 'confirmed', ...extra,
});
const interaction = (sessionKey, extra = {}) => ({ channel: 'wechat', sessionKey, ...extra });

async function fixture(t, chats, claims = {}, snapshot = []) {
  const dir = await mkdtemp(join(tmpdir(), 'wechat-reconcile-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const queuePath = join(dir, 'queue.json'), snapshotPath = join(dir, 'snapshot.json');
  await writeFile(queuePath, JSON.stringify({ format: 'wechat-backfill-v1', channels: { wechat: chats } }));
  await writeFile(snapshotPath, JSON.stringify({ channels: { wechat: snapshot }, companyRoutedRawKeys: claims }));
  const db = { CommunicationIntake: [], Interaction: [], Evidence: [] }, writes = [];
  function mock(personal) {
    return {
      async queryAll(type, where) {
        assert.equal(personal, type === 'Interaction');
        return db[type].filter(row => Object.entries(where).every(([k, v]) => row[k] === v))
          .map(properties => ({ properties }));
      },
      async applyAction(action, requestId, input) {
        assert.equal(action, personal ? 'RecordInteraction' : 'RecordEvidence');
        writes.push({ action, requestId, input });
        if (personal) db.Interaction.push({ ...input, id: 'inter-' + input.dedupeKey });
        else db.Evidence.push({ ...input });
      },
    };
  }
  const client = { company: mock(false), personal: mock(true) };
  const overridesPath = join(dir, 'overrides.json');
  await writeFile(overridesPath, '{}');
  const run = options => reconcileMessages({ queuePath, snapshotPath, overridesPath, now, days: 3, client, ...options });
  return { client, db, writes, run, overridesPath };
}

test('conservative routing, redaction, dry run, idempotent readback and no overwrites', async t => {
  const { run, db, writes } = await fixture(t, [
    chat('biz', msg('1', '联络 13812345678'), msg('1', '联络 13812345678')),
    chat('old', msg('2')), chat('family', msg('3', 'a@example.com')),
  ], { 'wx:biz': claim });
  db.CommunicationIntake.push(intake('old'));
  db.Interaction.push(interaction('family'));
  assert.equal((await run()).planned, 3);
  assert.equal(writes.length, 0);
  const r = await run({ apply: true });
  assert.deepEqual([r.total, r.created, r.company, r.personal, r.verified, r.pending, r.duplicates], [3,3,2,1,3,0,1]);
  assert.ok(Object.values(r).every(Number.isInteger));
  assert.doesNotMatch(JSON.stringify(writes), /13812345678|a@example|wx:biz|wx:old/);
  assert.equal(db.Evidence[0].occurredAt, at);
  assert.equal(db.Interaction[1].occurredWindow.startAt, at);
  assert.equal(db.Interaction[1].accessScope, 'PRIVATE');
  const rerun = await run({ apply: true });
  assert.equal(rerun.created, 0);
  assert.equal(rerun.verified, 3);
  db.Interaction[1].summary = '人工修改';
  db.Evidence[0].notes = '编辑';
  assert.equal((await run({ apply: true })).conflicts, 2);
  assert.equal(writes.length, 3);
});

test('unknown, conflicting ownership, malformed and conflicting IDs remain pending', async t => {
  const { run, db, writes } = await fixture(t, [
    chat('unknown', msg('1')), chat('mixed', msg('2')), chat('maybe', msg('3')),
    chat('biz', msg('4', '甲'), msg('4', '乙'), msg('5', '预览', { fromSessionSummary: true }),
      msg(null), msg('summary'), msg('6', '变更'), msg('7', '过期', { occurredAt: new Date(now - 5 * 86400000).toISOString() })),
  ], { 'wx:biz': claim, 'wx:mixed': claim, 'wx:maybe': { ...claim, relationshipClass: 'ambiguous' } },
  [chat('biz', msg('6', '原文'))]);
  db.Interaction.push(interaction('mixed'));
  const r = await run({ apply: true });
  assert.deepEqual([r.pending, r.unknown, r.invalid, r.conflicts, r.expired], [8,1,3,4,1]);
  assert.equal(writes.length, 0);
});

test('existing intake and flattened personal transcript are independently recognized', async t => {
  const { run, db, writes } = await fixture(t, [chat('biz', msg('a')), chat('home', msg('b'))]);
  db.CommunicationIntake.push(intake('biz', { occurredAt: at, topicSummary: '上一条；测试消息' }));
  db.Interaction.push(interaction('home', { summary: '[2026-12-12T00:00:00Z] 家人: 你好 [' + at + '] 我: 测试消息' }));
  assert.equal((await run({ apply: true })).verified, 2);
  assert.equal(writes.length, 0);
});

test('neither failed cross-domain reads nor empty action readbacks count as success', async t => {
  const { run, client, writes } = await fixture(t, [chat('biz', msg('1'))], { 'wx:biz': claim });
  const original = client.personal.queryAll;
  client.personal.queryAll = async () => { throw new Error('offline'); };
  assert.equal((await run({ apply: true })).failed, 1);
  assert.equal(writes.length, 0);
  client.personal.queryAll = original;
  client.company.applyAction = async () => ({ ok: true });
  const result = await run({ apply: true });
  assert.deepEqual([result.failed, result.created, result.verified, result.pending], [1,0,0,1]);
});

test('the production writer rejects unrelated actions before opening either connection', async () => {
  const client = createReconcileClient();
  await assert.rejects(client.company.applyAction('IngestCommunicationIntake'), /forbidden/);
  await assert.rejects(client.personal.applyAction('RecordEvidence'), /forbidden/);
});

test('same body with competing IDs and confirmed ownership mismatch cannot create evidence', async t => {
  const { run, db, writes } = await fixture(t, [
    chat('biz', msg('a'), msg('b')), chat('wrong', msg('c')),
  ], { 'wx:biz': claim, 'wx:wrong': claim });
  db.CommunicationIntake.push(intake('wrong', { relationshipClass: 'personal' }));
  const r = await run({ apply: true });
  assert.deepEqual([r.conflicts, r.pending, writes.length], [3,3,0]);
});

test('missing queue is a no-op and window validation happens before any access', async () => {
  const absent = join(tmpdir(), 'wechat-reconcile-missing-' + process.pid, 'queue.json');
  const r = await reconcileMessages({ queuePath: absent, now, days: 30 });
  assert.equal(r.total, 0);
  await assert.rejects(reconcileMessages({ queuePath: absent, now, days: 365 }), /window/);
  await assert.rejects(reconcileMessages({ queuePath: absent, now, days: 16 }), /invalid_reconcile_window/);
  await assert.rejects(reconcileMessages({ queuePath: absent, now, days: 91 }), /invalid_reconcile_window/);
});

test('reconcileMessages accepts widened 31..90-day backfill windows (e.g. days=46) and reconciles 40d-old gaps', async t => {
  const msg40d = msg('m-40d', '40天前历史补齐', { occurredAt: new Date(now - 40 * 86400000).toISOString() });
  const msg50d = msg('m-50d', '50天前超窗消息', { occurredAt: new Date(now - 50 * 86400000).toISOString() });
  const { run, writes } = await fixture(t, [chat('biz', msg40d, msg50d)], { 'wx:biz': claim });
  const res = await run({ days: 46, apply: true });
  assert.equal(res.created, 1, '40d-old message inside 46d window MUST reconcile and create Evidence');
  assert.equal(res.verified, 1);
  assert.equal(res.expired, 1, '50d-old message outside 46d window MUST be marked expired');
  assert.equal(writes.length, 1);
});

test('owner scope supersedes stale claims, mixed chats only accept reviewed IDs with the right peer', async t => {
  const { run, db, writes, overridesPath } = await fixture(t, [
    chat('group@chatroom', msg('1')), chat('both', msg('1'), msg('2', '未审消息')), chat('other', msg('1')),
  ], { 'wx:group@chatroom': claim, 'wx:both': claim, 'wx:other': claim });
  db.CommunicationIntake.push(intake('group@chatroom'), intake('both'));
  const personalMessageHashes = [createHash('sha256').update(JSON.stringify(['wx:both', '1'])).digest('hex')];
  await writeFile(overridesPath, JSON.stringify({
    'wx:group@chatroom': { wechatScope: 'personal' },
    'wx:both': { wechatScope: 'mixed', personalMessageHashes },
    'wx:other': { wechatScope: 'mixed', personalMessageHashes },
  }));
  const result = await run({ apply: true });
  assert.deepEqual([result.personal, result.company, result.unknown, result.created], [2, 0, 2, 2]);
  assert.ok(writes.every(w => w.action === 'RecordInteraction' && w.input.accessScope === 'PRIVATE'));
  assert.equal((await run({ apply: true })).created, 0);
  assert.equal(writes.length, 2);
});

test('owner scope cannot duplicate company evidence, intake or an existing personal aggregate', async t => {
  const { run, db, writes, overridesPath } = await fixture(t, [
    chat('biz', msg('1')), chat('alias', msg('2')), chat('friend', msg('3')),
  ], { 'wx:biz': claim });
  assert.equal((await run({ apply: true })).company, 1);
  db.CommunicationIntake.push(intake('alias', { occurredAt: at, topicSummary: '旧内容；测试消息' }));
  db.Interaction.push(interaction('friend', { summary: '[' + at + '] 朋友：测试消息' }));
  await writeFile(overridesPath, JSON.stringify(Object.fromEntries(
    ['biz', 'alias', 'friend'].map(name => ['wx:' + name, { wechatScope: 'personal' }]))));
  const result = await run({ apply: true });
  assert.deepEqual([result.conflicts, result.personal, result.created, writes.length], [2, 1, 0, 1]);
});

test('an unreadable or malformed policy cannot fall back to a company claim', async t => {
  const { run, writes, overridesPath } = await fixture(t, [chat('biz', msg('1'))], { 'wx:biz': claim });
  for (const invalid of ['{', 'null', '[]', '{"wx:biz":{"wechatScope":"mixe"}}',
    '{"wx:biz":{"wechatScope":"mixed","personalMessageHashes":["*"]}}']) {
    await writeFile(overridesPath, invalid);
    await assert.rejects(run({ apply: true }), /override/);
  }
  await rm(overridesPath);
  await assert.rejects(run({ apply: true }), /override/);
  assert.equal(writes.length, 0);
});

test('personal import resolves once per run only on the personal client and keeps old writers compatible', async () => {
  const calls = [];
  const writer = { async applyAction(...args) { calls.push(args); } };
  let reads = 0;
  const record = personalInteractionWriter(writer, async personal => {
    assert.equal(personal, writer);
    reads++;
    return input => [{ type: 'Person', id: 'person-self' }, { type: 'Person', id: 'peer-' + input.sessionKey }];
  });
  const input = { sessionKey: 'a' };
  await record('one', input);
  await record('two', { sessionKey: 'b' });
  assert.equal(reads, 1);
  assert.equal(input.participantRefs, undefined);
  assert.deepEqual(calls.map(([, , row]) => row.participantRefs[1].id), ['peer-a', 'peer-b']);
  await personalInteractionWriter(writer, undefined)('three', input);
  assert.deepEqual(calls[2], ['RecordInteraction', 'three', input]);
  const fail = personalInteractionWriter(writer, async () => { throw new Error('incomplete'); });
  await assert.rejects(fail('four', input), /incomplete/);
  assert.equal(calls.length, 3);
});
