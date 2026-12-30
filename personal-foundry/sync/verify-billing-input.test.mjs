import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readBillingMessages } from './run-life-automation.mjs';
import { verifyBillingSnapshot } from './verify-billing-input.mjs';

const ok = data => ({ ok: true, stdout: JSON.stringify(data) });
const metadata = (id, subject = 'Receipt') => ok({ id, payload: { headers: [
  { name: 'from', value: 'billing@example.invalid' },
  { name: 'Subject', value: subject },
  { name: 'DATE', value: '2026-12-01' },
] } });
function bridge(list, get = metadata) {
  return { bridgePath: 'fixture', runCommand: async (cmd, args) => {
    assert.equal(cmd, 'python3');
    assert.equal(args[0], 'fixture');
    const params = JSON.parse(args.at(-1));
    return args[4] === 'list' ? list(params) : get(params.id);
  } };
}

test('账单日常任务遍历第九条之后的数据，独立重采不继承一天的时间窗口', async () => {
  let fullScan = false;
  const opts = bridge(({ pageToken, q }) => {
    assert.equal(q.includes('newer_than:'), !fullScan);
    return ok(pageToken ? { messages: [{ id: 'ninth' }] } :
      { messages: Array.from({ length: 8 }, (_, i) => ({ id: 'fixture' + i })), nextPageToken: 'second' });
  }, id => metadata(id, id === 'ninth' ? 'Payment failed' : 'Receipt'));
  const { messages, coverage } = await readBillingMessages(opts);
  assert.equal(messages.length, 9);
  assert.equal(coverage.pages, 2);
  assert.equal(coverage.messages, 9);
  assert.ok(!JSON.stringify(coverage).includes('ninth'));
  fullScan = true;
  await assert.rejects(verifyBillingSnapshot(opts), /不能证明空批次/);
});

test('只有明确空结果或完整读取后无扣费失败的结果可核实空文件', async () => {
  for (const data of [{ resultSizeEstimate: 0 }, { messages: [{ id: 'test' }] }]) {
    const result = await verifyBillingSnapshot(bridge(() => ok(data)));
    assert.equal(result.confirmedEmpty, true);
    assert.equal(result.csv, 'id,dedupeKey,updatedAt,row_json\n');
    assert.equal(result.coverage.fullScan, true);
  }
});

test('空响应、缺页、重复、伪空、异常退出、缺邮件头与身份错误不能变成空证据', async () => {
  for (const data of [{}, { messages: [] }, { messages: [], resultSizeEstimate: 2 },
    { messages: [{ id: 'x' }], nextPageToken: 'loop' }, { messages: [{ id: 'x' }], hasMore: true },
    { messages: [{ id: 'x' }, { id: 'x' }] }, { messages: [{}] }, { error: {}, resultSizeEstimate: 0 }]) {
    await assert.rejects(verifyBillingSnapshot(bridge(() => ok(data))));
  }
  await assert.rejects(verifyBillingSnapshot(bridge(() => ({ ok: false }))), /列表失败/);
  const read = () => ok({ messages: [{ id: 'sensitive' }] });
  for (const get of [() => ok({}), () => metadata('wrong'), () => ({ ok: false }), () => metadata('sensitive', '')])
    await assert.rejects(verifyBillingSnapshot(bridge(read, get)), /元数据读取失败/);
});

test('汇总逐条失败的摘要，不暴露消息标识、内容或下游异常明文', async () => {
  const ids = ['sensitive-a', 'sensitive-b'];
  await assert.rejects(verifyBillingSnapshot(bridge(() => ok({ messages: ids.map(id => ({ id })) }),
    () => { throw new Error('sensitive'); })), err => {
    assert.ok(!err.message.includes('sensitive'));
    return ids.every(id => err.message.includes(createHash('sha256').update(id).digest('hex').slice(0, 14)));
  });
});

test('Gmail 桥接缺失时保留独立提醒预览，失败退出且无外部写入', async t => {
  const { runLifeAutomation, resolveCliExitCode } = await import('./run-life-automation.mjs');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'billing-read-'));
  const previous = process.env.MDN_GWS_BRIDGE_PATH;
  process.env.MDN_GWS_BRIDGE_PATH = join(home, 'absent');
  t.after(() => {
    rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.MDN_GWS_BRIDGE_PATH;
    else process.env.MDN_GWS_BRIDGE_PATH = previous;
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push([url, JSON.parse(opts.body).function]);
    return Response.json({ items: [{ id: 's-a', status: 'payment_failed', serviceName: 'fixture' }] });
  });
  const result = await runLifeAutomation({ job: 'subs-alert', mode: 'dry-run', personalHomeDir: home,
    personalGatewayUrl: 'http://mock.invalid', personalToken: 'fixture', companyToken: 'fixture', companyGatewayUrl: 'http://mock.invalid' });
  assert.equal(resolveCliExitCode(result), 1);
  assert.equal(result.billingCoverage, null);
  assert.equal(result.delivery.dispatched, false);
  assert.deepEqual(calls, [['http://mock.invalid/ontology/functions', 'ListSubscriptions']]);
});

test('全量读取与首批可写范围独立，拒绝共享词、歧义、多产品和非活动订阅', async () => {
  const { billingWriteTarget } = await import('./run-life-automation.mjs');
  const targets = ['Acme Cloud', 'Acme Studio'].map((name, i) => ({ name, id: 's' + i, status: 'active', revision: 1 }));
  const match = (subject, items = targets) => billingWriteTarget({ originalBatch: true, subject }, items);
  assert.equal(match('Payment Failed Acme'), null);
  assert.equal(match('Payment Failed Acme Cloud'), targets[0]);
  assert.equal(match('Payment Failed Acme Cloud + Acme Studio'), null);
  assert.equal(match('Payment Failed Acme Cloud', [targets[0], { ...targets[0], id: 's2' }]), null);
  for (const status of ['paused', 'cancel_pending', 'watch', 'cancelled', 'resolved', 'payment_failed', undefined])
    assert.equal(match('Acme Cloud Payment Failed', [{ ...targets[0], status }]), null);
  const opts = bridge(({ pageToken, maxResults }) => {
    assert.equal(maxResults, 8);
    return ok(pageToken ? { messages: [{ id: 'b' }] } : { messages: [{ id: 'a' }], nextPageToken: 'next' });
  }, id => metadata(id, 'Acme Cloud Payment failed'));
  const { messages } = await readBillingMessages(opts);
  assert.equal(billingWriteTarget(messages[0], targets), targets[0]);
  assert.equal(billingWriteTarget(messages[1], targets), null);
});

test('有历史候选时不能靠近一天空批次推进，核验重叠窗口并拒绝断档和未来水位', async () => {
  const { billingFailureCode } = await import('./verify-billing-input.mjs');
  const collectedAt = '2026-12-20T10:00:00.000Z';
  const priorBilling = '2026-12-16T10:00:00.000Z';
  const from = Date.parse(priorBilling) - 86400000;
  const read = (prior, { omitted = false, recentFailure = false, lateFailure = true } = {}) => verifyBillingSnapshot({
    collectedAt, priorBilling: prior, ...bridge(({ q }) => {
      if (q.startsWith('after:')) {
        assert.ok(q.startsWith('after:' + (from / 1000 - 1) + ' '));
        return ok(omitted ? { resultSizeEstimate: 0 } : { messages: [{ id: 'new' }] });
      }
      return ok({ messages: [{ id: 'old' }, { id: 'new' }] });
    }, id => {
      const data = JSON.parse(metadata(id, (id === 'old' ? lateFailure : recentFailure) ? 'Payment Failed' : 'Receipt').stdout);
      return ok({ ...data, internalDate: String(from + (id === 'old' ? -99999 : 99999)) });
    }),
  });
  await assert.rejects(read(null), err => billingFailureCode(err) === 'BILLING_HISTORY_UNVERIFIED' &&
    err.coverage.historicalCandidates === 1 && !err.coverage.continuous);
  await assert.rejects(read(priorBilling), err => billingFailureCode(err) === 'BILLING_HISTORY_UNVERIFIED' &&
    err.coverage.historicalCandidates === 1 && err.coverage.periodCandidates === 0 && !err.coverage.continuous);
  const result = await read(priorBilling, { lateFailure: false });
  assert.ok(result.coverage.continuous);
  assert.equal(result.coverage.historicalCandidates, 0);
  assert.equal(result.coverage.periodCandidates, 0);
  assert.equal(result.coverage.overlapMessages, 1);
  await assert.rejects(read(priorBilling, { omitted: true }), err => billingFailureCode(err) === 'BILLING_COVERAGE_GAP');
  await assert.rejects(read(priorBilling, { lateFailure: false, recentFailure: true }), err => billingFailureCode(err) === 'BILLING_CANDIDATE_PRESENT');
  await assert.rejects(read(collectedAt), err => billingFailureCode(err) === 'BILLING_ANCHOR_INVALID');
  await assert.rejects(verifyBillingSnapshot({ collectedAt, priorBilling, ...bridge(
    ({ q }) => ok(q.startsWith('after:') ? { messages: [{ id: 'late' }] } : { resultSizeEstimate: 0 }),
    id => ok({ ...JSON.parse(metadata(id, 'Payment failed').stdout), internalDate: String(from - 1) }),
  ) }), err => billingFailureCode(err) === 'BILLING_COVERAGE_GAP');
  assert.equal(billingFailureCode(new Error('sensitive detail')), 'BILLING_UNVERIFIED');
});

test('子进程 --personal-home 的账单写入、状态与默认目录隔离，只有唯一活动产品可执行', async t => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { createServer } = await import('node:http');
  const { createHash } = await import('node:crypto');
  const scope = { owner: 'test-owner', ontology: 'PersonalLife' };
  const source = 'EvidenceStreamSource';
  const appliedAt = '2026-12-20T12:30:00Z';
  const build = {
    ...scope, id: 'build', pipelineId: 'billing-pipeline', inputSnapshotIds: ['snapshot'], release: 'test-release',
    mode: 'full', state: 'succeeded', inputRows: 1, emittedRows: 1, droppedRows: 0, mergedRows: 0,
    quarantinedRows: 0, indexTxIds: ['billing-transaction'],
  };
  const home = mkdtempSync(join(tmpdir(), 'billing-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const selected = join(home, 'explicit');
  const fallback = join(home, 'default');
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    const route = payload.action ?? payload.function ?? req.url.split('/').at(-1);
    calls.push(route);
    const responses = {
      ListSubscriptions: { items: ['Acme Cloud', 'Acme Studio', 'Beta', 'Gamma'].map((serviceName, i) =>
        ({ serviceName, id: 's' + i, revision: 1, status: i === 2 ? 'paused' : 'active' })) },
      list_pipelines: { items: [{ ...scope, id: build.pipelineId, name: 'personal-subs-billing-evidence-pipeline',
        version: '1.1.0', targetDatasource: source, definition: { primaryInput: 'billing' } }] },
      run_pipeline: build,
      index_status: { id: build.indexTxIds[0], state: 'applied', appliedAt, source, release: build.release, offset: '1', applied_offset: '1' },
      get_pipeline_build: { ...build, visibility: { state: 'applied', appliedAt } },
      FlagSubscriptionPaymentFailure: { id: 's0' }, RequestSelfSync: { id: 'mock' },
    };
    if (route === 'capture_input_snapshot') {
      const csv = readFileSync(join(selected, 'pipeline-inputs', 'subs_billing_evidence.csv'));
      responses.capture_input_snapshot = {
        ...scope, id: 'snapshot', connectionName: 'personal-subs-billing-evidence-csv', schema: { format: 'csv' },
        rowCount: csv.toString().trimEnd().split('\n').length - 1, completeInput: true,
        snapshotDigest: createHash('sha256').update(csv).digest('hex'),
      };
    }
    res.writeHead(responses[route] ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(responses[route] ?? {}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  // 只运行临时的本地桥接模拟，所有网关调用均指向临时回环服务。
  writeFileSync(join(home, 'python3'), '#!' + process.execPath + '\n' + `
    const {id, pageToken} = JSON.parse(process.argv.at(-1));
    const products = {a:'Acme', b:'Acme Cloud Acme Studio', c:'Beta', d:'Acme Cloud', e:'Gamma'};
    console.log(JSON.stringify(id ? {id, payload:{headers:[
      {name:'From',value:'billing@example.invalid'}, {name:'Subject',value:products[id]+' payment failed'},
      {name:'Date',value:'2026-12-20'}]}} : pageToken ? {messages:[{id:'e'}]} :
      {messages:['a','b','c','d'].map(id=>({id})),nextPageToken:'next'}));
  `, { mode: 0o700 });
  const { stdout } = await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('./run-life-automation.mjs', import.meta.url)),
    '--job', 'subs-alert', '--apply', '--personal-token', 'fixture', '--personal-home', selected,
    '--personal-gateway-url', 'http://127.0.0.1:' + server.address().port,
  ], { env: { PATH: home, HOME: home, MDN_PERSONAL_HOME: fallback, MDN_GWS_BRIDGE_PATH: join(home, 'python3') } });
  const result = JSON.parse(stdout);
  assert.deepEqual(result.flaggedSubscriptionIds, ['s0']);
  assert.equal(result.billingNeedsReview.length, 4);
  assert.equal(result.billingCoverage.messages, 5);
  assert.deepEqual(calls, ['ListSubscriptions', 'list_pipelines', 'capture_input_snapshot', 'run_pipeline',
    'index_status', 'get_pipeline_build', 'FlagSubscriptionPaymentFailure', 'RequestSelfSync']);
  assert.equal(existsSync(fallback), false);
  assert.ok(existsSync(join(selected, 'state', 'subs-alert-state.json')));
  assert.match(readFileSync(join(selected, 'pipeline-inputs', 'subs_billing_evidence.csv'), 'utf8'), /messages\/d/);
});

test('billingFailure 排除 GitHub 仓库/CI 通知误报，同时保留真实 GitHub 与 Anthropic 扣费失败', async () => {
  const { billingFailure } = await import('./run-life-automation.mjs');
  assert.equal(billingFailure({
    from: 'CI Bot <notifications@github.com>',
    subject: '[owner/repo] PR run failed: CI - Shopify payment tests (abc1234)',
  }), false);
  assert.equal(billingFailure({
    from: 'GitHub Actions <noreply@example.invalid>',
    subject: '[owner/repo] Workflow run failed: billing integration tests',
  }), false);
  assert.equal(billingFailure({
    from: 'GitHub Billing <billing@github.com>',
    subject: 'Payment failed for your GitHub subscription',
  }), true);
  assert.equal(billingFailure({
    from: 'Anthropic <invoice@mail.anthropic.com>',
    subject: 'NT$630.00 payment to Anthropic, PBC was unsuccessful',
  }), true);
});

test('Codex Item 5.2: 无已验签前序回执时拒绝 Gmail 零消息+本地非空 CSV；CSV 合法新增账单行后可更新回执并凭已验签回执保持连续性；回执刷新失败时 subs-alert 返回 error 且退出码非零', async t => {
  const { generateKeyPairSync, randomUUID } = await import('node:crypto');
  const { createServer } = await import('node:http');
  const { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { personalRowsCsv } = await import('./personal-pipeline-ingest.mjs');
  const { billingFailureCode, verifyBillingInput, verifyBillingSnapshot } = await import('./verify-billing-input.mjs');
  const { resolveCliExitCode, runLifeAutomation } = await import('./run-life-automation.mjs');

  const home = realpathSync(mkdtempSync(join(tmpdir(), 'billing-item52-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const inputDir = join(home, 'pipeline-inputs');
  const receiptsDir = join(home, 'pipeline-receipts');
  const signerDir = join(receiptsDir, 'signer');
  const verifiedDir = join(receiptsDir, 'verified');
  mkdirSync(inputDir, { mode: 0o755 });
  mkdirSync(receiptsDir, { mode: 0o755 });
  mkdirSync(signerDir, { mode: 0o700 });
  mkdirSync(verifiedDir, { mode: 0o700 });

  const kp = generateKeyPairSync('ed25519');
  writeFileSync(join(receiptsDir, 'collector-public.pem'), kp.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o644 });
  writeFileSync(join(signerDir, 'collector.pem'), kp.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });

  const release = 'e'.repeat(64);
  const inputPath = join(inputDir, 'subs_billing_evidence.csv');
  writeFileSync(
    join(signerDir, 'bindings.json'),
    JSON.stringify({
      owner: 'sonic',
      actor: 'operator',
      ontology: 'PersonalLife',
      release,
      bindings: [{
        pipeline: 'personal-subs-billing-evidence-pipeline',
        connection: 'personal-subs-billing-evidence-csv',
        inputPath,
        definitionDigest: 'f'.repeat(64),
        scheduleId: randomUUID(),
        pipelineId: randomUUID(),
        connectionId: randomUUID(),
      }],
    }),
    { mode: 0o600 },
  );

  const row1 = {
    id: 'ev-bill-live-1',
    dedupeKey: 'ev-bill-live-1',
    updatedAt: '2026-12-29T10:00:00.000Z',
    excerpt: 'Payment failed for Anthropic',
    excerptHash: 'a'.repeat(64),
    status: 'captured',
    sourceRef: { sourceSystem: 'gmail', externalId: 'gm-bill-1', capturedAt: '2026-12-29T10:00:00.000Z' },
  };

  // Bug 5.2A: NO prior verified receipt + Gmail returns 0 messages + local CSV has 1 row -> MUST FAIL CLOSED!
  writeFileSync(inputPath, personalRowsCsv([row1]), { mode: 0o644 });
  await assert.rejects(
    verifyBillingSnapshot({
      inputPath,
      collectedAt: '2026-12-30T01:00:00.000Z',
      ...bridge(() => ok({ resultSizeEstimate: 0 })),
    }),
    err => billingFailureCode(err) === 'BILLING_HISTORY_UNVERIFIED',
  );

  const healthFetcher = async () => Response.json({ status: 'ok', ontologyRelease: release });
  await assert.rejects(
    verifyBillingInput(['--publish'], {
      homeDir: home,
      gatewayUrl: 'http://127.0.0.1:4781',
      fetcher: healthFetcher,
      ...bridge(() => ok({ resultSizeEstimate: 0 })),
    }),
    err => billingFailureCode(err) === 'BILLING_HISTORY_UNVERIFIED',
  );

  // Step 1: Publish a valid initial 0-row receipt when both local CSV and Gmail have 0 billing failures
  writeFileSync(inputPath, personalRowsCsv([]), { mode: 0o644 });
  const r0 = await verifyBillingInput(['--publish'], {
    homeDir: home,
    gatewayUrl: 'http://127.0.0.1:4781',
    fetcher: healthFetcher,
    ...bridge(() => ok({ resultSizeEstimate: 0 })),
  });
  assert.equal(r0.rows, 0);

  // Wait 5ms so new collectedAt > prior.collectedAt
  await new Promise(r => setTimeout(r, 10));

  // Bug 5.2B: Genuine CSV growth! Local CSV now has row1 (gm-bill-1) AND live Gmail contains gm-bill-1 -> MUST sign new 1-row receipt!
  writeFileSync(inputPath, personalRowsCsv([row1]), { mode: 0o644 });
  const nowMs = Date.now();
  const r1 = await verifyBillingInput(['--publish'], {
    homeDir: home,
    gatewayUrl: 'http://127.0.0.1:4781',
    fetcher: healthFetcher,
    ...bridge(
      () => ok({ messages: [{ id: 'gm-bill-1' }] }),
      id => ok({
        ...JSON.parse(metadata(id, 'Payment failed for Anthropic').stdout),
        internalDate: String(nowMs - 60_000),
      }),
    ),
  });
  assert.equal(r1.rows, 1);

  await new Promise(r => setTimeout(r, 10));

  // Continuity retention: now gm-bill-1 is archived from Gmail (0 messages), while local CSV matches the Ed25519-verified 1-row receipt -> MUST succeed!
  const r1Retained = await verifyBillingInput(['--publish'], {
    homeDir: home,
    gatewayUrl: 'http://127.0.0.1:4781',
    fetcher: healthFetcher,
    ...bridge(() => ok({ resultSizeEstimate: 0 })),
  });
  assert.equal(r1Retained.rows, 1);

  await new Promise(r => setTimeout(r, 10));

  // Cumulative growth after historical row1 aged out of Gmail:
  // [row1] is proven by Ed25519 prior receipt (rows=1), while genuine new [row2Live] ('gm-bill-2') is live in Gmail -> MUST succeed and sign rows=2!
  const row2Live = {
    id: 'ev-bill-live-2',
    dedupeKey: 'ev-bill-live-2',
    updatedAt: '2026-12-30T02:00:00.000Z',
    excerpt: 'Payment failed for OpenAI',
    excerptHash: 'b'.repeat(64),
    status: 'captured',
    sourceRef: { sourceSystem: 'gmail', externalId: 'gm-bill-2', capturedAt: '2026-12-30T02:00:00.000Z' },
  };
  writeFileSync(inputPath, personalRowsCsv([row1, row2Live]), { mode: 0o644 });
  const r2Cumulative = await verifyBillingInput(['--publish'], {
    homeDir: home,
    gatewayUrl: 'http://127.0.0.1:4781',
    fetcher: healthFetcher,
    ...bridge(
      () => ok({ messages: [{ id: 'gm-bill-2' }] }),
      id => ok({
        ...JSON.parse(metadata(id, 'Payment failed for OpenAI').stdout),
        internalDate: String(Date.now() - 30_000),
      }),
    ),
  });
  assert.equal(r2Cumulative.rows, 2, 'Historical Ed25519-verified prefix [row1] + live Gmail tail [row2Live] MUST succeed');

  await new Promise(r => setTimeout(r, 10));

  // Appending an unverified tail row [row1, row2Live, fakeRow3] where fakeRow3 is NOT in live Gmail MUST still fail closed!
  const fakeRow3 = {
    ...row2Live,
    id: 'ev-bill-fake-3',
    dedupeKey: 'ev-bill-fake-3',
    sourceRef: { sourceSystem: 'gmail', externalId: 'gm-fake-3', capturedAt: '2026-12-30T03:00:00.000Z' },
  };
  writeFileSync(inputPath, personalRowsCsv([row1, row2Live, fakeRow3]), { mode: 0o644 });
  await assert.rejects(
    verifyBillingInput(['--publish'], {
      homeDir: home,
      gatewayUrl: 'http://127.0.0.1:4781',
      fetcher: healthFetcher,
      ...bridge(
        () => ok({ messages: [{ id: 'gm-bill-2' }] }),
        id => ok({
          ...JSON.parse(metadata(id, 'Payment failed for OpenAI').stdout),
          internalDate: String(Date.now() - 30_000),
        }),
      ),
    }),
    err => billingFailureCode(err) === 'BILLING_HISTORY_UNVERIFIED',
  );

  // Bug 5.2C: When billing receipt verification fails during subs-alert --apply, summary.status MUST be 'error' (ok: false) and CLI exit code === 1!
  // Tamper with CSV so it has an unverified 2nd row while Gmail is empty -> receipt refresh fails with BILLING_HISTORY_UNVERIFIED
  const row2Unverified = {
    ...row1,
    id: 'ev-bill-phantom-2',
    dedupeKey: 'ev-bill-phantom-2',
    sourceRef: { sourceSystem: 'gmail', externalId: 'gm-phantom-2', capturedAt: '2026-12-29T11:00:00.000Z' },
  };
  writeFileSync(inputPath, personalRowsCsv([row1, row2Unverified]), { mode: 0o644 });
  const mockBridge = join(home, 'mock-gws-empty.py');
  writeFileSync(mockBridge, 'import json; print(json.dumps({"resultSizeEstimate": 0}))\n', { mode: 0o644 });

  const srv = createServer(async (req, res) => {
    if (req.url.startsWith('/health')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', ontologyRelease: release }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ items: [] }));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => srv.close(r)));

  const prevBridgeEnv = process.env.MDN_GWS_BRIDGE_PATH;
  process.env.MDN_GWS_BRIDGE_PATH = mockBridge;
  t.after(() => {
    if (prevBridgeEnv === undefined) delete process.env.MDN_GWS_BRIDGE_PATH;
    else process.env.MDN_GWS_BRIDGE_PATH = prevBridgeEnv;
  });

  const subsResult = await runLifeAutomation({
    job: 'subs-alert',
    mode: 'apply',
    personalHomeDir: home,
    personalGatewayUrl: `http://127.0.0.1:${srv.address().port}`,
    personalToken: 'fixture_tok_123456',
    companyGatewayUrl: `http://127.0.0.1:${srv.address().port}`,
    companyToken: 'fixture_tok_123456',
  });
  assert.equal(subsResult.billingReceiptRefresh?.status, 'error');
  assert.equal(subsResult.status, 'error', 'Receipt refresh failure MUST surface status: "error"');
  assert.equal(subsResult.ok, false, 'Receipt refresh failure MUST set ok: false');
  assert.equal(resolveCliExitCode(subsResult), 1, 'Receipt refresh failure MUST produce non-zero CLI exit code');
});
