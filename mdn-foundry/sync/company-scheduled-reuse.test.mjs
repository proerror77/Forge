import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as api from './foundry-pipeline-trigger.mjs';

const specs = [
  ['schedules', 'schedule-events', 'ScheduleEventSource', 'schedule_events.csv', 'triggerAutomaticAuxPipelines'],
  ['comm', 'comm-intake', 'CommIntakeSource', 'comm_intake.csv', 'triggerAutomaticIntakePipelines'],
];
const release = 'a'.repeat(64);
const actor = 'operator';
const scope = { owner: actor, ontology: 'MDNCompany' };
const label = { sensitivity: 'INTERNAL', compartments: [] };
const instant = '2026-12-20T01:12:34.123Z';
const appliedAt = '2026-12-20T01:12:36.789Z';

// 还原网关 JSON 的实际字段。合成同内容的两次独立捕获，回读仅包含构建的原始快照。
function fixture(t, [alias, prefix, targetDatasource, file, entry], rows = 1, reuse = true) {
  const dir = mkdtempSync(join(tmpdir(), 'company-share-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = api.writeCsvIfChanged(join(dir, file), ['id', 'name'],
    Array.from({ length: rows }, (_, id) => ({ id, name: '公司,行\n二' })));
  const name = prefix + '-pipeline', connectionName = prefix + '-csv';
  const pipeline = { ...scope, id: randomUUID(), name, version: '1.0.0', targetDatasource, createdBy: actor,
    definitionDigest: 'b'.repeat(64), definition: { primaryInput: alias, inputs: [{ alias, connectionName }] } };
  const snapshot = { ...scope, id: randomUUID(), connectionName, connectionId: randomUUID(), schema: { format: 'csv' },
    completeInput: true, duplicate: false, snapshotDigest: write.sha256, rowCount: rows, classification: label,
    createdBy: actor, createdAt: instant, observedAt: instant, watermarkFrom: null, watermarkTo: null };
  const source = reuse ? randomUUID() : snapshot.id;
  const visibility = { capturedAt: reuse ? '2026-12-19T01:12:34.120Z' : instant,
    state: rows ? 'applied' : 'no_change', appliedAt: rows ? appliedAt : null,
    failedTransactionIds: [], retryableTransactionIds: [] };
  const build = { ...scope, id: randomUUID(), release, pipelineId: pipeline.id, inputSnapshotIds: [source],
    parentBuildId: null, state: 'succeeded', mode: 'full', inputRows: rows, emittedRows: rows, mergedRows: 0,
    droppedRows: 0, quarantinedRows: 0, startedBy: actor, startedAt: instant, finishedAt: instant,
    expectationReport: [], outputClassification: label, visibility,
    indexTxIds: Array.from({ length: Math.ceil(rows / 1000) }, () => randomUUID()) };
  const proof = { requestedSnapshotId: snapshot.id, sourceSnapshotId: source, connectionId: snapshot.connectionId,
    snapshotDigest: write.sha256 };
  const index = build.indexTxIds.map((id, i) => ({ id, source: targetDatasource, stream: 'pipeline:' + name, mode: 'batch',
    release, state: 'applied', appliedAt, submittedAt: instant, error: null, offset: String(42 + i),
    applied_offset: String(41 + build.indexTxIds.length), provenance: 'authenticated_producer',
    digest: 'c'.repeat(64), attempts: 1 }));
  const calls = [];
  const fetcher = async (url, init) => {
    const route = url.split('/').at(-1);
    const body = JSON.parse(init.body ?? '{}');
    calls.push({ route, body, auth: init.headers?.Authorization });
    const payload = {
      'health?strict=1': { status: 'ok', ontologyRelease: release },
      list_pipelines: { items: [pipeline] },
      capture_input_snapshot: snapshot,
      run_pipeline: { ...build, ...(reuse ? { reusedInput: proof } : {}),
        visibility: rows ? { ...visibility, state: 'waiting', appliedAt: null } : visibility },
      index_status: index.find(item => item.id === body.id),
      get_pipeline_build: body.buildId === build.id && build,
    }[route];
    assert.ok(payload, route);
    const out = structuredClone(payload);
    await options.alter?.(route, out, calls.filter(c => c.route === route).length, init);
    return Response.json(out);
  };
  const options = { token: 'synthetic-operator', gatewayUrl: 'http://example.invalid', fetcher, pipelineNames: [name] };
  const run = () => api[entry](options, write);
  return { run, options, write, calls, build, pipeline, snapshot, source, alias, connectionName };
}

for (const spec of specs) {
  test(spec[1] + ' 自动入口在同一批次等待索引、核实投影，跨快照只认四项相符的证明', async t => {
    for (const reuse of [true, false]) {
      const f = fixture(t, spec, 1, reuse);
      f.options.alter = (route, out, n) => {
        if (route === 'index_status' && n === 1) Object.assign(out, { state: 'pending', appliedAt: null, applied_offset: '41' });
      };
      const result = await f.run();
      assert.equal(result.status, 'ok', JSON.stringify(result.errors));
      assert.deepEqual(f.calls.map(c => c.route), ['list_pipelines', 'health?strict=1', 'capture_input_snapshot',
        'run_pipeline', 'index_status', 'index_status', 'get_pipeline_build', 'health?strict=1']);
      assert.ok(f.calls.every(c => c.route === 'health?strict=1' ? !c.auth : c.auth === 'Bearer synthetic-operator'));
      assert.deepEqual(f.calls[2].body, { connectionName: f.connectionName });
      assert.deepEqual(f.calls[3].body, { mode: 'full', pipelineId: f.pipeline.id,
        inputSnapshots: { [f.alias]: f.snapshot.id }, reuseScheduledBuild: true });
      assert.equal(result.triggered.length, 1);
      assert.equal(result.triggered[0].sourceSnapshotId, f.source);
      assert.equal(result.triggered[0].inputSnapshots[f.alias], f.snapshot.id);
      assert.equal(result.triggered[0].buildId, f.build.id);
    }
  });

  test(spec[1] + ' 空白数据只有零产出、零索引并且回读 no_change 才算完整', async t => {
    const f = fixture(t, spec, 0);
    assert.equal((await f.run()).status, 'ok');
    assert.equal(f.calls.filter(c => c.route === 'index_status').length, 0);
    assert.equal(f.calls.filter(c => c.route === 'get_pipeline_build').length, 1);
    for (const patch of [{ state: 'applied' }, { state: 'waiting' }, { appliedAt }]) {
      f.options.alter = (route, out) => { if (route === 'get_pipeline_build') Object.assign(out.visibility, patch); };
      assert.equal((await f.run()).status, 'error');
    }
  });
}

test('抓取前校验域和唯一输入，抓取后校验同一文件内容及行数，不重抓或回退', async t => {
  const f = fixture(t, specs[0]);
  const cases = [
    ['list_pipelines', o => { o.truncated = true; }],
    ['list_pipelines', o => { o.items[0].ontology = 'PersonalLife'; }],
    ['list_pipelines', o => { o.items[0].definition.primaryInput = 'tasks'; }],
    ['list_pipelines', o => { o.items[0].definition.inputs.push(o.items[0].definition.inputs[0]); }],
    ['list_pipelines', o => { o.items[0].definition.inputs[0].connectionName = 'another'; }],
    ['list_pipelines', o => { o.items[0].targetDatasource = 'ForeignSource'; }],
    ['health?strict=1', o => { o.status = 'warning'; }],
    ...[{ id: 'bad' }, { connectionName: 'another' }, { completeInput: false }, { rowCount: 3 }, { rowCount: '1' },
      { snapshotDigest: 'c'.repeat(64) }, { schema: { format: 'json' } }, { createdBy: 'foreign' },
      { owner: 'foreign' }, { ontology: 'PersonalLife' }, { connectionId: null }, { partial: true },
      { truncated: true }].map(patch => ['capture_input_snapshot', o => Object.assign(o, patch)]),
    ['capture_input_snapshot', () => writeFileSync(f.write.path, 'replaced')],
  ];
  for (const [at, change] of cases) {
    f.calls.length = 0;
    f.options.alter = (route, out) => { if (route === at) change(out); };
    const result = await f.run();
    assert.equal(result.status, 'error', String(change));
    assert.equal(f.calls.filter(c => c.route === 'run_pipeline').length, 0);
    assert.ok(f.calls.filter(c => c.route === 'capture_input_snapshot').length <= 1);
  }
});

test('拒绝不同批次、身份、版本、快照、可见性与计数，绝无兜底二次构建', async t => {
  const f = fixture(t, specs[1]);
  const runPatches = [{ state: undefined }, { state: 'running' }, { state: 'ok' }, { pipelineId: randomUUID() },
    { inputSnapshotIds: [randomUUID()] }, { release: 'c'.repeat(64) }, { startedBy: 'foreign' },
    { owner: 'foreign' }, { ontology: 'PersonalLife' }, { mode: 'incremental' }, { outputClassification: null },
    { parentBuildId: randomUUID() }, { id: 'bad' }, { finishedAt: null }, { inputRows: 2 }, { emittedRows: 2 },
    { droppedRows: 1 }, { mergedRows: 1 }, { quarantinedRows: '0' }, { indexTxIds: [] }, { visibility: null },
    { reusedInput: null }, { reusedInput: undefined }, { status: 'failed' }, { complete: false }];
  const cases = [
    ...runPatches.map(patch => ['run_pipeline', o => Object.assign(o, patch)]),
    ...[{ requestedSnapshotId: randomUUID() }, { sourceSnapshotId: randomUUID() }, { connectionId: undefined },
      { connectionId: randomUUID() }, { snapshotDigest: 'b'.repeat(64) }, { extra: true }].map(patch =>
      ['run_pipeline', o => Object.assign(o.reusedInput, patch)]),
    ...[{ id: randomUUID() }, { state: 'failed' }, { state: 'canceled' }, { release: 'd'.repeat(64) },
      { appliedAt: '2026-02-30T12:00:00Z' }, { offset: '0' }, { applied_offset: '41' },
      { applied_offset: 42 }, { stream: 'unrelated' }, { mode: 'replace' }, { source: 'ForeignSource' }].map(patch =>
      ['index_status', o => Object.assign(o, patch)]),
    ...[{ id: randomUUID() }, { reusedInput: {} }, { state: 'running' }, { indexTxIds: [randomUUID()] },
      { release: 'c'.repeat(64) }, { startedBy: 'foreign' }, { inputSnapshotIds: [f.snapshot.id] }].map(patch =>
      ['get_pipeline_build', o => Object.assign(o, patch)]),
    ...[{ state: 'waiting' }, { state: 'superseded' }, { state: 'partial' }, { state: 'unavailable' },
      { appliedAt: null }, { failedTransactionIds: [randomUUID()] }, { retryableTransactionIds: [randomUUID()] }]
      .map(patch => ['get_pipeline_build', o => Object.assign(o.visibility, patch)]),
    ['health?strict=1', (o, n) => { if (n === 2) o.ontologyRelease = 'c'.repeat(64); }],
  ];
  for (const [at, change] of cases) {
    f.calls.length = 0;
    f.options.alter = (route, out, n) => { if (route === at) change(out, n); };
    const result = await f.run();
    assert.equal(result.status, 'error', at + ' ' + String(change));
    assert.equal(f.calls.filter(c => c.route === 'run_pipeline').length, 1, at);
    assert.equal(f.calls.filter(c => c.route === 'capture_input_snapshot').length, 1);
    assert.equal(result.errors.length, 1);
    assert.doesNotMatch(JSON.stringify(result), /synthetic-operator/);
  }
});

test('同一输入不能自证复用，索引分块需完整、无重复，必须在预算内取得终态', async t => {
  const f = fixture(t, specs[0], 1001, false);
  const ok = await f.run();
  assert.equal(ok.status, 'ok');
  assert.equal(f.calls.filter(c => c.route === 'index_status').length, 2);
  for (const patch of [{ indexTxIds: [f.build.indexTxIds[0], f.build.indexTxIds[0]] }, {
    reusedInput: { requestedSnapshotId: f.snapshot.id, sourceSnapshotId: f.snapshot.id,
      connectionId: f.snapshot.connectionId, snapshotDigest: f.snapshot.snapshotDigest },
  }]) {
    f.options.alter = (route, out) => { if (route === 'run_pipeline') Object.assign(out, patch); };
    assert.equal((await f.run()).status, 'error');
  }
  f.calls.length = 0;
  f.options.timeoutMs = 60;
  f.options.alter = (route, out) => {
    if (route === 'index_status') Object.assign(out, { state: 'pending', appliedAt: null, applied_offset: '41' });
  };
  const timed = await f.run();
  assert.equal(timed.status, 'error');
  assert.equal(timed.errors[0].stage, 'index_status');
  assert.equal(f.calls.filter(c => c.route === 'run_pipeline').length, 1);
  assert.ok(f.calls.filter(c => c.route === 'index_status').length <= 2);
});

test('手动入口忽略复用选项及写入凭证，维持原有调用协议', async t => {
  const f = fixture(t, specs[1], 1, false);
  const response = await api.triggerFoundryPipelines({ ...f.options, reuseScheduledBuild: true, write: f.write });
  assert.equal(response.status, 'ok');
  assert.deepEqual(f.calls.map(c => c.route), ['list_pipelines', 'capture_input_snapshot', 'run_pipeline']);
  assert.ok(!Object.hasOwn(f.calls[2].body, 'reuseScheduledBuild'));
});

test('兼容原单参数辅助触发，显式自动回执无效时禁止降级', async t => {
  const f = fixture(t, specs[0], 1, false);
  assert.equal((await api.triggerAutomaticAuxPipelines(f.options)).status, 'ok');
  assert.deepEqual(f.calls.map(c => c.route), ['list_pipelines', 'capture_input_snapshot', 'run_pipeline']);
  assert.ok(!Object.hasOwn(f.calls[2].body, 'reuseScheduledBuild'));
  for (const invalid of [undefined, {}, { ...f.write, changed: false }, { ...f.write, rows: -1 },
    { ...f.write, path: f.write.path + '.old' }]) {
    f.calls.length = 0;
    assert.equal((await api.triggerAutomaticAuxPipelines(f.options, invalid)).status, 'error');
    assert.deepEqual(f.calls.map(c => c.route), ['list_pipelines']);
  }
});

test('自动入口对隔离、回读缺失、服务拒绝与不完整等待都保留显式错误，不二次提交', async t => {
  for (const spec of specs) {
    const f = fixture(t, spec);
    f.options.alter = (route, out) => {
      if (route === 'run_pipeline') {
        Object.assign(out, { quarantinedRows: 1, emittedRows: 0, indexTxIds: [] });
        out.visibility.state = 'no_change';
      }
    };
    const failed = await f.run();
    assert.equal(failed.status, 'error');
    assert.equal(failed.triggered[0].buildId, f.build.id);
    assert.equal(failed.errors[0].buildId, f.build.id);
    assert.equal(failed.errors[0].buildStatus, 'succeeded');
    assert.equal(failed.errors[0].sourceSnapshotId, f.source);
    assert.equal(failed.errors[0].quarantinedRows, 1);
    assert.equal(f.calls.at(-1).route, 'run_pipeline');
    for (const failure of ['run_pipeline', 'index_status', 'get_pipeline_build']) {
      f.calls.length = 0;
      f.options.alter = route => { if (route === failure) throw new Error('synthetic-operator 504'); };
      const result = await f.run();
      assert.equal(result.status, 'error');
      assert.equal(result.errors[0].stage, failure);
      assert.match(result.errors[0].message, /504/);
      assert.doesNotMatch(JSON.stringify(result), /synthetic-operator/);
      assert.equal(f.calls.filter(c => c.route === 'run_pipeline').length, 1);
    }
  }
});

test('不能将错误的列表、伪完成标志、索引漂移或缺失的投影字段视为成功', async t => {
  const f = fixture(t, specs[0]);
  for (const [at, change] of [
    ['list_pipelines', o => o.items.push({ ...o.items[0], id: null, version: '2.0.0' })],
    ['list_pipelines', o => { o.meta = { partial: true }; }],
    ['capture_input_snapshot', o => { o.ok = 0; }],
    ['run_pipeline', o => { o.visibility.partial = true; }],
    ['index_status', o => { o.provenance = null; }],
    ['index_status', o => { o.appliedAt = '2026-12-24T00:00:00Z'; }],
    ['get_pipeline_build', o => { o.visibility.retryableTransactionIds = undefined; }],
    ['get_pipeline_build', o => { o.visibility.complete = false; }],
    ['get_pipeline_build', o => { o.visibility.capturedAt = instant; }],
    ['get_pipeline_build', () => writeFileSync(f.write.path, 'late change')],
  ]) {
    f.options.alter = (route, out) => { if (route === at) change(out); };
    assert.equal((await f.run()).status, 'error', at + ' ' + String(change));
  }
});

function abort(build, quarantinedRows = build.inputRows) {
  Object.assign(build, { state: 'aborted', emittedRows: 0, quarantinedRows,
    droppedRows: build.inputRows - quarantinedRows, mergedRows: 0, indexTxIds: [] });
  build.visibility = { ...build.visibility, state: 'aborted', appliedAt: null };
}

test('新捕获的构建中止后保留已核实的隔离和丢弃凭据，不签收、不读索引、不重跑', async t => {
  for (const spec of specs) {
    const f = fixture(t, spec, 1605, false);
    for (const quarantinedRows of [1605, 25, 0]) {
      f.calls.length = 0;
      f.options.alter = (route, out) => { if (route === 'run_pipeline') abort(out, quarantinedRows); };
      const result = await f.run();
      assert.equal(result.status, 'error');
      assert.deepEqual(result.triggered, []);
      assert.equal(result.errors.length, 1);
      const [issue] = result.errors;
      assert.equal(issue.stage, 'run_pipeline');
      assert.equal(issue.buildId, f.build.id);
      assert.equal(issue.buildStatus, 'aborted');
      assert.equal(issue.sourceSnapshotId, f.snapshot.id);
      assert.equal(issue.inputRows, 1605);
      assert.equal(issue.emittedRows, 0);
      assert.equal(issue.quarantinedRows, quarantinedRows);
      assert.equal(issue.droppedRows, 1605 - quarantinedRows);
      assert.deepEqual(f.calls.map(c => c.route), ['list_pipelines', 'health?strict=1', 'capture_input_snapshot', 'run_pipeline']);
    }
  }
});

test('拒绝为错误归属、伪复用、不完整及计数失配的中止构建登记可信凭据', async t => {
  for (const reuse of [true, false]) {
    const f = fixture(t, specs[1], 2, reuse);
    const patches = reuse ? [{}] : [
      { owner: 'foreign' }, { ontology: 'PersonalLife' }, { startedBy: 'foreign' }, { mode: 'incremental' },
      { pipelineId: randomUUID() }, { id: 'bad' }, { buildId: randomUUID() }, { startedAt: undefined },
      { release: 'f'.repeat(64) }, { finishedAt: null }, { inputSnapshotIds: [randomUUID()] },
      { parentBuildId: randomUUID() }, { outputClassification: null }, { expectationReport: undefined },
      { state: 'failed' }, { state: 'running' }, { state: 'succeeded' }, { partial: true }, { status: 'succeeded' },
      { indexTxIds: [randomUUID()] }, { inputRows: 3, quarantinedRows: 3 }, { emittedRows: 1, quarantinedRows: 1 },
      { mergedRows: 1, quarantinedRows: 1 }, { quarantinedRows: 1 }, { quarantinedRows: undefined },
      { droppedRows: -1, quarantinedRows: 3 }, { quarantinedRows: '2' }, { visibility: null },
      ...[{ state: 'no_change' }, { appliedAt }, { capturedAt: '2026-12-01T00:00:00Z' },
        { failedTransactionIds: [randomUUID()] }].map(v => ({ visibility: {
        ...f.build.visibility, state: 'aborted', appliedAt: null, ...v } })),
    ];
    for (const patch of patches) {
      f.calls.length = 0;
      f.options.alter = (route, out) => {
        if (route === 'run_pipeline') { abort(out); Object.assign(out, patch); }
      };
      const result = await f.run();
      assert.equal(result.status, 'error');
      assert.deepEqual(result.triggered, []);
      assert.equal(result.errors.length, 1);
      for (const key of ['buildId', 'buildStatus', 'sourceSnapshotId', 'quarantinedRows']) {
        assert.ok(!Object.hasOwn(result.errors[0], key), JSON.stringify({ key, patch, reuse }));
      }
      assert.equal(f.calls.at(-1).route, 'run_pipeline');
      assert.equal(f.calls.filter(c => c.route === 'run_pipeline').length, 1);
    }
  }
});

test('成功终态仍须拒绝合法计数中的合并或丢弃，并保留有据可查的失败归属', async t => {
  const f = fixture(t, specs[0], 2);
  for (const key of ['droppedRows', 'mergedRows']) {
    f.options.alter = (route, out) => {
      if (route === 'run_pipeline') Object.assign(out, { emittedRows: 1, [key]: 1 });
    };
    const result = await f.run();
    assert.equal(result.status, 'error');
    assert.deepEqual(result.triggered, []);
    assert.equal(result.errors[0].buildId, f.build.id);
    assert.equal(result.errors[0].buildStatus, 'succeeded');
    assert.equal(result.errors[0][key], 1);
    assert.equal(result.errors[0].sourceSnapshotId, f.source);
    assert.equal(f.calls.at(-1).route, 'run_pipeline');
  }
});
