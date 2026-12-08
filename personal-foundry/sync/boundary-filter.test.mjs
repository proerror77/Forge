import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildClosedTaskIndex,
  buildCompanyWorkItemIndex,
  classifyPersonalBoundary,
  isClosedOrDroppedTask,
  isTrackedInCompanyWorkItems,
  normalizeTitleFingerprint,
  shouldExcludeFromPersonalLife,
} from './boundary-filter.mjs';
import {
  isDuplicateOfActiveCommitment,
  shouldSkipExtractedPersonalTask,
} from './sync-personal-life.mjs';

test('blocks ai_session source, AGENTS.md prompt leaks, image-gen, and local cleanup instructions', () => {
  const cases = [
    {
      title: '任意任务标题',
      sourceChannel: 'ai_session',
      expectedCategory: 'ai_session_noise',
    },
    {
      title: '推进 content-covers',
      currentSummary:
        '# AGENTS.md instructions <INSTRUCTIONS> # Working rules Reference links in this file resolve from `~/.codex/`.',
      expectedCategory: 'ai_session_noise',
    },
    {
      title: '为 content-covers 生成 16:9 hero.png 静物主图',
      expectedCategory: 'ai_session_noise',
    },
    {
      title: '用 mole 清理本地不需要的档案',
      expectedCategory: 'ai_session_noise',
    },
    {
      title: '本地磁盘档案清理',
      description: '已与助手确认清理方案，决定方案 1 与 2 全部执行',
      expectedCategory: 'ai_session_noise',
    },
  ];

  for (const c of cases) {
    const res = classifyPersonalBoundary(c);
    assert.equal(res.excluded, true, `Expected excluded: ${c.title}`);
    assert.equal(res.category, c.expectedCategory, `Unexpected category for ${c.title}: ${res.category}`);
  }
});

test('blocks automation scraper alerts and recruiting/commercial outreach', () => {
  const bossAlert = classifyPersonalBoundary({
    title: '【BOSS 投递】已停：Chrome 手动过验证 + 面板点确认恢复',
  });
  assert.equal(bossAlert.excluded, true);
  assert.equal(bossAlert.category, 'automation_alert');

  const recruiting = classifyPersonalBoundary({
    title: '烈熊科技：问王宾面试/岗位进度',
  });
  assert.equal(recruiting.excluded, true);
  assert.equal(recruiting.category, 'recruiting_commercial');
});

test('cross-ontology dedupes Feishu tasks already tracked in MDNCompany.WorkItem', () => {
  const companyWorkItems = [
    {
      ref: { type: 'WorkItem', id: 'wi-ftask-b7bb6f41f083681dfd' },
      properties: {
        id: 'wi-ftask-b7bb6f41f083681dfd',
        status: 'todo',
        name: '清理飞书云空间（总存储余量不足 10%）',
        sourceId: '790d43a3-cf6c-43f4-be3d-fd18681c5105',
        sourceSystem: 'feishu_task',
      },
    },
    {
      ref: { type: 'WorkItem', id: 'wi-ftask-f2d34a323bded55452' },
      properties: {
        id: 'wi-ftask-f2d34a323bded55452',
        status: 'todo',
        name: '完成 AWS 邮箱验证（新账号，别作废）',
        sourceId: '973dadac-7f0d-42c0-86dc-4da0ecbcfab5',
        sourceSystem: 'feishu_task',
      },
    },
  ];
  const workItemIndex = buildCompanyWorkItemIndex(companyWorkItems);

  // Match by dedupeKey (wi-ftask-* -> ftask-*)
  assert.equal(
    isTrackedInCompanyWorkItems(
      { dedupeKey: 'ftask-b7bb6f41f083681dfd', title: '清理飞书云空间（总存储余量不足 10%）' },
      workItemIndex,
    ),
    true,
  );
  // Match by raw Feishu sourceId even if title edited
  assert.equal(
    isTrackedInCompanyWorkItems(
      { taskId: '973dadac-7f0d-42c0-86dc-4da0ecbcfab5', title: 'AWS 邮箱验证' },
      workItemIndex,
    ),
    true,
  );
  // Match by normalized title fingerprint even without taskId
  assert.equal(
    isTrackedInCompanyWorkItems({ title: '完成 AWS 邮箱验证 (新账号, 别作废)' }, workItemIndex),
    true,
  );
  // Personal task NOT in MDNCompany.WorkItem must pass through
  assert.equal(
    isTrackedInCompanyWorkItems(
      { dedupeKey: 'ftask-09406b1ef2d8abc504', title: '带狗做检疫并续办狗证' },
      workItemIndex,
    ),
    false,
  );
});

test('never resurrects already dropped or done PersonalLife tasks', () => {
  const existingTasks = [
    {
      ref: { type: 'Task', id: 'task-ftask-a3ccf6b5397c4ab884' },
      properties: {
        id: 'task-ftask-a3ccf6b5397c4ab884',
        dedupeKey: 'ftask-a3ccf6b5397c4ab884',
        status: 'dropped',
        isOpen: false,
        title: '确认飞书 AI 会员 10/26 自动续期是否继续',
      },
    },
    {
      ref: { type: 'Task', id: 'task-ftask-bf2b274c4d03110ccb' },
      properties: {
        id: 'task-ftask-bf2b274c4d03110ccb',
        dedupeKey: 'ftask-bf2b274c4d03110ccb',
        status: 'dropped',
        isOpen: false,
        title: '确认 CHARCOAL SH 定金 ¥400 退款到账（已取消 11/7 订位）',
      },
    },
    {
      ref: { type: 'Task', id: 'task-ftask-ffe94293d30f9d4f73' },
      properties: {
        id: 'task-ftask-ffe94293d30f9d4f73',
        dedupeKey: 'ftask-ffe94293d30f9d4f73',
        status: 'dropped',
        isOpen: false,
        title: '退休紀念',
      },
    },
    {
      ref: { type: 'Task', id: 'task-ftask-e0a645fccacbb4abf9' },
      properties: {
        id: 'task-ftask-e0a645fccacbb4abf9',
        dedupeKey: 'ftask-e0a645fccacbb4abf9',
        status: 'todo',
        isOpen: true,
        title: '退休紀念禮物',
      },
    },
  ];
  const closedTaskIndex = buildClosedTaskIndex(existingTasks);

  assert.equal(
    isClosedOrDroppedTask(
      { dedupeKey: 'ftask-a3ccf6b5397c4ab884', title: '确认飞书 AI 会员 10/26 自动续期是否继续' },
      closedTaskIndex,
    ),
    true,
  );
  // Title fingerprint match even with different dedupeKey
  assert.equal(
    isClosedOrDroppedTask({ dedupeKey: 'tsk-other', title: '退休紀念' }, closedTaskIndex),
    true,
  );
  // Distinct open task (`退休紀念禮物`) must NOT be treated as closed (`退休紀念`)
  assert.equal(
    isClosedOrDroppedTask(
      { dedupeKey: 'ftask-e0a645fccacbb4abf9', title: '退休紀念禮物' },
      closedTaskIndex,
    ),
    false,
  );
});

test('shouldSkipExtractedPersonalTask enforces semantic guards while preserving all 10 legitimate personal tasks', () => {
  const activeCommitmentFingerprints = new Set([
    normalizeTitleFingerprint('给 Nic.Nie 分享自己用过的简报模板'),
  ]);

  // Casual remark / daily habit / duplicate commitment
  assert.equal(
    shouldSkipExtractedPersonalTask({ title: '完成手上产物后动手写底层引擎' }).reason,
    'casual_intention',
  );
  assert.equal(
    shouldSkipExtractedPersonalTask({ title: '每天给狗添加护心片2片及软骨素等四种保健品' }).reason,
    'daily_habit',
  );
  assert.equal(
    shouldSkipExtractedPersonalTask(
      { title: '给 Nic.Nie 分享自己用过的简报模板' },
      { hasSupportedCommitment: false, activeCommitmentFingerprints },
    ).reason,
    'duplicate_active_commitment',
  );
  // Linked sub-step with supportedCommitmentKey IS allowed
  assert.equal(
    shouldSkipExtractedPersonalTask(
      { title: '给 Nic.Nie 分享自己用过的简报模板' },
      { hasSupportedCommitment: true, activeCommitmentFingerprints },
    ).skip,
    false,
  );
  assert.equal(
    isDuplicateOfActiveCommitment('给 Nic.Nie 分享自己用过的简报模板', activeCommitmentFingerprints),
    true,
  );

  // All 10 legitimate personal tasks must pass cleanly
  const legitimatePersonalTasks = [
    '带狗做检疫并续办狗证',
    '办理狗的保险',
    '我要去体检',
    '申请 ether.fi Cash 卡片（KYC）',
    '退休紀念禮物',
    '馬代船速潛水',
    '訂餐廳 前攤龍鳳樓',
    '再次联系律师确认进展',
    '找出现有简报/PDF 模板并转给 Nic.Nie',
    '跟进魏蕙玲完成本周款项汇出安排',
  ];
  for (const title of legitimatePersonalTasks) {
    assert.equal(
      shouldExcludeFromPersonalLife({ title, sourceChannel: 'feishu_task' }),
      false,
      `Legitimate personal task must not be excluded by boundary-filter: ${title}`,
    );
    assert.equal(
      shouldSkipExtractedPersonalTask({ title }, { sourceChannel: 'feishu_task' }).skip,
      false,
      `Legitimate personal task must not be skipped: ${title}`,
    );
  }
});
