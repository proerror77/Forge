import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExtractedTaskGuard, buildPipelineIngestionRows, collectWeChatChannel } from './sync-personal-life.mjs';

const ts = '2026-12-16T09:10:00+08:00';
const line = `[${ts}] 我: 我会订机票回家，并且预约接送`;
const source = { id: 'e1', sourceRef: { sourceSystem: 'wechat', externalId: 'chat1' } };
const task = { evidenceId: 'e1', sourceTimestamp: ts, actionQuote: '订机票' };
const observations = new Map([['e1', line]]);
const title = '预订航班';
const plan = (guard, changes = {}, name = title, matter = 'm1', context = observations) =>
  guard({ ...task, ...changes }, name, matter, context);

test('same action is protected after success across one batch, rolling transcript IDs, and saved Task rows', () => {
  const guard = buildExtractedTaskGuard([], [source]);
  const first = plan(guard);
  assert.match(first.dedupeKey, /^tsk2-[a-f0-9]{24}-\d+-\d+-[a-f0-9]{24}$/);
  assert.equal(plan(guard).dedupeKey, first.dedupeKey, 'unapplied plans do not hide work');
  first.record();
  assert.equal(plan(guard, { actionQuote: '我会订机票回家，' }, '买飞机票').reason, 'duplicate_task');
  const rows = [{ properties: { title, dedupeKey: first.dedupeKey, status: 'todo' } }];
  const replay = buildExtractedTaskGuard(rows, [{ ...source, id: 'e2' }]);
  const changed = new Map([['e2', line + '\n[2026-12-16T14:00] 他: 谢谢']]);
  assert.equal(plan(replay, { evidenceId: 'e2' }, '预订机票', null, changed).reason, 'duplicate_task');
});

test('same matter and same day re-mention is skipped, distinct actions and source days survive despite inferred deadline drift', () => {
  const guard = buildExtractedTaskGuard([], [source]);
  const first = plan(guard);
  first.record();
  const another = time => plan(guard, { sourceTimestamp: time }, title, 'm1',
    new Map([['e1', line.replace(ts, time)]]));
  assert.equal(another(ts.replace('09:', '10:')).reason, 'duplicate_task');
  assert.ok(another(ts.replace('12-16', '12-17')).dedupeKey);
  assert.ok(plan(guard, { actionQuote: '预约接送' }).dedupeKey);
  assert.equal(plan(guard, { dueAt: '2026-12-18T09:00:00+08:00' }).reason, 'duplicate_task');
  assert.equal(plan(guard, { dueAt: '2026-12-19T01:00:00Z' }).reason, 'duplicate_task');
});

test('missing, quarantined, cross-batch, ambiguous and fabricated quotes cannot plan tasks', () => {
  const guard = buildExtractedTaskGuard([], [source]);
  for (const change of [{ evidenceId: null }, { sourceTimestamp: 'wrong' }, { actionQuote: '我: 我会' },
    { actionQuote: '我' }, { actionQuote: '我会' }, { actionQuote: '换车票' }, { actionQuote: '' }, { actionQuote: '，' }, { dueAt: 'unknown' }]) {
    assert.equal(plan(guard, change).reason, 'missing_evidence');
  }
  assert.equal(plan(buildExtractedTaskGuard([], [])).reason, 'missing_evidence');
  assert.equal(plan(guard, {}, title, null, new Map()).reason, 'missing_evidence');
  assert.equal(plan(guard, {}, title, null, new Map([['e1', line + '\n' + line]])).reason, 'missing_evidence');
  const feishu = { id: 'e1', sourceRef: { sourceSystem: 'feishu_task', externalId: 'task1' } };
  assert.equal(plan(buildExtractedTaskGuard([], [feishu])).reason, 'missing_evidence');
});

test('legacy tasks retain normalized title and date protection without rewriting existing rows', () => {
  const old = { title: '预订 航班', sourceChannel: 'wechat', status: 'todo', dedupeKey: 'tsk-legacy' };
  const guard = buildExtractedTaskGuard([old], [source]);
  assert.equal(plan(guard).reason, 'duplicate_task');
  assert.ok(plan(guard, { dueAt: '2026-12-21' }).dedupeKey);
  assert.equal(old.dedupeKey, 'tsk-legacy');
});

test('shared snapshot keeps newest complete messages in both extraction and persisted excerpts', async () => {
  const nowMs = Date.parse(ts);
  const messages = Array.from({ length: 20 }, (_, i) => ({
    text: i === 19 ? '最新有效消息' : '旧'.repeat(220),
    occurredAt: new Date(nowMs - (19 - i) * 1000).toISOString(),
  }));
  const wechat = await collectWeChatChannel(3, 20, 20, {
    sharedOnly: true, nowMs,
    readSnapshot: () => ({
      channelStatus: { wechat: 'partial' },
      channels: { wechat: [{ rawSourceRef: 'chat1', peerName: '朋友', messages }] },
    }),
  });
  const raw = wechat.threads[0].transcript;
  assert.ok(raw.length <= 2600);
  assert.match(raw, /最新有效消息$/);
  assert.ok(raw.split('\n').every(l => l.startsWith('[')));
  const rows = buildPipelineIngestionRows({ wechat, feishu: {}, gmail: {}, aiSessions: {}, observedAt: ts });
  for (const text of [rows.interactions[0].summary, rows.evidences[0].excerpt]) {
    assert.ok(text.length <= 1800);
    assert.match(text, /^\[.*最新有效消息$/);
  }
});

test('Gmail thread format is accepted and the same quote on two explicit dates stays independent', () => {
  const gmail = { id: 'e1', sourceRef: { sourceSystem: 'gmail', externalId: 'thread1' } };
  const guard = buildExtractedTaskGuard([], [gmail]);
  const sourceTimestamp = '2026-12-16T17:00';
  const gmailText = new Map([['e1', `[${sourceTimestamp}] Example: 订位 — 周三去取票，周五去取票`]]);
  const fromMail = actionQuote => plan(guard, { sourceTimestamp, actionQuote }, '取票', 'm1', gmailText);
  assert.equal(fromMail('去取票').reason, 'missing_evidence');
  const first = fromMail('周三去取票');
  assert.equal(first.channel, 'gmail');
  first.record();
  assert.ok(fromMail('周五去取票').dedupeKey);
});

test('pre-migration rewrites are flagged only for older evidence with corroborating details', () => {
  const old = { title: '联系 River 确认会议地点', description: '周末见面时间待定',
    sourceChannel: 'wechat', recordedAt: '2026-12-16T11:00:00+08:00', dueAt: '2026-12-19' };
  const guard = buildExtractedTaskGuard([old], [source]);
  const candidate = { dueAt: '2026-12-20', description: '周末见面时间再确定' };
  const rewritten = '与 River 协调时间';
  assert.equal(plan(guard, candidate, rewritten).reason, 'possible_duplicate');
  assert.ok(plan(guard, { description: '去买车票' }, '给 River 买票').dedupeKey);
  const later = ts.replace('12-16', '12-17');
  assert.ok(plan(guard, { ...candidate, sourceTimestamp: later }, rewritten, 'm1',
    new Map([['e1', line.replace(ts, later)]])).dedupeKey);
});

test('shifted quotes overlap on the action across runs, including older keys without aliases', () => {
  const transcript = new Map([['e1', `[${ts}] 我: 我会去预约牙医检查，并安排接送`]]);
  const guard = buildExtractedTaskGuard([], [source]);
  const first = plan(guard, { actionQuote: '去预约牙医' }, '预约牙医', null, transcript);
  const oldKey = first.dedupeKey.split('-').slice(0, 4).join('-');
  const replay = buildExtractedTaskGuard([{ dedupeKey: oldKey }], [source]);
  assert.equal(plan(replay, { actionQuote: '预约牙医检查' }, '牙科预约', null, transcript).reason, 'duplicate_task');
  assert.ok(plan(replay, { actionQuote: '安排接送' }, '安排接送', null, transcript).dedupeKey);
});

test('without a matter, a later confirmation uses the same chat, day and action or title plus deadline', () => {
  const guard = buildExtractedTaskGuard([], [source]);
  const dueAt = '2026-12-18T12:00:00+08:00';
  const first = plan(guard, { dueAt }, title, null);
  first.record();
  assert.ok(first.dedupeKey.length <= 110);
  const replay = buildExtractedTaskGuard([{ properties: { dedupeKey: first.dedupeKey } }], [source]);
  const later = ts.replace('09:10', '09:15');
  function repeat(check, time, actionQuote, name, due = dueAt) {
    return plan(check, { sourceTimestamp: time, dueAt: due, actionQuote }, name, null,
      new Map([['e1', `[${time}] 我: 好的，我确认会${actionQuote}`]]));
  }
  for (const check of [guard, replay]) {
    assert.equal(repeat(check, later, '订机票', '买票').reason, 'duplicate_task');
    assert.equal(repeat(check, later, '订好机票', title).reason, 'duplicate_task');
    assert.ok(repeat(check, later, '订机票', title, '2026-12-22').dedupeKey);
    assert.ok(repeat(check, later.replace('12-16', '12-17'), '订机票', title).dedupeKey);
    assert.ok(repeat(check, later, '安排接送', '约接送').dedupeKey);
    assert.ok(plan(check, { actionQuote: '预约接送', dueAt }, title, null).dedupeKey);
  }
  const other = buildExtractedTaskGuard([{ dedupeKey: first.dedupeKey }], [
    { ...source, sourceRef: { ...source.sourceRef, externalId: 'chat2' } },
  ]);
  assert.ok(repeat(other, later, '订机票', title).dedupeKey);
});
