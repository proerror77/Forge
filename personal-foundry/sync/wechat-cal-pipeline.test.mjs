import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PALANTIR_EXTRACTION_PROMPT,
  bindPersistedInteractionContexts,
  buildFeishuCalendarSyncRequest,
  buildOwnedFeishuCalendarEventIndex,
  buildPipelineIngestionRows,
  collectFeishuCalendarAndTasksChannel,
  collectPersonalGmailChannel,
  collectWeChatChannel,
  filterPersistedPipelineRows,
  normalizeIso,
  reconcileFeishuCalendarReadback,
  resolvePersonalCalendarId,
  resolveTargetCalendarId,
  shouldSkipFeishuCalendarReadback,
} from './sync-personal-life.mjs';
import {
  PERSONAL_STREAM_PIPELINES,
  clearPipelineCache,
  comparePipelineVersions,
  ingestViaPipeline,
  selectLatestAndSupersededPipelines,
} from './personal-pipeline-ingest.mjs';
import {
  activatePersonalPipelines,
  buildPipelineSpec,
} from '../deploy/activate-personal-pipelines.mjs';
import { syncPersonalPipelineSchedules } from '../deploy/provision-personal-capabilities.mjs';

// 用写入的 CSV 生成与 Foundry 一致的快照、构建和索引回执。
function pipelineService(inputDir, pipelines, onRun = () => {}) {
  const scope = { owner: 'test-owner', ontology: 'PersonalLife' };
  const specs = Object.values(PERSONAL_STREAM_PIPELINES);
  const snapshots = new Map();
  const builds = new Map();
  return async (name, input) => {
    if (name === 'list_pipelines') {
      return { items: pipelines.map(p => ({ ...scope, ...p, targetDatasource: specs.find(s => s.pipelineName === p.name).datasource })) };
    }
    if (name === 'capture_input_snapshot') {
      const spec = specs.find(s => s.connectionName === input.connectionName);
      const csv = readFileSync(join(inputDir, spec.file));
      const snapshot = {
        ...scope, id: 'snap-' + spec.alias, connectionName: spec.connectionName, completeInput: true,
        schema: { format: 'csv' }, rowCount: csv.toString().trimEnd().split('\n').length - 1,
        snapshotDigest: createHash('sha256').update(csv).digest('hex'),
      };
      snapshots.set(snapshot.id, snapshot);
      return snapshot;
    }
    if (name === 'run_pipeline') {
      onRun(input);
      const inputSnapshotIds = Object.values(input.inputSnapshots);
      const inputRows = snapshots.get(inputSnapshotIds[0]).rowCount;
      const build = {
        ...scope, id: 'bld-' + input.pipelineId, release: 'test-release', pipelineId: input.pipelineId, mode: input.mode,
        inputSnapshotIds, state: 'succeeded', inputRows, emittedRows: inputRows, mergedRows: 0, droppedRows: 0,
        quarantinedRows: 0, indexTxIds: ['tx-' + input.pipelineId],
      };
      builds.set(build.id, build);
      return build;
    }
    if (name === 'get_pipeline_build') {
      return { ...builds.get(input.buildId), visibility: { state: 'applied', appliedAt: '2026-12-09T05:03:00Z' } };
    }
    if (name === 'index_status') {
      const pipeline = pipelines.find(p => 'tx-' + p.id === input.id);
      const spec = specs.find(s => s.pipelineName === pipeline.name);
      return { id: input.id, state: 'applied', source: spec.datasource, release: 'test-release', offset: '1', applied_offset: '1', appliedAt: '2026-12-09T05:03:00Z' };
    }
    throw new Error('未知管道服务 ' + name);
  };
}

const PERSONAL_CAL_ID = 'feishu.cn_testPersonalCal00000001@group.calendar.feishu.cn';

test('normalizeIso parses wx local datetime strings and Unix timestamps accurately', () => {
  assert.equal(normalizeIso('2026-12-07 21:15'), '2026-12-07T21:15:00+08:00');
  assert.equal(normalizeIso('2026-12-07 21:15:35'), '2026-12-07T21:15:35+08:00');
  assert.equal(normalizeIso(1796649335), '2026-12-07T21:15:35+08:00');
  assert.equal(normalizeIso('1796649335'), '2026-12-07T21:15:35+08:00');
  assert.equal(normalizeIso(1796649335000), '2026-12-07T21:15:35+08:00');
});

test('collectWeChatChannel ignores skipped unified cache, uses wx --with-meta -n, and surfaces unknown_shards', async () => {
  const nowMs = Date.parse('2026-12-09T05:30:00+08:00');
  const commands = [];
  const res = await collectWeChatChannel(7, 10, 18, {
    nowMs,
    readSnapshot: () => ({
      version: 1,
      ageMs: 60_000,
      windowHours: 48,
      channelStatus: { wechat: 'skipped', feishu_im: 'ok', feishu_mail: 'ok', gmail: 'ok' },
      channels: { wechat: [], gmail: [] },
    }),
    withLock: async (_label, fn) => fn(),
    runCommand: async (cmd, args) => {
      commands.push([cmd, args]);
      if (args.includes('sessions')) {
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            meta: {
              status: 'possibly_stale_unknown_shards',
              unknown_shards: ['message/message_1.db'],
            },
            sessions: [
              {
                username: 'wxid_friend_alice',
                chat: 'Alice',
                chat_type: 'private',
                is_group: false,
                timestamp: 1796748776,
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        stderr: '',
        stdout: JSON.stringify({
          meta: {
            status: 'possibly_stale_unknown_shards',
            unknown_shards: ['message/message_1.db'],
            chat_latest_timestamp: 1796649350,
            session_last_timestamp: 1796748776,
          },
          messages: [
            {
              sender: 'Alice',
              content: '明晚7点在安福路一起吃晚饭吧',
              time: '2026-12-07 21:15',
              timestamp: 1796649335,
              type: '文本',
            },
            {
              sender_name: '我',
              text: '好呀，周二晚上19:00不见不散',
              time: '2026-12-07 21:16',
              type: '文本',
            },
          ],
        }),
      };
    },
  });

  assert.equal(res.status, 'partial');
  assert.equal(res.cacheHit, false);
  assert.equal(res.stale, true);
  assert.deepEqual(res.unknownShards, ['message/message_1.db']);
  assert.equal(res.staleChats.length, 1);
  assert.equal(res.staleChats[0].username, 'wxid_friend_alice');
  assert.ok(res.warnings.some(w => w.includes('message/message_1.db') && w.includes('incomplete')));

  // Verify exact CLI flags: --with-meta and -n (never --limit)
  assert.deepEqual(commands[0], ['wx', ['--with-meta', 'sessions', '-n', '120', '--json']]);
  assert.deepEqual(commands[1], ['wx', ['--with-meta', 'history', 'wxid_friend_alice', '-n', '18', '--json']]);

  assert.equal(res.threads.length, 1);
  assert.equal(res.threads[0].title, 'Alice');
  assert.equal(res.threads[0].startAt, '2026-12-07T21:15:35+08:00');
  assert.equal(res.threads[0].endAt, '2026-12-07T21:16:00+08:00');
  assert.match(res.threads[0].transcript, /Alice: 明晚7点在安福路一起吃晚饭吧/);
  assert.match(res.threads[0].transcript, /我: 好呀，周二晚上19:00不见不散/);
});

test('collectWeChatChannel uses unified cache ONLY when channelStatus.wechat === ok', async () => {
  const nowMs = Date.parse('2026-12-09T05:30:00+08:00');
  let wxCalled = false;
  const res = await collectWeChatChannel(7, 10, 18, {
    nowMs,
    readSnapshot: () => ({
      version: 1,
      ageMs: 12_000,
      windowHours: 48,
      channelStatus: { wechat: 'ok', feishu_im: 'ok', feishu_mail: 'ok', gmail: 'ok' },
      companyRoutedRawKeys: {},
      channels: {
        wechat: [
          {
            rawKey: 'wx:wxid_friend_bob',
            rawSourceRef: 'wxid_friend_bob',
            peerName: 'Bob',
            isGroup: false,
            messages: [
              {
                occurredAt: '2026-12-08T18:00:00+08:00',
                sender: 'Bob',
                text: '周六上午去打泰拳吗',
              },
            ],
          },
        ],
        gmail: [],
      },
    }),
    withLock: async (_label, fn) => fn(),
    runCommand: async () => {
      wxCalled = true;
      return { ok: false, stdout: '', stderr: 'should not be called' };
    },
  });

  assert.equal(wxCalled, false);
  assert.equal(res.cacheHit, true);
  assert.equal(res.threads.length, 1);
  assert.equal(res.threads[0].title, 'Bob');
});

test('collectPersonalGmailChannel skips unified cache when channelStatus.gmail is skipped', async () => {
  const nowMs = Date.parse('2026-12-09T05:30:00+08:00');
  let gwsCalled = 0;
  const res = await collectPersonalGmailChannel(7, 5, {
    nowMs,
    hasGwsBridge: true,
    readSnapshot: () => ({
      version: 1,
      ageMs: 5_000,
      windowHours: 48,
      channelStatus: { wechat: 'skipped', feishu_im: 'ok', feishu_mail: 'ok', gmail: 'skipped' },
      channels: { wechat: [], gmail: [] },
    }),
    withLock: async (_label, fn) => fn(),
    runCommand: async () => {
      gwsCalled += 1;
      return { ok: true, stdout: JSON.stringify({ messages: [] }), stderr: '' };
    },
  });

  assert.equal(res.status, 'ok');
  assert.equal(res.cacheHit, false);
  assert.equal(gwsCalled, 2);
});

test('collectFeishuCalendarAndTasksChannel reads both MDN_OWN_FEISHU_CALENDAR_ID and primary, deduplicates by eventId, and preserves calendarId', async () => {
  const nowDate = new Date('2026-12-09T05:30:00+08:00');
  const seenCalendarIds = [];
  const res = await collectFeishuCalendarAndTasksChannel(nowDate, {
    personalCalendarId: PERSONAL_CAL_ID,
    runCommand: async (_cmd, args) => {
      if (args[0] === 'calendar') {
        const calIdx = args.indexOf('--calendar-id');
        const calId = calIdx >= 0 ? args[calIdx + 1] : 'primary';
        seenCalendarIds.push(calId);
        if (calId === PERSONAL_CAL_ID) {
          return {
            ok: true,
            stderr: '',
            stdout: JSON.stringify({
              data: [
                {
                  event_id: 'evt_personal_dinner',
                  summary: '私人晚餐',
                  start_time: { datetime: '2026-12-10T19:00:00+08:00' },
                  end_time: { datetime: '2026-12-10T21:00:00+08:00' },
                },
                {
                  event_id: 'evt_shared_dup',
                  summary: '泰拳私教课',
                  start_time: { datetime: '2026-12-11T10:00:00+08:00' },
                  end_time: { datetime: '2026-12-11T11:30:00+08:00' },
                },
              ],
            }),
          };
        }
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            data: [
              {
                event_id: 'evt_shared_dup',
                summary: '泰拳私教课',
                start_time: { datetime: '2026-12-11T10:00:00+08:00' },
                end_time: { datetime: '2026-12-11T11:30:00+08:00' },
              },
              {
                event_id: 'evt_primary_only',
                summary: '体检复查',
                start_time: { datetime: '2026-12-12T09:00:00+08:00' },
                end_time: { datetime: '2026-12-12T10:30:00+08:00' },
              },
              {
                event_id: 'evt_company_blocked',
                summary: '[公司] 客户方案评审',
                start_time: { datetime: '2026-12-12T14:00:00+08:00' },
                end_time: { datetime: '2026-12-12T15:00:00+08:00' },
              },
            ],
          }),
        };
      }
      return { ok: true, stderr: '', stdout: JSON.stringify({ data: { items: [] } }) };
    },
  });

  assert.deepEqual(seenCalendarIds, [PERSONAL_CAL_ID, 'primary']);
  assert.deepEqual(res.calendarsRead, [PERSONAL_CAL_ID, 'primary']);
  assert.equal(res.calendarEvents.length, 3);

  const byId = new Map(res.calendarEvents.map(e => [e.eventId, e]));
  assert.equal(byId.get('evt_personal_dinner').calendarId, PERSONAL_CAL_ID);
  assert.equal(byId.get('evt_shared_dup').calendarId, PERSONAL_CAL_ID);
  assert.equal(byId.get('evt_primary_only').calendarId, 'primary');
  assert.equal(byId.has('evt_company_blocked'), false);

  const rows = buildPipelineIngestionRows({
    wechat: { threads: [] },
    feishu: res,
    gmail: { threads: [] },
    aiSessions: { sessions: [] },
    observedAt: '2026-12-09T05:30:00+08:00',
  });
  const dinnerEv = rows.evidences.find(e => e.sourceRef.externalId === 'evt_personal_dinner');
  const primaryEv = rows.evidences.find(e => e.sourceRef.externalId === 'evt_primary_only');
  assert.equal(dinnerEv.sourceRef.locator, `feishu://calendar/${PERSONAL_CAL_ID}/evt_personal_dinner`);
  assert.equal(primaryEv.sourceRef.locator, 'feishu://calendar/primary/evt_primary_only');
});

test('resolvePersonalCalendarId and Step B5 RequestSelfSync pass calendarId accurately', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'personal-cal-env-'));
  try {
    writeFileSync(join(tmp, 'env'), `MDN_OWN_FEISHU_CALENDAR_ID=${PERSONAL_CAL_ID}\n`);
    assert.equal(resolvePersonalCalendarId({ env: {}, personalHomeDir: tmp }), PERSONAL_CAL_ID);
    assert.equal(resolvePersonalCalendarId({ env: { MDN_OWN_FEISHU_CALENDAR_ID: 'primary' } }), null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const calMap = new Map([
    ['evt_on_primary', 'primary'],
    ['evt_on_personal', PERSONAL_CAL_ID],
  ]);

  // Create routes to personalCalendarId when set, or primary when unset
  const createReq = buildFeishuCalendarSyncRequest(
    {
      id: 'evt-dinner-1',
      revision: 1,
      title: '安福路晚餐',
      window: { startAt: '2026-12-10T19:00:00+08:00', endAt: '2026-12-10T20:30:00+08:00' },
      notes: '和 Alice 约饭',
      accessScope: 'PRIVATE',
    },
    'calendar_create',
    { personalCalendarId: PERSONAL_CAL_ID, feishuEventCalendarMap: calMap },
  );
  assert.equal(JSON.parse(createReq.input.payloadJson).calendarId, PERSONAL_CAL_ID);

  const createFallbackReq = buildFeishuCalendarSyncRequest(
    {
      id: 'evt-dinner-1',
      revision: 1,
      title: '安福路晚餐',
      window: { startAt: '2026-12-10T19:00:00+08:00', endAt: '2026-12-10T20:30:00+08:00' },
    },
    'calendar_create',
    { personalCalendarId: null, feishuEventCalendarMap: calMap },
  );
  assert.equal(JSON.parse(createFallbackReq.input.payloadJson).calendarId, 'primary');

  // Update preserves source calendar (primary vs 個人)
  const updatePrimaryReq = buildFeishuCalendarSyncRequest(
    {
      id: 'evt-2',
      revision: 2,
      title: '体检复查',
      externalCalendarEventId: 'evt_on_primary',
      window: { startAt: '2026-12-12T10:00:00+08:00', endAt: '2026-12-12T11:30:00+08:00' },
    },
    'calendar_update',
    { personalCalendarId: PERSONAL_CAL_ID, feishuEventCalendarMap: calMap },
  );
  assert.equal(JSON.parse(updatePrimaryReq.input.payloadJson).calendarId, 'primary');

  const deletePersonalReq = buildFeishuCalendarSyncRequest(
    {
      id: 'evt-3',
      revision: 3,
      title: '私人晚餐',
      externalCalendarEventId: 'evt_on_personal',
    },
    'calendar_delete',
    { personalCalendarId: PERSONAL_CAL_ID, feishuEventCalendarMap: calMap },
  );
  assert.equal(JSON.parse(deletePersonalReq.input.payloadJson).calendarId, PERSONAL_CAL_ID);
  assert.equal(resolveTargetCalendarId({ externalCalendarEventId: 'unknown_id' }, { personalCalendarId: PERSONAL_CAL_ID, feishuEventCalendarMap: calMap }), PERSONAL_CAL_ID);

  // Prompt explicitly guides WeChat personal event extraction + relative dates + confirmed status
  assert.match(PALANTIR_EXTRACTION_PROMPT, /明天\/后天/);
  assert.match(PALANTIR_EXTRACTION_PROMPT, /timeStatus="confirmed"/);
  assert.match(PALANTIR_EXTRACTION_PROMPT, /对应消息行的时间戳/);
});

test('personal-subs-billing-evidence-pipeline@1.1.0 allows 0-row CSV batches and cleanly migrates 1.0.0 schedule', async () => {
  assert.equal(PERSONAL_STREAM_PIPELINES.subsBillingEvidence.version, '1.1.0');
  assert.equal(PERSONAL_STREAM_PIPELINES.subsBillingEvidence.minRows, 0);
  assert.equal(PERSONAL_STREAM_PIPELINES.contactIdentities.version, '1.0.0');
  assert.equal(PERSONAL_STREAM_PIPELINES.contactIdentities.minRows, 1);

  const mockOntology = {
    dataSources: [
      { apiName: 'ContactIdentityStreamSource', objectType: 'ContactIdentity', properties: { id: 'id' } },
      { apiName: 'InteractionStreamSource', objectType: 'Interaction', properties: { id: 'id' } },
      { apiName: 'EvidenceStreamSource', objectType: 'Evidence', properties: { id: 'id' } },
    ],
    objectTypes: [
      {
        apiName: 'ContactIdentity',
        properties: {
          platform: { schema: { enum: ['wechat', 'email'] } },
          resolutionStatus: { schema: { enum: ['unresolved', 'resolved'] } },
        },
      },
      {
        apiName: 'Interaction',
        properties: {
          channel: { schema: { enum: ['wechat', 'gmail'] } },
        },
      },
      {
        apiName: 'Evidence',
        properties: {
          status: { schema: { enum: ['active', 'retracted'] } },
        },
      },
    ],
  };

  const subsBody = buildPipelineSpec(PERSONAL_STREAM_PIPELINES.subsBillingEvidence, mockOntology);
  assert.equal(subsBody.version, '1.1.0');
  const bounds = subsBody.definition.expectations.find(e => e.kind === 'row_count_bounds');
  assert.equal(bounds.minRows, 0);
  assert.equal(bounds.maxQuarantineRatio, 0.5);

  const evBody = buildPipelineSpec(PERSONAL_STREAM_PIPELINES.evidences, mockOntology);
  assert.equal(evBody.version, '1.0.0');
  assert.equal(evBody.definition.expectations.find(e => e.kind === 'row_count_bounds').minRows, 1);

  // Test activatePersonalPipelines migration from 1.0.0 -> 1.1.0
  const calls = [];
  const tmpInputDir = mkdtempSync(join(tmpdir(), 'personal-pipe-inputs-'));
  try {
    const existingPipelines = [
      { id: 'pipe-cid-100', name: 'personal-contact-identities-pipeline', version: '1.0.0', targetDatasource: 'ContactIdentityStreamSource' },
      { id: 'pipe-int-100', name: 'personal-interactions-pipeline', version: '1.0.0', targetDatasource: 'InteractionStreamSource' },
      { id: 'pipe-ev-100', name: 'personal-evidence-pipeline', version: '1.0.0', targetDatasource: 'EvidenceStreamSource' },
      { id: 'pipe-subs-100', name: 'personal-subs-billing-evidence-pipeline', version: '1.0.0', targetDatasource: 'EvidenceStreamSource' },
    ];
    const existingSchedules = [
      { id: 'sched-subs-100', pipelineId: 'pipe-subs-100', intervalSeconds: 43_200, mode: 'full', enabled: true, skipUnchanged: true },
    ];
    const svc = async (name, body) => {
      calls.push({ name, body });
      if (name === 'list_data_connections') return { items: [] };
      if (name === 'list_pipelines') return { items: existingPipelines };
      if (name === 'list_pipeline_sync_schedules') return { items: existingSchedules };
      if (name === 'register_data_connection') return { id: `conn-${body.name}`, name: body.name };
      if (name === 'register_pipeline') return { id: 'pipe-subs-110', name: body.name, version: body.version, targetDatasource: body.targetDatasource };
      if (name === 'configure_pipeline_sync_schedule') return { id: 'sched-subs-110', ...body };
      if (name === 'set_pipeline_sync_schedule_enabled') return { ok: true, ...body };
      throw new Error(`Unexpected service ${name}`);
    };

    const report = await activatePersonalPipelines({ svc, ontology: mockOntology, inputDir: tmpInputDir });
    const subsPipe = report.pipelines.find(p => p.name === 'personal-subs-billing-evidence-pipeline');
    assert.equal(subsPipe.version, '1.1.0');
    assert.equal(subsPipe.id, 'pipe-subs-110');
    assert.equal(report.migratedSchedules.length, 1);
    assert.deepEqual(report.migratedSchedules[0], {
      pipelineName: 'personal-subs-billing-evidence-pipeline',
      fromPipelineId: 'pipe-subs-100',
      fromVersion: '1.0.0',
      toPipelineId: 'pipe-subs-110',
      toVersion: '1.1.0',
      intervalSeconds: 43_200,
      disabledOldSchedule: true,
    });
    assert.ok(
      calls.some(
        c =>
          c.name === 'configure_pipeline_sync_schedule' &&
          c.body.pipelineId === 'pipe-subs-110' &&
          c.body.enabled === true &&
          c.body.skipUnchanged === true,
      ),
    );
    assert.ok(
      calls.some(
        c =>
          c.name === 'set_pipeline_sync_schedule_enabled' &&
          c.body.pipelineId === 'pipe-subs-100' &&
          c.body.enabled === false,
      ),
    );

    // Test provision-personal-capabilities syncPersonalPipelineSchedules only enables latest and disables superseded
    const provCalls = [];
    const provResult = await syncPersonalPipelineSchedules(
      async (name, body) => {
        provCalls.push({ name, body });
        if (name === 'configure_pipeline_sync_schedule') return { id: `sched-${body.pipelineId}`, ...body };
        if (name === 'set_pipeline_sync_schedule_enabled') return { ok: true, ...body };
        throw new Error(`Unexpected ${name}`);
      },
      {
        allPipelines: [
          ...existingPipelines,
          { id: 'pipe-subs-110', name: 'personal-subs-billing-evidence-pipeline', version: '1.1.0', targetDatasource: 'EvidenceStreamSource' },
        ],
        existingSchedules,
      },
    );
    assert.equal(provResult.latest.length, 4);
    assert.equal(provResult.superseded.length, 1);
    assert.equal(provResult.superseded[0].id, 'pipe-subs-100');
    assert.equal(provResult.disabledSupersededSchedules.length, 1);
    assert.equal(provResult.disabledSupersededSchedules[0].pipelineId, 'pipe-subs-100');
    assert.ok(
      provCalls.every(
        c => c.name !== 'configure_pipeline_sync_schedule' || c.body.pipelineId !== 'pipe-subs-100',
      ),
    );

    // Test version selection helper & ingestViaPipeline selecting 1.1.0 over 1.0.0
    assert.ok(comparePipelineVersions('1.10.0', '1.2.0') > 0);
    assert.ok(comparePipelineVersions('1.1.0', '1.0.0') > 0);
    const split = selectLatestAndSupersededPipelines([
      { id: 'a', name: 'p', version: '1.0.0' },
      { id: 'b', name: 'p', version: '1.1.0' },
    ]);
    assert.equal(split.latest[0].id, 'b');
    assert.equal(split.superseded[0].id, 'a');

    clearPipelineCache();
    let ranPipelineId = null;
    const ingestRes = await ingestViaPipeline(
      pipelineService(tmpInputDir, [
        { id: 'pipe-subs-100', name: 'personal-subs-billing-evidence-pipeline', version: '1.0.0', definition: { primaryInput: 'billing' } },
        { id: 'pipe-subs-110', name: 'personal-subs-billing-evidence-pipeline', version: '1.1.0', definition: { primaryInput: 'billing' } },
      ], input => { ranPipelineId = input.pipelineId; }),
      'subsBillingEvidence',
      [
        {
          id: 'ev-bill-1',
          title: 'Apple iCloud 续费账单',
          dedupeKey: 'ev-bill-1',
          excerpt: 'iCloud+ 月费扣款成功',
          excerptHash: 'abc123',
          status: 'active',
          updatedAt: '2026-12-09T05:00:00+08:00',
        },
      ],
      { inputDir: tmpInputDir },
    );
    assert.equal(ranPipelineId, 'pipe-subs-110');
    assert.equal(ingestRes.state, 'applied');
  } finally {
    rmSync(tmpInputDir, { recursive: true, force: true });
  }
});

test('同一 Gmail 邮箱只生成一个联系人，保留各线程的互动、证据和绑定', async t => {
  const inputDir = mkdtempSync(join(tmpdir(), 'personal-gmail-'));
  clearPipelineCache();
  t.after(() => {
    clearPipelineCache();
    rmSync(inputDir, { recursive: true, force: true });
  });
  const observedAt = '2026-12-09T11:15:00+08:00';
  const email = 'alice@example.test';
  const cid = 'cid-em-' + createHash('sha256').update(email).digest('hex').slice(0, 18);
  const thread = (threadId, senderName, endAt, senderEmail = email) => ({
    threadId, sessionKey: 'gmail-thread-' + threadId, channel: 'gmail', senderEmail, senderName,
    startAt: '2026-12-09T09:00:00+08:00', endAt, subject: threadId, transcript: senderName + ' ' + threadId,
  });
  const build = threads => buildPipelineIngestionRows({ wechat: {}, feishu: {}, aiSessions: {}, gmail: { threads }, observedAt });
  const first = thread('tennis', 'Alice', '2026-12-09T09:10:00+08:00');
  const last = thread('dinner', 'alice', '2026-12-09T10:10:00+08:00');
  const gmail = { threads: [first, last] };
  const rows = build(gmail.threads);
  const service = pipelineService(inputDir, [
    { id: 'pipe-cid', name: 'personal-contact-identities-pipeline', version: '1.0.0', definition: { primaryInput: 'identities' } },
  ]);
  const receipt = await ingestViaPipeline(service, 'contactIdentities', rows.contactIdentities, { inputDir });
  assert.equal(receipt.state, 'applied');
  assert.equal(receipt.submitted, 2); // 飞书本人和一个邮箱
  const contacts = rows.contactIdentities.filter(row => row.platform === 'email');
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].id, cid);
  assert.equal(contacts[0].externalId, email);
  assert.equal(contacts[0].displayName, 'Alice');
  assert.equal(contacts[0].title, 'email:Alice');
  assert.deepEqual(build([last, first]).contactIdentities, rows.contactIdentities);
  assert.deepEqual(rows.interactions.map(row => row.participantSummary), ['Sonic ↔ Alice', 'Sonic ↔ alice']);
  assert.deepEqual(rows.evidences.map(row => row.excerpt), [first.transcript, last.transcript]);
  const bound = [];
  const peer = { type: 'Person', id: 'friend' };
  await bindPersistedInteractionContexts({
    client: { applyAction: async (_action, _id, input) => bound.push(input) },
    selfRef: { type: 'Person', id: 'self' }, observedAt, gmail, resolveParticipant: () => peer,
    validCidIds: new Set([cid]),
    validInteractionIds: new Set(rows.interactions.map(row => row.id)),
    validEvidenceIds: new Set(rows.evidences.map(row => row.id)),
  });
  assert.equal(bound.length, 2);
  assert.notEqual(first._interactionId, last._interactionId);
  assert.notEqual(first._evidenceId, last._evidenceId);
  for (const [i, item] of gmail.threads.entries()) {
    assert.equal(item._contactIdentityId, cid);
    assert.equal(bound[i].interaction.id, item._interactionId);
    assert.equal(bound[i].evidenceRefs[0].id, item._evidenceId);
    assert.deepEqual(bound[i].participantRefs[1], peer);
  }

  const renamed = thread('trip', 'Alice Li', last.endAt, ' Alice@EXAMPLE.test ');
  const tagged = thread('travel', 'Alice Li', last.endAt, 'alice+trip@example.test');
  const distinct = build([first, renamed, tagged]).contactIdentities.filter(row => row.platform === 'email');
  assert.deepEqual(distinct.map(row => row.externalId), [email, tagged.senderEmail]);
  assert.equal(distinct[0].displayName, 'Alice Li');
  assert.notEqual(distinct[0].id, distinct[1].id);
  const tied = thread('cinema', 'Alice Ma', renamed.endAt);
  assert.deepEqual(build([tied, renamed]).contactIdentities, build([renamed, tied]).contactIdentities);
  await assert.rejects(ingestViaPipeline(service, 'contactIdentities', [
    distinct[0], { ...distinct[1], id: cid, dedupeKey: cid },
  ], { inputDir }), /同一行标识对应不同输入/);
});

test('ingestViaPipeline propagates excludedIds so boundary-excluded interactions never reach BindInteractionContext', async () => {
  const tmpInputDir = mkdtempSync(join(tmpdir(), 'personal-pipe-excluded-'));
  try {
    const observedAt = '2026-12-09T11:15:00+08:00';
    const wechat = {
      threads: [
        {
          sessionKey: 'wxid_friend_alice',
          title: 'Alice',
          isGroup: false,
          startAt: '2026-12-09T09:00:00+08:00',
          endAt: '2026-12-09T09:15:00+08:00',
          transcript: '[2026-12-09T09:00:00+08:00] Alice: 周末一起打球吧',
        },
      ],
    };
    const gmail = {
      threads: [
        {
          sessionKey: 'gmail-thread-acme-001',
          threadId: 'acme-001',
          subject: 'AcmeCorp Q4 合作报价确认',
          senderEmail: 'partner@external.example',
          senderName: 'External Partner',
          isBooking: false,
          startAt: '2026-12-09T10:00:00+08:00',
          endAt: '2026-12-09T10:10:00+08:00',
          lines: ['关于 AcmeCorp 项目后续交付安排'],
          transcript: '[2026-12-09T10:00] External Partner: AcmeCorp Q4 合作报价确认',
        },
      ],
    };

    const pipelineRows = buildPipelineIngestionRows({
      wechat,
      feishu: { calendarEvents: [] },
      gmail,
      aiSessions: { sessions: [] },
      observedAt,
    });
    const wxInteractionId = wechat.threads[0]._interactionId;
    const gmInteractionId = gmail.threads[0]._interactionId;
    const gmEvidenceId = gmail.threads[0]._evidenceId;
    assert.ok(wxInteractionId && gmInteractionId && gmEvidenceId);

    clearPipelineCache();
    const mockSvc = pipelineService(tmpInputDir, [
      { id: 'pipe-cid', name: 'personal-contact-identities-pipeline', version: '1.0.0', definition: { primaryInput: 'identities' } },
      { id: 'pipe-int', name: 'personal-interactions-pipeline', version: '1.0.0', definition: { primaryInput: 'interactions' } },
      { id: 'pipe-ev', name: 'personal-evidence-pipeline', version: '1.0.0', definition: { primaryInput: 'evidence' } },
    ]);

    const opts = { inputDir: tmpInputDir, companyOrgNames: ['AcmeCorp'] };
    const [cidIngest, interIngest, evIngest] = await Promise.all([
      ingestViaPipeline(mockSvc, 'contactIdentities', pipelineRows.contactIdentities, opts),
      ingestViaPipeline(mockSvc, 'interactions', pipelineRows.interactions, opts),
      ingestViaPipeline(mockSvc, 'evidences', pipelineRows.evidences, opts),
    ]);

    assert.equal(interIngest.excludedByBoundary, 1);
    assert.deepEqual(interIngest.excludedIds, [gmInteractionId]);
    assert.equal(evIngest.excludedByBoundary, 1);
    assert.deepEqual(evIngest.excludedIds, [gmEvidenceId]);

    // Also verify skipped_empty returns excludedIds when all candidate rows are excluded by boundary
    const allExcluded = await ingestViaPipeline(
      mockSvc,
      'interactions',
      pipelineRows.interactions.filter(r => r.id === gmInteractionId),
      opts,
    );
    assert.equal(allExcluded.state, 'skipped_empty');
    assert.equal(allExcluded.excludedByBoundary, 1);
    assert.deepEqual(allExcluded.excludedIds, [gmInteractionId]);

    // Strip quarantined & excluded rows before computing valid IDs and binding contexts
    filterPersistedPipelineRows(pipelineRows, [cidIngest, interIngest, evIngest]);
    const validInteractionIds = new Set(pipelineRows.interactions.map(x => x.id));
    const validEvidenceIds = new Set(pipelineRows.evidences.map(e => e.id));
    assert.equal(validInteractionIds.has(wxInteractionId), true);
    assert.equal(validInteractionIds.has(gmInteractionId), false);
    assert.equal(validEvidenceIds.has(gmEvidenceId), false);

    const boundCalls = [];
    const boundCount = await bindPersistedInteractionContexts({
      client: {
        async applyAction(action, requestId, input) {
          boundCalls.push({ action, requestId, input });
          return { ok: true };
        },
      },
      selfRef: { type: 'Person', id: 'person-self' },
      observedAt,
      aiSessions: { sessions: [] },
      wechat,
      gmail,
      validInteractionIds,
      validEvidenceIds,
    });

    assert.equal(boundCount, 1);
    assert.equal(boundCalls.length, 1);
    assert.equal(boundCalls[0].action, 'BindInteractionContext');
    assert.equal(boundCalls[0].input.interaction.id, wxInteractionId);
    assert.ok(
      boundCalls.every(c => c.input.interaction.id !== gmInteractionId),
      'Boundary-excluded Gmail interaction MUST NOT reach BindInteractionContext',
    );
  } finally {
    rmSync(tmpInputDir, { recursive: true, force: true });
  }
});

test('shouldSkipFeishuCalendarReadback skips echoes owned by existing non-cancelled Events and allows unowned Feishu-only events', () => {
  const existingEvents = [
    {
      id: 'evt-20261209-mz-weihuang-dinner',
      dedupeKey: '20261209-mz-weihuang-dinner',
      title: '和老魏黄晚饭',
      status: 'confirmed',
      externalCalendarEventId: 'fcal_ext_dinner_001',
    },
    {
      id: 'evt-20261209-mz-les-miserables-movie',
      dedupeKey: '20261209-mz-les-miserables-movie',
      title: '看悲惨世界电影',
      status: 'completed',
      externalCalendarEventId: 'fcal_ext_movie_002',
    },
    {
      id: 'evt-cancelled-legacy',
      dedupeKey: 'cancelled-legacy',
      title: '已取消聚餐',
      status: 'cancelled',
      externalCalendarEventId: 'fcal_ext_cancelled_003',
    },
    {
      id: 'evt-synced-via-receipt-only',
      dedupeKey: 'synced-via-receipt-only',
      title: '通过同步回执关联的聚会',
      status: 'confirmed',
      externalCalendarEventId: null,
      externalSyncs: [
        {
          id: 'sync-1',
          connector: 'feishu_calendar',
          operation: 'calendar_create',
          status: 'dispatched',
          externalResourceId: 'fcal_ext_receipt_004',
        },
      ],
    },
  ];

  const index = buildOwnedFeishuCalendarEventIndex(existingEvents);

  // 1. Owned by confirmed existing event -> skip echo
  const dinnerCheck = shouldSkipFeishuCalendarReadback({ eventId: 'fcal_ext_dinner_001' }, index);
  assert.deepEqual(dinnerCheck, {
    skip: true,
    reason: 'owned_by_existing_event',
    ownerEventId: 'evt-20261209-mz-weihuang-dinner',
  });

  // 2. Owned by completed (non-cancelled) existing event -> skip echo
  const movieCheck = shouldSkipFeishuCalendarReadback({ eventId: 'fcal_ext_movie_002' }, existingEvents);
  assert.deepEqual(movieCheck, {
    skip: true,
    reason: 'owned_by_existing_event',
    ownerEventId: 'evt-20261209-mz-les-miserables-movie',
  });

  // 3. Owned via dispatched externalSyncs receipt -> skip echo
  const receiptCheck = shouldSkipFeishuCalendarReadback({ eventId: 'fcal_ext_receipt_004' }, index);
  assert.deepEqual(receiptCheck, {
    skip: true,
    reason: 'owned_by_existing_event',
    ownerEventId: 'evt-synced-via-receipt-only',
  });

  // 4. Existing event is cancelled -> does NOT own -> do NOT skip
  const cancelledCheck = shouldSkipFeishuCalendarReadback({ eventId: 'fcal_ext_cancelled_003' }, index);
  assert.deepEqual(cancelledCheck, { skip: false, reason: null, ownerEventId: null });

  // 5. Unowned Feishu-only event -> import normally
  const unownedCheck = shouldSkipFeishuCalendarReadback({ eventId: 'fcal_ext_feishu_only_999' }, index);
  assert.deepEqual(unownedCheck, { skip: false, reason: null, ownerEventId: null });

  // 6. Previously imported Feishu-only evt-fcal-* event with NO other owner -> allow in-place update
  const selfReadbackCheck = shouldSkipFeishuCalendarReadback(
    { eventId: 'fcal_ext_feishu_only_999' },
    [
      {
        id: 'evt-fcal-customhash',
        dedupeKey: 'fcal-customhash',
        status: 'confirmed',
        externalCalendarEventId: 'fcal_ext_feishu_only_999',
      },
    ],
    { calDedupe: 'fcal-customhash' },
  );
  assert.deepEqual(selfReadbackCheck, { skip: false, reason: null, ownerEventId: null });

  // 7. Legacy echo evt-fcal-* AND authoritative owner both exist -> STILL skip!
  const dualExistingCheck = shouldSkipFeishuCalendarReadback(
    { eventId: 'fcal_ext_dinner_001' },
    [
      {
        id: 'evt-fcal-legacydup',
        dedupeKey: 'fcal-legacydup',
        status: 'confirmed',
        externalCalendarEventId: 'fcal_ext_dinner_001',
      },
      existingEvents[0],
    ],
    { calDedupe: 'fcal-legacydup' },
  );
  assert.deepEqual(dualExistingCheck, {
    skip: true,
    reason: 'owned_by_existing_event',
    ownerEventId: 'evt-20261209-mz-weihuang-dinner',
  });
});

test('reconcileFeishuCalendarReadback (Step B2) skips owned echoes, filters company events, and imports unowned Feishu-only events', async () => {
  const scheduledCalls = [];
  const listEventsCalls = [];
  const client = {
    async evaluateFunction(fn, input) {
      listEventsCalls.push({ fn, input });
      assert.equal(fn, 'ListEvents');
      return {
        items: [
          {
            id: 'evt-20261209-mz-weihuang-dinner',
            dedupeKey: '20261209-mz-weihuang-dinner',
            title: '和老魏黄晚饭',
            status: 'confirmed',
            externalCalendarEventId: 'feishu_evt_dinner_owned',
          },
          {
            id: 'evt-20261209-mz-les-miserables-movie',
            dedupeKey: '20261209-mz-les-miserables-movie',
            title: '悲惨世界电影',
            status: 'confirmed',
            externalCalendarEventId: 'feishu_evt_movie_owned',
          },
          {
            id: 'evt-cancelled-one',
            dedupeKey: 'cancelled-one',
            title: '已取消体检',
            status: 'cancelled',
            externalCalendarEventId: 'feishu_evt_rebooked_after_cancel',
          },
        ],
      };
    },
    async applyAction(action, requestId, input) {
      scheduledCalls.push({ action, requestId, input });
      return { type: 'Event', id: `evt-${input.dedupeKey}` };
    },
  };

  const stats = {
    eventsScheduledOrUpdated: 0,
    calendarReadbackOwnedSkipped: 0,
    boundaryFiltered: 0,
  };

  const result = await reconcileFeishuCalendarReadback({
    client,
    selfRef: { type: 'Person', id: 'person-self' },
    companyOrgNames: ['AcmeCorp'],
    validEvidenceIds: new Set(['ev-valid-1', 'ev-valid-2']),
    stats,
    feishuCalendarEvents: [
      {
        eventId: 'feishu_evt_dinner_owned',
        summary: '和老魏黄晚饭',
        startAt: '2026-12-09T18:30:00+08:00',
        endAt: '2026-12-09T20:30:00+08:00',
        status: 'confirmed',
        _evidenceId: 'ev-valid-1',
      },
      {
        eventId: 'feishu_evt_movie_owned',
        summary: '悲惨世界电影',
        startAt: '2026-12-09T21:00:00+08:00',
        endAt: '2026-12-09T23:30:00+08:00',
        status: 'confirmed',
        _evidenceId: 'ev-valid-1',
      },
      {
        eventId: 'feishu_evt_company_blocked',
        summary: 'AcmeCorp 商务方案评审',
        description: '客户报价沟通',
        startAt: '2026-12-10T14:00:00+08:00',
        endAt: '2026-12-10T15:00:00+08:00',
        status: 'confirmed',
      },
      {
        eventId: 'feishu_evt_personal_dentist_only',
        summary: '洗牙预约',
        location: '静安牙科诊所',
        startAt: '2026-12-11T10:00:00+08:00',
        endAt: '2026-12-11T11:00:00+08:00',
        status: 'confirmed',
        _evidenceId: 'ev-valid-2',
      },
      {
        eventId: 'feishu_evt_rebooked_after_cancel',
        summary: '年度体检',
        startAt: '2026-12-12T08:30:00+08:00',
        endAt: '2026-12-12T10:30:00+08:00',
        status: 'confirmed',
        _evidenceId: 'ev-quarantined-not-valid',
      },
    ],
  });

  assert.equal(listEventsCalls.length, 1);
  assert.deepEqual(listEventsCalls[0], { fn: 'ListEvents', input: { includeCancelled: true } });
  assert.deepEqual(result, { scheduledOrUpdated: 2, ownedSkipped: 2, boundaryFiltered: 1 });
  assert.equal(stats.calendarReadbackOwnedSkipped, 2);
  assert.equal(stats.eventsScheduledOrUpdated, 2);
  assert.equal(stats.boundaryFiltered, 1);

  assert.equal(scheduledCalls.length, 2);
  assert.deepEqual(
    scheduledCalls.map(c => c.input.externalCalendarEventId),
    ['feishu_evt_personal_dentist_only', 'feishu_evt_rebooked_after_cancel'],
  );
  assert.deepEqual(scheduledCalls[0].input.evidenceRefs, [{ type: 'Evidence', id: 'ev-valid-2' }]);
  assert.equal(scheduledCalls[1].input.evidenceRefs, undefined);
});
