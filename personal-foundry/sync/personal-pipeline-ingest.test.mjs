import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preparePersonalSync } from './sync-personal-life.mjs';
import { clearPipelineCache, ingestViaPipeline, personalRowsCsv, PERSONAL_STREAM_PIPELINES } from './personal-pipeline-ingest.mjs';

function fixture(t) {
  clearPipelineCache();
  const inputDir = mkdtempSync(join(tmpdir(), 'personal-receipts-'));
  t.after(() => rmSync(inputDir, { recursive: true, force: true }));
  const rows = ['a', 'b', 'c'].map(id => ({ id, title: '聚会', excerpt: '吃饭，聊天', dedupeKey: id, updatedAt: '2026-12-25T12:00:00Z' }));
  const spec = PERSONAL_STREAM_PIPELINES.evidences;
  const path = join(inputDir, spec.file);
  const scope = { owner: 'test-owner', ontology: 'PersonalLife' };
  const pipeline = { ...scope, id: 'pipe', name: spec.pipelineName, version: '1.0.0', targetDatasource: spec.datasource,
    definition: { primaryInput: spec.alias } };
  const snapshot = { ...scope, id: 'snap', connectionName: spec.connectionName, completeInput: true, schema: { format: 'csv' },
    rowCount: 3, snapshotDigest: createHash('sha256').update(personalRowsCsv(rows)).digest('hex') };
  const build = { ...scope, id: 'build', release: 'release', pipelineId: pipeline.id, mode: 'full', state: 'succeeded',
    inputSnapshotIds: [snapshot.id], inputRows: 3, emittedRows: 2, quarantinedRows: 1, droppedRows: 0, mergedRows: 0,
    indexTxIds: ['tx1', 'tx2'] };
  const quarantine = [{ ...scope, id: 'q', buildId: build.id, datasource: spec.datasource, inputSnapshotId: snapshot.id,
    state: 'open', rowLocator: 'csv:line=3', rawRow: { id: 'b', row_json: JSON.stringify(rows[1]) } }];
  const status = { source: spec.datasource, release: build.release, state: 'applied', offset: '3', applied_offset: '3', appliedAt: '2026-12-25T12:01:00Z' };
  const readback = { visibility: { state: 'applied', appliedAt: status.appliedAt } };
  const calls = [];
  const polls = [];
  const replies = [];
  const service = async (name, input) => {
    calls.push(name);
    switch (name) {
      case 'list_pipelines': return { items: [pipeline] };
      case 'capture_input_snapshot': return snapshot;
      case 'list_input_snapshots': return { items: [snapshot] };
      case 'preview_pipeline': return { sample: [] };
      case 'run_pipeline': return build;
      case 'get_pipeline_build':
        assert.deepEqual(input, { buildId: build.id });
        return { ...build, ...readback };
      case 'index_status':
        polls.push(input.id);
        return { id: input.id, ...status, ...replies.shift() };
      case 'list_quarantined_rows': return { items: quarantine };
      default: assert.fail('未知操作 ' + name);
    }
  };
  const run = opts => ingestViaPipeline(service, 'evidences', rows, { inputDir, waitAppliedMs: 0, ...opts });
  return { inputDir, rows, path, pipeline, snapshot, build, quarantine, status, calls, polls, replies, run, readback, service };
}

test('逐笔确认写入并排除真实的单条隔离', async t => {
  const f = fixture(t);
  const result = await f.run();
  assert.equal(result.state, 'applied');
  assert.deepEqual(result.quarantinedIds, ['b']);
  assert.deepEqual(f.calls.slice(-3), ['index_status', 'index_status', 'get_pipeline_build']);
  assert.equal(readFileSync(f.path, 'utf8'), personalRowsCsv(f.rows));
});

test('快照行数、内容、连接、归属或完整性不符时不运行构建', async t => {
  for (const patch of [{ rowCount: 2 }, { snapshotDigest: '0'.repeat(64) }, { id: '' },
    { owner: 'other' }, { connectionName: 'other' }, { completeInput: false }, { schema: { format: 'json' } }]) {
    const f = fixture(t);
    Object.assign(f.snapshot, patch);
    await assert.rejects(f.run(), /快照/);
    assert.ok(!f.calls.includes('run_pipeline'));
  }
});

test('构建必须对应本次输入且所有行有可核对的去向', async t => {
  for (const patch of [{ id: '' }, { pipelineId: 'other' }, { release: '' }, { mode: 'incremental' }, { inputSnapshotIds: ['other'] },
    { inputSnapshotIds: ['snap', 'extra'] }, { owner: 'other' }, { inputRows: 2 }, { emittedRows: -1 }, { emittedRows: 1.5 },
    { emittedRows: 1 }, { emittedRows: 1, mergedRows: 1 }, { emittedRows: 1, droppedRows: 1 }, { quarantinedRows: '1' },
    { indexTxIds: [] }, { indexTxIds: [null] }, { indexTxIds: ['tx1', 'tx1'] }, { indexTxIds: undefined }]) {
    const f = fixture(t);
    Object.assign(f.build, patch);
    await assert.rejects(f.run(), /构建/);
    assert.ok(!f.calls.includes('index_status'));
  }
});

test('拒绝不完整、重复和错配的隔离明细', async t => {
  for (const patch of [{ id: '' }, { state: 'dismissed' }, { buildId: 'other' }, { datasource: 'other' }, { owner: 'other' },
    { inputSnapshotId: 'other' }, { rawRow: {} }, { rawRow: { id: 'other' } }, { rawRow: { id: 'b', row_json: '{}' } }]) {
    const f = fixture(t);
    Object.assign(f.quarantine[0], patch);
    await assert.rejects(f.run(), /隔离/);
  }
  const missing = fixture(t);
  missing.quarantine.length = 0;
  await assert.rejects(missing.run(), /隔离/);
  for (const repeated of ['id', 'row']) {
    const f = fixture(t);
    Object.assign(f.build, { emittedRows: 1, quarantinedRows: 2, indexTxIds: ['tx1'] });
    f.quarantine.push({ ...f.quarantine[0], rowLocator: 'csv:line=2', ...(repeated === 'id'
      ? { rawRow: { id: 'a', row_json: JSON.stringify(f.rows[0]) } } : { id: 'q2' }) });
    await assert.rejects(f.run(), /隔离/);
  }
});

test('拒绝不符、取消、失败或未完成的索引回执', async t => {
  for (const patch of [{ id: 'tx1' }, { source: 'other' }, { release: 'other' }, { state: 'canceled' },
    { state: 'failed' }, { state: 'pending' }, { state: undefined }]) {
    const f = fixture(t);
    Object.assign(f.status, patch);
    await assert.rejects(f.run(), /索引/);
  }
});

test('只读预览复用完全相同的快照，缺失时不替换调度输入', async t => {
  const f = fixture(t);
  writeFileSync(f.path, 'unchanged');
  assert.equal((await f.run({ preview: true })).state, 'previewed');
  f.snapshot.snapshotDigest = '0'.repeat(64);
  await assert.rejects(f.run({ preview: true }), /快照/);
  assert.equal(readFileSync(f.path, 'utf8'), 'unchanged');
  assert.deepEqual(f.calls.filter(c => !['list_pipelines', 'list_input_snapshots'].includes(c)), ['preview_pipeline']);
});

test('行标识缺失、规范化歧义或同一标识指向不同内容时不替换输入', async t => {
  for (const id of ['', ' a ', 'a', undefined]) {
    const f = fixture(t);
    f.rows.push({ ...f.rows[0], id, title: '另一个内容' });
    await assert.rejects(f.run(), /标识/);
    assert.deepEqual(readdirSync(f.inputDir), []);
  }
  const identical = fixture(t);
  identical.rows.push({ ...identical.rows[0] });
  assert.equal((await identical.run()).submitted, 3);
});

test('每笔索引的应用时刻有效，游标按整数精度覆盖本次偏移', async t => {
  for (const patch of [{ appliedAt: null }, { appliedAt: '0' }, { appliedAt: new Date('invalid') },
    { offset: 0 }, { offset: '-1' }, { applied_offset: '' }, { applied_offset: '2.9' },
    { offset: '9007199254740993', applied_offset: '9007199254740992' }]) {
    const f = fixture(t);
    Object.assign(f.status, patch);
    await assert.rejects(f.run(), /索引/);
  }
  const f = fixture(t);
  f.replies.push({ state: 'pending', appliedAt: null }, { appliedAt: new Date() },
    { offset: '9007199254740993', applied_offset: '9007199254740994' });
  assert.equal((await f.run({ waitAppliedMs: 2000 })).state, 'applied');
  assert.deepEqual(f.polls, ['tx1', 'tx2', 'tx1']);
});

test('发布输入失败只清理自己创建的临时文件', async t => {
  const f = fixture(t);
  mkdirSync(f.path);
  writeFileSync(join(f.inputDir, 'other.tmp'), 'other');
  await assert.rejects(f.run());
  assert.deepEqual(readdirSync(f.inputDir).sort(), ['evidence.csv', 'other.tmp']);
  assert.ok(!f.calls.includes('capture_input_snapshot'));
});

test('全部索引已确认也须回读原构建，未进入投影时不允许下游查询', async t => {
  const visibilityStates = ['waiting', 'superseded', 'partial', 'failed', 'unavailable', 'no_change'];
  for (const patch of [
    ...visibilityStates.map(state => ({ visibility: { state, appliedAt: null } })),
    { visibility: undefined }, { visibility: { state: 'applied', appliedAt: null } },
    { visibility: { state: 'applied', appliedAt: 'invalid' } },
    { id: 'other' }, { owner: 'other' }, { ontology: 'other' }, { release: 'other' }, { state: 'running' },
    { pipelineId: 'other' }, { mode: 'incremental' }, { inputSnapshotIds: ['other'] }, { inputRows: 2 },
    { emittedRows: 3, quarantinedRows: 0 }, { indexTxIds: ['tx1', 'other'] }, { indexTxIds: ['tx1'] },
  ]) {
    const f = fixture(t);
    Object.assign(f.readback, patch);
    const downstream = [];
    const read = async name => { downstream.push(name); return []; };
    await assert.rejects(preparePersonalSync({
      client: { service: f.service, evaluateFunction: read, queryAll: read },
      opts: { apply: true, personalHomeDir: f.inputDir },
      companyCtx: { orgNames: [] },
      pipelineRows: { contactIdentities: [], interactions: [], evidences: f.rows },
    }), /构建|投影/);
    assert.deepEqual(f.calls.slice(-3), ['index_status', 'index_status', 'get_pipeline_build']);
    assert.deepEqual(downstream, []);
  }
});

test('零产出只有全量隔离且构建确认无变更时才允许继续', async t => {
  const f = fixture(t);
  Object.assign(f.build, { emittedRows: 0, quarantinedRows: 3, indexTxIds: [] });
  f.quarantine.splice(0, 1, ...f.rows.map((row, i) => ({
    ...f.quarantine[0], id: 'q' + i, rowLocator: 'csv:line=' + (i + 2),
    rawRow: { id: row.id, row_json: JSON.stringify(row) },
  })));
  await assert.rejects(f.run(), /构建|投影/);
  f.readback.visibility = { state: 'no_change', appliedAt: null };
  const result = await f.run();
  assert.deepEqual(result.quarantinedIds, ['a', 'b', 'c']);
  assert.deepEqual(f.polls, []);
  assert.equal(f.calls.at(-1), 'get_pipeline_build');
});
