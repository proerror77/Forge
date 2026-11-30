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
  throw new Error('用法: node personal-foundry/sync/verify-personal-life-v030.mjs <FOUNDRY_DIST_ENGINE_DIR>');
}

const fromEngine = relPath => import(pathToFileURL(resolve(engineDirectory, relPath)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async pkg => import(pathToFileURL(engineRequire.resolve(pkg)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Access, businessGrants, setGrants },
  { createHostApp },
  { readConfig },
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  importEngineDep('pg'),
]);

const pg = pgModule.default;

async function ensurePostgres() {
  let url = process.env.MDN_TEST_DATABASE_URL;
  let containerId = null;
  if (!url) {
    containerId = 'mdn-gate12-plife3-' + randomUUID().slice(0, 12);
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
            preferences: '饮酒上限不超3杯；狗狗每日喂护心片两片与软骨素等四种保健品，常去前滩樱花草坪遛狗',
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
              startAt: '2026-11-21T14:00:00+08:00',
              location: '静安区南京西路 984 号 401 室',
              notes: '多人聚会，黑色铁门进',
              externalCalendarEventId: 'feishu_cal_party_1121',
              status: 'synced',
              participants: [
                { contactKey: 'mz', role: 'companion' },
                { contactKey: 'nic', role: 'host' },
                { contactKey: 'jessc', role: 'companion' },
              ],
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
          id: `chatcmpl-g12v3-${calls}`,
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
      summary: '[私人] 泰拳私教课',
      description: 'SomWang 颂望泰拳馆 1对1',
      start_time: { datetime: upcomingStart },
      end_time: { datetime: upcomingStart },
      location: { name: '颂望泰拳馆' },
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

const fixture = await mkdtemp(join(tmpdir(), 'mdn-gate12-plife3-'));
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
  process.env.MDN_AIP_API_KEY = 'sk-gate12-v3-synthetic';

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
    calendarEvents: [{ eventId: 'feishu_cal_party_1121', summary: '朋友聚会（南京西路 984 号 401）', startAt: '2026-11-21T14:00:00+08:00' }],
    openTasks: [{ taskId: 't-dog', summary: '带狗做检疫并续办狗证' }],
  }));

  // 1. Boot PersonalLife 0.3.0 Gateway + Effects
  const manifestPath = execFileSync(
    process.execPath,
    [join(personalFoundryDir, 'package-installation.mjs'), engineDirectory, pkgDir],
    { encoding: 'utf8' },
  ).trim();
  const installation = await loadInstallation(manifestPath);
  const { model } = installation;
  assert.equal(model.document.id, 'PersonalLife');
  assert.equal(model.document.version, '0.3.0');
  // Verify bloat classes are completely gone!
  const objectNames = new Set(model.document.objectTypes.map(o => o.apiName));
  assert(objectNames.has('PersonalContact'));
  assert(objectNames.has('PersonalCircle'));
  assert(objectNames.has('PersonalScheduleEvent'));
  assert(objectNames.has('PersonalTask'));
  assert(objectNames.has('PersonalExternalDispatch'));
  assert(!objectNames.has('PersonalMediaItem'), '夸克追剧不得膨胀为 CRM Class');
  assert(!objectNames.has('PersonalSubscription'), '订阅账单不得膨胀为 CRM Class');
  assert(!objectNames.has('PersonalHealthLog'), 'HealthLog 杂类应已移除');
  assert(!objectNames.has('PersonalFinanceNote'), 'FinanceNote 杂类应已移除');
  assert(!objectNames.has('HomeAssetMaintenance'), 'HomeAssetMaintenance 混杂类应已移除');
  assert(!objectNames.has('Pet'), 'Pet 不再单建顶层类');
  assert(!objectNames.has('PersonalPlace'), 'PersonalPlace 不再单建顶层类');

  db = new Database(
    databaseUrl,
    'eigos_personal_g12v3_' + randomUUID().replaceAll('-', ''),
    installation.runtimeId('personal-gate12-v3'),
  );
  await db.initialize();
  const pub = { owner: 'g12-publisher', scopes: [] };
  await setGrants(db, pub.owner, [{ resource: 'PersonalLife', permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, 'PersonalLife');
  await metadata.publish(model.document, capabilities, await Access.load(db, pub));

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
  // 12.1 LEAN 4-CLASS CRM SYNC, ATTRIBUTE DISCIPLINE & IDEMPOTENCY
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
  const ovAfterDry = (await api('/ontology/functions', { function: 'GetPersonalLifeOverview', input: {} })).data;
  assert.equal(ovAfterDry.counts.contacts, 0, 'dry-run 不得写入任何对象');

  const apply1 = await runPersonalLifeSync({ ...syncBaseOpts, mode: 'apply' });
  assert.equal(apply1.status, 'ok');
  assert.equal(apply1.errors.length, 0, `sync errors: ${JSON.stringify(apply1.errors)}`);
  assert.equal(apply1.overview.counts.circles, 2, '伪圈子「泰拳搭子」必须被剔除，仅保留 2 个真实微信群');
  assert.equal(apply1.overview.counts.contacts, 4, '包含 Sonic 本人 + MZ/Nic/JessC，纯表情路人必须被剔除');
  assert(apply1.overview.counts.contactConnections >= 4, `人际关系边应 >= 4，实际 ${apply1.overview.counts.contactConnections}`);
  assert.equal(apply1.overview.counts.schedules, 3, 'ONE 174 重复条目应合并为 1 条，且 [公司] 行程被拒绝，共 3 条');
  assert.equal(apply1.overview.counts.activeSchedules, 2, 'ONE 174 处于 cancelled 状态，活跃行程为 2 条');
  assert.equal(apply1.overview.counts.tasks, 2, '每日习惯与已取消赛事买票待办必须被过滤，仅保留 2 条真正一次性待办');
  assert(apply1.overview.selfPreferences.includes('夸克追剧偏好'), '夸克追剧喜好应作为本人属性写入 selfProfile.preferences');
  assert(apply1.overview.selfPreferences.includes('饮酒上限'), '个人习惯规则应作为本人属性写入 selfProfile.preferences');

  // Idempotent 2nd run!
  const apply2 = await runPersonalLifeSync({ ...syncBaseOpts, mode: 'apply' });
  assert.deepEqual(apply2.overview.counts, apply1.overview.counts, '二次运行必须 100% 幂等无重复对象或关系');
  verifiedCases.push('12.1-lean-4class-personal-crm-sync-dedup-and-idempotency');

  // =========================================================================
  // 12.2 PROPERTY-GRAPH RELATIONSHIP TRAVERSAL & CASCADE CANCELLATION
  // =========================================================================
  const mzGraph = (await api('/ontology/functions', { function: 'GetPersonalContactGraph', input: { nameQuery: 'MZ' } })).data;
  assert.equal(mzGraph.found, true);
  assert(mzGraph.connections.some(c => c.relationType === 'partner' && c.direction === 'incoming'), 'MZ 应有来自 Sonic 的 partner 关系边');
  assert(mzGraph.connections.some(c => c.relationType === 'friend' && c.otherName === 'Nic.Nie'), 'MZ 与 Nic.Nie 应有 friend 关系边');
  assert.equal(mzGraph.circles.length, 1);
  assert.equal(mzGraph.circles[0].role, 'member');
  assert.equal(mzGraph.scheduleEvents.length, 3, 'MZ 关联聚会/ONE 174/演唱会共 3 场行程');

  const nicGraph = (await api('/ontology/functions', { function: 'GetPersonalContactGraph', input: { nameQuery: 'Nic' } })).data;
  assert.equal(nicGraph.found, true);
  assert(nicGraph.connections.some(c => c.relationType === 'introduced_by' && c.otherName === 'JessC' && c.context.includes('SomWang')),
    'Nic -> JessC 应保留 introduced_by 关系边及 context 属性');
  assert.equal(nicGraph.circles[0].role, 'organizer', 'Nic 在 SomWang 圈应保留 organizer 边属性');

  const schedules = (await api('/ontology/functions', { function: 'ListPersonalSchedules', input: { includeCancelled: true } })).data;
  const party = schedules.items.find(s => s.name.includes('南京西路'));
  assert.equal(party.participants.length, 3, '多对多行程同行人必须支持 3 位参与人');
  assert(party.participants.some(p => p.name === 'Nic.Nie' && p.role === 'host'), '同行人边属性 role=host 应完整返回');

  const one174List = schedules.items.filter(s => s.name.includes('ONE 174'));
  assert.equal(one174List.length, 1, 'ONE 174 必须去重合并为 1 条');
  assert.equal(one174List[0].status, 'cancelled', 'ONE 174 取消态必须胜出');
  assert.equal(one174List[0].participants.length, 2, '合并后的 ONE 174 应同时保留 MZ 与 Nic 两位参与人');

  // Test cascade cancellation of linked open task when cancelling concert!
  const concert = schedules.items.find(s => s.name.includes('任贤齐'));
  assert.equal(concert.status, 'confirmed');
  const cancelConcert = await api('/ontology/actions', {
    action: 'UpdatePersonalScheduleStatus',
    requestId: 'g12-cascade-cancel-concert',
    input: {
      scheduleEvent: concert.ref,
      expectedRevision: concert.revision,
      status: 'cancelled',
      notes: '决定不去看演唱会',
      cascadeCancelTasks: true,
    },
  });
  assert.equal(cancelConcert.status, 200);
  const tasksAfterCancel = (await api('/ontology/functions', { function: 'ListPersonalTasks', input: {} })).data;
  const concertTask = tasksAfterCancel.items.find(t => t.name.includes('任贤齐'));
  assert.equal(concertTask.status, 'cancelled', '关联行程取消后，绑定的买票待办应自动联动取消');
  verifiedCases.push('12.2-property-graph-relations-multi-participants-and-cascade-cancel');

  // =========================================================================
  // 12.3 self_notify HARD SECURITY LOCK + ALL MIGRATED LIFE AUTOMATIONS
  // =========================================================================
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
  assert(badSelfUser.status >= 400, 'self_notify 严禁向他人 userId 发送');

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

  const rMeeting = await runLifeAutomation({ ...autoBase, job: 'meeting-reminder' });
  assert.equal(rMeeting.silent, false);
  assert.equal(rMeeting.deliveries.length, 1);

  const rSubs = await runLifeAutomation({ ...autoBase, job: 'subs-alert' });
  assert.equal(rSubs.silent, false);
  assert.equal(rSubs.subscriptionsChecked, 4); // 3 ledger + 1 cursor mute pattern

  const rBrief = await runLifeAutomation({ ...autoBase, job: 'morning-brief' });
  assert.equal(rBrief.silent, false);

  const rMedia = await runLifeAutomation({
    ...autoBase,
    job: 'media-fullrun',
    injectedScriptOutput: '✅ 特别行动：母狮 S03E05 已入库 4K',
  });
  assert.equal(rMedia.silent, false);

  const rHuntSilent = await runLifeAutomation({
    ...autoBase,
    job: 'media-hunt',
    injectedScriptOutput: '[SILENT]',
  });
  assert.equal(rHuntSilent.silent, true);

  const drained = await drainEffects();
  assert.equal(drained, 4, `应通过 PersonalLife action_effects 执行 4 条 self_notify，实际 ${drained}`);

  const larkCalls = JSON.parse(await readFile(larkLogPath, 'utf8'));
  assert.equal(larkCalls.imCalls.length, 4);
  for (const callArgs of larkCalls.imCalls) {
    assert(callArgs.includes('--as') && callArgs.includes('bot'), 'self_notify 必须使用 --as bot');
    assert(callArgs.includes('--user-id') && callArgs.includes('ou_4b8ba6507b5ea5139fd994fe470d47e0'), 'self_notify 收件人必须锁定 Sonic 本人');
  }

  const dispatches = (await api('/ontology/functions', { function: 'ListPersonalExternalDispatches', input: {} })).data;
  assert.equal(dispatches.dispatchedCount, 4);
  verifiedCases.push('12.3-self-notify-security-lock-and-source-direct-life-automations');

  console.log(JSON.stringify({
    status: 'PASS',
    gate: 'Gate 12 - PersonalLife 0.3.0 Lean CRM, Relationship Graph & Life Automations',
    ontologyVersion: model.document.version,
    definitionDigest: model.digest,
    verifiedCases,
    overview: apply2.overview,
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
