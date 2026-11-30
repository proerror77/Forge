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
  throw new Error('用法: node personal-foundry/sync/verify-personal-life-v050.mjs <FOUNDRY_DIST_ENGINE_DIR>');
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
    containerId = 'mdn-gate12-plife5-' + randomUUID().slice(0, 12);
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
            tags: ['泰拳', '露营', '滑雪'],
            profile: {
              sharedTopics: '泰拳、露营、AI工具、朋友小聚',
              currentLifeContext: '平衡公司交付与运动社交节奏',
              communicationNotes: '外聚饮酒不超过3杯，希望同行好友提醒',
            },
          },
          circles: [
            { key: 'dog-walk', name: '旺旺旺旺旺', category: 'dog_walking', chatRef: '43808455498@chatroom', description: '日常遛狗社交群', activeStatus: 'active' },
            { key: 'muay-thai', name: 'SomWang颂望泰拳family', category: 'muay_thai_fitness', chatRef: '17719966363@chatroom', description: '泰拳训练与约练社群', activeStatus: 'active' },
            { key: 'fake-tag-circle', name: '泰拳搭子', category: 'muay_thai_fitness', description: '应被过滤的伪圈子标签', activeStatus: 'active' },
          ],
          contacts: [
            {
              key: 'mz',
              name: 'MZ',
              relationship: 'close_friend',
              tags: ['挚友', 'AI', '车'],
              aliases: ['MZ'],
              wechatHandle: 'a30283184',
              interactionSummary: '约正骨、聊车与科技、提醒 ONE 174 取消',
              profile: {
                howWeMet: '多年好友',
                sharedTopics: '科技、车、正骨放松、格斗赛事',
                currentLifeContext: '最近常在家做饭招待朋友',
                communicationNotes: '相处直接轻松，不爱凑热闹',
                nextCatchupCue: '下次见面问问最近新试的菜谱和新车动态',
              },
              lastContactedAt: '2026-11-30T14:00:00+08:00',
              circleMemberships: [{ circleKey: 'dog-walk', role: 'member', note: '同群互动' }],
            },
            {
              key: 'nic',
              name: 'Nic.Nie',
              relationship: 'close_friend',
              tags: ['泰拳', '聚会'],
              aliases: ['Nic'],
              wechatHandle: 'xiaoweicnic',
              interactionSummary: '聊 ONE 赛事与推荐长宁餐厅',
              profile: {
                howWeMet: 'SomWang 泰拳圈结识',
                sharedTopics: '泰拳、上海餐厅探索、聚会组局',
                currentLifeContext: '近期热衷发掘上海宝藏小馆',
                communicationNotes: '热心组局，消息回复快',
                nextCatchupCue: '问问他上次推荐的长宁店最近有没有去二刷',
              },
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
              profile: {
                howWeMet: '由 Nic.Nie 在 SomWang 拳馆引荐认识',
                sharedTopics: '泰拳实战与私教课',
              },
              lastContactedAt: '2026-11-29T18:00:00+08:00',
              circleMemberships: [{ circleKey: 'muay-thai', role: 'member' }],
            },
            {
              key: 'emoji-noise',
              name: '🙈',
              relationship: 'acquaintance',
              interactionSummary: '应被过滤',
            },
          ],
          connections: [
            { fromKey: 'self-sonic', toKey: 'mz', relationType: 'close_friend', context: '高频日常挚友，常约正骨与聊天' },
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
                placeName: '朋友家（南京西路 984 号 401 室）',
                area: '静安区南京西路',
                address: '从南京西路 972 弄黑色铁门进入',
                venueNotes: '主人备了零食冷切肉，可自带一瓶酒',
              },
              notes: '多人聚会',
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
              notes: '黄牛票观察中',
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
          id: `chatcmpl-g12v5-${calls}`,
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

const fixture = await mkdtemp(join(tmpdir(), 'mdn-gate12-plife5-'));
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
  process.env.MDN_AIP_API_KEY = 'sk-gate12-v5-synthetic';

  const subsPath = join(fixture, 'subs-ledger.json');
  await writeFile(subsPath, JSON.stringify({
    items: [
      { id: 'openai-pro-200', service: 'ChatGPT Pro 200', amount: '200 USD/月', cycle: '月付', status: 'keep', priority: '-', why: '主力订阅', action: '无' },
      { id: 'saily-esim', service: 'Saily eSIM', amount: '0.99 USD', cycle: '一次性', status: 'cancel_pending', priority: 'P1', why: '检查自动充值', action: '在 Saily App 关掉自动充值' },
    ],
    mail_mute_patterns: [{ pattern: 'cursor.*payment', reason: '用户确认不提醒' }],
  }));

  const showsPath = join(fixture, 'shows.json');
  await writeFile(showsPath, JSON.stringify([
    { name: '特别行动：母狮', active: true, note: 'S03 4K' },
  ]));

  const injectedPath = join(fixture, 'injected.json');
  await writeFile(injectedPath, JSON.stringify({
    wechatThreads: [{ sourceChannel: 'wechat', chatId: 'a30283184', chatTitle: 'MZ', isGroup: false, transcript: '正骨 + ONE 174 取消' }],
    calendarEvents: [{ eventId: 'evt_upcoming_12min', summary: '朋友聚会（南京西路 984 号 401）', startAt: upcomingIso }],
    openTasks: [{ taskId: 't-dog', summary: '带狗做检疫并续办狗证' }],
  }));

  // 1. Boot PersonalLife 0.5.0 Gateway & verify pure Social CRM schema!
  const manifestPath = execFileSync(
    process.execPath,
    [join(personalFoundryDir, 'package-installation.mjs'), engineDirectory, pkgDir],
    { encoding: 'utf8' },
  ).trim();
  const installation = await loadInstallation(manifestPath);
  const { model } = installation;
  assert.equal(model.document.id, 'PersonalLife');
  assert.equal(model.document.version, '0.5.0');

  assert.equal(model.document.valueTypes.length, 4);
  assert.equal(model.document.structTypes.length, 2);
  const contactProfileStruct = model.document.structTypes.find(s => s.apiName === 'ContactProfile');
  const venueStruct = model.document.structTypes.find(s => s.apiName === 'EventVenue');
  assert(contactProfileStruct && !contactProfileStruct.fields.petCare && !contactProfileStruct.fields.mediaTaste,
    'ContactProfile 必须纯粹围绕真实交友，严禁混入 petCare/mediaTaste');
  assert(venueStruct && !venueStruct.fields.dogFriendly && !venueStruct.fields.smokingAllowed,
    'EventVenue 必须保持通用地点字段，严禁硬编码 dogFriendly/smokingAllowed');

  assert.equal(model.object('PersonalContact').bitemporal, true);
  assert.equal(model.object('PersonalScheduleEvent').bitemporal, true);
  assert.equal(model.object('PersonalScheduleEventStatusLog').machinery.subprocesses.length, 2);

  db = new Database(
    databaseUrl,
    'eigos_personal_g12v5_' + randomUUID().replaceAll('-', ''),
    installation.runtimeId('personal-gate12-v5'),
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
  // 12.1 PURE SOCIAL CRM SYNC (ZERO QUARK COUPLING) + ContactProfile + IDEMPOTENCY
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
  assert(!JSON.stringify(apply1.overview).includes('夸克'), 'PersonalLife 本体严禁耦合夸克追剧信息');

  const apply2 = await runPersonalLifeSync({ ...syncBaseOpts, mode: 'apply' });
  assert.deepEqual(apply2.overview.counts, apply1.overview.counts, '二次运行必须 100% 幂等');
  verifiedCases.push('12.1-pure-social-crm-sync-zero-quark-coupling-and-idempotency');

  // =========================================================================
  // 12.2 DECLARATIVE FOUNDRY editStruct ON ContactProfile (UpdateContactCatchupCue)
  // =========================================================================
  const contactsRes = (await api('/ontology/functions', { function: 'ListPersonalContacts', input: { sortBy: 'connections' } })).data;
  const nic = contactsRes.items.find(c => c.name === 'Nic.Nie');
  assert(nic && nic.profile?.howWeMet?.includes('SomWang'), 'Nic 应具备结构化 ContactProfile.howWeMet');
  assert(nic.profile?.sharedTopics?.includes('泰拳'), 'Nic 应具备结构化 ContactProfile.sharedTopics');
  assert.equal(nic.totalConnectionCount, nic.outgoingConnectionCount + nic.incomingConnectionCount);

  const editCueRes = await api('/ontology/actions', {
    action: 'UpdateContactCatchupCue',
    requestId: 'g12-edit-catchup-cue',
    input: {
      contact: nic.ref,
      expectedRevision: nic.revision,
      nextCatchupCue: '下次聚会约他一起去试新开的泰国菜（已通过 editStruct 更新）',
    },
  });
  assert.equal(editCueRes.status, 200, `UpdateContactCatchupCue failed: ${JSON.stringify(editCueRes.data)}`);

  const nicGraph = (await api('/ontology/functions', { function: 'GetPersonalContactGraph', input: { contact: nic.ref } })).data;
  assert(nicGraph.contact.profile.nextCatchupCue.includes('泰国菜'), 'editStruct 必须原子更新 nextCatchupCue');
  assert(nicGraph.contact.profile.howWeMet.includes('SomWang'), 'editStruct 必须完好保留 howWeMet');
  assert(nicGraph.contact.profile.sharedTopics.includes('泰拳'), 'editStruct 必须完好保留 sharedTopics');
  verifiedCases.push('12.2-declarative-editStruct-UpdateContactCatchupCue-preserves-profile');

  // =========================================================================
  // 12.3 POLYMORPHIC INTERFACES + ENGINE DERIVED METRICS + CLASSIFICATION REDACTION
  // =========================================================================
  const socialRes = (await api('/ontology/functions', { function: 'ListSocialEntities', input: { minEvents: 1 } })).data;
  const socialTypes = new Set(socialRes.items.map(i => i.type));
  assert(socialTypes.has('PersonalContact') && socialTypes.has('PersonalCircle'));

  const commitRes = (await api('/ontology/functions', { function: 'ListActiveCommitments', input: {} })).data;
  const commitTypes = new Set(commitRes.items.map(i => i.type));
  assert(commitTypes.has('PersonalScheduleEvent') && commitTypes.has('PersonalTask'));

  const ownerAccess = await Access.load(db, {
    owner,
    scopes: ['ontology:read', 'ontology:write'],
    clientId: 'g12-classification-check',
  });
  const lowClearance = { sensitivity: 'INTERNAL', compartments: [] };
  const redactedContact = await ownerAccess.measureEgress(
    () => new Objects(db, publishedModel, ownerAccess).read(nic.ref),
    lowClearance,
  );
  assert.equal(redactedContact.result.properties.name, 'Nic.Nie');
  assert.equal(redactedContact.result.properties.wechatHandle, null);
  assert.equal(redactedContact.result.properties.profile, null, '低权限必须将 CONFIDENTIAL ContactProfile 自动脱敏为 null');

  const redactedLink = await ownerAccess.measureEgress(
    () => new Objects(db, publishedModel, ownerAccess).readLinks(nic.ref, 'connections'),
    lowClearance,
  );
  const introEdge = redactedLink.result.find(l => l.target.properties.name === 'JessC');
  assert.equal(introEdge.properties.relationType, 'introduced_by');
  assert.equal(introEdge.properties.context, null);
  verifiedCases.push('12.3-polymorphic-interfaces-derived-metrics-and-classification-redaction');

  // =========================================================================
  // 12.4 SOCIAL PRE-MEETING BRIEFING ("见面小抄") + STANDALONE AUTOMATIONS
  // =========================================================================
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
    skipGmail: true,
    nowIso,
  };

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
  const meetingCallText = larkCalls.imCalls[0].join(' ');
  assert(meetingCallText.includes('见面小抄'), '会前提醒必须嵌入同行人见面小抄');
  assert(meetingCallText.includes('可聊切入点') && meetingCallText.includes('泰国菜'), '小抄必须实时反映 editStruct 更新后的切入话题');
  assert(!meetingCallText.includes('可带狗') && !meetingCallText.includes('可抽烟'), '小抄不得包含过拟合的带狗/抽烟标签');
  verifiedCases.push('12.4-social-pre-meeting-briefing-and-decoupled-automations');

  console.log(JSON.stringify({
    status: 'PASS',
    gate: 'Gate 12 - PersonalLife 0.5.0 Pure Social CRM, ContactProfile, Polymorphic Interfaces, Derived & Classification',
    ontologyVersion: model.document.version,
    definitionDigest: model.digest,
    verifiedCases,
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
