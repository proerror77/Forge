import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGatewayClient } from '../deploy/apply-field-authority.mjs';
import {
  ALL_SECURITY_GROUPS,
  configureNativeFoundrySecurity,
  createDbPolicyReader,
  createPolicyMiddleware,
  datasourceIngestGrants,
  propertySecurityGrants,
} from '../deploy/resident-host.mjs';
import { planScheduleMutationActions, runScheduleSync } from './sync-schedules.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mdnFoundryDir = resolve(scriptDir, '..');
const personalFoundryDir = resolve(mdnFoundryDir, '..', 'personal-foundry');
const engineDirectory = process.argv[2] ? resolve(process.argv[2]) : null;
if (!engineDirectory) {
  throw new Error('用法: node mdn-foundry/sync/verify-schedule-sync.mjs <FOUNDRY_DIST_ENGINE_DIR>');
}

const fromEngine = relPath => import(pathToFileURL(resolve(engineDirectory, relPath)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async pkg => import(pathToFileURL(engineRequire.resolve(pkg)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Indexing },
  { Access, businessGrants, setGrants },
  { createHostApp },
  { readConfig },
  expressModule,
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/indexing.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  importEngineDep('express'),
  importEngineDep('pg'),
]);

const express = expressModule.default;
const pg = pgModule.default;

async function ensurePostgres() {
  let url = process.env.MDN_TEST_DATABASE_URL;
  let containerId = null;
  if (!url) {
    containerId = 'mdn-sched-verify-' + randomUUID().slice(0, 12);
    execFileSync(
      'docker',
      [
        'run', '--detach', '--rm', '--name', containerId,
        '--publish', '127.0.0.1::5432',
        '--env', 'POSTGRES_PASSWORD=synthetic-only',
        'postgres:17',
      ],
      { stdio: 'ignore' },
    );
    const portMapping = execFileSync('docker', ['port', containerId, '5432/tcp'], { encoding: 'utf8' })
      .trim()
      .split('\n')[0];
    url = `postgres://postgres:synthetic-only@${portMapping}/postgres`;
  }
  const endpoint = new URL(url);
  if (
    endpoint.protocol !== 'postgres:' ||
    endpoint.hostname !== '127.0.0.1' ||
    endpoint.password !== 'synthetic-only'
  ) {
    throw new Error('Gate 10 仅允许使用回环地址 127.0.0.1 且口令为 synthetic-only 的临时 PostgreSQL 17');
  }
  const deadline = Date.now() + 60_000;
  for (;;) {
    const probe = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1000 });
    probe.on('error', () => {});
    try {
      await probe.connect();
      await probe.end();
      break;
    } catch (err) {
      await probe.end().catch(() => {});
      if (Date.now() >= deadline) throw err;
      await delay(150);
    }
  }
  return { url, containerId };
}

async function startDeepSeekScheduleStub() {
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      requestCount += 1;
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        const userMsg = parsed?.messages?.find(m => m.role === 'user')?.content ?? '{}';
        const payload = JSON.parse(userMsg);
        const snippets = payload.channelConversations ?? payload.channelSnippets ?? [];
        const baseline = payload.existingFeishuCalendarBaseline ?? [];
        const events = [];

        for (const s of snippets) {
          const text = String(s.text ?? '');
          if (text.includes('美设') && text.includes('改到 12月3日 16:00')) {
            const target = baseline.find(e => e.summary.includes('美设国际物流'));
            if (target) {
              events.push({
                operation: 'reschedule',
                targetCalendarEventId: target.eventId,
                scope: 'company',
                title: '美设国际物流货代方案评审',
                startAt: '2026-12-03T16:00:00+08:00',
                endAt: '2026-12-03T17:00:00+08:00',
                location: '飞书线上会议',
                notes: '客户改期至周四下午 16:00 评审货代方案',
                sourceChannel: s.channel,
                confidence: 95,
                reason: '客户确认改期至 12月3日 16:00',
              });
            }
          } else if (text.includes('不在上海打了') && text.includes('取消了')) {
            const target = baseline.find(e => e.summary.includes('ONE 174'));
            if (target) {
              events.push({
                operation: 'cancel',
                targetCalendarEventId: target.eventId,
                scope: 'personal',
                title: 'ONE 174 上海（ONE 冠军赛）',
                startAt: null,
                endAt: null,
                location: null,
                notes: '微信对话确认上海站赛事已取消',
                sourceChannel: s.channel,
                confidence: 96,
                reason: '微信与 MZ 对话明确确认上海比赛取消，匹配既有私人日历事件 ONE 174',
              });
            }
          } else if (text.includes('美设') && text.includes('15:00')) {
            events.push({
              operation: 'create',
              scope: 'company',
              title: '美设国际物流货代方案评审',
              eventKind: 'sales_demo',
              startAt: '2026-12-02T15:00:00+08:00',
              endAt: '2026-12-02T16:00:00+08:00',
              location: '飞书线上会议',
              notes: '与美设国际物流对接货代专题 PDF/HTML 及 ManDoNothing 官网介绍更新',
              sourceChannel: s.channel,
              organizationId: 'org-meishe-test',
              opportunityId: 'opp-meishe-freight',
              projectId: 'proj-meishe-pilot',
              commitmentId: 'comm-meishe-sow',
              confidence: 94,
              reason: '明确匹配已建档客户美设国际物流及商机/项目/承诺',
            });
          } else if (text.includes('兰心餐厅') && text.includes('19:00')) {
            events.push({
              operation: 'create',
              scope: 'personal',
              title: '兰心餐厅晚宴订座',
              eventKind: 'personal_booking',
              startAt: '2026-12-03T19:00:00+08:00',
              endAt: '2026-12-03T20:30:00+08:00',
              location: '静安区进贤路',
              notes: '大众点评订座确认（私人晚餐，绝不进入公司本体）',
              sourceChannel: s.channel,
              organizationId: 'org-meishe-test', // Intentionally inject to prove sanitizer strips company IDs for personal scope!
              opportunityId: null,
              projectId: null,
              commitmentId: null,
              confidence: 92,
              reason: '明确时间与餐厅订座确认，属纯私人生活行程',
            });
          } else {
            events.push({
              operation: 'create',
              scope: 'ignore',
              title: '闲聊或验证码',
              startAt: null,
              endAt: null,
              confidence: 10,
              reason: '非确认行程或噪音，直接忽略',
            });
          }
        }

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: `chatcmpl-sched-${requestCount}`,
            object: 'chat.completion',
            model: 'deepseek-flash',
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: JSON.stringify({ events }),
                },
              },
            ],
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    getRequestCount: () => requestCount,
  };
}

async function installStubLarkCli(binDir, calendarDbPath) {
  await mkdir(binDir, { recursive: true });
  await writeFile(
    calendarDbPath,
    JSON.stringify(
      {
        events: [
          {
            event_id: 'feishu_evt_one174',
            calendar_id: 'primary',
            summary: 'ONE 174 上海（ONE 冠军赛）',
            description: 'ONE Championship 编号赛 ONE 174 上海站',
            start_time: { date: '2026-12-12', timezone: 'UTC' },
            end_time: { date: '2026-12-12', timezone: 'UTC' },
          },
        ],
        createCalls: [],
        deleteCalls: [],
        updateCalls: [],
      },
      null,
      2,
    ),
  );
  const larkPath = join(binDir, 'lark-cli');
  const script = `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const dbPath = ${JSON.stringify(calendarDbPath)};
const args = process.argv.slice(2);
const db = JSON.parse(readFileSync(dbPath, 'utf8'));

function getFlag(name) {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : null;
}

if (args[0] === 'calendar' && args[1] === '+agenda') {
  console.log(JSON.stringify({ ok: true, identity: 'user', data: db.events }));
  process.exit(0);
}

if (args[0] === 'calendar' && args[1] === '+create') {
  const summary = getFlag('--summary');
  const start = getFlag('--start');
  const end = getFlag('--end');
  const description = getFlag('--description') || '';
  const calendarId = getFlag('--calendar-id') || 'primary';
  const eventId = 'feishu_evt_' + String(db.createCalls.length + 1);
  const record = {
    event_id: eventId,
    calendar_id: calendarId,
    summary,
    description,
    start_time: { datetime: start, timezone: 'Asia/Shanghai' },
    end_time: { datetime: end, timezone: 'Asia/Shanghai' },
  };
  db.events.push(record);
  db.createCalls.push({ eventId, calendarId, summary, start, end, description });
  writeFileSync(dbPath, JSON.stringify(db, null, 2));
  console.log(JSON.stringify({ ok: true, identity: 'user', data: { event: record } }));
  process.exit(0);
}

if (args[0] === 'calendar' && args[1] === '+delete') {
  const eventId = getFlag('--event-id');
  const calendarId = getFlag('--calendar-id') || 'primary';
  const hasYes = args.includes('--yes');
  if (!hasYes) {
    console.error('+delete requires --yes');
    process.exit(1);
  }
  db.events = db.events.filter(e => e.event_id !== eventId);
  db.deleteCalls.push({ eventId, calendarId, hasYes });
  writeFileSync(dbPath, JSON.stringify(db, null, 2));
  console.log(JSON.stringify({ ok: true, identity: 'user', data: { event_id: eventId, deleted: true } }));
  process.exit(0);
}

if (args[0] === 'calendar' && args[1] === '+update') {
  const eventId = getFlag('--event-id');
  const calendarId = getFlag('--calendar-id') || 'primary';
  const summary = getFlag('--summary');
  const start = getFlag('--start');
  const end = getFlag('--end');
  const description = getFlag('--description');
  const ev = db.events.find(e => e.event_id === eventId);
  if (ev) {
    if (summary) ev.summary = summary;
    if (start) ev.start_time = { datetime: start, timezone: 'Asia/Shanghai' };
    if (end) ev.end_time = { datetime: end, timezone: 'Asia/Shanghai' };
    if (description) ev.description = description;
  }
  db.updateCalls.push({ eventId, calendarId, summary, start, end, description });
  writeFileSync(dbPath, JSON.stringify(db, null, 2));
  console.log(JSON.stringify({ ok: true, identity: 'user', data: { event: ev ?? { event_id: eventId } } }));
  process.exit(0);
}

console.error('Unexpected lark-cli invocation: ' + args.join(' '));
process.exit(1);
`;
  await writeFile(larkPath, script, { encoding: 'utf8', mode: 0o755 });
  await chmod(larkPath, 0o755);
  return larkPath;
}

const fixture = await mkdtemp(join(tmpdir(), 'mdn-gate10-sched-'));
const originalPath = process.env.PATH ?? '';
const savedEnv = {
  MDN_AIP_PROVIDER: process.env.MDN_AIP_PROVIDER,
  MDN_AIP_MODEL: process.env.MDN_AIP_MODEL,
  MDN_AIP_BASE_URL: process.env.MDN_AIP_BASE_URL,
  MDN_AIP_API_KEY: process.env.MDN_AIP_API_KEY,
  MDN_EFFECT_CALLBACK_URL: process.env.MDN_EFFECT_CALLBACK_URL,
  MDN_EFFECT_CALLBACK_TOKEN: process.env.MDN_EFFECT_CALLBACK_TOKEN,
  PERSONAL_EFFECT_CALLBACK_URL: process.env.PERSONAL_EFFECT_CALLBACK_URL,
  PERSONAL_EFFECT_CALLBACK_TOKEN: process.env.PERSONAL_EFFECT_CALLBACK_TOKEN,
};

let db;
let personalDb;
let gatewayServer;
let personalGatewayServer;
let deepSeekStub;
let containerId;

async function verifyLinkedReschedule({ gatewayUrl, metadata, capabilities, calendarDbPath }) {
  const gateway = createGatewayClient({ gatewayUrl, token: 'tok-operator' });
  await gateway.action('RegisterPerson', 'linked-reschedule-owner', { id: 'person-sonic', name: '测试负责人' });
  const id = 'sched-linked-reschedule-test';
  const calendarId = 'synthetic-company-calendar';
  const eventId = 'synthetic-event';
  const times = [
    { startAt: '2026-12-20T02:00:00Z', endAt: '2026-12-20T03:00:00Z' },
    { startAt: '2026-12-21T02:00:00Z', endAt: '2026-12-21T03:00:00Z' },
  ];
  const ledger = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  ledger.events.push({ event_id: eventId, calendar_id: calendarId, summary: '测试内部会议' });
  await writeFile(calendarDbPath, JSON.stringify(ledger));
  const indexing = new Indexing(db, metadata);
  for (const [index, time] of [times[0], times[1], times[0]].entries()) {
    const tx = await gateway.svc('submit_index', {
      source: 'ScheduleEventSource', stream: 'reschedule-test', offset: index + 1, mode: 'batch',
      observedAt: new Date(Date.now() + index * 1000).toISOString(),
      rows: [{
        id, name: '测试内部会议', eventKind: 'internal_meeting', status: 'synced',
        ...time, sourceChannel: 'feishu_im', externalCalendarProvider: 'feishu_primary',
        externalCalendarEventId: eventId, calendarSyncState: 'synced', dataScope: 'company_internal',
        dedupeKey: id, sourceSystem: 'feishu_calendar', sourceId: eventId, sourceVersion: `v${index + 1}`,
        occurredAt: time.startAt,
      }],
      deleted: [],
    });
    while (await indexing.runOne()) { /* 等待测试数据行入库 */ }
    assert.equal((await gateway.svc('index_status', { id: tx.id })).state, 'applied');
    const [schedule] = await gateway.queryAll('ScheduleEvent');
    assert.equal(Date.parse(schedule.properties.startAt), Date.parse(time.startAt));
    const [request] = planScheduleMutationActions({
      operation: 'reschedule', ...times[(index + 1) % 2], reason: '合成改期',
    }, { ...schedule.properties, ref: schedule.ref, revision: schedule.revision }, { calendarId });
    const invoke = () => gateway.action(request.action, request.requestId, request.input);
    const dispatch = await invoke();
    assert.equal(await capabilities.effects.runOne(), true);
    assert.equal((await invoke()).id, dispatch.id);
    assert.equal(await capabilities.effects.runOne(), false);
    const dispatches = await gateway.queryAll('ExternalDispatch');
    assert.equal(dispatches.length, index + 1);
    assert.equal(dispatches.find(row => row.ref.id === dispatch.id).properties.status, 'dispatched');
    const [after] = await gateway.queryAll('ScheduleEvent');
    assert.equal(Date.parse(after.properties.startAt), Date.parse(time.startAt));
  }
  const { updateCalls } = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  assert.deepEqual(updateCalls.map(({ calendarId, eventId, start }) => [calendarId, eventId, start]), [
    [calendarId, eventId, times[1].startAt],
    [calendarId, eventId, times[0].startAt],
    [calendarId, eventId, times[1].startAt],
  ]);
  console.log(JSON.stringify({ status: 'PASS', gate: 'linked-reschedule', calendarId, updates: updateCalls.length }));
}

async function verify() {
  const pgInfo = await ensurePostgres();
  containerId = pgInfo.containerId;
  const databaseUrl = pgInfo.url;

  const pkgDir = join(fixture, 'pkg');
  const personalPkgDir = join(fixture, 'personal-pkg');
  const homeDir = join(fixture, 'mdn-home');
  const personalHomeDir = join(fixture, 'personal-home');
  const binDir = join(fixture, 'bin');
  const calendarDbPath = join(fixture, 'stub-feishu-calendar.json');
  const candidatesPath = join(fixture, 'candidates.json');
  const emptyCandidatesPath = join(fixture, 'empty-candidates.json');

  await mkdir(homeDir, { recursive: true, mode: 0o700 });
  await mkdir(personalHomeDir, { recursive: true, mode: 0o700 });
  await installStubLarkCli(binDir, calendarDbPath);
  process.env.PATH = `${binDir}:${originalPath}`;

  deepSeekStub = await startDeepSeekScheduleStub();
  process.env.MDN_AIP_PROVIDER = 'deepseek';
  process.env.MDN_AIP_MODEL = 'deepseek-flash';
  process.env.MDN_AIP_BASE_URL = deepSeekStub.baseUrl;
  process.env.MDN_AIP_API_KEY = 'sk-gate10-synthetic-test-key';

  // 1A. Package & boot real MDNCompany Gateway with Fail-Closed Policy Middleware
  const manifestPath = execFileSync(
    process.execPath,
    [join(mdnFoundryDir, 'package-installation.mjs'), engineDirectory, pkgDir],
    { encoding: 'utf8' },
  ).trim();
  const installation = await loadInstallation(manifestPath);
  const { model } = installation;
  const ontologyId = model.document.id;
  const ontologyVersion = model.document.version;

  const matrix = JSON.parse(
    await readFile(join(mdnFoundryDir, 'pa', 'mcp-permissions-matrix.json'), 'utf8'),
  );
  assert.equal(matrix.ontology.definitionDigest, model.digest, 'mcp-permissions-matrix.json digest 必须与编译本体一致');

  db = new Database(
    databaseUrl,
    'eigos_sched_' + randomUUID().replaceAll('-', ''),
    installation.runtimeId('mdn-gate10-schedule-sync'),
  );
  await db.initialize();

  const publisher = { owner: 'fixture-publisher', scopes: [] };
  await setGrants(db, publisher.owner, [{ resource: ontologyId, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, ontologyId);
  await metadata.publish(model.document, capabilities, await Access.load(db, publisher));

  const owner = 'sonic';
  await setGrants(db, owner, [
    ...businessGrants(model),
    ...propertySecurityGrants(ontologyId),
    ...datasourceIngestGrants(ontologyId, model),
  ]);
  await configureNativeFoundrySecurity(db, ontologyId, {
    memberships: [{ subject: owner, groups: [...ALL_SECURITY_GROUPS] }],
  });

  const principals = new Map([
    ['tok-operator', { owner, scopes: matrix.profiles.operator.oauthScopes, clientId: 'sonic-operator' }],
    ['tok-crm-sync', { owner, scopes: matrix.profiles.crm_sync.oauthScopes, clientId: 'crm-sync-ingest' }],
    ['tok-sales-ro', { owner, scopes: matrix.profiles.pa_sales_readonly.oauthScopes, clientId: 'pa-sales-readonly' }],
    ['tok-curator', { owner, scopes: matrix.profiles.pa_curator.oauthScopes, clientId: 'pa-curator-internal' }],
  ]);
  const verifyToken = async tok => {
    const p = principals.get(tok);
    if (!p) throw new Error('Invalid token');
    return p;
  };

  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-gate10-dev-token-'.repeat(2),
    PUBLIC_URL: 'http://127.0.0.1',
  });
  const gatewayHost = createHostApp(config, db, capabilities, ontologyId, verifyToken);
  const dbReader = createDbPolicyReader(db, gatewayHost.metadata, ontologyId);
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(createPolicyMiddleware(verifyToken, matrix, ontologyId, ontologyVersion, { dbReader, model }));
  app.use(gatewayHost.app);

  gatewayServer = app.listen(0, '127.0.0.1');
  await once(gatewayServer, 'listening');
  const gatewayUrl = `http://127.0.0.1:${gatewayServer.address().port}`;
  process.env.MDN_EFFECT_CALLBACK_URL = gatewayUrl;
  process.env.MDN_EFFECT_CALLBACK_TOKEN = 'tok-operator';

  if (process.argv.includes('--linked-reschedule-only')) {
    await verifyLinkedReschedule({ gatewayUrl, metadata, capabilities, calendarDbPath });
    return;
  }

  // 1B. Package & boot physically isolated PersonalLife Gateway (separate PG schema + separate owner!)
  const personalManifestPath = execFileSync(
    process.execPath,
    [join(personalFoundryDir, 'package-installation.mjs'), engineDirectory, personalPkgDir],
    { encoding: 'utf8' },
  ).trim();
  const personalInstallation = await loadInstallation(personalManifestPath);
  const personalModel = personalInstallation.model;
  const personalOntologyId = personalModel.document.id;

  personalDb = new Database(
    databaseUrl,
    'eigos_personal_sched_' + randomUUID().replaceAll('-', ''),
    personalInstallation.runtimeId('personal-gate10-schedule-sync'),
  );
  await personalDb.initialize();
  const personalPub = { owner: 'personal-fixture-publisher', scopes: [] };
  await setGrants(personalDb, personalPub.owner, [{ resource: personalOntologyId, permission: 'manage_definition' }]);
  const personalCapabilities = personalInstallation.assemble(personalDb);
  const personalMetadata = new Metadata(personalDb, personalOntologyId);
  await personalMetadata.publish(personalModel.document, personalCapabilities, await Access.load(personalDb, personalPub));

  const personalOwner = 'sonic-personal';
  await setGrants(personalDb, personalOwner, [...businessGrants(personalModel)]);
  const personalPrincipals = new Map([
    ['tok-personal-operator', { owner: personalOwner, scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'], clientId: 'personal-operator' }],
  ]);
  const personalGatewayHost = createHostApp(
    readConfig({
      DATABASE_URL: databaseUrl,
      EIGOS_AUTH_MODE: 'development',
      EIGOS_DEV_TOKEN: 'unused-gate10-personal-dev-'.repeat(2),
      PUBLIC_URL: 'http://127.0.0.1',
    }),
    personalDb,
    personalCapabilities,
    personalOntologyId,
    async tok => {
      const p = personalPrincipals.get(tok);
      if (!p) throw new Error('Invalid personal token');
      return p;
    },
  );
  personalGatewayServer = personalGatewayHost.app.listen(0, '127.0.0.1');
  await once(personalGatewayServer, 'listening');
  const personalGatewayUrl = `http://127.0.0.1:${personalGatewayServer.address().port}`;
  process.env.PERSONAL_EFFECT_CALLBACK_URL = personalGatewayUrl;
  process.env.PERSONAL_EFFECT_CALLBACK_TOKEN = 'tok-personal-operator';

  async function drainAllEffects() {
    let executed = 0;
    for (let i = 0; i < 40; i += 1) {
      const a = await capabilities.effects.runOne();
      const b = await personalCapabilities.effects.runOne();
      if (a) executed += 1;
      if (b) executed += 1;
      if (!a && !b) break;
    }
    return executed;
  }

  async function apiCall(path, body, token = 'tok-operator') {
    const res = await fetch(gatewayUrl + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }

  async function personalApiCall(path, body, token = 'tok-personal-operator') {
    const res = await fetch(personalGatewayUrl + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }

  // 2. Seed minimal Company entities (Person, Organizations, Opportunity, Project, Commitment)
  const seedAction = async (action, requestId, input) => {
    const res = await apiCall('/ontology/actions', { action, requestId, input });
    assert.equal(res.status, 200, `seed ${action} failed: ${JSON.stringify(res)}`);
    return res.data;
  };
  await seedAction('RegisterOrganization', 'g10-org-mdn', {
    id: 'org-mandonothing',
    name: 'ManDoNothing',
    orgRole: 'internal',
  });
  await seedAction('RegisterOrganization', 'g10-org-meishe', {
    id: 'org-meishe-test',
    name: '美设国际物流',
    orgRole: 'prospect',
    aliases: ['美设物流', 'Franziska'],
  });
  await seedAction('RegisterPerson', 'g10-person-sonic', {
    id: 'person-sonic',
    name: 'Sonic',
    organization: { type: 'Organization', id: 'org-mandonothing' },
  });
  await seedAction('RecordOpportunity', 'g10-opp-meishe', {
    id: 'opp-meishe-freight',
    name: '美设国际物流货代 AI 转型项目',
    stage: 'qualified',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    organization: { type: 'Organization', id: 'org-meishe-test' },
  });
  await seedAction('RegisterProject', 'g10-proj-meishe', {
    id: 'proj-meishe-pilot',
    name: '美设国际物流试点交付',
    kind: 'client_delivery',
    objective: '为美设国际物流定制货代 AI 作业与介绍材料',
    businessOwnerOrg: { type: 'Organization', id: 'org-mandonothing' },
    primaryOwnerPerson: { type: 'Person', id: 'person-sonic' },
    commissionerOrg: { type: 'Organization', id: 'org-meishe-test' },
    clientOrganization: { type: 'Organization', id: 'org-meishe-test' },
    originOpportunity: { type: 'Opportunity', id: 'opp-meishe-freight' },
    dataScope: 'company_internal',
  });
  await seedAction('RecordCommitment', 'g10-comm-meishe', {
    project: { type: 'Project', id: 'proj-meishe-pilot' },
    id: 'comm-meishe-sow',
    name: '交付货代专题 PDF/HTML 介绍与官网更新',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    recipientOrg: { type: 'Organization', id: 'org-meishe-test' },
    dueCondition: '12月上旬完成方案评审',
    criterion: '完成货代行业 PDF/HTML 专题介绍并经美设国际物流确认',
    dueAt: '2026-12-05T18:00:00+08:00',
    scopeEvidence: {
      sourceRef: 'wechat:meishe-franziska-feedback',
      sourceVersion: 'v1',
      occurredAt: '2026-11-30T10:00:00+08:00',
    },
  });

  // Prepare multi-channel synthetic candidates
  const syntheticCandidates = [
    {
      channel: 'wechat',
      chatTitle: 'Franziska（美设国际物流）',
      sender: 'Franziska',
      chatKind: '单聊',
      occurredAt: '2026-11-30T13:00:00+08:00',
      text: '确认周三 12月2日 15:00 飞书线上评审美设国际物流货代专题 PDF/HTML 方案，请准时参加。',
    },
    {
      channel: 'sms',
      chatTitle: '短信 大众点评',
      sender: '10690001',
      chatKind: '短信',
      occurredAt: '2026-11-30T12:30:00+08:00',
      text: '【大众点评】您已成功预订兰心餐厅（进贤路店）12月3日 19:00 2人桌位，请准时到店。',
    },
    {
      channel: 'wechat',
      chatTitle: '老朋友阿凯',
      sender: '阿凯',
      chatKind: '单聊',
      occurredAt: '2026-11-30T12:00:00+08:00',
      text: '改天约饭啊，哪天有空聊聊，最近有个客户要聊聊看情况。',
    },
    {
      channel: 'sms',
      chatTitle: '短信 银行',
      sender: '95555',
      chatKind: '短信',
      occurredAt: '2026-11-30T11:30:00+08:00',
      text: '您的登录验证码为 884210，5分钟内有效，请勿泄露给他人。',
    },
  ];
  await writeFile(candidatesPath, JSON.stringify(syntheticCandidates, null, 2));
  await writeFile(emptyCandidatesPath, JSON.stringify([], null, 2));

  const checkpointPath = join(homeDir, 'state', 'schedule-sync-checkpoint.json');
  const baseSyncOpts = {
    homeDir,
    gatewayUrl,
    token: 'tok-operator',
    personalHomeDir,
    personalGatewayUrl,
    personalToken: 'tok-personal-operator',
    checkpointPath,
    calendarId: 'primary',
    skipCalendarWrite: false,
  };

  const verifiedCases = [];

  // =========================================================================
  // 10.1 DRY-RUN: zero Ontology writes, zero PersonalLife writes, zero Calendar writes
  // =========================================================================
  const dryRun = await runScheduleSync({
    ...baseSyncOpts,
    mode: 'dry-run',
    hours: 8,
    channels: ['wechat', 'sms'],
    classifier: 'deepseek',
    nowIso: '2026-11-30T14:00:00+08:00',
    candidatesFile: candidatesPath,
  });
  assert.equal(dryRun.status, 'ok');
  assert.equal(dryRun.executionArchitecture, 'dual_ontology_action_and_transactional_effects');
  assert.equal(dryRun.classifier.mode, 'deepseek');
  assert.equal(dryRun.company.count, 1);
  assert.equal(dryRun.personal.count, 1);
  assert.equal(dryRun.ignoredCount, 2);
  assert.equal(dryRun.company.items[0].calendarSummary, '[公司] 美设国际物流货代方案评审');
  assert.equal(dryRun.personal.items[0].calendarSummary, '[私人] 兰心餐厅晚宴订座');

  assert.equal(await drainAllEffects(), 0, 'dry-run 不得产生任何 action_effects');
  const calAfterDry = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  assert.equal(calAfterDry.createCalls.length, 0, 'dry-run 不得写入飞书日历');
  const schedAfterDry = await apiCall('/ontology/query', { query: { type: 'ScheduleEvent' } });
  assert.equal(schedAfterDry.data.items.length, 0, 'dry-run 不得写入 MDNCompany ScheduleEvent');
  const pSchedAfterDry = await personalApiCall('/ontology/query', { query: { type: 'Event' } });
  assert.equal(pSchedAfterDry.data.items.length, 0, 'dry-run 不得写入 PersonalLife Event');
  verifiedCases.push('10.1-dry-run-zero-side-effects');

  // =========================================================================
  // 10.2 APPLY + ACTION->EFFECT->INDEXER + HARD DUAL-ONTOLOGY ISOLATION
  // =========================================================================
  const applyRun1 = await runScheduleSync({
    ...baseSyncOpts,
    mode: 'apply',
    hours: 8,
    channels: ['wechat', 'sms'],
    classifier: 'deepseek',
    nowIso: '2026-11-30T14:00:00+08:00',
    candidatesFile: candidatesPath,
  });
  assert.equal(applyRun1.company.count, 1);
  assert.equal(applyRun1.company.items[0].action, 'recorded_company_schedule');
  assert.equal(applyRun1.company.items[0].calendarAction, 'dispatched_feishu_create_action');
  assert(applyRun1.company.items[0].dispatchId, '公司新建行程必须生成 ExternalDispatch 单据');
  assert.equal(applyRun1.company.items[0].organizationId, 'org-meishe-test');
  assert.equal(applyRun1.company.items[0].opportunityId, 'opp-meishe-freight');
  assert.equal(applyRun1.company.items[0].projectId, 'proj-meishe-pilot');
  assert.equal(applyRun1.company.items[0].commitmentId, 'comm-meishe-sow');
  assert.equal(applyRun1.personal.count, 1);
  assert.equal(applyRun1.personal.items[0].calendarAction, 'dispatched_personal_feishu_create_action');
  assert(applyRun1.personal.items[0].dispatchId, '私人新建行程必须生成 PersonalExternalDispatch 单据');
  assert.equal(applyRun1.personal.neverEnteredMdnCompanyOntology, true);

  // CRITICAL PROOF: Before Foundry indexer runs Effects, ZERO direct CLI calendar writes happened!
  const calBeforeEffects = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  assert.equal(calBeforeEffects.createCalls.length, 0, 'sync-schedules 严禁直调 lark-cli 写入，必须经 Foundry action_effects 投递');

  // Now drain BOTH MDNCompany & PersonalLife Foundry Effects queues (exact same as resident indexers)!
  const drained1 = await drainAllEffects();
  assert.equal(drained1, 2, 'MDNCompany 与 PersonalLife 应各执行 1 条 FeishuConnectorEffect');

  // Verify MDNCompany Ontology ScheduleEvent & ExternalDispatch auto-reconciled via callback!
  const listed = await apiCall('/ontology/functions', {
    function: 'ListUpcomingCompanySchedules',
    input: {},
  });
  assert.equal(listed.status, 200);
  assert.equal(listed.data.count, 1, 'MDNCompany 中必须且仅包含 1 条公司行程（严禁混入私人行程）');
  assert.equal(listed.data.syncedCount, 1);
  const compEvt = listed.data.items[0];
  assert.equal(compEvt.name, '美设国际物流货代方案评审');
  assert.equal(compEvt.status, 'synced');
  assert.equal(compEvt.calendarSyncState, 'synced');
  assert.equal(compEvt.externalCalendarProvider, 'feishu_primary');
  assert(compEvt.externalCalendarEventId.startsWith('feishu_evt_'));
  assert.equal(compEvt.ownerPersonId, 'person-sonic');
  assert.equal(compEvt.organizationId, 'org-meishe-test');
  assert.equal(compEvt.opportunityId, 'opp-meishe-freight');
  assert.equal(compEvt.projectId, 'proj-meishe-pilot');
  assert.equal(compEvt.commitmentId, 'comm-meishe-sow');

  const compDispatches = await apiCall('/ontology/functions', {
    function: 'ListExternalDispatches',
    input: {},
  });
  assert.equal(compDispatches.status, 200);
  assert.equal(compDispatches.data.dispatchedCount, 1, 'ExternalDispatch 必须经 indexer 回调进入 dispatched');

  // Verify ScheduleEventStatusLog Machinery transitions
  const statusLogs = await apiCall('/ontology/query', { query: { type: 'ScheduleEventStatusLog' } });
  assert.equal(statusLogs.status, 200);
  assert(statusLogs.data.items.length >= 2, 'ScheduleEventStatusLog 应记录 confirmed -> synced 跃迁');
  verifiedCases.push('10.2-company-schedule-action-effect-linkage-and-machinery');

  // Verify HARD PRIVACY ISOLATION across BOTH PG schemas + Unified Feishu Calendar
  const allPgScheduleEvents = await apiCall('/ontology/query', { query: { type: 'ScheduleEvent' } });
  const pgJson = JSON.stringify(allPgScheduleEvents.data.items);
  assert(!pgJson.includes('兰心餐厅'), '私人行程严禁出现在 MDNCompany PostgreSQL 中');
  assert(!pgJson.includes('[私人]'), '私人前缀严禁出现在 MDNCompany PostgreSQL 中');

  const personalListed = await personalApiCall('/ontology/functions', {
    function: 'ListEvents',
    input: { includeCancelled: true },
  });
  assert.equal(personalListed.status, 200);
  assert.equal(personalListed.data.count, 1, 'PersonalLife 中必须且仅包含 1 条私人行程');
  assert.equal(personalListed.data.items[0].title, '兰心餐厅晚宴订座');
  assert.equal(personalListed.data.items[0].status, 'confirmed');
  assert.equal(personalListed.data.items[0].calendarSyncState, 'synced');
  assert(!JSON.stringify(personalListed.data.items).includes('美设'), '公司行程严禁出现在 PersonalLife PostgreSQL 中');

  // Engine defense-in-depth: direct attempt to write [私人] or PII into MDNCompany OR [公司] into PersonalLife MUST fail
  const rejectPrivate = await apiCall('/ontology/actions', {
    action: 'RecordCompanyScheduleEvent',
    requestId: 'g10-reject-private',
    input: {
      dedupeKey: 'bad-private-1',
      name: '[私人] 体检预约',
      eventKind: 'internal_meeting',
      startAt: '2026-12-04T09:00:00+08:00',
      endAt: '2026-12-04T10:00:00+08:00',
      sourceChannel: 'sms',
      ownerPerson: { type: 'Person', id: 'person-sonic' },
    },
  });
  assert(rejectPrivate.status >= 400, `MDNCompany 引擎必须拒绝 [私人] 行程入账，实际 ${rejectPrivate.status}`);

  const rejectCompanyInPersonal = await personalApiCall('/ontology/actions', {
    action: 'ScheduleEvent',
    requestId: 'g10-reject-company-in-personal',
    input: {
      dedupeKey: 'bad-company-1',
      title: '[公司] 客户商务评审',
      eventKind: 'personal_activity',
      window: {
        startAt: '2026-12-04T09:00:00+08:00',
        endAt: '2026-12-04T10:00:00+08:00',
        timezone: 'Asia/Shanghai',
      },
      sourceChannel: 'wechat',
    },
  });
  assert(rejectCompanyInPersonal.status >= 400, `PersonalLife 引擎必须拒绝 [公司] 行程入账，实际 ${rejectCompanyInPersonal.status}`);

  const rejectPii = await apiCall('/ontology/actions', {
    action: 'RecordCompanyScheduleEvent',
    requestId: 'g10-reject-pii',
    input: {
      dedupeKey: 'bad-pii-1',
      name: '客户电话会议 13812345678',
      eventKind: 'client_meeting',
      startAt: '2026-12-04T14:00:00+08:00',
      endAt: '2026-12-04T15:00:00+08:00',
      sourceChannel: 'wechat',
      ownerPerson: { type: 'Person', id: 'person-sonic' },
    },
  });
  assert(rejectPii.status >= 400, `本体引擎必须拒绝含手机号的行程入账，实际 ${rejectPii.status}`);

  // Feishu Primary Calendar received BOTH [公司] and [私人] with +08:00 timezone via Effects!
  const calAfterApply1 = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  assert.equal(calAfterApply1.createCalls.length, 2, '飞书主日历应恰好收到 2 条新建（1 公司 + 1 私人）');
  const compCalCall = calAfterApply1.createCalls.find(c => c.summary.startsWith('[公司]'));
  const privCalCall = calAfterApply1.createCalls.find(c => c.summary.startsWith('[私人]'));
  assert(compCalCall && compCalCall.start.endsWith('+08:00') && compCalCall.description.includes('美设国际物流'));
  assert(privCalCall && privCalCall.start.endsWith('+08:00') && privCalCall.description.includes('PersonalLife'));
  verifiedCases.push('10.3-dual-ontology-physical-isolation-and-unified-feishu-calendar');

  // =========================================================================
  // 10.4 IDEMPOTENT RE-RUN: zero duplicate Feishu events & zero duplicate Effects
  // =========================================================================
  const applyRun2 = await runScheduleSync({
    ...baseSyncOpts,
    mode: 'apply',
    hours: 8,
    channels: ['wechat', 'sms'],
    classifier: 'deepseek',
    nowIso: '2026-11-30T14:05:00+08:00',
    candidatesFile: candidatesPath,
  });
  assert.equal(applyRun2.company.items[0].calendarAction, 'already_synced');
  assert.equal(applyRun2.personal.items[0].calendarAction, 'already_synced');
  assert.equal(await drainAllEffects(), 0, '二次幂等运行不得产生新 Effect');
  const calAfterApply2 = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  assert.equal(calAfterApply2.createCalls.length, 2, '二次运行严禁重复写入飞书日历');
  const listedAfterRun2 = await apiCall('/ontology/functions', {
    function: 'ListUpcomingCompanySchedules',
    input: {},
  });
  assert.equal(listedAfterRun2.data.count, 1, '二次运行严禁重复写入 ScheduleEvent');
  verifiedCases.push('10.4-idempotent-rerun-zero-duplicates');

  // =========================================================================
  // 10.5 BACKLOG SYNC + OPERATOR LIFECYCLE + PA LEAST-PRIVILEGE 403 ENFORCEMENT
  // =========================================================================
  const manualPending = await apiCall(
    '/ontology/actions',
    {
      action: 'RecordCompanyScheduleEvent',
      requestId: 'g10-backlog-rec',
      input: {
        dedupeKey: 'comp-manual-backlog-1',
        name: 'Operation Front 周度经营例会',
        eventKind: 'internal_meeting',
        startAt: '2026-12-04T10:00:00+08:00',
        endAt: '2026-12-04T11:00:00+08:00',
        sourceChannel: 'manual',
        ownerPerson: { type: 'Person', id: 'person-sonic' },
      },
    },
    'tok-crm-sync',
  );
  assert.equal(manualPending.status, 200, `crm_sync RecordCompanyScheduleEvent 应返回 200: ${JSON.stringify(manualPending)}`);

  const backlogRun = await runScheduleSync({
    ...baseSyncOpts,
    mode: 'apply',
    hours: 8,
    channels: ['wechat'],
    classifier: 'rules',
    nowIso: '2026-11-30T14:10:00+08:00',
    candidatesFile: emptyCandidatesPath,
  });
  assert.equal(backlogRun.company.backlogSyncedCount, 1, '应自动派发本体中待同步公司行程的 Action Effect');
  assert.equal(await drainAllEffects(), 1, '应通过 Effect 执行 1 条 backlog 日历创建');
  const calAfterBacklog = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  assert.equal(calAfterBacklog.createCalls.length, 3);
  assert(calAfterBacklog.createCalls[2].summary === '[公司] Operation Front 周度经营例会');

  // Operator completes event (synced -> completed -> 200), then terminal mutation MUST be rejected
  const listBeforeComplete = await apiCall('/ontology/functions', {
    function: 'ListUpcomingCompanySchedules',
    input: {},
  });
  const backlogEvt = listBeforeComplete.data.items.find(i => i.id === manualPending.data.id);
  assert.equal(backlogEvt.status, 'synced');
  const completedRes = await apiCall('/ontology/actions', {
    action: 'UpdateScheduleEventStatus',
    requestId: 'g10-complete-1',
    input: {
      scheduleEvent: backlogEvt.ref,
      expectedRevision: backlogEvt.revision,
      status: 'completed',
    },
  });
  assert.equal(completedRes.status, 200, `operator UpdateScheduleEventStatus(completed) 应返回 200: ${JSON.stringify(completedRes)}`);

  const rejectTerminal = await apiCall('/ontology/actions', {
    action: 'UpdateScheduleEventStatus',
    requestId: 'g10-reject-terminal',
    input: {
      scheduleEvent: backlogEvt.ref,
      expectedRevision: backlogEvt.revision + 1,
      status: 'cancelled',
    },
  });
  assert(rejectTerminal.status >= 400, '终态 completed 不可再变更为 cancelled');

  const crmDenyUpdate = await apiCall(
    '/ontology/actions',
    {
      action: 'UpdateScheduleEventStatus',
      requestId: 'g10-crm-deny-update',
      input: {
        scheduleEvent: compEvt.ref,
        expectedRevision: compEvt.revision,
        status: 'cancelled',
      },
    },
    'tok-crm-sync',
  );
  assert.equal(crmDenyUpdate.status, 403, 'crm_sync 调用 UpdateScheduleEventStatus 必须返回 403');

  for (const [role, tok] of [['pa_sales_readonly', 'tok-sales-ro'], ['pa_curator', 'tok-curator']]) {
    const denyRec = await apiCall(
      '/ontology/actions',
      {
        action: 'RecordCompanyScheduleEvent',
        requestId: `g10-deny-rec-${role}`,
        input: {
          dedupeKey: `deny-${role}`,
          name: '未授权写入测试',
          eventKind: 'internal_meeting',
          startAt: '2026-12-05T10:00:00+08:00',
          endAt: '2026-12-05T11:00:00+08:00',
          sourceChannel: 'manual',
          ownerPerson: { type: 'Person', id: 'person-sonic' },
        },
      },
      tok,
    );
    assert.equal(denyRec.status, 403, `${role} 调用 RecordCompanyScheduleEvent 必须返回 403`);
  }
  verifiedCases.push('10.5-backlog-sync-lifecycle-and-pa-403-isolation');

  // =========================================================================
  // 10.6 FULL LIFECYCLE: LLM-NATIVE PERSONAL CANCEL (ONE 174 via PersonalLife Action) & COMPANY RESCHEDULE (via MDNCompany Action)
  // =========================================================================
  const mutationCandidatesPath = join(fixture, 'mutation-candidates.json');
  await writeFile(
    mutationCandidatesPath,
    JSON.stringify(
      [
        {
          channel: 'wechat',
          chatTitle: 'MZ',
          sender: '我',
          chatKind: '单聊',
          occurredAt: '2026-11-30T10:09:00+08:00',
          text: '[11-30 10:08] 对方: 还是不在上海比了\n[11-30 10:09] 我: 不在上海打了 好像内部的问题。反正这场比赛取消了 估计是没人来',
        },
        {
          channel: 'wechat',
          chatTitle: 'Franziska（美设国际物流）',
          sender: 'Franziska',
          chatKind: '单聊',
          occurredAt: '2026-11-30T14:20:00+08:00',
          text: '美设货代方案评审改到 12月3日 16:00 飞书线上开会，谢谢！',
        },
      ],
      null,
      2,
    ),
  );

  const mutRun = await runScheduleSync({
    ...baseSyncOpts,
    mode: 'apply',
    hours: 8,
    channels: ['wechat'],
    classifier: 'deepseek',
    nowIso: '2026-11-30T14:30:00+08:00',
    candidatesFile: mutationCandidatesPath,
  });

  assert.equal(mutRun.personal.mutationsCount, 1, '应识别并派发 1 条私人行程取消 Action（ONE 174）');
  assert.equal(mutRun.personal.mutations[0].operation, 'cancel');
  assert.equal(mutRun.personal.mutations[0].calendarAction, 'dispatched_personal_feishu_delete_action');
  assert.equal(mutRun.company.mutationsCount, 1, '应识别并派发 1 条公司行程改期 Action（美设国际物流）');
  assert.equal(mutRun.company.mutations[0].operation, 'reschedule');
  assert.equal(mutRun.company.mutations[0].calendarAction, 'dispatched_feishu_update_action');
  assert.equal(mutRun.company.mutations[0].ontologyAction, 'updated_ontology_schedule');

  // Drain BOTH Effects queues -> executes ONE 174 delete via PersonalLife + Meishe update via MDNCompany!
  const drainedMut = await drainAllEffects();
  assert.equal(drainedMut, 2, '变更阶段应执行 1 条公司改期 Effect + 1 条私人取消 Effect');

  const calAfterMut = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  assert.equal(calAfterMut.deleteCalls.length, 1);
  assert.equal(calAfterMut.deleteCalls[0].eventId, 'feishu_evt_one174');
  assert(!calAfterMut.events.some(e => e.event_id === 'feishu_evt_one174'), 'ONE 174 必须已通过 PersonalLife Effect 从飞书日历删除');
  assert.equal(calAfterMut.updateCalls.length, 1);
  assert.equal(calAfterMut.updateCalls[0].start, '2026-12-03T16:00:00+08:00');

  // Hard privacy check: ONE 174 cancellation MUST stay strictly in PersonalLife, NEVER in MDNCompany PG!
  const pgAfterMut = await apiCall('/ontology/query', { query: { type: 'ScheduleEvent' } });
  const pgAfterMutJson = JSON.stringify(pgAfterMut.data.items);
  assert(!pgAfterMutJson.includes('ONE 174'), 'ONE 174 私人取消记录严禁进入 MDNCompany PostgreSQL');
  const rescheduledMeishe = pgAfterMut.data.items.find(i => i.properties.name === '美设国际物流货代方案评审');
  assert(rescheduledMeishe, '美设国际物流公司行程应存在');
  assert.equal(
    Date.parse(rescheduledMeishe.properties.startAt),
    Date.parse('2026-12-03T16:00:00+08:00'),
    '美设国际物流公司行程在本体中的开始时间必须已同步更新',
  );

  const personalAfterMut = await personalApiCall('/ontology/functions', {
    function: 'ListEvents',
    input: { includeCancelled: true },
  });
  const cancelledOne = personalAfterMut.data.items.find(e => e.externalCalendarEventId === 'feishu_evt_one174');
  assert(cancelledOne && cancelledOne.status === 'cancelled', 'PersonalLife 中应记录 ONE 174 已取消状态');
  verifiedCases.push('10.6-llm-native-action-effect-cancel-private-and-reschedule-company');

  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        gate: 'Gate 10: Dual-Ontology Action+Effect Schedule Sync & Full Lifecycle Isolation',
        mdnDefinitionDigest: model.digest,
        personalDefinitionDigest: personalModel.digest,
        deepSeekStubRequests: deepSeekStub.getRequestCount(),
        feishuCalendarCreateCalls: calAfterMut.createCalls.length,
        feishuCalendarDeleteCalls: calAfterMut.deleteCalls.length,
        feishuCalendarUpdateCalls: calAfterMut.updateCalls.length,
        verifiedCases,
      },
      null,
      2,
    ),
  );
}

try {
  await verify();
} finally {
  process.env.PATH = originalPath;
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (gatewayServer) {
    await new Promise(resolveClose => gatewayServer.close(() => resolveClose()));
  }
  if (personalGatewayServer) {
    await new Promise(resolveClose => personalGatewayServer.close(() => resolveClose()));
  }
  if (deepSeekStub?.server) {
    await new Promise(resolveClose => deepSeekStub.server.close(() => resolveClose()));
  }
  if (db) await db.close().catch(() => {});
  if (personalDb) await personalDb.close().catch(() => {});
  if (containerId) {
    try {
      execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' });
    } catch {
      // ignore
    }
  }
  await rm(fixture, { recursive: true, force: true }).catch(() => {});
}
