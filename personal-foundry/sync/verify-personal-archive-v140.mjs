#!/usr/bin/env node
/**
 * PersonalLife v1.4.0 Archiving Refactor & Boundary Verification Suite
 *
 * Runs both:
 *   1. Deterministic unit tests for Company <-> Personal boundary filtering & closed status logic
 *   2. Isolated throwaway-schema Foundry 0.16.1 end-to-end runtime tests for:
 *      - FulfillCommitment self-attestation (no 400 without external Evidence, auto-creates & links self_attestation Evidence, preserves expectedRevision)
 *      - FulfillCommitment evidence_backed strict mode
 *      - ArchiveMatter & CompleteMatter lightweight actions + optimistic locking + status guards
 *      - BatchArchiveTasks atomic multi-task archive + optimistic locking
 *      - CompleteEventIfPast (completes past confirmed events, preserves future confirmed events)
 *      - AnalyzeStaleBacklog & GetPersonalDailyBriefing closed-item exclusion
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  classifyPersonalBoundary,
  isClosedPersonalStatus,
  isCompanyEngineeringWorkspace,
  shouldExcludeFromPersonalLife,
} from './boundary-filter.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const personalDir = resolve(scriptDir, '..');

function parseEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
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

function runBoundaryUnitTests() {
  const shouldBlock = [
    { title: '【滴滴出行】转观察（11-26 到期零回应）：刘经纬 Wayne 未回' },
    { title: '【Walter（港理工·金融 FDE）】长周期观察' },
    { title: '撰写公司介绍材料并发给 Franziska' },
    { title: '【美设国际物流】等 Franziska 汇总公司痛点清单后出 pitch deck' },
    { title: 'Colab T4 重训 V3 并与原版同批入场对比' },
    { title: '在阿里云东京 Bybit 主机部署 Rust 执行脚本并套用仓位风控参数' },
    { title: '接入剩余 13 条公司任务的回写' },
    { title: '用一条测试任务跑通个人 Ontology 回写' },
    { title: '推进 Monday 量化与策略研究', workspacePath: '/Users/proerror/Documents/Monday' },
    { title: '推进 Forge 企业与个人本体工作区', workspacePath: '/Users/proerror/Documents/Forge' },
    { title: '处理 Monorepo CI 阻塞：确认 ACK 私有 runner 回执（PR #1262）' },
    { title: '【南非车机 TPS 平台】跟进 Lucy 12 月圣诞节前访华窗口' },
    { title: '货代业务Agent化与本体产品化' },
    { title: '【BOSS 投递】已停：Chrome 手动过验证 + 面板点确认恢复' },
    { title: '烈熊科技：问王宾面试/岗位进度' },
    { title: '为 content-covers 生成 16:9 hero.png 静物主图', sourceChannel: 'ai_session' },
    { title: '用 mole 清理本地不需要的档案', sourceChannel: 'ai_session' },
    { title: '推进 content-covers', currentSummary: '# AGENTS.md instructions <INSTRUCTIONS> Reference links in this file resolve from `~/.codex/`.' },
  ];
  for (const item of shouldBlock) {
    const res = classifyPersonalBoundary(item);
    assert.equal(res.excluded, true, `Expected blocked: ${item.title}`);
  }

  const shouldKeep = [
    { title: '带狗做检疫并续办狗证' },
    { title: '办理狗的保险' },
    { title: '我要去体检' },
    { title: '爸到上海 · MU5006' },
    { title: '爸回台北 · FM819' },
    { title: '晚餐 · 太医山（泰国餐厅）｜个人邀约' },
    { title: '申请 ether.fi Cash 卡片（KYC）' },
    { title: '馬代船速潛水' },
    { title: '给 Nic.Nie 分享自己用过的简报模板' },
    { title: '再次联系律师确认进展' },
    { title: '退休紀念禮物' },
    { title: '訂餐廳 前攤龍鳳樓' },
    { title: '2026 冬季火山引擎 FORCE 原动力大会' },
    { title: 'AI 编码工具链选型与额度管理' },
    { title: '自研底层引擎与手上产物推进' },
  ];
  for (const item of shouldKeep) {
    assert.equal(shouldExcludeFromPersonalLife(item), false, `Expected kept (personal): ${item.title}`);
  }

  assert.equal(isCompanyEngineeringWorkspace('/Users/proerror/Documents/Forge'), true);
  assert.equal(isCompanyEngineeringWorkspace('/Users/proerror/Documents/Monday'), true);
  assert.equal(isCompanyEngineeringWorkspace('/Users/proerror/Documents/personal-notes'), false);

  for (const s of ['fulfilled', 'cancelled', 'waived', 'done', 'dropped', 'completed', 'archived']) {
    assert.equal(isClosedPersonalStatus(s), true, `Expected closed: ${s}`);
  }
  for (const s of ['active', 'proposed', 'todo', 'in_progress', 'confirmed', 'waiting']) {
    assert.equal(isClosedPersonalStatus(s, true), false, `Expected open: ${s}`);
  }
  assert.equal(isClosedPersonalStatus('active', false), true);
}

async function runFoundryE2ETests() {
  const persEnv = parseEnvFile(join(homedir(), '.mdn-personal', 'env'));
  const engineDir = resolve(process.argv[2] ?? persEnv.MDN_FOUNDRY_ENGINE_DIR ?? '');
  assert(engineDir && existsSync(engineDir), `Missing Foundry engine dir: ${engineDir}`);
  const databaseUrl = process.env.DATABASE_URL || persEnv.DATABASE_URL;
  assert(databaseUrl, 'Missing DATABASE_URL');

  const testSchema = `eigos_personal_v140_test_${randomBytes(4).toString('hex')}`;
  const tmpBuildDir = await mkdtemp(join(tmpdir(), 'personal-v140-test-'));

  execFileSync(process.execPath, [join(personalDir, 'package-installation.mjs'), engineDir, tmpBuildDir], {
    stdio: 'pipe',
  });
  const manifestPath = join(tmpBuildDir, 'installation.json');

  process.env.DATABASE_URL = databaseUrl;
  process.env.EIGOS_PG_SCHEMA = testSchema;
  process.env.NODE_ENV = 'development';
  if (persEnv.EIGOS_FUNCTION_HOST_BIN) process.env.EIGOS_FUNCTION_HOST_BIN = persEnv.EIGOS_FUNCTION_HOST_BIN;
  if (persEnv.EIGOS_FUNCTION_HOST_DATA) process.env.EIGOS_FUNCTION_HOST_DATA = persEnv.EIGOS_FUNCTION_HOST_DATA;

  const fromEngine = rel => import(pathToFileURL(resolve(engineDir, rel)).href);
  const engineRequire = createRequire(resolve(engineDir, 'apps/gateway/host.js'));
  const express = (await import(pathToFileURL(engineRequire.resolve('express')).href)).default;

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
  const owner = 'sonic-v140-test';
  const token = `pers_v140_${randomBytes(20).toString('hex')}`;
  const { db, metadata } = openInstallation(installation);
  let server = null;

  try {
    await db.initialize();
    const publisher = { owner: 'v140-test-publisher', scopes: [] };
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

    const config = readConfig({
      ...process.env,
      HOST: '127.0.0.1',
      PORT: '0',
      EIGOS_AUTH_MODE: 'development',
      EIGOS_DEV_TOKEN: token,
    });
    const host = createHostApp(config, db, capabilities, ontologyId, async bearer =>
      bearer === token
        ? {
            owner,
            scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'],
            clientId: 'v140-test-cli',
          }
        : null,
    );
    const app = express();
    app.use(express.json({ limit: '4mb' }));
    app.use(host.app);
    server = createServer(app);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const indexing = new Indexing(db, metadata);
    const drainIndexing = async () => {
      while (await indexing.runOne()) {
        // drain
      }
    };

    async function call(path, body) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json().catch(() => null) };
    }
    const action = async (name, reqId, input) => {
      const r = await call('/ontology/actions', { action: name, requestId: reqId, input });
      return r;
    };
    const fn = async (name, input = {}) => {
      const r = await call('/ontology/functions', { function: name, input });
      assert.equal(r.status, 200, `fn ${name} failed: ${JSON.stringify(r)}`);
      return r.data;
    };
    const queryOne = async (type, id) => {
      const r = await call('/ontology/query', { query: { type, where: { id } } });
      assert.equal(r.status, 200);
      return r.data.items?.[0] ?? null;
    };

    // Seed self & friend & matter
    const selfRes = await action('ResolvePersonIdentity', 't-self', {
      dedupeKey: 'self-owner',
      name: 'Sonic',
      isSelf: true,
      accessScope: 'PRIVATE',
    });
    assert.equal(selfRes.status, 200);
    const selfRef = selfRes.data;

    const friendRes = await action('ResolvePersonIdentity', 't-friend', {
      dedupeKey: 'friend-alex',
      name: 'Alex',
      isSelf: false,
      accessScope: 'PRIVATE',
    });
    assert.equal(friendRes.status, 200);
    const friendRef = friendRes.data;

    // Seed establishment Evidence for MakeCommitment
    const evIngest = await call(`/ingest/streams/${ontologyId}/EvidenceStreamSource/v140-test`, {
      batchId: 'v140-est-ev',
      mode: 'stream',
      observedAt: '2026-12-01T10:00:00+08:00',
      rows: [
        {
          id: 'ev-v140-est-1',
          title: '微信约定归还书籍',
          dedupeKey: 'ev-v140-est-1',
          sourceRef: {
            sourceSystem: 'wechat',
            externalId: 'wx-v140-1',
            locator: 'wechat://alex/msg-1',
            capturedAt: '2026-12-01T10:00:00+08:00',
          },
          excerpt: '周六晚饭把书还给你',
          excerptHash: 'a'.repeat(64),
          observedAt: '2026-12-01T10:00:00+08:00',
          status: 'active',
          accessScope: 'PRIVATE',
          recordedAt: '2026-12-01T10:00:00+08:00',
          updatedAt: '2026-12-01T10:00:00+08:00',
        },
      ],
      deleted: [],
    });
    assert([200, 202].includes(evIngest.status), `Evidence ingest failed: ${JSON.stringify(evIngest)}`);
    await drainIndexing();

    // 1. Test FulfillCommitment self-attestation (no external fulfillment Evidence -> 200, creates self_attestation Evidence!)
    const comm1Res = await action('MakeCommitment', 't-comm-1', {
      dedupeKey: 'offline-personal-comm-1',
      promisedBy: selfRef,
      promisedTo: friendRef,
      title: '线下归还朋友借的书',
      deliverable: '周末见面对面归还精装书',
      fulfillmentCriteria: '亲手归还书籍',
      status: 'active',
      basisKind: 'stated',
      accessScope: 'PRIVATE',
      evidenceRefs: [{ type: 'Evidence', id: 'ev-v140-est-1' }],
    });
    assert.equal(comm1Res.status, 200, `MakeCommitment failed: ${JSON.stringify(comm1Res)}`);
    const comm1Ref = comm1Res.data;
    const comm1Row = await queryOne('Commitment', comm1Ref.id);

    // 1a. Strict evidence_backed mode without evidenceRefs MUST fail
    const badStrict = await action('FulfillCommitment', 't-comm-1-strict-fail', {
      commitment: comm1Ref,
      expectedRevision: comm1Row.revision,
      fulfillmentSummary: '线下已归还',
      attestationMode: 'evidence_backed',
    });
    assert.notEqual(badStrict.status, 200, 'evidence_backed without evidenceRefs must be rejected');

    // 1b. Stale expectedRevision MUST fail
    const staleRev = await action('FulfillCommitment', 't-comm-1-stale', {
      commitment: comm1Ref,
      expectedRevision: comm1Row.revision + 99,
      fulfillmentSummary: '线下已归还',
      attestationMode: 'user_self_report',
    });
    assert.notEqual(staleRev.status, 200, 'stale expectedRevision must be rejected');

    // 1c. Self-attestation with omitted evidenceRefs MUST succeed (HTTP 200!) and auto-create self_attestation Evidence
    const fulfillOk = await action('FulfillCommitment', 't-comm-1-self-ok', {
      commitment: comm1Ref,
      expectedRevision: comm1Row.revision,
      fulfillmentSummary: '已于周六晚饭时当面归还给 Alex',
      attestationMode: 'user_self_report',
    });
    assert.equal(fulfillOk.status, 200, `Self-attested FulfillCommitment failed: ${JSON.stringify(fulfillOk)}`);
    const comm1After = await queryOne('Commitment', comm1Ref.id);
    assert.equal(comm1After.properties.status, 'fulfilled');
    assert.equal(comm1After.properties.isOpen, false);

    const ledgerClosed = await fn('ListOpenCommitmentsLedger', { includeClosed: true });
    const comm1Ledger = ledgerClosed.items.find(c => c.id === comm1Ref.id);
    assert(comm1Ledger.evidenceExcerpts.length >= 1, 'Expected auto-created self_attestation Evidence linked');
    assert(
      comm1Ledger.evidenceExcerpts.some(e => String(e.sourceRef?.locator ?? '').startsWith('user_self_report://')),
      'Expected self-attestation provenance locator',
    );

    // 2. Test ArchiveMatter & CompleteMatter lightweight actions
    const mat1Res = await action('UpsertMatter', 't-mat-1', {
      dedupeKey: 'personal-home-renovation',
      title: '阳台绿植整理',
      matterKind: 'life_admin',
      purpose: '清理旧花盆并更换营养土',
      personalRole: '本人',
      status: 'active',
      accessScope: 'PRIVATE',
    });
    assert.equal(mat1Res.status, 200);
    const mat1Ref = mat1Res.data;
    const mat1Row = await queryOne('Matter', mat1Ref.id);

    const archOk = await action('ArchiveMatter', 't-mat-1-arch', {
      matter: mat1Ref,
      expectedRevision: mat1Row.revision,
      reason: '今年暂缓，先归档',
    });
    assert.equal(archOk.status, 200, `ArchiveMatter failed: ${JSON.stringify(archOk)}`);
    const mat1After = await queryOne('Matter', mat1Ref.id);
    assert.equal(mat1After.properties.status, 'archived');
    assert.equal(mat1After.properties.isOpen, false);
    assert(mat1After.properties.currentSummary.includes('[归档] 今年暂缓，先归档'));

    // Re-archiving already archived Matter must fail submission criteria
    const archAgain = await action('ArchiveMatter', 't-mat-1-arch-again', {
      matter: mat1Ref,
      expectedRevision: mat1After.revision,
      reason: 'duplicate',
    });
    assert.notEqual(archAgain.status, 200, 'Re-archiving archived Matter should fail');

    const mat2Res = await action('UpsertMatter', 't-mat-2', {
      dedupeKey: 'personal-tax-filing',
      title: '年度个人报税',
      matterKind: 'life_admin',
      purpose: '完成年度个税汇算清缴',
      personalRole: '本人',
      status: 'active',
      accessScope: 'PRIVATE',
    });
    assert.equal(mat2Res.status, 200);
    const mat2Row = await queryOne('Matter', mat2Res.data.id);
    const compMatOk = await action('CompleteMatter', 't-mat-2-comp', {
      matter: mat2Res.data,
      expectedRevision: mat2Row.revision,
      completionSummary: '已完成申报并退税到账',
    });
    assert.equal(compMatOk.status, 200);
    const mat2After = await queryOne('Matter', mat2Res.data.id);
    assert.equal(mat2After.properties.status, 'completed');
    assert.equal(mat2After.properties.isOpen, false);

    // 3. Test BatchArchiveTasks
    const t1 = (await action('CreateTask', 't-task-1', { dedupeKey: 'batch-t1', title: '旧待办一', dueAt: '2026-10-01T10:00:00+08:00' })).data;
    const t2 = (await action('CreateTask', 't-task-2', { dedupeKey: 'batch-t2', title: '旧待办二' })).data;
    const t3 = (await action('CreateTask', 't-task-3', { dedupeKey: 'keep-t3', title: '长期超期任务', dueAt: '2026-11-01T10:00:00+08:00' })).data;
    const t1Row = await queryOne('Task', t1.id);
    const t2Row = await queryOne('Task', t2.id);

    const batchRes = await action('BatchArchiveTasks', 't-batch-1', {
      items: [
        { task: t1, expectedRevision: t1Row.revision },
        { task: t2, expectedRevision: t2Row.revision, reason: '已过期不再需要' },
      ],
      terminalStatus: 'dropped',
      defaultReason: '批量清理',
    });
    assert.equal(batchRes.status, 200, `BatchArchiveTasks failed: ${JSON.stringify(batchRes)}`);
    assert.equal((await queryOne('Task', t1.id)).properties.status, 'dropped');
    assert.equal((await queryOne('Task', t2.id)).properties.status, 'dropped');
    assert.equal((await queryOne('Task', t3.id)).properties.status, 'todo');

    // 4. Test CompleteEventIfPast (past confirmed -> completed; future confirmed -> untouched!)
    const pastEv = (
      await action('ScheduleEvent', 't-ev-past', {
        dedupeKey: 'past-dinner-test',
        title: '上周个人晚餐',
        eventKind: 'personal_booking',
        window: { startAt: '2026-12-01T18:00:00+08:00', endAt: '2026-12-01T20:00:00+08:00', timezone: 'Asia/Shanghai' },
        status: 'confirmed',
        accessScope: 'PRIVATE',
      })
    ).data;
    const futureEv = (
      await action('ScheduleEvent', 't-ev-future', {
        dedupeKey: 'future-flight-test',
        title: '下月个人航班',
        eventKind: 'personal_travel',
        window: { startAt: '2027-01-04T11:05:00+08:00', endAt: '2027-01-04T12:55:00+08:00', timezone: 'Asia/Shanghai' },
        status: 'confirmed',
        accessScope: 'PRIVATE',
      })
    ).data;

    const pastRow = await queryOne('Event', pastEv.id);
    const futureRow = await queryOne('Event', futureEv.id);

    const completePastRes = await action('CompleteEventIfPast', 't-ev-past-close', {
      event: pastEv,
      expectedRevision: pastRow.revision,
      graceMinutes: 30,
      referenceTime: '2026-12-07T12:00:00+08:00',
    });
    assert.equal(completePastRes.status, 200);
    assert.equal((await queryOne('Event', pastEv.id)).properties.status, 'completed');

    const skipFutureRes = await action('CompleteEventIfPast', 't-ev-future-skip', {
      event: futureEv,
      expectedRevision: futureRow.revision,
      graceMinutes: 30,
      referenceTime: '2026-12-07T12:00:00+08:00',
    });
    assert.equal(skipFutureRes.status, 200, `skipFutureRes: ${JSON.stringify(skipFutureRes)}`);
    assert.equal(
      (await queryOne('Event', futureEv.id)).properties.status,
      'confirmed',
      'Future event must remain confirmed',
    );

    // 5. AnalyzeStaleBacklog & GetPersonalDailyBriefing verify closed items never appear
    const stale = await fn('AnalyzeStaleBacklog', { referenceTime: '2026-12-07T12:00:00+08:00' });
    assert.equal(stale.overdueTaskCount, 1);
    assert.equal(stale.overdueTasks[0].id, t3.id);
    assert.equal(stale.pastConfirmedEventCount, 0);

    const briefing = await fn('GetPersonalDailyBriefing', { referenceTime: '2026-12-07T12:00:00+08:00' });
    assert.equal(briefing.myDueCommitments.length, 0, 'Fulfilled commitment must not appear in briefing');
    assert.equal(briefing.activeMatters.length, 0, 'Archived/completed matters must not appear in briefing');
    assert.equal(briefing.openTasks.length, 1, 'Dropped tasks must not appear in briefing');
    assert.equal(
      briefing.upcomingEvents.some(e => e.id === pastEv.id),
      false,
      'Completed past event must not appear in briefing',
    );

    console.log(
      JSON.stringify(
        {
          status: 'ok',
          version: model.document.version,
          verified: [
            'boundary-filter-unit-tests',
            'fulfill-commitment-self-attestation',
            'fulfill-commitment-strict-evidence-backed',
            'fulfill-commitment-optimistic-locking',
            'archive-matter-and-complete-matter',
            'batch-archive-tasks',
            'complete-event-if-past-preserves-future',
            'analyze-stale-backlog-and-briefing-cleanliness',
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    if (server) await new Promise(r => server.close(r));
    await db.query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`).catch(() => {});
    await db.close().catch(() => {});
    await rm(tmpBuildDir, { recursive: true, force: true }).catch(() => {});
  }
}

runBoundaryUnitTests();
await runFoundryE2ETests();
