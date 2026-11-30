import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALL_SECURITY_GROUPS,
  configureNativeFoundrySecurity,
  createDbPolicyReader,
  createPolicyMiddleware,
  datasourceIngestGrants,
  propertySecurityGrants,
} from '../deploy/resident-host.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mdnFoundryDir = resolve(scriptDir, '..');
const personalFoundryDir = resolve(mdnFoundryDir, '..', 'personal-foundry');
const engineDirectory = process.argv[2] ? resolve(process.argv[2]) : null;
if (!engineDirectory) {
  throw new Error('用法: node mdn-foundry/sync/verify-action-effects.mjs <FOUNDRY_DIST_ENGINE_DIR>');
}

const fromEngine = relPath => import(pathToFileURL(resolve(engineDirectory, relPath)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async pkg => import(pathToFileURL(engineRequire.resolve(pkg)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Automation },
  { Access, businessGrants, setGrants },
  { createHostApp },
  { readConfig },
  expressModule,
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/automation.js'),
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
    containerId = 'mdn-gate11-effects-' + randomUUID().slice(0, 12);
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
    throw new Error('Gate 11 仅允许使用回环地址 127.0.0.1 且口令为 synthetic-only 的临时 PostgreSQL 17');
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

async function installFullStubConnectors(binDir, logPath) {
  await mkdir(binDir, { recursive: true });
  await writeFile(logPath, JSON.stringify({ feishuCalls: [], gwsCalls: [] }, null, 2));

  const larkPath = join(binDir, 'lark-cli');
  const larkScript = `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const logPath = ${JSON.stringify(logPath)};
const args = process.argv.slice(2);
const db = JSON.parse(readFileSync(logPath, 'utf8'));
const idx = db.feishuCalls.length + 1;
db.feishuCalls.push({ idx, args });
writeFileSync(logPath, JSON.stringify(db, null, 2));

const domain = args[0];
const op = args[1];
if (domain === 'calendar' && op === '+create') {
  console.log(JSON.stringify({ ok: true, data: { event: { event_id: 'fcal_evt_' + idx } } }));
} else if (domain === 'calendar' && (op === '+update' || op === '+delete')) {
  const eid = args[args.indexOf('--event-id') + 1] || ('fcal_evt_' + idx);
  console.log(JSON.stringify({ ok: true, data: { event_id: eid } }));
} else if (domain === 'task' && op === '+create') {
  console.log(JSON.stringify({ ok: true, data: { task: { guid: 'ftask_' + idx } } }));
} else if (domain === 'task' && (op === '+complete' || op === '+reopen')) {
  const tid = args[args.indexOf('--task-id') + 1] || ('ftask_' + idx);
  console.log(JSON.stringify({ ok: true, data: { guid: tid } }));
} else if (domain === 'mail' && op === '+draft-create') {
  console.log(JSON.stringify({ ok: true, data: { draft_id: 'fmail_draft_' + idx } }));
} else if (domain === 'mail' && op === '+send') {
  if (!args.includes('--confirm-send')) {
    console.error('mail +send missing --confirm-send');
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, data: { message_id: 'fmail_msg_' + idx } }));
} else if (domain === 'im' && op === '+messages-send') {
  console.log(JSON.stringify({ ok: true, data: { message_id: 'fim_msg_' + idx } }));
} else if (domain === 'docs' && op === '+create') {
  console.log(JSON.stringify({ ok: true, data: { document: { document_id: 'fdoc_' + idx } } }));
} else if (domain === 'drive' && op === '+create-folder') {
  console.log(JSON.stringify({ ok: true, data: { token: 'fdir_' + idx } }));
} else if (domain === 'drive' && op === '+member-add') {
  console.log(JSON.stringify({ ok: true, data: { file_token: 'fshare_' + idx } }));
} else {
  console.error('Unexpected lark-cli args: ' + args.join(' '));
  process.exit(1);
}
`;
  await writeFile(larkPath, larkScript, { encoding: 'utf8', mode: 0o755 });
  await chmod(larkPath, 0o755);

  const gwsBridgePath = join(binDir, 'gws_bridge.py');
  const gwsScript = `#!/usr/bin/env python3
import json, sys
log_path = ${JSON.stringify(logPath)}
args = sys.argv[1:]
with open(log_path, 'r', encoding='utf-8') as f:
    db = json.load(f)
idx = len(db['gwsCalls']) + 1
db['gwsCalls'].append({'idx': idx, 'args': args})
with open(log_path, 'w', encoding='utf-8') as f:
    json.dump(db, f, indent=2)

svc = args[0] if len(args) > 0 else ''
if svc == 'calendar':
    print(json.dumps({'id': f'gcal_evt_{idx}'}))
elif svc == 'gmail':
    print(json.dumps({'id': f'gmail_obj_{idx}', 'message': {'id': f'gmail_msg_{idx}'}}))
elif svc == 'drive':
    print(json.dumps({'id': f'gdrive_obj_{idx}'}))
else:
    sys.stderr.write('Unexpected gws args: ' + ' '.join(args) + '\\n')
    sys.exit(1)
`;
  await writeFile(gwsBridgePath, gwsScript, { encoding: 'utf8', mode: 0o755 });
  await chmod(gwsBridgePath, 0o755);

  return { larkPath, gwsBridgePath };
}

const fixture = await mkdtemp(join(tmpdir(), 'mdn-gate11-effects-'));
const originalPath = process.env.PATH ?? '';
const savedEnv = {
  MDN_GWS_BRIDGE_PATH: process.env.MDN_GWS_BRIDGE_PATH,
  MDN_EFFECT_CALLBACK_URL: process.env.MDN_EFFECT_CALLBACK_URL,
  MDN_EFFECT_CALLBACK_TOKEN: process.env.MDN_EFFECT_CALLBACK_TOKEN,
  PERSONAL_EFFECT_CALLBACK_URL: process.env.PERSONAL_EFFECT_CALLBACK_URL,
  PERSONAL_EFFECT_CALLBACK_TOKEN: process.env.PERSONAL_EFFECT_CALLBACK_TOKEN,
};

let mdnDb;
let personalDb;
let mdnServer;
let personalServer;
let containerId;

try {
  const pgInfo = await ensurePostgres();
  containerId = pgInfo.containerId;
  const databaseUrl = pgInfo.url;

  const mdnPkgDir = join(fixture, 'mdn-pkg');
  const personalPkgDir = join(fixture, 'personal-pkg');
  const binDir = join(fixture, 'bin');
  const logPath = join(fixture, 'connector-calls.json');

  const { gwsBridgePath } = await installFullStubConnectors(binDir, logPath);
  process.env.PATH = `${binDir}:${originalPath}`;
  process.env.MDN_GWS_BRIDGE_PATH = gwsBridgePath;

  // -------------------------------------------------------------------------
  // Boot Instance A: MDNCompany 0.3.0 (PG schema eigos_g11_*)
  // -------------------------------------------------------------------------
  const mdnManifest = execFileSync(
    process.execPath,
    [join(mdnFoundryDir, 'package-installation.mjs'), engineDirectory, mdnPkgDir],
    { encoding: 'utf8' },
  ).trim();
  const mdnInstallation = await loadInstallation(mdnManifest);
  const mdnModel = mdnInstallation.model;
  const mdnOntologyId = mdnModel.document.id;
  const matrix = JSON.parse(await readFile(join(mdnFoundryDir, 'pa', 'mcp-permissions-matrix.json'), 'utf8'));
  assert.equal(matrix.ontology.definitionDigest, mdnModel.digest);

  mdnDb = new Database(
    databaseUrl,
    'eigos_g11_' + randomUUID().replaceAll('-', ''),
    mdnInstallation.runtimeId('mdn-gate11-effects'),
  );
  await mdnDb.initialize();
  const mdnPub = { owner: 'mdn-g11-publisher', scopes: [] };
  await setGrants(mdnDb, mdnPub.owner, [{ resource: mdnOntologyId, permission: 'manage_definition' }]);
  const mdnCapabilities = mdnInstallation.assemble(mdnDb);
  const mdnMetadata = new Metadata(mdnDb, mdnOntologyId);
  await mdnMetadata.publish(mdnModel.document, mdnCapabilities, await Access.load(mdnDb, mdnPub));

  const mdnOwner = 'sonic';
  await setGrants(mdnDb, mdnOwner, [
    ...businessGrants(mdnModel),
    ...propertySecurityGrants(mdnOntologyId),
    ...datasourceIngestGrants(mdnOntologyId, mdnModel),
    { resource: mdnOntologyId, permission: 'edit_definition' },
    { resource: mdnOntologyId, permission: 'manage_definition' },
  ]);
  await configureNativeFoundrySecurity(mdnDb, mdnOntologyId, {
    memberships: [{ subject: mdnOwner, groups: [...ALL_SECURITY_GROUPS] }],
  });

  const mdnPrincipals = new Map([
    ['tok-operator', { owner: mdnOwner, scopes: matrix.profiles.operator.oauthScopes, clientId: 'sonic-operator' }],
    ['tok-crm-sync', { owner: mdnOwner, scopes: matrix.profiles.crm_sync.oauthScopes, clientId: 'crm-sync-ingest' }],
    ['tok-sales-ro', { owner: mdnOwner, scopes: matrix.profiles.pa_sales_readonly.oauthScopes, clientId: 'pa-sales-readonly' }],
    ['tok-curator', { owner: mdnOwner, scopes: matrix.profiles.pa_curator.oauthScopes, clientId: 'pa-curator-internal' }],
  ]);
  const verifyMdnToken = async tok => {
    const p = mdnPrincipals.get(tok);
    if (!p) throw new Error('Invalid MDN token');
    return p;
  };
  const mdnGatewayHost = createHostApp(
    readConfig({
      DATABASE_URL: databaseUrl,
      EIGOS_AUTH_MODE: 'development',
      EIGOS_DEV_TOKEN: 'unused-gate11-mdn-dev-token-'.repeat(2),
      PUBLIC_URL: 'http://127.0.0.1',
    }),
    mdnDb,
    mdnCapabilities,
    mdnOntologyId,
    verifyMdnToken,
  );
  const mdnApp = express();
  mdnApp.use(express.json({ limit: '2mb' }));
  mdnApp.use(
    createPolicyMiddleware(verifyMdnToken, matrix, mdnOntologyId, mdnModel.document.version, {
      dbReader: createDbPolicyReader(mdnDb, mdnGatewayHost.metadata, mdnOntologyId),
      model: mdnModel,
    }),
  );
  mdnApp.use(mdnGatewayHost.app);
  mdnServer = mdnApp.listen(0, '127.0.0.1');
  await once(mdnServer, 'listening');
  const mdnUrl = `http://127.0.0.1:${mdnServer.address().port}`;
  process.env.MDN_EFFECT_CALLBACK_URL = mdnUrl;
  process.env.MDN_EFFECT_CALLBACK_TOKEN = 'tok-operator';
  const mdnAutomation = new Automation(mdnDb, mdnMetadata, mdnCapabilities.actions);

  // -------------------------------------------------------------------------
  // Boot Instance B: PersonalLife 0.1.0 (PG schema personal_g11_*)
  // -------------------------------------------------------------------------
  const personalManifest = execFileSync(
    process.execPath,
    [join(personalFoundryDir, 'package-installation.mjs'), engineDirectory, personalPkgDir],
    { encoding: 'utf8' },
  ).trim();
  const personalInstallation = await loadInstallation(personalManifest);
  const personalModel = personalInstallation.model;
  const personalOntologyId = personalModel.document.id;

  personalDb = new Database(
    databaseUrl,
    'eigos_personal_g11_' + randomUUID().replaceAll('-', ''),
    personalInstallation.runtimeId('personal-gate11-effects'),
  );
  await personalDb.initialize();
  const personalPub = { owner: 'personal-g11-publisher', scopes: [] };
  await setGrants(personalDb, personalPub.owner, [{ resource: personalOntologyId, permission: 'manage_definition' }]);
  const personalCapabilities = personalInstallation.assemble(personalDb);
  const personalMetadata = new Metadata(personalDb, personalOntologyId);
  await personalMetadata.publish(
    personalModel.document,
    personalCapabilities,
    await Access.load(personalDb, personalPub),
  );

  const personalOwner = 'sonic-personal';
  await setGrants(personalDb, personalOwner, [
    ...businessGrants(personalModel),
    { resource: personalOntologyId, permission: 'edit_definition' },
    { resource: personalOntologyId, permission: 'manage_definition' },
  ]);
  const personalPrincipals = new Map([
    [
      'tok-personal',
      {
        owner: personalOwner,
        scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'],
        clientId: 'personal-operator',
      },
    ],
  ]);
  const personalGatewayHost = createHostApp(
    readConfig({
      DATABASE_URL: databaseUrl,
      EIGOS_AUTH_MODE: 'development',
      EIGOS_DEV_TOKEN: 'unused-gate11-personal-dev-'.repeat(2),
      PUBLIC_URL: 'http://127.0.0.1',
    }),
    personalDb,
    personalCapabilities,
    personalOntologyId,
    async tok => {
      const p = personalPrincipals.get(tok);
      if (!p) throw new Error('Invalid Personal token');
      return p;
    },
  );
  personalServer = personalGatewayHost.app.listen(0, '127.0.0.1');
  await once(personalServer, 'listening');
  const personalUrl = `http://127.0.0.1:${personalServer.address().port}`;
  process.env.PERSONAL_EFFECT_CALLBACK_URL = personalUrl;
  process.env.PERSONAL_EFFECT_CALLBACK_TOKEN = 'tok-personal';
  const personalAutomation = new Automation(personalDb, personalMetadata, personalCapabilities.actions);

  const makeApi = (baseUrl, defaultTok) => async (path, body, token = defaultTok) => {
    const res = await fetch(baseUrl + path, {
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
  };

  const mdnApi = makeApi(mdnUrl, 'tok-operator');
  const personalApi = makeApi(personalUrl, 'tok-personal');

  async function drainEffects(effects) {
    let count = 0;
    while (await effects.runOne()) count += 1;
    return count;
  }

  async function drainAutomation(automation) {
    await automation.scanProcessRules();
    let count = 0;
    while (await automation.runOne()) count += 1;
    return count;
  }

  // Seed base Organization + Person in MDNCompany
  assert.equal((await mdnApi('/ontology/actions', {
    action: 'RegisterOrganization',
    requestId: 'g11-seed-org',
    input: { id: 'org-mandonothing', name: 'ManDoNothing', orgRole: 'internal' },
  })).status, 200);
  assert.equal((await mdnApi('/ontology/actions', {
    action: 'RegisterPerson',
    requestId: 'g11-seed-person',
    input: { id: 'person-sonic', name: 'Sonic', organization: { type: 'Organization', id: 'org-mandonothing' } },
  })).status, 200);

  // Provision Tier 2 Automate Workflows + Process Rules on BOTH instances!
  const mdnWf = await mdnApi('/ontology/services/save_workflow', {
    revision: 0,
    name: 'ExecuteApprovedExternalDispatchWorkflow',
    description: 'Tier 2 外部动作单获批后自动入盒执行',
    steps: [
      {
        name: 'EnqueueApprovedExternalEffect',
        action: 'ExecuteApprovedExternalDispatch',
        input: { dispatch: { object: true }, expectedRevision: { property: '$revision' } },
      },
    ],
  });
  assert.equal(mdnWf.status, 200, `MDN save_workflow failed: ${JSON.stringify(mdnWf)}`);
  assert.equal((await mdnApi('/ontology/services/publish_workflow', {
    id: mdnWf.data.id,
    revision: mdnWf.data.revision,
    targetType: 'ExternalDispatch',
  })).status, 200);
  assert.equal((await mdnApi('/ontology/services/save_rule', {
    revision: 0,
    name: 'ApprovedExternalDispatchRule',
    enabled: true,
    process: { type: 'ExternalDispatchStatusLog', to: 'approved' },
    workflow: mdnWf.data.id,
  })).status, 200);

  const personalWf = await personalApi('/ontology/services/save_workflow', {
    revision: 0,
    name: 'ExecuteApprovedPersonalDispatchWorkflow',
    description: '个人 Tier 2 外部动作单获批后自动入盒执行',
    steps: [
      {
        name: 'ExecuteApprovedPersonalDispatchStep',
        action: 'ExecuteApprovedPersonalDispatch',
        input: { dispatch: { object: true }, expectedRevision: { property: '$revision' } },
      },
    ],
  });
  assert.equal(personalWf.status, 200, `Personal save_workflow failed: ${JSON.stringify(personalWf)}`);
  assert.equal((await personalApi('/ontology/services/publish_workflow', {
    id: personalWf.data.id,
    revision: personalWf.data.revision,
    targetType: 'PersonalExternalDispatch',
  })).status, 200);
  assert.equal((await personalApi('/ontology/services/save_rule', {
    revision: 0,
    name: 'ApprovedPersonalExternalDispatchRule',
    enabled: true,
    process: { type: 'PersonalExternalDispatchStatusLog', to: 'approved' },
    workflow: personalWf.data.id,
  })).status, 200);

  const verifiedCases = [];

  // =========================================================================
  // 11.1 MDNCompany Tier 1 Auto Effects — ALL 14 Feishu + GWS Tier 1 Operations
  // =========================================================================
  const tier1Cases = [
    { key: 't1-fcal-create', name: '新建飞书日历', connector: 'feishu_calendar', operation: 'calendar_create', payload: { calendarId: 'primary', summary: '[公司] 飞书日历测试', startAt: '2026-12-05T10:00:00+08:00', endAt: '2026-12-05T11:00:00+08:00' } },
    { key: 't1-fcal-update', name: '改期飞书日历', connector: 'feishu_calendar', operation: 'calendar_update', payload: { calendarId: 'primary', eventId: 'fcal_evt_1', summary: '[公司] 飞书日历改期', startAt: '2026-12-05T14:00:00+08:00', endAt: '2026-12-05T15:00:00+08:00' } },
    { key: 't1-fcal-delete', name: '取消飞书日历', connector: 'feishu_calendar', operation: 'calendar_delete', payload: { calendarId: 'primary', eventId: 'fcal_evt_1' } },
    { key: 't1-ftask-create', name: '新建飞书任务', connector: 'feishu_task', operation: 'task_create', payload: { summary: '准备美设货代专题 PDF', dueAt: '2026-12-06T18:00:00+08:00' } },
    { key: 't1-ftask-complete', name: '完成飞书任务', connector: 'feishu_task', operation: 'task_complete', payload: { taskId: 'ftask_4' } },
    { key: 't1-ftask-reopen', name: '重开飞书任务', connector: 'feishu_task', operation: 'task_reopen', payload: { taskId: 'ftask_4' } },
    { key: 't1-fmail-draft', name: '新建飞书邮件草稿', connector: 'feishu_mail', operation: 'mail_draft', payload: { to: ['client@example.com'], subject: '货代专题介绍草稿', body: '请审阅附件草稿' } },
    { key: 't1-fdoc-create', name: '新建飞书云文档', connector: 'feishu_docs', operation: 'doc_create', payload: { title: 'ManDoNothing 货代专题介绍', content: '# 货代 AI 作业体系' } },
    { key: 't1-fdrive-dir', name: '新建飞书云盘目录', connector: 'feishu_drive', operation: 'drive_create_folder', payload: { name: '美设国际物流交付包' } },
    { key: 't1-gcal-create', name: '新建 Google 日历', connector: 'gws_calendar', operation: 'calendar_create', payload: { calendarId: 'primary', summary: '[公司] GWS 日历测试', startAt: '2026-12-07T10:00:00+08:00', endAt: '2026-12-07T11:00:00+08:00' } },
    { key: 't1-gcal-update', name: '改期 Google 日历', connector: 'gws_calendar', operation: 'calendar_update', payload: { calendarId: 'primary', eventId: 'gcal_evt_1', summary: '[公司] GWS 日历改期', startAt: '2026-12-07T15:00:00+08:00', endAt: '2026-12-07T16:00:00+08:00' } },
    { key: 't1-gcal-delete', name: '取消 Google 日历', connector: 'gws_calendar', operation: 'calendar_delete', payload: { calendarId: 'primary', eventId: 'gcal_evt_1' } },
    { key: 't1-gmail-draft', name: '新建 Gmail 草稿', connector: 'gws_gmail', operation: 'mail_draft', payload: { to: ['partner@example.com'], subject: 'Operation Front Draft', body: 'Draft proposal' } },
    { key: 't1-gdrive-dir', name: '新建 Google Drive 目录', connector: 'gws_drive', operation: 'drive_create_folder', payload: { name: 'MDN Freight Artifacts' } },
  ];

  for (const tc of tier1Cases) {
    const res = await mdnApi('/ontology/actions', {
      action: 'RequestSelfExternalAction',
      requestId: `g11-req-${tc.key}`,
      input: {
        dedupeKey: tc.key,
        name: tc.name,
        connector: tc.connector,
        operation: tc.operation,
        targetSummary: tc.name,
        payloadJson: JSON.stringify(tc.payload),
        ownerPerson: { type: 'Person', id: 'person-sonic' },
        dataScope: 'company_internal',
      },
    });
    assert.equal(res.status, 200, `Tier 1 ${tc.key} failed: ${JSON.stringify(res)}`);
  }

  // Drain Foundry Effects -> all 14 execute via stub lark-cli & gws_bridge.py and callback receipts!
  const tier1Executed = await drainEffects(mdnCapabilities.effects);
  assert.equal(tier1Executed, 14, `应通过 Foundry Effects 执行全部 14 个 Tier 1 动作，实际 ${tier1Executed}`);

  const dispatchesAfterT1 = await mdnApi('/ontology/functions', {
    function: 'ListExternalDispatches',
    input: { governanceTier: 'tier1_auto' },
  });
  assert.equal(dispatchesAfterT1.status, 200);
  assert.equal(dispatchesAfterT1.data.dispatchedCount, 14, '全部 14 条 Tier 1 ExternalDispatch 必须回调进入 dispatched');
  assert.equal(dispatchesAfterT1.data.queuedCount, 0);

  const logsAfterT1 = await mdnApi('/ontology/query', { query: { type: 'ExternalDispatchStatusLog' } });
  assert(logsAfterT1.data.items.length >= 28, 'ExternalDispatchStatusLog 应记录 queued -> dispatched 状态跃迁');
  verifiedCases.push('11.1-mdn-all-14-tier1-feishu-and-gws-action-effects');

  // =========================================================================
  // 11.2 Tier 1 Security Guard: Tier 2 ops & external-attendee calendar blocked on RequestSelfExternalAction
  // =========================================================================
  const forbiddenTier1Attempts = [
    { key: 'bad-im', connector: 'feishu_im', operation: 'im_send', payload: { chatId: 'oc_123', text: '未经审批外发' } },
    { key: 'bad-fmail', connector: 'feishu_mail', operation: 'mail_send', payload: { to: ['ext@client.com'], subject: '外发', body: 'hi' } },
    { key: 'bad-gmail', connector: 'gws_gmail', operation: 'mail_send', payload: { to: ['ext@client.com'], subject: '外发', body: 'hi' } },
    { key: 'bad-share', connector: 'feishu_drive', operation: 'drive_share', payload: { token: 'doc1', memberId: 'ou_ext', perm: 'view' } },
    {
      key: 'bad-cal-attendees',
      connector: 'feishu_calendar',
      operation: 'calendar_create',
      payload: { calendarId: 'primary', summary: '含外部参会人', startAt: '2026-12-08T10:00:00+08:00', endAt: '2026-12-08T11:00:00+08:00', attendeeIds: ['ou_external_1'] },
    },
    {
      key: 'bad-gcal-attendees',
      connector: 'gws_calendar',
      operation: 'calendar_create',
      payload: { calendarId: 'primary', summary: '含外部邮箱邀请', startAt: '2026-12-08T12:00:00+08:00', endAt: '2026-12-08T13:00:00+08:00', attendees: ['ext@client.com'] },
    },
  ];
  for (const bad of forbiddenTier1Attempts) {
    const res = await mdnApi('/ontology/actions', {
      action: 'RequestSelfExternalAction',
      requestId: `g11-forbid-${bad.key}`,
      input: {
        dedupeKey: bad.key,
        name: `非法越权-${bad.key}`,
        connector: bad.connector,
        operation: bad.operation,
        targetSummary: bad.key,
        payloadJson: JSON.stringify(bad.payload),
        ownerPerson: { type: 'Person', id: 'person-sonic' },
      },
    });
    assert(res.status >= 400, `Tier 1 必须拦截高风险操作 ${bad.key}，实际 HTTP ${res.status}`);
  }
  assert.equal(await drainEffects(mdnCapabilities.effects), 0, '被拦截的 Tier 1 越权操作不得产生任何 action_effects');
  verifiedCases.push('11.2-tier1-hard-blocks-all-tier2-and-external-attendee-writes');

  // =========================================================================
  // 11.3 Tier 2 HITL Governance + Foundry Automate ApprovedExternalDispatchRule
  // =========================================================================
  const tier2Specs = [
    { key: 't2-im-send', name: '外发飞书群通知', connector: 'feishu_im', operation: 'im_send', payload: { chatId: 'oc_client_group', text: '货代专题 PDF 已更新，请查收' } },
    { key: 't2-fmail-send', name: '外发飞书客户邮件', connector: 'feishu_mail', operation: 'mail_send', payload: { to: ['franziska@meishe.example'], subject: 'ManDoNothing 货代方案', body: '请查收最新 PDF/HTML 方案' } },
    { key: 't2-fcal-invite', name: '发飞书外部会议邀请', connector: 'feishu_calendar', operation: 'calendar_invite', payload: { calendarId: 'primary', summary: '[公司] 美设方案评审', startAt: '2026-12-09T15:00:00+08:00', endAt: '2026-12-09T16:00:00+08:00', attendeeIds: ['ou_franziska'] } },
    { key: 't2-gmail-send', name: '外发 Gmail 客户邮件', connector: 'gws_gmail', operation: 'mail_send', payload: { to: ['partner@global.example'], subject: 'Operation Front Intro', body: 'Hello from ManDoNothing' } },
    { key: 't2-fdrive-reject', name: '外部共享云盘（将被驳回）', connector: 'feishu_drive', operation: 'drive_share', payload: { token: 'fdir_9', memberId: 'ou_unknown', perm: 'edit' } },
  ];

  const stagedRefs = [];
  for (const sp of tier2Specs) {
    const res = await mdnApi('/ontology/actions', {
      action: 'StageExternalDispatch',
      requestId: `g11-stage-${sp.key}`,
      input: {
        dedupeKey: sp.key,
        name: sp.name,
        connector: sp.connector,
        operation: sp.operation,
        targetSummary: sp.name,
        payloadJson: JSON.stringify(sp.payload),
        ownerPerson: { type: 'Person', id: 'person-sonic' },
      },
    });
    assert.equal(res.status, 200, `StageExternalDispatch(${sp.key}) failed: ${JSON.stringify(res)}`);
    stagedRefs.push({ key: sp.key, ref: res.data });
  }

  // Verify ZERO effects enqueued before approval!
  assert.equal(await drainEffects(mdnCapabilities.effects), 0, 'StageExternalDispatch 未审批前严禁产生任何 action_effects');

  const pendingT2 = await mdnApi('/ontology/functions', {
    function: 'ListExternalDispatches',
    input: { status: 'pending_approval' },
  });
  assert.equal(pendingT2.data.count, 5);

  // Attempt to execute BEFORE approval MUST fail!
  const firstRow = pendingT2.data.items.find(i => i.dedupeKey === 't2-im-send');
  const earlyExec = await mdnApi('/ontology/actions', {
    action: 'ExecuteApprovedExternalDispatch',
    requestId: 'g11-early-exec',
    input: { dispatch: firstRow.ref, expectedRevision: firstRow.revision },
  });
  assert(earlyExec.status >= 400, `未审批的 Tier 2 动作单严禁执行，实际 HTTP ${earlyExec.status}`);

  // Reject #5 (drive_share)
  const rejectRow = pendingT2.data.items.find(i => i.dedupeKey === 't2-fdrive-reject');
  assert.equal((await mdnApi('/ontology/actions', {
    action: 'RejectExternalDispatch',
    requestId: 'g11-reject-share',
    input: { dispatch: rejectRow.ref, expectedRevision: rejectRow.revision, approvalNote: '禁止向未知外部账号授予 edit 权限' },
  })).status, 200);

  // Approve #1-#4 -> let Foundry Automate ApprovedExternalDispatchRule automatically enqueue all 4 Effects!
  for (const key of ['t2-im-send', 't2-fmail-send', 't2-fcal-invite', 't2-gmail-send']) {
    const row = pendingT2.data.items.find(i => i.dedupeKey === key);
    const appRes = await mdnApi('/ontology/actions', {
      action: 'ApproveExternalDispatch',
      requestId: `g11-approve-${key}`,
      input: { dispatch: row.ref, expectedRevision: row.revision, approvalNote: 'Sonic 人工确认放行' },
    });
    assert.equal(appRes.status, 200, `ApproveExternalDispatch(${key}) failed: ${JSON.stringify(appRes)}`);
  }

  // Trigger Foundry Automate Process Rule (ExternalDispatchStatusLog -> approved -> ExecuteApprovedExternalDispatchWorkflow)
  const autoRuns = await drainAutomation(mdnAutomation);
  assert.equal(autoRuns, 4, `Automate 应自动触发 4 次 ExecuteApprovedExternalDispatchWorkflow，实际 ${autoRuns}`);

  // Drain Foundry Effects -> executes all 4 approved Tier 2 dispatches (and 0 rejected)!
  const tier2Executed = await drainEffects(mdnCapabilities.effects);
  assert.equal(tier2Executed, 4, `应执行 4 条已批准的 Tier 2 Effect，实际 ${tier2Executed}`);

  const afterT2 = await mdnApi('/ontology/functions', {
    function: 'ListExternalDispatches',
    input: { governanceTier: 'tier2_hitl' },
  });
  assert.equal(afterT2.data.dispatchedCount, 4, '4 条已批 Tier 2 外部动作单必须进入 dispatched');
  assert.equal(afterT2.data.items.filter(i => i.status === 'rejected').length, 1, '被驳回的 drive_share 必须保持 rejected');

  const callsLog = JSON.parse(await readFile(logPath, 'utf8'));
  assert(callsLog.feishuCalls.some(c => c.args.includes('+send') && c.args.includes('--confirm-send')), '飞书发信必须携带 --confirm-send');
  assert(callsLog.feishuCalls.some(c => c.args.includes('--attendee-ids') && c.args.includes('ou_franziska')), '飞书会议邀请必须携带 --attendee-ids');
  assert(callsLog.feishuCalls.some(c => c.args.includes('+messages-send')), '飞书 IM 外发必须走 im +messages-send');
  assert(!callsLog.feishuCalls.some(c => c.args.includes('+member-add')), '被驳回的 drive_share 严禁实际执行');
  assert(callsLog.gwsCalls.some(c => c.args[0] === 'gmail' && c.args[3] === 'send'), 'Gmail 外发必须走 gmail users messages send');
  verifiedCases.push('11.3-tier2-hitl-reject-and-automate-approved-effect-execution');

  // =========================================================================
  // 11.4 Independent PersonalLife 0.1.0 Tier 1 + Tier 2 Automate + Physical Isolation
  // =========================================================================
  const pSched = await personalApi('/ontology/actions', {
    action: 'RecordPersonalSchedule',
    requestId: 'g11-p-sched',
    input: {
      dedupeKey: 'priv-muay-thai-1',
      name: '泰拳私教课',
      eventKind: 'personal_activity',
      startAt: '2026-12-06T18:00:00+08:00',
      endAt: '2026-12-06T19:30:00+08:00',
      sourceChannel: 'wechat',
    },
  });
  assert.equal(pSched.status, 200);

  const pTask = await personalApi('/ontology/actions', {
    action: 'RecordPersonalTask',
    requestId: 'g11-p-task',
    input: { dedupeKey: 'priv-passport-renew', name: '预约护照换发', dueAt: '2026-12-10T10:00:00+08:00' },
  });
  assert.equal(pTask.status, 200);

  // Personal Tier 1 auto dispatches (Feishu Calendar + Feishu Task + Gmail Draft)
  assert.equal((await personalApi('/ontology/actions', {
    action: 'RequestPersonalSelfAction',
    requestId: 'g11-p-t1-cal',
    input: {
      dedupeKey: 'pt1-cal-1',
      name: '创建私人飞书日程：泰拳私教课',
      connector: 'feishu_calendar',
      operation: 'calendar_create',
      targetSummary: '[私人] 泰拳私教课',
      payloadJson: JSON.stringify({ calendarId: 'primary', summary: '[私人] 泰拳私教课', startAt: '2026-12-06T18:00:00+08:00', endAt: '2026-12-06T19:30:00+08:00' }),
      scheduleEvent: pSched.data,
    },
  })).status, 200);

  assert.equal((await personalApi('/ontology/actions', {
    action: 'RequestPersonalSelfAction',
    requestId: 'g11-p-t1-task',
    input: {
      dedupeKey: 'pt1-task-1',
      name: '创建私人飞书任务：预约护照换发',
      connector: 'feishu_task',
      operation: 'task_create',
      targetSummary: '预约护照换发',
      payloadJson: JSON.stringify({ summary: '预约护照换发', dueAt: '2026-12-10T10:00:00+08:00' }),
      personalTask: pTask.data,
    },
  })).status, 200);

  assert.equal((await personalApi('/ontology/actions', {
    action: 'RequestPersonalSelfAction',
    requestId: 'g11-p-t1-gmail',
    input: {
      dedupeKey: 'pt1-gmail-1',
      name: '创建私人 Gmail 草稿',
      connector: 'gws_gmail',
      operation: 'mail_draft',
      targetSummary: '私人旅行酒店确认草稿',
      payloadJson: JSON.stringify({ to: ['hotel@example.com'], subject: 'Booking check', body: 'Confirming stay' }),
    },
  })).status, 200);

  // Personal Tier 1 must block Tier 2 (mail_send)
  const badPersonalT1 = await personalApi('/ontology/actions', {
    action: 'RequestPersonalSelfAction',
    requestId: 'g11-p-bad-t1',
    input: {
      dedupeKey: 'pt1-bad-send',
      name: '非法直接发邮件',
      connector: 'gws_gmail',
      operation: 'mail_send',
      targetSummary: '直接发信',
      payloadJson: JSON.stringify({ to: ['x@example.com'], subject: 'x', body: 'x' }),
    },
  });
  assert(badPersonalT1.status >= 400, 'PersonalLife Tier 1 必须拦截 mail_send');

  assert.equal(await drainEffects(personalCapabilities.effects), 3);

  // Verify PersonalScheduleEvent & PersonalTask auto-reconciled by PersonalLife receipt callback!
  const pSchedList = await personalApi('/ontology/functions', { function: 'ListPersonalSchedules', input: {} });
  assert.equal(pSchedList.data.items[0].status, 'synced', 'PersonalScheduleEvent 必须经回调自动变为 synced');
  assert(pSchedList.data.items[0].externalCalendarEventId.startsWith('fcal_evt_'));
  const pTaskList = await personalApi('/ontology/functions', { function: 'ListPersonalTasks', input: {} });
  assert(pTaskList.data.items[0].externalTaskId.startsWith('ftask_'), 'PersonalTask 必须经回调自动写入 externalTaskId');

  // Personal Tier 2: Stage -> Approve -> Automate Rule -> ExecuteApprovedPersonalDispatch -> Effect!
  const pStage = await personalApi('/ontology/actions', {
    action: 'StagePersonalExternalDispatch',
    requestId: 'g11-p-t2-stage',
    input: {
      dedupeKey: 'pt2-gdrive-share',
      name: '共享私人旅行相册给家人',
      connector: 'gws_drive',
      operation: 'drive_share',
      targetSummary: 'Google Drive 共享旅行相册',
      payloadJson: JSON.stringify({ fileId: 'gdrive_trip_1', type: 'user', role: 'reader', emailAddress: 'family@example.com' }),
    },
  });
  assert.equal(pStage.status, 200);
  assert.equal(await drainEffects(personalCapabilities.effects), 0, 'PersonalLife 未审批前严禁执行 Effect');

  const pPending = await personalApi('/ontology/functions', {
    function: 'ListPersonalExternalDispatches',
    input: { status: 'pending_approval' },
  });
  assert.equal(pPending.data.count, 1);
  assert.equal((await personalApi('/ontology/actions', {
    action: 'ApprovePersonalExternalDispatch',
    requestId: 'g11-p-t2-approve',
    input: { dispatch: pPending.data.items[0].ref, expectedRevision: pPending.data.items[0].revision },
  })).status, 200);

  assert.equal(await drainAutomation(personalAutomation), 1, 'PersonalLife Automate 必须自动触发 ApprovedPersonalExternalDispatchRule');
  assert.equal(await drainEffects(personalCapabilities.effects), 1, 'PersonalLife 必须执行已批 Google Drive 共享 Effect');

  const pAllDispatches = await personalApi('/ontology/functions', {
    function: 'ListPersonalExternalDispatches',
    input: {},
  });
  assert.equal(pAllDispatches.data.dispatchedCount, 4);

  // Physical isolation check across BOTH PG schemas
  const mdnDump = JSON.stringify((await mdnApi('/ontology/query', { query: { type: 'ExternalDispatch' } })).data.items);
  assert(!mdnDump.includes('泰拳') && !mdnDump.includes('护照'), 'PersonalLife 私人事务严禁出现在 MDNCompany PG 中');
  const personalDump = JSON.stringify((await personalApi('/ontology/query', { query: { type: 'PersonalExternalDispatch' } })).data.items);
  assert(!personalDump.includes('美设') && !personalDump.includes('货代'), 'MDNCompany 公司事务严禁出现在 PersonalLife PG 中');
  verifiedCases.push('11.4-personal-life-tier1-tier2-automate-and-physical-isolation');

  // =========================================================================
  // 11.5 PA Least-Privilege 403 Enforcement on MDNCompany ExternalDispatch
  // =========================================================================
  // crm_sync CAN stage Tier 2, CANNOT approve/execute/record receipt (403)
  const crmStage = await mdnApi(
    '/ontology/actions',
    {
      action: 'StageExternalDispatch',
      requestId: 'g11-crm-stage',
      input: {
        dedupeKey: 'crm-staged-im-1',
        name: 'CRM 同步待批飞书通知',
        connector: 'feishu_im',
        operation: 'im_send',
        targetSummary: '待批通知',
        payloadJson: JSON.stringify({ chatId: 'oc_1', text: 'crm staged' }),
        ownerPerson: { type: 'Person', id: 'person-sonic' },
      },
    },
    'tok-crm-sync',
  );
  assert.equal(crmStage.status, 200, `crm_sync StageExternalDispatch 应返回 200: ${JSON.stringify(crmStage)}`);

  for (const forbiddenAction of [
    'ApproveExternalDispatch',
    'RejectExternalDispatch',
    'ExecuteApprovedExternalDispatch',
    'RecordExternalDispatchReceipt',
  ]) {
    const deny = await mdnApi(
      '/ontology/actions',
      {
        action: forbiddenAction,
        requestId: `g11-crm-deny-${forbiddenAction}`,
        input: { dispatch: crmStage.data, expectedRevision: 1, approvalNote: '越权审批', status: 'dispatched' },
      },
      'tok-crm-sync',
    );
    assert.equal(deny.status, 403, `crm_sync 调用 ${forbiddenAction} 必须返回 403，实际 ${deny.status}`);
  }

  for (const [role, tok] of [['pa_sales_readonly', 'tok-sales-ro'], ['pa_curator', 'tok-curator']]) {
    for (const act of ['RequestSelfExternalAction', 'StageExternalDispatch', 'ApproveExternalDispatch']) {
      const deny = await mdnApi(
        '/ontology/actions',
        {
          action: act,
          requestId: `g11-pa-deny-${role}-${act}`,
          input: {
            dedupeKey: `deny-${role}-${act}`,
            name: '未授权外发',
            connector: 'feishu_calendar',
            operation: 'calendar_create',
            targetSummary: 'deny',
            payloadJson: '{}',
            ownerPerson: { type: 'Person', id: 'person-sonic' },
          },
        },
        tok,
      );
      assert.equal(deny.status, 403, `${role} 调用 ${act} 必须返回 403，实际 ${deny.status}`);
    }
  }
  verifiedCases.push('11.5-pa-and-crm-sync-least-privilege-403-isolation');

  const finalCalls = JSON.parse(await readFile(logPath, 'utf8'));
  console.log(
    JSON.stringify(
      {
        status: 'PASS',
        gate: 'Gate 11: Full Feishu & GWS Action+Effect Governance + Dual-Instance Isolation',
        mdnDefinitionDigest: mdnModel.digest,
        personalDefinitionDigest: personalModel.digest,
        feishuEffectCallsExecuted: finalCalls.feishuCalls.length,
        gwsEffectCallsExecuted: finalCalls.gwsCalls.length,
        verifiedCases,
      },
      null,
      2,
    ),
  );
} finally {
  process.env.PATH = originalPath;
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (mdnServer) await new Promise(r => mdnServer.close(() => r()));
  if (personalServer) await new Promise(r => personalServer.close(() => r()));
  if (mdnDb) await mdnDb.close().catch(() => {});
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
