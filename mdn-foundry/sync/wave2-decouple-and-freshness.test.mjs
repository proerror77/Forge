import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readSafeJsonSync, writeAtomicJsonSync } from '../deploy/lib/atomic-store.mjs';
import {
  activateD1Pipelines,
  COMM_INTAKE_SEED_HEADERS,
} from '../deploy/activate-d1-pipelines.mjs';
import { collectAndIngest, collectGmailChannel } from './collect-comm-intake.mjs';
import {
  commHeaders,
  extractPipelineInputs,
  QUIET_INTAKE_RECEIPT_MAX_AGE_MS,
  verifyCommSnapshot,
} from './extract-pipeline-inputs.mjs';
import {
  readFreshUnifiedChannelSnapshot,
  summarizeWechatCoverage,
  writeUnifiedChannelSnapshot,
} from './unified-channel-bus.mjs';
import {
  extractMeetingMinutesOnly,
  isTransientLarkMinutesFailure,
  verifyAuxSnapshot,
} from './extract-aux-pipeline-inputs.mjs';
import { companyFailureCode, verifyCompanyInput } from './verify-company-input.mjs';
import { extractSeoGeoInputs } from './extract-seo-geo-inputs.mjs';
import { runIntegrity } from './wechat-integrity.mjs';
import {
  clearPipelineCache,
  ingestViaPipeline,
  PERSONAL_FRESHNESS_KEEPALIVE_MS,
  personalRowsCsv,
} from '../../personal-foundry/sync/personal-pipeline-ingest.mjs';
import { verifyBillingInput } from '../../personal-foundry/sync/verify-billing-input.mjs';

function setupSignedReceiptHome(t, { ontology = 'MDNCompany', release = 'a'.repeat(64), pipelines = [] } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'mdn-wave2-home-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const inputDir = join(home, 'pipeline-inputs');
  const stateDir = join(home, 'state');
  const receiptsDir = join(home, 'pipeline-receipts');
  const signerDir = join(receiptsDir, 'signer');
  const verifiedDir = join(receiptsDir, 'verified');
  mkdirSync(inputDir, { mode: 0o755 });
  mkdirSync(stateDir, { mode: 0o700 });
  mkdirSync(receiptsDir, { mode: 0o755 });
  mkdirSync(signerDir, { mode: 0o700 });
  mkdirSync(verifiedDir, { mode: 0o700 });

  const keyPair = generateKeyPairSync('ed25519');
  writeFileSync(join(receiptsDir, 'collector-public.pem'), keyPair.publicKey.export({ type: 'spki', format: 'pem' }), {
    mode: 0o644,
  });
  writeFileSync(join(signerDir, 'collector.pem'), keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    mode: 0o600,
  });

  const bindings = pipelines.map(([pipeline, connection, file]) => ({
    pipeline,
    connection,
    inputPath: join(inputDir, file),
    definitionDigest: 'd'.repeat(64),
    scheduleId: randomUUID(),
    pipelineId: randomUUID(),
    connectionId: randomUUID(),
  }));

  const manifest = {
    owner: 'sonic',
    actor: 'operator',
    ontology,
    release,
    bindings,
  };
  const writeManifest = (next = manifest) =>
    writeFileSync(join(signerDir, 'bindings.json'), JSON.stringify(next, null, 2), { mode: 0o600 });
  writeManifest();

  return { home, inputDir, stateDir, receiptsDir, signerDir, verifiedDir, bindings, manifest, writeManifest };
}

test('Wave 2 [P0-2]: decoupled cloud comm vs wechat comm_wechat CSVs, quiet-tick receipt refresh (full-scan & watermarkShortCircuited), and verifyCompanyInput comm/comm_wechat', async t => {
  const release = 'b'.repeat(64);
  const fx = setupSignedReceiptHome(t, {
    ontology: 'MDNCompany',
    release,
    pipelines: [
      ['comm-intake-pipeline', 'comm-intake-csv', 'comm_intake.csv'],
      ['comm-intake-wechat-pipeline', 'comm-intake-wechat-csv', 'comm_intake_wechat.csv'],
    ],
  });

  let watermarkToken = 'wm-seq-100';
  let advanceMidReceiptCheck = false;
  let loseWatermark = false;
  let advanceOnBuild = false;
  let watermarkCalls = 0;
  const triggeredPipelines = [];

  const existingIntakes = [
    {
      ref: { type: 'CommunicationIntake', id: 'comm-in-cloud-1' },
      revision: 1,
      properties: {
        id: 'comm-in-cloud-1',
        name: 'Cloud Feishu Lead',
        channel: 'feishu_im',
        sourceId: 'fs-1',
        projectKey: 'proj-cloud',
        triageState: 'ingested',
        occurredAt: '2026-12-29T10:00:00Z',
      },
    },
    {
      ref: { type: 'CommunicationIntake', id: 'comm-in-wx-1' },
      revision: 1,
      properties: {
        id: 'comm-in-wx-1',
        name: 'WeChat Client Lead',
        channel: 'wechat',
        sourceId: 'wx-1',
        projectKey: 'proj-wx',
        triageState: 'ingested',
        occurredAt: '2026-12-29T11:00:00Z',
      },
    },
  ];

  const scope = { owner: 'sonic', ontology: 'MDNCompany' };
  const classification = { sensitivity: 'INTERNAL', compartments: [] };
  const snapshots = new Map();
  const builds = new Map();
  const indexes = new Map();
  const pipelineDefs = [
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
      version: '1.0.1',
      ...scope,
      createdBy: scope.owner,
      targetDatasource: 'CommIntakeSource',
      definitionDigest: 'd'.repeat(64),
      definition: { primaryInput: 'comm', inputs: [{ alias: 'comm', connectionName: 'comm-intake-csv' }] },
    },
    {
      id: '11111111-1111-4111-8111-111111111104',
      name: 'comm-intake-wechat-pipeline',
      version: '1.0.0',
      ...scope,
      createdBy: scope.owner,
      targetDatasource: 'CommIntakeSource',
      definitionDigest: 'e'.repeat(64),
      definition: { primaryInput: 'comm_wechat', inputs: [{ alias: 'comm_wechat', connectionName: 'comm-intake-wechat-csv' }] },
    },
  ];

  const gw = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    if (req.url === '/health?strict=1') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', ontologyRelease: release }));
      return;
    }
    if (req.url === '/ontology/watermarks') {
      watermarkCalls += 1;
      if (loseWatermark && watermarkCalls >= 2) return res.writeHead(503).end();
      if (advanceMidReceiptCheck && watermarkCalls >= 2) {
        watermarkToken = 'wm-seq-advanced-999';
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ watermarkToken, release }));
      return;
    }
    if (req.url === '/ontology/query') {
      const items = body.query?.type === 'CommunicationIntake' ? existingIntakes : [];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items }));
      return;
    }
    if (req.url === '/ontology/services/list_pipelines') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items: pipelineDefs }));
      return;
    }
    if (req.url === '/ontology/services/capture_input_snapshot') {
      const fileMap = {
        'crm-org-csv': 'crm_organizations.csv',
        'crm-person-csv': 'crm_persons.csv',
        'comm-intake-csv': 'comm_intake.csv',
        'comm-intake-wechat-csv': 'comm_intake_wechat.csv',
      };
      const csv = readFileSync(join(fx.inputDir, fileMap[body.connectionName]));
      const snap = {
        id: randomUUID(),
        connectionId: randomUUID(),
        connectionName: body.connectionName,
        ...scope,
        createdBy: scope.owner,
        completeInput: true,
        duplicate: false,
        schema: { format: 'csv' },
        classification,
        rowCount: csv.toString('utf8').split('\n').length - 2,
        snapshotDigest: createHash('sha256').update(csv).digest('hex'),
        observedAt: new Date().toISOString(),
      };
      snapshots.set(snap.id, snap);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(snap));
      return;
    }
    if (req.url === '/ontology/services/run_pipeline') {
      const p = pipelineDefs.find(x => x.id === body.pipelineId);
      triggeredPipelines.push(p.name);
      if (advanceOnBuild) watermarkToken = 'wm-after-own-write';
      const snap = snapshots.get(body.inputSnapshots[p.definition.primaryInput]);
      const appliedAt = snap.rowCount ? new Date().toISOString() : null;
      const indexTxIds = snap.rowCount ? [randomUUID()] : [];
      const build = {
        id: randomUUID(),
        pipelineId: p.id,
        mode: 'full',
        state: 'succeeded',
        ...scope,
        release,
        parentBuildId: null,
        inputSnapshotIds: [snap.id],
        inputRows: snap.rowCount,
        emittedRows: snap.rowCount,
        mergedRows: 0,
        droppedRows: 0,
        quarantinedRows: 0,
        indexTxIds,
        outputClassification: classification,
        startedBy: scope.owner,
        startedAt: snap.observedAt,
        finishedAt: new Date().toISOString(),
        expectationReport: [],
        visibility: {
          state: snap.rowCount ? 'applied' : 'no_change',
          capturedAt: snap.observedAt,
          appliedAt,
          failedTransactionIds: [],
          retryableTransactionIds: [],
        },
      };
      builds.set(build.id, build);
      for (const id of indexTxIds) {
        indexes.set(id, {
          id,
          release,
          source: 'CommIntakeSource',
          mode: 'batch',
          stream: `pipeline:${p.name}`,
          provenance: 'authenticated_producer',
          state: 'applied',
          offset: '1',
          applied_offset: '1',
          appliedAt,
        });
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(build));
      return;
    }
    if (req.url === '/ontology/services/index_status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(indexes.get(body.id)));
      return;
    }
    if (req.url === '/ontology/services/get_pipeline_build') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(builds.get(body.buildId)));
      return;
    }
    res.writeHead(404).end();
  });
  gw.listen(0, '127.0.0.1');
  await once(gw, 'listening');
  t.after(() => new Promise(r => gw.close(r)));
  const gatewayUrl = `http://127.0.0.1:${gw.address().port}`;
  const token = 'tok_wave2_intake_secret';

  const makeCapture = ({ wechatPartial = false, wechatError = false } = {}) => async () => ({
    status: wechatError ? 'partial_error' : 'ok',
    collectedCountsByChannel: {
      feishu_im: 1,
      feishu_mail: 0,
      gmail: 0,
      ...(wechatError ? {} : { wechat: 1 }),
    },
    channelErrors: wechatError ? { wechat: 'daemon_unavailable' } : {},
    channelMeta: wechatError
      ? {}
      : {
          wechat: {
            stale: false,
            checkedChatCount: 5,
            staleChatCount: 0,
            unknownShards: wechatPartial ? ['message_2.db'] : [],
            ftsFailureCount: 0,
          },
        },
    plannedCount: 0,
    plannedPayloads: [],
  });

  // Tick 1: initial write -> CSVs changed -> builds run, NEVER stamps post-build receipts from pre-build rows!
  const t0 = Date.now();
  const r1 = await extractPipelineInputs({
    homeDir: fx.home,
    outputDir: fx.inputDir,
    gatewayUrl,
    token,
    overridesPath: null,
    collectAndIngestFn: makeCapture({ wechatPartial: false }),
    nowMs: t0,
  });
  assert.equal(r1.files.comm_intake.rows, 1);
  assert.equal(r1.files.comm_intake_wechat.rows, 1);
  assert.doesNotMatch(readFileSync(join(fx.inputDir, 'comm_intake.csv'), 'utf8'), /wechat/);
  assert.match(readFileSync(join(fx.inputDir, 'comm_intake_wechat.csv'), 'utf8'), /comm-in-wx-1/);
  assert.equal(r1.receiptVerification.comm.status, 'skipped');
  assert.equal(r1.receiptVerification.comm.reason, 'csv_changed_fresh_build');
  assert.equal(r1.receiptVerification.comm_wechat.status, 'skipped');
  assert.equal(r1.receiptVerification.comm_wechat.reason, 'csv_changed_fresh_build');

  // Tick 2: full-scan unchanged tick where WeChat is PARTIAL -> cloud `comm` publishes, `comm_wechat` skips!
  const r2 = await extractPipelineInputs({
    homeDir: fx.home,
    outputDir: fx.inputDir,
    gatewayUrl,
    token,
    overridesPath: null,
    collectAndIngestFn: makeCapture({ wechatPartial: true }),
    nowMs: t0 + 1000,
  });
  assert.equal(r2.watermarkShortCircuited, undefined);
  assert.equal(r2.receiptVerification.comm.status, 'published', 'Cloud comm receipt MUST publish despite partial WeChat');
  assert.equal(r2.receiptVerification.comm_wechat.status, 'skipped');
  assert.equal(r2.receiptVerification.comm_wechat.reason, 'wechat_coverage_incomplete');

  // Tick 3: watermarkShortCircuited tick within 30m where WeChat is now COMPLETE -> `comm` is 'current', `comm_wechat` publishes!
  const r3 = await extractPipelineInputs({
    homeDir: fx.home,
    outputDir: fx.inputDir,
    gatewayUrl,
    token,
    overridesPath: null,
    collectAndIngestFn: makeCapture({ wechatPartial: false }),
    nowMs: t0 + 60_000,
  });
  assert.equal(r3.watermarkShortCircuited, true);
  assert.equal(r3.receiptVerification.comm.status, 'current');
  assert.equal(r3.receiptVerification.comm_wechat.status, 'published');

  // Tick 4: watermarkShortCircuited tick after >= 30m -> refreshes BOTH `comm` and `comm_wechat`!
  const r4 = await extractPipelineInputs({
    homeDir: fx.home,
    outputDir: fx.inputDir,
    gatewayUrl,
    token,
    overridesPath: null,
    collectAndIngestFn: makeCapture({ wechatPartial: false }),
    nowMs: Date.now() + QUIET_INTAKE_RECEIPT_MAX_AGE_MS + 5_000,
  });
  assert.equal(r4.watermarkShortCircuited, true);
  assert.equal(r4.receiptVerification.comm.status, 'published');
  assert.equal(r4.receiptVerification.comm_wechat.status, 'published');

  // Tick 5: watermark advances mid-check -> fails closed with WATERMARK_ADVANCED!
  watermarkCalls = 0;
  advanceMidReceiptCheck = true;
  const r5 = await extractPipelineInputs({
    homeDir: fx.home,
    outputDir: fx.inputDir,
    gatewayUrl,
    token,
    overridesPath: null,
    collectAndIngestFn: makeCapture({ wechatPartial: false }),
    nowMs: Date.now() + 2 * QUIET_INTAKE_RECEIPT_MAX_AGE_MS + 10_000,
  });
  assert.equal(r5.receiptVerification.comm.status, 'error');
  assert.equal(r5.receiptVerification.comm.code, 'WATERMARK_ADVANCED');
  advanceMidReceiptCheck = false;

  // 只有微信文件变化，本轮写入会推进整个本体的水位。
  advanceOnBuild = true;
  writeFileSync(join(fx.inputDir, 'comm_intake_wechat.csv'), 'previous\n');
  const refresh = () => extractPipelineInputs({
    homeDir: fx.home, outputDir: fx.inputDir, gatewayUrl, token, overridesPath: null,
    collectAndIngestFn: makeCapture({ wechatPartial: true }),
    nowMs: Date.now() + 3 * QUIET_INTAKE_RECEIPT_MAX_AGE_MS,
  });
  const changed = await refresh();
  assert.deepEqual(changed.pipelineTrigger.triggered.map(p => p.name), ['comm-intake-wechat-pipeline']);
  assert.equal(changed.receiptVerification.comm.status, 'published');
  assert.equal(changed.receiptVerification.comm_wechat.reason, 'csv_changed_fresh_build');
  assert.equal(watermarkToken, 'wm-after-own-write');

  // 读取失败不能当作并发变更，更不能补签。
  loseWatermark = true;
  watermarkCalls = 0;
  const unavailable = await refresh();
  assert.equal(unavailable.receiptVerification.comm.code, 'WATERMARK_UNAVAILABLE');
  loseWatermark = false;

  // verifyCompanyInput('comm' | 'comm_wechat' | unknown)
  assert.equal(companyFailureCode(new Error('未知采集类型')), 'UNKNOWN_SOURCE');
  await assert.rejects(verifyCompanyInput(['nonexistent_source'], { homeDir: fx.home }), err => {
    assert.equal(companyFailureCode(err), 'UNKNOWN_SOURCE');
    return true;
  });

  const vComm = await verifyCompanyInput(['comm', '--publish'], {
    homeDir: fx.home,
    gatewayUrl,
    token,
    overridesPath: null,
    collectAndIngestFn: makeCapture({ wechatError: true }),
  });
  assert.equal(vComm.source, 'comm');
  assert.equal(vComm.rows, 1);

  await assert.rejects(
    verifyCompanyInput(['comm_wechat', '--publish'], {
      homeDir: fx.home,
      gatewayUrl,
      token,
      overridesPath: null,
      collectAndIngestFn: makeCapture({ wechatPartial: true }),
    }),
    err => {
      assert.equal(companyFailureCode(err), 'WECHAT_COVERAGE_INCOMPLETE');
      return true;
    },
  );

  const vWx = await verifyCompanyInput(['comm_wechat', '--publish'], {
    homeDir: fx.home,
    gatewayUrl,
    token,
    overridesPath: null,
    collectAndIngestFn: makeCapture({ wechatPartial: false }),
  });
  assert.equal(vWx.source, 'comm_wechat');
  assert.equal(vWx.rows, 1);
});

test('Wave 2 [P0-3]: extractMeetingMinutesOnly --full-minutes heals opportunity attribution, emits ev-cal-* identically to verifyAuxSnapshot, skips >14d relationshipReview schedules, and retries only transient lark-cli errors', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mdn-wave2-minutes-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outputDir = join(dir, 'pipeline-inputs');
  mkdirSync(outputDir, { recursive: true });

  const now = new Date('2026-12-30T00:00:00.000Z');
  const minToken = 'min_tok_heal_1';
  const minEvId = `ev-min-${createHash('sha256').update(minToken).digest('hex').slice(0, 20)}`;

  const objects = {
    Organization: [
      {
        ref: { type: 'Organization', id: 'org-acme' },
        properties: { id: 'org-acme', name: 'Acme Robotics', orgRole: 'client', confirmationState: 'confirmed' },
      },
    ],
    Opportunity: [
      {
        ref: { type: 'Opportunity', id: 'opp-acme-pilot' },
        properties: { id: 'opp-acme-pilot', name: 'Acme Pilot', stage: 'discovery' },
      },
    ],
    ScheduleEvent: [
      // Recent (<14d) completed client meeting -> MUST emit ev-cal-* in both --full-minutes and verifyAuxSnapshot
      {
        ref: { type: 'ScheduleEvent', id: 'sched-recent-1' },
        properties: {
          id: 'sched-recent-1',
          name: 'Acme Architecture Review',
          eventKind: 'client_meeting',
          status: 'completed',
          startAt: '2026-12-28T02:00:00.000Z',
          endAt: '2026-12-28T03:00:00.000Z',
          sourceVersion: 'fcal:1111222233334444',
          matchedOrganizationId: 'org-acme',
          matchedOpportunityId: 'opp-acme-pilot',
          relationshipReview: '',
        },
      },
      // >14d un-ingested schedule WITH relationshipReview -> MUST be skipped cleanly without MINUTES_EVENT_UNVERIFIED!
      {
        ref: { type: 'ScheduleEvent', id: 'sched-old-ambiguous' },
        properties: {
          id: 'sched-old-ambiguous',
          name: 'Old Ambiguous Meeting',
          eventKind: 'client_meeting',
          status: 'completed',
          startAt: '2026-11-01T02:00:00.000Z',
          endAt: '2026-11-01T03:00:00.000Z',
          sourceVersion: 'fcal:old999',
          matchedOrganizationId: 'org-acme',
          matchedOpportunityId: '',
          relationshipReview: '[{"field":"matchedOpportunityId","reason":"ambiguous_opportunity"}]',
        },
      },
    ],
    Evidence: [
      // Existing feishu_minutes row that had empty matchedOpportunityId before opp-acme-pilot existed,
      // AND action-owned meetingFollowThroughStatus = 'proposed'
      {
        ref: { type: 'Evidence', id: minEvId },
        revision: 2,
        properties: {
          id: minEvId,
          name: '[客户会议纪要] Acme Robotics Kickoff',
          kind: 'meeting_minutes',
          meetingFollowThroughStatus: 'proposed',
          sourceRef: `feishu-minute:${minToken}`,
          sourceVersion: 'min:stale',
          occurredAt: '2026-12-20T04:00:00.000Z',
          recordedAt: '2026-12-20T04:00:00.000Z',
          sourceSystem: 'feishu_minutes',
          sourceId: minToken,
          confirmationState: 'confirmed',
          notes: 'old',
          matchedOrganizationId: 'org-acme',
          matchedOpportunityId: '',
          relationshipReview: '',
        },
      },
    ],
  };

  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.query?.from) {
      return Response.json({ items: [{ ref: { type: 'Organization', id: 'org-acme' } }] });
    }
    return Response.json({ items: objects[body.query.type] ?? [] });
  };

  let searchAttempts = 0;
  const observedTimeouts = [];
  const runCommand = async (_cli, args, opts) => {
    observedTimeouts.push(opts.timeout);
    if (args[1] === '+search') {
      searchAttempts += 1;
      if (searchAttempts === 1) {
        const transientErr = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
        throw transientErr;
      }
      return {
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          identity: 'user',
          data: {
            items: [
              {
                minute_token: minToken,
                title: 'Acme Robotics Kickoff',
                create_time: String(Date.parse('2026-12-20T04:00:00.000Z')),
                status: 1,
              },
            ],
            has_more: false,
          },
        }),
      };
    }
    if (args[1] === '+detail') {
      return {
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          identity: 'user',
          data: {
            items: [
              {
                minute_token: minToken,
                title: 'Acme Robotics Kickoff',
                status: 1,
                summary: 'Acme Robotics confirmed pilot scope.',
                todos: [],
              },
            ],
          },
        }),
      };
    }
    throw new Error(`Unexpected command: ${args.join(' ')}`);
  };

  const extracted = await extractMeetingMinutesOnly({
    homeDir: dir,
    outputDir,
    gatewayUrl: 'http://127.0.0.1:4780',
    token: 'tok_minutes',
    minutesFullScan: true,
    minutesRetryDelayMs: 1,
    requirePersonalDenyList: false,
    triggerPipelines: false,
    fetchImpl,
    runCommand,
    now,
  });

  assert.equal(searchAttempts, 2, 'Transient ETIMEDOUT must retry once and succeed');
  assert.ok(observedTimeouts.every(ms => ms <= 25_000), 'Per-attempt timeout must be bounded to <= 25_000ms');
  assert.equal(extracted.files.meeting_minutes.rows, 2, 'Must emit both feishu_minutes and recent ev-cal-*');

  const onDiskCsv = readFileSync(join(outputDir, 'meeting_minutes.csv'), 'utf8');
  assert.match(onDiskCsv, /opp-acme-pilot/, 'Opportunity attribution must heal on existing feishu_minutes row');
  assert.match(onDiskCsv, /,proposed,/, 'Action-owned meetingFollowThroughStatus must be preserved');
  assert.match(onDiskCsv, /ev-cal-/, 'Schedule-derived ev-cal-* row must be emitted in --full-minutes mode');

  // Seed rebuilt Evidence back so verifyAuxSnapshot checks exact SHA-256 parity!
  const verified = await verifyAuxSnapshot('minutes', {
    homeDir: dir,
    gatewayUrl: 'http://127.0.0.1:4780',
    token: 'tok_minutes',
    requirePersonalDenyList: false,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      if (body.query?.type === 'Evidence') {
        const healedMin = {
          ...objects.Evidence[0],
          properties: {
            ...objects.Evidence[0].properties,
            sourceVersion: onDiskCsv.match(/min:[0-9a-f]{12}/)[0],
          },
        };
        return Response.json({ items: [healedMin] });
      }
      return fetchImpl(url, init);
    },
    runCommand,
    now,
  });
  assert.equal(verified.csv, onDiskCsv, '--minutes-only --full-minutes CSV MUST match verifyAuxSnapshot("minutes") byte-for-byte');

  // 增量读取仍按条处理。后续坏行不应吞掉已经核实的新记录。
  const partial = await extractMeetingMinutesOnly({
    homeDir: dir, outputDir, gatewayUrl: 'http://127.0.0.1:4780', token: 'tok_minutes',
    dryRun: true, triggerPipelines: false, fetchImpl, now,
    runCommand: async (...args) => {
      const result = await runCommand(...args);
      const payload = JSON.parse(result.stdout);
      payload.data.items[0].minute_token = 'new-minute';
      if (args[1][1] === '+search') payload.data.items.push({ error: 'failed' });
      return { ...result, stdout: JSON.stringify(payload) };
    },
  });
  assert.equal(partial.files.meeting_minutes.newMinutes, 1);
  assert.ok(partial.warnings.includes('feishu minutes read warning'));

  // Verify permanent (non-transient) error fails fast in 1 attempt without retrying!
  assert.equal(isTransientLarkMinutesFailure(Object.assign(new Error('HTTP 503 Service Unavailable'), {})), true);
  assert.equal(isTransientLarkMinutesFailure(Object.assign(new Error('Permission denied 403'), {})), false);
  let permAttempts = 0;
  await extractMeetingMinutesOnly({
    homeDir: dir,
    outputDir,
    gatewayUrl: 'http://127.0.0.1:4780',
    token: 'tok_minutes',
    minutesFullScan: false,
    minutesRetryDelayMs: 1,
    triggerPipelines: false,
    fetchImpl,
    runCommand: async () => {
      permAttempts += 1;
      throw new Error('HTTP 403 Forbidden: missing scope');
    },
    now,
  });
  assert.equal(permAttempts, 1, 'Non-transient 403 error must NOT retry');
});

test('Wave 2 [P0-2 Cutover]: activateD1Pipelines --comm-intake-decouple seeds missing CSV headers without overwriting existing CSVs, registers comm-intake-pipeline@1.0.1 + comm-intake-wechat-pipeline@1.0.0, migrates health checks, and retires 1.0.0 schedule', async t => {
  assert.deepEqual(COMM_INTAKE_SEED_HEADERS, commHeaders, 'Seed headers MUST match extract-pipeline-inputs commHeaders exactly');

  const home = realpathSync(mkdtempSync(join(tmpdir(), 'mdn-wave2-activate-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const inputDir = join(home, 'pipeline-inputs');
  mkdirSync(inputDir, { mode: 0o700 });

  // Pre-existing comm_intake.csv with 1 real row -> MUST NOT be overwritten!
  // comm_intake_wechat.csv is intentionally ABSENT -> MUST be seeded with exact 31-column header before probe!
  const existingCloudRow = commHeaders.map((h, idx) => (h === 'id' ? 'comm-in-existing-1' : h === 'channel' ? 'feishu_im' : h === 'name' ? 'Existing Lead' : h === 'triageState' ? 'ingested' : h === 'confidence' ? '80' : `v${idx}`)).join(',');
  const existingCloudCsv = `${commHeaders.join(',')}\n${existingCloudRow}\n`;
  writeFileSync(join(inputDir, 'comm_intake.csv'), existingCloudCsv, { mode: 0o600 });
  assert.equal(existsSync(join(inputDir, 'comm_intake_wechat.csv')), false);

  const oldV100Id = '11111111-1111-4111-8111-000000000100';
  const connections = [
    {
      id: randomUUID(),
      name: 'comm-intake-csv',
      kind: 'file_csv',
      datasource: 'CommIntakeSource',
      config: { path: join(inputDir, 'comm_intake.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
  ];
  const pipelines = [
    {
      id: oldV100Id,
      name: 'comm-intake-pipeline',
      version: '1.0.0',
      targetDatasource: 'CommIntakeSource',
      definition: { primaryInput: 'comm', inputs: [{ alias: 'comm', connectionName: 'comm-intake-csv' }] },
    },
  ];
  const schedules = [
    {
      id: 'sched-comm-100',
      pipelineId: oldV100Id,
      intervalSeconds: 600,
      mode: 'full',
      enabled: true,
      skipUnchanged: true,
      nextRunAt: '2026-12-30T01:00:00.000Z',
    },
  ];
  const healthChecks = [
    {
      id: randomUUID(),
      name: 'freshness-comm-intake-pipeline',
      description: 'Cloud comm intake freshness',
      kind: 'freshness',
      target: { kind: 'pipeline', pipelineId: oldV100Id },
      config: { maxStalenessSeconds: 3600, alertOnSchedulePaused: true },
      cooldownSeconds: 900,
      evalIntervalSeconds: 300,
      enabled: true,
      egressTarget: null,
    },
  ];
  const snapshots = new Map();
  const callOrder = [];

  const gw = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    const op = req.url.replace('/ontology/services/', '');
    callOrder.push(op);

    const json = obj => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };

    if (op === 'list_data_connections') return json({ items: connections });
    if (op === 'register_data_connection') {
      const created = { id: randomUUID(), ...body };
      connections.push(created);
      return json(created);
    }
    if (op === 'probe_data_connection') {
      const conn = connections.find(c => c.name === body.connectionName);
      // Crash on missing file just like real Foundry file_csv probe!
      const disk = readFileSync(conn.config.path, 'utf8').trimEnd().split('\n');
      const cols = disk[0].split(',').map(name => ({ name }));
      return json({ schema: { columns: cols }, rowCount: disk.length - 1 });
    }
    if (op === 'capture_input_snapshot') {
      const conn = connections.find(c => c.name === body.connectionName);
      const bytes = readFileSync(conn.config.path);
      const lines = bytes.toString('utf8').trimEnd().split('\n');
      const snap = {
        id: randomUUID(),
        connectionName: conn.name,
        rowCount: lines.length - 1,
        contentSha256: createHash('sha256').update(bytes).digest('hex'),
      };
      snapshots.set(snap.id, snap);
      return json(snap);
    }
    if (op === 'list_pipelines') return json({ items: pipelines });
    if (op === 'register_pipeline') {
      const created = { id: randomUUID(), ...body };
      pipelines.push(created);
      return json(created);
    }
    if (op === 'preview_pipeline') return json({ samples: [] });
    if (op === 'run_pipeline') {
      const p = pipelines.find(x => x.id === body.pipelineId);
      const alias = p.definition.primaryInput;
      const snap = snapshots.get(body.inputSnapshots[alias]);
      return json({
        id: randomUUID(),
        pipelineId: p.id,
        state: 'succeeded',
        inputRows: snap.rowCount,
        emittedRows: snap.rowCount,
        mergedRows: 0,
        droppedRows: 0,
        quarantinedRows: 0,
        indexTxIds: snap.rowCount > 0 ? ['tx-comm-101'] : [],
        expectationReport: [{ name: 'intake_quarantine_guard', passed: true }],
      });
    }
    if (op === 'index_status') return json({ id: body.id, state: 'applied' });
    if (op === 'configure_pipeline_sync_schedule') {
      let sched = schedules.find(s => s.pipelineId === body.pipelineId);
      if (!sched) {
        sched = { id: randomUUID(), pipelineId: body.pipelineId };
        schedules.push(sched);
      }
      Object.assign(sched, {
        intervalSeconds: body.intervalSeconds,
        mode: body.mode,
        enabled: body.enabled,
        skipUnchanged: body.skipUnchanged,
        nextRunAt: '2026-12-30T01:10:00.000Z',
      });
      return json(sched);
    }
    if (op === 'list_data_health_checks') return json({ items: healthChecks, cursor: null });
    if (op === 'register_data_health_check') {
      const existing = healthChecks.find(h => h.name === body.name);
      if (existing) Object.assign(existing, body);
      else healthChecks.push({ id: randomUUID(), ...body });
      return json(existing ?? healthChecks.at(-1));
    }
    if (op === 'list_pipeline_sync_schedules') return json({ items: schedules });
    if (op === 'set_pipeline_sync_schedule_enabled') {
      const sched = schedules.find(s => s.pipelineId === body.pipelineId);
      // Verify health check was ALREADY migrated away from 1.0.0 BEFORE pausing 1.0.0's schedule!
      if (body.pipelineId === oldV100Id && body.enabled === false) {
        assert.notEqual(
          healthChecks[0].target.pipelineId,
          oldV100Id,
          'freshness-comm-intake-pipeline MUST migrate to 1.0.1 BEFORE 1.0.0 schedule is paused',
        );
      }
      sched.enabled = body.enabled;
      return json(sched);
    }
    res.writeHead(404).end();
  });
  gw.listen(0, '127.0.0.1');
  await once(gw, 'listening');
  t.after(() => new Promise(r => gw.close(r)));

  const report = await activateD1Pipelines({
    homeDir: home,
    inputDir,
    gatewayUrl: `http://127.0.0.1:${gw.address().port}`,
    token: 'tok_activate_cutover',
    argv: ['--comm-intake-decouple'],
  });

  // 1. Missing comm_intake_wechat.csv was seeded with exact 31-column header; existing comm_intake.csv untouched!
  assert.deepEqual(report.seededInputs, [join(inputDir, 'comm_intake_wechat.csv')]);
  assert.equal(readFileSync(join(inputDir, 'comm_intake.csv'), 'utf8'), existingCloudCsv);
  assert.equal(readFileSync(join(inputDir, 'comm_intake_wechat.csv'), 'utf8'), `${commHeaders.join(',')}\n`);

  // 2. comm-intake-pipeline@1.0.1 + comm-intake-wechat-pipeline@1.0.0 registered & built cleanly
  assert.deepEqual(
    report.pipelines.map(p => `${p.name}@${p.version}`),
    ['comm-intake-pipeline@1.0.1', 'comm-intake-wechat-pipeline@1.0.0'],
  );
  const v101 = pipelines.find(p => p.name === 'comm-intake-pipeline' && p.version === '1.0.1');
  assert.ok(v101);
  assert.deepEqual(
    v101.definition.expectations.find(e => e.name === 'intake_channel_valid').values,
    ['feishu_im', 'feishu_mail', 'gmail'],
  );
  assert.equal(
    v101.definition.expectations.find(e => e.name === 'intake_quarantine_guard').minRows,
    0,
  );

  // 3. Health check re-pointed to 1.0.1 AND 1.0.0 schedule retired -> unique enabled schedule per pipeline name!
  assert.equal(healthChecks[0].target.pipelineId, v101.id);
  assert.equal(schedules.find(s => s.pipelineId === oldV100Id).enabled, false);
  const enabledSchedules = schedules.filter(s => s.enabled);
  assert.equal(enabledSchedules.length, 2);
  assert.equal(report.schedules[0].replacedScheduleId, 'sched-comm-100');
  assert.deepEqual(report.schedules[0].migratedHealthChecks, ['freshness-comm-intake-pipeline']);
});

test('Wave 2 [P1-5], [P1-6], [P2-2]: PersonalLife 12h keep-alive & non-empty billing receipt, SEO 20h GSC keep-alive, wechat-integrity backoff & 45d gap closure, and atomic-store fsync', async t => {
  // 1. [P2-2] atomic-store roundtrip with parent-dir fsync
  const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'mdn-wave2-misc-')));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const storePath = join(tmpDir, 'atomic', 'test.json');
  writeAtomicJsonSync(storePath, { ok: true, seq: 7 });
  assert.deepEqual(readSafeJsonSync(storePath, () => null), { ok: true, seq: 7 });

  // 2. [P1-5] personal-pipeline-ingest 12h keep-alive (both non-empty omitting reuseScheduledBuild AND empty stream refreshing existing CSV)
  clearPipelineCache();
  const pInputDir = join(tmpDir, 'personal-inputs');
  mkdirSync(pInputDir, { recursive: true, mode: 0o700 });
  const nowMs = Date.now() - 5_000;
  const staleIso = new Date(nowMs - PERSONAL_FRESHNESS_KEEPALIVE_MS - 60_000).toISOString();
  const olderIso = new Date(nowMs - PERSONAL_FRESHNESS_KEEPALIVE_MS - 3600_000).toISOString();
  const release = 'c'.repeat(64);
  const sampleRow = {
    id: 'ci-1',
    dedupeKey: 'ci-1',
    platform: 'wechat',
    externalId: 'wxid_1',
    accountScope: 'personal',
    resolutionStatus: 'resolved',
    recordedAt: staleIso,
    updatedAt: staleIso,
  };
  const priorCsv = personalRowsCsv([sampleRow]);
  const priorDigest = createHash('sha256').update(priorCsv).digest('hex');
  const priorSnapId = 'snap-prior-1';
  const priorBuild = {
    id: 'build-prior-1',
    pipelineId: 'pipe-ci-1',
    owner: 'sonic',
    ontology: 'PersonalLife',
    release,
    mode: 'full',
    state: 'succeeded',
    parentBuildId: null,
    startedBy: 'sonic',
    startedAt: staleIso,
    finishedAt: staleIso,
    inputSnapshotIds: [priorSnapId],
    inputRows: 1,
    emittedRows: 1,
    mergedRows: 0,
    droppedRows: 0,
    quarantinedRows: 0,
    indexTxIds: ['tx-prior-1'],
    visibility: { state: 'applied', appliedAt: staleIso },
  };
  const olderBuild = { ...priorBuild, id: 'build-older-0', startedAt: olderIso, finishedAt: olderIso };

  const runPipelinePayloads = [];
  const buildsById = new Map([[priorBuild.id, priorBuild]]);
  const service = async (name, body) => {
    if (name === 'list_pipelines') {
      return {
        items: [
          {
            id: 'pipe-ci-1',
            name: 'personal-contact-identities-pipeline',
            version: '1.0.0',
            owner: 'sonic',
            ontology: 'PersonalLife',
            targetDatasource: 'ContactIdentityStreamSource',
            definition: {
              primaryInput: 'identities',
              inputs: [{ alias: 'identities', connectionName: 'personal-contact-identities-csv' }],
            },
          },
        ],
      };
    }
    if (name === 'list_pipeline_builds') return { items: [priorBuild, olderBuild] };
    if (name === 'preview_input_snapshot') {
      return {
        snapshot: {
          id: priorSnapId,
          connectionId: 'conn-ci-1',
          connectionName: 'personal-contact-identities-csv',
          owner: 'sonic',
          ontology: 'PersonalLife',
          createdBy: 'sonic',
          completeInput: true,
          schema: { format: 'csv' },
          rowCount: 1,
          snapshotDigest: priorDigest,
          observedAt: staleIso,
          createdAt: staleIso,
        },
        rows: [
          {
            id: sampleRow.id,
            dedupeKey: sampleRow.dedupeKey,
            updatedAt: sampleRow.updatedAt,
            row_json: JSON.stringify(sampleRow),
          },
        ],
      };
    }
    if (name === 'capture_input_snapshot') {
      const disk = readFileSync(join(pInputDir, 'contact_identities.csv'), 'utf8');
      return {
        id: `snap-new-${runPipelinePayloads.length + 1}`,
        connectionId: 'conn-ci-1',
        connectionName: 'personal-contact-identities-csv',
        owner: 'sonic',
        ontology: 'PersonalLife',
        createdBy: 'sonic',
        completeInput: true,
        duplicate: false,
        schema: { format: 'csv' },
        rowCount: 1,
        snapshotDigest: createHash('sha256').update(disk).digest('hex'),
        observedAt: body.observedAt ?? new Date(nowMs).toISOString(),
        createdAt: new Date().toISOString(),
      };
    }
    if (name === 'run_pipeline') {
      runPipelinePayloads.push(body);
      const b = {
        ...priorBuild,
        id: `build-new-${runPipelinePayloads.length}`,
        inputSnapshotIds: [body.inputSnapshots.identities],
        indexTxIds: [`tx-new-${runPipelinePayloads.length}`],
        startedAt: new Date(nowMs).toISOString(),
        finishedAt: new Date(nowMs).toISOString(),
        visibility: { state: 'applied', appliedAt: new Date(nowMs).toISOString() },
      };
      buildsById.set(b.id, b);
      return b;
    }
    if (name === 'index_status') {
      return {
        id: body.id,
        source: 'ContactIdentityStreamSource',
        release,
        state: 'applied',
        appliedAt: new Date(nowMs).toISOString(),
        offset: '10',
        applied_offset: '10',
      };
    }
    if (name === 'get_pipeline_build') return buildsById.get(body.buildId);
    throw new Error(`Unexpected service ${name}`);
  };

  const nowIso = new Date(nowMs).toISOString();
  const resNonEmpty = await ingestViaPipeline(
    service,
    'contactIdentities',
    [{ ...sampleRow, recordedAt: nowIso, updatedAt: nowIso }],
    {
      inputDir: pInputDir,
      capture: { collectedAt: nowIso, activeRelease: async () => release },
    },
  );
  assert.equal(resNonEmpty.state, 'applied');
  assert.equal(
    Object.hasOwn(runPipelinePayloads[0], 'reuseScheduledBuild'),
    false,
    'Prior build >= 12h old MUST omit reuseScheduledBuild: true to force freshness reset',
  );

  const resEmptyKeepAlive = await ingestViaPipeline(service, 'contactIdentities', [], {
    inputDir: pInputDir,
    capture: { collectedAt: nowIso, activeRelease: async () => release },
  });
  assert.equal(resEmptyKeepAlive.state, 'keepalive_refreshed');
  assert.equal(resEmptyKeepAlive.keepAliveRefreshed, true);
  assert.equal(Object.hasOwn(runPipelinePayloads[1], 'reuseScheduledBuild'), false);

  // 3. [P1-5] Non-empty subs_billing_evidence.csv consecutive receipt verification via personal collector-receipt.mjs
  const pHome = setupSignedReceiptHome(t, {
    ontology: 'PersonalLife',
    release,
    pipelines: [['personal-subs-billing-evidence-pipeline', 'personal-subs-billing-evidence-csv', 'subs_billing_evidence.csv']],
  });
  const billingRow = {
    id: 'ev-subfail-1',
    dedupeKey: 'ev-subfail-1',
    title: '邮件扣费告警：Anthropic payment failed',
    sourceRef: { sourceSystem: 'gmail', externalId: 'msg-known-1', locator: 'gmail://messages/msg-known-1', capturedAt: staleIso },
    excerpt: 'Anthropic payment failed',
    excerptHash: '1'.repeat(64),
    observedAt: staleIso,
    status: 'active',
    accessScope: 'PRIVATE',
    recordedAt: staleIso,
    updatedAt: staleIso,
  };
  writeFileSync(join(pHome.inputDir, 'subs_billing_evidence.csv'), personalRowsCsv([billingRow]), { mode: 0o644 });
  const fixedInternalDate = String(nowMs - 3600_000);
  const mockBillingRunCommand = async (_cmd, args) => {
    if (args.includes('list')) {
      return { ok: true, stdout: JSON.stringify({ messages: [{ id: 'msg-known-1' }], resultSizeEstimate: 1 }) };
    }
    return {
      ok: true,
      stdout: JSON.stringify({
        id: 'msg-known-1',
        internalDate: fixedInternalDate,
        payload: {
          headers: [
            { name: 'Subject', value: 'Your Anthropic payment failed' },
            { name: 'From', value: 'billing@anthropic.com' },
            { name: 'Date', value: 'Tue, 29 Dec 2026 00:00:00 +0000' },
          ],
        },
      }),
    };
  };
  const pFetcher = async url => {
    if (String(url).endsWith('/health?strict=1')) {
      return Response.json({ status: 'ok', ontologyRelease: release });
    }
    throw new Error(`Unexpected url ${url}`);
  };
  const bill1 = await verifyBillingInput(['--publish'], {
    homeDir: pHome.home,
    gatewayUrl: 'http://127.0.0.1:4781',
    runCommand: mockBillingRunCommand,
    fetcher: pFetcher,
  });
  assert.equal(bill1.rows, 1);
  await new Promise(r => setTimeout(r, 15));
  const bill2 = await verifyBillingInput(['--publish'], {
    homeDir: pHome.home,
    gatewayUrl: 'http://127.0.0.1:4781',
    runCommand: mockBillingRunCommand,
    fetcher: pFetcher,
  });
  assert.equal(bill2.rows, 1, 'Consecutive anchor check on non-empty subs_billing_evidence.csv MUST succeed');

  // 4. [P1-5] SEO/GEO 20h daily keep-alive triggers pipe-mdn-gsc-sync without reuseScheduledBuild when CSV is unchanged
  const seoDir = join(tmpDir, 'seo');
  const seoIn = join(seoDir, 'pipeline-inputs');
  mkdirSync(seoIn, { recursive: true });
  const seoTriggered = [];
  const gscCsvRow = 'page-home,MDN Home,https://www.mandonothing.com/,/,en,home,home,indexed,2026-12-28T00:00:00.000Z,public_safe,tsp1,tsp2,tsp3,tsp4,tsp5,tsp6,pipe-mdn-gsc-sync,/,gsc:2026-12-28,2026-12-28T00:00:00.000Z';
  const seoRes = await extractSeoGeoInputs({
    homeDir: seoDir,
    outputDir: seoIn,
    stateDir: join(seoDir, 'state'),
    gatewayUrl: 'http://127.0.0.1:4780',
    siteUrl: 'https://www.mandonothing.com/',
    token: 'tok_seo',
    skipCrawl: true,
    skipFunnel: true,
    skipGscQueries: true,
    skipUrlInspection: true,
    skipIntentSignalSync: true,
    ingestTsp: false,
    gscConfigOverride: { property: 'sc-domain:mandonothing.com' },
    gscTokenResolver: async () => ({ ok: true, token: 'gsc_tok' }),
    now: new Date(nowMs),
    fetcher: async (url, init = {}) => {
      const u = String(url);
      if (u.endsWith('/ontology/query')) {
        return Response.json({
          items: [
            {
              ref: { type: 'WebPage', id: 'page-home' },
              properties: {
                id: 'page-home',
                name: 'MDN Home',
                url: 'https://www.mandonothing.com/',
                path: '/',
                locale: 'en',
                pageRole: 'home',
                contentIdentity: 'home',
                indexStatus: 'indexed',
                dataScope: 'public_safe',
                occurredAt: '2026-12-28T00:00:00.000Z',
              },
            },
          ],
        });
      }
      if (u.includes('searchAnalytics/query')) {
        return Response.json({ rows: [] });
      }
      if (u.endsWith('/list_pipelines')) {
        return Response.json({
          items: [
            {
              id: '33333333-3333-4333-8333-333333333301',
              name: 'pipe-mdn-gsc-sync',
              version: '1.0.0',
              definition: { primaryInput: 'gsc', inputs: [{ alias: 'gsc', connectionName: 'mdn-gsc-sync-csv' }] },
            },
          ],
        });
      }
      if (u.endsWith('/list_pipeline_builds')) {
        return Response.json({
          items: [{ id: 'b-old', state: 'succeeded', finishedAt: new Date(nowMs - 21 * 3600_000).toISOString() }],
        });
      }
      if (u.endsWith('/capture_input_snapshot')) {
        return Response.json({ id: 'snap-gsc-1', connectionName: 'mdn-gsc-sync-csv', rowCount: 1 });
      }
      if (u.endsWith('/run_pipeline')) {
        const b = JSON.parse(init.body);
        seoTriggered.push(b);
        return Response.json({ id: 'build-gsc-fresh', state: 'succeeded' });
      }
      return Response.json({});
    },
  });
  assert.equal(seoRes.csvChanges.gscSync.changed, true);
  seoTriggered.length = 0;
  // Second run with identical GSC rows + prior build >= 21h old -> CSV unchanged, triggers 20h daily keep-alive without reuseScheduledBuild!
  const seoRes2 = await extractSeoGeoInputs({
    homeDir: seoDir,
    outputDir: seoIn,
    stateDir: join(seoDir, 'state'),
    gatewayUrl: 'http://127.0.0.1:4780',
    siteUrl: 'https://www.mandonothing.com/',
    token: 'tok_seo',
    skipCrawl: true,
    skipFunnel: true,
    skipGscQueries: true,
    skipUrlInspection: true,
    skipIntentSignalSync: true,
    ingestTsp: false,
    gscConfigOverride: { property: 'sc-domain:mandonothing.com' },
    gscTokenResolver: async () => ({ ok: true, token: 'gsc_tok' }),
    now: new Date(nowMs),
    fetcher: async (url, init = {}) => {
      const u = String(url);
      if (u.endsWith('/ontology/query')) {
        return Response.json({
          items: [
            {
              ref: { type: 'WebPage', id: 'page-home' },
              properties: {
                id: 'page-home',
                name: 'MDN Home',
                url: 'https://www.mandonothing.com/',
                path: '/',
                locale: 'en',
                pageRole: 'home',
                contentIdentity: 'home',
                indexStatus: 'indexed',
                dataScope: 'public_safe',
                occurredAt: '2026-12-28T00:00:00.000Z',
              },
            },
          ],
        });
      }
      if (u.includes('searchAnalytics/query')) return Response.json({ rows: [] });
      if (u.endsWith('/list_pipelines')) {
        return Response.json({
          items: [
            {
              id: '33333333-3333-4333-8333-333333333301',
              name: 'pipe-mdn-gsc-sync',
              version: '1.0.0',
              definition: { primaryInput: 'gsc', inputs: [{ alias: 'gsc', connectionName: 'mdn-gsc-sync-csv' }] },
            },
          ],
        });
      }
      if (u.endsWith('/list_pipeline_builds')) {
        return Response.json({
          items: [{ id: 'b-old', state: 'succeeded', finishedAt: new Date(nowMs - 21 * 3600_000).toISOString() }],
        });
      }
      if (u.endsWith('/capture_input_snapshot')) {
        return Response.json({ id: 'snap-gsc-2', connectionName: 'mdn-gsc-sync-csv', rowCount: 1 });
      }
      if (u.endsWith('/run_pipeline')) {
        const b = JSON.parse(init.body);
        seoTriggered.push(b);
        return Response.json({ id: 'build-gsc-fresh-2', state: 'succeeded' });
      }
      return Response.json({});
    },
  });
  void gscCsvRow;
  assert.equal(seoRes2.csvChanges.gscSync.changed, false);
  assert.equal(seoTriggered.length, 1, 'Unchanged GSC CSV with >= 20h build age MUST trigger daily keep-alive build');
  assert.equal(Object.hasOwn(seoTriggered[0], 'reuseScheduledBuild'), false);

  // 5. [P1-6] wechat-integrity: backfill_failed backoff despite staleChatCount jitter + 45d (>30d, <=90d) gap closure
  const wxDir = join(tmpDir, 'wx-integrity');
  mkdirSync(wxDir, { mode: 0o700 });
  const baseStart = Date.parse('2026-10-01T00:00:00.000Z');
  let failBackfill = true;
  let healthy = false;
  let staleChats = 3;
  const runCallsAtMin = [];

  const tickWx = (min) =>
    runIntegrity({
      dir: wxDir,
      apply: true,
      now: baseStart + min * 60_000,
      publish: async () => ({ verified: true }),
      notify: async () => ({ verified: true, messageId: `m-${min}` }),
      reconcile: async () => ({
        total: 1,
        verified: 1,
        created: 1,
        pending: 0,
        conflicts: 0,
        company: 1,
        personal: 0,
        invalid: 0,
        unknown: 0,
        failed: 0,
        expired: 0,
      }),
      prepare: async ({ run, queuePath, days }) => {
        const cov = healthy
          ? { gap: false, expired: false, checkedChatCount: 10, staleChatCount: 0, unknownShardCount: 0, ftsFailureCount: 0 }
          : { gap: true, expired: false, checkedChatCount: 10, staleChatCount: staleChats, unknownShardCount: 1, ftsFailureCount: 2 };
        if (!run) {
          return { status: 'ok', scopeHash: 'scope-wx-1', coverage: cov, archiveSkipped: false };
        }
        runCallsAtMin.push({ min, days });
        if (failBackfill) throw new Error('simulated_backfill_crash');
        writeFileSync(
          queuePath,
          JSON.stringify({
            format: 'wechat-backfill-v1',
            channels: {
              wechat: [
                {
                  channel: 'wechat',
                  rawKey: 'wx:peer1',
                  messages: [{ id: 'm1', text: 'hello', direction: 'inbound', occurredAt: new Date(baseStart + 60_000).toISOString() }],
                },
              ],
            },
          }),
          { mode: 0o600 },
        );
        return {
          status: 'staged',
          scopeHash: 'scope-wx-1',
          completeCoverage: healthy,
          coverage: cov,
          archiveSkipped: false,
          sourceCount: 1,
          candidates: 1,
          staged: 1,
          queueCount: 1,
          invalid: 0,
          unknownChat: 0,
          outsideWindow: 0,
          ambiguous: 0,
          conflicts: 0,
        };
      },
    });

  // t=0 fails -> stalledBackfills=1 (60m backoff); t=10 & t=30 with staleChatCount jitter MUST back off!
  await tickWx(0);
  staleChats = 4; // ±1 staleChatCount jitter must NOT reset stalledBackfills!
  await tickWx(10);
  staleChats = 2;
  await tickWx(30);
  assert.deepEqual(runCallsAtMin.map(x => x.min), [0], 'backfill_failed must back off across 10m/30m despite staleChatCount jitter');

  // t=60 retries (1h backoff), fails again -> stalledBackfills=2 (2h = 120m backoff); t=120 still backed off; t=180 retries!
  await tickWx(60);
  await tickWx(120);
  assert.deepEqual(runCallsAtMin.map(x => x.min), [0, 60], 'Second failure must double backoff to 120m');

  // Now jump to 45 days later (45 * 24 * 60 = 64800 min) with healthy complete coverage -> days expands to 46 (<= 90) and gap CLOSES!
  failBackfill = false;
  healthy = true;
  const closedReport = await tickWx(45 * 24 * 60);
  assert.equal(closedReport.status, 'healthy', '45-day gap (<= 90d) MUST close cleanly when complete coverage arrives');
  assert.equal(runCallsAtMin.at(-1).days, 46);
});

test('Codex Item 4 regressions: Gmail metadata timeout blocks receipt, dry-run/subset preserves sibling bus snapshot, WeChat checkedChatCount===0 fails closed, activateD1Pipelines guards all builds before retiring 1.0.0, personal calendar deny list fails closed with parity, and 15d WeChat window snaps to 30 without 10m rescan', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mdn-item4-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 4.1A: Gmail single-message metadata timeout MUST mark meta.complete = false and block comm receipt signing
  const nowDate = new Date('2026-12-30T02:00:00.000Z');
  const startDate = new Date(nowDate.getTime() - 24 * 3600_000);
  const gmailRes = await collectGmailChannel({
    startDate,
    endDate: nowDate,
    startMs: startDate.getTime(),
    endMs: nowDate.getTime(),
    nowIso: nowDate.toISOString(),
    execJson: async (_cmd, args) => {
      if (args.includes('getProfile')) return { emailAddress: 'ops@mandonothing.com' };
      if (args.includes('list')) return { messages: [{ id: 'gm-timeout-1' }] };
      throw new Error('ETIMEDOUT fetching gmail metadata');
    },
  });
  assert.equal(gmailRes.items.length, 0);
  assert.equal(gmailRes.meta?.complete, false, 'Gmail metadata timeout MUST mark channel meta.complete = false');

  await assert.rejects(
    verifyCommSnapshot({
      homeDir: dir,
      gatewayUrl: 'http://127.0.0.1:4780',
      token: 'tok_item4',
      channelScope: 'cloud',
      overridesPath: null,
      fetcher: async () => Response.json({ items: [] }),
      collectAndIngestFn: async () => ({
        status: 'partial_coverage',
        collectedCountsByChannel: { feishu_im: 0, feishu_mail: 0, gmail: 0 },
        channelErrors: {},
        channelMeta: {
          feishu_im: { complete: true },
          feishu_mail: { complete: true },
          gmail: gmailRes.meta,
        },
        incompleteChannels: ['gmail'],
        plannedPayloads: [],
      }),
    }),
    /沟通渠道采集不完整/,
  );

  // 4.1B: Subset/dry-run snapshot publishing MUST NOT wipe unverified sibling channel in unified-channel-cache.json
  const sharedCachePath = join(dir, 'unified-channel-cache.json');
  writeUnifiedChannelSnapshot(
    {
      channelStatus: { wechat: 'ok', gmail: 'ok' },
      channelMeta: { wechat: { stale: false, checkedChatCount: 4, staleChatCount: 0, unknownShards: [], ftsFailureCount: 0 } },
      companyRoutedRawKeys: { 'wx:client_1': { channel: 'wechat', rawKey: 'wx:client_1', relationshipClass: 'existing_client' } },
      channels: {
        wechat: [{ channel: 'wechat', rawKey: 'wx:client_1', messages: [{ id: 'w1', text: '报价确认', direction: 'inbound', occurredAt: nowDate.toISOString() }] }],
        gmail: [{ channel: 'gmail', rawKey: 'gm:t1', messages: [{ id: 'g1', text: 'invoice', direction: 'inbound', occurredAt: nowDate.toISOString() }] }],
      },
    },
    { cachePath: sharedCachePath },
  );
  // Subset gmail-only write (wechat === 'skipped') MUST preserve existing wechat conversations, status, meta, and routed keys!
  writeUnifiedChannelSnapshot(
    {
      channelStatus: { wechat: 'skipped', gmail: 'ok' },
      companyRoutedRawKeys: { 'gm:t2': { channel: 'gmail', rawKey: 'gm:t2', relationshipClass: 'lead' } },
      channels: {
        wechat: [],
        gmail: [{ channel: 'gmail', rawKey: 'gm:t2', messages: [{ id: 'g2', text: 'new lead', direction: 'inbound', occurredAt: nowDate.toISOString() }] }],
      },
    },
    { cachePath: sharedCachePath },
  );
  const mergedCache = readFreshUnifiedChannelSnapshot({ cachePath: sharedCachePath });
  assert.equal(mergedCache.channelStatus.wechat, 'ok', 'Subset gmail update must NOT overwrite wechat status with skipped');
  assert.equal(mergedCache.channels.wechat.length, 1, 'Subset gmail update must NOT wipe existing wechat messages');
  assert.equal(mergedCache.channels.gmail[0].rawKey, 'gm:t2');
  assert.ok(mergedCache.companyRoutedRawKeys['wx:client_1'], 'Subset gmail update must preserve wechat companyRoutedRawKeys');
  assert.ok(mergedCache.companyRoutedRawKeys['gm:t2']);

  // Also verify dry-run without explicit unifiedCachePath does NOT write state/unified-channel-cache.json on disk!
  const dryHome = join(dir, 'dry-home');
  mkdirSync(join(dryHome, 'state'), { recursive: true, mode: 0o700 });
  await collectAndIngest({
    mode: 'dry-run',
    homeDir: dryHome,
    channels: ['gmail'],
    classifier: 'rules',
    overridesPath: null,
    knownContactsPath: null,
    fixtureData: { channels: { gmail: [] } },
  });
  assert.equal(existsSync(join(dryHome, 'state', 'unified-channel-cache.json')), false, 'dry-run must NOT mutate shared snapshot on disk');

  // 4.2: WeChat checkedChatCount === 0 MUST NOT be classified as complete
  const zeroChatCov = summarizeWechatCoverage({
    stale: false,
    checkedChatCount: 0,
    staleChatCount: 0,
    unknownShards: [],
    ftsFailureCount: 0,
  });
  assert.notEqual(zeroChatCov.status, 'complete', 'checkedChatCount === 0 must never be complete');
  assert.equal(zeroChatCov.reason, 'zero_checked_chats');

  await assert.rejects(
    verifyCommSnapshot({
      homeDir: dir,
      gatewayUrl: 'http://127.0.0.1:4780',
      token: 'tok_item4',
      channelScope: 'wechat',
      overridesPath: null,
      fetcher: async () => Response.json({ items: [] }),
      collectAndIngestFn: async () => ({
        status: 'ok',
        collectedCountsByChannel: { wechat: 0 },
        channelErrors: {},
        channelMeta: {
          wechat: { stale: false, checkedChatCount: 0, staleChatCount: 0, unknownShards: [], ftsFailureCount: 0 },
        },
        plannedPayloads: [],
      }),
    }),
    /微信沟通覆盖不完整/,
  );

  // 4.3: activateD1Pipelines MUST validate ALL pipeline builds & index apply BEFORE enabling schedules or retiring 1.0.0!
  const actHome = join(dir, 'act-home');
  const actInputDir = join(actHome, 'pipeline-inputs');
  mkdirSync(actInputDir, { recursive: true, mode: 0o700 });
  const oldCommSchedule = { id: 'sched-comm-100', pipelineId: 'pipe-comm-100', enabled: true };
  const actPipes = [
    {
      id: 'pipe-comm-100',
      name: 'comm-intake-pipeline',
      version: '1.0.0',
      targetDatasource: 'CommIntakeSource',
      definition: { primaryInput: 'comm', inputs: [{ alias: 'comm', connectionName: 'comm-intake-csv' }] },
    },
  ];
  const actConns = [];
  const actSnaps = new Map();
  const actGw = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    const op = req.url.replace('/ontology/services/', '');
    const json = obj => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (op === 'list_data_connections') return json({ items: actConns });
    if (op === 'register_data_connection') { const c = { id: randomUUID(), ...body }; actConns.push(c); return json(c); }
    if (op === 'probe_data_connection') return json({ schema: { columns: COMM_INTAKE_SEED_HEADERS.map(name => ({ name })) }, rowCount: 0 });
    if (op === 'capture_input_snapshot') {
      const s = { id: randomUUID(), connectionName: body.connectionName, rowCount: 0, contentSha256: '0'.repeat(64) };
      actSnaps.set(s.id, s);
      return json(s);
    }
    if (op === 'list_pipelines') return json({ items: actPipes });
    if (op === 'register_pipeline') { const p = { id: randomUUID(), ...body }; actPipes.push(p); return json(p); }
    if (op === 'preview_pipeline') return json({ samples: [] });
    if (op === 'run_pipeline') {
      const p = actPipes.find(x => x.id === body.pipelineId);
      const isWechat = p.name === 'comm-intake-wechat-pipeline';
      return json({
        id: randomUUID(),
        pipelineId: p.id,
        state: 'succeeded',
        inputRows: isWechat ? 1 : 0,
        emittedRows: 0,
        mergedRows: 0,
        droppedRows: 0,
        quarantinedRows: isWechat ? 1 : 0, // WeChat build quarantines a row -> MUST abort cutover BEFORE retiring comm@1.0.0!
        indexTxIds: [],
        expectationReport: [{ name: 'guard', passed: !isWechat }],
      });
    }
    if (op === 'index_status') return json({ id: body.id, state: 'applied' });
    if (op === 'list_pipeline_sync_schedules') return json({ items: [oldCommSchedule] });
    if (op === 'configure_pipeline_sync_schedule') return json({ id: randomUUID(), ...body });
    if (op === 'set_pipeline_sync_schedule_enabled') {
      oldCommSchedule.enabled = body.enabled;
      return json(oldCommSchedule);
    }
    res.writeHead(404).end();
  });
  actGw.listen(0, '127.0.0.1');
  await once(actGw, 'listening');
  t.after(() => new Promise(r => actGw.close(r)));

  await assert.rejects(
    activateD1Pipelines({
      homeDir: actHome,
      inputDir: actInputDir,
      gatewayUrl: `http://127.0.0.1:${actGw.address().port}`,
      token: 'tok_act_fail',
      argv: ['--comm-intake-decouple'],
    }),
  );
  assert.equal(oldCommSchedule.enabled, true, 'comm-intake-pipeline@1.0.0 schedule MUST stay active when comm-intake-wechat-pipeline build fails/quarantines');

  // 4.4: extractMeetingMinutesOnly --full-minutes & verifyAuxSnapshot('minutes') MUST fail closed when personal deny list is unreadable,
  // and share exact personal calendar isolation parity (including external ID in sourceId)!
  const minOutDir = join(dir, 'min-out');
  mkdirSync(minOutDir, { recursive: true, mode: 0o700 });
  const minFetch = async (url, init) => {
    if (String(url).includes(':4781')) throw new Error('personal gateway unreachable');
    const body = JSON.parse(init.body);
    if (body.query?.from) return Response.json({ items: [] });
    if (body.query?.type === 'Organization') {
      return Response.json({ items: [{ ref: { type: 'Organization', id: 'org-1' }, properties: { id: 'org-1', name: 'Org 1', orgRole: 'client' } }] });
    }
    if (body.query?.type === 'ScheduleEvent') {
      return Response.json({
        items: [
          {
            ref: { type: 'ScheduleEvent', id: 'sched-personal-extonly' },
            properties: {
              id: 'sched-personal-extonly',
              name: 'Org 1 Followup',
              eventKind: 'client_meeting',
              status: 'completed',
              startAt: '2026-12-29T02:00:00.000Z',
              endAt: '2026-12-29T03:00:00.000Z',
              externalCalendarEventId: '',
              sourceSystem: 'feishu_calendar',
              sourceId: 'feishu_evt_personal_secret_99',
              sourceVersion: 'fcal:1234',
              matchedOrganizationId: 'org-1',
              matchedOpportunityId: '',
              relationshipReview: '',
            },
          },
        ],
      });
    }
    return Response.json({ items: [] });
  };
  const emptyMinutesCmd = async () => ({
    ok: true,
    stdout: JSON.stringify({ ok: true, identity: 'user', data: { items: [], has_more: false } }),
  });

  await assert.rejects(
    extractMeetingMinutesOnly({
      homeDir: dir,
      outputDir: minOutDir,
      gatewayUrl: 'http://127.0.0.1:4780',
      token: 'tok_min',
      minutesFullScan: true,
      requirePersonalDenyList: true,
      triggerPipelines: false,
      fetchImpl: minFetch,
      runCommand: emptyMinutesCmd,
      now: nowDate,
    }),
    /个人日程隔离表核验失败/,
  );
  await assert.rejects(
    verifyAuxSnapshot('minutes', {
      homeDir: dir,
      gatewayUrl: 'http://127.0.0.1:4780',
      token: 'tok_min',
      requirePersonalDenyList: true,
      fetchImpl: minFetch,
      runCommand: emptyMinutesCmd,
      now: nowDate,
    }),
    /个人日程隔离表核验失败/,
  );

  const sharedDenySet = new Set(['feishu_evt_personal_secret_99']);
  const exMin = await extractMeetingMinutesOnly({
    homeDir: dir,
    outputDir: minOutDir,
    gatewayUrl: 'http://127.0.0.1:4780',
    token: 'tok_min',
    minutesFullScan: true,
    personalDenyIds: sharedDenySet,
    triggerPipelines: false,
    fetchImpl: minFetch,
    runCommand: emptyMinutesCmd,
    now: nowDate,
  });
  const verMin = await verifyAuxSnapshot('minutes', {
    homeDir: dir,
    gatewayUrl: 'http://127.0.0.1:4780',
    token: 'tok_min',
    personalDenyIds: sharedDenySet,
    fetchImpl: minFetch,
    runCommand: emptyMinutesCmd,
    now: nowDate,
  });
  assert.equal(exMin.files.meeting_minutes.rows, 0, 'Personal event matched by sourceId MUST be isolated from extractMeetingMinutesOnly');
  assert.equal(verMin.rows, 0, 'Personal event matched by sourceId MUST be isolated from verifyAuxSnapshot("minutes")');

  // 4.5: wechat-integrity 15-day gap MUST snap window to 30 (valid in wechat-archive), preserve open gap on empty source,
  // and NOT re-scan 10 minutes later!
  const wx15Dir = join(dir, 'wx-15d');
  mkdirSync(wx15Dir, { mode: 0o700 });
  const tStart = Date.parse('2026-11-01T00:00:00.000Z');
  let wx15Healthy = false;
  const wx15RunDays = [];
  const tick15 = min =>
    runIntegrity({
      dir: wx15Dir,
      apply: true,
      now: tStart + min * 60_000,
      publish: async () => ({ verified: true }),
      notify: async () => ({ verified: true, messageId: `m15-${min}` }),
      reconcile: async () => ({
        total: 0, verified: 0, created: 0, pending: 0, conflicts: 0,
        company: 0, personal: 0, invalid: 0, unknown: 0, failed: 0, expired: 0,
      }),
      prepare: async ({ run, days = 3 }) => {
        // Enforce the exact check from wechat-archive.mjs:190!
        assert.ok(
          [3, 7, 30].includes(days) || (Number.isSafeInteger(days) && days > 30 && days <= 90),
          `Invalid prepareBackfill days=${days}`,
        );
        const cov = wx15Healthy
          ? { gap: false, expired: false, checkedChatCount: 8, staleChatCount: 0, unknownShardCount: 0, ftsFailureCount: 0 }
          : { gap: true, expired: false, checkedChatCount: 8, staleChatCount: 2, unknownShardCount: 1, ftsFailureCount: 1 };
        if (!run) return { status: 'ok', scopeHash: 'scope-15d', coverage: cov, archiveSkipped: false };
        wx15RunDays.push({ min, days });
        return {
          status: 'waiting_source',
          scopeHash: 'scope-15d',
          completeCoverage: false,
          coverage: cov,
          archiveSkipped: false,
          sourceCount: 0,
          candidates: 0,
          staged: 0,
          queueCount: 0,
          invalid: 0,
          unknownChat: 0,
          outsideWindow: 0,
          ambiguous: 0,
          conflicts: 0,
        };
      },
    });

  await tick15(0); // opens gap
  wx15Healthy = true;
  const r15 = await tick15(15 * 24 * 60); // 15 days later -> must snap to 30 (NOT 16!) and stay open on sourceCount=0
  assert.equal(r15.error, null, '15-day gap must NOT fail prepareBackfill with invalid days=16');
  assert.equal(r15.status, 'open', 'Existing gap must stay open when sourceCount === 0');
  assert.equal(wx15RunDays.at(-1).days, 30);

  const countAfter15d = wx15RunDays.length;
  await tick15(15 * 24 * 60 + 10); // 10 minutes later -> must NOT re-scan due to widened days > 3!
  assert.equal(wx15RunDays.length, countAfter15d, '15d widened window must NOT trigger 10-minute rescan loop');

  // 4.6: Partial-channel writeUnifiedChannelSnapshot MUST NOT launder top-level generatedAtMs / windowHours onto unpolled WeChat,
  // and incomplete Gmail --apply MUST NOT advance checkpoint.channels.gmail.lastCollectedAt!
  const { prepareBackfill } = await import('./wechat-archive.mjs');
  const perChCache = join(dir, 'per-channel-bus.json');
  const t0 = Date.parse('2026-12-30T00:00:00.000Z');
  const t45 = t0 + 45 * 60_000;
  writeUnifiedChannelSnapshot(
    {
      generatedAt: new Date(t0).toISOString(),
      windowHours: 48,
      channelStatus: { wechat: 'ok', gmail: 'ok' },
      channelMeta: {
        wechat: { stale: false, checkedChatCount: 5, staleChatCount: 0, unknownShards: [], ftsFailureCount: 0 },
      },
      channels: {
        wechat: [{ channel: 'wechat', rawKey: 'wx:peer_t0', messages: [{ id: 'w-t0', text: 't0 msg', direction: 'inbound', occurredAt: new Date(t0).toISOString() }] }],
        gmail: [{ channel: 'gmail', rawKey: 'gm:t0', messages: [{ id: 'g-t0', text: 't0 mail', direction: 'inbound', occurredAt: new Date(t0).toISOString() }] }],
      },
    },
    { cachePath: perChCache, nowMs: t0 },
  );

  // 45 minutes later, Gmail runs alone (wechat === 'skipped', windowHours: 72) during a WeChat outage
  writeUnifiedChannelSnapshot(
    {
      generatedAt: new Date(t45).toISOString(),
      windowHours: 72,
      channelStatus: { wechat: 'skipped', gmail: 'ok' },
      channels: {
        wechat: [],
        gmail: [{ channel: 'gmail', rawKey: 'gm:t45', messages: [{ id: 'g-t45', text: 't45 mail', direction: 'inbound', occurredAt: new Date(t45).toISOString() }] }],
      },
    },
    { cachePath: perChCache, nowMs: t45 },
  );

  const rawSaved = JSON.parse(readFileSync(perChCache, 'utf8'));
  assert.equal(rawSaved.channelGeneratedAtMs?.wechat, t0, 'Preserved WeChat MUST keep its original t0 generatedAtMs');
  assert.equal(rawSaved.channelGeneratedAtMs?.gmail, t45, 'Polled Gmail MUST stamp t45 generatedAtMs');
  assert.equal(rawSaved.channelWindowHours?.wechat, 48, 'Preserved WeChat MUST keep its original 48h windowHours');
  assert.equal(rawSaved.channelWindowHours?.gmail, 72, 'Polled Gmail MUST stamp 72h windowHours');

  assert.equal(
    readFreshUnifiedChannelSnapshot({ cachePath: perChCache, channel: 'wechat', maxAgeMs: 30 * 60_000, nowMs: t45 }),
    null,
    '45m-old preserved WeChat MUST NOT return fresh for channel: "wechat" (maxAgeMs=30m)',
  );
  const freshGmail = readFreshUnifiedChannelSnapshot({ cachePath: perChCache, channel: 'gmail', maxAgeMs: 30 * 60_000, minWindowHours: 72, nowMs: t45 });
  assert.ok(freshGmail && freshGmail.channelStatus.gmail === 'ok', 'Polled Gmail at t45 MUST be fresh for channel: "gmail"');
  assert.equal(
    readFreshUnifiedChannelSnapshot({ cachePath: perChCache, channel: 'wechat', maxAgeMs: 60 * 60_000, minWindowHours: 72, nowMs: t45 }),
    null,
    '48h-window preserved WeChat MUST NOT satisfy minWindowHours=72',
  );
  const omittedChannelSnap = readFreshUnifiedChannelSnapshot({ cachePath: perChCache, maxAgeMs: 30 * 60_000, nowMs: t45 });
  assert.notEqual(
    omittedChannelSnap?.channelStatus?.wechat,
    'ok',
    'Omitted-channel snapshot reader MUST NOT expose 45m-expired preserved WeChat as status "ok"',
  );

  const bfDir = join(dir, 'wx-bf-outage');
  mkdirSync(bfDir, { mode: 0o700 });
  const bfCheck = await prepareBackfill({
    snapshotPath: perChCache,
    dir: bfDir,
    now: t45,
    run: false,
  });
  assert.equal(bfCheck.coverage.expired, true, 'prepareBackfill MUST detect 45m WeChat outage even after a t45 Gmail snapshot write');
  assert.equal(bfCheck.coverage.gap, true, 'prepareBackfill MUST report gap: true on 45m-stale preserved WeChat');

  // Checkpoint non-advancement when Gmail metadata fetch fails during --apply
  const cpHome = join(dir, 'cp-home');
  mkdirSync(join(cpHome, 'state'), { recursive: true, mode: 0o700 });
  const cpPath = join(cpHome, 'state', 'comm-checkpoint.json');
  const priorCollectedIso = '2026-12-29T00:00:00.000Z';
  writeFileSync(
    cpPath,
    JSON.stringify({
      version: 1,
      updatedAt: priorCollectedIso,
      channels: { gmail: { lastCollectedAt: priorCollectedIso, processedThreads: {} } },
    }),
    { mode: 0o600 },
  );
  const mockGwsFailMeta = join(dir, 'mock-gws-fail-meta.py');
  writeFileSync(
    mockGwsFailMeta,
    [
      'import json, sys',
      'args = sys.argv[1:]',
      'if "getProfile" in args:',
      '    print(json.dumps({"emailAddress": "ops@mandonothing.com"}))',
      'elif "list" in args:',
      '    print(json.dumps({"messages": [{"id": "gm-timeout-apply-1"}]}))',
      'else:',
      '    sys.stderr.write("ETIMEDOUT\\n")',
      '    sys.exit(1)',
    ].join('\n') + '\n',
    { mode: 0o644 },
  );
  const mockApplyGw = createServer((req, res) => {
    if (req.url.startsWith('/health')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', ontologyRelease: 'a'.repeat(64) }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ items: [] }));
  });
  await new Promise(r => mockApplyGw.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => mockApplyGw.close(r)));

  const prevGwsEnv = process.env.MDN_GWS_BRIDGE;
  process.env.MDN_GWS_BRIDGE = mockGwsFailMeta;
  try {
    const applyRes = await collectAndIngest({
      mode: 'apply',
      homeDir: cpHome,
      gatewayUrl: `http://127.0.0.1:${mockApplyGw.address().port}`,
      token: 'tok_apply_cp',
      channels: ['gmail'],
      classifier: 'rules',
      checkpointPath: cpPath,
      unifiedCachePath: join(cpHome, 'state', 'unified.json'),
      busLockPath: join(cpHome, 'state', 'bus.lock'),
      overridesPath: null,
      knownContactsPath: null,
      now: new Date(t45),
    });
    assert.equal(applyRes.channelMeta?.gmail?.complete, false);
  } finally {
    if (prevGwsEnv === undefined) delete process.env.MDN_GWS_BRIDGE;
    else process.env.MDN_GWS_BRIDGE = prevGwsEnv;
  }
  const savedCp = JSON.parse(readFileSync(cpPath, 'utf8'));
  assert.equal(
    savedCp.channels?.gmail?.lastCollectedAt,
    priorCollectedIso,
    'Incomplete Gmail --apply run MUST NOT advance checkpoint.channels.gmail.lastCollectedAt past missed messages',
  );
});
