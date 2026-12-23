import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ontology } from '../ontology.mjs';
import * as personalImpl from '../implementation.mjs';
import {
  buildClosedTaskIndex,
  buildCompanyWorkItemIndex,
  extractFeishuTaskGuid,
  isClosedOrDroppedTask,
} from './boundary-filter.mjs';
import {
  buildFeishuTaskSyncRequest,
  buildOwnedFeishuTaskIndex,
  collectFeishuCalendarAndTasksChannel,
  collectFeishuTasklistTasks,
  createPersonalOntologyClient,
  planPersonalTaskOutboundSync,
  reconcileFeishuTaskCompletions,
  reconcileFeishuTaskReadback,
  reconcilePersonalTasksToFeishu,
  resolveExcludedCompanyTasklistGuids,
  resolvePersonalTasklistGuid,
  shouldSkipFeishuTaskReadback,
} from './sync-personal-life.mjs';

const PERSONAL_LIST_GUID = 'aaaa1111-bbbb-4ccc-8ddd-eeeeeeee0001';
const COMPANY_CRM_LIST_GUID = 'aaaa1111-bbbb-4ccc-8ddd-eeeeeeee0002';
const COMPANY_OPS_LIST_GUID = 'aaaa1111-bbbb-4ccc-8ddd-eeeeeeee0003';

const GUID_OPEN_PERSONAL_1 = '11111111-2222-4333-8444-555555555551';
const GUID_OPEN_PERSONAL_2 = '11111111-2222-4333-8444-555555555552';
const GUID_COMPANY_LIST_TASK = '11111111-2222-4333-8444-555555555553';
const GUID_COMPLETED_IN_LIST = '11111111-2222-4333-8444-555555555554';
const GUID_POINT_READ_DONE = '11111111-2222-4333-8444-555555555555';
const GUID_POINT_READ_DELETED = '11111111-2222-4333-8444-555555555556';
const GUID_POINT_READ_STILL_OPEN = '11111111-2222-4333-8444-555555555557';
const GUID_POINT_READ_TRANSIENT_ERR = '11111111-2222-4333-8444-555555555558';
const GUID_OWNED_ECHO = '11111111-2222-4333-8444-555555555559';
const GUID_CLOSED_LOCAL_OPEN_REMOTE = '11111111-2222-4333-8444-55555555555a';
const GUID_DROPPED_DESC_ANCHOR = '11111111-2222-4333-8444-55555555555b';
const GUID_COMPANY_WORKITEM = '11111111-2222-4333-8444-55555555555c';

test('PersonalLife CreateTask schema & createTaskImpl persist and backfill externalTaskId', async () => {
  const createTaskAction = ontology.actionTypes.find(a => a.apiName === 'CreateTask');
  assert.ok(createTaskAction, 'CreateTask action must exist');
  assert.ok(
    Object.hasOwn(createTaskAction.parameters.properties, 'externalTaskId'),
    'CreateTask must accept optional externalTaskId parameter',
  );
  assert.equal(
    createTaskAction.parameters.required.includes('externalTaskId'),
    false,
    'externalTaskId must remain optional on CreateTask',
  );

  // Exercise createTaskImpl directly against an in-memory graph harness
  const reg = personalImpl.register();
  const createTaskFn = reg.handlers.get('CreateTaskImpl');
  assert.equal(typeof createTaskFn, 'function');

  const store = new Map();
  const makeContext = () => ({
    principal: { clientId: 'test-op' },
    async edit(_subject, fn) {
      return fn({
        async queryAll({ type, where }) {
          if (where?.id) {
            const row = store.get(`${type}:${where.id}`);
            return row ? [row] : [];
          }
          return [...store.values()].filter(r => r.ref.type === type);
        },
        async create(ref, props) {
          store.set(`${ref.type}:${ref.id}`, { ref, revision: 1, properties: { ...props } });
        },
        async edit(ref, _rev, patch) {
          const cur = store.get(`${ref.type}:${ref.id}`);
          store.set(`${ref.type}:${ref.id}`, {
            ref,
            revision: cur.revision + 1,
            properties: { ...cur.properties, ...patch },
          });
        },
      });
    },
  });

  // 1. Legacy task created without externalTaskId, then backfilled by subsequent CreateTask
  const ref1 = await createTaskFn(
    {
      dedupeKey: 'ftask-backfill-1',
      title: '订餐厅 前摊龙凤楼',
      sourceChannel: 'feishu_task',
    },
    makeContext(),
  );
  assert.equal(store.get(`Task:${ref1.id}`).properties.externalTaskId, undefined);

  await createTaskFn(
    {
      dedupeKey: 'ftask-backfill-1',
      title: '订餐厅 前摊龙凤楼',
      externalTaskId: GUID_OPEN_PERSONAL_1,
      sourceChannel: 'feishu_task',
    },
    makeContext(),
  );
  assert.equal(store.get(`Task:${ref1.id}`).properties.externalTaskId, GUID_OPEN_PERSONAL_1);

  // 2. Fresh task created with externalTaskId directly
  const ref2 = await createTaskFn(
    {
      dedupeKey: 'ftask-fresh-2',
      title: '买咖啡豆',
      externalTaskId: GUID_OPEN_PERSONAL_2,
      sourceChannel: 'feishu_task',
    },
    makeContext(),
  );
  assert.equal(store.get(`Task:${ref2.id}`).properties.externalTaskId, GUID_OPEN_PERSONAL_2);
});

test('PersonalLife buildPersonalFeishuTaskCliArgs assigns to self, targets 个人 tasklist, and Tier-1 blocks external assignees', () => {
  const cliArgs = personalImpl.buildPersonalFeishuTaskCliArgs(
    'task_create',
    {
      summary: '再次联系律师确认进展',
      description: '跟进文件签字进度',
      dueAt: '2026-12-12T18:00:00+08:00',
    },
    {
      idempotencyKey: 'idem-key-123456',
      env: {
        MDN_PERSONAL_FEISHU_TASKLIST_GUID: PERSONAL_LIST_GUID,
      },
    },
  );
  assert.equal(cliArgs[0], 'task');
  assert.equal(cliArgs[1], '+create');
  assert.equal(cliArgs[cliArgs.indexOf('--assignee') + 1], personalImpl.SELF_FEISHU_USER_ID);
  assert.equal(cliArgs[cliArgs.indexOf('--tasklist-id') + 1], PERSONAL_LIST_GUID);
  assert.equal(cliArgs[cliArgs.indexOf('--summary') + 1], '再次联系律师确认进展');
  assert.equal(cliArgs[cliArgs.indexOf('--due') + 1], '2026-12-12T18:00:00+08:00');

  const completeArgs = personalImpl.buildPersonalFeishuTaskCliArgs('task_complete', {
    taskId: GUID_OPEN_PERSONAL_1,
  });
  assert.deepEqual(completeArgs, [
    'task',
    '+complete',
    '--as',
    'user',
    '--task-id',
    GUID_OPEN_PERSONAL_1,
    '--format',
    'json',
  ]);

  // Tier-1 RequestSelfSyncImpl must reject assigning personal task to another user
  const reg = personalImpl.register();
  const requestSelfSync = reg.handlers.get('RequestSelfSyncImpl');
  assert.throws(
    () =>
      requestSelfSync(
        {
          syncRecordId: 'bad-ext-assignee',
          title: '给外部人建任务',
          connector: 'feishu_task',
          operation: 'task_create',
          targetSummary: '测试拦截',
          payloadJson: JSON.stringify({ summary: '测试', assignee: 'ou_someone_else_999' }),
        },
        { edit: () => {} },
      ),
    /仅允许指派给本人账号/,
  );
});

test('extractFeishuTaskGuid and closedTaskIndex extract and match GUIDs across externalTaskId and description anchors', () => {
  assert.equal(extractFeishuTaskGuid({ externalTaskId: GUID_OPEN_PERSONAL_1.toUpperCase() }), GUID_OPEN_PERSONAL_1);
  assert.equal(
    extractFeishuTaskGuid({ description: `飞书待办同步 (guid=${GUID_POINT_READ_DONE})` }),
    GUID_POINT_READ_DONE,
  );
  assert.equal(
    extractFeishuTaskGuid({ description: `来源: feishu://task/${GUID_DROPPED_DESC_ANCHOR}` }),
    GUID_DROPPED_DESC_ANCHOR,
  );
  assert.equal(
    extractFeishuTaskGuid({
      description: `https://applink.feishu.cn/client/todo/task?guid=${GUID_OPEN_PERSONAL_2}`,
    }),
    GUID_OPEN_PERSONAL_2,
  );
  assert.equal(extractFeishuTaskGuid({ description: '普通备注无 GUID' }), null);

  const closedIdx = buildClosedTaskIndex([
    {
      ref: { id: 'task-ftask-old' },
      properties: {
        title: '旧标题',
        status: 'dropped',
        isOpen: false,
        description: `guid=${GUID_DROPPED_DESC_ANCHOR}`,
      },
    },
  ]);
  assert.equal(
    isClosedOrDroppedTask({ taskId: GUID_DROPPED_DESC_ANCHOR, title: '改名后的飞书任务' }, closedIdx),
    true,
    'Closed task index must match by GUID even if Feishu task was renamed',
  );
});

test('collectFeishuCalendarAndTasksChannel uses --page-all, reads paginated 个人 tasklist, and excludes company tasklists', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'personal-tasklist-env-'));
  try {
    writeFileSync(
      join(tmp, 'env'),
      [
        `MDN_PERSONAL_FEISHU_TASKLIST_GUID=${PERSONAL_LIST_GUID}`,
        `MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID=${COMPANY_CRM_LIST_GUID}`,
        `MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID=${COMPANY_OPS_LIST_GUID}`,
      ].join('\n') + '\n',
    );
    assert.equal(resolvePersonalTasklistGuid({ env: {}, personalHomeDir: tmp }), PERSONAL_LIST_GUID);
    const excluded = resolveExcludedCompanyTasklistGuids({ env: {}, companyHomeDir: tmp });
    assert.equal(excluded.has(COMPANY_CRM_LIST_GUID), true);
    assert.equal(excluded.has(COMPANY_OPS_LIST_GUID), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const commands = [];
  const res = await collectFeishuCalendarAndTasksChannel(new Date('2026-12-09T10:00:00+08:00'), {
    personalCalendarId: null,
    personalTasklistGuid: PERSONAL_LIST_GUID,
    excludedCompanyTasklistGuids: [COMPANY_CRM_LIST_GUID, COMPANY_OPS_LIST_GUID],
    runCommand: async (cmd, args) => {
      commands.push([cmd, args]);
      if (args[0] === 'calendar') {
        return { ok: true, stderr: '', stdout: JSON.stringify({ ok: true, data: [] }) };
      }
      if (args[0] === 'task' && args[1] === '+get-my-tasks' && args.includes('--complete=false')) {
        assert.equal(args.includes('--page-all'), true, 'open +get-my-tasks must pass --page-all');
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            ok: true,
            data: {
              items: [
                {
                  guid: GUID_OPEN_PERSONAL_1,
                  summary: '购买生日蛋糕',
                  description: '从 +get-my-tasks 补全的详细备注',
                  due: { timestamp: '1797156000000' },
                  tasklists: [{ tasklist_guid: PERSONAL_LIST_GUID }],
                },
                {
                  guid: GUID_COMPANY_LIST_TASK,
                  summary: '跟进客户季度回款',
                  description: '在 CRM 清单中的公司任务',
                  tasklists: [{ tasklist_guid: COMPANY_CRM_LIST_GUID }],
                },
              ],
            },
          }),
        };
      }
      if (args[0] === 'task' && args[1] === '+get-my-tasks' && args.includes('--complete=true')) {
        assert.equal(args.includes('--page-all'), true, 'completed +get-my-tasks must pass --page-all');
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            ok: true,
            data: {
              items: [
                {
                  guid: GUID_COMPLETED_IN_LIST,
                  summary: '预约洗牙',
                  completed_at: '1796800000000',
                },
              ],
            },
          }),
        };
      }
      if (args[0] === 'task' && args[1] === 'tasklists' && args[2] === 'tasks') {
        const params = JSON.parse(args[args.indexOf('--params') + 1]);
        assert.equal(params.tasklist_guid, PERSONAL_LIST_GUID);
        if (params.completed === false && !params.page_token) {
          return {
            ok: true,
            stderr: '',
            stdout: JSON.stringify({
              ok: true,
              data: {
                has_more: true,
                page_token: 'pt_page_2',
                items: [
                  { guid: GUID_OPEN_PERSONAL_1, summary: '购买生日蛋糕', completed_at: '0' },
                ],
              },
            }),
          };
        }
        if (params.completed === false && params.page_token === 'pt_page_2') {
          return {
            ok: true,
            stderr: '',
            stdout: JSON.stringify({
              ok: true,
              data: {
                has_more: false,
                items: [
                  { guid: GUID_OPEN_PERSONAL_2, summary: '预约宠物疫苗', completed_at: '0' },
                ],
              },
            }),
          };
        }
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({ ok: true, data: { has_more: false, items: [] } }),
        };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(' ')}`);
    },
  });

  assert.equal(res.status, 'ok');
  assert.deepEqual(res.tasklistsRead, [PERSONAL_LIST_GUID]);
  assert.equal(res.openTasks.length, 2, 'Should merge paginated 个人 tasklist + my-tasks and exclude CRM tasklist');
  const openById = new Map(res.openTasks.map(t => [t.taskId, t]));
  assert.equal(openById.has(GUID_OPEN_PERSONAL_1), true);
  assert.equal(openById.get(GUID_OPEN_PERSONAL_1).description, '从 +get-my-tasks 补全的详细备注');
  assert.equal(openById.has(GUID_OPEN_PERSONAL_2), true);
  assert.equal(openById.has(GUID_COMPANY_LIST_TASK), false, 'CRM tasklist task must NEVER enter PersonalLife');
  assert.equal(res.completedTasks.some(t => t.taskId === GUID_COMPLETED_IN_LIST), true);

  // Verify direct pagination helper also stops cleanly on duplicate token
  const paged = await collectFeishuTasklistTasks(PERSONAL_LIST_GUID, {
    completed: false,
    runCommand: async () => ({
      ok: true,
      stderr: '',
      stdout: JSON.stringify({ ok: true, data: { has_more: true, page_token: 'same_tok', items: [{ guid: GUID_OPEN_PERSONAL_1, summary: 'x' }] } }),
    }),
  });
  assert.equal(paged.ok, true);
  assert.equal(paged.pagesRead, 2);
});

test('Step B2b reconcileFeishuTaskReadback persists externalTaskId and prevents echo duplicates for owned tasks', async () => {
  const existingTasks = [
    {
      ref: { id: 'task-tsk-lawyer' },
      properties: {
        id: 'task-tsk-lawyer',
        dedupeKey: 'tsk-lawyer',
        title: '再次联系律师确认进展',
        status: 'todo',
        isOpen: true,
        sourceChannel: 'wechat',
        externalTaskId: GUID_OWNED_ECHO,
      },
    },
    {
      ref: { id: 'task-tsk-closed-local' },
      properties: {
        id: 'task-tsk-closed-local',
        dedupeKey: 'tsk-closed-local',
        title: '整理报销票据',
        status: 'done',
        isOpen: false,
        sourceChannel: 'gmail',
        externalTaskId: GUID_CLOSED_LOCAL_OPEN_REMOTE,
      },
    },
  ];
  const ownedIdx = buildOwnedFeishuTaskIndex(existingTasks);
  assert.equal(shouldSkipFeishuTaskReadback({ taskId: GUID_OWNED_ECHO }, ownedIdx).reason, 'owned_by_existing_task');
  assert.equal(
    shouldSkipFeishuTaskReadback({ taskId: GUID_CLOSED_LOCAL_OPEN_REMOTE }, ownedIdx).reason,
    'owned_by_closed_task',
  );
  assert.equal(shouldSkipFeishuTaskReadback({ taskId: GUID_OPEN_PERSONAL_1 }, ownedIdx).skip, false);

  const applied = [];
  const client = {
    async applyAction(action, requestId, input) {
      applied.push({ action, requestId, input });
      return { type: 'Task', id: `task-${input.dedupeKey}` };
    },
  };
  const stats = {};
  const result = await reconcileFeishuTaskReadback({
    client,
    existingTasks,
    closedTaskIndex: buildClosedTaskIndex(existingTasks),
    companyWorkItemIndex: buildCompanyWorkItemIndex([
      { ref: { id: 'wi-company-1' }, properties: { sourceSystem: 'feishu_task', sourceId: GUID_COMPANY_WORKITEM, name: '客户回访' } },
    ]),
    feishuOpenTasks: [
      { taskId: GUID_OWNED_ECHO, summary: '再次联系律师确认进展' },
      { taskId: GUID_CLOSED_LOCAL_OPEN_REMOTE, summary: '整理报销票据' },
      { taskId: GUID_COMPANY_WORKITEM, summary: '客户回访' },
      { taskId: GUID_OPEN_PERSONAL_1, summary: '购买生日蛋糕', description: '周五前取货', dueAt: '2026-12-12T18:00:00+08:00' },
    ],
    stats,
  });

  assert.deepEqual(result, {
    createdOrSynced: 1,
    ownedSkipped: 2,
    closedSkipped: 0,
    boundaryFiltered: 1,
  });
  assert.equal(applied.length, 1);
  assert.equal(applied[0].action, 'CreateTask');
  assert.equal(applied[0].input.externalTaskId, GUID_OPEN_PERSONAL_1);
  assert.equal(applied[0].input.sourceChannel, 'feishu_task');
});

test('Step B3 reconcileFeishuTaskCompletions resolves completed list + point-read completed/deleted tasks safely', async () => {
  const actions = [];
  const pointReadGuids = [];
  const client = {
    async evaluateFunction(fn) {
      assert.equal(fn, 'ListTasks');
      return {
        items: [
          {
            id: 'task-1',
            revision: 1,
            title: '预约洗牙',
            sourceChannel: 'feishu_task',
            externalTaskId: null,
            description: `guid=${GUID_COMPLETED_IN_LIST}`,
          },
          {
            id: 'task-2',
            revision: 2,
            title: '退休紀念禮物',
            sourceChannel: 'feishu_task',
            externalTaskId: null,
            description: `来自飞书任务 guid=${GUID_POINT_READ_DONE}`,
          },
          {
            id: 'task-3',
            revision: 3,
            title: '訂餐廳 前攤龍鳳樓',
            sourceChannel: 'feishu_task',
            externalTaskId: GUID_POINT_READ_DELETED,
            description: '',
          },
          {
            id: 'task-4',
            revision: 4,
            title: '仍未完成的远程任务',
            sourceChannel: 'feishu_task',
            externalTaskId: GUID_POINT_READ_STILL_OPEN,
          },
          {
            id: 'task-5',
            revision: 5,
            title: '临时接口失败不应误关',
            sourceChannel: 'feishu_task',
            externalTaskId: GUID_POINT_READ_TRANSIENT_ERR,
          },
          {
            id: 'task-6',
            revision: 1,
            title: '已在 openTaskIds 中的任务无需 point-read',
            sourceChannel: 'feishu_task',
            externalTaskId: GUID_OPEN_PERSONAL_1,
          },
        ],
      };
    },
    async applyAction(action, requestId, input) {
      actions.push({ action, requestId, input });
      return { type: 'Task', id: input.task.id };
    },
  };

  const stats = {};
  const result = await reconcileFeishuTaskCompletions({
    client,
    feishu: {
      status: 'ok',
      openTaskIds: [GUID_OPEN_PERSONAL_1],
      openTasks: [{ taskId: GUID_OPEN_PERSONAL_1, summary: '已在 openTaskIds 中的任务无需 point-read' }],
      completedTasks: [
        { taskId: GUID_COMPLETED_IN_LIST, summary: '预约洗牙', completedAt: '2026-12-08T12:00:00+08:00' },
      ],
    },
    runCommand: async (_cmd, args) => {
      const params = JSON.parse(args[args.indexOf('--params') + 1]);
      pointReadGuids.push(params.task_guid);
      if (params.task_guid === GUID_POINT_READ_DONE) {
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            ok: true,
            data: { task: { guid: GUID_POINT_READ_DONE, status: 'done', completed_at: '1796810000000' } },
          }),
        };
      }
      if (params.task_guid === GUID_POINT_READ_DELETED) {
        return {
          ok: false,
          stderr: 'task not found',
          stdout: JSON.stringify({ ok: false, error: { code: 1470404, message: 'task not found' } }),
        };
      }
      if (params.task_guid === GUID_POINT_READ_STILL_OPEN) {
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            ok: true,
            data: { task: { guid: GUID_POINT_READ_STILL_OPEN, status: 'todo', completed_at: '0' } },
          }),
        };
      }
      return {
        ok: false,
        stderr: 'network timeout',
        stdout: JSON.stringify({ ok: false, error: { code: 500, message: 'upstream timeout' } }),
      };
    },
    stats,
  });

  assert.deepEqual(pointReadGuids, [
    GUID_POINT_READ_DONE,
    GUID_POINT_READ_DELETED,
    GUID_POINT_READ_STILL_OPEN,
    GUID_POINT_READ_TRANSIENT_ERR,
  ]);
  assert.deepEqual(result, { completedCount: 2, droppedCount: 1, pointReads: 4 });
  assert.equal(actions.length, 3);
  assert.equal(actions[0].action, 'CompleteTask');
  assert.equal(actions[0].input.task.id, 'task-1');
  assert.equal(actions[1].action, 'CompleteTask');
  assert.equal(actions[1].input.task.id, 'task-2');
  assert.equal(actions[2].action, 'DropTask');
  assert.equal(actions[2].input.task.id, 'task-3');
});

test('Step B6 outbound task_create & task_complete enforce idempotency, 个人 tasklist targeting, boundary isolation, and echo prevention', async () => {
  const existingCreateReq = buildFeishuTaskSyncRequest(
    { id: 'task-already-queued', title: '已入队待办', revision: 1 },
    'task_create',
    { personalTasklistGuid: PERSONAL_LIST_GUID },
  );

  const tasks = [
    // 1. Eligible open personal task from WeChat -> task_create
    {
      id: 'task-wechat-lawyer',
      revision: 1,
      title: '再次联系律师确认进展',
      description: '确认合同条款修改意见',
      status: 'todo',
      isOpen: true,
      dueAt: '2026-12-12T18:00:00+08:00',
      sourceChannel: 'wechat',
      accessScope: 'PRIVATE',
      externalTaskId: null,
    },
    // 2. Eligible open personal task from Gmail -> task_create
    {
      id: 'task-gmail-transfer',
      revision: 1,
      title: '跟进魏蕙玲完成本周款项汇出安排',
      status: 'todo',
      isOpen: true,
      sourceChannel: 'gmail',
      accessScope: 'PRIVATE',
      externalTaskId: null,
    },
    // 3. Open WORK-scoped task -> MUST skip
    {
      id: 'task-work-scope',
      revision: 1,
      title: '准备客户方案汇报',
      status: 'todo',
      isOpen: true,
      sourceChannel: 'wechat',
      accessScope: 'WORK',
      externalTaskId: null,
    },
    // 4. Open company-boundary task even if PRIVATE -> MUST skip
    {
      id: 'task-company-boundary',
      revision: 1,
      title: '【滴滴出行】推进企业版准入',
      status: 'todo',
      isOpen: true,
      sourceChannel: 'wechat',
      accessScope: 'PRIVATE',
      externalTaskId: null,
    },
    // 5. Open feishu_task origin -> MUST skip (never echo create)
    {
      id: 'task-from-feishu',
      revision: 1,
      title: '飞书已有任务',
      status: 'todo',
      isOpen: true,
      sourceChannel: 'feishu_task',
      accessScope: 'PRIVATE',
      externalTaskId: GUID_OPEN_PERSONAL_1,
    },
    // 6. Open task already queued in ExternalSyncRecord -> MUST skip (idempotent!)
    {
      id: 'task-already-queued',
      revision: 1,
      title: '已入队待办',
      status: 'todo',
      isOpen: true,
      sourceChannel: 'wechat',
      accessScope: 'PRIVATE',
      externalTaskId: null,
    },
    // 7. Closed (done) personal task with externalTaskId STILL OPEN in Feishu -> task_complete
    {
      id: 'task-done-linked',
      revision: 3,
      title: '购买健身手套',
      status: 'done',
      isOpen: false,
      sourceChannel: 'wechat',
      accessScope: 'PRIVATE',
      externalTaskId: GUID_CLOSED_LOCAL_OPEN_REMOTE,
    },
    // 8. Closed (dropped) personal task with guid= anchor STILL OPEN in Feishu -> leave untouched
    {
      id: 'task-dropped-desc',
      revision: 2,
      title: '订餐厅 前摊龙凤楼',
      description: `feishu://task/${GUID_DROPPED_DESC_ANCHOR}`,
      status: 'dropped',
      isOpen: false,
      sourceChannel: 'feishu_task',
      accessScope: 'PRIVATE',
      externalTaskId: null,
    },
    // 9. Closed personal task ALREADY COMPLETED in Feishu -> MUST skip (echo prevention!)
    {
      id: 'task-already-done-remote',
      revision: 2,
      title: '预约洗牙',
      status: 'done',
      isOpen: false,
      sourceChannel: 'feishu_task',
      accessScope: 'PRIVATE',
      externalTaskId: GUID_COMPLETED_IN_LIST,
    },
    // 10. Closed task tracked in MDNCompany.WorkItem -> MUST NEVER mutate company Feishu task!
    {
      id: 'task-company-closed',
      revision: 2,
      title: '客户回访',
      status: 'dropped',
      isOpen: false,
      sourceChannel: 'feishu_task',
      accessScope: 'PRIVATE',
      externalTaskId: GUID_COMPANY_WORKITEM,
    },
  ];

  const feishu = {
    status: 'ok',
    openTaskIds: [
      GUID_OPEN_PERSONAL_1,
      GUID_CLOSED_LOCAL_OPEN_REMOTE,
      GUID_DROPPED_DESC_ANCHOR,
      GUID_COMPANY_WORKITEM,
    ],
    openTasks: [],
    completedTasks: [{ taskId: GUID_COMPLETED_IN_LIST, summary: '预约洗牙' }],
  };

  const existingSyncRecords = [
    {
      connector: 'feishu_task',
      operation: 'task_create',
      status: 'queued',
      dedupeKey: existingCreateReq.input.syncRecordId,
    },
  ];

  const companyWorkItemIndex = buildCompanyWorkItemIndex([
    {
      ref: { id: 'wi-company-1' },
      properties: { sourceSystem: 'feishu_task', sourceId: GUID_COMPANY_WORKITEM, name: '客户回访' },
    },
  ]);

  // Dry-run check: plans accurately with ZERO action calls
  const dryPlan = planPersonalTaskOutboundSync({
    tasks,
    feishu,
    existingSyncRecords,
    companyOrgNames: ['滴滴出行'],
    companyWorkItemIndex,
    personalTasklistGuid: PERSONAL_LIST_GUID,
  });
  assert.deepEqual(
    dryPlan.creates.map(c => c.taskId),
    ['task-wechat-lawyer', 'task-gmail-transfer'],
  );
  assert.deepEqual(
    dryPlan.completes.map(c => c.taskId),
    ['task-done-linked'],
  );

  // Verify task_create payload targets 个人 tasklist and links task ref
  const lawyerPayload = JSON.parse(dryPlan.creates[0].req.input.payloadJson);
  assert.equal(lawyerPayload.tasklistId, PERSONAL_LIST_GUID);
  assert.equal(lawyerPayload.summary, '再次联系律师确认进展');
  assert.deepEqual(dryPlan.creates[0].req.input.task, { type: 'Task', id: 'task-wechat-lawyer' });

  // Verify task_complete payload targets exact GUID and is keyed by task.id + revision
  assert.deepEqual(JSON.parse(dryPlan.completes[0].req.input.payloadJson), {
    _personalPlan: {
      id: 'task-done-linked', revision: 3, sourceChannel: 'wechat', accessScope: 'PRIVATE',
      externalTaskId: GUID_CLOSED_LOCAL_OPEN_REMOTE, descriptionGuid: null,
    },
    taskId: GUID_CLOSED_LOCAL_OPEN_REMOTE,
  });
  assert.ok(dryPlan.skipped.some(s => s.taskId === 'task-dropped-desc' && s.reason === 'not_completed'));
  for (const [status, isOpen] of [['dropped', false], ['cancelled', false], ['todo', false], ['done', true]]) {
    const task = { ...tasks[6], status, isOpen };
    assert.throws(() => buildFeishuTaskSyncRequest(task, 'task_complete'), /completed personal task/);
    const plan = planPersonalTaskOutboundSync({ tasks: [task], feishu });
    assert.deepEqual(plan.completes, []);
    assert.deepEqual(plan.creates, []);
  }
  const rev3Id = dryPlan.completes[0].req.input.syncRecordId;
  const rev4Id = buildFeishuTaskSyncRequest(
    { ...tasks[6], revision: 4 },
    'task_complete',
  ).input.syncRecordId;
  assert.notEqual(rev3Id, rev4Id, 'task_complete syncRecordId must vary with revision');

  // Execute reconcilePersonalTasksToFeishu(apply: true) and verify idempotency on second pass
  const dispatchedCalls = [];
  const syncedRecordsStore = [...existingSyncRecords];
  const client = {
    async evaluateFunction(fn) {
      if (fn === 'ListTasks') return { items: tasks };
      if (fn === 'ListExternalSyncRecords') return { items: syncedRecordsStore };
      throw new Error(`Unexpected fn ${fn}`);
    },
    async applyAction(action, requestId, input) {
      assert.equal(action, 'RequestSelfSync');
      dispatchedCalls.push({ action, requestId, input });
      syncedRecordsStore.push({
        connector: input.connector,
        operation: input.operation,
        status: 'queued',
        dedupeKey: input.syncRecordId,
      });
      return { type: 'ExternalSyncRecord', id: `psync-${input.syncRecordId}` };
    },
  };

  const stats = {};
  const run1 = await reconcilePersonalTasksToFeishu({
    client,
    feishu,
    companyOrgNames: ['滴滴出行'],
    companyWorkItemIndex,
    personalTasklistGuid: PERSONAL_LIST_GUID,
    apply: true,
    stats,
  });
  assert.equal(run1.createsQueued, 2);
  assert.equal(run1.completesQueued, 1);
  assert.equal(dispatchedCalls.length, 3);

  // Second pass with same state must be a 100% no-op (idempotent!)
  const run2 = await reconcilePersonalTasksToFeishu({
    client,
    feishu,
    companyOrgNames: ['滴滴出行'],
    companyWorkItemIndex,
    personalTasklistGuid: PERSONAL_LIST_GUID,
    apply: true,
    stats,
  });
  assert.equal(run2.createsQueued, 0);
  assert.equal(run2.completesQueued, 0);
  assert.equal(dispatchedCalls.length, 3);
});

test('PersonalLife FeishuConnectorEffect executes stub lark-cli with self assignee + 个人 tasklist and writes externalTaskId via RecordExternalSyncReceiptImpl', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-feishu-effect-'));
  const binDir = join(dir, 'bin');
  const callsPath = join(dir, 'lark-calls.json');
  const receiptActions = [];
  const records = new Map([
    ['psync-tsknew-1', { operation: 'task_create', payloadJson: JSON.stringify({ summary: '再次联系律师确认进展', description: '确认进度' }) }],
    ['psync-tskdone-1', { operation: 'task_complete', payloadJson: JSON.stringify({ taskId: GUID_OPEN_PERSONAL_1 }) }],
  ]);
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : {};
      if (req.url === '/ontology/query') {
        res.writeHead(200, { 'content-type': 'application/json' });
        const id = parsed.query.where.id;
        const properties = { connector: 'feishu_task', governanceTier: 'tier1_auto', status: 'queued', ...records.get(id) };
        res.end(JSON.stringify({ items: [{ ref: { type: 'ExternalSyncRecord', id }, properties, revision: properties.status === 'queued' ? 1 : 2 }] }));
        return;
      }
      if (req.url === '/ontology/actions') {
        receiptActions.push(parsed);
        Object.assign(records.get(parsed.input.syncRecord.id), {
          status: parsed.input.outcome, externalResourceId: parsed.input.externalResourceId,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  const savedPath = process.env.PATH;
  const savedToken = process.env.PERSONAL_EFFECT_CALLBACK_TOKEN;
  const savedTasklist = process.env.MDN_PERSONAL_FEISHU_TASKLIST_GUID;

  try {
    writeFileSync(callsPath, '[]\n');
    const larkBin = join(binDir, 'lark-cli');
    await import('node:fs').then(fs => fs.mkdirSync(binDir, { recursive: true }));
    writeFileSync(
      larkBin,
      `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const logPath = ${JSON.stringify(callsPath)};
const args = process.argv.slice(2);
const calls = JSON.parse(readFileSync(logPath, 'utf8'));
calls.push(args);
writeFileSync(logPath, JSON.stringify(calls, null, 2));
if (args[0] === 'task' && args[1] === '+create') {
  console.log(JSON.stringify({ ok: true, identity: 'user', data: { guid: '${GUID_OPEN_PERSONAL_1}', url: 'https://applink.feishu.cn/client/todo/detail?guid=${GUID_OPEN_PERSONAL_1}' } }));
} else if (args[0] === 'task' && args[1] === '+complete') {
  console.log(JSON.stringify({ ok: true, identity: 'user', data: { status: 'done', completed_at: '1796830000000', already_completed: false } }));
} else if (args[0] === 'task' && args[1] === 'tasks' && args[2] === 'get') {
  console.log(JSON.stringify({ ok: true, data: { task: { guid: '${GUID_OPEN_PERSONAL_1}', status: 'done', completed_at: '1796830000000' } } }));
} else {
  process.exit(1);
}
`,
    );
    chmodSync(larkBin, 0o755);

    await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
    const { port } = server.address();
    process.env.PATH = `${binDir}:${savedPath}`;
    process.env.PERSONAL_EFFECT_CALLBACK_TOKEN = 'test-personal-callback-token';
    process.env.MDN_PERSONAL_FEISHU_TASKLIST_GUID = PERSONAL_LIST_GUID;

    const reg = personalImpl.register();
    const effectHandler = reg.effects.get('FeishuConnectorEffectV2');
    const receiptImpl = reg.handlers.get('RecordExternalSyncReceiptImpl');
    assert.equal(typeof effectHandler, 'function');
    assert.equal(typeof receiptImpl, 'function');

    // 1. Run task_create effect
    const createStatus = await effectHandler(
      {
        operation: 'task_create',
        args: { summary: '再次联系律师确认进展', description: '确认进度' },
        syncRecordId: 'psync-tsknew-1', connector: 'feishu_task', governanceTier: 'tier1_auto',
        callback: {
          receiptProtocol: 2,
          syncRecordId: 'psync-tsknew-1',
          homeDir: dir,
          gatewayUrl: `http://127.0.0.1:${port}`,
        },
      },
      { idempotencyKey: 'idem-create-1' },
    );
    assert.equal(createStatus, 'completed');

    // 2. Run task_complete effect
    const completeStatus = await effectHandler(
      {
        operation: 'task_complete',
        args: { taskId: GUID_OPEN_PERSONAL_1 },
        syncRecordId: 'psync-tskdone-1', connector: 'feishu_task', governanceTier: 'tier1_auto',
        callback: {
          receiptProtocol: 2,
          syncRecordId: 'psync-tskdone-1',
          homeDir: dir,
          gatewayUrl: `http://127.0.0.1:${port}`,
        },
      },
      { idempotencyKey: 'idem-done-1' },
    );
    assert.equal(completeStatus, 'completed');

    const calls = JSON.parse(readFileSync(callsPath, 'utf8'));
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2], ['task', 'tasks', 'get', '--as', 'user',
      '--params', JSON.stringify({ task_guid: GUID_OPEN_PERSONAL_1 }), '--format', 'json']);
    assert.equal(calls[0][calls[0].indexOf('--assignee') + 1], personalImpl.SELF_FEISHU_USER_ID);
    assert.equal(calls[0][calls[0].indexOf('--tasklist-id') + 1], PERSONAL_LIST_GUID);
    assert.equal(calls[1][calls[1].indexOf('--task-id') + 1], GUID_OPEN_PERSONAL_1);

    assert.equal(receiptActions.length, 2);
    assert.equal(receiptActions[0].action, 'RecordExternalSyncReceipt');
    assert.equal(receiptActions[0].input.externalResourceId, GUID_OPEN_PERSONAL_1);
    assert.equal(receiptActions[1].input.externalResourceId, GUID_OPEN_PERSONAL_1);

    // 3. Verify RecordExternalSyncReceiptImpl writes externalTaskId onto linked Task on task_create
    //    AND preserves terminal 'dropped' status on task_complete!
    const taskRow = {
      ref: { type: 'Task', id: 'task-wechat-lawyer' },
      revision: 1,
      properties: { id: 'task-wechat-lawyer', title: '再次联系律师确认进展', description: '确认进度', status: 'todo', isOpen: true },
    };
    let syncCreateRow;
    await reg.handlers.get('RequestSelfSyncImpl')({
      syncRecordId: 'psync-tsknew-1', connector: 'feishu_task', operation: 'task_create',
      title: '测试个人任务', targetSummary: '测试', task: taskRow.ref,
      payloadJson: buildFeishuTaskSyncRequest({ ...taskRow.properties, revision: taskRow.revision }, 'task_create').input.payloadJson,
    }, {
      edit: (_, apply) => apply({
        read: async ref => ref.type === 'Task' ? taskRow : syncCreateRow,
        queryAll: async () => [], follow: async () => [], readLinks: async () => [], link: async () => {},
        create: async (ref, properties) => { syncCreateRow = { ref, properties, revision: 1 }; },
      }),
    });
    const edits = [];
    await receiptImpl(receiptActions[0].input, {
      async edit(_ref, fn) {
        return fn({
          async read() { return syncCreateRow; },
          async follow(_r, nav) { return nav === 'task' ? [taskRow] : []; },
          async edit(ref, _rev, patch) {
            edits.push({ ref, patch });
            if (ref.type === 'Task') Object.assign(taskRow.properties, patch);
          },
        });
      },
    });
    assert.equal(taskRow.properties.externalTaskId, GUID_OPEN_PERSONAL_1);

    // Now drop task and apply task_complete receipt -> status MUST remain 'dropped'
    taskRow.properties.status = 'dropped';
    taskRow.properties.isOpen = false;
    const syncDoneRow = {
      ref: { type: 'ExternalSyncRecord', id: 'psync-tskdone-1' },
      revision: 1,
      properties: { status: 'queued', connector: 'feishu_task', operation: 'task_complete', payloadJson: '{}' },
    };
    const doneEdits = [];
    await assert.rejects(receiptImpl(receiptActions[1].input, {
      async edit(_ref, fn) {
        return fn({
          async read() { return syncDoneRow; },
          async follow(_r, nav) { return nav === 'task' ? [taskRow] : []; },
          async edit(ref, _rev, patch) { doneEdits.push({ ref, patch }); },
        });
      },
    }), /Personal source changed/);
    assert.equal(doneEdits.length, 0, 'task_complete receipt must not overwrite dropped task status');
    assert.equal(taskRow.properties.status, 'dropped');
  } finally {
    server.close();
    process.env.PATH = savedPath;
    if (savedToken === undefined) delete process.env.PERSONAL_EFFECT_CALLBACK_TOKEN;
    else process.env.PERSONAL_EFFECT_CALLBACK_TOKEN = savedToken;
    if (savedTasklist === undefined) delete process.env.MDN_PERSONAL_FEISHU_TASKLIST_GUID;
    else process.env.MDN_PERSONAL_FEISHU_TASKLIST_GUID = savedTasklist;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPersonalOntologyClient.queryAll paginates >100 rows using cursor and legacy nextCursor without truncation or loops', async () => {
  const totalTasks = 135;
  const allTasks = Array.from({ length: totalTasks }, (_, i) => ({
    ref: { type: 'Task', id: `task-p-${i + 1}` },
    revision: 1,
    properties: { id: `task-p-${i + 1}`, title: `Task ${i + 1}`, status: 'done', isOpen: false },
  }));
  const legacyItems = Array.from({ length: 120 }, (_, i) => ({
    ref: { type: 'ExternalSyncRecord', id: `psync-${i + 1}` },
    revision: 1,
    properties: { id: `psync-${i + 1}`, connector: 'feishu_task', status: 'dispatched' },
  }));

  const seenRequests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seenRequests.push(body.query);
      const { type, limit = 100, cursor } = body.query;
      if (type === 'Task') {
        const offset = cursor === 'cur-page-2' ? 100 : 0;
        const page = allTasks.slice(offset, offset + limit);
        const next = offset + limit < allTasks.length ? 'cur-page-2' : undefined;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items: page, ...(next ? { cursor: next } : {}) }));
        return;
      }
      if (type === 'ExternalSyncRecord') {
        const offset = cursor === 'legacy-page-2' ? 100 : 0;
        const page = legacyItems.slice(offset, offset + limit);
        const next = offset + limit < legacyItems.length ? 'legacy-page-2' : null;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items: page, nextCursor: next }));
        return;
      }
      if (type === 'LoopGuard') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items: [{ ref: { type: 'LoopGuard', id: 'lg-1' } }], cursor: 'same-cursor' }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unexpected_type' }));
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const client = createPersonalOntologyClient(`http://127.0.0.1:${port}`, 'test-token');

    const tasks = await client.queryAll('Task');
    assert.equal(tasks.length, totalTasks, 'must paginate past 100 rows using Foundry res.data.cursor');
    assert.equal(tasks[0].ref.id, 'task-p-1');
    assert.equal(tasks[totalTasks - 1].ref.id, `task-p-${totalTasks}`);
    assert.equal(seenRequests[0].cursor, undefined);
    assert.equal(seenRequests[1].cursor, 'cur-page-2');

    const syncRecs = await client.queryAll('ExternalSyncRecord');
    assert.equal(syncRecs.length, 120, 'must still support legacy res.data.nextCursor');

    const guarded = await client.queryAll('LoopGuard');
    assert.equal(guarded.length, 2, 'must break cleanly when server repeats the same cursor');
  } finally {
    server.close();
  }
});

test('reconcilePersonalTasksToFeishu runs sequential paginated queryAll (>100 tasks) without calling ListTasks and falls back when queryAll fails', async () => {
  // 1. Real HTTP server serving 116 tasks across 2 pages (100 closed + 16 including open WeChat + closed Feishu-linked on page 2)
  const page1Closed = Array.from({ length: 100 }, (_, i) => ({
    ref: { type: 'Task', id: `task-closed-${i + 1}` },
    revision: 1,
    properties: {
      id: `task-closed-${i + 1}`,
      title: `历史任务 ${i + 1}`,
      status: 'done',
      isOpen: false,
      sourceChannel: 'wechat',
      accessScope: 'PRIVATE',
      externalTaskId: null,
    },
  }));
  const page2Tasks = [
    ...Array.from({ length: 14 }, (_, i) => ({
      ref: { type: 'Task', id: `task-closed-${101 + i}` },
      revision: 1,
      properties: {
        id: `task-closed-${101 + i}`,
        title: `历史任务 ${101 + i}`,
        status: 'done',
        isOpen: false,
        sourceChannel: 'wechat',
        accessScope: 'PRIVATE',
        externalTaskId: null,
      },
    })),
    {
      ref: { type: 'Task', id: 'task-page2-wechat-open' },
      revision: 1,
      properties: {
        id: 'task-page2-wechat-open',
        title: '再次联系律师确认进展',
        status: 'todo',
        isOpen: true,
        sourceChannel: 'wechat',
        accessScope: 'PRIVATE',
        externalTaskId: null,
      },
    },
    {
      ref: { type: 'Task', id: 'task-page2-closed-remote-open' },
      revision: 3,
      properties: {
        id: 'task-page2-closed-remote-open',
        title: '订餐厅 前摊龙凤楼',
        status: 'done',
        isOpen: false,
        sourceChannel: 'feishu_task',
        accessScope: 'PRIVATE',
        externalTaskId: GUID_CLOSED_LOCAL_OPEN_REMOTE,
      },
    },
  ];
  const syncRecords = [
    {
      ref: { type: 'ExternalSyncRecord', id: 'psync-existing-1' },
      revision: 1,
      properties: {
        id: 'psync-existing-1',
        connector: 'feishu_task',
        operation: 'task_create',
        status: 'dispatched',
        dedupeKey: 'other-key',
      },
    },
  ];

  const eventLog = [];
  let inFlightQueries = 0;
  let maxConcurrentQueries = 0;
  let evaluateFunctionCalls = 0;
  const actionsDispatched = [];

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', async () => {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', ontologyRelease: 'rel12345678' }));
        return;
      }
      if (req.url === '/ontology/functions') {
        evaluateFunctionCalls += 1;
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'evaluateFunction_must_not_be_called_when_queryAll_succeeds' }));
        return;
      }
      if (req.url === '/ontology/query') {
        inFlightQueries += 1;
        maxConcurrentQueries = Math.max(maxConcurrentQueries, inFlightQueries);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const { type, cursor } = body.query;
        eventLog.push(`start:${type}:${cursor ?? 'p1'}`);
        // Small delay to prove Task completes before ExternalSyncRecord starts
        await new Promise(r => setTimeout(r, 10));
        eventLog.push(`end:${type}:${cursor ?? 'p1'}`);
        inFlightQueries -= 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        if (type === 'Task') {
          if (!cursor) {
            res.end(JSON.stringify({ items: page1Closed, cursor: 'task-p2' }));
          } else {
            res.end(JSON.stringify({ items: page2Tasks }));
          }
          return;
        }
        if (type === 'ExternalSyncRecord') {
          res.end(JSON.stringify({ items: syncRecords }));
          return;
        }
      }
      if (req.url === '/ontology/actions') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        actionsDispatched.push(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, id: body.requestId }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const client = createPersonalOntologyClient(`http://127.0.0.1:${port}`, 'test-token');
    const feishu = {
      status: 'ok',
      openTaskIds: [GUID_CLOSED_LOCAL_OPEN_REMOTE],
      openTasks: [],
      completedTasks: [],
    };
    const stats = {};
    const out = await reconcilePersonalTasksToFeishu({
      client,
      feishu,
      personalTasklistGuid: PERSONAL_LIST_GUID,
      apply: true,
      stats,
    });

    assert.equal(evaluateFunctionCalls, 0, 'Step B6 must not call slow ListTasks/ListExternalSyncRecords when queryAll succeeds');
    assert.equal(maxConcurrentQueries, 1, 'Step B6 must fetch Task and ExternalSyncRecord sequentially without gateway contention');
    assert.deepEqual(eventLog, [
      'start:Task:p1',
      'end:Task:p1',
      'start:Task:task-p2',
      'end:Task:task-p2',
      'start:ExternalSyncRecord:p1',
      'end:ExternalSyncRecord:p1',
    ]);
    assert.equal(out.createsQueued, 1, 'must discover open WeChat task located on page 2 (>100 rows)');
    assert.equal(out.completesQueued, 1, 'must discover closed Feishu-linked task located on page 2 (>100 rows)');
    assert.equal(actionsDispatched.length, 2);
  } finally {
    server.close();
  }

  // 2. Fallback verification: when queryAll rejects, falls back sequentially to evaluateFunction
  const fallbackEvents = [];
  let fallbackInFlight = 0;
  let fallbackMaxConcurrent = 0;
  const fallbackActions = [];
  const fallbackClient = {
    async queryAll(type) {
      fallbackEvents.push(`queryAll:${type}:fail`);
      throw new Error(`simulated queryAll failure for ${type}`);
    },
    async evaluateFunction(fn) {
      fallbackInFlight += 1;
      fallbackMaxConcurrent = Math.max(fallbackMaxConcurrent, fallbackInFlight);
      fallbackEvents.push(`start:${fn}`);
      await new Promise(r => setTimeout(r, 10));
      fallbackEvents.push(`end:${fn}`);
      fallbackInFlight -= 1;
      if (fn === 'ListTasks') {
        return {
          items: [
            {
              id: 'task-fallback-open',
              revision: 1,
              title: '跟进魏蕙玲完成本周款项汇出安排',
              status: 'todo',
              isOpen: true,
              sourceChannel: 'wechat',
              accessScope: 'PRIVATE',
              externalTaskId: null,
            },
          ],
        };
      }
      if (fn === 'ListExternalSyncRecords') return { items: [] };
      throw new Error(`unexpected fn ${fn}`);
    },
    async applyAction(action, requestId, input) {
      fallbackActions.push({ action, requestId, input });
      return { ok: true };
    },
  };

  const fallbackOut = await reconcilePersonalTasksToFeishu({
    client: fallbackClient,
    feishu: { status: 'ok', openTaskIds: [], openTasks: [], completedTasks: [] },
    personalTasklistGuid: PERSONAL_LIST_GUID,
    apply: true,
    stats: {},
  });
  assert.equal(fallbackMaxConcurrent, 1, 'fallback evaluateFunction calls must also remain sequential');
  assert.deepEqual(fallbackEvents, [
    'queryAll:Task:fail',
    'start:ListTasks',
    'end:ListTasks',
    'queryAll:ExternalSyncRecord:fail',
    'start:ListExternalSyncRecords',
    'end:ListExternalSyncRecords',
  ]);
  assert.equal(fallbackOut.createsQueued, 1);
  assert.equal(fallbackActions.length, 1);
});
