import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGatewayClient, saveFieldAuthorityAutomation } from '../deploy/apply-field-authority.mjs';
import {
  ALL_SECURITY_GROUPS,
  ALL_SECURITY_MARKINGS,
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

process.env.FOUNDRY_RULE_WORKFLOW_RESOLUTION = 'legacy';
process.env.FOUNDRY_RULE_PUBLISHED_WORKFLOW_ONTOLOGIES = 'MDNCompany';

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Indexing },
  { Automation },
  { setConflictPolicy },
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
  fromEngine('packages/runtime/automation.js'),
  fromEngine('packages/runtime/edit-history.js'),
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

// 双域验收的私人新建和取消必须仍在真实可执行窗口内。一次固定北京时间的日期，跨午夜不漂移。
// 公司独立和关联改期仍使用原场景日期，避免改变其历史回放。
const scenarioBase = process.argv.includes('--company-only') || process.argv.includes('--linked-reschedule-only')
  ? '2026-11-30' : new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
function scenarioDay(offset) {
  const day = new Date(Date.parse(scenarioBase) + offset * 86400_000);
  const date = day.toISOString().slice(0, 10);
  return {
    date,
    label: `${day.getUTCMonth() + 1}月${day.getUTCDate()}日`,
    weekday: '周' + '日一二三四五六'[day.getUTCDay()],
    at: hhmm => `${date}T${hhmm}:00+08:00`,
  };
}
const [today, reviewDay, movedDay, backlogDay, dueDay] = [0, 2, 3, 4, 5].map(scenarioDay);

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
          if (text.includes('美设') && text.includes(`改到 ${movedDay.label} 16:00`)) {
            const target = baseline.find(e => e.summary.includes('美设国际物流'));
            if (target) {
              events.push({
                operation: 'reschedule',
                targetCalendarEventId: target.eventId,
                scope: 'company',
                title: '美设国际物流货代方案评审',
                startAt: movedDay.at('16:00'),
                endAt: movedDay.at('17:00'),
                location: '飞书线上会议',
                notes: `客户改期至${movedDay.weekday}下午 16:00 评审货代方案`,
                sourceChannel: s.channel,
                confidence: 95,
                reason: `客户确认改期至 ${movedDay.label} 16:00`,
              });
            }
          } else if (text.includes('私人晚餐改期')) {
            const target = baseline.find(e => e.summary === '[私人] 兰心餐厅晚宴订座');
            if (target) events.push({
              operation: 'reschedule', targetCalendarEventId: target.eventId, scope: 'personal',
              title: '模型中的候选简称', startAt: dueDay.at('19:30'), endAt: dueDay.at('21:00'),
              notes: '未落账的候选说明', sourceChannel: s.channel, confidence: 96, reason: '本人确认晚餐改期',
            });
            if (target && text.includes('两个域')) events.push({ ...events.at(-1), scope: 'company' });
            if (target && text.includes('两个时间')) {
              events.push({ ...events.at(-1), startAt: dueDay.at('20:00') });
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
              startAt: reviewDay.at('15:00'),
              endAt: reviewDay.at('16:00'),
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
              startAt: movedDay.at('19:00'),
              endAt: movedDay.at('20:30'),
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
            start_time: { date: scenarioDay(12).date, timezone: 'UTC' },
            end_time: { date: scenarioDay(13).date, timezone: 'UTC' },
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

if (args[0] === 'calendar' && args[1] === 'calendars' && args[2] === 'get') {
  const calendar_id = getFlag('--calendar-id');
  if (calendar_id !== 'primary') throw new Error('Not the synthetic primary calendar');
  console.log(JSON.stringify({ ok: true, data: { calendar: { calendar_id, role: 'owner', permissions: 'private' } } }));
  process.exit(0);
}
if (args[0] === 'calendar' && ['+get', '+list-attendees'].includes(args[1])) {
  const targets = db.events.filter(e => e.event_id === getFlag('--event-id') && e.calendar_id === getFlag('--calendar-id'));
  if (targets.length !== 1) throw new Error('Not a unique synthetic event');
  const [event] = targets;
  const data = args[1] === '+get' ? { event } : { attendees: event.attendees, has_more: false };
  console.log(JSON.stringify({ ok: true, data }));
  process.exit(0);
}

if (args[0] === 'calendar' && args[1] === '+agenda') {
  console.log(JSON.stringify({ ok: true, identity: 'user', data: db.events }));
  process.exit(0);
}

if (args[0] === 'minutes' && args[1] === '+search') {
  console.log(JSON.stringify({ ok: true, identity: 'user', data: { items: [], has_more: false } }));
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
    organizer_calendar_id: calendarId,
    visibility: 'private', status: 'confirmed', attendees: [],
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
  const targets = db.events.filter(e => e.event_id === eventId && e.calendar_id === calendarId);
  if (targets.length !== 1) throw new Error('Cannot delete absent or ambiguous calendar event');
  db.events = db.events.filter(e => e !== targets[0]);
  db.deleteCalls.push({ eventId, calendarId, hasYes });
  writeFileSync(dbPath, JSON.stringify(db, null, 2));
  console.log(JSON.stringify({ ok: true, identity: 'user', data: { event_id: targets[0].event_id, calendar_id: targets[0].calendar_id, deleted: true } }));
  process.exit(0);
}

if (args[0] === 'calendar' && args[1] === '+update') {
  const eventId = getFlag('--event-id');
  const calendarId = getFlag('--calendar-id') || 'primary';
  const summary = getFlag('--summary');
  const start = getFlag('--start');
  const end = getFlag('--end');
  const description = getFlag('--description');
  const targets = db.events.filter(e => e.event_id === eventId && e.calendar_id === calendarId);
  if (targets.length !== 1) throw new Error('Cannot update absent or ambiguous calendar event');
  const [ev] = targets;
  if (summary) ev.summary = summary;
  if (start) ev.start_time = { datetime: start, timezone: 'Asia/Shanghai' };
  if (end) ev.end_time = { datetime: end, timezone: 'Asia/Shanghai' };
  if (description) ev.description = description;
  db.updateCalls.push({ eventId, calendarId, summary, start, end, description });
  writeFileSync(dbPath, JSON.stringify(db, null, 2));
  console.log(JSON.stringify({ ok: true, identity: 'user', data: { event: ev } }));
  process.exit(0);
}

console.error('Unexpected lark-cli invocation: ' + args.join(' '));
process.exit(1);
`;
  await writeFile(larkPath, script, { encoding: 'utf8', mode: 0o755 });
  await chmod(larkPath, 0o755);
  return larkPath;
}

const fixture = await realpath(await mkdtemp(join(tmpdir(), 'mdn-gate10-sched-')));
const originalPath = process.env.PATH ?? '';
const savedEnv = {
  MDN_AIP_PROVIDER: process.env.MDN_AIP_PROVIDER,
  MDN_AIP_MODEL: process.env.MDN_AIP_MODEL,
  MDN_AIP_BASE_URL: process.env.MDN_AIP_BASE_URL,
  MDN_AIP_API_KEY: process.env.MDN_AIP_API_KEY,
  MDN_EFFECT_CALLBACK_URL: process.env.MDN_EFFECT_CALLBACK_URL,
  MDN_EFFECT_CALLBACK_TOKEN: process.env.MDN_EFFECT_CALLBACK_TOKEN,
  MDN_PERSONAL_HOME: process.env.MDN_PERSONAL_HOME,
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

// 两种验收都只让导出子进程读取本轮的合成 Event。每次导出必须且只能读一次。
async function extractAndActivateCalendar({ homeDir, gatewayUrl, withIndexWorker, bookingId }) {
  const child = promisify(execFile);
  const env = {
    HOME: homeDir, TMPDIR: fixture, PATH: [join(fixture, 'bin'), dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    MDN_COMPANY_HOME: homeDir, MDN_GATEWAY_URL: gatewayUrl, FOUNDRY_DEV_TOKEN: 'tok-operator',
    MDN_PIPELINE_INPUT_DIR: join(homeDir, 'pipeline-inputs'), FORGE_SALES_DIR: join(homeDir, 'sales'),
    MDN_LARK_CLI_PATH: join(fixture, 'bin', 'lark-cli'), MDN_FEISHU_TASK_PILOT_WORK_ITEMS: 'disabled',
  };
  const personalHome = await mkdtemp(join(fixture, 'extract-personal-'));
  const token = randomUUID();
  await writeFile(join(personalHome, 'tokens.json'), JSON.stringify({ tokens: { operator: { token } } }),
    { mode: 0o600, flag: 'wx' });
  const items = ['feishu_evt_one174', ...(bookingId ? [bookingId] : [])].map((externalCalendarEventId, index) => {
    const id = 'event-synthetic-' + index;
    return { ref: { type: 'Event', id }, properties: {
      id, eventKind: index ? 'personal_booking' : 'personal_activity',
      calendarProvider: 'feishu_primary', externalCalendarEventId,
      calendarSyncState: bookingId && !index ? 'cancelled' : 'synced',
    } };
  });
  let requests = 0;
  const server = http.createServer(async (req, res) => {
    requests++;
    try {
      if (requests !== 1 || req.method !== 'POST' || req.url !== '/ontology/query' ||
          req.headers.authorization !== 'Bearer ' + token) return res.writeHead(403).end();
      let body = '';
      for await (const chunk of req) body += chunk;
      assert.deepEqual(JSON.parse(body), { query: { type: 'Event', limit: 100 } });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ontology: 'PersonalLife', items }));
    } catch {
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { stdout } = await child(process.execPath, [join(scriptDir, 'extract-aux-pipeline-inputs.mjs'), '--no-trigger'], {
      env: { ...env, MDN_PERSONAL_HOME: personalHome, PERSONAL_GATEWAY_URL: 'http://127.0.0.1:' + server.address().port },
      timeout: 90_000,
    });
    assert.equal(requests, 1);
    const report = JSON.parse(stdout);
    assert.equal(report.pipelineTrigger.reason, 'trigger_disabled');
    assert.deepEqual(report.warnings, []);
    assert.equal(report.files.feishu_task_completion_signals, undefined);
    const csv = await readFile(join(env.MDN_PIPELINE_INPUT_DIR, 'schedule_events.csv'), 'utf8');
    for (const { properties } of items) assert.ok(!csv.includes(properties.externalCalendarEventId));
  } finally {
    await new Promise(resolveClose => server.close(resolveClose));
    await rm(personalHome, { recursive: true, force: true });
  }
  const activation = await withIndexWorker(() => child(process.execPath,
    [join(mdnFoundryDir, 'deploy/activate-d1-pipelines.mjs'), '--calendar-only'], { env, timeout: 90_000 }));
  return JSON.parse(activation.stdout);
}

async function verifyCompanyRelease({ gateway, gatewayUrl, capabilities, homeDir, calendarDbPath, candidatesPath,
  emptyCandidatesPath, runWithIndex, withIndexWorker }) {
  const ref = (type, id) => ({ type, id });
  const action = (name, id, input) => gateway.action(name, id, input);
  const read = (type, id) => gateway.svc('read_object', { object: ref(type, id) });
  const follow = async (object, link) => (await gateway.svc('follow_links', { object, link })).map(item => item.ref.id);
  const calendar = async () => JSON.parse(await readFile(calendarDbPath, 'utf8'));
  const writeCalendar = data => writeFile(calendarDbPath, JSON.stringify(data));
  const person = ref('Person', 'person-sonic');
  const org = ref('Organization', 'org-meishe-test');
  const opp = ref('Opportunity', 'opp-meishe-freight');
  await action('RegisterPerson', 'release-person', { id: person.id, name: '测试负责人' });
  await action('RegisterOrganization', 'release-org', { id: org.id, name: '美设国际物流', orgRole: 'prospect', aliases: ['共同别名'] });
  await action('RecordOpportunity', 'release-opp', { id: opp.id, name: '美设国际物流合作', stage: 'qualified', ownerPerson: person, organization: org });
  const project = ref('Project', 'proj-meishe-pilot');
  await action('RegisterProject', 'release-project', {
    id: project.id, name: '合成试点', kind: 'client_delivery', objective: '验收行程项目关系',
    businessOwnerOrg: org, primaryOwnerPerson: person, clientOrganization: org, originOpportunity: opp, dataScope: 'company_internal',
  });
  const commitment = ref('Commitment', 'comm-meishe-sow');
  await action('RecordCommitment', 'release-commitment', {
    project, id: commitment.id, name: '合成承诺', ownerPerson: person, recipientOrg: org,
    dueCondition: '测试完成', criterion: '确认日程关系', scopeEvidence: {
      sourceRef: 'fixture:schedule-release', sourceVersion: 'v1', occurredAt: '2026-11-30T10:00:00+08:00',
    },
  });
  const opts = {
    homeDir, gatewayUrl, token: 'tok-operator', personalHomeDir: join(homeDir, 'unused-personal'),
    checkpointPath: join(homeDir, 'state', 'schedule-sync-checkpoint.json'), calendarId: 'synthetic-primary',
    mode: 'apply', hours: 8, channels: ['wechat'], classifier: 'deepseek', nowIso: '2026-11-30T14:00:00+08:00',
    candidatesFile: candidatesPath, skipCalendarWrite: false,
  };
  await writeFile(candidatesPath, JSON.stringify([{ channel: 'wechat', chatTitle: '合成客户', text: '美设 12月2日 15:00 评审' }]));
  await writeFile(emptyCandidatesPath, '[]');
  const preview = await runWithIndex({ ...opts, mode: 'dry-run' });
  assert.equal(preview.company.items[0].calendarAction, 'would_dispatch_feishu_create_action');
  assert.equal((await gateway.queryAll('ScheduleEvent')).length, 0);
  assert.equal((await calendar()).createCalls.length, 0);

  const created = (await runWithIndex(opts)).company.items[0];
  const schedule = ref('ScheduleEvent', created.scheduleEventId);
  assert.equal(created.calendarAction, 'dispatched_feishu_create_action');
  assert.equal((await calendar()).createCalls.length, 0);
  const queuedReplay = (await runWithIndex(opts)).company.items[0];
  assert.equal(queuedReplay.dispatchId, created.dispatchId);
  assert.equal(await capabilities.effects.runOne(), true);
  assert.equal(await capabilities.effects.runOne(), false);
  const synced = await read(schedule.type, schedule.id);
  assert.equal(synced.properties.externalCalendarId, opts.calendarId);
  assert.equal(synced.properties.calendarSyncState, 'synced');
  const eventId = synced.properties.externalCalendarEventId;
  assert.equal((await runWithIndex(opts)).company.items[0].calendarAction, 'already_synced');
  assert.equal((await calendar()).createCalls.length, 1);
  for (const [end, target, reverse] of [['ownerPerson', person, 'scheduleEvents'],
    ['organization', org, 'scheduleEvents'], ['opportunity', opp, 'scheduleEvents']]) {
    assert.deepEqual(await follow(schedule, end), [target.id]);
    assert.deepEqual(await follow(target, reverse), [schedule.id]);
  }

  assert.deepEqual(await follow(schedule, 'project'), [project.id]);
  assert.deepEqual(await follow(schedule, 'commitment'), [commitment.id]);

  let offset = 0;
  async function ingestScheduled(rows) {
    return withIndexWorker(async () => {
      const tx = await gateway.svc('submit_index', {
        source: 'ScheduleEventSource', stream: 'synthetic-history', offset: ++offset, mode: 'batch',
        observedAt: new Date().toISOString(), rows, deleted: [],
      });
      for (let attempts = 0; attempts < 100; attempts += 1) {
        const receipt = await gateway.svc('index_status', { id: tx.id });
        if (receipt.state === 'applied') return;
        assert.equal(receipt.state, 'pending', JSON.stringify(receipt));
        await delay(30);
      }
      assert.fail('合成日程摄入未完成');
    });
  }
  const startAt = '2026-12-05T10:00:00+08:00';
  const endAt = '2026-12-05T11:00:00+08:00';
  const legacyRow = (id, fields) => ({
    id, name: id, eventKind: 'internal_meeting', status: 'confirmed', startAt, endAt, sourceChannel: 'manual',
    calendarSyncState: 'pending', dataScope: 'company_internal', ownerPersonId: person.id, dedupeKey: id,
    sourceSystem: 'manual', sourceId: id, ...fields,
  });
  const legacyMatched = legacyRow('evt-old-matched', {
    name: '已有日历进度会', externalCalendarProvider: 'feishu_primary', externalCalendarEventId: 'old-calendar-1',
    matchedOrganizationId: org.id,
  });
  const pending = legacyRow('evt-old-pending', { name: '未登记业务例会' });
  await ingestScheduled([legacyMatched, pending]);
  const snapshot = await calendar();
  const event = (eventId, calendarId, summary, start = startAt, end = endAt) => ({
    event_id: eventId, calendar_id: calendarId, summary,
    start_time: { datetime: start }, end_time: { datetime: end },
  });
  snapshot.events.push(event('old-calendar-1', opts.calendarId, legacyMatched.name));
  await writeCalendar(snapshot);
  const backlog = await runWithIndex({ ...opts, classifier: 'rules', candidatesFile: emptyCandidatesPath });
  assert.equal(backlog.company.backlogSyncedCount, 2);
  assert.equal((await read('ScheduleEvent', legacyMatched.id)).properties.externalCalendarId, opts.calendarId);
  assert.deepEqual(await follow(ref('ScheduleEvent', legacyMatched.id), 'organization'), [org.id]);
  assert.equal(await capabilities.effects.runOne(), true);
  assert.equal(await capabilities.effects.runOne(), false);
  assert.equal((await read('ScheduleEvent', pending.id)).properties.calendarSyncState, 'synced');
  assert.equal((await calendar()).createCalls.length, 2, '新建和补登各一次，绑定已存在事件没有外发');

  const rescheduleCandidates = [{ channel: 'wechat', chatTitle: '合成客户', text: '美设改到 12月3日 16:00' }];
  await writeFile(candidatesPath, JSON.stringify(rescheduleCandidates));
  const [reschedule] = (await runWithIndex(opts)).company.mutations;
  assert.equal(reschedule.linkedScheduleEventId, schedule.id);
  const dispatch = await read('ExternalDispatch', reschedule.dispatchId);
  assert.equal(dispatch.properties.status, 'pending_approval');
  assert.equal((await calendar()).updateCalls.length, 0);
  await action('ApproveExternalDispatch', 'release-reschedule-approval', { dispatch: dispatch.ref, expectedRevision: dispatch.revision });
  const approved = await read(dispatch.ref.type, dispatch.ref.id);
  await action('ExecuteApprovedExternalDispatch', 'release-reschedule-dispatch', { dispatch: approved.ref, expectedRevision: approved.revision });
  assert.equal(await capabilities.effects.runOne(), true);
  assert.equal(await capabilities.effects.runOne(), false);
  assert.equal((await calendar()).updateCalls.length, 1);
  assert.equal((await read(schedule.type, schedule.id)).properties.startAt, synced.properties.startAt);

  // 用真实只读提取脚本、CSV 管道以及 Indexer 验证改期和模糊身份场景。
  await action('RegisterOrganization', 'release-shared-alias', {
    id: 'org-shared', name: '第二个组织', orgRole: 'prospect', aliases: ['共同别名'],
  });
  await action('RecordOpportunity', 'release-second-opp', {
    id: 'opp-second', name: '第二个活跃商机', stage: 'qualified', ownerPerson: person, organization: org,
  });
  const current = await calendar();
  const pastStart = new Date(Date.now() - 2 * 86400_000).toISOString();
  const pastEnd = new Date(Date.now() - 2 * 86400_000 + 3600_000).toISOString();
  const futureStart = new Date(Date.now() + 3 * 86400_000).toISOString();
  const futureEnd = new Date(Date.now() + 3 * 86400_000 + 3600_000).toISOString();
  current.events.push(
    event('shared-alias-event', opts.calendarId, '[公司] 共同别名评审', futureStart, futureEnd),
    event('multiple-opps-event', opts.calendarId, '[公司] 美设国际物流新项目', futureStart, futureEnd),
    event('two-calendars-event', 'synthetic-primary', '内部复盘 A', futureStart, futureEnd),
    event('two-calendars-event', 'synthetic-secondary', '内部复盘 B', futureStart, futureEnd),
    event('duplicate-history-event', opts.calendarId, '美设国际物流会议', pastStart, pastEnd),
    event('new-completed-event', opts.calendarId, '美设国际物流完成会议', pastStart, pastEnd),
  );
  await ingestScheduled(['evt-historical-duplicate', 'sched-historical-duplicate'].map(id => legacyRow(id, {
    startAt: pastStart, endAt: pastEnd, eventKind: 'client_meeting', matchedOrganizationId: org.id,
    externalCalendarProvider: 'feishu_primary', externalCalendarEventId: 'duplicate-history-event',
  })));
  const claimedSchedule = legacyRow('evt-copied-calendar-claim', { name: '待同步内部例会' });
  await ingestScheduled([claimedSchedule]);
  const beforeClaims = await read('ScheduleEvent', claimedSchedule.id);
  const claimMarker = `**MDNCompany ID**：\`${claimedSchedule.id}\`\n去重键：\`${claimedSchedule.dedupeKey}\``;
  const claimIds = ['calendar-claim-first', 'calendar-claim-second'];
  for (const [index, id] of claimIds.entries()) {
    current.events.push({
      ...event(id, opts.calendarId, `日历副本 ${index + 1}`, futureStart, futureEnd), description: claimMarker,
    });
  }
  await writeCalendar(current);
  const legacyPipelines = [];
  for (let iteration = 0; iteration < 2; iteration += 1) {
    const result = await extractAndActivateCalendar({ homeDir, gatewayUrl, withIndexWorker });
    assert.deepEqual(result.pipelines.map(item => item.version), ['1.0.1', '1.0.1']);
    assert.ok(result.builds.every(item => item.state === 'succeeded' && item.conservationOk && item.quarantinedRows === 0));
    if (iteration === 0) {
      const definitions = (await gateway.svc('list_pipelines')).items;
      for (const { name, targetDatasource, definition } of definitions.filter(item => item.version === '1.0.1')) {
        const old = await gateway.svc('register_pipeline', { name, version: '1.0.0', targetDatasource, definition });
        await gateway.svc('configure_pipeline_sync_schedule', {
          pipelineId: old.id, intervalSeconds: 3600, mode: 'full', enabled: true, startImmediately: false,
        });
        legacyPipelines.push(old.id);
      }
    }
  }
  const schedulesAfterCutover = (await gateway.svc('list_pipeline_sync_schedules')).items;
  assert.equal(legacyPipelines.length, 2);
  for (const id of legacyPipelines) assert.equal(schedulesAfterCutover.find(item => item.pipelineId === id).enabled, false);
  assert.equal(schedulesAfterCutover.filter(item => item.enabled).length, 2);
  const refreshed = await read(schedule.type, schedule.id);
  assert.equal(refreshed.properties.externalCalendarEventId, eventId);
  assert.equal(Date.parse(refreshed.properties.startAt), Date.parse('2026-12-03T16:00:00+08:00'));
  assert.deepEqual(await follow(schedule, 'organization'), [org.id]);
  const schedules = await gateway.queryAll('ScheduleEvent');
  const forExternalId = id => schedules.filter(item => item.properties.externalCalendarEventId === id);
  assert.equal(forExternalId('feishu_evt_one174').length, 0);
  assert.deepEqual(forExternalId('old-calendar-1').map(item => item.ref.id), [legacyMatched.id]);
  assert.deepEqual(forExternalId('two-calendars-event').map(item => item.properties.externalCalendarId).sort(), ['synthetic-primary', 'synthetic-secondary']);
  const reviews = JSON.parse(await readFile(join(homeDir, 'pipeline-inputs', 'calendar-identity-review.json'), 'utf8'));
  assert.deepEqual(await read('ScheduleEvent', claimedSchedule.id), beforeClaims);
  assert.ok(claimIds.every(id => forExternalId(id).length === 0));
  const duplicateClaim = reviews.issues.find(item => item.reason === 'ambiguous_pending_schedule_claims');
  assert.deepEqual(duplicateClaim?.scheduleIds, [claimedSchedule.id]);
  assert.deepEqual(duplicateClaim?.calendarIdentities.map(([, , id]) => id), claimIds);
  assert.ok(reviews.issues.some(item => item.reason === 'ambiguous_existing_calendar_identity' &&
    item.scheduleIds.includes('evt-historical-duplicate') && item.scheduleIds.includes('sched-historical-duplicate')));
  for (const [externalId, field, reason] of [
    ['shared-alias-event', 'matchedOrganizationId', 'ambiguous_organization'],
    ['multiple-opps-event', 'matchedOpportunityId', 'ambiguous_opportunity'],
  ]) {
    const [row] = forExternalId(externalId);
    assert(row);
    assert.equal(row.properties[field], undefined);
    const review = await gateway.evaluate('InspectSourceLinks', { object: row.ref });
    assert.equal(review.differences.find(item => item.field === field).issue, reason);
  }
  const evidences = await gateway.queryAll('Evidence');
  const [completed] = forExternalId('new-completed-event');
  assert.equal(evidences.filter(item => item.properties.sourceId === completed.ref.id).length, 1);
  assert.equal(evidences.filter(item => item.properties.sourceId?.includes('historical-duplicate')).length, 0);
  assert.equal((await calendar()).createCalls.length, 2);
  assert.equal((await calendar()).updateCalls.length, 1);
  console.log(JSON.stringify({ status: 'PASS', gate: 'company-calendar-release', scheduleId: schedule.id,
    matchedHistoricalId: legacyMatched.id, backedUpId: pending.id, creates: 2, updates: 1,
    identityReviews: reviews.issues, pipelineReplays: 2 }, null, 2));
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
  process.env.MDN_PERSONAL_HOME = personalHomeDir;
  await installStubLarkCli(binDir, calendarDbPath);
  process.env.PATH = `${binDir}:${originalPath}`;
  process.env.FOUNDRY_PIPELINE_INPUT_ROOTS = homeDir;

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
    { resource: ontologyId, permission: 'manage_definition' },
    { resource: ontologyId, permission: 'edit_definition' },
  ]);
  await configureNativeFoundrySecurity(db, ontologyId, {
    memberships: [{ subject: owner, groups: [...ALL_SECURITY_GROUPS], markings: [...ALL_SECURITY_MARKINGS] }],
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
    EIGOS_PIPELINE_INPUT_ROOTS: homeDir,
    EIGOS_PIPELINE_SNAPSHOT_DIR: join(homeDir, 'pipeline-snapshots'),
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

  const gateway = createGatewayClient({ gatewayUrl, token: 'tok-operator' });
  const indexing = new Indexing(db, metadata);
  const automation = new Automation(db, metadata, capabilities.actions);
  await saveFieldAuthorityAutomation(gateway.svc);
  await setConflictPolicy(db, await Access.load(db, publisher), await metadata.active(),
    'ScheduleEvent', 'latest_value', { propertyPolicies: { status: 'user_wins', calendarSyncState: 'user_wins',
      externalCalendarId: 'user_wins', externalCalendarEventId: 'user_wins', externalCalendarProvider: 'user_wins' } });
  async function withIndexWorker(work) {
    const stop = new AbortController();
    const worker = (async () => {
      while (!stop.signal.aborted) {
        const indexed = await indexing.runOne();
        const scanned = await automation.scanObjectRules(true);
        const reconciled = await automation.runOne();
        if (!indexed && !scanned && !reconciled) await delay(20);
      }
    })();
    let result;
    try {
      result = await Promise.race([work(), worker]);
    } finally {
      stop.abort();
      await worker;
    }
    // 索引 applied 时，来源字段可能已可见，负责人等关系仍在各自的自动化队列中。
    // 与 verify-field-authority-links 一致，先停并发消费者，再等扫描和执行同时空闲。
    for (let cycle = 0; cycle < 250; cycle += 1) {
      const scanned = await automation.scanObjectRules(true);
      const ran = await automation.runOne();
      if (!scanned && !ran) return result;
    }
    throw new Error('合成日程的来源关系规则未收敛');
  }
  const runWithIndex = options => withIndexWorker(() => runScheduleSync(options));

  if (process.argv.includes('--company-only')) {
    // runScheduleSync 在无显式个人令牌时会回退到环境变量。公司验收不得连接宿主个人服务。
    delete process.env.PERSONAL_SCHEDULE_SYNC_TOKEN;
    delete process.env.PERSONAL_OPERATOR_TOKEN;
    await verifyCompanyRelease({ gateway, gatewayUrl, capabilities, homeDir, calendarDbPath, candidatesPath,
      emptyCandidatesPath, runWithIndex, withIndexWorker });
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
  // 完整双域验收使用独立的空数据库，发布前须装入该模型指定的行解析组件。
  const parser = personalModel.document.functionTypes.find(fn => fn.apiName === 'ParsePersonalPipelineRow');
  assert.equal(parser?.implementation?.kind, 'component');
  const wasm = await readFile(join(homedir(), '.mdn-components', 'parse-personal-pipeline-row', 'dist', 'parse_personal_pipeline_row.wasm'));
  assert.equal(createHash('sha256').update(wasm).digest('hex'), parser.implementation.sha256, '个人行解析组件与本次发布模型不符');
  const { ComponentFunctions } = await fromEngine('packages/runtime/component-functions.js');
  await new ComponentFunctions(personalDb).upload(wasm, personalPub);
  const personalCapabilities = personalInstallation.assemble(personalDb);
  const personalMetadata = new Metadata(personalDb, personalOntologyId);
  await personalMetadata.publish(personalModel.document, personalCapabilities, await Access.load(personalDb, personalPub));

  const personalOwner = 'sonic-personal';
  // 与 PersonalLife 常驻端使用相同的字段和行权限。仅有业务授权会将回执原件和备注脱敏成 null。
  const { configurePersonalNativeSecurity, defaultPersonalMemberships, personalPropertySecurityGrants } =
    await import('../../personal-foundry/deploy/personal-security.mjs');
  await setGrants(personalDb, personalOwner, [
    ...businessGrants(personalModel), ...personalPropertySecurityGrants(personalOntologyId),
  ]);
  await configurePersonalNativeSecurity(personalDb, personalOntologyId, {
    memberships: defaultPersonalMemberships({ owner: personalOwner }).filter(row => row.subject === personalOwner),
  });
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
    dueCondition: `${dueDay.label}前完成方案评审`,
    criterion: '完成货代行业 PDF/HTML 专题介绍并经美设国际物流确认',
    dueAt: dueDay.at('18:00'),
    scopeEvidence: {
      sourceRef: 'wechat:meishe-franziska-feedback',
      sourceVersion: 'v1',
      occurredAt: today.at('10:00'),
    },
  });

  // Prepare multi-channel synthetic candidates
  const syntheticCandidates = [
    {
      channel: 'wechat',
      chatTitle: 'Franziska（美设国际物流）',
      sender: 'Franziska',
      chatKind: '单聊',
      occurredAt: today.at('13:00'),
      text: `确认${reviewDay.weekday} ${reviewDay.label} 15:00 飞书线上评审美设国际物流货代专题 PDF/HTML 方案，请准时参加。`,
    },
    {
      channel: 'sms',
      chatTitle: '短信 大众点评',
      sender: '10690001',
      chatKind: '短信',
      occurredAt: today.at('12:30'),
      text: `【大众点评】您已成功预订兰心餐厅（进贤路店）${movedDay.label} 19:00 2人桌位，请准时到店。`,
    },
    {
      channel: 'wechat',
      chatTitle: '老朋友阿凯',
      sender: '阿凯',
      chatKind: '单聊',
      occurredAt: today.at('12:00'),
      text: '改天约饭啊，哪天有空聊聊，最近有个客户要聊聊看情况。',
    },
    {
      channel: 'sms',
      chatTitle: '短信 银行',
      sender: '95555',
      chatKind: '短信',
      occurredAt: today.at('11:30'),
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
  const dryRun = await runWithIndex({
    ...baseSyncOpts,
    mode: 'dry-run',
    hours: 8,
    channels: ['wechat', 'sms'],
    classifier: 'deepseek',
    nowIso: today.at('14:00'),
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
  const applyRun1 = await runWithIndex({
    ...baseSyncOpts,
    mode: 'apply',
    hours: 8,
    channels: ['wechat', 'sms'],
    classifier: 'deepseek',
    nowIso: today.at('14:00'),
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
  const privateEvents = async () => {
    const response = await personalApiCall('/ontology/functions', {
      function: 'ListEvents', input: { includeCancelled: true },
    });
    assert.equal(response.status, 200);
    return response.data.items;
  };
  const queuedCreate = (await privateEvents()).find(e => e.id === applyRun1.personal.items[0].personalScheduleId);
  assert.equal(queuedCreate?.calendarSyncState, 'pending');
  assert.equal(queuedCreate.externalCalendarEventId ?? null, null);
  async function verifyQueuedSource(dispatchId, source, operation) {
    const query = async input => {
      const page = await personalApiCall('/ontology/query', { query: { ...input, limit: 2 } });
      assert.equal(page.status, 200, `个人来源核验 ${input.type} HTTP ${page.status}`);
      assert.equal(page.data.nextCursor ?? null, null);
      return page.data.items;
    };
    const rows = await query({ type: 'ExternalSyncRecord', where: { id: dispatchId } });
    assert.equal(rows.length, 1);
    const { properties, ref } = rows[0];
    assert.equal(properties.operation, operation);
    assert.equal(properties.connector, 'feishu_calendar');
    assert.equal(properties.governanceTier, 'tier1_auto');
    assert.equal(properties.status, 'queued');
    assert.equal(typeof properties.payloadJson, 'string', '私人回执原文不可见时禁止继续');
    const payload = JSON.parse(properties.payloadJson);
    assert.equal(payload._personalPlan, undefined);
    assert.equal(payload._personalSources.length, 1);
    assert.equal(payload._personalSources[0].id, source.id);
    assert.equal(payload._personalSources[0].revision, source.revision);
    const linked = await query({ type: 'Event', from: { object: ref, link: 'event' } });
    assert.equal(linked.length, 1);
    assert.equal(linked[0].ref.id, source.id);
    assert.equal(linked[0].revision, source.revision);
    assert.equal((await query({ type: 'Task', from: { object: ref, link: 'task' } })).length, 0);
  }
  await verifyQueuedSource(applyRun1.personal.items[0].dispatchId, queuedCreate, 'calendar_create');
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

  // 旧写入口必须缺失，新的观察 Action 无法创建缺失的 ScheduleEvent。
  assert.equal(model.actions.has('RecordCompanyScheduleEvent'), false);
  assert.equal(model.actions.has('MarkScheduleEventSynced'), false);
  const missingSchedule = await apiCall('/ontology/actions', {
    action: 'RecordScheduleObservation',
    requestId: 'g10-no-record-through-observation',
    input: { scheduleEvent: { type: 'ScheduleEvent', id: 'missing' }, expectedRevision: 1 },
  });
  assert(missingSchedule.status >= 400);

  const rejectCompanyInPersonal = await personalApiCall('/ontology/actions', {
    action: 'ScheduleEvent',
    requestId: 'g10-reject-company-in-personal',
    input: {
      dedupeKey: 'bad-company-1',
      title: '[公司] 客户商务评审',
      eventKind: 'personal_activity',
      window: {
        startAt: backlogDay.at('09:00'),
        endAt: backlogDay.at('10:00'),
        timezone: 'Asia/Shanghai',
      },
      sourceChannel: 'wechat',
    },
  });
  assert(rejectCompanyInPersonal.status >= 400, `PersonalLife 引擎必须拒绝 [公司] 行程入账，实际 ${rejectCompanyInPersonal.status}`);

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
  const applyRun2 = await runWithIndex({
    ...baseSyncOpts,
    mode: 'apply',
    hours: 8,
    channels: ['wechat', 'sms'],
    classifier: 'deepseek',
    nowIso: today.at('14:05'),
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
  // 保留标题、窗口和隔离键，单独替换 PersonalLife ID 不得确认同一活动。
  const bookingSnapshot = async () => (await privateEvents()).find(e => e.id === queuedCreate.id);
  const originalBooking = await bookingSnapshot();
  const forgedCalendar = structuredClone(calAfterApply2);
  const forged = forgedCalendar.events.find(e => e.event_id === privCalCall.eventId);
  forged.description = forged.description.replace(queuedCreate.id, 'evt-wrong');
  assert.notEqual(forged.description, privCalCall.description);
  await writeFile(calendarDbPath, JSON.stringify(forgedCalendar));
  const forgedRun = await runWithIndex({ ...baseSyncOpts, mode: 'apply', hours: 8,
    channels: ['wechat', 'sms'], classifier: 'deepseek', nowIso: today.at('14:06'), candidatesFile: candidatesPath });
  assert.equal(forgedRun.personal.items[0].calendarAction, 'pending_review');
  assert.equal((await bookingSnapshot()).revision, originalBooking.revision);
  assert.equal(await drainAllEffects(), 0);
  assert.deepEqual(JSON.parse(await readFile(calendarDbPath, 'utf8')), forgedCalendar);
  await writeFile(calendarDbPath, JSON.stringify(calAfterApply2));
  verifiedCases.push('10.4-idempotent-rerun-zero-duplicates');

  // =========================================================================
  // 10.5 BACKLOG SYNC + OPERATOR LIFECYCLE + PA LEAST-PRIVILEGE 403 ENFORCEMENT
  // =========================================================================
  let scheduleOffset = 0;
  const sourceSchedule = async (id, fields) => {
    const receipt = await gateway.svc('submit_index', {
      source: 'ScheduleEventSource', stream: 'fixture-schedule-history', offset: ++scheduleOffset, mode: 'batch',
      observedAt: new Date().toISOString(), deleted: [],
      rows: [{
        id, name: fields.name, eventKind: 'internal_meeting', status: 'confirmed',
        startAt: backlogDay.at('10:00'), endAt: backlogDay.at('11:00'), sourceChannel: 'manual',
        dataScope: 'company_internal', calendarSyncState: 'pending', dedupeKey: id,
        ownerPersonId: 'person-sonic', sourceSystem: 'manual', sourceId: id, ...fields,
      }],
    });
    assert.equal(await indexing.runOne(), true);
    assert.equal((await gateway.svc('index_status', { id: receipt.id })).state, 'applied');
    return id;
  };
  const manualPending = await sourceSchedule('evt-manual-backlog', { name: 'Operation Front 周度经营例会' });
  const matchedId = await sourceSchedule('evt-historical-match', {
    name: '已存在公司进度会', startAt: dueDay.at('10:00'), endAt: dueDay.at('11:00'),
    externalCalendarEventId: 'feishu-historical-0', externalCalendarProvider: 'feishu_primary',
  });
  const calendarFixture = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  calendarFixture.events.push({
    event_id: 'feishu-historical-0', calendar_id: 'primary', summary: '[公司] 已存在公司进度会',
    start_time: { datetime: dueDay.at('10:00') }, end_time: { datetime: dueDay.at('11:00') },
  });
  await writeFile(calendarDbPath, JSON.stringify(calendarFixture));

  const backlogRun = await runWithIndex({
    ...baseSyncOpts,
    mode: 'apply',
    hours: 8,
    channels: ['wechat'],
    classifier: 'rules',
    nowIso: today.at('14:10'),
    candidatesFile: emptyCandidatesPath,
  });
  assert.equal(backlogRun.company.backlogSyncedCount, 2, '应分别补登和绑定已有日程');
  const bound = await gateway.svc('read_object', { object: { type: 'ScheduleEvent', id: matchedId } });
  assert.equal(bound.properties.externalCalendarId, 'primary');
  assert.equal(bound.properties.calendarSyncState, 'synced');
  assert.deepEqual((await gateway.svc('follow_links', { object: bound.ref, link: 'ownerPerson' })).map(item => item.ref.id), ['person-sonic']);
  assert.equal(await drainAllEffects(), 1, '应通过 Effect 执行 1 条 backlog 日历创建');
  const calAfterBacklog = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  assert.equal(calAfterBacklog.createCalls.length, 3);
  assert(calAfterBacklog.createCalls[2].summary === '[公司] Operation Front 周度经营例会');

  // Operator completes event (synced -> completed -> 200), then terminal mutation MUST be rejected
  const listBeforeComplete = await apiCall('/ontology/functions', {
    function: 'ListUpcomingCompanySchedules',
    input: {},
  });
  const backlogEvt = listBeforeComplete.data.items.find(i => i.id === manualPending);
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
        action: 'RecordScheduleObservation',
        requestId: `g10-deny-rec-${role}`,
        input: { scheduleEvent: compEvt.ref, expectedRevision: compEvt.revision },
      },
      tok,
    );
    assert.equal(denyRec.status, 403, `${role} 调用 RecordScheduleObservation 必须返回 403`);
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
          occurredAt: today.at('10:09'),
          text: `[${today.date.slice(5)} 10:08] 对方: 还是不在上海比了\n[${today.date.slice(5)} 10:09] 我: 不在上海打了 好像内部的问题。反正这场比赛取消了 估计是没人来`,
        },
        {
          channel: 'wechat',
          chatTitle: 'Franziska（美设国际物流）',
          sender: 'Franziska',
          chatKind: '单聊',
          occurredAt: today.at('14:20'),
          text: `美设货代方案评审改到 ${movedDay.label} 16:00 飞书线上开会，谢谢！`,
        },
      ],
      null,
      2,
    ),
  );

  // 相同标题和时间不能建立私人绑定。在隔离个人域补上真实来源后，才允许测试取消。
  const oneOnly = join(fixture, 'one-only.json');
  await writeFile(oneOnly, JSON.stringify(JSON.parse(await readFile(mutationCandidatesPath, 'utf8')).slice(0, 1)));
  const oneOpts = { ...baseSyncOpts, mode: 'apply', hours: 8, channels: ['wechat'], classifier: 'deepseek',
    nowIso: today.at('14:30'), candidatesFile: oneOnly };
  const detached = await runWithIndex(oneOpts);
  assert.equal(detached.personal.mutations[0].calendarAction, 'pending_review');
  assert.equal((await privateEvents()).some(e => e.externalCalendarEventId === 'feishu_evt_one174'), false);
  assert.equal(await drainAllEffects(), 0);
  const oneRecord = await personalApiCall('/ontology/actions', {
    action: 'ScheduleEvent', requestId: 'g10-one-owner',
    input: {
      dedupeKey: 'g10-one', title: 'ONE 174 上海（ONE 冠军赛）', eventKind: 'personal_activity',
      window: { startAt: scenarioDay(12).at('09:00'), endAt: scenarioDay(13).at('09:00'), timezone: 'Asia/Shanghai' },
      accessScope: 'PRIVATE', sourceChannel: 'wechat', status: 'confirmed', calendarProvider: 'feishu_primary',
      externalCalendarEventId: 'feishu_evt_one174', calendarSyncState: 'synced',
    },
  });
  assert.equal(oneRecord.status, 200, JSON.stringify(oneRecord.data));
  const oneOwner = (await privateEvents()).find(e => e.externalCalendarEventId === 'feishu_evt_one174');
  const oneCalendar = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  const oneTarget = oneCalendar.events.find(e => e.event_id === 'feishu_evt_one174');
  Object.assign(oneTarget, {
    organizer_calendar_id: 'primary', status: 'confirmed', attendees: [], visibility: 'private',
    summary: '[私人] ' + oneOwner.title,
    description: '**类型**：私人行程（独立个人本体 PersonalLife 物理隔离）\n**PersonalLife ID**：`' + oneOwner.id +
      '`\n\n---\n*来源渠道：wechat｜个人隔离键：`g10-one`*',
  });
  for (const change of [{ organizer_calendar_id: 'invitation' }, { attendees: [{ id: 'guest' }] },
    { recurrence: 'FREQ=DAILY' }, { description: oneTarget.description + '改动' }]) {
    const changed = structuredClone(oneCalendar);
    Object.assign(changed.events.find(e => e.event_id === oneTarget.event_id), change);
    await writeFile(calendarDbPath, JSON.stringify(changed));
    const skipped = await runWithIndex(oneOpts);
    assert.equal(skipped.personal.mutations[0].calendarAction, 'pending_review');
    assert.equal((await privateEvents()).find(e => e.id === oneOwner.id).revision, oneOwner.revision);
    assert.equal(await drainAllEffects(), 0);
    assert.equal(JSON.parse(await readFile(calendarDbPath, 'utf8')).deleteCalls.length, 0);
  }
  await writeFile(calendarDbPath, JSON.stringify(oneCalendar));

  const mutRun = await runWithIndex({
    ...baseSyncOpts,
    mode: 'apply',
    hours: 8,
    channels: ['wechat'],
    classifier: 'deepseek',
    nowIso: today.at('14:30'),
    candidatesFile: mutationCandidatesPath,
  });

  assert.equal(mutRun.personal.mutationsCount, 1, '应识别并派发 1 条私人行程取消 Action（ONE 174）');
  assert.equal(mutRun.personal.mutations[0].operation, 'cancel');
  assert.equal(mutRun.personal.mutations[0].calendarAction, 'dispatched_personal_feishu_delete_action');
  const pendingDelete = (await privateEvents()).find(e => e.externalCalendarEventId === 'feishu_evt_one174');
  await verifyQueuedSource(mutRun.personal.mutations[0].dispatchId, pendingDelete, 'calendar_delete');
  assert.equal(pendingDelete?.status, 'cancelled');
  assert.equal(pendingDelete.calendarSyncState, 'pending', '尚未收到飞书回执时不可标为已删除');
  assert.equal(Date.parse(pendingDelete.endAt) - Date.parse(pendingDelete.startAt), 86400_000,
    '沿用原始飞书窗口，不得臆造一小时');
  assert.equal(mutRun.company.mutationsCount, 1, '应识别并派发 1 条公司行程改期 Action（美设国际物流）');
  assert.equal(mutRun.company.mutations[0].operation, 'reschedule');
  assert.equal(mutRun.company.mutations[0].calendarAction, 'dispatched_calendar_reschedule');
  assert.equal(mutRun.company.mutations[0].ontologyAction, 'requested_calendar_reschedule');
  const reschedule = { type: 'ExternalDispatch', id: mutRun.company.mutations[0].dispatchId };
  const requested = await gateway.svc('read_object', { object: reschedule });
  assert.equal(requested.properties.status, 'pending_approval');
  assert.equal(JSON.parse(await readFile(calendarDbPath, 'utf8')).updateCalls.length, 0);
  await seedAction('ApproveExternalDispatch', 'g10-approve-reschedule', { dispatch: reschedule, expectedRevision: requested.revision });
  const approved = await gateway.svc('read_object', { object: reschedule });
  await seedAction('ExecuteApprovedExternalDispatch', 'g10-execute-reschedule', { dispatch: reschedule, expectedRevision: approved.revision });

  // Drain BOTH Effects queues -> executes ONE 174 delete via PersonalLife + Meishe update via MDNCompany!
  const drainedMut = await drainAllEffects();
  assert.equal(drainedMut, 2, '变更阶段应执行 1 条公司改期 Effect + 1 条私人取消 Effect');

  const calAfterMut = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  assert.equal(calAfterMut.deleteCalls.length, 1);
  assert.equal(calAfterMut.deleteCalls[0].eventId, 'feishu_evt_one174');
  assert(!calAfterMut.events.some(e => e.event_id === 'feishu_evt_one174'), 'ONE 174 必须已通过 PersonalLife Effect 从飞书日历删除');
  assert.equal(calAfterMut.updateCalls.length, 1);
  assert.equal(calAfterMut.updateCalls[0].start, movedDay.at('16:00'));

  // Hard privacy check: ONE 174 cancellation MUST stay strictly in PersonalLife, NEVER in MDNCompany PG!
  const pipelineReport = await extractAndActivateCalendar({ homeDir, gatewayUrl, withIndexWorker, bookingId: privCalCall.eventId });
  assert.deepEqual(pipelineReport.pipelines.map(item => item.version), ['1.0.1', '1.0.1']);
  assert.ok(pipelineReport.builds.every(item => item.state === 'succeeded' && item.conservationOk));
  const pgAfterMut = await apiCall('/ontology/query', { query: { type: 'ScheduleEvent' } });
  const pgAfterMutJson = JSON.stringify(pgAfterMut.data.items);
  assert(!pgAfterMutJson.includes('ONE 174'), 'ONE 174 私人取消记录严禁进入 MDNCompany PostgreSQL');
  // 改期摄入后名称来自飞书的带标识标题，身份以原日程和提供方目标为准。
  const rescheduled = pgAfterMut.data.items.filter(i => i.properties.externalCalendarEventId === compEvt.externalCalendarEventId);
  assert.equal(rescheduled.length, 1);
  const [rescheduledMeishe] = rescheduled;
  assert.equal(rescheduledMeishe.ref.id, compEvt.id, '改期之后读回同一公司日程');
  assert.equal(rescheduledMeishe.properties.externalCalendarProvider, 'feishu_primary');
  assert.equal(rescheduledMeishe.properties.externalCalendarId, 'primary');
  assert.equal(calAfterMut.updateCalls[0].summary, '[公司] 美设国际物流货代方案评审');
  assert.equal(rescheduledMeishe.properties.name, calAfterMut.updateCalls[0].summary);
  assert.equal(
    Date.parse(rescheduledMeishe.properties.startAt),
    Date.parse(movedDay.at('16:00')),
    '美设国际物流公司行程在本体中的开始时间必须已同步更新',
  );

  const personalAfterMut = await personalApiCall('/ontology/functions', {
    function: 'ListEvents',
    input: { includeCancelled: true },
  });
  const cancelledOne = personalAfterMut.data.items.find(e => e.externalCalendarEventId === 'feishu_evt_one174');
  assert(cancelledOne && cancelledOne.status === 'cancelled', 'PersonalLife 中应记录 ONE 174 已取消状态');
  assert.equal(cancelledOne.calendarSyncState, 'cancelled');
  verifiedCases.push('10.6-llm-native-action-effect-cancel-private-and-reschedule-company');

  // 真实双域动作和队列，提供端只有临时的模拟飞书。
  const movedBookingPath = join(fixture, 'private-reschedule.json');
  await writeFile(movedBookingPath, JSON.stringify([{
    channel: 'wechat', occurredAt: today.at('15:00'), text: '私人晚餐改期', sender: '我', chatKind: '单聊',
  }]));
  const moveOptions = {
    ...baseSyncOpts, mode: 'apply', hours: 8, channels: ['wechat'], classifier: 'deepseek',
    nowIso: today.at('15:01'), candidatesFile: movedBookingPath,
  };
  // 同一事件被同时判到两个域时，任一域都不应产生写入，更不能在公司待审批单中留下私人内容。
  const crossDomain = join(fixture, 'private-cross-domain.json');
  await writeFile(crossDomain, JSON.stringify([{
    channel: 'wechat', occurredAt: today.at('15:00'), text: '私人晚餐改期，两个域', sender: '我', chatKind: '单聊',
  }]));
  const companyDispatches = async () => {
    const result = await apiCall('/ontology/query', { query: { type: 'ExternalDispatch', limit: 100 } });
    assert.equal(result.status, 200);
    assert.equal(result.data.nextCursor ?? null, null);
    return result.data.items.sort((a, b) => a.ref.id.localeCompare(b.ref.id));
  };
  const dispatchesBefore = await companyDispatches();
  const mixed = await runWithIndex({ ...moveOptions, candidatesFile: crossDomain });
  assert.equal(mixed.company.mutationsCount, 0);
  assert.equal(mixed.personal.mutationsCount, 0);
  assert.equal(mixed.ignoredCount, 2);
  assert.equal((await bookingSnapshot()).revision, originalBooking.revision);
  assert.equal(await drainAllEffects(), 0);
  const dispatchesAfter = await companyDispatches();
  assert.deepEqual(dispatchesAfter, dispatchesBefore);
  assert.doesNotMatch(JSON.stringify([mixed.company, dispatchesAfter]), /兰心餐厅|模型中的候选简称|私人晚餐/);
  assert.deepEqual(JSON.parse(await readFile(calendarDbPath, 'utf8')), calAfterMut);
  const conflictingPath = join(fixture, 'private-conflicting-reschedule.json');
  await writeFile(conflictingPath, JSON.stringify([{
    channel: 'wechat', occurredAt: today.at('15:00'), text: '私人晚餐改期，两个时间', sender: '我', chatKind: '单聊',
  }]));
  const conflicts = await runWithIndex({ ...moveOptions, candidatesFile: conflictingPath });
  assert.deepEqual(conflicts.personal.mutations.map(m => m.calendarAction), ['pending_review', 'pending_review']);
  assert.equal((await bookingSnapshot()).revision, originalBooking.revision);
  assert.equal(await drainAllEffects(), 0);
  const move = await runWithIndex(moveOptions);
  const mutation = move.personal.mutations[0];
  assert.equal(mutation.calendarAction, 'dispatched_personal_feishu_update_action');
  assert.equal(mutation.linkedPersonalScheduleId, queuedCreate.id);
  const pendingUpdate = await bookingSnapshot();
  await verifyQueuedSource(mutation.dispatchId, pendingUpdate, 'calendar_update');
  assert.equal(pendingUpdate.calendarSyncState, 'pending');
  assert.equal(pendingUpdate.title, '兰心餐厅晚宴订座');
  assert.equal(pendingUpdate.window.startAt, dueDay.at('19:30'));
  assert.equal(JSON.parse(await readFile(calendarDbPath, 'utf8')).updateCalls.length, 1);
  assert.equal(await drainAllEffects(), 1);
  const updated = await bookingSnapshot();
  assert.equal(updated.calendarSyncState, 'synced');
  assert.equal(updated.externalCalendarEventId, privCalCall.eventId);
  const finalCalendar = JSON.parse(await readFile(calendarDbPath, 'utf8'));
  assert.equal(finalCalendar.updateCalls.length, 2);
  const sent = finalCalendar.updateCalls[1];
  assert.equal(sent.calendarId, 'primary');
  assert.equal(sent.eventId, privCalCall.eventId);
  assert.equal(sent.summary, '[私人] 兰心餐厅晚宴订座');
  assert.equal(sent.start, dueDay.at('19:30'));
  assert.equal(sent.end, dueDay.at('21:00'));
  assert.ok(sent.description.includes(queuedCreate.id) && sent.description.includes(updated.notes) &&
    !sent.description.includes('未落账的候选说明'));
  const repeated = await runWithIndex(moveOptions);
  assert.equal(repeated.personal.mutations[0].calendarAction, 'already_synced');
  assert.equal(await drainAllEffects(), 0);
  const unchanged = await bookingSnapshot();
  const byId = rows => [...rows].sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(byId(unchanged.externalSyncs), byId(updated.externalSyncs));
  for (const key of ['revision', 'notes', 'rescheduleCount']) {
    assert.deepEqual(unchanged[key], updated[key], '已达成的改期不得改变 ' + key);
  }
  assert.deepEqual(JSON.parse(await readFile(calendarDbPath, 'utf8')), finalCalendar);
  const companyAfterUpdate = await apiCall('/ontology/query', { query: { type: 'ScheduleEvent' } });
  assert.equal(companyAfterUpdate.status, 200);
  assert.doesNotMatch(JSON.stringify(companyAfterUpdate.data.items), /兰心餐厅|私人晚餐|模型中的候选简称/);
  verifiedCases.push('10.7-private-reschedule-readback-event-revision-and-provider-receipt');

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
        feishuCalendarUpdateCalls: finalCalendar.updateCalls.length,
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
