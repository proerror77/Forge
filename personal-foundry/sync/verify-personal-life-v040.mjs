import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runPersonalLifeSync } from './sync-personal-life.mjs';
import { runLifeAutomation } from './run-life-automation.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const personalFoundryDir = resolve(scriptDir, '..');
const engineDirectory = process.argv[2] ? resolve(process.argv[2]) : null;
if (!engineDirectory) {
  throw new Error('用法: node personal-foundry/sync/verify-personal-life-v040.mjs <FOUNDRY_DIST_ENGINE_DIR>');
}

const fromEngine = relPath => import(pathToFileURL(resolve(engineDirectory, relPath)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async pkg => import(pathToFileURL(engineRequire.resolve(pkg)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Access, businessGrants, setGrants },
  { Objects },
  { createHostApp },
  { readConfig },
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('packages/runtime/objects.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  importEngineDep('pg'),
]);

const pg = pgModule.default;

async function ensurePostgres() {
  let url = process.env.MDN_TEST_DATABASE_URL;
  let containerId = null;
  if (!url) {
    containerId = 'mdn-gate12-plife4-' + randomUUID().slice(0, 12);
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

async function startDeepSeekPersonalStub() {
  let calls = 0;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      calls += 1;
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const extracted = {
          selfProfile: {
            tags: ['泰拳', '养狗', '露营'],
            preferences: '饮酒上限不超3杯；养狗与泰拳露营爱好者',
            lifestyle: {
              personalRules: '饮酒上限不超3杯，超过需同行朋友拦住',
              petCare: '狗狗每日喂护心片两片与软骨素等四种保健品，常去前滩樱花草坪遛狗',
              spotPrefs: '偏好可带狗且可抽烟的露台酒吧与前滩泰国菜',
              hobbies: '泰拳/MMA训练、露营、滑雪、潜水',
            },
          },
          circles: [
            { key: 'dog-walk', name: '旺旺旺旺旺', category: 'dog_walking', chatRef: '43808455498@chatroom', description: '前滩日常遛狗社群', activeStatus: 'active' },
            { key: 'muay-thai', name: 'SomWang颂望泰拳family', category: 'muay_thai_fitness', chatRef: '17719966363@chatroom', description: '泰拳训练与约练社群', activeStatus: 'active' },
            { key: 'fake-tag-circle', name: '泰拳搭子', category: 'muay_thai_fitness', description: '应被过滤的伪圈子标签', activeStatus: 'active' },
          ],
          contacts: [
            {
              key: 'mz',
              name: 'MZ',
              relationship: 'partner',
              tags: ['家人伴侣', '正骨', '养狗'],
              aliases: ['MZ'],
              wechatHandle: 'a30283184',
              interactionSummary: '约正骨、讨论狂犬疫苗与狗证、ONE 174 取消',
              preferences: '常一起看比赛与遛狗',
              lifestyle: { hobbies: '看格斗比赛、正骨放松、遛狗' },
              lastContactedAt: '2026-11-30T14:00:00+08:00',
              circleMemberships: [{ circleKey: 'dog-walk', role: 'member', note: '一起在群里约遛狗' }],
            },
            {
              key: 'nic',
              name: 'Nic.Nie',
              relationship: 'close_friend',
              tags: ['泰拳', '餐厅推荐'],
              aliases: ['Nic'],
              wechatHandle: 'xiaoweicnic',
              interactionSummary: '聊 ONE 赛事与推荐长宁餐厅',
              preferences: '爱找上海宝藏小店',
              lastContactedAt: '2026-11-30T12:15:00+08:00',
              circleMemberships: [{ circleKey: 'muay-thai', role: 'organizer', note: '常牵头约泰拳' }],
            },
            {
              key: 'jessc',
              name: 'JessC',
              relationship: 'hobby_buddy',
              tags: ['泰拳'],
              aliases: [],
              wechatHandle: 'jessc_wx',
              interactionSummary: '通过 Nic 认识的泰拳约练伙伴',
              lastContactedAt: '2026-11-29T18:00:00+08:00',
              circleMemberships: [{ circleKey: 'muay-thai', role: 'member' }],
            },
            {
              key: 'emoji-noise',
              name: '🙈',
              relationship: 'acquaintance',
              interactionSummary: '应被匿名纯表情规则过滤',
            },
          ],
          connections: [
            { fromKey: 'self-sonic', toKey: 'mz', relationType: 'partner', context: '伴侣，共同养狗与规划生活行程' },
            { fromKey: 'nic', toKey: 'jessc', relationType: 'introduced_by', context: 'Nic 在 SomWang 泰拳群引荐认识 JessC' },
            { fromKey: 'mz', toKey: 'nic', relationType: 'friend', context: '一起参加南京西路朋友聚会' },
          ],
          schedules: [
            {
              key: 'party-1121',
              name: '朋友聚会（南京西路 984 号 401）',
              eventKind: 'personal_activity',
              startAt: '2026-11-30T15:12:00+08:00',
              location: '静安区南京西路 984 号 401 室',
              venue: {
                placeName: '南京西路 984 号露台聚会点',
                area: '静安区',
                address: '南京西路 984 号 4 楼 401 室（972 弄黑色铁门进）',
                dogFriendly: true,
                smokingAllowed: true,
                venueNotes: '备冷切肉零食',
              },
              notes: '多人聚会，黑色铁门进',
              externalCalendarEventId: 'evt_upcoming_12min',
              status: 'synced',
              participants: [
                { contactKey: 'mz', role: 'companion' },
                { contactKey: 'nic', role: 'host' },
                { contactKey: 'jessc', role: 'companion' },
              ],
              circleKey: 'muay-thai',
            },
            {
              key: 'one-174-cal',
              name: 'ONE 174 上海（ONE 冠军赛）',
              eventKind: 'personal_booking',
              startAt: '2026-10-12T19:00:00+08:00',
              location: '上海体育馆',
              status: 'confirmed',
              participants: [{ contactKey: 'mz', role: 'companion' }],
            },
            {
              key: 'one-174-cancel',
              name: 'ONE 174 上海站观赛',
              eventKind: 'personal_booking',
              startAt: '2026-10-12T19:00:00+08:00',
              location: '上海体育馆',
              notes: '赛事官方宣布取消',
              status: 'cancelled',
              participants: [{ contactKey: 'nic', role: 'companion' }],
            },
            {
              key: 'concert-dec',
              name: '任贤齐演唱会',
              eventKind: 'personal_booking',
              startAt: '2026-12-15T19:30:00+08:00',
              location: '上海梅赛德斯奔驰文化中心',
              venue: { placeName: '梅赛德斯-奔驰文化中心', area: '世博前滩' },
              notes: '黄牛票加价观察中',
              status: 'confirmed',
              participants: [{ contactKey: 'mz', role: 'companion' }],
            },
            {
              key: 'bad-company-leak',
              name: '[公司] 美设国际物流方案评审',
              eventKind: 'personal_activity',
              startAt: '2026-12-02T15:00:00+08:00',
              notes: '应被硬过滤拒绝',
            },
          ],
          tasks: [
            {
              key: 'dog-license',
              name: '带狗做检疫并续办狗证',
              dueAt: '2026-12-10T18:00:00+08:00',
              contactKeys: ['mz'],
            },
            {
              key: 'concert-ticket',
              name: '确认任贤齐演唱会门票渠道',
              dueAt: '2026-12-10T18:00:00+08:00',
              contactKeys: ['mz'],
              scheduleKey: 'concert-dec',
            },
            {
              key: 'daily-habit-skip',
              name: '每天给狗喂四种保健品',
              notes: '日常习惯，不应进入一次性待办',
            },
            {
              key: 'one174-ticket-skip',
              name: '购买 ONE 174 上海站门票',
              scheduleKey: 'one-174-cancel',
            },
          ],
        };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: `chatcmpl-g12v4-${calls}`,
          object: 'chat.completion',
          model: 'deepseek-flash',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(extracted) } }],
        }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, getCalls: () => calls };
}

async function installStubLarkCli(binDir, logPath, upcomingStartIso) {
  await mkdir(binDir, { recursive: true });
  await writeFile(logPath, JSON.stringify({ imCalls: [], agendaCalls: 0 }, null, 2));
  const larkPath = join(binDir, 'lark-cli');
  const script = `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const logPath = ${JSON.stringify(logPath)};
const upcomingStart = ${JSON.stringify(upcomingStartIso)};
const args = process.argv.slice(2);
const db = JSON.parse(readFileSync(logPath, 'utf8'));

if (args[0] === 'calendar' && args[1] === '+agenda') {
  db.agendaCalls += 1;
  writeFileSync(logPath, JSON.stringify(db, null, 2));
  console.log(JSON.stringify({
    ok: true,
    data: [{
      event_id: 'evt_upcoming_12min',
      summary: '[私人] 朋友聚会（南京西路 984 号 401）',
      description: '南京西路聚会',
      start_time: { datetime: upcomingStart },
      end_time: { datetime: upcomingStart },
      location: { name: '静安区南京西路 984 号' },
    }],
  }));
  process.exit(0);
}
if (args[0] === 'task' && args[1] === '+get-my-tasks') {
  console.log(JSON.stringify({ ok: true, data: { items: [{ guid: 't1', summary: '续办狗证', due_at: '2026-12-10T18:00:00+08:00' }] } }));
  process.exit(0);
}
if (args[0] === 'im' && args[1] === '+messages-send') {
  db.imCalls.push(args);
  writeFileSync(logPath, JSON.stringify(db, null, 2));
  console.log(JSON.stringify({ ok: true, data: { message_id: 'fim_self_' + db.imCalls.length } }));
  process.exit(0);
}
console.error('Unexpected stub lark-cli args:', args.join(' '));
process.exit(1);
`;
  await writeFile(larkPath, script, { encoding: 'utf8', mode: 0o755 });
  await chmod(larkPath, 0o755);
}

const fixture = await mkdtemp(join(tmpdir(), 'mdn-gate12-plife4-'));
const originalPath = process.env.PATH ?? '';
const savedEnv = {
  MDN_AIP_BASE_URL: process.env.MDN_AIP_BASE_URL,
  MDN_AIP_API_KEY: process.env.MDN_AIP_API_KEY,
  PERSONAL_EFFECT_CALLBACK_URL: process.env.PERSONAL_EFFECT_CALLBACK_URL,
  PERSONAL_EFFECT_CALLBACK_TOKEN: process.env.PERSONAL_EFFECT_CALLBACK_TOKEN,
};

let db;
let server;
let deepSeekStub;
let containerId;

try {
  const pgInfo = await ensurePostgres();
  containerId = pgInfo.containerId;
  const databaseUrl = pgInfo.url;

  const pkgDir = join(fixture, 'pkg');
  const personalHomeDir = join(fixture, 'personal-home');
  const companyHomeDir = join(fixture, 'company-home');
  const binDir = join(fixture, 'bin');
  const larkLogPath = join(fixture, 'lark-calls.json');
  await mkdir(personalHomeDir, { recursive: true, mode: 0o700 });
  await mkdir(companyHomeDir, { recursive: true, mode: 0o700 });

  const nowIso = '2026-11-30T15:00:00+08:00';
  const upcomingIso = '2026-11-30T15:12:00+08:00';
  await installStubLarkCli(binDir, larkLogPath, upcomingIso);
  process.env.PATH = `${binDir}:${originalPath}`;

  deepSeekStub = await startDeepSeekPersonalStub();
  process.env.MDN_AIP_BASE_URL = deepSeekStub.baseUrl;
  process.env.MDN_AIP_API_KEY = 'sk-gate12-v4-synthetic';

  const subsPath = join(fixture, 'subs-ledger.json');
  await writeFile(subsPath, JSON.stringify({
    items: [
      { id: 'openai-pro-200', service: 'ChatGPT Pro 200', amount: '200 USD/月', cycle: '月付', status: 'keep', priority: '-', why: '主力订阅', action: '无' },
      { id: 'saily-esim', service: 'Saily eSIM', amount: '0.99 USD', cycle: '一次性', status: 'cancel_pending', priority: 'P1', why: '检查自动充值', action: '在 Saily App 关掉自动充值' },
      { id: 'openrouter', service: 'OpenRouter', amount: '按量', cycle: '按量', status: 'watch', priority: '-', why: '偶发测试', action: '无（不用可放着）' },
    ],
    mail_mute_patterns: [{ pattern: 'cursor.*payment', reason: '用户确认不提醒' }],
  }));

  const showsPath = join(fixture, 'shows.json');
  await writeFile(showsPath, JSON.stringify([
    { name: '特别行动：母狮', active: true, note: 'S03 4K DV&HDR' },
    { name: '末日地堡', active: false, note: '已停止追踪' },
  ]));

  const watchlistPath = join(fixture, 'watchlist.md');
  await writeFile(watchlistPath, [
    '## 🎬 电影',
    '### ✅ 已入库（4K）',
    '| 电影 | 位置 |',
    '|---|---|',
    '| 穿普拉达的女王2（2026） | `/电影/` |',
  ].join('\n'));

  const injectedPath = join(fixture, 'injected.json');
  await writeFile(injectedPath, JSON.stringify({
    wechatThreads: [{ sourceChannel: 'wechat', chatId: 'a30283184', chatTitle: 'MZ', isGroup: false, transcript: '正骨 + ONE 174 取消' }],
    calendarEvents: [{ eventId: 'evt_upcoming_12min', summary: '朋友聚会（南京西路 984 号 401）', startAt: upcomingIso }],
    openTasks: [{ taskId: 't-dog', summary: '带狗做检疫并续办狗证' }],
  }));

  // 1. Boot PersonalLife 0.4.0 Gateway + verify advanced Foundry schema metadata!
  const manifestPath = execFileSync(
    process.execPath,
    [join(personalFoundryDir, 'package-installation.mjs'), engineDirectory, pkgDir],
    { encoding: 'utf8' },
  ).trim();
  const installation = await loadInstallation(manifestPath);
  const { model } = installation;
  assert.equal(model.document.id, 'PersonalLife');
  assert.equal(model.document.version, '0.4.0');

  // Verify ALL advanced Foundry 0.10.0 features are formally present in compiled Ontology!
  assert.equal(model.document.valueTypes.length, 4, '应包含 4 个强语义 ValueTypes');
  assert.equal(model.document.structTypes.length, 2, '应包含 LifestyleProfile 与 EventVenue 2 个 StructTypes');
  assert.equal(model.document.agentProfiles.length, 3, '应包含 3 个 AgentProfiles');
  assert(model.interfaces.has('PersonalNode') && model.interfaces.has('SocialEntity') && model.interfaces.has('ActionableCommitment'));
  assert.equal(model.object('PersonalContact').bitemporal, true, 'PersonalContact 应开启 bitemporal 双时态');
  assert.equal(model.object('PersonalScheduleEvent').bitemporal, true, 'PersonalScheduleEvent 应开启 bitemporal 双时态');
  assert.equal(model.object('PersonalScheduleEventStatusLog').machinery.subprocesses.length, 2, '行程 Machinery 应声明 tasks 与 externalDispatches 子流程');

  const objectNames = new Set(model.document.objectTypes.map(o => o.apiName));
  assert(!objectNames.has('PersonalMediaItem') && !objectNames.has('PersonalSubscription') && !objectNames.has('Pet'));

  db = new Database(
    databaseUrl,
    'eigos_personal_g12v4_' + randomUUID().replaceAll('-', ''),
    installation.runtimeId('personal-gate12-v4'),
  );
  await db.initialize();
  const pub = { owner: 'g12-publisher', scopes: [] };
  await setGrants(db, pub.owner, [{ resource: 'PersonalLife', permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, 'PersonalLife');
  const publishedModel = await metadata.publish(model.document, capabilities, await Access.load(db, pub));

  const owner = 'sonic-personal';
  await setGrants(db, owner, [...businessGrants(model)]);
  const gatewayHost = createHostApp(
    readConfig({
      DATABASE_URL: databaseUrl,
      EIGOS_AUTH_MODE: 'development',
      EIGOS_DEV_TOKEN: 'unused-gate12-token-'.repeat(2),
      PUBLIC_URL: 'http://127.0.0.1',
    }),
    db,
    capabilities,
    'PersonalLife',
    async tok => {
      if (tok !== 'tok-personal-g12') throw new Error('Invalid token');
      return { owner, scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'], clientId: 'personal-operator' };
    },
  );
  server = gatewayHost.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const gatewayUrl = `http://127.0.0.1:${server.address().port}`;
  process.env.PERSONAL_EFFECT_CALLBACK_URL = gatewayUrl;
  process.env.PERSONAL_EFFECT_CALLBACK_TOKEN = 'tok-personal-g12';

  async function api(path, body) {
    const res = await fetch(gatewayUrl + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer tok-personal-g12', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const txt = await res.text();
    return { status: res.status, data: txt ? JSON.parse(txt) : null };
  }

  async function drainEffects() {
    let n = 0;
    while (await capabilities.effects.runOne()) n += 1;
    return n;
  }

  const verifiedCases = [];

  // =========================================================================
  // 12.1 SYNC + STRUCTTYPES (LifestyleProfile / EventVenue) + IDEMPOTENCY
  // =========================================================================
  const syncBaseOpts = {
    days: 30,
    maxChats: 20,
    msgsPerChat: 15,
    personalHomeDir,
    personalGatewayUrl: gatewayUrl,
    personalToken: 'tok-personal-g12',
    companyHomeDir,
    companyGatewayUrl: 'http://127.0.0.1:4780',
    companyToken: null,
    showsJsonPath: showsPath,
    watchlistMdPath: watchlistPath,
    injectedFile: injectedPath,
    nowIso,
  };

  const dryRes = await runPersonalLifeSync({ ...syncBaseOpts, mode: 'dry-run' });
  assert.equal(dryRes.status, 'ok');
  assert.equal((await api('/ontology/functions', { function: 'GetPersonalLifeOverview', input: {} })).data.counts.contacts, 0);

  const apply1 = await runPersonalLifeSync({ ...syncBaseOpts, mode: 'apply' });
  assert.equal(apply1.status, 'ok');
  assert.equal(apply1.errors.length, 0, `sync errors: ${JSON.stringify(apply1.errors)}`);
  assert.equal(apply1.overview.counts.circles, 2);
  assert.equal(apply1.overview.counts.contacts, 4);
  assert(apply1.overview.counts.contactConnections >= 4);
  assert.equal(apply1.overview.counts.schedules, 3);
  assert.equal(apply1.overview.counts.tasks, 2);

  // Verify StructTypes populated!
  assert(apply1.overview.selfLifestyle?.personalRules?.includes('3杯'), 'LifestyleProfile.personalRules 应结构化落库');
  assert(apply1.overview.selfLifestyle?.petCare?.includes('护心片'), 'LifestyleProfile.petCare 应结构化落库');
  assert(apply1.overview.selfLifestyle?.mediaTaste?.includes('夸克追剧偏好'), 'LifestyleProfile.mediaTaste 应结构化落库');

  const apply2 = await runPersonalLifeSync({ ...syncBaseOpts, mode: 'apply' });
  assert.deepEqual(apply2.overview.counts, apply1.overview.counts, '二次运行必须 100% 幂等');
  verifiedCases.push('12.1-structtypes-lifestyle-venue-sync-and-idempotency');

  // =========================================================================
  // 12.2 DECLARATIVE FOUNDRY NATIVE editStruct ACTION (PatchContactLifestyle)
  // =========================================================================
  const contactsRes = (await api('/ontology/functions', { function: 'ListPersonalContacts', input: { sortBy: 'connections' } })).data;
  const selfRow = contactsRes.items.find(c => c.isSelf);
  assert(selfRow, '必须存在 Sonic 本人档案');
  assert(selfRow.outgoingConnectionCount >= 3, '引擎派生 outgoingConnectionCount 必须自动计算');
  assert.equal(selfRow.totalConnectionCount, selfRow.outgoingConnectionCount + selfRow.incomingConnectionCount, '引擎派生 totalConnectionCount 必须等于出度+入度');

  const patchStructRes = await api('/ontology/actions', {
    action: 'UpdateContactPersonalRules',
    requestId: 'g12-patch-lifestyle-struct',
    input: {
      contact: selfRow.ref,
      expectedRevision: selfRow.revision,
      personalRules: '饮酒上限不超2杯（已通过 editStruct 原子收紧）',
    },
  });
  assert.equal(patchStructRes.status, 200, `UpdateContactPersonalRules failed: ${JSON.stringify(patchStructRes.data)}`);

  const afterPatchOv = (await api('/ontology/functions', { function: 'GetPersonalLifeOverview', input: {} })).data;
  assert(afterPatchOv.selfLifestyle.personalRules.includes('2杯'), 'editStruct 必须原子更新 personalRules');
  assert(afterPatchOv.selfLifestyle.petCare.includes('护心片'), 'editStruct 必须保留其他未改动的 Struct 字段');
  assert(afterPatchOv.selfLifestyle.mediaTaste.includes('夸克追剧偏好'), 'editStruct 必须保留 mediaTaste');
  verifiedCases.push('12.2-declarative-editStruct-action-preserves-peer-fields');

  // =========================================================================
  // 12.3 POLYMORPHIC INTERFACES (SocialEntity & ActionableCommitment) + DERIVED METRICS
  // =========================================================================
  const socialRes = (await api('/ontology/functions', { function: 'ListSocialEntities', input: { minEvents: 1 } })).data;
  const socialTypes = new Set(socialRes.items.map(i => i.type));
  assert(socialTypes.has('PersonalContact') && socialTypes.has('PersonalCircle'),
    `SocialEntity 多态接口查询必须同时返回 PersonalContact 与 PersonalCircle，实际: ${[...socialTypes]}`);
  assert(socialRes.items.every(i => i.eventCount >= 1), '引擎派生 eventCount 过滤必须生效');

  const commitRes = (await api('/ontology/functions', { function: 'ListActiveCommitments', input: {} })).data;
  const commitTypes = new Set(commitRes.items.map(i => i.type));
  assert(commitTypes.has('PersonalScheduleEvent') && commitTypes.has('PersonalTask'),
    `ActionableCommitment 多态接口查询必须同时返回 PersonalScheduleEvent 与 PersonalTask，实际: ${[...commitTypes]}`);

  const circlesRes = (await api('/ontology/functions', { function: 'ListPersonalCircles', input: {} })).data;
  const somwang = circlesRes.items.find(c => c.name.includes('SomWang'));
  assert.equal(somwang.memberCount, 2, '引擎派生 PersonalCircle.memberCount 必须等于 2 (Nic + JessC)');
  assert.equal(somwang.eventCount, 1, '引擎派生 PersonalCircle.eventCount 必须等于 1');

  const schedulesRes = (await api('/ontology/functions', { function: 'ListPersonalSchedules', input: { includeCancelled: true } })).data;
  const party = schedulesRes.items.find(s => s.name.includes('南京西路'));
  assert.equal(party.participantCount, 3, '引擎派生 PersonalScheduleEvent.participantCount 必须等于 3');
  assert.equal(party.venue?.dogFriendly, true, 'EventVenue StructType 布尔特征 dogFriendly 应正确落库');
  assert.equal(party.venue?.smokingAllowed, true, 'EventVenue StructType 布尔特征 smokingAllowed 应正确落库');
  verifiedCases.push('12.3-polymorphic-interfaces-and-engine-derived-metrics');

  // =========================================================================
  // 12.4 FIELD-LEVEL & LINK-PROPERTY CLASSIFICATION EGRESS REDACTION
  // =========================================================================
  const ownerAccess = await Access.load(db, {
    owner,
    scopes: ['ontology:read', 'ontology:write'],
    clientId: 'g12-classification-check',
  });
  const fullGraph = new Objects(db, publishedModel, ownerAccess);
  const mzFull = await fullGraph.read(contactsRes.items.find(c => c.name === 'MZ').ref);
  assert.equal(mzFull.properties.wechatHandle, 'a30283184', 'Owner 本人应可读 CONFIDENTIAL/PERSONAL_PII wechatHandle');
  assert(mzFull.properties.lifestyle?.hobbies, 'Owner 本人应可读 CONFIDENTIAL/PERSONAL_PRIVATE lifestyle');

  const lowClearance = { sensitivity: 'INTERNAL', compartments: [] };
  const redactedContact = await ownerAccess.measureEgress(
    () => new Objects(db, publishedModel, ownerAccess).read(mzFull.ref),
    lowClearance,
  );
  assert.equal(redactedContact.result.properties.name, 'MZ', '低权限仍可读非密级字段 name');
  assert.equal(redactedContact.result.properties.wechatHandle, null, '低权限必须自动将 CONFIDENTIAL wechatHandle 脱敏为 null');
  assert.equal(redactedContact.result.properties.lifestyle, null, '低权限必须自动将 CONFIDENTIAL lifestyle struct 脱敏为 null');

  const nicRef = contactsRes.items.find(c => c.name === 'Nic.Nie').ref;
  const redactedLink = await ownerAccess.measureEgress(
    () => new Objects(db, publishedModel, ownerAccess).readLinks(nicRef, 'connections'),
    lowClearance,
  );
  const introEdge = redactedLink.result.find(l => l.target.properties.name === 'JessC');
  assert.equal(introEdge.properties.relationType, 'introduced_by', '低权限可读公开 relationType');
  assert.equal(introEdge.properties.context, null, '低权限必须将 CONFIDENTIAL/PERSONAL_PRIVATE Link context 自动脱敏为 null');
  verifiedCases.push('12.4-field-and-link-property-classification-redaction');

  // =========================================================================
  // 12.5 CASCADE CANCELLATION + PRE-MEETING BRIEFING ("见面小抄") + AUTOMATIONS
  // =========================================================================
  const concert = schedulesRes.items.find(s => s.name.includes('任贤齐'));
  assert.equal(concert.linkedTaskCount, 1, '引擎派生 linkedTaskCount 必须等于 1');
  assert.equal((await api('/ontology/actions', {
    action: 'UpdatePersonalScheduleStatus',
    requestId: 'g12-cascade-cancel-concert',
    input: {
      scheduleEvent: concert.ref,
      expectedRevision: concert.revision,
      status: 'cancelled',
      notes: '不去了',
      cascadeCancelTasks: true,
    },
  })).status, 200);
  const tasksAfterCancel = (await api('/ontology/functions', { function: 'ListPersonalTasks', input: {} })).data;
  assert.equal(tasksAfterCancel.items.find(t => t.name.includes('任贤齐')).status, 'cancelled');

  // Verify self_notify hard security lock!
  const badSelfUser = await api('/ontology/actions', {
    action: 'RequestPersonalSelfAction',
    requestId: 'g12-bad-self-user',
    input: {
      dedupeKey: 'bad-self-user-1',
      name: '越权发给陌生人',
      connector: 'feishu_im',
      operation: 'self_notify',
      targetSummary: '越权外发',
      payloadJson: JSON.stringify({ userId: 'ou_external_stranger', text: 'forbidden' }),
    },
  });
  assert(badSelfUser.status >= 400);

  const autoBase = {
    mode: 'apply',
    personalHomeDir,
    personalGatewayUrl: gatewayUrl,
    personalToken: 'tok-personal-g12',
    companyHomeDir,
    companyGatewayUrl: 'http://127.0.0.1:4780',
    companyToken: null,
    subsLedgerPath: subsPath,
    showsJsonPath: showsPath,
    watchlistMdPath: watchlistPath,
    skipGmail: true,
    nowIso,
  };

  // meeting-reminder MUST enrich with "见面小抄" (participants + relation + EventVenue!)
  const rMeeting = await runLifeAutomation({ ...autoBase, job: 'meeting-reminder' });
  assert.equal(rMeeting.silent, false);
  const rSubs = await runLifeAutomation({ ...autoBase, job: 'subs-alert' });
  assert.equal(rSubs.silent, false);
  const rBrief = await runLifeAutomation({ ...autoBase, job: 'morning-brief' });
  assert.equal(rBrief.silent, false);
  const rMedia = await runLifeAutomation({
    ...autoBase,
    job: 'media-fullrun',
    injectedScriptOutput: '✅ 特别行动：母狮 S03E05 已入库 4K',
  });
  assert.equal(rMedia.silent, false);

  const drained = await drainEffects();
  assert.equal(drained, 4);

  const larkCalls = JSON.parse(await readFile(larkLogPath, 'utf8'));
  assert.equal(larkCalls.imCalls.length, 4);
  const meetingCallText = larkCalls.imCalls[0].join(' ');
  assert(meetingCallText.includes('见面小抄'), '会前提醒必须自动嵌入同行人「见面小抄」');
  assert(meetingCallText.includes('Nic.Nie') && meetingCallText.includes('可带狗'), '会前小抄必须包含同行人关系与 EventVenue 属性');
  verifiedCases.push('12.5-cascade-cancel-pre-meeting-briefing-and-self-notify-effects');

  console.log(JSON.stringify({
    status: 'PASS',
    gate: 'Gate 12 - PersonalLife 0.4.0 Full Foundry Capabilities (Interfaces, StructTypes, ValueTypes, Derived, Classification, Bi-Temporal, Subprocesses, AgentProfiles)',
    ontologyVersion: model.document.version,
    definitionDigest: model.digest,
    verifiedCases,
    overview: afterPatchOv,
    selfNotificationsExecutedViaEffects: drained,
  }, null, 2));
} finally {
  process.env.PATH = originalPath;
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise(resolveClose => (server ? server.close(() => resolveClose()) : resolveClose()));
  await new Promise(resolveClose => (deepSeekStub?.server ? deepSeekStub.server.close(() => resolveClose()) : resolveClose()));
  await db?.close().catch(() => {});
  if (containerId) {
    try { execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' }); } catch { /* ignore */ }
  }
  await rm(fixture, { recursive: true, force: true }).catch(() => {});
}
