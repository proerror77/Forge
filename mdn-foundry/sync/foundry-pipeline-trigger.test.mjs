import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  comparePipelineVersions,
  ingestFoundryTimeSeries,
  MAX_POINTS_PER_INGEST_BATCH,
  resolveGatewayOperatorToken,
  sanitizeSecret,
  triggerFoundryPipelines,
  writeCsvIfChanged,
  writeFileIfChanged,
} from './foundry-pipeline-trigger.mjs';
import { extractPipelineInputs, parseArgs } from './extract-pipeline-inputs.mjs';
import {
  extractAuxPipelineInputs,
  extractBoundFeishuCompletions,
  extractMeetingMinutesOnly,
  parseAuxArgs,
} from './extract-aux-pipeline-inputs.mjs';

const execFileAsync = promisify(execFile);

/**
 * Starts a real local loopback HTTP server simulating Foundry's native gateway:
 *   - POST /ontology/query
 *   - POST /ontology/services/list_pipelines
 *   - POST /ontology/services/capture_input_snapshot
 *   - POST /ontology/services/run_pipeline
 *   - POST /ontology/services/ingest_time_series
 */
async function startMockFoundryGateway(t, config = {}) {
  const requests = [];
  let inFlightTsp = 0;
  let maxInFlightTsp = 0;
  let snapSeq = 0;
  let buildSeq = 0;

  const expectedToken = config.expectedToken ?? 'tok-wave2-secret-operator-999';
  const scope = { owner: 'operator', ontology: 'MDNCompany' };
  const release = 'a'.repeat(64);
  const snapshots = new Map(), builds = new Map(), indexes = new Map();
  const classification = { sensitivity: 'INTERNAL', compartments: [] };
  const pipelines = config.pipelines ?? [
    {
      id: '11111111-1111-4111-8111-111111111101',
      name: 'crm-organizations-pipeline',
      version: '1.0.0',
      definition: { primaryInput: 'orgs', inputs: [{ alias: 'orgs', connectionName: 'crm-org-csv' }] },
    },
    {
      id: '11111111-1111-4111-8111-111111111102',
      name: 'crm-persons-pipeline',
      version: '1.0.0',
      definition: { primaryInput: 'persons', inputs: [{ alias: 'persons', connectionName: 'crm-person-csv' }] },
    },
    {
      id: '11111111-1111-4111-8111-111111111103',
      name: 'comm-intake-pipeline',
      ...scope, createdBy: scope.owner, targetDatasource: 'CommIntakeSource', definitionDigest: 'b'.repeat(64),
      version: '1.0.0',
      definition: { primaryInput: 'comm', inputs: [{ alias: 'comm', connectionName: 'comm-intake-csv' }] },
    },
    {
      id: '11111111-1111-4111-8111-111111111104',
      name: 'comm-intake-wechat-pipeline',
      ...scope, createdBy: scope.owner, targetDatasource: 'CommIntakeSource', definitionDigest: 'c'.repeat(64),
      version: '1.0.0',
      definition: { primaryInput: 'comm_wechat', inputs: [{ alias: 'comm_wechat', connectionName: 'comm-intake-wechat-csv' }] },
    },
    // Multiple versions of meeting-minutes-pipeline to verify latest semver selection
    {
      id: '22222222-2222-4222-8222-222222222100',
      name: 'meeting-minutes-pipeline',
      version: '1.0.0',
      definition: { primaryInput: 'minutes', inputs: [{ alias: 'minutes', connectionName: 'meeting-minutes-csv' }] },
    },
    {
      id: '22222222-2222-4222-8222-222222222101',
      name: 'meeting-minutes-pipeline',
      version: '1.0.1',
      definition: { primaryInput: 'minutes', inputs: [{ alias: 'minutes', connectionName: 'meeting-minutes-csv' }] },
    },
    {
      id: '22222222-2222-4222-8222-222222222201',
      name: 'schedule-events-pipeline',
      ...scope, createdBy: scope.owner, targetDatasource: 'ScheduleEventSource', definitionDigest: 'b'.repeat(64),
      version: '1.0.1',
      definition: { primaryInput: 'schedules', inputs: [{ alias: 'schedules', connectionName: 'schedule-events-csv' }] },
    },
    {
      id: '22222222-2222-4222-8222-222222222300',
      name: 'sales-assets-pipeline',
      version: '1.0.0',
      definition: { primaryInput: 'assets', inputs: [{ alias: 'assets', connectionName: 'sales-assets-csv' }] },
    },
    {
      id: '22222222-2222-4222-8222-222222222400',
      name: 'feishu-bound-task-completion-pipeline',
      version: '1.0.0',
      definition: { primaryInput: 'signals', inputs: [{ alias: 'signals', connectionName: 'feishu-task-signals-csv' }] },
    },
  ];

  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const auth = req.headers.authorization || '';
    requests.push({ method: req.method, url: req.url, auth, body });

    if (req.url === '/health?strict=1') {
      assert.equal(req.method, 'GET');
      assert.equal(auth, '');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', ontologyRelease: release }));
      return;
    }
    if (auth !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `Unauthorized for ${auth}` }));
      return;
    }

    if (typeof config.customHandler === 'function') {
      const handled = await config.customHandler(req, res, body);
      if (handled) return;
    }

    if (req.url === '/ontology/query') {
      const q = body.query ?? {};
      if (q.from) {
        const links = config.links?.[q.from.object?.id]?.[q.from.link] ?? [];
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items: links }));
        return;
      }
      const items = config.objects?.[q.type] ?? [];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items }));
      return;
    }

    if (req.url === '/ontology/services/list_pipelines') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items: pipelines }));
      return;
    }

    if (req.url === '/ontology/services/capture_input_snapshot') {
      assert.ok(body.connectionName, 'capture_input_snapshot requires connectionName');
      snapSeq += 1;
      const snapId = `aaaaaaaa-aaaa-4aaa-8aaa-${String(snapSeq).padStart(12, '0')}`;
      res.writeHead(200, { 'content-type': 'application/json' });
      const file = {
        'comm-intake-csv': 'comm_intake.csv',
        'comm-intake-wechat-csv': 'comm_intake_wechat.csv',
        'schedule-events-csv': 'schedule_events.csv',
      }[body.connectionName];
      const snap = { id: snapId, connectionName: body.connectionName, rowCount: 1 };
      if (file && config.outputDir) {
        const csv = readFileSync(join(config.outputDir, file));
        // 本组回环样本每个记录一行。正文内折行另由公司复用测试覆盖。
        Object.assign(snap, scope, { connectionId: randomUUID(), schema: { format: 'csv' }, classification,
          rowCount: csv.toString().split('\n').length - 2, snapshotDigest: createHash('sha256').update(csv).digest('hex'),
          createdBy: scope.owner, observedAt: new Date().toISOString(), completeInput: true, duplicate: false });
        snapshots.set(snapId, snap);
      }
      res.end(JSON.stringify(snap));
      return;
    }

    if (req.url === '/ontology/services/run_pipeline') {
      assert.ok(body.pipelineId, 'run_pipeline requires pipelineId');
      assert.ok(body.inputSnapshots && typeof body.inputSnapshots === 'object', 'run_pipeline requires inputSnapshots');
      buildSeq += 1;
      const buildId = `bbbbbbbb-bbbb-4bbb-8bbb-${String(buildSeq).padStart(12, '0')}`;
      res.writeHead(200, { 'content-type': 'application/json' });
      const build = { id: buildId, pipelineId: body.pipelineId, mode: body.mode ?? 'full',
        state: 'succeeded', inputRows: 2, emittedRows: 2, quarantinedRows: 0 };
      if (body.reuseScheduledBuild === true) {
        const p = pipelines.find(item => item.id === body.pipelineId);
        const snap = snapshots.get(body.inputSnapshots[p.definition.primaryInput]);
        const appliedAt = snap.rowCount ? new Date().toISOString() : null;
        const indexTxIds = snap.rowCount ? [randomUUID()] : [];
        const visibility = { state: snap.rowCount ? 'applied' : 'no_change', capturedAt: snap.observedAt,
          appliedAt, failedTransactionIds: [], retryableTransactionIds: [] };
        Object.assign(build, scope, { release, inputSnapshotIds: [snap.id], parentBuildId: null, visibility,
          inputRows: snap.rowCount, emittedRows: snap.rowCount, droppedRows: 0, mergedRows: 0, indexTxIds,
          outputClassification: classification, startedBy: scope.owner, startedAt: snap.observedAt,
          finishedAt: new Date().toISOString(), expectationReport: [] });
        builds.set(buildId, build);
        for (const id of indexTxIds) indexes.set(id, { id, release, source: p.targetDatasource, mode: 'batch',
          stream: 'pipeline:' + p.name, provenance: 'authenticated_producer', state: 'applied',
          offset: '1', applied_offset: '1', appliedAt });
      }
      res.end(JSON.stringify({ ...build, ...config.buildOverride?.(body, build) }));
      return;
    }

    if (req.url === '/ontology/services/index_status' || req.url === '/ontology/services/get_pipeline_build') {
      const data = req.url.endsWith('index_status') ? indexes.get(body.id) : builds.get(body.buildId);
      res.writeHead(data ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
      return;
    }

    if (req.url === '/ontology/services/ingest_time_series') {
      inFlightTsp += 1;
      maxInFlightTsp = Math.max(maxInFlightTsp, inFlightTsp);
      if (config.tspDelayMs) {
        await new Promise((r) => setTimeout(r, config.tspDelayMs));
      }
      inFlightTsp -= 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        sync: body.sync,
        seriesId: body.seriesId,
        written: Array.isArray(body.points) ? body.points.length : 0,
      }));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `Not found: ${req.url}` }));
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    token: expectedToken,
    requests,
    getMaxInFlightTsp: () => maxInFlightTsp,
    clearRequests: () => { requests.length = 0; },
  };
}

// 真实走同一分页入口，测试只连接本轮隔离的模拟个人域。
async function personalCalendarFixture(t, dir) {
  const home = join(realpathSync(dir), 'personal');
  mkdirSync(home, { mode: 0o700 });
  const gw = await startMockFoundryGateway(t, { expectedToken: 'synthetic-personal-operator', objects: { Event: [] } });
  writeFileSync(join(home, 'tokens.json'), JSON.stringify({ tokens: { operator: { token: gw.token } } }), { mode: 0o600 });
  for (const [key, value] of Object.entries({ MDN_PERSONAL_HOME: home, PERSONAL_GATEWAY_URL: gw.url })) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
  }
  return gw;
}

// ---------------------------------------------------------------------------
// 1. Unit tests: writeFileIfChanged / writeCsvIfChanged / token resolution
// ---------------------------------------------------------------------------

test('writeFileIfChanged & writeCsvIfChanged preserve mtime on identical content and atomically update on diff', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-write-if-changed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const csvPath = join(dir, 'sample.csv');
  const first = writeCsvIfChanged(csvPath, ['id', 'name'], [{ id: '1', name: 'Alpha' }]);
  assert.equal(first.changed, true);
  assert.equal(first.previousSha256, null);
  assert.equal(first.rows, 1);
  assert.equal(first.sha256.length, 64);

  // Pin mtime to an old timestamp so any accidental rewrite is immediately detectable
  const pinnedDate = new Date('2025-01-01T00:00:00.000Z');
  utimesSync(csvPath, pinnedDate, pinnedDate);
  const statBefore = statSync(csvPath);

  const second = writeCsvIfChanged(csvPath, ['id', 'name'], [{ id: '1', name: 'Alpha' }]);
  assert.equal(second.changed, false);
  assert.equal(second.sha256, first.sha256);
  assert.equal(second.previousSha256, first.sha256);
  const statUnchanged = statSync(csvPath);
  assert.equal(statUnchanged.mtimeMs, statBefore.mtimeMs, 'Unchanged CSV MUST preserve exact mtime');
  assert.equal(statUnchanged.ino, statBefore.ino, 'Unchanged CSV MUST preserve inode');

  const third = writeCsvIfChanged(csvPath, ['id', 'name'], [{ id: '1', name: 'Beta' }]);
  assert.equal(third.changed, true);
  assert.equal(third.previousSha256, first.sha256);
  assert.notEqual(third.sha256, first.sha256);
  assert.match(readFileSync(csvPath, 'utf8'), /1,Beta/);
  assert.deepEqual(readdirSync(dir), ['sample.csv'], 'Zero leftover temp files after atomic rename');

  // Direct writeFileIfChanged test
  const txtPath = join(dir, 'note.txt');
  assert.equal(writeFileIfChanged(txtPath, 'hello\n').changed, true);
  assert.equal(writeFileIfChanged(txtPath, 'hello\n').changed, false);
  assert.equal(writeFileIfChanged(txtPath, 'world\n').changed, true);
});

test('resolveGatewayOperatorToken respects precedence and sanitizeSecret redacts tokens', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-tok-resolve-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeFileSync(join(dir, 'env'), 'FOUNDRY_DEV_TOKEN="env_secret_token_1234567890"\n', 'utf8');
  assert.equal(
    resolveGatewayOperatorToken({ homeDir: dir, env: {} }),
    'env_secret_token_1234567890',
  );

  writeFileSync(
    join(dir, 'tokens.json'),
    JSON.stringify({ tokens: { operator: { token: 'json_operator_token_abcdef123456' } } }),
    'utf8',
  );
  assert.equal(
    resolveGatewayOperatorToken({ homeDir: dir, env: {} }),
    'json_operator_token_abcdef123456',
  );
  assert.equal(
    resolveGatewayOperatorToken({ homeDir: dir, env: { EIGOS_DEV_TOKEN: 'eigos_env_tok' } }),
    'eigos_env_tok',
  );
  assert.equal(
    resolveGatewayOperatorToken({ homeDir: dir, env: { FOUNDRY_DEV_TOKEN: 'foundry_env_tok', EIGOS_DEV_TOKEN: 'eigos_env_tok' } }),
    'foundry_env_tok',
  );
  assert.equal(
    resolveGatewayOperatorToken({ token: 'explicit_tok', homeDir: dir, env: { FOUNDRY_DEV_TOKEN: 'foundry_env_tok' } }),
    'explicit_tok',
  );
  assert.equal(resolveGatewayOperatorToken({ homeDir: join(dir, 'missing'), env: {} }), null);

  const secret = 'mdn_operator_supersecret_998877';
  const sanitized = sanitizeSecret(`HTTP 500 Authorization: Bearer ${secret} failed with ${secret}`, secret);
  assert.ok(!sanitized.includes(secret));
  assert.ok(sanitized.includes('[REDACTED]'));
});

test('P1-3: resolveGatewayOperatorToken env parser handles export prefix, whitespace, inline comments, CRLF, mismatched quotes, and exact precedence', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-tok-env-prec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // EIGOS_DEV_TOKEN appears BEFORE FOUNDRY_DEV_TOKEN and MDN_OPERATOR_TOKEN -> MUST resolve MDN_OPERATOR_TOKEN!
  writeFileSync(
    join(dir, 'env'),
    [
      '  # leading whitespace comment',
      '  EIGOS_DEV_TOKEN=eigos_first_line_tok # inline comment',
      '  export   FOUNDRY_DEV_TOKEN = \'foundry_second_tok\' # quoted with comment',
      'export MDN_OPERATOR_TOKEN="operator_highest_prec_tok" # wins over earlier lines',
    ].join('\r\n') + '\r\n',
    'utf8',
  );
  assert.equal(resolveGatewayOperatorToken({ homeDir: dir, env: {} }), 'operator_highest_prec_tok');

  // When MDN_OPERATOR_TOKEN is absent, FOUNDRY_DEV_TOKEN wins over earlier EIGOS_DEV_TOKEN
  writeFileSync(
    join(dir, 'env'),
    [
      'EIGOS_DEV_TOKEN=eigos_lower_tok',
      '  export FOUNDRY_DEV_TOKEN=foundry_mid_tok   # trailing comment',
    ].join('\n') + '\n',
    'utf8',
  );
  assert.equal(resolveGatewayOperatorToken({ homeDir: dir, env: {} }), 'foundry_mid_tok');

  // Mismatched quotes are NOT stripped into corrupted tokens
  writeFileSync(join(dir, 'env'), 'FOUNDRY_DEV_TOKEN="mismatched_quote_val\'\n', 'utf8');
  assert.equal(resolveGatewayOperatorToken({ homeDir: dir, env: {} }), '"mismatched_quote_val\'');

  // tokens.json ALWAYS takes precedence over env file
  writeFileSync(
    join(dir, 'tokens.json'),
    JSON.stringify({ tokens: { operator: { token: 'rotated_tokens_json_secret_99999' } } }),
    'utf8',
  );
  assert.equal(resolveGatewayOperatorToken({ homeDir: dir, env: {} }), 'rotated_tokens_json_secret_99999');
});

test('P2-5: comparePipelineVersions ranks stable 1.0.0 above prerelease 1.0.0-rc.1 and triggerFoundryPipelines picks stable', async (t) => {
  assert.ok(comparePipelineVersions('1.0.0', '1.0.0-rc.1') > 0);
  assert.ok(comparePipelineVersions('1.0.0-rc.1', '1.0.0') < 0);
  assert.ok(comparePipelineVersions('1.0.0-rc.2', '1.0.0-rc.1') > 0);
  assert.ok(comparePipelineVersions('1.0.0-beta.1', '1.0.0-alpha.9') > 0);
  assert.ok(comparePipelineVersions('1.0.1', '1.0.0') > 0);
  assert.equal(comparePipelineVersions('1.0.0+build.1', '1.0.0+build.2'), 0);

  const gw = await startMockFoundryGateway(t, {
    pipelines: [
      {
        id: '99999999-9999-4999-8999-999999999901',
        name: 'semver-test-pipeline',
        version: '1.0.0-rc.1',
        definition: { primaryInput: 'data', inputs: [{ alias: 'data', connectionName: 'semver-csv' }] },
      },
      {
        id: '99999999-9999-4999-8999-999999999902',
        name: 'semver-test-pipeline',
        version: '1.0.0',
        definition: { primaryInput: 'data', inputs: [{ alias: 'data', connectionName: 'semver-csv' }] },
      },
    ],
  });
  const res = await triggerFoundryPipelines({
    gatewayUrl: gw.url,
    token: gw.token,
    pipelineNames: ['semver-test-pipeline'],
  });
  assert.equal(res.status, 'ok');
  assert.equal(res.triggered[0].pipelineId, '99999999-9999-4999-8999-999999999902');
  assert.equal(res.triggered[0].version, '1.0.0');
});

test('P2-5: ingestFoundryTimeSeries chunks >10,000 points to stay within Foundry max(10_000) schema bound', async (t) => {
  const gw = await startMockFoundryGateway(t);
  const totalPoints = MAX_POINTS_PER_INGEST_BATCH + 5;
  const baseMs = Date.parse('2026-12-01T00:00:00Z');
  const points = Array.from({ length: totalPoints }, (_, i) => ({
    ts: new Date(baseMs + i * 1000).toISOString(),
    value: i,
  }));
  const res = await ingestFoundryTimeSeries({
    gatewayUrl: gw.url,
    token: gw.token,
    seriesEntries: [
      {
        sync: 'mdn-site-crawl',
        datasource: 'WebPageSiteCrawlSource',
        seriesId: 'page-en-home:http_latency_ms',
        points,
      },
    ],
  });
  assert.equal(res.status, 'ok');
  assert.equal(res.seriesSucceeded, 1);
  assert.equal(res.pointsIngested, totalPoints);
  assert.equal(gw.requests.length, 2);
  assert.equal(gw.requests[0].body.points.length, MAX_POINTS_PER_INGEST_BATCH);
  assert.equal(gw.requests[1].body.points.length, 5);
});

// ---------------------------------------------------------------------------
// 2. Real loopback HTTP E2E: triggerFoundryPipelines & ingestFoundryTimeSeries
// ---------------------------------------------------------------------------

test('triggerFoundryPipelines resolves latest semver pipelineId, captures snapshots, runs in exact order, and degrades non-fatally on 500/timeout', async (t) => {
  const gw = await startMockFoundryGateway(t);

  // No-op when empty list -> 0 network calls
  const noChange = await triggerFoundryPipelines({
    gatewayUrl: gw.url,
    token: gw.token,
    pipelineNames: [],
  });
  assert.equal(noChange.status, 'no_change');
  assert.equal(gw.requests.length, 0);

  // dryRun -> 0 network calls
  const dry = await triggerFoundryPipelines({
    gatewayUrl: gw.url,
    token: gw.token,
    pipelineNames: ['crm-organizations-pipeline'],
    dryRun: true,
  });
  assert.equal(dry.status, 'skipped');
  assert.equal(dry.reason, 'dry_run');
  assert.equal(gw.requests.length, 0);

  // Deduplication + dependency order + latest semver selection (1.0.1 over 1.0.0)
  const okRes = await triggerFoundryPipelines({
    gatewayUrl: gw.url,
    token: gw.token,
    pipelineNames: [
      'crm-organizations-pipeline',
      'meeting-minutes-pipeline',
      'crm-organizations-pipeline', // duplicate
      'comm-intake-pipeline',
    ],
  });
  assert.equal(okRes.status, 'ok');
  assert.deepEqual(
    okRes.triggered.map((x) => x.name),
    ['crm-organizations-pipeline', 'meeting-minutes-pipeline', 'comm-intake-pipeline'],
  );
  const minutesTrig = okRes.triggered.find((x) => x.name === 'meeting-minutes-pipeline');
  assert.equal(minutesTrig.pipelineId, '22222222-2222-4222-8222-222222222101', 'Must pick 1.0.1 over 1.0.0');
  assert.equal(minutesTrig.buildStatus, 'succeeded');

  const serviceCalls = gw.requests.map((r) => r.url.replace('/ontology/services/', ''));
  assert.deepEqual(serviceCalls, [
    'list_pipelines',
    'capture_input_snapshot',
    'run_pipeline',
    'capture_input_snapshot',
    'run_pipeline',
    'capture_input_snapshot',
    'run_pipeline',
  ]);

  // Partial failure: HTTP 500 leaking secret + missing pipeline + slow timeout
  const failSecret = 'tok-fail-secret-never-echo-42';
  const gwFail = await startMockFoundryGateway(t, {
    expectedToken: failSecret,
    customHandler: async (req, res, body) => {
      if (req.url === '/ontology/services/run_pipeline' && body.pipelineId === '11111111-1111-4111-8111-111111111101') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `Internal error with token ${failSecret}` }));
        return true;
      }
      if (req.url === '/ontology/services/run_pipeline' && body.pipelineId === '11111111-1111-4111-8111-111111111102') {
        await new Promise((r) => setTimeout(r, 300));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'late-build', state: 'succeeded' }));
        return true;
      }
      return false;
    },
  });

  const partialRes = await triggerFoundryPipelines({
    gatewayUrl: gwFail.url,
    token: failSecret,
    pipelineNames: [
      'crm-organizations-pipeline', // HTTP 500
      'crm-persons-pipeline',       // timeout (100ms < 300ms)
      'nonexistent-pipeline',       // missing
      'comm-intake-pipeline',       // succeeds
    ],
    timeoutMs: 100,
  });
  assert.equal(partialRes.status, 'partial');
  assert.equal(partialRes.triggered.length, 1);
  assert.equal(partialRes.triggered[0].name, 'comm-intake-pipeline');
  assert.deepEqual(partialRes.skipped, ['nonexistent-pipeline']);
  assert.equal(partialRes.errors.length, 3);
  assert.ok(!JSON.stringify(partialRes).includes(failSecret), 'Token MUST NEVER appear in error receipt');
});

test('ingestFoundryTimeSeries validates strictly (no fabricated zeros), bounds concurrency, and degrades non-fatally', async (t) => {
  const gw = await startMockFoundryGateway(t, { tspDelayMs: 25 });

  // Empty -> no_points, 0 HTTP calls
  const empty = await ingestFoundryTimeSeries({ gatewayUrl: gw.url, token: gw.token, seriesEntries: [] });
  assert.equal(empty.status, 'no_points');
  assert.equal(gw.requests.length, 0);

  // Mix of 5 valid entries + 3 invalid entries (NaN, null, invalid calendar date)
  const entries = [
    ...Array.from({ length: 5 }, (_, i) => ({
      sync: 'mdn-site-crawl',
      datasource: 'WebPageSiteCrawlSource',
      seriesId: `page-en-p${i}:http_latency_ms`,
      points: [{ ts: '2026-12-10T00:40:00Z', value: 120 + i }],
    })),
    { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: 'bad-nan', points: [{ ts: '2026-12-10T00:40:00Z', value: Number.NaN }] },
    { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: 'bad-null', points: [{ ts: '2026-12-10T00:40:00Z', value: null }] },
    { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: 'bad-date', points: [{ ts: '2026-02-31T00:40:00Z', value: 10 }] },
  ];

  const res = await ingestFoundryTimeSeries({
    gatewayUrl: gw.url,
    token: gw.token,
    seriesEntries: entries,
    concurrency: 2,
  });
  assert.equal(res.status, 'partial');
  assert.equal(res.seriesAttempted, 8);
  assert.equal(res.seriesSucceeded, 5);
  assert.equal(res.seriesFailed, 3);
  assert.equal(res.pointsIngested, 5);
  assert.ok(gw.getMaxInFlightTsp() <= 2, `Expected concurrency <= 2, saw ${gw.getMaxInFlightTsp()}`);
  assert.equal(gw.requests.length, 5, 'Invalid entries MUST NOT be posted to gateway');
  assert.ok(gw.requests.every((r) => !r.body.seriesId.startsWith('bad-')));
});

// ---------------------------------------------------------------------------
// 3. Real loopback HTTP E2E: extractPipelineInputs incremental + dependency order
// ---------------------------------------------------------------------------

test('extractPipelineInputs skips unchanged CSVs/triggers and runs changed pipelines in exact dependency order', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-extract-pipe-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const objects = {
    Organization: [
      { ref: { type: 'Organization', id: 'org-acc_1' }, revision: 2, properties: { id: 'org-acc_1', name: 'Acme', orgRole: 'client', occurredAt: '2026-12-10T00:00:00Z' } },
    ],
    Person: [
      { ref: { type: 'Person', id: 'person-con_1' }, revision: 2, properties: { id: 'person-con_1', name: 'Alice', occurredAt: '2026-12-10T00:00:00Z' } },
    ],
    CommunicationIntake: [
      { ref: { type: 'CommunicationIntake', id: 'comm-in-existing' }, revision: 1, properties: { id: 'comm-in-existing', name: 'Existing', channel: 'feishu_im', triageState: 'ingested', occurredAt: '2026-12-10T00:00:00Z' } },
    ],
  };
  const gw = await startMockFoundryGateway(t, { objects, outputDir: dir });

  assert.deepEqual(parseArgs(['--no-trigger', '--force-trigger', '--crm-only', '--dry-run']), {
    windowHours: 72,
    crmOnly: true,
    channels: ['wechat', 'feishu_im', 'feishu_mail', 'gmail'],
    triggerPipelines: false,
    forceTrigger: true,
    dryRun: true,
  });

  // Run 1: Brand new directory -> all 3 CSVs written & all 3 pipelines triggered in dependency order
  const r1 = await extractPipelineInputs({
    outputDir: dir,
    gatewayUrl: gw.url,
    token: gw.token,
    crmOnly: true,
  });
  assert.equal(r1.csvChanges.crm_organizations.changed, true);
  assert.equal(r1.csvChanges.crm_persons.changed, true);
  assert.equal(r1.csvChanges.comm_intake.changed, true);
  assert.equal(r1.pipelineTrigger.status, 'ok');
  assert.deepEqual(
    r1.pipelineTrigger.triggered.map((x) => x.name),
    ['crm-organizations-pipeline', 'crm-persons-pipeline', 'comm-intake-pipeline'],
  );
  assert.ok(!JSON.stringify(r1).includes(gw.token), 'Operator token MUST NEVER appear in receipt');
  assert.deepEqual(gw.requests.filter(r => r.url.endsWith('/run_pipeline')).map(r => r.body.reuseScheduledBuild),
    [undefined, undefined, true]);

  // Pin mtimes of all 3 CSVs
  const pinned = new Date('2025-02-02T00:00:00.000Z');
  for (const fname of ['crm_organizations.csv', 'crm_persons.csv', 'comm_intake.csv']) {
    utimesSync(join(dir, fname), pinned, pinned);
  }
  const mtimesBefore = Object.fromEntries(
    ['crm_organizations.csv', 'crm_persons.csv', 'comm_intake.csv'].map((f) => [f, statSync(join(dir, f)).mtimeMs]),
  );

  // Run 2: Identical data -> ZERO files rewritten (mtimes preserved) and ZERO run_pipeline calls!
  gw.clearRequests();
  const r2 = await extractPipelineInputs({
    outputDir: dir,
    gatewayUrl: gw.url,
    token: gw.token,
    crmOnly: true,
  });
  assert.equal(r2.csvChanges.crm_organizations.changed, false);
  assert.equal(r2.csvChanges.crm_persons.changed, false);
  assert.equal(r2.csvChanges.comm_intake.changed, false);
  assert.equal(r2.pipelineTrigger.status, 'no_change');
  assert.deepEqual(r2.pipelineTrigger.triggered, []);
  for (const fname of ['crm_organizations.csv', 'crm_persons.csv', 'comm_intake.csv']) {
    assert.equal(statSync(join(dir, fname)).mtimeMs, mtimesBefore[fname], `${fname} mtime MUST NOT change`);
  }
  const runCallsR2 = gw.requests.filter((r) => r.url.includes('/ontology/services/'));
  assert.equal(runCallsR2.length, 0, 'Zero Foundry service calls on unchanged CSVs');

  // Run 3: Only comm_intake_wechat has a new WeChat item (decoupled from cloud comm_intake.csv)
  gw.clearRequests();
  const makeCapture = async () => ({
    status: 'dry-run',
    collectedCountsByChannel: { wechat: 1 },
    plannedCount: 1,
    channelErrors: [],
    plannedPayloads: [
      {
        input: {
          name: 'New Client Inquiry',
          channel: 'wechat',
          sourceId: 'wx-msg-999',
          projectKey: 'wechat_direct',
          peerLabel: 'Acme CTO',
          topicSummary: 'Need AI pilot proposal',
          confidence: 85,
          actionableSales: true,
          sellerSide: true,
          relationshipClass: 'existing_client',
        },
      },
    ],
  });
  const r3 = await extractPipelineInputs({
    outputDir: dir,
    gatewayUrl: gw.url,
    token: gw.token,
    crmOnly: false,
    collectAndIngestFn: makeCapture,
  });
  assert.equal(r3.csvChanges.crm_organizations.changed, false);
  assert.equal(r3.csvChanges.crm_persons.changed, false);
  assert.equal(r3.csvChanges.comm_intake.changed, false);
  assert.equal(r3.csvChanges.comm_intake_wechat.changed, true);
  assert.equal(statSync(join(dir, 'crm_organizations.csv')).mtimeMs, mtimesBefore['crm_organizations.csv']);
  assert.equal(statSync(join(dir, 'crm_persons.csv')).mtimeMs, mtimesBefore['crm_persons.csv']);
  assert.equal(statSync(join(dir, 'comm_intake.csv')).mtimeMs, mtimesBefore['comm_intake.csv']);
  assert.equal(r3.pipelineTrigger.status, 'ok');
  assert.deepEqual(r3.pipelineTrigger.triggered.map((x) => x.name), ['comm-intake-wechat-pipeline']);

  // Run 3b (P2-1): Re-running with same undated capture later produces identical CSV (changed === false, 0 triggers)
  gw.clearRequests();
  await new Promise((r) => setTimeout(r, 15));
  const r3b = await extractPipelineInputs({
    outputDir: dir,
    gatewayUrl: gw.url,
    token: gw.token,
    crmOnly: false,
    collectAndIngestFn: makeCapture,
  });
  assert.equal(r3b.csvChanges.comm_intake.changed, false);
  assert.equal(r3b.csvChanges.comm_intake_wechat.changed, false);
  assert.equal(r3b.pipelineTrigger.status, 'no_change');
  assert.equal(gw.requests.filter((r) => r.url.includes('/ontology/services/')).length, 0);

  // Run 4: --force-trigger with crmOnly reverts transient Run 3 wechat row and triggers all 4 in order
  gw.clearRequests();
  const r4 = await extractPipelineInputs({
    outputDir: dir,
    gatewayUrl: gw.url,
    token: gw.token,
    crmOnly: true,
    forceTrigger: true,
  });
  assert.equal(r4.csvChanges.crm_organizations.changed, false);
  assert.equal(r4.csvChanges.crm_persons.changed, false);
  assert.deepEqual(
    r4.pipelineTrigger.triggered.map((x) => x.name),
    ['crm-organizations-pipeline', 'crm-persons-pipeline', 'comm-intake-pipeline', 'comm-intake-wechat-pipeline'],
  );

  assert.ok(gw.requests.every(r => !Object.hasOwn(r.body, 'reuseScheduledBuild')));
  assert.ok(gw.requests.every(r => !r.url.includes('/health')));
  // Run 5: --no-trigger skips triggering even with forceTrigger
  gw.clearRequests();
  const r5 = await extractPipelineInputs({
    outputDir: dir,
    gatewayUrl: gw.url,
    token: gw.token,
    crmOnly: true,
    triggerPipelines: false,
    forceTrigger: true,
  });
  assert.equal(r5.pipelineTrigger.status, 'skipped');
  assert.equal(r5.pipelineTrigger.reason, 'trigger_disabled');
  assert.equal(gw.requests.filter((r) => r.url.includes('/ontology/services/')).length, 0);
});

// ---------------------------------------------------------------------------
// 4. Real loopback HTTP E2E: extractAuxPipelineInputs --minutes-only & full mode
// ---------------------------------------------------------------------------

test('extractAuxPipelineInputs --minutes-only refreshes ONLY meeting_minutes.csv and triggers ONLY meeting-minutes-pipeline', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-aux-minutes-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outDir = join(dir, 'pipeline-inputs');
  mkdirSync(outDir, { recursive: true });

  // Pre-seed schedule_events.csv & sales_assets.csv to verify --minutes-only NEVER touches them
  const schedPath = join(outDir, 'schedule_events.csv');
  const assetPath = join(outDir, 'sales_assets.csv');
  writeFileSync(schedPath, 'id,name\nsched-keep,Untouched\n', 'utf8');
  writeFileSync(assetPath, 'id,name\nasset-keep,Untouched\n', 'utf8');
  const pinned = new Date('2025-03-03T00:00:00.000Z');
  utimesSync(schedPath, pinned, pinned);
  utimesSync(assetPath, pinned, pinned);

  const objects = {
    Organization: [
      {
        ref: { type: 'Organization', id: 'org-acc_meishe' },
        properties: { id: 'org-acc_meishe', name: '美设国际物流', aliases: ['美设物流'] },
      },
    ],
    Opportunity: [
      {
        ref: { type: 'Opportunity', id: 'opp-meishe-pilot' },
        properties: { id: 'opp-meishe-pilot', name: '美设 AI 试点', stage: 'qualified' },
      },
    ],
    Evidence: [],
  };
  const links = {
    'opp-meishe-pilot': {
      organization: [{ ref: { type: 'Organization', id: 'org-acc_meishe' } }],
    },
  };

  const gw = await startMockFoundryGateway(t, { objects, links });

  // Build stub lark-cli executable for real subprocess CLI test
  const binDir = join(dir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const larkStub = join(binDir, 'lark-cli');
  writeFileSync(
    larkStub,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'minutes' && args[1] === '+search') {
  console.log(JSON.stringify({
    ok: true,
    data: {
      items: [{ minute_token: 'min_tok_001', title: '美设国际物流 架构对齐会', create_time: '1765324800' }],
    },
  }));
} else if (args[0] === 'minutes' && args[1] === '+detail') {
  console.log(JSON.stringify({
    ok: true,
    data: {
      items: [{ summary: '美设国际物流确认下周启动试点', todos: [{ content: '周五前发 SOW 草案' }] }],
    },
  }));
} else {
  console.error('Unexpected lark-cli call in --minutes-only mode: ' + args.join(' '));
  process.exit(2);
}
`,
    'utf8',
  );
  chmodSync(larkStub, 0o755);

  assert.deepEqual(parseAuxArgs(['--minutes-only', '--no-trigger']), {
    minutesOnly: true,
    taskCompletionsOnly: false,
    dryRun: false,
    triggerPipelines: false,
    forceTrigger: false,
  });

  // Run 1 via real CLI subprocess `--minutes-only`
  const scriptPath = fileURLToPath(new URL('./extract-aux-pipeline-inputs.mjs', import.meta.url));
  const { stdout } = await execFileAsync(process.execPath, [scriptPath, '--minutes-only'], {
    timeout: 15_000,
    env: {
      ...process.env,
      MDN_COMPANY_HOME: dir,
      MDN_PIPELINE_INPUT_DIR: outDir,
      MDN_GATEWAY_URL: gw.url,
      FOUNDRY_DEV_TOKEN: gw.token,
      MDN_LARK_CLI_PATH: larkStub,
    },
  });
  const r1 = JSON.parse(stdout);
  assert.equal(r1.mode, 'minutes-only');
  assert.equal(r1.files.meeting_minutes.rows, 1);
  assert.equal(r1.files.meeting_minutes.newMinutes, 1);
  assert.equal(r1.csvChanges.meeting_minutes.changed, true);
  assert.equal(r1.pipelineTrigger.status, 'ok');
  assert.deepEqual(r1.pipelineTrigger.triggered.map((x) => x.name), ['meeting-minutes-pipeline']);
  assert.equal(r1.pipelineTrigger.triggered[0].pipelineId, '22222222-2222-4222-8222-222222222101');
  assert.ok(!stdout.includes(gw.token), 'Token MUST NOT appear in CLI stdout');

  // Verify schedule_events.csv & sales_assets.csv were NEVER touched and feishu_task_completion_signals.csv was NOT created
  assert.equal(statSync(schedPath).mtimeMs, pinned.getTime());
  assert.equal(statSync(assetPath).mtimeMs, pinned.getTime());
  assert.equal(existsSync(join(outDir, 'feishu_task_completion_signals.csv')), false);

  // Parse the emitted meeting_minutes.csv row and verify advancing-clock idempotency (P1-2!)
  const minCsv = readFileSync(join(outDir, 'meeting_minutes.csv'), 'utf8');
  assert.match(minCsv, /feishu-minute:min_tok_001/);
  const evIdMatch = minCsv.match(/(ev-min-[0-9a-f]{20})/);
  assert.ok(evIdMatch);
  const fixedNow = new Date('2026-12-10T02:00:00.000Z');
  utimesSync(join(outDir, 'meeting_minutes.csv'), pinned, pinned);

  // Run 2 with ADVANCING clock (+60s): deterministic recordedAt === occurredAt (from create_time)
  // MUST produce identical bytes -> changed === false, mtime preserved, 0 service calls!
  gw.clearRequests();
  const rFixed2 = await extractMeetingMinutesOnly({
    homeDir: dir,
    outputDir: outDir,
    gatewayUrl: gw.url,
    token: gw.token,
    larkCli: larkStub,
    now: new Date(fixedNow.getTime() + 60_000),
  });
  assert.equal(rFixed2.csvChanges.meeting_minutes.changed, false);
  assert.equal(statSync(join(outDir, 'meeting_minutes.csv')).mtimeMs, pinned.getTime(), 'Unchanged meeting_minutes.csv MUST preserve mtime on advancing clock');
  assert.equal(rFixed2.pipelineTrigger.status, 'no_change');
  assert.equal(gw.requests.filter((r) => r.url.includes('/ontology/services/')).length, 0);
});

test('P1-2 & P2-3: completed schedule evidence uses deterministic recordedAt across advancing clocks AND --minutes-only matches full-mode duplicate_schedule_evidence filtering', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-aux-dup-sched-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outDir = join(dir, 'pipeline-inputs');
  const salesDir = join(dir, 'sales');
  mkdirSync(salesDir, { recursive: true });

  const objects = {
    Organization: [
      { ref: { type: 'Organization', id: 'org-acc_meishe' }, properties: { id: 'org-acc_meishe', name: '美设国际物流' } },
    ],
    Opportunity: [],
    ScheduleEvent: [
      {
        ref: { type: 'ScheduleEvent', id: 'sched-completed-1' },
        properties: {
          id: 'sched-completed-1',
          name: '美设方案复盘',
          eventKind: 'client_meeting',
          status: 'completed',
          startAt: '2026-12-09T02:00:00.000Z',
          endAt: '2026-12-09T03:00:00.000Z',
          matchedOrganizationId: 'org-acc_meishe',
          sourceVersion: 'fcal:abc123',
        },
      },
    ],
    Evidence: [
      // Duplicate schedule completion evidences for the same scheduleId -> MUST be filtered in BOTH full & --minutes-only!
      {
        ref: { type: 'Evidence', id: 'ev-cal-dup-a' },
        properties: {
          name: 'Dup A',
          kind: 'outreach_activity',
          sourceSystem: 'mdn_schedule_completion',
          sourceRef: 'schedule:sched-dup',
          sourceId: 'sched-dup',
          occurredAt: '2026-12-08T01:00:00.000Z',
          recordedAt: '2026-12-08T01:00:00.000Z',
        },
      },
      {
        ref: { type: 'Evidence', id: 'ev-cal-dup-b' },
        properties: {
          name: 'Dup B',
          kind: 'outreach_activity',
          sourceSystem: 'mdn_schedule_completion',
          sourceRef: 'schedule:sched-dup',
          sourceId: 'sched-dup',
          occurredAt: '2026-12-08T01:00:00.000Z',
          recordedAt: '2026-12-08T01:00:00.000Z',
        },
      },
    ],
    WorkItem: [],
  };
  const gw = await startMockFoundryGateway(t, { objects, outputDir: outDir });
  const emptyRunner = async () => ({ ok: true, stderr: '', stdout: JSON.stringify({ ok: true, data: { items: [] } }) });

  const t1 = new Date('2026-12-10T03:00:00.000Z');
  const personal = await personalCalendarFixture(t, dir);
  const full1 = await extractAuxPipelineInputs({
    homeDir: dir,
    outputDir: outDir,
    salesDir,
    gatewayUrl: gw.url,
    token: gw.token,
    runCommand: emptyRunner,
    inboundConfig: { mode: 'disabled', workItems: [], source: 'test' },
    now: t1,
  });
  assert.equal(full1.files.meeting_minutes.rows, 1, 'Duplicate ev-cal-dup-* excluded; 1 completed schedule evidence kept');
  const csvAfterFull1 = readFileSync(join(outDir, 'meeting_minutes.csv'), 'utf8');
  assert.doesNotMatch(csvAfterFull1, /ev-cal-dup-/);
  assert.match(csvAfterFull1, /2026-12-09T03:00:00\.000Z,2026-12-09T03:00:00\.000Z/, 'recordedAt MUST equal occurredAt (endMs)');

  // Run 2 (full mode, advancing clock +60s): unchanged!
  gw.clearRequests();
  const full2 = await extractAuxPipelineInputs({
    homeDir: dir,
    outputDir: outDir,
    salesDir,
    gatewayUrl: gw.url,
    token: gw.token,
    runCommand: emptyRunner,
    inboundConfig: { mode: 'disabled', workItems: [], source: 'test' },
    now: new Date(t1.getTime() + 60_000),
  });
  assert.deepEqual(personal.requests.map(r => r.url), ['/ontology/query', '/ontology/query']);
  assert.equal(full2.csvChanges.meeting_minutes.changed, false);
  assert.equal(full2.pipelineTrigger.status, 'no_change');
  assert.equal(gw.requests.filter((r) => r.url.includes('/ontology/services/')).length, 0);

  // Run 3 (--minutes-only): ALSO excludes ev-cal-dup-* so duplicate schedule evidence never reappears!
  const minOnly = await extractMeetingMinutesOnly({
    homeDir: dir,
    outputDir: outDir,
    gatewayUrl: gw.url,
    token: gw.token,
    runCommand: emptyRunner,
    now: new Date(t1.getTime() + 120_000),
  });
  const csvAfterMinOnly = readFileSync(join(outDir, 'meeting_minutes.csv'), 'utf8');
  assert.doesNotMatch(csvAfterMinOnly, /ev-cal-dup-/, '--minutes-only MUST filter duplicate_schedule_evidence identically to full mode');
  assert.equal(minOnly.files.meeting_minutes.rows, 0);
});

test('P2-1: extractBoundFeishuCompletions sorts candidates before maxTasks cap and sorts CSV rows by id', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-ftask-sort-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const gA = '33333333-4444-4555-8666-0000000000aa';
  const gB = '33333333-4444-4555-8666-0000000000bb';
  const gC = '33333333-4444-4555-8666-0000000000cc';
  const itemsOrder1 = [
    { ref: { type: 'WorkItem', id: 'wi-c' }, properties: { status: 'todo', sourceSystem: 'feishu_task', sourceId: gC } },
    { ref: { type: 'WorkItem', id: 'wi-a' }, properties: { status: 'todo', sourceSystem: 'feishu_task', sourceId: gA } },
    { ref: { type: 'WorkItem', id: 'wi-b' }, properties: { status: 'todo', sourceSystem: 'feishu_task', sourceId: gB } },
  ];
  const itemsOrder2 = [itemsOrder1[1], itemsOrder1[2], itemsOrder1[0]];

  const runCmd = async (_cmd, args) => {
    const params = JSON.parse(args[args.indexOf('--params') + 1]);
    return {
      ok: true,
      stderr: '',
      stdout: JSON.stringify({ ok: true, data: { task: { guid: params.task_guid, status: 'done', completed_at: '1796812345000' } } }),
    };
  };

  const r1 = await extractBoundFeishuCompletions('tok', {
    mode: 'all_linked',
    maxTasks: 2,
    outputDir: dir,
    gatewayUrl: 'http://127.0.0.1:4780',
    fetchImpl: async () => ({ ok: true, json: async () => ({ items: itemsOrder1 }) }),
    runCommand: runCmd,
  });
  assert.equal(r1.scopedWorkItems, 2);
  assert.equal(r1.csvChange.changed, true);

  // Shuffled gateway order with same maxTasks=2 selects the EXACT same sorted candidates (wi-a, wi-b) and writes identical bytes!
  const r2 = await extractBoundFeishuCompletions('tok', {
    mode: 'all_linked',
    maxTasks: 2,
    outputDir: dir,
    gatewayUrl: 'http://127.0.0.1:4780',
    fetchImpl: async () => ({ ok: true, json: async () => ({ items: itemsOrder2 }) }),
    runCommand: runCmd,
  });
  assert.equal(r2.csvChange.changed, false);
  assert.deepEqual(r2.completedWorkItems, r1.completedWorkItems);
  assert.ok(!r2.completedWorkItems.includes('wi-c'), 'Sorted cap maxTasks=2 keeps wi-a and wi-b deterministically');
});

test('extractAuxPipelineInputs full mode triggers changed aux pipelines in exact order and skips unchanged runs (including sales_assets.csv)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-aux-full-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outDir = join(dir, 'pipeline-inputs');
  const salesDir = join(dir, 'sales');
  mkdirSync(salesDir, { recursive: true });
  writeFileSync(join(salesDir, '01-capability-sheet.md'), '# Capability Sheet v1\n', 'utf8');

  const guid = '22222222-3333-4444-8555-666666666661';
  const objects = {
    Organization: [
      { ref: { type: 'Organization', id: 'org-acc_meishe' }, properties: { id: 'org-acc_meishe', name: '美设国际物流' } },
    ],
    Opportunity: [],
    ScheduleEvent: [],
    Evidence: [],
    WorkItem: [
      { ref: { type: 'WorkItem', id: 'wi-test-1' }, properties: { name: '测试待办', status: 'todo', sourceSystem: 'feishu_task', sourceId: guid } },
    ],
  };
  const gw = await startMockFoundryGateway(t, { objects, outputDir: outDir });

  const mockRunCommand = async (_cmd, args) => {
    if (args[0] === 'calendar') {
      return { ok: true, stderr: '', stdout: JSON.stringify({ ok: true, data: { items: [] } }) };
    }
    if (args[0] === 'minutes' && args[1] === '+search') {
      return { ok: true, stderr: '', stdout: JSON.stringify({ ok: true, data: { items: [] } }) };
    }
    if (args[0] === 'task') {
      return {
        ok: true,
        stderr: '',
        stdout: JSON.stringify({ ok: true, data: { task: { guid, status: 'done', completed_at: '1796812345000' } } }),
      };
    }
    throw new Error(`Unexpected command ${args.join(' ')}`);
  };

  // Run 1: all 4 CSVs newly written -> triggered in exact order:
  // feishu-bound-task-completion -> meeting-minutes -> schedule-events -> sales-assets
  const personal = await personalCalendarFixture(t, dir);
  const r1 = await extractAuxPipelineInputs({
    homeDir: dir,
    outputDir: outDir,
    salesDir,
    gatewayUrl: gw.url,
    token: gw.token,
    runCommand: mockRunCommand,
    inboundConfig: { mode: 'all_linked', workItems: null, source: 'test' },
    now: new Date('2026-12-10T03:00:00Z'),
  });
  assert.equal(r1.pipelineTrigger.status, 'ok');
  assert.deepEqual(r1.pipelineTrigger.triggered.map((x) => x.name), [
    'feishu-bound-task-completion-pipeline',
    'meeting-minutes-pipeline',
    'schedule-events-pipeline',
    'sales-assets-pipeline',
  ]);

  assert.deepEqual(gw.requests.filter(r => r.url.endsWith('/run_pipeline')).map(r => r.body.reuseScheduledBuild),
    [undefined, undefined, true, undefined]);
  // Run 2 (later timestamp, NO data or file changes): sales_assets.csv uses file mtime (NOT nowIso),
  // so ALL 4 CSVs remain unchanged -> ZERO run_pipeline calls!
  gw.clearRequests();
  const r2 = await extractAuxPipelineInputs({
    homeDir: dir,
    outputDir: outDir,
    salesDir,
    gatewayUrl: gw.url,
    token: gw.token,
    runCommand: mockRunCommand,
    inboundConfig: { mode: 'all_linked', workItems: null, source: 'test' },
    now: new Date('2026-12-10T06:00:00Z'),
  });
  assert.deepEqual(personal.requests.map(r => r.url), ['/ontology/query', '/ontology/query']);
  assert.equal(r2.csvChanges.feishu_task_completion_signals.changed, false);
  assert.equal(r2.csvChanges.meeting_minutes.changed, false);
  assert.equal(r2.csvChanges.schedule_events.changed, false);
  assert.equal(r2.csvChanges.sales_assets.changed, false);
  assert.equal(r2.pipelineTrigger.status, 'no_change');
  assert.equal(gw.requests.filter((r) => r.url.includes('/ontology/services/')).length, 0);
});

test('extractAuxPipelineInputs --task-completions-only triggers ONLY feishu-bound-task-completion-pipeline when changed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-aux-tasks-only-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outDir = join(dir, 'pipeline-inputs');
  const guid = '22222222-3333-4444-8555-666666666699';

  const objects = {
    WorkItem: [
      {
        ref: { type: 'WorkItem', id: 'wi-task-only-1' },
        properties: { name: '待办测试', status: 'todo', sourceSystem: 'feishu_task', sourceId: guid },
      },
    ],
  };
  const gw = await startMockFoundryGateway(t, { objects });

  const binDir = join(dir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const larkStub = join(binDir, 'lark-cli');
  writeFileSync(
    larkStub,
    `#!/usr/bin/env node
console.log(JSON.stringify({ ok: true, data: { task: { guid: ${JSON.stringify(guid)}, status: 'done', completed_at: '1796812345000' } } }));
`,
    'utf8',
  );
  chmodSync(larkStub, 0o755);

  const scriptPath = fileURLToPath(new URL('./extract-aux-pipeline-inputs.mjs', import.meta.url));
  const env = {
    ...process.env,
    MDN_COMPANY_HOME: dir,
    MDN_PIPELINE_INPUT_DIR: outDir,
    MDN_GATEWAY_URL: gw.url,
    FOUNDRY_DEV_TOKEN: gw.token,
    MDN_LARK_CLI_PATH: larkStub,
  };

  // Run 1: new completion signal -> writes feishu_task_completion_signals.csv and triggers feishu-bound-task-completion-pipeline
  const { stdout: out1 } = await execFileAsync(process.execPath, [scriptPath, '--task-completions-only'], { timeout: 15_000, env });
  const r1 = JSON.parse(out1);
  assert.equal(r1.status, 'extracted');
  assert.equal(r1.csvChanges.feishu_task_completion_signals.changed, true);
  assert.equal(r1.pipelineTrigger.status, 'ok');
  assert.deepEqual(r1.pipelineTrigger.triggered.map((x) => x.name), ['feishu-bound-task-completion-pipeline']);
  assert.equal(existsSync(join(outDir, 'meeting_minutes.csv')), false);
  assert.equal(existsSync(join(outDir, 'schedule_events.csv')), false);

  // Run 2: unchanged -> 0 service calls
  gw.clearRequests();
  const { stdout: out2 } = await execFileAsync(process.execPath, [scriptPath, '--task-completions-only'], { timeout: 15_000, env });
  const r2 = JSON.parse(out2);
  assert.equal(r2.csvChanges.feishu_task_completion_signals.changed, false);
  assert.equal(r2.pipelineTrigger.status, 'no_change');
  assert.equal(gw.requests.filter((r) => r.url.includes('/ontology/services/')).length, 0);
});

// ---------------------------------------------------------------------------
// 5. Bash 3.2 Runner E2E: run-seo-geo-extract.sh token loading & arg forwarding
// ---------------------------------------------------------------------------

test('run-seo-geo-extract.sh resolves token from $MDN_COMPANY_HOME/env silently and forwards CLI args', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-seo-runner-sh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const secret = 'tok_runner_env_secret_9876543210';
  writeFileSync(join(dir, 'env'), `# comment\nFOUNDRY_DEV_TOKEN="${secret}"\n`, 'utf8');
  const stubScript = join(dir, 'stub-extractor.mjs');
  writeFileSync(
    stubScript,
    `console.log(JSON.stringify({ argv: process.argv.slice(2), hasToken: process.env.FOUNDRY_DEV_TOKEN === ${JSON.stringify(secret)} }));\n`,
    'utf8',
  );

  const runnerPath = resolve(import.meta.dirname, '..', 'deploy', 'run-seo-geo-extract.sh');
  const cleanEnv = { ...process.env };
  delete cleanEnv.MDN_OPERATOR_TOKEN;
  delete cleanEnv.FOUNDRY_DEV_TOKEN;
  delete cleanEnv.EIGOS_DEV_TOKEN;

  const { stdout, stderr } = await execFileAsync(
    '/bin/bash',
    [runnerPath, '--no-trigger', '--no-tsp-ingest'],
    {
      timeout: 10_000,
      env: {
        ...cleanEnv,
        MDN_COMPANY_HOME: dir,
        MDN_SEO_GEO_EXTRACTOR_SCRIPT: stubScript,
        NODE_BIN: process.execPath,
      },
    },
  );
  assert.ok(!stdout.includes(secret), 'Runner stdout MUST NEVER echo operator token');
  assert.ok(!stderr.includes(secret), 'Runner stderr MUST NEVER echo operator token');
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.hasToken, true, 'Runner must export token from $MDN_COMPANY_HOME/env');
  assert.ok(parsed.argv.includes('--no-trigger'));
  assert.ok(parsed.argv.includes('--no-tsp-ingest'));
});

test('P1-3 & P2-4: run-seo-geo-extract.sh enforces env precedence, export/comments/mismatched quotes, never shadows tokens.json, and handles PATH="" under Bash 3.2 set -u', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-seo-runner-hardening-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const runnerPath = resolve(import.meta.dirname, '..', 'deploy', 'run-seo-geo-extract.sh');
  const stubScript = join(dir, 'stub-extractor.mjs');
  writeFileSync(
    stubScript,
    `console.log(JSON.stringify({
      op: process.env.MDN_OPERATOR_TOKEN ?? null,
      foundry: process.env.FOUNDRY_DEV_TOKEN ?? null,
      eigos: process.env.EIGOS_DEV_TOKEN ?? null,
    }));\n`,
    'utf8',
  );

  const cleanEnv = { ...process.env };
  delete cleanEnv.MDN_OPERATOR_TOKEN;
  delete cleanEnv.FOUNDRY_DEV_TOKEN;
  delete cleanEnv.EIGOS_DEV_TOKEN;

  // 1. EIGOS_DEV_TOKEN before MDN_OPERATOR_TOKEN, export prefix, leading whitespace, inline comments, CRLF, AND PATH=""
  const opSecret = 'tok_op_precedence_wins_8888';
  const eigosSecret = 'tok_eigos_lower_prec_1111';
  writeFileSync(
    join(dir, 'env'),
    [
      '  EIGOS_DEV_TOKEN=' + eigosSecret + ' # earlier lower-priority line',
      '  export  MDN_OPERATOR_TOKEN="' + opSecret + '" # highest priority',
    ].join('\r\n') + '\r\n',
    'utf8',
  );
  const { stdout: out1, stderr: err1 } = await execFileAsync('/bin/bash', [runnerPath], {
    timeout: 10_000,
    env: {
      ...cleanEnv,
      PATH: '', // P2-4: empty PATH under macOS Bash 3.2 set -u MUST NOT throw unbound variable!
      MDN_COMPANY_HOME: dir,
      MDN_SEO_GEO_EXTRACTOR_SCRIPT: stubScript,
      NODE_BIN: process.execPath,
    },
  });
  assert.equal(err1, '');
  const p1 = JSON.parse(out1);
  assert.equal(p1.op, opSecret, 'MDN_OPERATOR_TOKEN MUST win over earlier EIGOS_DEV_TOKEN');
  assert.equal(p1.eigos, null);

  // 2. Mismatched quotes preserved verbatim (never strip mismatched " + ')
  writeFileSync(join(dir, 'env'), 'export FOUNDRY_DEV_TOKEN="mismatched_tok\'\n', 'utf8');
  const { stdout: out2 } = await execFileAsync('/bin/bash', [runnerPath], {
    timeout: 10_000,
    env: {
      ...cleanEnv,
      MDN_COMPANY_HOME: dir,
      MDN_SEO_GEO_EXTRACTOR_SCRIPT: stubScript,
      NODE_BIN: process.execPath,
    },
  });
  assert.equal(JSON.parse(out2).foundry, '"mismatched_tok\'');

  // 3. When tokens.json exists alongside env, runner MUST NOT pre-export env so tokens.json rotation wins
  const rotatedSecret = 'tok_rotated_tokens_json_abc123456';
  writeFileSync(
    join(dir, 'tokens.json'),
    JSON.stringify({ tokens: { operator: { token: rotatedSecret } } }),
    'utf8',
  );
  const resolveStub = join(dir, 'stub-resolve.mjs');
  const helperHref = new URL('./foundry-pipeline-trigger.mjs', import.meta.url).href;
  writeFileSync(
    resolveStub,
    `import { resolveGatewayOperatorToken } from ${JSON.stringify(helperHref)};
console.log(JSON.stringify({
  envPreExported: Boolean(process.env.MDN_OPERATOR_TOKEN || process.env.FOUNDRY_DEV_TOKEN || process.env.EIGOS_DEV_TOKEN),
  resolvedMatchesRotated: resolveGatewayOperatorToken({ homeDir: process.env.MDN_COMPANY_HOME }) === ${JSON.stringify(rotatedSecret)},
}));\n`,
    'utf8',
  );
  const { stdout: out3 } = await execFileAsync('/bin/bash', [runnerPath], {
    timeout: 10_000,
    env: {
      ...cleanEnv,
      MDN_COMPANY_HOME: dir,
      MDN_SEO_GEO_EXTRACTOR_SCRIPT: resolveStub,
      NODE_BIN: process.execPath,
    },
  });
  assert.ok(!out3.includes(rotatedSecret));
  const p3 = JSON.parse(out3);
  assert.equal(p3.envPreExported, false, 'Runner MUST NOT shadow tokens.json by pre-exporting env');
  assert.equal(p3.resolvedMatchesRotated, true, 'resolveGatewayOperatorToken MUST pick rotated tokens.json over env');
});

test('完整自动采集的触发失败和部分成功均返回失败，不改变显式单独采集与手工行为', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aux-trigger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await personalCalendarFixture(t, dir);
  const lark = join(dir, 'lark');
  writeFileSync(lark, `#!/bin/bash
echo '{"ok":true,"data":{"items":[]}}'
`, { mode: 0o700 });
  const invoke = (gateway, args = []) => execFileAsync(process.execPath,
    [join(import.meta.dirname, 'extract-aux-pipeline-inputs.mjs'), ...args], {
      timeout: 15_000,
      env: { ...process.env, MDN_COMPANY_HOME: dir, MDN_GATEWAY_URL: gateway.url,
        MDN_PIPELINE_INPUT_DIR: join(dir, randomUUID()), MDN_OPERATOR_TOKEN: gateway.token,
        MDN_FEISHU_TASK_PILOT_WORK_ITEMS: 'none', FORGE_SALES_DIR: dir, MDN_LARK_CLI_PATH: lark },
    });
  const failed = await startMockFoundryGateway(t, { pipelines: [] });
  const partial = await startMockFoundryGateway(t, { pipelines: [
    { name: 'meeting-minutes-pipeline', version: '1.0.0', id: randomUUID(), definition: {
      inputs: [{ alias: 'minutes', connectionName: 'meeting-minutes-csv' }] } },
  ] });
  for (const [gateway, expected] of [[failed, 'error'], [partial, 'partial']]) {
    await assert.rejects(invoke(gateway), err => err.code === 1 &&
      JSON.parse(err.stdout).pipelineTrigger.status === expected && !err.stdout.includes(gateway.token));
  }
  assert.equal(JSON.parse((await invoke(failed, ['--no-trigger'])).stdout).pipelineTrigger.status, 'skipped');
  assert.equal(JSON.parse((await invoke(failed, ['--force-trigger'])).stdout).pipelineTrigger.status, 'error');
  assert.equal(JSON.parse((await invoke(failed, ['--minutes-only'])).stdout).pipelineTrigger.status, 'error');
});

test('只有自动完整采集要求有效原生 ID、明确成功并且无隔离的回执', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aux-build-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await personalCalendarFixture(t, dir);
  let override = {};
  const outputDir = join(dir, 'pipeline-inputs');
  const gw = await startMockFoundryGateway(t, { outputDir, buildOverride: () => override });
  const run = (forceTrigger = false) => {
    rmSync(outputDir, { recursive: true, force: true });
    return extractAuxPipelineInputs({ homeDir: dir, outputDir,
      salesDir: dir, gatewayUrl: gw.url, token: gw.token, forceTrigger, inboundConfig: { mode: 'disabled' },
      runCommand: async () => ({ ok: true, stdout: '{"ok":true,"data":{"items":[]}}' }) });
  };
  assert.equal((await run()).pipelineTrigger.status, 'ok');
  for (override of [{ state: undefined }, { quarantinedRows: undefined }, { quarantinedRows: '0' },
    { state: 'running' }, { status: 'failed' }, { id: 'invalid' }, { pipelineId: randomUUID() }, { partial: true },
    { state: undefined, quarantinedRows: undefined, pipelineId: undefined, mode: undefined }]) {
    assert.equal((await run()).pipelineTrigger.status, 'error');
  }
  assert.equal((await run(true)).pipelineTrigger.status, 'ok');
});

test('自动采集即使输入未变化也须报告日历和妙记失败，不替换失败源文件或触发其构建', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aux-warning-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await personalCalendarFixture(t, dir);
  const gw = await startMockFoundryGateway(t, { outputDir: join(dir, 'pipeline-inputs') });
  const lark = join(dir, 'lark');
  const output = join(dir, 'pipeline-inputs');
  const invoke = () => execFileAsync(process.execPath, [join(import.meta.dirname, 'extract-aux-pipeline-inputs.mjs')], {
    timeout: 15_000, env: { ...process.env, MDN_COMPANY_HOME: dir, MDN_GATEWAY_URL: gw.url,
      MDN_PIPELINE_INPUT_DIR: output, MDN_OPERATOR_TOKEN: gw.token, MDN_FEISHU_TASK_PILOT_WORK_ITEMS: 'none',
      FORGE_SALES_DIR: dir, MDN_LARK_CLI_PATH: lark },
  });
  const stub = (source, failure) => writeFileSync(lark, `#!/bin/bash
if [[ "$1" == ${source} ]]; then
  ${failure}
elif [[ "$1" == calendar ]]; then echo '{"ok":true,"identity":"user","data":[],"meta":{}}'
else echo '{"ok":true,"identity":"user","data":{"items":[],"has_more":false,"page_token":"tail"}}'
fi
`, { mode: 0o700 });
  stub('never', 'exit 1');
  await invoke();
  assert.equal(JSON.parse((await invoke()).stdout).pipelineTrigger.status, 'no_change');
  for (const [source, file] of [['calendar', 'schedule_events.csv'], ['minutes', 'meeting_minutes.csv']]) {
    const path = join(output, file);
    const before = readFileSync(path);
    for (const failure of ['echo private-message >&2; exit 1', 'echo \'{"ok":true,"data":{"items":[],"truncated":true}}\'']) {
      stub(source, failure);
      gw.clearRequests();
      await assert.rejects(invoke(), err => err.code === 1 && !err.stdout.includes('private-message') &&
        !err.stderr.includes('private-message') && JSON.parse(err.stdout).pipelineTrigger.status === 'no_change');
      assert.deepEqual(readFileSync(path), before);
      writeFileSync(path, 'prior');
      await assert.rejects(invoke(), err => err.code === 1);
      assert.equal(readFileSync(path, 'utf8'), 'prior');
      assert.equal(gw.requests.filter(r => r.url.endsWith('/run_pipeline')).length, 0);
      writeFileSync(path, before);
    }
  }
});

test('已授权空产物和独立任务提示不阻断采集，但未裁决空产物必须保留原文件', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aux-approved-empty-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await personalCalendarFixture(t, dir);
  const gw = await startMockFoundryGateway(t, { outputDir: join(dir, 'pipeline-inputs') });
  const outputDir = join(dir, 'pipeline-inputs');
  const state = join(dir, 'state');
  mkdirSync(state);
  writeFileSync(join(state, 'feishu-task-inbound-allowlist.json'), '{"invalid":true}');
  const allow = allowEmptyArtifactQuarantine => writeFileSync(join(state, 'minutes-adjudications.json'),
    JSON.stringify({ version: 1, allowEmptyArtifactQuarantine, adjudications: {} }), { mode: 0o600 });
  const run = () => extractAuxPipelineInputs({ homeDir: dir, outputDir, salesDir: dir, gatewayUrl: gw.url, token: gw.token,
    runCommand: async (_, args) => {
      const data = args[0] === 'calendar' ? [] : args[1] === '+search'
        ? { items: [{ token: 'minute-a' }], has_more: false, page_token: 'last' }
        : args[1] === 'minutes' ? { minute: { token: 'minute-a', create_time: '1760000000000', title: '讨论', status: 0 } }
          : { minutes: [{ minute_token: 'minute-a', title: '讨论', artifacts: { summary: '', todos: [] } }] };
      return { ok: true, stdout: JSON.stringify({ ok: true, identity: 'user', data, meta: {}, _notice: 'fixture' }) };
    } });
  allow(true);
  const result = await run();
  assert.equal(result.pipelineTrigger.status, 'ok');
  assert.equal(result.csvChanges.meeting_minutes.changed, true);
  assert.equal(result.warnings.length, 2);
  assert.match(result.warnings[0], /empty upstream artifact/);
  assert.match(result.warnings[1], /task status unverified/);
  allow(false);
  const path = join(outputDir, 'meeting_minutes.csv');
  writeFileSync(path, 'prior');
  writeFileSync(join(dir, '01-capability-sheet.md'), 'fixture');
  const blocked = await run();
  assert.equal(readFileSync(path, 'utf8'), 'prior');
  assert.equal(blocked.csvChanges.meeting_minutes.skipped, true);
  assert.deepEqual(blocked.pipelineTrigger.triggered.map(build => build.name), ['sales-assets-pipeline']);
});

test('自动日历遇到残缺、无效时间或冲突观测须非零退出并保留日程和妙记', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'aux-agenda-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await personalCalendarFixture(t, dir);
  const gw = await startMockFoundryGateway(t, { outputDir: join(dir, 'pipeline-inputs') });
  const lark = join(dir, 'lark');
  const output = join(dir, 'pipeline-inputs');
  const invoke = events => {
    writeFileSync(lark, `#!/bin/bash
if [[ "$1" == calendar ]]; then echo '${JSON.stringify({ ok: true, identity: 'user', data: events, meta: {} })}'
else echo '{"ok":true,"identity":"user","data":{"items":[],"has_more":false}}'; fi
`, { mode: 0o700 });
    return execFileAsync(process.execPath, [join(import.meta.dirname, 'extract-aux-pipeline-inputs.mjs')], {
      timeout: 15_000, env: { ...process.env, MDN_COMPANY_HOME: dir, MDN_GATEWAY_URL: gw.url,
        MDN_PIPELINE_INPUT_DIR: output, MDN_OPERATOR_TOKEN: gw.token, MDN_FEISHU_TASK_PILOT_WORK_ITEMS: 'none',
        FORGE_SALES_DIR: dir, MDN_LARK_CLI_PATH: lark },
    });
  };
  const event = { calendarId: 'cal', eventId: 'a', title: '项目会',
    startTime: { datetime: '2026-12-22T10:00:00+08:00', timezone: 'Asia/Shanghai' },
    endTime: { datetime: '2026-12-22T11:00:00+08:00', timezone: 'Asia/Shanghai' } };
  const result = await invoke([event, { eventId: 'b', title: '私人' }, { eventId: 'c', status: 'cancelled' }]);
  assert.equal(JSON.parse(result.stdout).csvChanges.schedule_events.rows, 1);
  const paths = ['schedule_events.csv', 'meeting_minutes.csv'].map(file => join(output, file));
  for (const path of paths) writeFileSync(path, 'previous');
  gw.clearRequests();
  for (const events of [[{}], [event, { ...event, title: '私人' }], [event, { ...event, endTime: '2026-12-22T04:00:00Z' }],
    ...[{ calendarId: undefined }, { eventId: undefined }, { title: undefined }, { startTime: undefined }, { endTime: undefined },
      { startTime: { date: 'bad' } }, { startTime: { date: '2026-02-30' } }, { endTime: { timestamp: 'NaN' } },
      { endTime: event.startTime }, { startTime: '2026-12-23T02:00:00Z' }].map(change => [{ ...event, ...change }])]) {
    await assert.rejects(invoke(events), err => {
      const changes = JSON.parse(err.stdout).csvChanges;
      return err.code === 1 && changes.schedule_events.skipped && changes.meeting_minutes.skipped;
    });
    for (const path of paths) assert.equal(readFileSync(path, 'utf8'), 'previous');
  }
  assert.equal(gw.requests.filter(r => r.url.endsWith('/run_pipeline')).length, 0);
});

test('通讯隔离时保留 CRM 成功和原构建，辅助采集失败时独立资产仍只运行一次', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'company-trigger-partial-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outputDir = join(dir, 'pipeline-inputs');
  const objects = { CommunicationIntake: [{ ref: { type: 'CommunicationIntake', id: 'communication-1' },
    properties: { id: 'communication-1', name: '入站', channel: 'feishu_im', triageState: 'ingested' } }] };
  const gw = await startMockFoundryGateway(t, {
    outputDir, objects,
    buildOverride: (body, build) => body.inputSnapshots.comm ? { emittedRows: 0, quarantinedRows: 1, indexTxIds: [],
      visibility: { ...build.visibility, state: 'no_change', appliedAt: null } } :
      body.inputSnapshots.schedules ? { release: 'e'.repeat(64) } : {},
  });
  const opts = { homeDir: dir, outputDir, gatewayUrl: gw.url, token: gw.token };
  const comm = await extractPipelineInputs({ ...opts, crmOnly: true });
  assert.equal(comm.pipelineTrigger.status, 'partial');
  assert.equal(comm.pipelineTrigger.triggered.length, 3);
  assert.equal(comm.pipelineTrigger.errors.length, 1);
  assert.equal(comm.pipelineTrigger.errors[0].buildId, comm.pipelineTrigger.triggered[2].buildId);
  assert.equal(comm.pipelineTrigger.errors[0].quarantinedRows, 1);
  assert.equal(gw.requests.filter(r => r.url.endsWith('/run_pipeline')).length, 3);
  gw.clearRequests();
  await personalCalendarFixture(t, dir);
  const aux = { ...opts, salesDir: dir, inboundConfig: { mode: 'disabled' },
    runCommand: async () => ({ ok: true, stdout: '{"ok":true,"data":{"items":[]}}' }) };
  const partial = await extractAuxPipelineInputs(aux);
  assert.equal(partial.pipelineTrigger.status, 'partial');
  assert.deepEqual(partial.pipelineTrigger.errors.map(e => e.pipeline), ['schedule-events-pipeline']);
  assert.deepEqual(partial.pipelineTrigger.triggered.map(e => e.name), ['meeting-minutes-pipeline', 'sales-assets-pipeline']);
  assert.equal(gw.requests.filter(r => r.url.endsWith('/run_pipeline')).length, 3);
  gw.clearRequests();
  const forced = await extractAuxPipelineInputs({ ...aux, forceTrigger: true });
  assert.equal(forced.pipelineTrigger.status, 'ok');
  assert.equal(gw.requests.filter(r => r.url.endsWith('/run_pipeline')).length, 3);
  assert.ok(gw.requests.every(r => !Object.hasOwn(r.body, 'reuseScheduledBuild') && !r.url.includes('/health')));
});

test('混合批次的通讯中止有失败回执，两个 CRM 成功均保留，通讯不确认投影', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'company-trigger-aborted-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outputDir = join(dir, 'pipeline-inputs');
  const objects = { CommunicationIntake: [{ ref: { type: 'CommunicationIntake', id: 'communication-1' },
    properties: { id: 'communication-1', name: '入站', channel: 'feishu_im', triageState: 'ingested' } }] };
  let original;
  const gw = await startMockFoundryGateway(t, { outputDir, objects,
    buildOverride(body, build) {
      if (!body.inputSnapshots.comm) return {};
      original = build;
      return { state: 'aborted', emittedRows: 0, quarantinedRows: 1, indexTxIds: [],
        visibility: { ...build.visibility, state: 'aborted', appliedAt: null } };
    },
  });
  const { pipelineTrigger } = await extractPipelineInputs({ homeDir: dir, outputDir, gatewayUrl: gw.url,
    token: gw.token, crmOnly: true });
  assert.equal(pipelineTrigger.status, 'partial');
  assert.deepEqual(pipelineTrigger.triggered.map(i => i.name), ['crm-organizations-pipeline', 'crm-persons-pipeline']);
  assert.equal(pipelineTrigger.errors.length, 1);
  const [issue] = pipelineTrigger.errors;
  assert.equal(issue.pipeline, 'comm-intake-pipeline');
  assert.equal(issue.buildId, original.id);
  assert.equal(issue.buildStatus, 'aborted');
  assert.equal(issue.sourceSnapshotId, original.inputSnapshotIds[0]);
  assert.equal(issue.quarantinedRows, 1);
  assert.equal(gw.requests.filter(r => r.url.endsWith('/run_pipeline')).length, 3);
  assert.ok(gw.requests.at(-1).url.endsWith('/run_pipeline'));
});
