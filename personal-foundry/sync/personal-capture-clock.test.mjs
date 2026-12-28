import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPipelineIngestionRows, preparePersonalSync } from './sync-personal-life.mjs';
import { ingestViaPipeline, PERSONAL_STREAM_PIPELINES, personalRowsCsv } from './personal-pipeline-ingest.mjs';

const prior = '2025-02-01T08:00:00+08:00';
const current = '2025-02-01T08:15:00+08:00';
const release = 'a'.repeat(64);
const digest = text => createHash('sha256').update(text).digest('hex');
const scope = { owner: 'owner', ontology: 'PersonalLife' };

function produce(observedAt) {
  return buildPipelineIngestionRows({
    observedAt, wechat: {}, aiSessions: { sessions: [{
      sessionKey: 'session', harness: 'example', userPromptsDigest: '陪家人去花园',
      startAt: '2025-01-25T08:01:00Z', endAt: '2025-01-25T08:10:00Z',
    }] },
    feishu: {
      calendarEvents: [{ eventId: 'one', summary: '散步', startAt: prior, endAt: current, description: '公园' }],
      openTasks: [{ taskId: 'two', summary: '买花', dueAt: current }],
    },
  });
}

function fixture(t, key = 'evidences') {
  const home = mkdtempSync(join(tmpdir(), 'clock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const spec = PERSONAL_STREAM_PIPELINES[key];
  const pipeline = { ...scope, id: 'pipe', name: spec.pipelineName, targetDatasource: spec.datasource,
    version: spec.version, definition: { primaryInput: spec.alias, inputs: [{ alias: spec.alias, connectionName: spec.connectionName }] } };
  const path = join(home, 'pipeline-inputs', spec.file);
  const rows = produce(current)[key];
  const old = produce(prior)[key];
  const clock = '2025-02-01T00:02:01.251Z';
  const at = '2025-02-01T00:03:00.000Z';
  const snapshot = { ...scope, id: 'old', connectionId: 'connection', connectionName: spec.connectionName,
    completeInput: true, schema: { format: 'csv' }, rowCount: old.length, snapshotDigest: digest(personalRowsCsv(old)),
    createdBy: 'author', createdAt: '2025-02-01T00:02:01.000Z', observedAt: clock, duplicate: false };
  const build = { ...scope, id: 'previous', pipelineId: pipeline.id, release, state: 'succeeded', mode: 'full',
    parentBuildId: null, inputSnapshotIds: [snapshot.id], inputRows: old.length, emittedRows: old.length,
    quarantinedRows: 0, droppedRows: 0, mergedRows: 0, indexTxIds: ['previous-tx'], startedBy: snapshot.createdBy,
    startedAt: at, finishedAt: at, visibility: { state: 'applied', appliedAt: at } };
  const preview = { snapshot, rows: old.map(({ id, dedupeKey, updatedAt }, i) =>
    ({ id, dedupeKey, updatedAt, row_json: JSON.stringify(old[i]) })) };
  const earlier = { ...build, id: 'earlier', startedAt: '2025-02-01T00:01:00.000Z',
    inputSnapshotIds: ['earlier-snapshot'], indexTxIds: ['earlier-tx'] };
  const calls = [], downstream = [];
  const f = { rows, old, snapshot, build, preview, pipeline, calls, downstream, path, release,
    list: [build, earlier], oldStatus: {}, newStatus: {}, readback: {}, captured: {}, result: {} };
  const client = {
    async call(path) {
      assert.equal(path, '/health');
      return { status: 200, data: { status: 'ok', ontologyRelease: f.release } };
    },
    async service(name, input) {
      calls.push(name);
      if (name === 'list_pipelines') return { items: [pipeline] };
      if (name === 'list_pipeline_builds') {
        assert.deepEqual(input, { pipelineId: pipeline.id, limit: 2 });
        return { items: structuredClone(f.list) };
      }
      if (name === 'preview_input_snapshot') {
        assert.deepEqual(input, { snapshotId: 'old', limit: 200 });
        if (f.expired) throw Error('retention');
        f.duringPreview?.();
        return structuredClone(preview);
      }
      if (name === 'capture_input_snapshot') {
        f.capture = input;
        const csv = readFileSync(path, 'utf8');
        f.newSnapshot = { ...snapshot, ...scope, id: 'fresh', connectionName: spec.connectionName,
          schema: { format: 'csv' }, completeInput: true, rowCount: csv.trimEnd().split('\n').length - 1,
          observedAt: input.observedAt ?? new Date().toISOString(), createdAt: new Date().toISOString(),
          snapshotDigest: digest(csv), ...f.captured };
        if (f.roundCreated) f.newSnapshot.createdAt = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
        return f.newSnapshot;
      }
      if (name === 'run_pipeline') {
        assert.deepEqual(input, { pipelineId: pipeline.id, mode: 'full', reuseScheduledBuild: true,
          inputSnapshots: { [spec.alias]: 'fresh' } });
        const snap = f.newSnapshot;
        if (f.reuse) return { ...build, reusedInput: {
          sourceSnapshotId: snapshot.id, requestedSnapshotId: snap.id,
          connectionId: snapshot.connectionId, snapshotDigest: snapshot.snapshotDigest,
        } };
        f.next = { ...build, ...scope, id: 'next', release, mode: 'full', state: 'succeeded', pipelineId: pipeline.id,
          inputSnapshotIds: [snap.id], inputRows: snap.rowCount, emittedRows: snap.rowCount, mergedRows: 0,
          droppedRows: 0, quarantinedRows: 0, indexTxIds: ['new-tx'], visibility: { state: 'applied', appliedAt: at },
          ...f.result };
        return f.next;
      }
      if (name === 'index_status') return { id: input.id, source: spec.datasource, release, state: 'applied',
        offset: '4', applied_offset: '4', appliedAt: at, ...(input.id === 'previous-tx' ? f.oldStatus : f.newStatus) };
      if (name === 'get_pipeline_build') return input.buildId === 'previous'
        ? structuredClone({ ...build, ...f.readback }) : structuredClone(f.next);
      assert.fail(name);
    },
    async queryAll(name) { downstream.push(name); return []; },
    async evaluateFunction(name) { downstream.push(name); return []; },
  };
  f.run = async (context = { observedAt: current }) => {
    const { pipelineIngestion } = await preparePersonalSync({
      client, companyCtx: { orgNames: [] }, opts: { personalHomeDir: home, apply: true },
      pipelineRows: { contactIdentities: [], interactions: [], evidences: [], [key]: rows }, ...context,
    });
    return pipelineIngestion?.[key];
  };
  f.direct = opts => ingestViaPipeline(client.service, key, rows, { inputDir: join(home, 'pipeline-inputs'), ...opts });
  return f;
}

test('三条流只保留已落账的相同业务行，真实快照、原构建和本次采集可逐一核对', async t => {
  for (const key of ['contactIdentities', 'interactions', 'evidences']) {
    const f = fixture(t, key);
    const original = structuredClone(f.rows);
    f.reuse = true;
    const start = Date.now();
    const receipt = await f.run();
    assert.equal(readFileSync(f.path, 'utf8'), personalRowsCsv(f.old));
    assert.equal(receipt.reusedClockRows, f.old.length);
    assert.equal(receipt.snapshotId, 'fresh');
    assert.equal(receipt.buildId, 'previous');
    assert.equal(receipt.sourceSnapshotId, 'old');
    assert.equal(receipt.collectedAt, current);
    assert.equal(receipt.snapshotObservedAt, f.newSnapshot.observedAt);
    assert.equal(receipt.snapshotCreatedAt, f.newSnapshot.createdAt);
    assert.ok(Date.parse(receipt.snapshotObservedAt) >= start);
    assert.deepEqual(f.rows, original);
    assert.equal(f.calls.filter(name => name === 'capture_input_snapshot').length, 1);
    assert.equal(f.calls.filter(name => name === 'run_pipeline').length, 1);
    assert.deepEqual(f.calls.slice(-2), ['index_status', 'get_pipeline_build']);
    assert.ok(f.downstream.length > 0);
    assert.doesNotMatch(JSON.stringify(receipt), /花园|公园|散步/);
  }
});

test('重排对象字段和行序后保留原 CSV 字节，业务变化只影响对应行', async t => {
  const shuffled = fixture(t);
  shuffled.rows[0] = Object.fromEntries(Object.entries(shuffled.rows[0]).reverse());
  shuffled.rows.reverse();
  await shuffled.run();
  assert.equal(readFileSync(shuffled.path, 'utf8'), personalRowsCsv(shuffled.old));
  for (const [i, patch] of [
    [0, { observedAt: current }], [0, { excerptHash: 'new' }], [1, { excerpt: '更新' }],
    [1, { accessScope: 'SHARED' }], [1, { startAt: current }], [2, { status: 'inactive' }],
    [2, { dedupeKey: 'new-id' }], [2, { dueAt: current }],
  ]) {
    const f = fixture(t);
    Object.assign(f.rows[i], patch);
    const receipt = await f.run();
    assert.equal(receipt.reusedClockRows, 2);
    const expected = f.old.slice();
    expected[i] = f.rows[i];
    assert.equal(readFileSync(f.path, 'utf8'), personalRowsCsv(expected));
  }
});

test('缺少落账证明、最新批次不明确、跨版本或旧快照有误时按本次采集重新提交', async t => {
  for (const change of [
    f => { f.list = []; },
    f => { f.list = [{ ...f.build, state: 'running', id: 'pending', startedAt: '2025-02-01T00:03:01Z' }, f.build]; },
    f => { f.list[1] = { ...f.build, id: 'tie' }; },
    f => { f.duringPreview = () => { f.list[0] = { ...f.build, id: 'concurrent' }; }; },
    f => { f.release = 'b'.repeat(64); },
    f => { f.release = release.slice(0, 8); },
    f => { f.build.mode = 'incremental'; },
    f => { f.build.quarantinedRows = 1; f.build.emittedRows--; },
    f => { f.build.visibility.state = 'partial'; },
    f => { f.readback.release = 'c'.repeat(64); },
    f => { f.oldStatus.state = 'pending'; },
    f => { f.oldStatus.applied_offset = '3'; },
    f => { f.build.indexTxIds = []; },
    f => { f.snapshot.owner = 'other'; },
    f => { f.snapshot.connectionName = 'other'; },
    f => { f.snapshot.completeInput = false; },
    f => { f.expired = true; },
    f => { f.preview.rows.pop(); },
    f => { f.preview.rows[0].id = 'other'; },
    f => { f.preview.rows[0].dedupeKey = 'other'; },
    f => { f.snapshot.snapshotDigest = '0'.repeat(64); },
    f => { f.preview.rows[0].updatedAt = current; },
    f => { f.rows[1].dedupeKey = f.rows[0].dedupeKey; },
  ]) {
    const f = fixture(t);
    change(f);
    const receipt = await f.run();
    assert.equal(receipt.reusedClockRows, 0, String(change));
    assert.equal(readFileSync(f.path, 'utf8'), personalRowsCsv(f.rows), String(change));
    assert.equal(f.calls.filter(c => c === 'run_pipeline').length, 1);
  }
});

for (const phase of ['首次读取', '提交前复核']) {
  test(phase + '必须看见两条严格有序的不同构建，单条结果可能过滤了更新记录', async t => {
    for (const change of [
      f => { f.list.pop(); },
      f => { f.list[1].startedAt = f.build.startedAt; },
      f => { f.list[1].startedAt = '2025-02-01T00:04:00Z'; },
      f => { f.list[1].id = f.build.id; },
      f => { f.list[1].id = ''; },
      f => { f.list[1].owner = 'elsewhere'; },
      f => { f.list[1].pipelineId = 'elsewhere'; },
      ...(phase === '提交前复核' ? [f => { f.list[1].id = 'different'; }] : []),
    ]) {
      const f = fixture(t);
      if (phase === '首次读取') change(f);
      else f.duringPreview = () => change(f);
      const result = await f.run();
      assert.equal(result.reusedClockRows, 0, String(change));
      assert.equal(readFileSync(f.path, 'utf8'), personalRowsCsv(f.rows));
      assert.equal(f.calls.filter(name => name === 'list_pipeline_builds').length, phase === '首次读取' ? 1 : 2);
      assert.equal(f.calls.filter(name => name === 'run_pipeline').length, 1);
      assert.deepEqual(f.calls.slice(-4), ['capture_input_snapshot', 'run_pipeline', 'index_status', 'get_pipeline_build']);
      assert.deepEqual(f.downstream, ['Matter', 'MatchActiveEventsAndCommitments', 'ListPeopleAndRelationships', 'Task']);
    }
  });
}

test('预览、未传本次采集上下文及旧调用不启用沿用机制', async t => {
  for (const invoke of [f => f.run({}), f => f.direct({})]) {
    const f = fixture(t);
    const receipt = await invoke(f);
    assert.equal(Object.hasOwn(receipt, 'reusedClockRows'), false);
    assert.ok(!f.calls.includes('list_pipeline_builds'));
    assert.equal(readFileSync(f.path, 'utf8'), personalRowsCsv(f.rows));
  }
  const preview = fixture(t);
  assert.equal(await preview.run({ opts: { apply: false } }), undefined);
  assert.deepEqual(preview.calls, []);
});

function replacePrior(f, rows) {
  f.preview.rows = rows.map(row => ({ id: row.id, dedupeKey: row.dedupeKey, updatedAt: row.updatedAt,
    row_json: JSON.stringify(row) }));
  f.snapshot.snapshotDigest = digest(personalRowsCsv(rows));
  f.snapshot.rowCount = f.build.inputRows = f.build.emittedRows = rows.length;
}

test('真业务时刻碰巧等于采集时刻也不折叠，日程任务的缺失字段和不一致时钟不能借用', async t => {
  for (const [i, change] of [
    [0, (old, next) => { old.observedAt = prior; next.observedAt = current; }],
    [0, (old, next) => { old.sourceRef.sourceSystem = next.sourceRef.sourceSystem = 'feishu_task';
      old.observedAt = prior; next.observedAt = current; }],
    [1, old => { old.observedAt = '2025-01-25T08:00:00Z'; }],
    [1, old => { delete old.sourceRef.capturedAt; }],
    [1, old => { old.sourceRef.externalId = 'other'; }],
    [1, old => { old.updatedAt = '2025-02-01T08:00:01+08:00'; }],
    [1, old => { delete old.status; }],
    [2, (_, next) => { delete next.observedAt; }],
    [2, (_, next) => { next.sourceRef.capturedAt = prior; }],
    [2, (_, next) => { next.recordedAt = next.updatedAt = '2025-02-01T08:14:59+08:00'; }],
    ...['2025-01-32T08:00:00+08:00', '2025-01-01T00:00:00', '2025-01-01T00:00:00+08:80',
      '2025-02-01T08:12:00+08:00', '2099-06-01T08:00:00+08:00'].map(at => [1, old => {
      old.recordedAt = old.updatedAt = old.observedAt = old.sourceRef.capturedAt = at;
    }]),
  ]) {
    const f = fixture(t);
    change(f.old[i], f.rows[i]);
    replacePrior(f, f.old);
    const receipt = await f.run();
    assert.equal(receipt.reusedClockRows, 2, String(change));
    const expected = [...f.old];
    expected[i] = f.rows[i];
    assert.equal(readFileSync(f.path, 'utf8'), personalRowsCsv(expected));
  }
  const interaction = fixture(t, 'interactions');
  interaction.rows[0].occurredWindow.endAt = current;
  assert.equal((await interaction.run()).reusedClockRows, 0);
});

test('隔离边界先于旧行复用，删除及新增不会改变其余输入或恢复被删记录', async t => {
  const f = fixture(t);
  const removed = f.rows.pop();
  const excluded = f.rows[0];
  excluded.title = '【BOSS 投递】已停：Chrome 手动过验证 + 面板点确认恢复';
  const added = { ...removed, id: 'another', dedupeKey: 'another' };
  f.rows.push(added);
  const receipt = await f.run();
  assert.deepEqual(receipt.excludedIds, [excluded.id]);
  assert.equal(receipt.reusedClockRows, 1);
  assert.equal(readFileSync(f.path, 'utf8'), personalRowsCsv([f.old[1], added]));
  const empty = fixture(t);
  empty.rows.splice(0, empty.rows.length, excluded);
  assert.equal((await empty.run()).state, 'skipped_empty');
  assert.deepEqual(empty.calls, []);
});

test('拒绝多输入、重复旧键、非最新投影和超限历史，故障不阻断本次完整提交', async t => {
  for (const change of [
    f => { f.pipeline.definition.inputs.push(f.pipeline.definition.inputs[0]); },
    f => { f.snapshot.connectionId = ''; },
    f => { f.build.startedBy = 'other'; },
    f => { f.build.parentBuildId = 'parent'; },
    f => { f.readback.visibility = { state: 'superseded' }; },
    f => { f.build.inputSnapshotIds.push('another'); },
    f => { f.build.indexTxIds.push('another'); },
    f => { f.build.startedAt = '2099-01-01T09:00:00Z'; },
    f => { f.preview.rows[0].extra = 'ambiguous'; },
    f => { f.preview.rows[2].row_json = '{'; },
    f => { f.old[1].dedupeKey = f.old[0].dedupeKey; replacePrior(f, f.old); },
    f => { f.old[1].id = f.old[0].id; replacePrior(f, f.old); },
    f => { f.build.inputRows = f.build.emittedRows = 201; },
    f => { f.build.inputRows = f.build.emittedRows = 3; f.snapshot.rowCount = 201; },
  ]) {
    const f = fixture(t);
    change(f);
    assert.equal((await f.run()).reusedClockRows, 0, String(change));
    assert.equal(readFileSync(f.path, 'utf8'), personalRowsCsv(f.rows));
    assert.deepEqual(f.downstream, ['Matter', 'MatchActiveEventsAndCommitments', 'ListPeopleAndRelationships', 'Task']);
  }
});

test('200 行只读一页，不逐行请求，201 行按本次原值处理', async t => {
  for (const count of [200, 201]) {
    const f = fixture(t, 'interactions');
    const many = row => Array.from({ length: count }, (_, i) => ({ ...row, id: 'item-' + i, dedupeKey: 'key-' + i }));
    f.rows.splice(0, 1, ...many(f.rows[0]));
    replacePrior(f, many(f.old[0]));
    const receipt = await f.run();
    assert.equal(receipt.reusedClockRows, count === 200 ? 200 : 0);
    assert.equal(f.calls.filter(c => c === 'preview_input_snapshot').length, count === 200 ? 1 : 0);
    assert.ok(f.calls.length <= 10);
  }
});

test('新提交捕获时钟、内容、身份、版本或索引回执不符即停止，不能重跑或读取下游', async t => {
  for (const change of [
    f => { f.captured.id = 'old'; },
    f => { f.captured.observedAt = prior; },
    f => { f.captured.createdAt = 'invalid'; },
    f => { f.captured.createdAt = prior; },
    f => { f.captured.createdAt = '2099-06-01T08:00:00+08:00'; },
    f => { f.captured.duplicate = true; },
    f => { f.captured.connectionId = 'other'; },
    f => { f.captured.createdBy = 'other'; },
    f => { f.captured.snapshotDigest = digest(personalRowsCsv(f.rows)); },
    f => { f.result.release = 'b'.repeat(64); },
    f => { f.result.startedBy = 'other'; },
    f => { f.newStatus.applied_offset = '1'; },
    f => { f.result.visibility = { state: 'waiting' }; },
  ]) {
    const f = fixture(t);
    change(f);
    await assert.rejects(f.run(), /采集|快照|构建|索引|投影/);
    assert.deepEqual(f.downstream, []);
    assert.equal(f.calls.filter(c => c === 'capture_input_snapshot').length, 1);
    assert.ok(f.calls.filter(c => c === 'run_pipeline').length <= 1);
  }
});

test('数据库回报截到秒且调度晚于采集，仍沿用记录时间', async t => {
  const f = fixture(t);
  f.roundCreated = true;
  assert.equal((await f.run()).reusedClockRows, 3);
});
