import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as mdnImpl from '../implementation.mjs';
import {
  buildMdnFeishuTaskCliArgs,
  resolveCompanyFeishuTasklistId,
} from '../implementation.mjs';
import {
  extractBoundFeishuCompletions,
  resolveFeishuTaskInboundConfig,
} from './extract-aux-pipeline-inputs.mjs';
import {
  resolveCompanyFeishuTasklists,
  resolveTargetProjectForTasklist,
  runMdnFeishuTaskSync,
  writebackExclusion,
} from './sync-feishu-tasks.mjs';

const PERSONAL_LIST_GUID = 'aaaa1111-bbbb-4ccc-8ddd-eeeeeeee0001';
const CRM_LIST_GUID = 'aaaa1111-bbbb-4ccc-8ddd-eeeeeeee0002';
const OPS_LIST_GUID = 'aaaa1111-bbbb-4ccc-8ddd-eeeeeeee0003';

const GUID_LINKED_DONE_IN_FEISHU = '22222222-3333-4444-8555-666666666661';
const GUID_LINKED_STILL_OPEN = '22222222-3333-4444-8555-666666666662';
const GUID_DUPLICATE_BINDING = '22222222-3333-4444-8555-666666666663';
const GUID_NEW_CRM_TASK = '22222222-3333-4444-8555-666666666664';
const GUID_NEW_OPS_TASK = '22222222-3333-4444-8555-666666666665';
const GUID_DISPATCH_ECHO = '22222222-3333-4444-8555-666666666666';
const GUID_CLOSED_WI_OPEN_FEISHU = '22222222-3333-4444-8555-666666666667';
const GUID_CANCELLED_WI_OPEN_FEISHU = '22222222-3333-4444-8555-666666666668';
const GUID_CLOSED_WI_ALREADY_DISPATCHED = '22222222-3333-4444-8555-666666666669';
const GUID_CLOSED_WI_ALREADY_DONE_REMOTE = '22222222-3333-4444-8555-66666666666a';
const GUID_PRIVATE_PREFIX_IN_CRM = '22222222-3333-4444-8555-66666666666b';

test('resolveCompanyFeishuTasklistId and buildMdnFeishuTaskCliArgs route CRM/OPS tasklists and block personal tasklist', () => {
  const env = {
    MDN_PERSONAL_FEISHU_TASKLIST_GUID: PERSONAL_LIST_GUID,
    MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID: CRM_LIST_GUID,
    MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID: OPS_LIST_GUID,
    MDN_SELF_FEISHU_USER_ID: 'ou_company_self_01',
  };

  assert.equal(resolveCompanyFeishuTasklistId({ tasklistKind: 'crm' }, { env }), CRM_LIST_GUID);
  assert.equal(resolveCompanyFeishuTasklistId({ tasklistKind: 'ops' }, { env }), OPS_LIST_GUID);
  assert.equal(
    resolveCompanyFeishuTasklistId({ kind: 'external_distribution_release', summary: '发布文章' }, { env }),
    OPS_LIST_GUID,
  );
  assert.equal(
    resolveCompanyFeishuTasklistId({ summary: '【微信查收确认】美设国际：方案 PDF' }, { env }),
    CRM_LIST_GUID,
  );
  assert.equal(
    resolveCompanyFeishuTasklistId({ summary: '季度经营复盘汇总' }, { env }),
    OPS_LIST_GUID,
  );
  assert.equal(resolveCompanyFeishuTasklistId({ summary: '未配置清单时省略' }, { env: {} }), null);

  assert.throws(
    () => resolveCompanyFeishuTasklistId({ tasklistId: PERSONAL_LIST_GUID }, { env }),
    /禁止将公司任务写入个人飞书任务清单/,
  );

  const cliArgs = buildMdnFeishuTaskCliArgs(
    'task_create',
    {
      summary: '[简报制作] 美设国际 — Pitch Deck',
      description: '会前准备',
      tasklistKind: 'crm',
    },
    { idempotencyKey: 'mdn-idem-1', env },
  );
  assert.equal(cliArgs[cliArgs.indexOf('--tasklist-id') + 1], CRM_LIST_GUID);
  assert.equal(cliArgs[cliArgs.indexOf('--assignee') + 1], 'ou_company_self_01');
});

test('resolveFeishuTaskInboundConfig supports default all_linked, explicit all_linked, allowlist, disabled, and rejects corrupt JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-allowlist-test-'));
  try {
    const missingPath = join(dir, 'missing.json');
    assert.deepEqual(resolveFeishuTaskInboundConfig({ allowlistPath: missingPath, env: {} }), {
      mode: 'all_linked',
      workItems: null,
      source: 'default',
    });

    const allLinkedPath = join(dir, 'all-linked.json');
    writeFileSync(allLinkedPath, JSON.stringify({ mode: 'all_linked' }));
    assert.deepEqual(resolveFeishuTaskInboundConfig({ allowlistPath: allLinkedPath, env: {} }), {
      mode: 'all_linked',
      workItems: null,
      source: 'allowlist_file',
    });

    const disabledPath = join(dir, 'disabled.json');
    writeFileSync(disabledPath, JSON.stringify({ enabled: false }));
    assert.deepEqual(resolveFeishuTaskInboundConfig({ allowlistPath: disabledPath, env: {} }), {
      mode: 'disabled',
      workItems: [],
      source: 'allowlist_file',
    });

    const allowlistPath = join(dir, 'allowlist.json');
    writeFileSync(allowlistPath, JSON.stringify({ workItems: ['wi-openai-ads-agency'] }));
    assert.deepEqual(resolveFeishuTaskInboundConfig({ allowlistPath, env: {} }), {
      mode: 'allowlist',
      workItems: ['wi-openai-ads-agency'],
      source: 'allowlist_file',
    });

    const badPath = join(dir, 'bad.json');
    writeFileSync(badPath, JSON.stringify({ workItems: [123] }));
    assert.throws(
      () => resolveFeishuTaskInboundConfig({ allowlistPath: badPath, env: {} }),
      /Invalid bounded WorkItem configuration/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('extractBoundFeishuCompletions dynamically checks >10 all_linked open WorkItems, enforces 1:1 binding, and writes CSV atomically', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'mdn-feishu-signals-'));
  try {
    // Build 12 open uniquely-bound WorkItems + 2 duplicate-GUID WorkItems + 1 already-done WorkItem
    const allWorkItems = [];
    for (let i = 1; i <= 12; i += 1) {
      const hex = String(i).padStart(12, '0');
      allWorkItems.push({
        ref: { type: 'WorkItem', id: `wi-linked-${i}` },
        revision: 1,
        properties: {
          name: `公司待办 ${i}`,
          status: 'todo',
          sourceSystem: 'feishu_task',
          sourceId: `33333333-4444-4555-8666-${hex}`,
        },
      });
    }
    allWorkItems.push(
      {
        ref: { type: 'WorkItem', id: 'wi-dup-a' },
        revision: 1,
        properties: { name: '重复A', status: 'todo', sourceSystem: 'feishu_task', sourceId: GUID_DUPLICATE_BINDING },
      },
      {
        ref: { type: 'WorkItem', id: 'wi-dup-b' },
        revision: 1,
        properties: { name: '重复B', status: 'todo', sourceSystem: 'feishu_task', sourceId: GUID_DUPLICATE_BINDING },
      },
      {
        ref: { type: 'WorkItem', id: 'wi-already-done' },
        revision: 2,
        properties: {
          name: '已完成项',
          status: 'done',
          sourceSystem: 'feishu_task',
          sourceId: GUID_CLOSED_WI_ALREADY_DONE_REMOTE,
        },
      },
    );

    const completedGuids = new Set([
      '33333333-4444-4555-8666-000000000002',
      '33333333-4444-4555-8666-000000000011',
    ]);
    const failingGuid = '33333333-4444-4555-8666-000000000005';

    const res = await extractBoundFeishuCompletions('test-token', {
      mode: 'all_linked',
      gatewayUrl: 'http://127.0.0.1:4780',
      outputDir: outDir,
      fetchImpl: async () => ({
        ok: true,
        async json() {
          return { items: allWorkItems };
        },
      }),
      runCommand: async (_cmd, args) => {
        const params = JSON.parse(args[args.indexOf('--params') + 1]);
        const guid = params.task_guid;
        if (guid === failingGuid) {
          return { ok: false, stdout: '', stderr: 'transient error' };
        }
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            ok: true,
            data: {
              task: {
                guid,
                completed_at: completedGuids.has(guid) ? '1796812345000' : '0',
                status: completedGuids.has(guid) ? 'done' : 'todo',
              },
            },
          }),
        };
      },
    });

    assert.equal(res.mode, 'all_linked');
    assert.equal(res.scopedWorkItems, 12, 'Must check all 12 unique open WorkItems (> old cap of 10) and skip duplicates');
    assert.equal(res.rows, 2);
    assert.deepEqual(res.completedWorkItems, ['wi-linked-2', 'wi-linked-11']);
    assert.equal(res.warnings.length, 1);

    const csvPath = join(outDir, 'feishu_task_completion_signals.csv');
    assert.equal(existsSync(csvPath), true);
    const csvLines = readFileSync(csvPath, 'utf8').trim().split('\n');
    assert.equal(csvLines.length, 3, 'Header + 2 verified completion signal rows');
    assert.match(csvLines[1], /wi-linked-2/);
    assert.match(csvLines[2], /wi-linked-11/);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('resolveCompanyFeishuTasklists refuses personal tasklist GUID even when misconfigured', () => {
  const cfg = resolveCompanyFeishuTasklists({
    explicitCrm: PERSONAL_LIST_GUID,
    explicitOps: OPS_LIST_GUID,
    explicitPersonal: PERSONAL_LIST_GUID,
    env: {},
    companyHomeDir: null,
    personalHomeDir: null,
  });
  assert.equal(cfg.crmGuid, null);
  assert.equal(cfg.opsGuid, OPS_LIST_GUID);
  assert.equal(cfg.tasklists.length, 1);
  assert.equal(cfg.warnings.length, 1);

  const proj = resolveTargetProjectForTasklist('crm', [
    { ref: { id: 'proj-eigos' }, properties: { name: 'EIGOS 核心研发', status: 'active' } },
    { ref: { id: 'proj-crm-growth' }, properties: { name: 'CRM 商业拓展', status: 'active' } },
  ]);
  assert.deepEqual(proj, { type: 'Project', id: 'proj-crm-growth' });
});

test('runMdnFeishuTaskSync handles dry-run safety, dynamic inbound completion, CRM/业务运营 ingestion, and governed outbound completion', async () => {
  const workItems = [
    // Open linked WorkItem completed in Feishu (outside CRM/OPS lists -> verified via point-read)
    {
      ref: { type: 'WorkItem', id: 'wi-openai-ads-agency' },
      revision: 3,
      properties: {
        name: '跟进 OpenAI Ads Agency 申请',
        status: 'todo',
        sourceSystem: 'feishu_task',
        sourceId: GUID_LINKED_DONE_IN_FEISHU,
      },
    },
    // Open linked WorkItem still open in CRM tasklist -> no-op
    {
      ref: { type: 'WorkItem', id: 'wi-still-open' },
      revision: 1,
      properties: {
        name: '推进美设货代报价',
        status: 'in_progress',
        sourceSystem: 'feishu_task',
        sourceId: GUID_LINKED_STILL_OPEN,
      },
    },
    // Duplicate GUID binding -> must skip both inbound & outbound
    {
      ref: { type: 'WorkItem', id: 'wi-dup-1' },
      revision: 1,
      properties: { name: '重复项1', status: 'todo', sourceSystem: 'feishu_task', sourceId: GUID_DUPLICATE_BINDING },
    },
    {
      ref: { type: 'WorkItem', id: 'wi-dup-2' },
      revision: 1,
      properties: { name: '重复项2', status: 'done', sourceSystem: 'feishu_task', sourceId: GUID_DUPLICATE_BINDING },
    },
    // Closed (done) WorkItem whose Feishu task is STILL OPEN -> governed RequestSelfExternalAction(task_complete)
    {
      ref: { type: 'WorkItem', id: 'wi-done-local' },
      revision: 4,
      properties: {
        name: '提交火山引擎合作资料',
        status: 'done',
        sourceSystem: 'feishu_task',
        sourceId: GUID_CLOSED_WI_OPEN_FEISHU,
      },
    },
    // Cancelled WorkItem must leave the original Feishu task open
    {
      ref: { type: 'WorkItem', id: 'wi-cancelled-local' },
      revision: 2,
      properties: {
        name: '取消的试点评审',
        status: 'cancelled',
        sourceSystem: 'feishu_task',
        sourceId: GUID_CANCELLED_WI_OPEN_FEISHU,
      },
    },
    // Closed WorkItem already having a dispatched task_complete ExternalDispatch -> idempotent skip!
    {
      ref: { type: 'WorkItem', id: 'wi-already-dispatched' },
      revision: 2,
      properties: {
        name: '已派发完结的任务',
        status: 'done',
        sourceSystem: 'feishu_task',
        sourceId: GUID_CLOSED_WI_ALREADY_DISPATCHED,
      },
    },
    // Closed WorkItem already completed in Feishu -> zero echo skip!
    {
      ref: { type: 'WorkItem', id: 'wi-already-done-remote' },
      revision: 2,
      properties: {
        name: '飞书早已完成的任务',
        status: 'done',
        sourceSystem: 'feishu_task',
        sourceId: GUID_CLOSED_WI_ALREADY_DONE_REMOTE,
      },
    },
  ];

  const projects = [
    { ref: { type: 'Project', id: 'proj-eigos' }, properties: { name: 'EIGOS 核心运营', status: 'active' } },
  ];

  const dispatches = [
    {
      ref: { type: 'ExternalDispatch', id: 'ext-created-reminder' },
      properties: {
        connector: 'feishu_task',
        operation: 'task_create',
        status: 'dispatched',
        externalResourceId: GUID_DISPATCH_ECHO,
      },
    },
    {
      ref: { type: 'ExternalDispatch', id: 'ext-done-prior' },
      properties: {
        connector: 'feishu_task',
        operation: 'task_complete',
        status: 'dispatched',
        payloadJson: JSON.stringify({ taskId: GUID_CLOSED_WI_ALREADY_DISPATCHED }),
      },
    },
  ];

  const appliedActions = [];
  const cliCalls = [];

  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/ontology/query')) {
      const q = body.query;
      if (q.from) {
        if (q.type === 'Person') return { ok: true, status: 200, text: async () => JSON.stringify({ items: [{ ref: { type: 'Person', id: 'person-sonic' } }] }) };
        if (q.type === 'Project') return { ok: true, status: 200, text: async () => JSON.stringify({ items: [{ ref: { type: 'Project', id: 'proj-eigos' } }] }) };
      }
      const map = {
        WorkItem: workItems,
        Project: projects,
        ExternalDispatch: dispatches,
        FeishuTaskCompletionSignal: [],
      };
      return { ok: true, status: 200, text: async () => JSON.stringify({ items: map[q.type] ?? [] }) };
    }
    if (url.endsWith('/ontology/actions')) {
      appliedActions.push(body);
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, action: body.action }) };
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const mockRunCommand = async (cmd, args) => {
    cliCalls.push([cmd, args]);
    if (args[0] === 'auth' && args[1] === 'status') {
      return { ok: true, stdout: JSON.stringify({ identities: { user: { openId: 'ou_self' } } }) };
    }
    // Verify sync helper NEVER executes mutating lark-cli commands directly!
    assert.equal(args.includes('+complete'), false, 'Sync helper must never bypass governance to call task +complete directly');
    assert.equal(args.includes('+create'), false, 'Sync helper must never call task +create directly');
    assert.equal(args.includes('+get-my-tasks'), false, 'MDNCompany must only read configured CRM/业务运营 tasklists, never +get-my-tasks');

    if (args[1] === 'tasklists' && args[2] === 'tasks') {
      const params = JSON.parse(args[args.indexOf('--params') + 1]);
      if (params.tasklist_guid === CRM_LIST_GUID && params.completed === false) {
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            ok: true,
            data: {
              has_more: false,
              items: [
                { guid: GUID_LINKED_STILL_OPEN, summary: '推进美设货代报价', completed_at: '0' },
                { guid: GUID_NEW_CRM_TASK, summary: '跟进 Walter 港理工对接', due: { timestamp: '1797200000000' }, completed_at: '0' },
                { guid: GUID_DISPATCH_ECHO, summary: '【微信查收确认】客户外联提醒', completed_at: '0' },
                { guid: GUID_PRIVATE_PREFIX_IN_CRM, summary: '[私人] 买水果', completed_at: '0' },
                { guid: GUID_CLOSED_WI_OPEN_FEISHU, summary: '提交火山引擎合作资料', completed_at: '0' },
              ],
            },
          }),
        };
      }
      if (params.tasklist_guid === OPS_LIST_GUID && params.completed === false) {
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            ok: true,
            data: {
              has_more: false,
              items: [
                { guid: GUID_NEW_OPS_TASK, summary: '更新 Q4 财税与合同归档', completed_at: '0' },
              ],
            },
          }),
        };
      }
      if (params.tasklist_guid === OPS_LIST_GUID && params.completed === true) {
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            ok: true,
            data: {
              has_more: false,
              items: [
                { guid: GUID_CLOSED_WI_ALREADY_DONE_REMOTE, summary: '飞书早已完成的任务', completed_at: '1796800000000' },
              ],
            },
          }),
        };
      }
      return { ok: true, stderr: '', stdout: JSON.stringify({ ok: true, data: { has_more: false, items: [] } }) };
    }

    if (args[1] === 'tasks' && args[2] === 'get') {
      const params = JSON.parse(args[args.indexOf('--params') + 1]);
      if (params.task_guid === GUID_LINKED_DONE_IN_FEISHU) {
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({ ok: true, data: { task: { guid: GUID_LINKED_DONE_IN_FEISHU, status: 'done', completed_at: '1796820000000' } } }),
        };
      }
      if (params.task_guid === GUID_CANCELLED_WI_OPEN_FEISHU) {
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({ ok: true, data: { task: { guid: GUID_CANCELLED_WI_OPEN_FEISHU, status: 'todo', completed_at: '0' } } }),
        };
      }
      return {
        ok: true,
        stderr: '',
        stdout: JSON.stringify({ ok: true, data: { task: {
          guid: params.task_guid, status: 'todo', completed_at: '0',
          creator: { id: 'ou_self' }, tasklists: [{ tasklist_guid: CRM_LIST_GUID }],
        } } }),
      };
    }

    throw new Error(`Unexpected CLI call: ${cmd} ${args.join(' ')}`);
  };

  // 1. Dry-run: must plan all 3 directions and execute ZERO ontology actions
  const dryRes = await runMdnFeishuTaskSync({
    apply: false,
    token: 'test-op-token',
    gatewayUrl: 'http://127.0.0.1:4780',
    crmTasklistGuid: CRM_LIST_GUID,
    opsTasklistGuid: OPS_LIST_GUID,
    personalTasklistGuid: PERSONAL_LIST_GUID,
    allowlistPath: null,
    env: {},
    fetchImpl: mockFetch,
    runCommand: mockRunCommand,
    nowIso: '2026-12-09T12:00:00.000Z',
  });

  assert.equal(dryRes.mode, 'dry-run');
  assert.equal(dryRes.status, 'ok');
  assert.equal(appliedActions.length, 0, 'Dry-run must invoke ZERO Ontology Actions');
  assert.deepEqual(
    dryRes.inboundCompletions.planned.map(x => x.workItemId),
    ['wi-openai-ads-agency'],
  );
  assert.deepEqual(
    dryRes.inboundTasklistIngest.planned.map(x => x.taskGuid),
    [GUID_NEW_CRM_TASK, GUID_NEW_OPS_TASK],
  );
  assert.deepEqual(
    dryRes.outboundCompletions.planned.map(x => x.workItemId),
    ['wi-done-local'],
  );

  // 2. Apply: invokes ApplyFeishuTaskCompletion, RecordWorkItem, and governed RequestSelfExternalAction
  const applyRes = await runMdnFeishuTaskSync({
    apply: true,
    token: 'test-op-token',
    gatewayUrl: 'http://127.0.0.1:4780',
    crmTasklistGuid: CRM_LIST_GUID,
    opsTasklistGuid: OPS_LIST_GUID,
    personalTasklistGuid: PERSONAL_LIST_GUID,
    allowlistPath: null,
    env: {},
    fetchImpl: mockFetch,
    runCommand: mockRunCommand,
    nowIso: '2026-12-09T12:00:00.000Z',
  });

  assert.equal(applyRes.mode, 'apply');
  assert.equal(applyRes.status, 'ok');
  assert.equal(applyRes.inboundCompletions.applied.length, 1);
  assert.equal(applyRes.inboundTasklistIngest.applied.length, 2);
  assert.equal(applyRes.outboundCompletions.applied.length, 1);
  assert.equal(appliedActions.length, 4);

  const inboundAct = appliedActions.find(a => a.action === 'ApplyFeishuTaskCompletion');
  assert.deepEqual(inboundAct.input, {
    workItem: { type: 'WorkItem', id: 'wi-openai-ads-agency' },
    expectedRevision: 3,
    taskGuid: GUID_LINKED_DONE_IN_FEISHU,
  });

  const recordActs = appliedActions.filter(a => a.action === 'RecordWorkItem');
  assert.equal(recordActs.length, 2);
  assert.equal(recordActs[0].input.sourceSystem, 'feishu_task');
  assert.equal(recordActs[0].input.sourceId, GUID_NEW_CRM_TASK);
  assert.equal(recordActs[0].input.sourceVersion, 'feishu-tasklist:crm');
  assert.equal(recordActs[1].input.sourceId, GUID_NEW_OPS_TASK);
  assert.equal(recordActs[1].input.sourceVersion, 'feishu-tasklist:ops');

  const outboundActs = appliedActions.filter(a => a.action === 'RequestSelfExternalAction');
  assert.equal(outboundActs.length, 1);
  for (const act of outboundActs) {
    assert.equal(act.input.connector, 'feishu_task');
    assert.equal(act.input.operation, 'task_complete');
    assert.equal(act.input.dataScope, 'company_internal');
  }
  assert.deepEqual(
    outboundActs.map(a => JSON.parse(a.input.payloadJson).taskId),
    [GUID_CLOSED_WI_OPEN_FEISHU],
  );
  appliedActions.length = 0;
  const scoped = {
    token: 'test-op-token', crmTasklistGuid: CRM_LIST_GUID, opsTasklistGuid: OPS_LIST_GUID,
    personalTasklistGuid: PERSONAL_LIST_GUID, allowlistPath: null, env: {},
    fetchImpl: mockFetch, runCommand: mockRunCommand,
  };
  for (const type of ['FeishuTaskCompletionSignal', 'ExternalDispatch']) {
    for (const failure of [{ ok: false, status: 503 }, { ok: true, status: 200 }]) {
      const failFetch = (url, init) => JSON.parse(init.body).query?.type === type
        ? { ...failure, text: async () => '{}' } : mockFetch(url, init);
      await assert.rejects(runMdnFeishuTaskSync({ ...scoped, fetchImpl: failFetch, apply: true }), new RegExp(type));
      assert.equal(appliedActions.length, 0);
    }
  }
  const audit = await runMdnFeishuTaskSync({ ...scoped, auditBindings: true });
  assert.deepEqual(audit.writebackBindings.eligible, [{ workItemId: 'wi-still-open', taskGuid: GUID_LINKED_STILL_OPEN }]);
  assert.ok(audit.writebackBindings.skipped.some(s => s.reason === 'non_unique_binding'));
  await assert.rejects(runMdnFeishuTaskSync({ ...scoped, auditBindings: true, apply: true }), /read-only/);
  await assert.rejects(runMdnFeishuTaskSync({ ...scoped, outboundOnly: '', apply: true }), /one WorkItem/);
  const conflict = await runMdnFeishuTaskSync({
    ...scoped, outboundOnly: 'wi-done-local', apply: true,
    env: { MDN_FEISHU_TASK_WRITEBACK_BINDINGS: JSON.stringify({ stale: GUID_CLOSED_WI_OPEN_FEISHU }) },
  });
  assert.equal(conflict.outboundCompletions.skipped[0].reason, 'conflicting_approval');
  await runMdnFeishuTaskSync({ ...scoped, outboundOnly: 'wi-cancelled-local', apply: true });
  assert.equal(appliedActions.length, 0);
  await runMdnFeishuTaskSync({ ...scoped, outboundOnly: 'wi-done-local', apply: true });
  assert.deepEqual(appliedActions.map(a => a.action), ['RequestSelfExternalAction']);
  assert.equal(JSON.parse(appliedActions[0].input.payloadJson).taskId, GUID_CLOSED_WI_OPEN_FEISHU);
});

test('writeback needs current positive identity, exact open task, company list and sole responsibility', () => {
  const config = { personalGuid: PERSONAL_LIST_GUID, tasklists: [{ guid: CRM_LIST_GUID }] };
  const guid = GUID_LINKED_STILL_OPEN;
  const base = { guid, creator: { id: 'self' }, status: 'todo', completed_at: '0', tasklists: [{ tasklist_guid: CRM_LIST_GUID }] };
  const self = { role: 'assignee', id: 'self' };
  const other = { role: 'assignee', id: 'other' };
  const check = overrides => writebackExclusion({ ...base, ...overrides }, guid, 'self', config);
  assert.equal(check({}), null);
  assert.equal(check({ creator: { id: 'other' }, members: [self] }), null);
  assert.equal(check({ members: [other] }), 'other_assignee');
  assert.equal(check({ members: [other, self] }), 'other_assignee');
  assert.equal(check({ creator: { id: 'other' } }), 'not_self_created');
  assert.equal(check({ members: [{}] }), 'invalid_members');
  assert.equal(check({ guid: GUID_DUPLICATE_BINDING }), 'not_verified_open');
  assert.equal(check({ status: 'done' }), 'not_verified_open');
  assert.equal(check({ completed_at: undefined }), 'not_verified_open');
  assert.equal(check({ summary: '[私人] test' }), 'private_prefix_excluded');
  assert.equal(check({ tasklists: [] }), 'outside_company_lists');
  assert.equal(check({ tasklists: [...base.tasklists, { tasklist_guid: PERSONAL_LIST_GUID }] }), 'outside_company_lists');
  assert.equal(writebackExclusion(base, guid, null, config), 'identity_unavailable');
  const dual = { ...base, tasklists: [...base.tasklists, { tasklist_guid: OPS_LIST_GUID }] };
  assert.equal(check(dual), 'outside_company_lists');
  assert.equal(writebackExclusion(dual, guid, 'self', config, true), null);
  assert.equal(writebackExclusion({ ...dual, members: [other] }, guid, 'self', config, true), 'other_assignee');
  assert.equal(writebackExclusion({ ...dual, tasklists: [{ tasklist_guid: OPS_LIST_GUID }] }, guid, 'self', config, true), 'outside_company_lists');
  assert.equal(writebackExclusion({ ...dual, tasklists: [...dual.tasklists, { tasklist_guid: PERSONAL_LIST_GUID }] },
    guid, 'self', config, true), 'outside_company_lists');
});

test('run-channel-extract.sh runs dynamic Feishu task completion step without allowlist and runs sync-feishu-tasks.mjs --apply', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-channel-extract-ftask-'));
  try {
    const syncDir = join(dir, 'runtime', 'sync');
    const logPath = join(dir, 'invocations.log');
    mkdirSync(syncDir, { recursive: true });
    writeFileSync(
      join(syncDir, 'extract-pipeline-inputs.mjs'),
      `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(logPath)}, 'pipeline:' + process.argv.slice(2).join(' ') + '\\n');\n`,
    );
    writeFileSync(
      join(syncDir, 'extract-aux-pipeline-inputs.mjs'),
      `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(logPath)}, 'aux:' + process.argv.slice(2).join(' ') + '\\n');\n`,
    );
    writeFileSync(
      join(syncDir, 'sync-feishu-tasks.mjs'),
      `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(logPath)}, 'sync-feishu-tasks:' + process.argv.slice(2).join(' ') + '\\n');\n`,
    );

    const scriptPath = resolve(import.meta.dirname, '..', 'deploy', 'run-channel-extract.sh');
    execFileSync('bash', [scriptPath], {
      env: { ...process.env, MDN_COMPANY_HOME: dir, NODE_BIN: process.execPath },
      stdio: 'pipe',
    });

    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    assert.equal(lines[0], 'aux:--task-completions-only', 'Step 0 must run dynamically even without allowlist file');
    assert.equal(lines.includes('sync-feishu-tasks:--apply'), true, 'Step 2b must invoke sync-feishu-tasks.mjs --apply');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MDNCompany FeishuConnectorEffect executes stub lark-cli with CRM/OPS tasklist targeting and rejects ok:false envelopes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-feishu-effect-'));
  const binDir = join(dir, 'bin');
  const callsPath = join(dir, 'lark-calls.json');
  const receiptActions = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : {};
      if (req.url === '/ontology/query') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items: [{ ref: { type: 'ExternalDispatch', id: parsed.query?.where?.id }, revision: 1 }] }));
        return;
      }
      if (req.url === '/ontology/actions') {
        receiptActions.push(parsed);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  const savedPath = process.env.PATH;
  const savedToken = process.env.MDN_EFFECT_CALLBACK_TOKEN;
  const savedCrm = process.env.MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID;
  const savedOps = process.env.MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID;

  try {
    mkdirSync(binDir, { recursive: true });
    writeFileSync(callsPath, '[]\n');
    const larkBin = join(binDir, 'lark-cli');
    writeFileSync(
      larkBin,
      `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const logPath = ${JSON.stringify(callsPath)};
const args = process.argv.slice(2);
const calls = JSON.parse(readFileSync(logPath, 'utf8'));
calls.push(args);
writeFileSync(logPath, JSON.stringify(calls, null, 2));
if (args.includes('TRIGGER_FAIL')) {
  console.log(JSON.stringify({ ok: false, error: { code: 1470001, message: 'simulated failure' } }));
  process.exit(0);
}
if (args[0] === 'task' && args[1] === '+create') {
  console.log(JSON.stringify({ ok: true, identity: 'user', data: { guid: '${GUID_NEW_CRM_TASK}' } }));
} else if (args[0] === 'task' && args[1] === '+complete') {
  console.log(JSON.stringify({ ok: true, identity: 'user', data: { status: 'done', completed_at: '1796830000000' } }));
} else {
  process.exit(1);
}
`,
    );
    chmodSync(larkBin, 0o755);

    await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
    const { port } = server.address();
    process.env.PATH = `${binDir}:${savedPath}`;
    process.env.MDN_EFFECT_CALLBACK_TOKEN = 'test-mdn-callback-token';
    process.env.MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID = CRM_LIST_GUID;
    process.env.MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID = OPS_LIST_GUID;

    const reg = mdnImpl.register();
    const effectHandler = reg.effects.get('FeishuConnectorEffect');
    assert.equal(typeof effectHandler, 'function');

    await effectHandler(
      {
        operation: 'task_create',
        args: { summary: '【微信查收确认】美设国际：报价', tasklistKind: 'crm' },
        callback: {
          dispatchId: 'ext-crm-1',
          homeDir: dir,
          gatewayUrl: `http://127.0.0.1:${port}`,
          receiptAction: 'RecordExternalDispatchReceipt',
        },
      },
      { idempotencyKey: 'mdn-create-1' },
    );

    await effectHandler(
      {
        operation: 'task_complete',
        args: { taskId: GUID_CLOSED_WI_OPEN_FEISHU },
        callback: {
          dispatchId: 'ext-done-1',
          homeDir: dir,
          gatewayUrl: `http://127.0.0.1:${port}`,
          receiptAction: 'RecordExternalDispatchReceipt',
        },
      },
      { idempotencyKey: 'mdn-done-1' },
    );

    await assert.rejects(
      () =>
        effectHandler(
          {
            operation: 'task_create',
            args: { summary: 'TRIGGER_FAIL', tasklistKind: 'ops' },
            callback: {
              dispatchId: 'ext-fail-1',
              homeDir: dir,
              gatewayUrl: `http://127.0.0.1:${port}`,
              receiptAction: 'RecordExternalDispatchReceipt',
            },
          },
          { idempotencyKey: 'mdn-fail-1' },
        ),
      /simulated failure/,
    );

    const calls = JSON.parse(readFileSync(callsPath, 'utf8'));
    assert.equal(calls.length, 3);
    assert.equal(calls[0][calls[0].indexOf('--tasklist-id') + 1], CRM_LIST_GUID);
    assert.equal(calls[1][calls[1].indexOf('--task-id') + 1], GUID_CLOSED_WI_OPEN_FEISHU);
    assert.equal(calls[2][calls[2].indexOf('--tasklist-id') + 1], OPS_LIST_GUID);

    assert.equal(receiptActions[0].input.status, 'dispatched');
    assert.equal(receiptActions[0].input.externalResourceId, GUID_NEW_CRM_TASK);
    assert.equal(receiptActions[1].input.status, 'dispatched');
    assert.equal(receiptActions[1].input.externalResourceId, GUID_CLOSED_WI_OPEN_FEISHU);
    assert.equal(receiptActions[2].input.status, 'failed');
  } finally {
    server.close();
    process.env.PATH = savedPath;
    if (savedToken === undefined) delete process.env.MDN_EFFECT_CALLBACK_TOKEN;
    else process.env.MDN_EFFECT_CALLBACK_TOKEN = savedToken;
    if (savedCrm === undefined) delete process.env.MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID;
    else process.env.MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID = savedCrm;
    if (savedOps === undefined) delete process.env.MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID;
    else process.env.MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID = savedOps;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bound immediate effect checks current authority at delivery and reads back the same original task', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-bound-task-'));
  const stateFile = join(dir, 'test-state.json');
  const workItem = { type: 'WorkItem', id: 'wi-bound' };
  const guid = GUID_NEW_CRM_TASK;
  const row = {
    ref: workItem,
    properties: { status: 'done', sourceSystem: 'feishu_task', sourceId: guid, name: 'company task' },
  };
  let owner = 'person-sonic';
  let workItems = [row];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { query } = JSON.parse(body);
    const items = query.type === 'Person' && query.from?.object.id === workItem.id && query.from.link === 'ownerPerson'
      ? [{ ref: { type: 'Person', id: owner } }] : workItems;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ items }));
  });
  const snapshot = { ...process.env };
  try {
    writeFileSync(join(dir, 'lark-cli'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = ${JSON.stringify(stateFile)};
const state = JSON.parse(fs.readFileSync(path));
const args = process.argv.slice(2);
if (args[0] === 'auth') {
  console.log(JSON.stringify({ identities: { user: { openId: 'self' } } }));
} else if (args[1] === 'tasks' && args[2] === 'get') {
  if (JSON.parse(args[args.indexOf('--params') + 1]).task_guid !== state.task.guid) process.exit(1);
  state.reads++;
  const task = state.reads > 1 ? { ...state.task, ...state.change } : state.task;
  console.log(JSON.stringify({ ok: true, data: { task } }));
} else if (args[1] === '+complete') {
  if (args[args.indexOf('--task-id') + 1] !== state.task.guid) process.exit(1);
  state.writes++;
  state.task.completed_at = '999';
  console.log(JSON.stringify({ ok: true }));
} else process.exit(1);
fs.writeFileSync(path, JSON.stringify(state));
`, { mode: 0o755 });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    Object.assign(process.env, {
      PATH: dir + ':' + snapshot.PATH,
      MDN_EFFECT_CALLBACK_TOKEN: 'test-only',
      MDN_EFFECT_CALLBACK_URL: 'http://127.0.0.1:' + server.address().port,
      MDN_OWNER_PERSON_ID: 'person-sonic',
      MDN_FEISHU_TASK_WRITEBACK_BINDINGS: JSON.stringify({ [workItem.id]: guid }),
      MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID: CRM_LIST_GUID,
      MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID: OPS_LIST_GUID,
      MDN_PERSONAL_FEISHU_TASKLIST_GUID: PERSONAL_LIST_GUID,
    });
    const effect = mdnImpl.register().effects.get('CompleteBoundFeishuWorkItem');
    const task = {
      guid, status: 'todo', completed_at: '0', creator: { id: 'self' },
      tasklists: [{ tasklist_guid: CRM_LIST_GUID }, { tasklist_guid: GUID_NEW_OPS_TASK }],
    };
    async function run(change = {}, before = {}) {
      writeFileSync(stateFile, JSON.stringify({ reads: 0, writes: 0, task: { ...task, ...before }, change }));
      const result = await effect({ workItem, guid }, {});
      const { reads, writes } = JSON.parse(readFileSync(stateFile));
      return { result, reads, writes };
    }
    assert.deepEqual(await run(), { result: undefined, reads: 3, writes: 1 });
    for (const change of [
      { tasklists: [...task.tasklists, { tasklist_guid: PERSONAL_LIST_GUID }] },
      { tasklists: [] },
      { members: [{ id: 'other', role: 'assignee' }] },
      { members: [{ id: 'self', role: 'assignee' }, { id: 'other', role: 'assignee' }] },
      { creator: { id: 'other' } },
      { summary: '[私人] test' },
    ]) {
      assert.deepEqual(await run(change), { result: 'canceled', reads: 2, writes: 0 });
    }
    owner = 'other';
    assert.deepEqual(await run(), { result: 'canceled', reads: 1, writes: 0 });
    assert.deepEqual(await run({}, { completed_at: '123' }), { result: undefined, reads: 1, writes: 0 });
    workItems = [row, row];
    assert.deepEqual(await run(), { result: 'canceled', reads: 0, writes: 0 });
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in snapshot)) delete process.env[key];
    Object.assign(process.env, snapshot);
    server.close();
    rmSync(dir, { force: true, recursive: true });
  }
});
