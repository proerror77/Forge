#!/usr/bin/env node
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  buildPipelineIngestionRows,
  createPersonalOntologyClient,
} from './sync-personal-life.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const personalDir = resolve(scriptDir, '..');
const DEFAULT_ENGINE_DIR = '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine';

function parseEnvFile(path) {
  const out = {};
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

async function main() {
  const engineDir = resolve(process.argv[2] ?? DEFAULT_ENGINE_DIR);
  const compEnv = parseEnvFile(join(homedir(), '.mdn-company', 'env'));
  const persEnv = existsSync(join(homedir(), '.mdn-personal', 'env'))
    ? parseEnvFile(join(homedir(), '.mdn-personal', 'env'))
    : {};
  const databaseUrl = process.env.DATABASE_URL || persEnv.DATABASE_URL || compEnv.DATABASE_URL;
  assert(databaseUrl, '缺少 DATABASE_URL');
  if (!process.env.EIGOS_FUNCTION_HOST_BIN && persEnv.EIGOS_FUNCTION_HOST_BIN) {
    process.env.EIGOS_FUNCTION_HOST_BIN = persEnv.EIGOS_FUNCTION_HOST_BIN;
  }
  if (!process.env.EIGOS_FUNCTION_HOST_DATA && persEnv.EIGOS_FUNCTION_HOST_DATA) {
    process.env.EIGOS_FUNCTION_HOST_DATA = persEnv.EIGOS_FUNCTION_HOST_DATA;
  }

  const testSchema = `eigos_personal_g12_${randomBytes(4).toString('hex')}`;
  const tmpBuildDir = await mkdtemp(join(tmpdir(), 'personal-v100-g12-'));

  execFileSync(process.execPath, [join(personalDir, 'package-installation.mjs'), engineDir, tmpBuildDir], {
    stdio: 'pipe',
  });
  const manifestPath = join(tmpBuildDir, 'installation.json');

  process.env.DATABASE_URL = databaseUrl;
  process.env.EIGOS_PG_SCHEMA = testSchema;
  process.env.NODE_ENV = 'development';

  const fromEngine = rel => import(pathToFileURL(resolve(engineDir, rel)).href);
  const engineRequire = createRequire(resolve(engineDir, 'apps/gateway/host.js'));
  const expressMod = await import(pathToFileURL(engineRequire.resolve('express')).href);
  const express = expressMod.default;

  const [
    { loadInstallation },
    { openInstallation },
    { Access, businessGrants, resource, setGrants },
    { Indexing },
    { ComponentFunctions },
    { createHostApp },
    { readConfig },
  ] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/open-installation.js'),
    fromEngine('packages/runtime/access.js'),
    fromEngine('packages/runtime/indexing.js'),
    fromEngine('packages/runtime/component-functions.js'),
    fromEngine('apps/gateway/host.js'),
    fromEngine('packages/core/config.js'),
  ]);

  const installation = await loadInstallation(manifestPath);
  const { model } = installation;
  const ontologyId = model.document.id;
  const owner = 'sonic-g12-owner';
  const reviewerOwner = 'sonic-g12-reviewer';
  const token = `pers_g12_${randomBytes(20).toString('hex')}`;
  const reviewerToken = `pers_g12_rev_${randomBytes(20).toString('hex')}`;

  const { db, metadata } = openInstallation(installation);
  let server = null;
  const verifiedCases = [];

  try {
    await db.initialize();
    const publisher = { owner: 'g12-deployer', scopes: [] };
    await setGrants(db, publisher.owner, [{ resource: ontologyId, permission: 'manage_definition' }]);
    const wasmPath = join(homedir(), '.mdn-components', 'parse-personal-pipeline-row', 'dist', 'parse_personal_pipeline_row.wasm');
    if (existsSync(wasmPath)) {
      const cf = new ComponentFunctions(db);
      await cf.upload(readFileSync(wasmPath), publisher);
    }
    const capabilities = installation.assemble(db);
    await metadata.publish(model.document, capabilities, await Access.load(db, publisher));
    await setGrants(db, owner, [
      ...businessGrants(model),
      ...model.resolvedDocument.dataSources.map(ds => ({
        resource: resource(ontologyId, 'datasource', ds.apiName),
        permission: 'ingest_source',
      })),
      { resource: ontologyId, permission: 'edit_definition' },
      { resource: ontologyId, permission: 'manage_definition' },
    ]);
    await setGrants(db, reviewerOwner, [
      ...businessGrants(model),
    ]);

    const verifyToken = async rawTok => {
      if (rawTok === token) {
        return {
          owner,
          scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'],
          clientId: 'g12-operator',
        };
      }
      if (rawTok === reviewerToken) {
        return {
          owner,
          scopes: ['ontology:read', 'ontology:write'],
          clientId: 'g12-reviewer',
        };
      }
      throw new Error('Invalid token');
    };

    const probe = createServer();
    await new Promise(r => probe.listen(0, '127.0.0.1', r));
    const port = probe.address().port;
    await new Promise(r => probe.close(r));
    const baseUrl = `http://127.0.0.1:${port}`;

    const config = readConfig({
      DATABASE_URL: databaseUrl,
      HOST: '127.0.0.1',
      PORT: String(port),
      PUBLIC_URL: baseUrl,
      EIGOS_AUTH_MODE: 'development',
      EIGOS_DEV_TOKEN: token,
    });
    const host = createHostApp(config, db, capabilities, ontologyId, verifyToken);
    const app = express();
    app.use(express.json({ limit: '4mb' }));
    app.use(host.app);
    server = await new Promise(resolveSrv => {
      const s = app.listen(port, '127.0.0.1', () => resolveSrv(s));
    });

    const indexing = new Indexing(db, metadata);
    const drainIndexing = async () => {
      let count = 0;
      while (await indexing.runOne()) count += 1;
      return count;
    };

    const client = createPersonalOntologyClient(baseUrl, token, ontologyId);
    client.ingestStreamBatch = async (datasource, stream, rows, observedAt) => {
      const res = await client.call(`/ingest/streams/${ontologyId}/${datasource}/${stream}`, {
        batchId: `g12-${randomBytes(8).toString('hex')}`,
        mode: 'stream',
        observedAt,
        rows,
        deleted: [],
      });
      if (res.status !== 202 && res.status !== 200) {
        throw new Error(`ingestStream(${datasource}/${stream}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      }
      return { submitted: rows.length, txId: res.data?.id, state: 'enqueued' };
    };
    const reviewerClient = createPersonalOntologyClient(baseUrl, reviewerToken, ontologyId);

    // =======================================================================
    // 12.1 Schema Structure, Supporting Object Visibility & Non-Nested Structs
    // =======================================================================
    const businessTypes = model.resolvedDocument.objectTypes
      .map(o => o.apiName)
      .filter(n => n !== 'OntologyScenario' && !n.endsWith('StatusLog'));
    assert.deepEqual(
      businessTypes,
      [
        'Person',
        'ContactIdentity',
        'Relationship',
        'Preference',
        'Matter',
        'Interaction',
        'Evidence',
        'Decision',
        'Commitment',
        'Task',
        'Event',
        'ExternalSyncRecord',
        'Subscription',
        'MediaWatchItem',
      ],
      'PersonalLife v1.2.0 必须包含 13 个核心/生活运维语义类 + 1 个隐藏支持类 ExternalSyncRecord',
    );
    const extSyncDef = model.resolvedDocument.objectTypes.find(o => o.apiName === 'ExternalSyncRecord');
    assert.equal(extSyncDef?.renderHints?.visibility, 'hidden', 'ExternalSyncRecord 必须标记为默认隐藏');
    const agentProf = model.resolvedDocument.agentProfiles[0];
    assert(!agentProf.objects.includes('ExternalSyncRecord'), '默认 AgentProfile 不得暴露内部同步支持类');
    verifiedCases.push('12.1-palantir-3-module-schema-and-hidden-support-type');

    // =======================================================================
    // 12.2 Pipeline Stream Ingestion (Indexing.ingestBatch) + Identity Guard
    // =======================================================================
    const nowIso = '2026-11-30T20:00:00+08:00';
    const cidBatchRes = await client.ingestStreamBatch(
      'ContactIdentityStreamSource',
      'g12-identities',
      [
        {
          id: 'cid-self',
          title: 'feishu:Sonic',
          dedupeKey: 'cid-self',
          platform: 'feishu',
          accountScope: 'mdn_feishu',
          externalId: 'ou_self_sonic',
          displayName: 'Sonic',
          resolutionStatus: 'verified',
          accessScope: 'SHARED',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'cid-wx-zhang-1',
          title: 'wechat:老张',
          dedupeKey: 'cid-wx-zhang-1',
          platform: 'wechat',
          accountScope: 'personal_wechat',
          externalId: 'wxid_zhang_partner',
          displayName: '老张',
          resolutionStatus: 'unresolved',
          accessScope: 'PRIVATE',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'cid-fs-zhang-1',
          title: 'feishu:老张',
          dedupeKey: 'cid-fs-zhang-1',
          platform: 'feishu',
          accountScope: 'partner_feishu',
          externalId: 'ou_zhang_partner',
          displayName: '老张',
          resolutionStatus: 'unresolved',
          accessScope: 'WORK',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'cid-wx-zhang-other',
          title: 'wechat:老张(拳馆教练)',
          dedupeKey: 'cid-wx-zhang-other',
          platform: 'wechat',
          accountScope: 'personal_wechat',
          externalId: 'wxid_zhang_coach_99',
          displayName: '老张',
          resolutionStatus: 'unresolved',
          accessScope: 'PRIVATE',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'cid-wx-bystander',
          title: 'wechat:群路人甲',
          dedupeKey: 'cid-wx-bystander',
          platform: 'wechat',
          accountScope: 'personal_wechat',
          externalId: 'wxid_bystander_01',
          displayName: '群路人甲',
          resolutionStatus: 'unresolved',
          accessScope: 'PRIVATE',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      nowIso,
      0,
    );
    assert.equal(cidBatchRes.submitted, 5);

    await client.ingestStreamBatch(
      'InteractionStreamSource',
      'g12-interactions',
      [
        {
          id: 'inter-wx-dinner-quote',
          title: '微信对话：老张（周五约饭与明日报价）',
          dedupeKey: 'inter-wx-dinner-quote',
          channel: 'wechat',
          sessionKey: 'wxid_zhang_partner',
          occurredWindow: {
            startAt: '2026-11-30T19:00:00+08:00',
            endAt: '2026-11-30T19:12:00+08:00',
            timezone: 'Asia/Shanghai',
          },
          sourceRef: {
            sourceSystem: 'wechat',
            externalId: 'wxid_zhang_partner',
            locator: 'wechat://wxid_zhang_partner/2026-11-30',
            capturedAt: nowIso,
          },
          participantSummary: 'Sonic ↔ 老张',
          summary: '老张约周五晚七点吃饭叙旧，Sonic 答应找餐厅；同时 Sonic 承诺明天下午六点前把二期方案报价发给老张。',
          topicTags: ['dinner', 'quote'],
          accessScope: 'PRIVATE',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'inter-ai-eigos',
          title: 'AI 协作 (antigravity)：EIGOS 叫车链路压测',
          dedupeKey: 'inter-ai-eigos',
          channel: 'ai_session',
          sessionKey: 'antigravity:eigos-latency-30s',
          occurredWindow: {
            startAt: '2026-11-30T15:00:00+08:00',
            endAt: '2026-11-30T16:10:00+08:00',
            timezone: 'Asia/Shanghai',
          },
          sourceRef: {
            sourceSystem: 'ai_session',
            externalId: 'antigravity:eigos-latency-30s',
            locator: '/Users/proerror/Documents/eigo8',
            capturedAt: nowIso,
          },
          participantSummary: 'Sonic ↔ antigravity',
          summary: '确定将 EIGOS 叫车端到端执行耗时硬指标收紧至 30 秒内，采用预热连接池与并行派单策略。',
          topicTags: ['eigos', 'architecture'],
          accessScope: 'WORK',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      nowIso,
      0,
    );

    await client.ingestStreamBatch(
      'EvidenceStreamSource',
      'g12-evidence',
      [
        {
          id: 'ev-dinner-quote',
          title: '微信证据：周五吃饭 + 明天发报价',
          dedupeKey: 'ev-dinner-quote',
          sourceRef: {
            sourceSystem: 'wechat',
            externalId: 'msg_001',
            locator: 'wechat://wxid_zhang_partner/msg_001',
            capturedAt: nowIso,
          },
          excerpt: '周五晚七点一起吃饭叙旧，我来订餐厅；另外明天 18:00 前我把二期报价发你。',
          excerptHash: 'hash_dinner_quote_001',
          observedAt: nowIso,
          status: 'active',
          accessScope: 'PRIVATE',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'ev-dinner-cancel',
          title: '微信证据：周五饭局临时取消',
          dedupeKey: 'ev-dinner-cancel',
          sourceRef: {
            sourceSystem: 'wechat',
            externalId: 'msg_002',
            locator: 'wechat://wxid_zhang_partner/msg_002',
            capturedAt: nowIso,
          },
          excerpt: '周五晚上家里临时有事，这顿饭先取消，报价按原计划明天发我就行。',
          excerptHash: 'hash_dinner_cancel_002',
          observedAt: nowIso,
          status: 'active',
          accessScope: 'PRIVATE',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'ev-quote-sent',
          title: '飞书邮件证据：已发出二期报价单',
          dedupeKey: 'ev-quote-sent',
          sourceRef: {
            sourceSystem: 'feishu_mail',
            externalId: 'mail_sent_889',
            locator: 'feishu://mail/mail_sent_889',
            capturedAt: nowIso,
          },
          excerpt: '已向老张发送二期方案正式报价单 PDF。',
          excerptHash: 'hash_quote_sent_889',
          observedAt: nowIso,
          status: 'active',
          accessScope: 'WORK',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'ev-ai-eigos-30s',
          title: 'AI 会话证据：拍板 30 秒性能目标',
          dedupeKey: 'ev-ai-eigos-30s',
          sourceRef: {
            sourceSystem: 'ai_session',
            externalId: 'agy_step_42',
            locator: '/Users/proerror/Documents/eigo8',
            capturedAt: nowIso,
          },
          excerpt: 'Sonic 拍板：叫车执行必须压到 30 秒以内，放弃串行轮询方案。',
          excerptHash: 'hash_ai_eigos_30s',
          observedAt: nowIso,
          status: 'active',
          accessScope: 'WORK',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      nowIso,
      0,
    );

    const indexedTxCount = await drainIndexing();
    assert.equal(indexedTxCount, 3, '3 个 DataSource 流式批次必须经 Foundry Indexing.ingestBatch 成功入库');

    // Bystander ContactIdentity exists, but NO empty Person was created for bystander!
    const peopleBeforeResolve = await client.queryAll('Person');
    assert.equal(peopleBeforeResolve.length, 0, 'Pipeline 仅写入 ContactIdentity，不得盲目创建空壳 Person');

    // Resolve Self + Two distinct people who happen to share displayName "老张" (no blind same-name merge!)
    const selfRef = await client.applyAction('ResolvePersonIdentity', 'g12-self', {
      dedupeKey: 'self-owner',
      name: 'Sonic',
      isSelf: true,
      accessScope: 'PRIVATE',
      identityRefs: [{ type: 'ContactIdentity', id: 'cid-self' }],
      matchBasis: 'self_declared',
    });

    const zhangPartnerRef = await client.applyAction('ResolvePersonIdentity', 'g12-zhang-partner', {
      dedupeKey: 'zhang-partner',
      name: '老张',
      summary: '相识多年好友，同时也是二期项目合作方负责人',
      accessScope: 'PRIVATE',
      identityRefs: [
        { type: 'ContactIdentity', id: 'cid-wx-zhang-1' },
        { type: 'ContactIdentity', id: 'cid-fs-zhang-1' },
      ],
      matchBasis: 'exact_handle',
    });

    const zhangCoachRef = await client.applyAction('ResolvePersonIdentity', 'g12-zhang-coach', {
      dedupeKey: 'zhang-muay-coach',
      name: '老张',
      summary: '拳馆泰拳教练（同名不同人）',
      accessScope: 'PRIVATE',
      identityRefs: [{ type: 'ContactIdentity', id: 'cid-wx-zhang-other' }],
      matchBasis: 'exact_handle',
    });
    assert.notEqual(zhangPartnerRef.id, zhangCoachRef.id, '同名但账号不同的两人严禁误合并');

    // Attempting to merge two identities already bound to different People MUST fail!
    const badMerge = await client.call('/ontology/actions', {
      action: 'ResolvePersonIdentity',
      requestId: 'g12-bad-merge',
      input: {
        dedupeKey: 'accidental-merge',
        name: '老张',
        identityRefs: [
          { type: 'ContactIdentity', id: 'cid-wx-zhang-1' },
          { type: 'ContactIdentity', id: 'cid-wx-zhang-other' },
        ],
      },
    });
    assert(badMerge.status >= 400, '跨不同已验证自然人的身份合并必须被拒绝');
    verifiedCases.push('12.2-pipeline-ingest-and-collision-safe-identity-resolution');

    // =======================================================================
    // 12.3 Validation Q1: Same Person with Multiple Relationships & Event Context
    // =======================================================================
    await client.applyAction('EstablishRelationship', 'g12-rel-friend', {
      subject: selfRef,
      counterparty: zhangPartnerRef,
      relationshipType: 'close_friend',
      contextScope: 'personal_friendship',
      basisKind: 'stated',
      notes: '多年私交好友，常私下约饭',
      accessScope: 'PRIVATE',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-dinner-quote' }],
    });
    await client.applyAction('EstablishRelationship', 'g12-rel-partner', {
      subject: selfRef,
      counterparty: zhangPartnerRef,
      relationshipType: 'business_partner',
      contextScope: 'mdn_partnership',
      basisKind: 'observed',
      notes: '二期数字化方案合作对接方',
      accessScope: 'WORK',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-dinner-quote' }],
    });

    const zhangCtx = await client.evaluateFunction('GetPersonContext', { personId: zhangPartnerRef.id });
    assert.equal(zhangCtx.identities.length, 2, '老张应归并微信与飞书两个平台账号');
    assert.equal(zhangCtx.relationships.length, 2, '同一自然人必须支持并存朋友与商业合作两条独立语境关系');

    await client.applyAction('BindInteractionContext', 'g12-bind-wx', {
      interaction: { type: 'Interaction', id: 'inter-wx-dinner-quote' },
      participantRefs: [selfRef, zhangPartnerRef],
      evidenceRefs: [
        { type: 'Evidence', id: 'ev-dinner-quote' },
        { type: 'Evidence', id: 'ev-dinner-cancel' },
      ],
    });
    verifiedCases.push('12.3-q1-multi-context-relationships-on-unified-person');

    // =======================================================================
    // 12.4 Validation Q2 & Q3: Friday Dinner + Tomorrow Quote Isolation,
    //      Reschedule Identity Preservation, Deadline != Conflict, & Fulfillment
    // =======================================================================
    const dinnerRef = await client.applyAction('ScheduleEvent', 'g12-sched-dinner', {
      dedupeKey: 'fri-dinner-zhang',
      title: '与老张周五晚聚餐叙旧',
      eventKind: 'personal_appointment',
      window: {
        startAt: '2026-12-04T19:00:00+08:00',
        endAt: '2026-12-04T21:00:00+08:00',
        timezone: 'Asia/Shanghai',
      },
      status: 'confirmed',
      timeStatus: 'confirmed',
      locationStatus: 'tbd',
      sourceChannel: 'wechat',
      accessScope: 'PRIVATE',
      participants: [
        { person: selfRef, role: 'host', attendanceStatus: 'confirmed' },
        { person: zhangPartnerRef, role: 'companion', attendanceStatus: 'confirmed' },
      ],
      evidenceRefs: [{ type: 'Evidence', id: 'ev-dinner-quote' }],
    });

    const findRestTaskRef = await client.applyAction('CreateTask', 'g12-task-rest', {
      dedupeKey: 'find-restaurant-fri',
      title: '为老张聚餐预订餐厅',
      priority: 'normal',
      dueAt: '2026-12-03T20:00:00+08:00',
      preparedEvent: dinnerRef,
      accessScope: 'PRIVATE',
    });

    const quoteCommRef = await client.applyAction('MakeCommitment', 'g12-comm-quote', {
      dedupeKey: 'send-quote-zhang',
      promisedBy: selfRef,
      promisedTo: zhangPartnerRef,
      title: '明天 18:00 前向老张发送二期报价单',
      deliverable: '二期方案正式报价单 PDF',
      fulfillmentCriteria: '报价单实际发出并留有发送凭证',
      status: 'active',
      basisKind: 'stated',
      dueAt: '2026-12-01T18:00:00+08:00',
      accessScope: 'WORK',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-dinner-quote' }],
    });

    const draftQuoteTaskRef = await client.applyAction('CreateTask', 'g12-task-quote', {
      dedupeKey: 'draft-quote-doc',
      title: '核算并起草二期报价单',
      priority: 'high',
      dueAt: '2026-12-01T18:00:00+08:00',
      accessScope: 'WORK',
      supportedCommitments: [
        { commitment: quoteCommRef, contributionNote: '完成报价文档起草（尚未发送）' },
      ],
    });

    // Deadline (18:00) MUST NOT trigger schedule conflict at 17:30-18:30!
    const noConflictOnDeadline = await client.evaluateFunction('CheckScheduleConflicts', {
      startAt: '2026-12-01T17:30:00+08:00',
      endAt: '2026-12-01T18:30:00+08:00',
    });
    assert.equal(noConflictOnDeadline.hasConflict, false, 'Task.dueAt 期限绝不能误判为日程占用冲突');

    // Allocating an actual work block 14:00-16:00 for the task DOES occupy the calendar!
    await client.applyAction('ScheduleEvent', 'g12-work-block-quote', {
      dedupeKey: 'workblock-draft-quote',
      title: '专注时段：撰写二期报价',
      eventKind: 'work_block',
      window: {
        startAt: '2026-12-01T14:00:00+08:00',
        endAt: '2026-12-01T16:00:00+08:00',
        timezone: 'Asia/Shanghai',
      },
      status: 'confirmed',
      allocatedTask: draftQuoteTaskRef,
      accessScope: 'WORK',
    });
    const realConflict = await client.evaluateFunction('CheckScheduleConflicts', {
      startAt: '2026-12-01T15:00:00+08:00',
      endAt: '2026-12-01T16:30:00+08:00',
    });
    assert.equal(realConflict.hasConflict, true, '真实工作时段 Event 必须准确检出冲突');

    // Q1 + Impact preview BEFORE reschedule/cancel
    const impactBefore = await client.evaluateFunction('AnalyzeEventContextAndImpact', {
      eventId: dinnerRef.id,
    });
    assert.equal(impactBefore.inferredNature, 'private_personal', '未挂商务 Matter 的 PRIVATE 聚餐应判定为私人社交');
    assert.equal(impactBefore.preparationTasksAffected.length, 1);
    assert.equal(impactBefore.independentCommitmentsPreserved.length, 1, '应识别出同次对话中独立的发报价承诺');

    // Reschedule dinner to Saturday -> MUST keep exact same Event ID!
    const dinnerSnap1 = (await client.queryAll('Event', { id: dinnerRef.id }))[0];
    const reschedRef = await client.applyAction('RescheduleEvent', 'g12-resched-dinner', {
      event: dinnerRef,
      expectedRevision: dinnerSnap1.revision,
      window: {
        startAt: '2026-12-05T19:00:00+08:00',
        endAt: '2026-12-05T21:00:00+08:00',
        timezone: 'Asia/Shanghai',
      },
      reason: '周五加班，先改到周六晚',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-dinner-quote' }],
    });
    assert.equal(reschedRef.id, dinnerRef.id, 'RescheduleEvent 必须保持原活动唯一身份');
    const dinnerSnap2 = (await client.queryAll('Event', { id: dinnerRef.id }))[0];
    assert.equal(dinnerSnap2.properties.rescheduleCount, 1);

    // Cancel dinner -> drops restaurant task, preserves tomorrow's quote Commitment & quote Task!
    await client.applyAction('CancelEvent', 'g12-cancel-dinner', {
      event: dinnerRef,
      expectedRevision: dinnerSnap2.revision,
      reason: '老张家里临时有事取消聚餐',
      dropPreparationTasks: true,
      evidenceRefs: [{ type: 'Evidence', id: 'ev-dinner-cancel' }],
    });

    const restTaskAfter = (await client.queryAll('Task', { id: findRestTaskRef.id }))[0];
    const quoteTaskAfterCancel = (await client.queryAll('Task', { id: draftQuoteTaskRef.id }))[0];
    const quoteCommAfterCancel = (await client.queryAll('Commitment', { id: quoteCommRef.id }))[0];
    assert.equal(restTaskAfter.properties.status, 'dropped', '专门为该饭局找餐厅的任务应随饭局取消而终止');
    assert.equal(quoteTaskAfterCancel.properties.status, 'todo', '同次聊天的起草报价任务必须不受影响');
    assert.equal(quoteCommAfterCancel.properties.status, 'active', '同次聊天的明天发报价承诺必须保持 active');

    // Complete quote Task -> Commitment MUST still remain active until actual fulfillment evidence!
    await client.applyAction('CompleteTask', 'g12-complete-quote-task', {
      task: draftQuoteTaskRef,
      expectedRevision: quoteTaskAfterCancel.revision,
      completionNotes: '本地已完成报价单核算',
    });
    const quoteCommAfterTaskDone = (await client.queryAll('Commitment', { id: quoteCommRef.id }))[0];
    assert.equal(
      quoteCommAfterTaskDone.properties.status,
      'active',
      '勾选完成支撑任务绝不能自动认定承诺已履约（写完不等于已发给对方）',
    );

    // Fulfill Commitment with actual send Evidence
    await client.applyAction('FulfillCommitment', 'g12-fulfill-quote', {
      commitment: quoteCommRef,
      expectedRevision: quoteCommAfterTaskDone.revision,
      fulfillmentSummary: '已通过邮件正式发出二期报价单',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-quote-sent' }],
    });
    const quoteCommFulfilled = (await client.queryAll('Commitment', { id: quoteCommRef.id }))[0];
    assert.equal(quoteCommFulfilled.properties.status, 'fulfilled');
    assert.equal(quoteCommFulfilled.properties.isOpen, false);
    verifiedCases.push('12.4-q2-q3-reschedule-cancel-isolation-and-commitment-fulfillment');

    // =======================================================================
    // 12.5 Validation Q4: Matters Portfolio, AI Session Adopted Decision & Waiting-On
    // =======================================================================
    const eigosMatterRef = await client.applyAction('UpsertMatter', 'g12-matter-eigos', {
      dedupeKey: 'eigos-ride-30s',
      title: '完成 EIGOS 叫车链路 30s 性能验证',
      matterKind: 'product_initiative',
      purpose: '将叫车端到端执行延迟稳定压制在 30 秒内',
      personalRole: '架构决策与验收负责人',
      status: 'waiting',
      externalProjectRef: {
        ontologyOrSystem: 'EIGOS',
        entityType: 'ProductOntology',
        externalId: 'eigos-core',
        displayName: 'EIGOS 智能执行系统',
        workspacePath: '/Users/proerror/Documents/eigo8',
      },
      currentSummary: '已完成并行派单改造，等待沙箱压测凭证',
      blockingSummary: '等待合作方提供沙箱压测网关凭证',
      accessScope: 'WORK',
      participants: [
        { person: selfRef, role: 'owner', responsibility: '架构拍板', active: true },
        { person: zhangPartnerRef, role: 'collaborator', responsibility: '提供沙箱环境', active: true },
      ],
    });

    await client.applyAction('RecordDecision', 'g12-dec-eigos-30s', {
      dedupeKey: 'eigos-30s-sla',
      matter: eigosMatterRef,
      title: '叫车端到端执行耗时上限锁定为 30 秒',
      decisionStatement: '采用连接池预热与并行派单，端到端时延硬门槛定为 ≤30s',
      rationale: '超出 30 秒会显著损伤真实出行体验',
      basisKind: 'stated',
      decidedAt: '2026-11-30T16:00:00+08:00',
      accessScope: 'WORK',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-ai-eigos-30s' }],
    });

    await client.applyAction('MakeCommitment', 'g12-comm-waiting-sandbox', {
      dedupeKey: 'zhang-provide-sandbox',
      promisedBy: zhangPartnerRef,
      promisedTo: selfRef,
      matter: eigosMatterRef,
      title: '老张提供沙箱压测网关凭证',
      deliverable: '沙箱网关 API Key 与压测白名单',
      fulfillmentCriteria: '凭证可正常连通沙箱网关',
      status: 'active',
      basisKind: 'observed',
      dueAt: '2026-12-02T12:00:00+08:00',
      accessScope: 'WORK',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-ai-eigos-30s' }],
    });

    const portfolio = await client.evaluateFunction('GetActiveMattersPortfolio', { includeClosed: false });
    assert.equal(portfolio.count, 1);
    assert.equal(portfolio.matters[0].adoptedDecisions.length, 1);
    assert.equal(portfolio.matters[0].waitingOnOthers.length, 1);
    assert.equal(portfolio.matters[0].waitingOnOthers[0].waitingOnPerson, '老张');
    verifiedCases.push('12.5-q4-active-matters-adopted-decisions-and-waiting-on-commitments');

    // =======================================================================
    // 12.6 Preference Governance (Stated vs Inferred) + Polymorphic Interfaces + Evidence Lineage
    // =======================================================================
    const statedPref = await client.applyAction('StatePreference', 'g12-pref-mstand', {
      holder: selfRef,
      polarity: 'like',
      subjectKind: 'brand_or_place',
      subjectKey: 'M_Stand',
      applicableContext: '日常工作日咖啡选择',
      statement: '喜欢喝 M Stand',
      accessScope: 'PRIVATE',
    });
    const inferredPref = await client.applyAction('ProposeInferredPreference', 'g12-pref-inferred', {
      holder: selfRef,
      polarity: 'prefer',
      subjectKind: 'food_and_drink',
      subjectKey: 'late_night_bbq',
      applicableContext: '周五晚聚餐',
      statement: '系统根据一次聊天猜测偏好夜宵烧烤',
      accessScope: 'PRIVATE',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-dinner-quote' }],
    });

    const statedObj = (await client.queryAll('Preference', { id: statedPref.id }))[0];
    const inferredObj = (await client.queryAll('Preference', { id: inferredPref.id }))[0];
    assert.equal(statedObj.properties.status, 'active', '用户直述偏好直接记录为 active');
    assert.equal(inferredObj.properties.status, 'candidate', '行为推断偏好必须保留 candidate 待核实状态');

    // Reject candidate preference -> subsequent re-inference must NOT resurrect it!
    await client.applyAction('ReviewCandidatePreference', 'g12-reject-pref', {
      preference: inferredPref,
      expectedRevision: inferredObj.revision,
      decision: 'reject',
    });
    await client.applyAction('ProposeInferredPreference', 'g12-pref-inferred-again', {
      holder: selfRef,
      polarity: 'prefer',
      subjectKind: 'food_and_drink',
      subjectKey: 'late_night_bbq',
      applicableContext: '周五晚聚餐',
      statement: '再次推断夜宵烧烤',
      accessScope: 'PRIVATE',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-dinner-quote' }],
    });
    const afterReinfer = (await client.queryAll('Preference', { id: inferredPref.id }))[0];
    assert.equal(afterReinfer.properties.status, 'rejected', '已被用户否定的推断偏好不得被自动重新激活');

    // Polymorphic Interface queries (OpenWorkItem & EvidencedRecord)
    const openWorkItems = await client.queryAll('OpenWorkItem');
    assert(openWorkItems.length >= 2, 'OpenWorkItem 接口应多态返回开放的 Matter / Commitment / Task');
    const evidencedRecords = await client.queryAll('EvidencedRecord');
    assert(evidencedRecords.length >= 5, 'EvidencedRecord 接口应多态返回带依据的 Relationship / Preference / Decision / Commitment');

    // Evidence reverse lineage inspection ("哪些判断依赖这条消息？")
    const evImpact = await client.evaluateFunction('InspectEvidenceImpact', {
      evidenceId: 'ev-dinner-quote',
    });
    assert.equal(evImpact.supportedRelationships.length, 2);
    assert.equal(evImpact.supportedPreferences.length, 1);
    assert.equal(evImpact.supportedCommitments.length, 1);
    assert.equal(evImpact.supportedEvents.length, 1);

    // 12.6B Verify Personal Gmail Pipeline Normalization & Stream Ingestion (Zero Schema Change!)
    const gmailRows = buildPipelineIngestionRows({
      wechat: { threads: [] },
      feishu: { calendarEvents: [], openTasks: [] },
      aiSessions: { sessions: [] },
      gmail: {
        threads: [
          {
            sourceSystem: 'gmail',
            channel: 'gmail',
            sessionKey: 'gmail-thread-demo-trip',
            threadId: 'demo-trip-001',
            subject: '曼谷往返机票与酒店确认单',
            senderEmail: 'friend.alex@example.com',
            senderName: 'Alex',
            isBooking: true,
            startAt: '2026-11-30T18:00:00+08:00',
            endAt: '2026-11-30T18:10:00+08:00',
            transcript: '[2026-11-30 18:00] Alex: 曼谷往返机票与酒店确认单 — 周六下午航班已出票',
          },
        ],
      },
      observedAt: nowIso,
    });
    assert(gmailRows.contactIdentities.some(c => c.platform === 'email' && c.externalId === 'friend.alex@example.com'));
    assert(gmailRows.interactions.some(x => x.channel === 'gmail'));
    assert(gmailRows.evidences.some(e => e.sourceRef.sourceSystem === 'gmail'));
    await client.ingestStreamBatch('ContactIdentityStreamSource', 'g12-gmail-cid', gmailRows.contactIdentities.filter(c => c.platform === 'email'), nowIso, 0);
    await client.ingestStreamBatch('InteractionStreamSource', 'g12-gmail-inter', gmailRows.interactions, nowIso, 0);
    await client.ingestStreamBatch('EvidenceStreamSource', 'g12-gmail-ev', gmailRows.evidences, nowIso, 0);
    assert.equal(await drainIndexing(), 3, 'Personal Gmail Pipeline 批次必须免改本体直接入库');
    verifiedCases.push('12.6-preference-governance-interfaces-gmail-pipeline-and-evidence-lineage');

    // =======================================================================
    // 12.7 v1.1.0 Upgrades: Event EvidencedRecord+Bitemporal, ReviewCandidateRelationship,
    //      MergePerson/UnlinkContactIdentity, Decision Causal Links + RevokeDecision,
    //      Immutable RetractEvidence + Impact Alert, Declarative SubmissionCriteria & SoD
    // =======================================================================
    assert.equal(model.document.version, '1.4.0');
    const eventDef = model.resolvedDocument.objectTypes.find(o => o.apiName === 'Event');
    assert.equal(eventDef?.bitemporal, true, 'Event 必须启用 bitemporal 双时态追踪改期历史');
    assert(Object.hasOwn(eventDef?.interfaces ?? {}, 'EvidencedRecord'), 'Event 必须实现 EvidencedRecord 接口');
    assert(agentProf.actions.includes('StageExternalSync'), 'AgentProfile 应暴露受控的 StageExternalSync');
    assert(agentProf.actions.includes('RequestSelfSync'), 'AgentProfile 应暴露 Tier 1 RequestSelfSync');
    assert(agentProf.actions.includes('SubmitScenarioReview'), 'AgentProfile 应暴露 Scenario 提案提交动作');
    assert(!agentProf.actions.includes('ApproveExternalSync'), 'AgentProfile 严禁暴露 ApproveExternalSync');
    assert(!agentProf.actions.includes('ExecuteApprovedExternalSync'), 'AgentProfile 严禁暴露 ExecuteApprovedExternalSync');

    // Event appears in polymorphic EvidencedRecord query & self outboundRelationshipCount >= 2
    assert(evidencedRecords.some(r => r.ref.type === 'Event'), 'EvidencedRecord 多态查询应包含 Event');
    const selfObj = (await client.queryAll('Person', { id: selfRef.id }))[0];
    assert(selfObj.properties.outboundRelationshipCount >= 2, '本人 Self 的 outboundRelationshipCount 应准确统计出向关系');

    // Candidate Relationship review + anti-resurrection
    const candRelRef = await client.applyAction('EstablishRelationship', 'g12-rel-cand', {
      subject: selfRef,
      counterparty: zhangCoachRef,
      relationshipType: 'coach',
      contextScope: 'muay_thai',
      status: 'candidate',
      basisKind: 'inferred',
      notes: '系统推断为泰拳教练',
      accessScope: 'PRIVATE',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-dinner-quote' }],
    });
    const candRelSnap = (await client.queryAll('Relationship', { id: candRelRef.id }))[0];
    await client.applyAction('ReviewCandidateRelationship', 'g12-review-rel-reject', {
      relationship: candRelRef,
      expectedRevision: candRelSnap.revision,
      decision: 'reject',
      reviewNotes: '不是固定教练',
    });
    // Re-running inferred EstablishRelationship must NOT resurrect rejected relationship!
    await client.applyAction('EstablishRelationship', 'g12-rel-cand-retry', {
      subject: selfRef,
      counterparty: zhangCoachRef,
      relationshipType: 'coach',
      contextScope: 'muay_thai',
      status: 'candidate',
      basisKind: 'inferred',
      notes: '再次推断',
      accessScope: 'PRIVATE',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-dinner-quote' }],
    });
    const relAfterRetry = (await client.queryAll('Relationship', { id: candRelRef.id }))[0];
    assert.equal(relAfterRetry.properties.status, 'rejected', '已驳回的候选关系不得被自动推断复活');
    // Declarative submissionCriteria rejects reviewing an already-rejected relationship!
    const badRelReview = await client.call('/ontology/actions', {
      action: 'ReviewCandidateRelationship',
      requestId: 'g12-review-rel-again',
      input: {
        relationship: candRelRef,
        expectedRevision: relAfterRetry.revision,
        decision: 'accept',
      },
    });
    assert(badRelReview.status >= 400, '声明式 submissionCriteria 必须拦截对非 candidate 关系的重复审核');

    // Decision -> spawned Commitment/Task/Event causal links + RevokeDecision
    const decRows = await client.queryAll('Decision');
    const eigosDec = decRows[0];
    await client.applyAction('CreateTask', 'g12-task-from-dec', {
      dedupeKey: 'bench-eigos-30s',
      title: '执行 EIGOS 30s 压测基线',
      matter: eigosMatterRef,
      originDecision: eigosDec.ref,
      accessScope: 'WORK',
    });
    const portfolioWithCausal = await client.evaluateFunction('GetActiveMattersPortfolio', { includeClosed: false });
    assert.equal(portfolioWithCausal.matters[0].adoptedDecisions[0].spawnedTaskIds.length, 1, 'Decision 应追踪由其催生的 Task');
    await client.applyAction('RevokeDecision', 'g12-revoke-dec', {
      decision: eigosDec.ref,
      expectedRevision: eigosDec.revision,
      reason: '改为 20 秒目标，撤销旧决定',
    });
    const decAfterRevoke = (await client.queryAll('Decision', { id: eigosDec.ref.id }))[0];
    assert.equal(decAfterRevoke.properties.status, 'revoked');
    assert(decAfterRevoke.properties.revokedAt && decAfterRevoke.properties.revocationReason);
    const badSecondRevoke = await client.call('/ontology/actions', {
      action: 'RevokeDecision',
      requestId: 'g12-revoke-dec-again',
      input: {
        decision: eigosDec.ref,
        expectedRevision: decAfterRevoke.revision,
        reason: '重复撤销',
      },
    });
    assert(badSecondRevoke.status >= 400, '已撤销决定不得再次被 RevokeDecision');

    // MergePerson & UnlinkContactIdentity
    const dupPersonRef = await client.applyAction('ResolvePersonIdentity', 'g12-dup-person', {
      dedupeKey: 'zhang-coach-dup',
      name: '张教练',
      summary: '微信重复档案',
      accessScope: 'PRIVATE',
      identityRefs: [{ type: 'ContactIdentity', id: 'cid-wx-bystander' }],
      matchBasis: 'interaction_context',
    });
    // Self merge guard via submissionCriteria
    const badSelfMerge = await client.call('/ontology/actions', {
      action: 'MergePerson',
      requestId: 'g12-bad-self-merge',
      input: {
        sourcePerson: selfRef,
        sourceExpectedRevision: selfObj.revision,
        targetPerson: zhangCoachRef,
        targetExpectedRevision: 1,
        reason: '非法合并本人',
      },
    });
    assert(badSelfMerge.status >= 400, 'submissionCriteria 必须禁止将 isSelf 作为源人物合并');

    const dupSnap = (await client.queryAll('Person', { id: dupPersonRef.id }))[0];
    const coachSnap = (await client.queryAll('Person', { id: zhangCoachRef.id }))[0];
    await client.applyAction('MergePerson', 'g12-merge-coach', {
      sourcePerson: dupPersonRef,
      sourceExpectedRevision: dupSnap.revision,
      targetPerson: zhangCoachRef,
      targetExpectedRevision: coachSnap.revision,
      reason: '人工确认同为拳馆张教练',
    });
    const dupAfterMerge = (await client.queryAll('Person', { id: dupPersonRef.id }))[0];
    const coachAfterMerge = (await client.queryAll('Person', { id: zhangCoachRef.id }))[0];
    assert.equal(dupAfterMerge.properties.recordStatus, 'merged');
    assert.equal(dupAfterMerge.properties.mergedIntoPersonId, zhangCoachRef.id);
    assert((coachAfterMerge.properties.aliases ?? []).includes('张教练'));
    const coachCtxAfterMerge = await client.evaluateFunction('GetPersonContext', { personId: zhangCoachRef.id });
    assert.equal(coachCtxAfterMerge.identities.length, 2, '合并后跨平台账号应迁移至目标 Person');

    const bystanderSnap = (await client.queryAll('ContactIdentity', { id: 'cid-wx-bystander' }))[0];
    await client.applyAction('UnlinkContactIdentity', 'g12-unlink-bystander', {
      person: zhangCoachRef,
      identity: { type: 'ContactIdentity', id: 'cid-wx-bystander' },
      identityExpectedRevision: bystanderSnap.revision,
      nextResolutionStatus: 'unresolved',
      reason: '误绑路人账号，拆回 unresolved',
    });
    const bystanderAfterUnlink = (await client.queryAll('ContactIdentity', { id: 'cid-wx-bystander' }))[0];
    assert.equal(bystanderAfterUnlink.properties.resolutionStatus, 'unresolved');

    // Immutable RetractEvidence + ReportRetractedEvidenceImpact
    const evBeforeRetract = (await client.queryAll('Evidence', { id: 'ev-dinner-quote' }))[0];
    const origExcerpt = evBeforeRetract.properties.excerpt;
    const origHash = evBeforeRetract.properties.excerptHash;
    await client.applyAction('RetractEvidence', 'g12-retract-ev', {
      evidence: { type: 'Evidence', id: 'ev-dinner-quote' },
      expectedRevision: evBeforeRetract.revision,
      status: 'retracted',
      reason: '截图核实存在上下文截断',
    });
    const evAfterRetract = (await client.queryAll('Evidence', { id: 'ev-dinner-quote' }))[0];
    assert.equal(evAfterRetract.properties.status, 'retracted');
    assert.equal(evAfterRetract.properties.excerpt, origExcerpt, 'RetractEvidence 严禁篡改原始 excerpt');
    assert.equal(evAfterRetract.properties.excerptHash, origHash, 'RetractEvidence 必须保持 excerptHash 一致');
    assert.equal(evAfterRetract.properties.retractionReason, '截图核实存在上下文截断');
    assert(evAfterRetract.properties.retractedAt);

    await client.applyAction('ReportRetractedEvidenceImpact', 'g12-report-retract-impact', {
      evidence: { type: 'Evidence', id: 'ev-dinner-quote' },
    });
    const syncRecsAfterRetract = await client.evaluateFunction('ListExternalSyncRecords', {});
    assert(
      syncRecsAfterRetract.items.some(s => s.dedupeKey.includes('retract-impact-ev-dinner-quote')),
      '已撤回证据若仍有活跃下游依赖，ReportRetractedEvidenceImpact 应幂等写入本人告警单',
    );

    // Tier 2 HITL: PRIVATE requires rationale + Separation of Duties on ApproveExternalSync
    const badPrivateStage = await client.call('/ontology/actions', {
      action: 'StageExternalSync',
      requestId: 'g12-stage-priv-no-rationale',
      input: {
        syncRecordId: 'tier2-priv-bad',
        title: '私聊转发测试',
        connector: 'feishu_im',
        operation: 'im_send',
        targetSummary: '发给老张',
        payloadJson: JSON.stringify({ text: 'hi' }),
        accessScope: 'PRIVATE',
      },
    });
    assert(badPrivateStage.status >= 400, 'PRIVATE 域发起 Tier 2 外发必须提供 rationale');

    const stagedSyncRef = await client.applyAction('StageExternalSync', 'g12-stage-t2', {
      syncRecordId: 'tier2-im-demo',
      title: '给老张发跟进消息',
      connector: 'feishu_im',
      operation: 'im_send',
      targetSummary: '飞书发送给老张',
      payloadJson: JSON.stringify({ text: '二期报价已发出，请查收' }),
      rationale: '本人要求发送报价确认消息',
      accessScope: 'WORK',
    });
    const stagedSnap = (await client.queryAll('ExternalSyncRecord', { id: stagedSyncRef.id }))[0];
    // Same principal (g12-operator) trying to self-approve MUST be rejected by submissionCriteria!
    const selfApproveRes = await client.call('/ontology/actions', {
      action: 'ApproveExternalSync',
      requestId: 'g12-self-approve-blocked',
      input: {
        syncRecord: stagedSyncRef,
        expectedRevision: stagedSnap.revision,
        reviewNotes: '尝试自审',
      },
    });
    assert(selfApproveRes.status >= 400, '职责分离守卫必须阻止发起人自审 Tier 2 外部动作单');
    // Distinct reviewer principal (g12-reviewer) succeeds!
    await reviewerClient.applyAction('ApproveExternalSync', 'g12-reviewer-approve-ok', {
      syncRecord: stagedSyncRef,
      expectedRevision: stagedSnap.revision,
      reviewNotes: '独立复核通过',
    });
    const approvedSnap = (await client.queryAll('ExternalSyncRecord', { id: stagedSyncRef.id }))[0];
    assert.equal(approvedSnap.properties.status, 'approved');
    assert.equal(approvedSnap.properties.reviewedBy, 'g12-reviewer');

    // Briefing exposes candidateRelationshipsCount & tbdLocationUpcomingEvents
    const briefing = await client.evaluateFunction('GetPersonalDailyBriefing', { referenceTime: nowIso });
    assert(typeof briefing.candidateRelationshipsCount === 'number');
    assert(Array.isArray(briefing.tbdLocationUpcomingEvents));

    verifiedCases.push('12.7-v110-evidenced-bitemporal-event-review-merge-decision-lineage-immutable-retract-and-sod');

    // =======================================================================
    // 12.8 P2 LifeOperations Module: Subscription + MediaWatchItem + Machinery + Guards
    // =======================================================================
    const dmitSubRef = await client.applyAction('UpsertSubscription', 'g12-sub-dmit', {
      dedupeKey: 'dmit-lax-vps',
      serviceName: 'DMIT VPS — LAX.AN4.Pro.Pocket',
      status: 'active',
      priority: 'normal',
      amountText: '14.90 USD',
      billingCycle: '月付',
      nextDueText: '每月 9 日',
      paymentMethod: 'Alipay',
      muted: false,
      why: '基础跳板机续费',
      basisKind: 'observed',
      accessScope: 'PRIVATE',
      matter: eigosMatterRef,
      evidenceRefs: [{ type: 'Evidence', id: 'ev-quote-sent' }],
    });

    const dmitSnap1 = (await client.queryAll('Subscription', { id: dmitSubRef.id }))[0];
    await client.applyAction('FlagSubscriptionPaymentFailure', 'g12-sub-fail', {
      subscription: dmitSubRef,
      expectedRevision: dmitSnap1.revision,
      failureDetail: '信用卡扣款被 Stripe 风控拒绝',
      recommendedAction: '改用支付宝手动付款',
      priority: 'P0',
    });

    const subsAttention = await client.evaluateFunction('ListSubscriptions', { attentionOnly: true });
    assert.equal(subsAttention.attentionCount, 1, '扣费失败且未静音的订阅必须进入待处理队列');

    const dmitSnap2 = (await client.queryAll('Subscription', { id: dmitSubRef.id }))[0];
    await client.applyAction('MuteSubscriptionAlerts', 'g12-sub-mute', {
      subscription: dmitSubRef,
      expectedRevision: dmitSnap2.revision,
      muted: true,
      mutePattern: 'Bybit Card declined',
      reason: '用户指示静音该卡拒付通知',
    });
    const subsAfterMute = await client.evaluateFunction('ListSubscriptions', { includeMuted: true });
    assert.equal(subsAfterMute.attentionCount, 0, '静音后不再计入待处理告警数');
    assert(subsAfterMute.mutedPatterns.includes('Bybit Card declined'), '静音匹配规则应暴露给邮件巡检过滤器');

    const dmitSnap3 = (await client.queryAll('Subscription', { id: dmitSubRef.id }))[0];
    await client.applyAction('ResolveSubscription', 'g12-sub-resolve', {
      subscription: dmitSubRef,
      expectedRevision: dmitSnap3.revision,
      nextStatus: 'resolved',
      resolutionNote: '用户已手动付款结清账单',
      lastPaidText: '2026-11-30 手动付款',
    });
    const dmitResolved = (await client.queryAll('Subscription', { id: dmitSubRef.id }))[0];
    assert.equal(dmitResolved.properties.status, 'resolved');
    // Declarative submissionCriteria must block flagging payment failure on a resolved subscription!
    const badFlagResolved = await client.call('/ontology/actions', {
      action: 'FlagSubscriptionPaymentFailure',
      requestId: 'g12-sub-fail-after-resolved',
      input: {
        subscription: dmitSubRef,
        expectedRevision: dmitResolved.revision,
        failureDetail: '误触发',
      },
    });
    assert(badFlagResolved.status >= 400, '声明式 submissionCriteria 必须阻止对已了结订阅标记扣费失败');

    // Subscription implements EvidencedRecord & appears in InspectEvidenceImpact
    const subImpact = await client.evaluateFunction('InspectEvidenceImpact', { evidenceId: 'ev-quote-sent' });
    assert.equal(subImpact.supportedSubscriptions.length, 1, 'InspectEvidenceImpact 应包含关联的 Subscription');

    // MediaWatchItem upsert & status transition
    const showRef = await client.applyAction('UpsertMediaWatchItem', 'g12-media-lioness', {
      dedupeKey: 'lioness',
      title: '特别行动：母狮',
      originalTitle: 'Special Ops: Lioness',
      mediaKind: 'tv_series',
      watchStatus: 'tracking',
      isTracking: true,
      driveBasePath: '/来自：ClaudeCode/特别行动母狮剧集',
      trackedSeasons: ['3'],
      currentProgress: 'S03 E1-E8 完结',
      relatedPreferenceRefs: [statedPref],
    });
    const mediaTracking = await client.evaluateFunction('ListMediaWatchItems', { trackingOnly: true });
    assert.equal(mediaTracking.trackingCount, 1);

    const showSnap = (await client.queryAll('MediaWatchItem', { id: showRef.id }))[0];
    await client.applyAction('UpdateMediaWatchStatus', 'g12-media-complete', {
      mediaItem: showRef,
      expectedRevision: showSnap.revision,
      watchStatus: 'completed',
      currentProgress: 'S03 全季完结归档',
    });
    const showAfter = (await client.queryAll('MediaWatchItem', { id: showRef.id }))[0];
    assert.equal(showAfter.properties.watchStatus, 'completed');
    assert.equal(showAfter.properties.isTracking, false);

    // Daily briefing reflects P2 LifeOperations counts
    const briefingV120 = await client.evaluateFunction('GetPersonalDailyBriefing', { referenceTime: nowIso });
    assert.equal(briefingV120.attentionSubscriptionsCount, 0);
    assert.equal(briefingV120.activeMediaTrackingCount, 0);

    verifiedCases.push('12.8-p2-life-operations-subscriptions-and-media-watch');

    console.log(
      JSON.stringify(
        {
          status: 'PASS',
          gate: 'Gate 12: Palantir-Standard PersonalOntology v1.2.0 Full Contract & Acceptance Suite',
          definitionDigest: model.digest,
          verifiedCases,
        },
        null,
        2,
      ),
    );
  } finally {
    if (server) await new Promise(r => server.close(r));
    await db.query(`DROP SCHEMA IF EXISTS ${testSchema} CASCADE`).catch(() => {});
    await db.close();
    await rm(tmpBuildDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
