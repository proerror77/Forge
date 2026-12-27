import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractAuxPipelineInputs, extractBoundFeishuCompletions, verifyAuxSnapshot } from './extract-aux-pipeline-inputs.mjs';

const row = id => ({
  ref: { type: 'WorkItem', id },
  properties: { sourceSystem: 'feishu_task', status: 'todo', sourceId: '33333333-4444-4555-8666-000000000001' },
});

function options(page) {
  return {
    gatewayUrl: 'http://127.0.0.1:4780',
    dryRun: true,
    fetchImpl: async (_, { body, signal }) => ({
      ok: true,
      json: () => page(JSON.parse(body).query, signal),
    }),
    runCommand: () => assert.fail('must validate all bindings before calling Feishu'),
  };
}

test('short WorkItem pages still exclude duplicate GUIDs, with one scan budget', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const result = await extractBoundFeishuCompletions('test', options(({ cursor }, signal) => {
    assert.ok(signal instanceof AbortSignal);
    if (!cursor) return { items: [row('wi-a')], nextCursor: 'page-two' };
    assert.equal(cursor, 'page-two');
    return { items: [row('wi-b')] };
  }));
  assert.equal(result.scopedWorkItems, 0);
  assert.deepEqual(timeout.mock.calls.map(c => c.arguments[0]), [120_000, 35_000, 35_000]);
});

test('incomplete WorkItem scans cannot overwrite an existing completion snapshot', async t => {
  const outputDir = mkdtempSync(join(tmpdir(), 'workitem-read-'));
  t.after(() => rmSync(outputDir, { recursive: true, force: true }));
  const file = join(outputDir, 'feishu_task_completion_signals.csv');
  writeFileSync(file, 'previous');
  for (const page of [
    () => ({}),
    () => ({ items: [], nextCursor: 'more' }),
    () => ({ items: [row('wi-a')], hasMore: true }),
    () => ({ items: [row('wi-a')], nextCursor: 'repeat' }),
    ({ cursor }) => ({ items: [row('wi-a')], nextCursor: String(Number(cursor ?? 0) + 1) }),
    () => { throw new DOMException('WorkItem timeout', 'TimeoutError'); },
  ]) {
    await assert.rejects(extractBoundFeishuCompletions('test', {
      ...options(page), outputDir, dryRun: false,
    }), /WorkItem/);
    assert.equal(readFileSync(file, 'utf8'), 'previous');
  }
});

const taskResult = (guid, completed_at = '0', status) => ({
  ok: true, stdout: JSON.stringify({ ok: true, data: { task: { guid, completed_at, status } } }),
});
const taskRows = ['1', '2', '3'].map(n => {
  const item = row('wi-' + n);
  item.properties.sourceId = item.properties.sourceId.slice(0, -1) + n;
  return item;
});

test('回执核验在子进程超时后仅重读原任务，确认空快照须成功读回', async t => {
  const homeDir = mkdtempSync(join(tmpdir(), 'task-verify-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const previous = process.env.MDN_FEISHU_TASK_PILOT_WORK_ITEMS;
  process.env.MDN_FEISHU_TASK_PILOT_WORK_ITEMS = 'all_linked';
  t.after(() => {
    if (previous === undefined) delete process.env.MDN_FEISHU_TASK_PILOT_WORK_ITEMS;
    else process.env.MDN_FEISHU_TASK_PILOT_WORK_ITEMS = previous;
  });
  const guid = taskRows[0].properties.sourceId;
  const calls = [];
  const result = await verifyAuxSnapshot('tasks', {
    ...options(() => ({ items: [taskRows[0]] })), homeDir, token: 'test',
    runCommand: async (cmd, args, { timeout }) => {
      calls.push({ cmd, args, timeout });
      if (calls.length === 1) throw Object.assign(new Error('超时'), { killed: true, signal: 'SIGTERM', code: null });
      return taskResult(guid);
    },
  });
  assert.deepEqual(calls.map(c => c.timeout), [8000, 20000]);
  assert.equal(calls[1].cmd, calls[0].cmd);
  for (const { args } of calls) assert.deepEqual(args,
    ['task', 'tasks', 'get', '--as', 'user', '--params', JSON.stringify({ task_guid: guid }), '--format', 'json']);
  assert.equal(result.complete, true);
  assert.equal(result.confirmedEmpty, true);
  assert.equal(result.rows, 0);
});

test('每批最多两次额外读取，额度耗尽后拒绝签发部分任务回执', async () => {
  const timeouts = [];
  await assert.rejects(extractBoundFeishuCompletions('test', {
    ...options(() => ({ items: taskRows })), verifySnapshot: true,
    runCommand: async (_, args, { timeout }) => {
      timeouts.push(timeout);
      if (timeout === 8000) return { ok: false, code: 'ETIMEDOUT' };
      return taskResult(JSON.parse(args[args.indexOf('--params') + 1]).task_guid, '1796812345000');
    },
  }), /飞书待办采集不完整/);
  assert.deepEqual(timeouts, [8000, 20000, 8000, 20000, 8000]);
});

test('权限、异常输出和任务身份不符均不重试，重读失败也不接受部分结果', async () => {
  const guid = taskRows[0].properties.sourceId;
  const timeout = { ok: false, code: 'ETIMEDOUT' };
  for (const responses of [
    [{ ok: false, code: 'EACCES' }],
    [{ ok: false, code: 1, stderr: 'unauthorized' }],
    [{ ok: false, code: 'ETIMEDOUT', stdout: '{"ok":false}' }],
    [{ ok: false, code: 'ETIMEDOUT', stderr: 'permission denied' }],
    [{ ok: false, killed: true, signal: 'SIGTERM', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }],
    [{ ok: false, stderr: 'transient error' }],
    [{ ok: true, stdout: '{' }],
    [{ ok: true, stdout: '{"ok":false}' }],
    [taskResult(guid, ['123'])],
    [taskResult(guid, '0', ['done'])],
    [taskResult(taskRows[1].properties.sourceId)],
    [timeout, taskResult(taskRows[1].properties.sourceId)],
    [timeout, timeout],
  ]) {
    let calls = 0;
    await assert.rejects(extractBoundFeishuCompletions('test', {
      ...options(() => ({ items: [taskRows[0]] })), verifySnapshot: true,
      runCommand: async () => responses[calls++],
    }), /飞书待办采集不完整/);
    assert.equal(calls, responses.length);
  }
});

test('首次读取和超时重读均要求完成时间规范、状态一致，兼容未提供状态的响应', async () => {
  const guid = taskRows[0].properties.sourceId;
  for (const retry of [false, true]) {
    for (const [timestamp, status, expectedRows] of [
      ['0', 'done'], ['12', 'todo'], ['00'], ['012'], ['1 '], [' 0'], ['1\n'], ['12345678901234567'],
      ['0', null], ['1', 'unknown'], [Number.MAX_SAFE_INTEGER + 1],
      ['0', 'todo', 0], [0, undefined, 0], ['1', undefined, 1], [100, 'done', 1], ['9999999999999999', 'done', 1],
    ]) {
      let calls = 0;
      const read = extractBoundFeishuCompletions('test', {
        ...options(() => ({ items: [taskRows[0]] })), verifySnapshot: true,
        runCommand: async () => ++calls === 1 && retry
          ? { ok: false, code: 'ETIMEDOUT' } : taskResult(guid, timestamp, status),
      });
      if (expectedRows === undefined) await assert.rejects(read, /飞书待办采集不完整/);
      else assert.equal((await read).rows, expectedRows);
      assert.equal(calls, retry ? 2 : 1);
    }
  }
});

test('部分任务读回失败时保留原 CSV，即使强制触发也不调用管道', async t => {
  const outputDir = mkdtempSync(join(tmpdir(), 'task-partial-'));
  t.after(() => rmSync(outputDir, { recursive: true, force: true }));
  const file = join(outputDir, 'feishu_task_completion_signals.csv');
  writeFileSync(file, 'previous');
  const urls = [];
  let reads = 0;
  await assert.rejects(extractAuxPipelineInputs({
    homeDir: outputDir, outputDir, gatewayUrl: 'http://127.0.0.1:4780', token: 'test',
    inboundConfig: { mode: 'all_linked' }, forceTrigger: true, taskCompletionsOnly: true,
    fetchImpl: async url => {
      urls.push(url);
      return Response.json({ items: taskRows.slice(0, 2) });
    },
    runCommand: async () => ++reads === 1 ? taskResult(taskRows[0].properties.sourceId, '1796812345000')
      : { ok: false, code: 'ETIMEDOUT' },
  }), /飞书待办采集不完整/);
  assert.equal(reads, 3);
  assert.deepEqual(urls, ['http://127.0.0.1:4780/ontology/query']);
  assert.equal(readFileSync(file, 'utf8'), 'previous');
});

test('空白名单禁止以强制触发重播上一份快照', async t => {
  const homeDir = mkdtempSync(join(tmpdir(), 'task-allowlist-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const calls = [];
  const result = await extractAuxPipelineInputs({
    homeDir, gatewayUrl: 'http://127.0.0.1:4780', token: 'test', taskCompletionsOnly: true,
    inboundConfig: { mode: 'allowlist', workItems: [] }, forceTrigger: true,
    fetchImpl: async url => { calls.push(url); return Response.json({ items: [] }); },
    runCommand: async cmd => { calls.push(cmd); return { ok: false }; },
  });
  assert.deepEqual(calls, []);
  assert.equal(result.taskCompletionSignals, null);
  assert.equal(result.pipelineTrigger.status, 'no_change');
});

test('完整采集和复核共享个人隔离检查，失败或重复页均不得替换日程或强制触发', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aux-deny-')));
  const old = process.env.MDN_PERSONAL_HOME;
  process.env.MDN_PERSONAL_HOME = dir;
  t.after(() => {
    if (old === undefined) delete process.env.MDN_PERSONAL_HOME;
    else process.env.MDN_PERSONAL_HOME = old;
    rmSync(dir, { recursive: true, force: true });
  });
  const schedule = join(dir, 'schedule_events.csv');
  const tokens = join(dir, 'tokens.json');
  const valid = { ref: { type: 'Event', id: 'event-a' },
    properties: { id: 'event-a', eventKind: 'personal_booking', calendarSyncState: 'synced', externalCalendarEventId: 'cal-id' } };
  const event = { event_id: 'cal-id', summary: '普通会面', organizer_calendar_id: 'cal-a',
    start_time: { timestamp: '1798124400' }, end_time: { timestamp: '1798128000' } };
  const calls = [];
  const opts = pages => ({
    homeDir: dir, salesDir: dir, outputDir: dir, gatewayUrl: 'http://mock.invalid', token: 'company',
    inboundConfig: { mode: 'disabled' }, forceTrigger: true,
    fetchImpl: async (url, { body }) => {
      if (!url.endsWith('/ontology/query')) calls.push('trigger');
      if (JSON.parse(body).query?.type !== 'Event') return Response.json({ items: [] });
      if (!pages.length) throw new Error('sensitive downstream error');
      return Response.json(pages.shift());
    },
    runCommand: async (_, args) => {
      calls.push('cli');
      return { ok: true, stdout: JSON.stringify({ ok: true,
        data: { items: args[0] === 'calendar' ? [event] : [] } }) };
    },
  });
  writeFileSync(schedule, 'previous');
  const blocked = async pages => {
    for (const work of [extractAuxPipelineInputs, params => verifyAuxSnapshot('schedules', params)]) {
      await assert.rejects(work(opts([...pages])), { message: '个人日程隔离表核验失败' });
      assert.equal(readFileSync(schedule, 'utf8'), 'previous');
      assert.deepEqual(calls, []);
    }
  };
  await blocked([{ items: [] }]);
  writeFileSync(tokens, JSON.stringify({ tokens: { operator: { token: 'synthetic-personal-operator' } } }), { mode: 0o600 });
  for (const pages of [
    [], [{}], [{ items: [], hasMore: true }], [{ items: [], nextCursor: 'a' }],
    [{ items: [valid], nextCursor: 'a' }, { items: [valid] }],
    [{ items: [valid], nextCursor: 'a', hasMore: false }], [{ items: [], total: 1 }],
    [{ items: [valid, valid] }], [{ items: [null] }], [{ items: [{ ...valid, ref: { type: 'Wrong', id: 'event-a' } }] }],
    ...[{ id: 'other' }, { eventKind: undefined }, { eventKind: 'unknown' }, { externalCalendarEventId: null },
      { externalCalendarEventId: null, calendarProvider: null }, { calendarProvider: null },
      { externalCalendarEventId: null, calendarProvider: 'unknown', calendarSyncState: 'pending' },
      { externalCalendarEventId: null, calendarProvider: 'feishu_primary', calendarSyncState: 'synced' },
      { externalCalendarEventId: null, calendarSyncState: 'pending' }, { calendarProvider: 42 },
      { externalCalendarEventId: '' }, { externalCalendarEventId: undefined, calendarProvider: 'feishu_primary' }]
      .map(changes => [{ items: [{ ...valid, properties: { ...valid.properties, ...changes } }] }]),
  ]) await blocked(pages);
  chmodSync(tokens, 0o644);
  await blocked([{ items: [] }]);
  chmodSync(tokens, 0o600);
  const unlinked = { ref: { type: 'Event', id: 'event-b' }, properties: { id: 'event-b', eventKind: 'personal_activity', calendarSyncState: 'pending' } };
  const projected = ['pending', 'skipped', 'cancelled'].map(calendarSyncState => ({
    ref: { type: 'Event', id: calendarSyncState }, properties: { ...unlinked.properties, id: calendarSyncState,
      externalCalendarEventId: null, calendarProvider: null, calendarSyncState },
  }));
  const targets = ['feishu_primary', 'google_primary'].map((calendarProvider, i) => ({
    ref: { type: 'Event', id: calendarProvider }, properties: { ...unlinked.properties, id: calendarProvider,
      calendarProvider, ...(i ? {} : { externalCalendarEventId: null }) },
  }));
  const pages = [{ items: [unlinked, ...projected, ...targets], nextCursor: 'b' }, { items: [valid] }];
  const result = await extractAuxPipelineInputs({ ...opts([...pages]), triggerPipelines: false });
  assert.equal(result.files.schedule_events.rows, 0);
  assert.doesNotMatch(readFileSync(schedule, 'utf8'), /cal-id|普通会面/);
  const snapshot = await verifyAuxSnapshot('schedules', opts(pages));
  assert.equal(snapshot.coverage.excludedPersonal, 1);
  assert.equal(snapshot.csv, readFileSync(schedule, 'utf8'));
  const empty = await extractAuxPipelineInputs({ ...opts([{ items: [] }]), triggerPipelines: false });
  assert.equal(empty.files.schedule_events.rows, 1);
  assert.equal((await verifyAuxSnapshot('schedules', opts([{ items: [] }]))).csv, readFileSync(schedule, 'utf8'));
});
