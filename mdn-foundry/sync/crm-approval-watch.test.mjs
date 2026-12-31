import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { monitor, reconcile } from './crm-approval-watch.mjs';
import { confirmedMessageId, pushScenarioCards } from './feishu-approval-cards.mjs';

const now = Date.parse('2026-12-15T00:00:00Z');
const hour = 3600000;
const context = { owner: 'owner', reviewer: 'reviewer' };
const row = { id: 'run', scenario: 'review', owner: 'owner', reviewers: ['reviewer'],
  state: 'waiting-approval', updated: new Date(now), deadline: new Date(now + 24 * hour) };

test('首次缺回执、8 小时提醒、2 小时升级、过期复核，逐次幂等且已完成不再提醒', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-watch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const live = { ...row };
  const run = (hours, apply = true) => monitor({
    source: async () => ({ ...context, rows: [live] }), env: { MDN_COMPANY_HOME: dir },
    now: now + hours * hour, apply, sendLocal: due => calls.push([due[0].reason, due[0].assignedTo]),
  });
  assert.equal((await run(0, false)).newlyDue, 1);
  assert.deepEqual(calls, []);
  for (const n of [0, 16, 22]) {
    assert.equal((await run(n)).submitted, 1);
    assert.equal((await run(n)).submitted, 0);
  }
  live.state = 'expired';
  assert.equal((await run(24)).submitted, 1);
  assert.equal((await run(24)).submitted, 0);
  assert.deepEqual(calls, [['missing_card', 'reviewer'], ['remind_reviewer', 'reviewer'],
    ['escalate_owner', 'owner'], ['expired_review', 'owner']]);
  const file = join(dir, 'state/crm-approval-watch.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  live.state = 'completed';
  assert.equal((await run(25)).submitted, 0);
  const saved = JSON.parse(readFileSync(file, 'utf8')).records.run;
  assert.equal(saved.state, 'completed');
  assert.equal(Object.keys(saved.notices).length, 4);
});

test('批量、路由不匹配、无回执与已取消分开处理', () => {
  const rows = Array.from({ length: 48 }, (_, i) => ({ ...row, id: String(i), scenario: String(i), state: 'expired' }));
  const pushed = rows.map((r, i) => ({ scenarioId: r.scenario, messageId: i < 8 ? 'receipt' : null }));
  rows.push({ ...row, reviewers: ['other'] }, { ...row, id: 'discard', state: 'canceled' });
  const { snapshot, due } = reconcile({ ...context, rows }, { pushed }, { records: {} }, now);
  assert.deepEqual(snapshot.counts, { waiting: 1, expired7d: 48, expiredWithCard7d: 8, unmapped: 1, newlyDue: 48 });
  assert.ok(due.every(r => r.reason === 'expired_review'));
});

test('通知失败不标记成功，下次补发。损坏的源状态不能当作空队列', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-watch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const opts = { source: () => ({ ...context, rows: [row] }), env: { MDN_COMPANY_HOME: dir }, now, apply: true };
  await assert.rejects(monitor({ ...opts, sendLocal: () => { throw new Error('failed'); } }), /failed/);
  assert.equal((await monitor({ ...opts, sendLocal: () => {} })).submitted, 1);
  writeFileSync(join(dir, 'state/crm-approval-watch.json'), 'bad');
  await assert.rejects(monitor({ ...opts, sendLocal: () => {} }), SyntaxError);
});

test('卡片回执必须有成功状态和飞书原始 message_id', () => {
  assert.equal(confirmedMessageId('{"ok":true,"data":{"message_id":"m"}}'), 'm');
  for (const value of ['{}', '{"ok":false,"data":{"message_id":"m"}}', '{"ok":true,"data":{}}']) {
    assert.throws(() => confirmedMessageId(value));
  }
});

test('单条卡片超时不影响后续发送，缺回执保留人工核验，不盲重发', async () => {
  const reviews = ['first', 'second'].map(id => ({ id, name: id, revision: 1 }));
  let calls = 0;
  let persisted;
  const deps = {
    persist: state => { persisted = structuredClone(state); },
    send: async () => {
      if (!calls++) throw new Error('timeout');
      return '{"ok":true,"data":{"message_id":"sent"}}';
    },
  };
  const first = await pushScenarioCards(reviews, { pushed: {} }, false, deps);
  assert.deepEqual(first.errors, [{ id: 'first', reason: 'unconfirmed_check_manually' }]);
  assert.equal(first.sent[0].id, 'second');
  assert.ok(persisted.pushed['first:rev1'].attemptedAt);
  assert.equal(persisted.pushed['second:rev1'].messageId, 'sent');
  const next = await pushScenarioCards(reviews, persisted, false, deps);
  assert.equal(calls, 2);
  assert.equal(next.skipped[0].id, 'second');
  assert.deepEqual(next.errors, first.errors);
});

test('同会话发新卡时不撤下本轮无法核验的提案', async () => {
  const state = { pushed: {} };
  for (const id of ['missing', 'old']) {
    state.pushed[id + ':rev1'] = { scenarioId: id, messageId: 'om_' + id, sessionKey: 'intake:feishu:test' };
  }
  const patches = [];
  const result = await pushScenarioCards([{ id: 'next', revision: 1, name: '新提案', objects: [
    { type: 'CommunicationIntake', id: 'ci', properties: { channel: 'feishu', peerFingerprint: 'test' } },
  ] }], state, false, {
    unavailableReviewIds: ['missing'], persist: () => {},
    send: async () => '{"ok":true,"data":{"message_id":"om_new"}}',
    execFileImpl: async (_, args) => patches.push(JSON.parse(args[args.indexOf('--params') + 1]).message_id),
  });
  assert.deepEqual(patches, ['om_old']);
  assert.equal(state.pushed['missing:rev1'].retiredAt, undefined);
  assert.equal(result.sent[0].messageId, 'om_new');
});

test('internal approval pins only the reviewed WorkItem and cannot include a dispatch', async () => {
  const review = { id: 'test', name: '内部', snapshot: 'snapshot', revision: 6, objects: [
    {type:'WorkItem', id:'wi-crm-acceptance-example', properties:{sourceSystem:'internal_test',sourceId:'test',status:'done'}},
  ] };
  const state = {pushed:{}};
  const sent = [];
  const send = async card => { sent.push(JSON.stringify(card)); return '{"ok":true,"data":{"message_id":"om_test"}}'; };
  await pushScenarioCards([review],state,false,{send,persist:()=>{}});
  const entry = state.pushed['test:rev6'];
  assert.equal(entry.mode,'merge_only');
  assert.equal(entry.expectedWorkItemId,review.objects[0].id);
  assert.equal(entry.snapshot,review.snapshot);
  assert.match(sent[0],/approve_merge/);
  assert.doesNotMatch(sent[0],/approve_send|一步批准即发/);
  const unsafe = await pushScenarioCards([{...review,stagedDispatch:{id:'blocked'}}],{pushed:{}},false,{send,persist:()=>{}});
  assert.equal(unsafe.errors.length,1);
  assert.equal(sent.length,1);
});

test('待跟进独立于 Agent 完成，取消和过期仅提醒负责人一次，原流程在审时不重复通知', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'crm-outreach-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outreach = ['canceled', 'expired', 'failed', 'completed', 'waiting-approval', 'missing'].map((state, i) => ({
    threadId: 'thread-' + i, runId: state === 'missing' ? null : 'run-' + i,
    active: state === 'waiting-approval', state, hasDispatch: !i, dispatched: !i,
  }));
  const rows = [{ ...row, id: 'run-1', state: 'expired' }];
  const notices = [];
  const run = (days, apply = true) => monitor({
    source: () => ({ ...context, rows, outreach }), env: { MDN_COMPANY_HOME: dir },
    now: now + days * 24 * hour, apply, sendLocal: due => notices.push(due.map(r => r.reason)),
  });
  assert.equal((await run(0, false)).outreachReview, 5);
  assert.deepEqual(notices, []);
  assert.equal((await run(0)).submitted, 5);
  assert.deepEqual(notices, [['expired_review', ...Array(4).fill('outreach_review')]]);
  assert.equal((await run(0)).submitted, 0);
  assert.equal((await run(8)).submitted, 0);
  const queue = () => JSON.parse(readFileSync(join(dir, 'state/crm-approval-watch.json'))).outreach.items;
  assert.equal(queue().length, 6);
  assert.equal(queue()[0].dispatched, true);
  outreach[0] = { ...outreach[0], runId: 'new', state: 'waiting-approval', active: true };
  outreach.splice(1);
  assert.equal((await run(8)).submitted, 0);
  assert.equal(queue().length, 1);
  Object.assign(outreach[0], { state: 'expired', active: false });
  assert.equal((await run(9)).submitted, 1);
  assert.equal((await run(9)).submitted, 0);
});
