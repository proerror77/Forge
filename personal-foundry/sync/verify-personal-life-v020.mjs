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
  throw new Error('用法: node personal-foundry/sync/verify-personal-life-v020.mjs <FOUNDRY_DIST_ENGINE_DIR>');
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
    containerId = 'mdn-gate12-plife-' + randomUUID().slice(0, 12);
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
          circles: [
            { key: 'dog-walk', name: '旺旺旺旺旺', category: 'dog_walking', chatRef: '43808455498@chatroom', description: '日常樱花草坪/竹林遛狗圈', activeStatus: 'active' },
            { key: 'muay-thai', name: 'SomWang颂望泰拳family', category: 'muay_thai_fitness', chatRef: '17719966363@chatroom', description: '泰拳大课与私教训练社群', activeStatus: 'active' },
            { key: 'camping', name: '一月一露 五号线', category: 'camping_outdoor', chatRef: '20950717067@chatroom', description: '露营营位预订与大草坪活动', activeStatus: 'active' },
          ],
          contacts: [
            { key: 'mz', name: 'MZ', relationship: 'partner', aliases: ['MZ'], wechatHandle: 'a30283184', interactionSummary: '约正骨、讨论狂犬疫苗与狗证、ONE 174 取消', preferences: '常同行正骨与看赛事', lastContactedAt: '2026-11-30T14:00:00+08:00', circleKeys: [] },
            { key: 'father', name: '爸 Father', relationship: 'family', aliases: ['爸爸'], wechatHandle: 'shibingsen001', interactionSummary: '核对收支账、提醒节省、讨论 day trade 策略', lastContactedAt: '2026-11-26T15:05:00+08:00', circleKeys: [] },
            { key: 'simba-dad', name: '辛巴的爸爸', relationship: 'pet_buddy', aliases: [], wechatHandle: 'simba_dad', interactionSummary: '樱花草坪与竹林路线结伴遛狗', lastContactedAt: '2026-11-30T08:16:00+08:00', circleKeys: ['dog-walk'] },
            { key: 'nic', name: 'Nic.Nie', relationship: 'close_friend', aliases: [], wechatHandle: 'xiaoweicnic', interactionSummary: '推荐上海长宁宝藏店与聊 ONE 赛事', lastContactedAt: '2026-11-30T12:15:00+08:00', circleKeys: ['muay-thai'] },
          ],
          pets: [
            { key: 'sonic-dog', name: 'Sonic的狗狗', species: 'dog', careStatus: 'vaccine_due', licenseNote: '狂犬疫苗约250元，狗证约300元待核对续办', routineNote: '常在樱花草坪、中间桥往竹林方向与大草坪遛狗', notes: '与旺旺旺旺旺狗友群结伴遛狗' },
          ],
          places: [
            { key: 'changning-gem', name: '加藤推荐的上海长宁宝藏店', placeKind: 'restaurant', area: '长宁区', visitStatus: 'wishlist', notes: 'Nic.Nie 微信分享推荐', recommendedByContactKey: 'nic' },
            { key: 'yiyue-camp', name: '一月一露大草坪营地', placeKind: 'campground', area: '上海周边', visitStatus: 'regular_favorite', notes: '元旦烧竹塔与烟熏活动营地' },
          ],
          homeMaintenance: [
            { key: 'floor-heating', name: '地暖维保（开发商师傅上门）', assetKind: 'heating_hvac', status: 'scheduled', vendorName: '物业/开发商师傅', scheduledAt: '2026-11-28T12:00:00+08:00', locationArea: '全屋地暖', notes: '已改为中午上门检修' },
          ],
          healthLogs: [
            { key: 'bone-setting-1118', name: '正骨理疗（周三18:00）', healthKind: 'bone_setting_therapy', occurredAt: '2026-11-18T18:00:00+08:00', status: 'completed', bodyFocus: '脊柱正骨', notes: '与 MZ 预约确认，正骨过程较刺激', companionContactKey: 'mz' },
          ],
          financeNotes: [
            { key: 'ai-spend-nov', name: '11月个人 AI 模型月开销观察', financeKind: 'ai_spend', occurredAt: '2026-11-26T15:01:00+08:00', amountText: '700~800 USD/月', currency: 'USD', sentimentOrAction: '复用订阅与 DeepSeek Flash 控本', notes: '与父亲核对收支时记录 Google/Anthropic/GPT 交互使用成本', contactKey: 'father' },
          ],
          schedules: [
            { key: 'party-1121', name: '朋友聚会（南京西路 984 号 401）', eventKind: 'personal_activity', startAt: '2026-11-21T14:00:00+08:00', location: '静安区南京西路 984 号 4 楼 401 室', notes: '黑色铁门进，备零食冷切肉', externalCalendarEventId: 'feishu_cal_party_1121', status: 'synced' },
            { key: 'bad-company-leak', name: '[公司] 美设国际物流方案评审', eventKind: 'personal_activity', startAt: '2026-12-02T15:00:00+08:00', notes: '应被硬过滤拒绝' },
          ],
          tasks: [
            { key: 'feishu-ai-renew', name: '确认飞书 AI 会员是否续费', dueAt: '2026-11-25T18:00:00+08:00', externalTaskId: 'dfd3f4b8-4e40-4775-b0e6-d19774a9d6e1' },
          ],
        };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          id: `chatcmpl-g12-${calls}`,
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
  console.log(JSON.stringify({ ok: true, data: { items: [{ guid: 't1', summary: '确认飞书 AI 会员是否续费', due_at: '2026-11-30T18:00:00+08:00' }] } }));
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

const fixture = await mkdtemp(join(tmpdir(), 'mdn-gate12-plife-'));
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

  // Fixed reference clock: 2026-11-30T15:00:00+08:00; upcoming meeting at 15:12:00+08:00 (+12 min!)
  const nowIso = '2026-11-30T15:00:00+08:00';
  const upcomingIso = '2026-11-30T15:12:00+08:00';
  await installStubLarkCli(binDir, larkLogPath, upcomingIso);
  process.env.PATH = `${binDir}:${originalPath}`;

  deepSeekStub = await startDeepSeekPersonalStub();
  process.env.MDN_AIP_BASE_URL = deepSeekStub.baseUrl;
  process.env.MDN_AIP_API_KEY = 'sk-gate12-synthetic-key';

  // Synthetic subs-ledger.json, shows.json, watchlist.md & injected WeChat fixture
  const subsPath = join(fixture, 'subs-ledger.json');
  await writeFile(subsPath, JSON.stringify({
    items: [
      { id: 'openai-pro-200', service: 'ChatGPT Pro 200', amount: '200 USD/月', cycle: '月付', status: 'keep', priority: '-', why: '主力订阅', action: '无' },
      { id: 'saily-esim', service: 'Saily eSIM', amount: '0.99 USD', cycle: '一次性', status: 'watch', priority: 'P2', why: '检查自动充值', action: '在 Saily App 关掉自动充值' },
      { id: 'x-developer', service: 'X API', amount: '20 USD', cycle: '月付', status: 'keep', muted: true, priority: '-', why: '已静音', action: '无' },
    ],
    mail_mute_patterns: [{ pattern: 'cursor.*payment', reason: '用户确认不提醒' }],
  }));

  const showsPath = join(fixture, 'shows.json');
  await writeFile(showsPath, JSON.stringify([
    { name: '特别行动：母狮', active: true, note: 'S03 4K DV&HDR pan.quark.cn/s/0d465f591347' },
    { name: '末日地堡', active: false, note: '已停止追踪 删除网盘内容' },
  ]));

  const watchlistPath = join(fixture, 'watchlist.md');
  await writeFile(watchlistPath, [
    '## 🎬 电影',
    '### ✅ 已入库（4K）',
    '| 电影 | 位置 |',
    '|---|---|',
    '| 穿普拉达的女王2（2026） | `/来自：ClaudeCode/电影/穿普拉达的女王2（2026）/` |',
    '### 🟡 待选（有资源）',
    '| 电影 | 候选链接 |',
    '|---|---|',
    '| 奥德赛（诺兰） | `https://pan.quark.cn/s/7410a8606638` |',
  ].join('\n'));

  const injectedPath = join(fixture, 'injected.json');
  await writeFile(injectedPath, JSON.stringify({
    wechatThreads: [{ sourceChannel: 'wechat', chatId: 'a30283184', chatTitle: 'MZ', isGroup: false, transcript: '正骨 + 狂犬疫苗' }],
    calendarEvents: [{ eventId: 'feishu_cal_party_1121', summary: '朋友聚会（南京西路 984 号 401）', startAt: '2026-11-21T14:00:00+08:00' }],
    openTasks: [{ taskId: 'dfd3f4b8-4e40-4775-b0e6-d19774a9d6e1', summary: '确认飞书 AI 会员是否续费' }],
  }));

  // 1. Boot PersonalLife 0.2.0 Gateway + Effects
  const manifestPath = execFileSync(
    process.execPath,
    [join(personalFoundryDir, 'package-installation.mjs'), engineDirectory, pkgDir],
    { encoding: 'utf8' },
  ).trim();
  const installation = await loadInstallation(manifestPath);
  const { model } = installation;
  assert.equal(model.document.id, 'PersonalLife');
  assert.equal(model.document.version, '0.2.0');

  db = new Database(
    databaseUrl,
    'eigos_personal_g12_' + randomUUID().replaceAll('-', ''),
    installation.runtimeId('personal-gate12'),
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
  // 12.1 DRY-RUN + APPLY + IDEMPOTENT RE-RUN OF PERSONAL LIFE GRAPH SYNC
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
    subsLedgerPath: subsPath,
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
  assert.equal(apply1.overview.counts.circles, 3);
  assert.equal(apply1.overview.counts.contacts, 4);
  assert.equal(apply1.overview.counts.pets, 1);
  assert.equal(apply1.overview.counts.subscriptions, 4); // 3 ledger items + 1 cursor muted rule
  assert.equal(apply1.overview.counts.places, 2);
  assert.equal(apply1.overview.counts.homeMaintenance, 1);
  assert.equal(apply1.overview.counts.healthLogs, 1);
  assert.equal(apply1.overview.counts.mediaItems, 4); // 2 shows + 2 movies
  assert.equal(apply1.overview.counts.financeNotes, 1);
  assert.equal(apply1.overview.counts.schedules, 1, '[公司] 美设国际物流必须被过滤拒绝');
  assert.equal(apply1.overview.counts.tasks, 1);

  // Idempotent 2nd run -> exact same counts!
  const apply2 = await runPersonalLifeSync({ ...syncBaseOpts, mode: 'apply' });
  assert.deepEqual(apply2.overview.counts, apply1.overview.counts, '二次运行必须 100% 幂等无重复对象');
  verifiedCases.push('12.1-full-12-object-personal-graph-extraction-and-idempotency');

  // =========================================================================
  // 12.2 MACHINERY STATE MACHINES: PersonalSubscription & PersonalMediaItem
  // =========================================================================
  const subs = (await api('/ontology/functions', { function: 'ListPersonalSubscriptions', input: {} })).data;
  const saily = subs.items.find(s => s.name.includes('Saily'));
  assert.equal(saily.status, 'watch');
  assert.equal((await api('/ontology/actions', {
    action: 'UpdatePersonalSubscriptionStatus',
    requestId: 'g12-sub-cancel-pending',
    input: { subscription: saily.ref, expectedRevision: saily.revision, status: 'cancel_pending', recommendedAction: '立即去 Saily App 取消自动续费' },
  })).status, 200);

  const media = (await api('/ontology/functions', { function: 'ListPersonalMediaItems', input: {} })).data;
  const odyssey = media.items.find(m => m.name.includes('奥德赛'));
  assert.equal(odyssey.watchStatus, 'candidate_wanted');
  assert.equal((await api('/ontology/actions', {
    action: 'UpdatePersonalMediaStatus',
    requestId: 'g12-med-in-quark',
    input: { mediaItem: odyssey.ref, expectedRevision: odyssey.revision, watchStatus: 'available_in_quark', qualitySpec: '4K DV' },
  })).status, 200);
  assert.equal((await api('/ontology/actions', {
    action: 'UpdatePersonalMediaStatus',
    requestId: 'g12-med-done',
    input: { mediaItem: odyssey.ref, expectedRevision: odyssey.revision + 1, watchStatus: 'completed' },
  })).status, 200);
  const badMedTerm = await api('/ontology/actions', {
    action: 'UpdatePersonalMediaStatus',
    requestId: 'g12-med-term-bad',
    input: { mediaItem: odyssey.ref, expectedRevision: odyssey.revision + 2, watchStatus: 'tracking' },
  });
  assert(badMedTerm.status >= 400, 'PersonalMediaItem 终态 completed 不可再变更');
  verifiedCases.push('12.2-subscription-and-media-machinery-lifecycle');

  // =========================================================================
  // 12.3 self_notify HARD SECURITY LOCK + ALL MIGRATED LIFE AUTOMATIONS
  // =========================================================================
  // External userId / chatId MUST be hard-blocked on self_notify!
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
  assert(badSelfUser.status >= 400, 'self_notify 必须硬拦截非本人 userId');
  assert.equal(await drainEffects(), 0, '越权 self_notify 不得产生 Effect');

  const autoBase = {
    mode: 'apply',
    personalHomeDir,
    personalGatewayUrl: gatewayUrl,
    personalToken: 'tok-personal-g12',
    companyHomeDir,
    companyGatewayUrl: 'http://127.0.0.1:4780',
    companyToken: null,
    skipGmail: true,
    skipMediaSync: true,
    nowIso,
  };

  // A. meeting-reminder (+12 min event -> 1 self_notify Effect!)
  const mr1 = await runLifeAutomation({ ...autoBase, job: 'meeting-reminder' });
  assert.equal(mr1.silent, false);
  assert.equal(mr1.upcomingCount, 1);
  assert.equal(await drainEffects(), 1, 'meeting-reminder 应经 action_effects 执行 1 次自提醒');
  // Idempotent 2nd call -> 0 new effects!
  await runLifeAutomation({ ...autoBase, job: 'meeting-reminder' });
  assert.equal(await drainEffects(), 0, '同场会议 15 分钟提醒二次运行不得重复发消息');

  // B. subs-alert (Saily is now cancel_pending -> 1 self_notify Effect!)
  const sa = await runLifeAutomation({ ...autoBase, job: 'subs-alert' });
  assert.equal(sa.silent, false);
  assert.equal(await drainEffects(), 1, 'subs-alert 应经 action_effects 推送待取消订阅提醒');

  // C. morning-brief -> 1 self_notify Effect!
  const mb = await runLifeAutomation({ ...autoBase, job: 'morning-brief' });
  assert.equal(mb.silent, false);
  assert.equal(await drainEffects(), 1, 'morning-brief 应经 action_effects 推送晨间摘要');

  // D. media-hunt silent vs alert
  const mhSilent = await runLifeAutomation({ ...autoBase, job: 'media-hunt', injectedScriptOutput: '[SILENT]' });
  assert.equal(mhSilent.silent, true);
  assert.equal(await drainEffects(), 0, '无缺集变化时 media-hunt 必须完全静默');

  const mhAlert = await runLifeAutomation({ ...autoBase, job: 'media-hunt', injectedScriptOutput: '发现缺集：特别行动：母狮 S03E08 已转存归位' });
  assert.equal(mhAlert.silent, false);
  assert.equal(await drainEffects(), 1, '有新转存/缺集时 media-hunt 应经 action_effects 推送通知');

  const larkLog = JSON.parse(await readFile(larkLogPath, 'utf8'));
  assert.equal(larkLog.imCalls.length, 4, '总计 4 条通知全部经 Foundry Effects 执行');
  for (const callArgs of larkLog.imCalls) {
    assert(callArgs.includes('--as') && callArgs.includes('bot') && callArgs.includes('ou_4b8ba6507b5ea5139fd994fe470d47e0'));
  }
  const dispatches = (await api('/ontology/functions', { function: 'ListPersonalExternalDispatches', input: {} })).data;
  assert.equal(dispatches.dispatchedCount, 4, '全部 4 条自提醒 ExternalDispatch 必须回调进入 dispatched');
  verifiedCases.push('12.3-self-notify-security-lock-and-all-migrated-life-automations');

  console.log(JSON.stringify({
    status: 'PASS',
    gate: 'Gate 12: PersonalLife 0.2.0 Full 12-Object Graph, Machinery & Migrated Life Automations',
    definitionDigest: model.digest,
    overviewCounts: apply1.overview.counts,
    selfNotificationsExecutedViaEffects: larkLog.imCalls.length,
    verifiedCases,
  }, null, 2));
} finally {
  process.env.PATH = originalPath;
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (server) await new Promise(r => server.close(() => r()));
  if (deepSeekStub?.server) await new Promise(r => deepSeekStub.server.close(() => r()));
  if (db) await db.close().catch(() => {});
  if (containerId) {
    try { execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' }); } catch { /* ignore */ }
  }
  await rm(fixture, { recursive: true, force: true }).catch(() => {});
}
