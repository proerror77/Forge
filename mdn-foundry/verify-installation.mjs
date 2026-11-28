import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const engineDirectory = process.argv[2];
const databaseUrl = process.env.MDN_TEST_DATABASE_URL;
if (!engineDirectory || !databaseUrl) throw new Error('需要 Foundry dist/engine 路径和 MDN_TEST_DATABASE_URL');
const endpoint = new URL(databaseUrl);
if (endpoint.protocol !== 'postgres:' || endpoint.hostname !== '127.0.0.1' || endpoint.password !== 'synthetic-only') {
  throw new Error('验证使用回环地址上的临时测试数据库');
}

const fromEngine = path => import(pathToFileURL(resolve(engineDirectory, path)).href);
const [{ loadInstallation }, { Database }, { Metadata }, { Access, businessGrants, setGrants }, { createHostApp }, { readConfig }] =
  await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/database.js'),
    fromEngine('packages/runtime/metadata.js'),
    fromEngine('packages/runtime/access.js'),
    fromEngine('apps/gateway/host.js'),
    fromEngine('packages/core/config.js'),
  ]);

const fixture = await mkdtemp(join(tmpdir(), 'mdn-company-test-'));
let db;
let server;

try {
  const manifest = execFileSync(process.execPath, [
    fileURLToPath(new URL('./package-installation.mjs', import.meta.url)), engineDirectory, fixture,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  assert.equal(model.document.id, 'MDNCompany');
  assert.equal(model.document.version, '0.2.0');

  db = new Database(databaseUrl, 'eigos_mdn_' + randomUUID().replaceAll('-', ''), installation.runtimeId('mdn-company-test'));
  await db.initialize();
  const publisher = { owner: 'fixture-publisher', scopes: [] };
  await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const published = await new Metadata(db, model.document.id)
    .publish(model.document, capabilities, await Access.load(db, publisher));

  const owner = 'fixture-operator';
  const otherOwner = 'fixture-other';
  const write = ['ontology:read', 'ontology:write'];
  const principals = new Map([
    ['operator', { owner, scopes: write, clientId: 'fixture-console' }],
    ['reader', { owner, scopes: ['ontology:read'], clientId: 'fixture-reader' }],
    ['other', { owner: otherOwner, scopes: write, clientId: 'fixture-other-console' }],
  ]);
  const config = readConfig({
    DATABASE_URL: databaseUrl, EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-fixture-token-'.repeat(2), PUBLIC_URL: 'http://127.0.0.1',
  });
  const { app } = createHostApp(config, db, capabilities, model.document.id, async token => principals.get(token));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  async function call(path, body, token = 'operator') {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, data: await response.json() };
  }

  async function ok(pending) {
    const { status, data } = await pending;
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  }

  const action = (name, requestId, input, token) => call('/ontology/actions', { action: name, requestId, input }, token);
  const query = (input, token) => ok(call('/ontology/query', { query: input }, token)).then(result => result.items);
  const fn = (name, input = {}, token = 'operator') => ok(call('/ontology/functions', { function: name, input }, token));
  const follow = (object, link, type, token) => query({ type, from: { object, link } }, token);
  const readOne = async (type, id, token) => {
    const [item] = await query({ type, where: { id } }, token);
    assert(item, `Missing ${type}:${id}`);
    return item;
  };
  const source = (type, version) => ({
    sourceRef: 'fixture:' + type, sourceVersion: version, occurredAt: '2026-11-01T04:00:00Z',
  });

  // =========================================================================
  // Part 1: 0.1.0 full regression suite (backward compatibility + delivery loop)
  // =========================================================================
  const projectInput = {
    id: 'demo-project', name: '合成交付项目', kind: 'client_delivery',
    objective: '交付合成数据的演示', businessOwner: '示例委托方', primaryOwner: '示例负责人',
  };
  const health = await ok(call('/health'));
  assert.equal(health.ontologyRelease, published.release);
  assert.equal(health.definitionDigest, model.digest);
  assert.equal((await fetch(base + '/workbench/')).status, 200);
  assert.equal((await action('RegisterProject', 'project', projectInput, 'unknown')).status, 401);
  assert.equal((await action('RegisterProject', 'project', projectInput)).status, 403);
  await setGrants(db, owner, businessGrants(model));
  await setGrants(db, otherOwner, businessGrants(model));

  const project = await ok(action('RegisterProject', 'project', projectInput));
  assert.equal((await action('RegisterProject', 'reader-project', projectInput, 'reader')).status, 403);
  assert.equal((await query({ type: 'Project' }, 'reader')).length, 1);
  assert.deepEqual(await query({ type: 'Project' }, 'other'), []);

  // Verify 0.2.0 default ownership boundary & multi-dimensional status on 0.1.0-style RegisterProject
  const projectDoc = await readOne('Project', project.id);
  assert.equal(projectDoc.properties.commissioner, '示例委托方');
  assert.equal(projectDoc.properties.executor, 'ManDoNothing');
  assert.equal(projectDoc.properties.commercialStage, 'uncontracted');
  assert.equal(projectDoc.properties.deliveryStage, 'in_progress');
  assert.equal(projectDoc.properties.acceptanceStage, 'not_started');

  const commitmentInput = {
    project, id: 'demo-commitment', name: '展示样本风险', recipient: '示例委托方',
    primaryOwner: '示例负责人', dueCondition: '下次样本评审', criterion: '识别约定样本风险',
    scopeEvidence: source('scope', 'signed-v1'),
  };
  assert.equal((await action('RecordCommitment', 'isolation', commitmentInput, 'other')).status, 404);
  const commitment = await ok(action('RecordCommitment', 'commitment', commitmentInput));
  assert.deepEqual(await ok(action('RecordCommitment', 'commitment', commitmentInput)), commitment);
  assert.equal((await action('RecordCommitment', 'commitment', { ...commitmentInput, name: '变更内容' })).status, 409);

  const currentCommitment = () => readOne('Commitment', commitment.id);
  const submitInput = (version, expectedRevision) => ({
    commitment, expectedRevision, version, name: '样本演示 ' + version,
    artifactRef: 'fixture:artifact/' + version, verification: source('test', version),
  });
  const reviewInput = (delivery, expectedRevision, result, decisionEvidence) => ({
    commitment, delivery, expectedRevision, result, reviewer: '示例授权验收人',
    authorityBasis: '示例范围确认', decisionEvidence,
  });

  let current = await currentCommitment();
  assert.equal(current.properties.state, 'open');
  const v1Input = submitInput('v1', current.revision);
  const v1 = await ok(action('SubmitDeliverable', 'v1', v1Input));
  current = await currentCommitment();
  assert.equal(current.properties.state, 'in_review');
  assert.deepEqual(await follow(v1, 'review', 'AcceptanceReview'), []);
  assert.equal((await action('RecordAcceptance', 'test-as-acceptance',
    reviewInput(v1, current.revision, 'accepted', v1Input.verification))).status, 409);
  assert.deepEqual(await follow(v1, 'review', 'AcceptanceReview'), []);
  const changes = await ok(action('RecordAcceptance', 'needs-changes',
    reviewInput(v1, current.revision, 'needs_changes', source('decision', 'v1'))));
  current = await currentCommitment();
  assert.equal(current.properties.state, 'needs_changes');
  assert.equal((await action('SubmitDeliverable', 'reuse-v1', submitInput('v1', current.revision))).status, 409);
  assert.deepEqual(await currentCommitment(), current);
  assert.equal((await action('SubmitDeliverable', 'stale-v2', submitInput('v2', current.revision - 1))).status, 409);
  const v2Input = submitInput('v2', current.revision);
  const submissions = await Promise.all([
    action('SubmitDeliverable', 'v2-first', v2Input), action('SubmitDeliverable', 'v2-second', v2Input),
  ]);
  assert.deepEqual(submissions.map(item => item.status).sort(), [200, 409]);
  const v2 = submissions.find(item => item.status === 200).data;
  current = await currentCommitment();
  assert.equal(current.properties.currentDeliveryId, v2.id);
  assert.equal((await action('RecordAcceptance', 'old-version',
    reviewInput(v1, current.revision, 'accepted', source('decision', 'wrong-version')))).status, 409);
  assert.equal((await currentCommitment()).revision, current.revision);

  const decision = reviewInput(v2, current.revision, 'accepted', source('decision', 'v2'));
  const review = await ok(action('RecordAcceptance', 'accepted', decision));
  assert.deepEqual(await ok(action('RecordAcceptance', 'accepted', decision)), review);
  assert.equal((await currentCommitment()).properties.state, 'fulfilled');
  assert.equal((await follow(v1, 'review', 'AcceptanceReview'))[0].ref.id, changes.id);
  assert.equal((await follow(review, 'criterion', 'AcceptanceCriterion'))[0].properties.requirement, commitmentInput.criterion);
  assert.equal((await follow(review, 'decisionEvidence', 'Evidence'))[0].properties.kind, 'acceptance_decision');
  assert.equal((await follow(review, 'delivery', 'DeliverableVersion'))[0].properties.version, 'v2');
  assert.equal((await follow(commitment, 'scopeEvidence', 'Evidence'))[0].properties.kind, 'confirmed_scope');
  assert.equal((await query({ type: 'AcceptanceReview' })).length, 2);

  const logs = await follow(commitment, 'stateLogs', 'CommitmentStateLog');
  assert.deepEqual(logs.map(row => row.properties.newState).sort(),
    ['fulfilled', 'in_review', 'in_review', 'needs_changes', 'open']);
  assert(logs.every(row => row.properties.release === published.release));

  // =========================================================================
  // Part 2: 0.2.0 Project multi-dimensional updates
  // =========================================================================
  await ok(action('UpdateProjectDimensions', 'proj-dim-1', {
    project,
    expectedRevision: projectDoc.revision,
    commercialStage: 'contracted',
    deliveryStage: 'delivered',
    deploymentStage: 'pilot',
    acceptanceStage: 'accepted',
    billingStage: 'invoiced',
    dataScope: 'client_confidential',
    ipReusePolicy: 'company_reusable',
    confirmationState: 'confirmed',
  }));
  // Stale revision rejected
  assert.equal((await action('UpdateProjectDimensions', 'proj-dim-stale', {
    project, expectedRevision: projectDoc.revision, billingStage: 'paid',
  })).status, 409);
  const updatedProject = await readOne('Project', project.id);
  assert.equal(updatedProject.properties.commercialStage, 'contracted');
  assert.equal(updatedProject.properties.acceptanceStage, 'accepted');
  assert.equal(updatedProject.properties.billingStage, 'invoiced');

  // =========================================================================
  // Part 3: 0.2.0 CRM layer (Organization, Person, Opportunity + Provenance)
  // =========================================================================
  const org = await ok(action('RegisterOrganization', 'org-1', {
    id: 'org-synth-client',
    name: '合成客户集团',
    orgRole: 'client',
    legalName: 'Synthetic Client Holdings Ltd.',
    aliases: ['SynthClient'],
    customerStatus: 'active_client',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'acc_synth_001',
    sourceVersion: 'ttl-2026-11-28',
    occurredAt: '2026-11-01T00:00:00Z',
    confirmationState: 'confirmed',
  }));
  const person = await ok(action('RegisterPerson', 'person-1', {
    id: 'person-synth-vp',
    name: '合成业务负责人',
    organization: org,
    roleTitle: 'VP Engineering',
    contactValidity: 'reachable',
    channelRef: 'crm:contact/cnt_synth_001',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'cnt_synth_001',
    sourceVersion: 'ttl-2026-11-28',
    confirmationState: 'confirmed',
  }));
  assert.equal((await follow(person, 'organization', 'Organization'))[0].ref.id, org.id);

  const oppWon = await ok(action('RecordOpportunity', 'opp-1', {
    id: 'opp-synth-phase1',
    name: '合成一期咨询商机',
    stage: 'qualified',
    primaryOwner: '示例负责人',
    organization: org,
    primaryContact: person,
    opportunityType: 'consulting',
    amountUsd: 45000,
    currency: 'USD',
    pricingStatus: 'quoted',
    winRate: 70,
    nextAction: '确认一期 SOW 范围',
    nextActionDue: '2026-11-15',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'opp_synth_001',
    sourceVersion: 'ttl-2026-11-28',
    confirmationState: 'confirmed',
  }));
  const oppWonRev1 = (await readOne('Opportunity', oppWon.id)).revision;
  // Same stage rejected by CanAdvanceOpportunityStage
  assert.equal((await action('AdvanceOpportunityStage', 'opp-noop', {
    opportunity: oppWon, expectedRevision: oppWonRev1, stage: 'qualified',
  })).status, 409);
  await ok(action('AdvanceOpportunityStage', 'opp-win', {
    opportunity: oppWon, expectedRevision: oppWonRev1, stage: 'won', pricingStatus: 'contracted', winRate: 100,
  }));
  const oppWonRev2 = (await readOne('Opportunity', oppWon.id)).revision;
  // Terminal stage 'won' cannot advance further
  assert.equal((await action('AdvanceOpportunityStage', 'opp-after-won', {
    opportunity: oppWon, expectedRevision: oppWonRev2, stage: 'negotiation',
  })).status, 409);

  // Active opportunity in negotiation for executive overview
  await ok(action('RecordOpportunity', 'opp-2', {
    id: 'opp-synth-phase2',
    name: '合成二期平台化商机',
    stage: 'negotiation',
    primaryOwner: '示例负责人',
    organization: org,
    primaryContact: person,
    amountUsd: 120000,
    currency: 'USD',
    pricingStatus: 'quoted',
    winRate: 60,
    nextAction: '评审二期报价条款',
    nextActionDue: '2026-12-05',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'opp_synth_002',
    sourceVersion: 'ttl-2026-11-28',
    confirmationState: 'provisional',
  }));

  // =========================================================================
  // Part 4: 0.2.0 Execution, WorkItem, Dependency blocking & CommercialMilestone guard
  // =========================================================================
  const deliveryCommitment = await ok(action('RecordCommitment', 'commit-2', {
    project,
    id: 'demo-commitment-2',
    name: '完成二期接入验收包',
    recipient: '合成客户集团',
    primaryOwner: '示例负责人',
    dueCondition: '2026-12-05 前提交并验收',
    dueAt: '2026-12-05T08:00:00Z',
    criterion: '通过客户环境接入验收检查',
    scopeEvidence: source('scope-2', 'sow-v2'),
    sourceSystem: 'forge_repo',
    sourceId: 'synth:D-002',
    confirmationState: 'confirmed',
  }));
  const workItem = await ok(action('RecordWorkItem', 'wi-1', {
    project,
    commitment: deliveryCommitment,
    id: 'wi-synth-connector',
    name: '配置客户侧只读凭据映射',
    primaryOwner: '示例负责人',
    status: 'in_progress',
    dueCondition: '依赖客户安全团队批复',
    dueAt: '2026-12-03T08:00:00Z',
  }));
  const wiRev1 = (await readOne('WorkItem', workItem.id)).revision;
  await ok(action('UpdateWorkItemStatus', 'wi-block', {
    workItem, expectedRevision: wiRev1, status: 'blocked',
  }));
  const dep = await ok(action('RecordDependency', 'dep-1', {
    id: 'dep-synth-sec',
    name: '等待客户只读测试账号开通',
    kind: 'blocks',
    blockingTargetType: 'Commitment',
    blockingTargetId: deliveryCommitment.id,
    reason: '缺少客户测试租户 OAuth Client ID',
    project,
    blockedCommitment: deliveryCommitment,
    blockedWorkItem: workItem,
    blockerOwner: '合成客户安全负责人',
  }));

  // Query detects blocked & due-soon commitment
  const blockedBefore = await fn('ListAttentionCommitments', {
    projectId: project.id, referenceTime: '2026-11-28T10:00:00Z', withinDays: 14,
  }, 'reader');
  assert.equal(blockedBefore.blockedCount, 1);
  assert.equal(blockedBefore.dueSoonCount, 1);
  assert.equal(blockedBefore.items[0].id, deliveryCommitment.id);
  assert.equal(blockedBefore.items[0].isBlocked, true);
  assert.equal(blockedBefore.items[0].activeBlockers[0].id, dep.id);

  // Resolve dependency & verify repeat resolve rejected
  const depRev1 = (await readOne('Dependency', dep.id)).revision;
  await ok(action('ResolveDependency', 'dep-resolve', {
    dependency: dep, expectedRevision: depRev1, status: 'resolved', resolutionNote: '客户已下发测试只读账号',
  }));
  const depRev2 = (await readOne('Dependency', dep.id)).revision;
  assert.equal((await action('ResolveDependency', 'dep-resolve-again', {
    dependency: dep, expectedRevision: depRev2, status: 'waived',
  })).status, 409);

  // Submit deliverable for commitment-2 (now in_review -> internal verification ONLY, NOT accepted yet)
  const c2Rev1 = (await readOne('Commitment', deliveryCommitment.id)).revision;
  const c2Delivery = await ok(action('SubmitDeliverable', 'c2-v1', {
    commitment: deliveryCommitment,
    expectedRevision: c2Rev1,
    version: 'v1',
    name: '二期接入验收包 v1',
    artifactRef: 'fixture:artifact/c2-v1',
    verification: source('internal-test-c2', 'v1'),
  }));

  // Verify ListPendingAcceptances sees c2Delivery before acceptance
  const pendingAcc = await fn('ListPendingAcceptances', { projectId: project.id }, 'reader');
  assert.equal(pendingAcc.count, 1);
  assert.equal(pendingAcc.items[0].deliveryId, c2Delivery.id);

  // CommercialMilestone tied to deliveryCommitment MUST reject trigger_met/invoiced/paid while only internally verified!
  const milestone = await ok(action('RecordCommercialMilestone', 'ms-1', {
    project,
    commitment: deliveryCommitment,
    id: 'ms-synth-final',
    name: '二期验收尾款节点',
    contractRef: 'SOW-SYNTH-2026-02',
    triggerCondition: '客户书面确认二期接入验收包后 15 日内付款',
    amount: 30000,
    currency: 'USD',
    dueAt: '2026-12-20T00:00:00Z',
    requiresAcceptedCommitment: true,
  }));
  const msRev1 = (await readOne('CommercialMilestone', milestone.id)).revision;
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-premature-trigger', {
    milestone, expectedRevision: msRev1, status: 'trigger_met',
  })).status, 409);
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-premature-invoice', {
    milestone, expectedRevision: msRev1, status: 'invoiced', invoiceRef: 'INV-PREMATURE',
  })).status, 409);

  // Now record real acceptance on commitment-2 -> CommercialMilestone can proceed to trigger_met -> paid
  const c2Rev2 = (await readOne('Commitment', deliveryCommitment.id)).revision;
  await ok(action('RecordAcceptance', 'c2-accept', {
    commitment: deliveryCommitment,
    expectedRevision: c2Rev2,
    delivery: c2Delivery,
    result: 'accepted',
    reviewer: '合成客户验收负责人',
    authorityBasis: 'SOW-SYNTH-2026-02 第 4 条',
    decisionEvidence: source('client-signoff-c2', 'signed-2026-12-04'),
  }));
  await ok(action('AdvanceCommercialMilestone', 'ms-trigger-ok', {
    milestone, expectedRevision: msRev1, status: 'trigger_met',
  }));
  const msRev2 = (await readOne('CommercialMilestone', milestone.id)).revision;
  await ok(action('AdvanceCommercialMilestone', 'ms-paid-ok', {
    milestone,
    expectedRevision: msRev2,
    status: 'paid',
    invoiceRef: 'INV-SYNTH-002',
    paymentReceipt: source('bank-wire-c2', 'wire-2026-12-10'),
  }));
  const msRev3 = (await readOne('CommercialMilestone', milestone.id)).revision;
  assert.equal((await follow(milestone, 'paymentReceipt', 'Evidence'))[0].properties.kind, 'billing_receipt');
  // Paid milestone is terminal
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-after-paid', {
    milestone, expectedRevision: msRev3, status: 'disputed',
  })).status, 409);

  // Create one more in_review commitment so executive overview shows a live pending acceptance too
  const pendingReviewCommit = await ok(action('RecordCommitment', 'commit-3', {
    project,
    id: 'demo-commitment-3',
    name: '提交阶段三治理清单',
    recipient: '合成客户集团',
    primaryOwner: '示例负责人',
    dueCondition: '2026-12-06 客户审阅',
    dueAt: '2026-12-06T08:00:00Z',
    criterion: '覆盖权限边界与回滚演练项',
    scopeEvidence: source('scope-3', 'sow-v3'),
  }));
  const c3Rev1 = (await readOne('Commitment', pendingReviewCommit.id)).revision;
  await ok(action('SubmitDeliverable', 'c3-v1', {
    commitment: pendingReviewCommit,
    expectedRevision: c3Rev1,
    version: 'v1',
    name: '治理清单 v1',
    artifactRef: 'fixture:artifact/c3-v1',
    verification: source('internal-test-c3', 'v1'),
  }));

  // =========================================================================
  // Part 5: 0.2.0 Decision lifecycle & DecisionStatusLog machinery
  // =========================================================================
  const dec1 = await ok(action('RecordDecision', 'dec-1', {
    id: 'dec-synth-crm-sync',
    name: '确定 CRM 来源同步策略',
    question: 'Operation Forge CRM 保留独立运行并同步，还是直接迁入 Foundry？',
    decider: '公司负责人',
    affectedScope: 'CRM 与 MDNCompany 经营台账',
    project,
    optionsSummary: 'A: 保留独立运行+版本化同步；B: 一次性迁入',
    dueAt: '2026-12-01T10:00:00Z',
  }));
  const dec2 = await ok(action('RecordDecision', 'dec-2', {
    id: 'dec-synth-pa-write',
    name: '决定 PA 整理写入授权边界',
    question: '是否允许整理类 PA 写入非验收类草稿对象？',
    decider: '公司负责人',
    affectedScope: 'PA MCP 接入权限矩阵',
    project,
    dueAt: '2026-12-02T10:00:00Z',
  }));

  const dec1Rev1 = (await readOne('Decision', dec1.id)).revision;
  await ok(action('ResolveDecision', 'dec-1-decide', {
    decision: dec1,
    expectedRevision: dec1Rev1,
    status: 'decided',
    decisionOutcome: '保留 CRM 独立运行，通过版本化 Provenance 同步到 MDNCompany',
    rationale: '降低切换风险并保留飞书 Base 投影工作流',
    basisEvidence: source('adr-crm', 'v1'),
  }));
  const dec1Rev2 = (await readOne('Decision', dec1.id)).revision;
  // Cannot decide again once already decided
  assert.equal((await action('ResolveDecision', 'dec-1-redecide', {
    decision: dec1,
    expectedRevision: dec1Rev2,
    status: 'decided',
    decisionOutcome: '重复定案',
    rationale: '不应允许',
  })).status, 409);
  // Can supersede a decided decision
  await ok(action('ResolveDecision', 'dec-1-supersede', {
    decision: dec1,
    expectedRevision: dec1Rev2,
    status: 'superseded',
    decisionOutcome: '由阶段二统一架构 ADR 替代',
    rationale: '阶段二重新评估后替代',
    supersededById: dec2.id,
    basisEvidence: source('adr-crm', 'v2'),
  }));
  const dec1Rev3 = (await readOne('Decision', dec1.id)).revision;
  // Terminal 'superseded' cannot transition further
  assert.equal((await action('ResolveDecision', 'dec-1-after-superseded', {
    decision: dec1,
    expectedRevision: dec1Rev3,
    status: 'superseded',
    decisionOutcome: '再次替代',
    rationale: '不应允许',
  })).status, 409);

  const decisionLogs = await follow(dec1, 'statusLogs', 'DecisionStatusLog');
  assert.deepEqual(decisionLogs.map(row => row.properties.newState).sort(), ['decided', 'pending', 'superseded']);

  // =========================================================================
  // Part 6: 0.2.0 Owned Product & Company Assets
  // =========================================================================
  const ownedProduct = await ok(action('RegisterProject', 'owned-prod-1', {
    id: 'prod-eigos-synth',
    name: 'EIGOS 自有产品（合成）',
    kind: 'owned_product',
    objective: '构建可复用的企业级 Ontology 与 Agent 运行时底座',
    businessOwner: 'ManDoNothing',
    primaryOwner: '示例产品负责人',
    commissioner: 'ManDoNothing',
    executor: 'ManDoNothing',
    dataScope: 'company_internal',
    ipReusePolicy: 'company_reusable',
    commercialStage: 'uncontracted',
    deliveryStage: 'in_progress',
    deploymentStage: 'production',
    acceptanceStage: 'accepted',
    billingStage: 'not_applicable',
  }));
  await ok(action('RegisterAsset', 'asset-1', {
    id: 'asset-foundry-engine',
    name: 'MDN Foundry Engine',
    assetKind: 'engine',
    version: '0.3.0',
    owner: 'ManDoNothing',
    maintainer: '平台团队',
    reuseScope: 'company_internal',
    status: 'active',
    project: ownedProduct,
    canonicalRef: 'repo:MDN-Man-Do-Nothing-Foundry@v0.3.0',
    description: '公司核心本体与运行时引擎',
  }));
  await ok(action('RegisterAsset', 'asset-2', {
    id: 'asset-forge-landing',
    name: 'Forge Landing Website',
    assetKind: 'website',
    version: '1.2.0',
    owner: 'ManDoNothing',
    maintainer: '增长与品牌团队',
    reuseScope: 'open_source',
    status: 'active',
    canonicalRef: 'https://mandonothing.example.com',
  }));

  // =========================================================================
  // Part 7: 0.2.0 Federated ProjectSummary deduplication, superseding & revocation
  // =========================================================================
  const summaryV1Input = {
    sourceInstallation: 'eigos-prod-synth',
    sourceOntology: 'Eigos',
    sourceObjectId: 'release-0.3.0',
    summaryVersion: 'v1',
    name: 'EIGOS 0.3.0 稳定版摘要',
    occurredAt: '2026-11-28T09:00:00Z',
    disclosureLevel: 'company_internal',
    evidenceRef: 'eigos:release/v0.3.0#sha256:abc123',
    project: ownedProduct,
    summaryKind: 'milestone_status',
    summaryText: 'Foundry 0.3.0 引擎通过硬化测试套件并标记发版。',
  };
  const summaryV1 = await ok(action('PublishProjectSummary', 'sum-v1', summaryV1Input));
  // Exact same requestId + same input -> idempotent replay (200)
  assert.deepEqual(await ok(action('PublishProjectSummary', 'sum-v1', summaryV1Input)), summaryV1);
  // Different requestId + same (sourceInstallation, sourceOntology, sourceObjectId, summaryVersion) -> 409 dedupe!
  assert.equal((await action('PublishProjectSummary', 'sum-v1-dup', summaryV1Input)).status, 409);

  // Publish v2 superseding v1 -> v1 automatically becomes stale
  const summaryV2 = await ok(action('PublishProjectSummary', 'sum-v2', {
    ...summaryV1Input,
    summaryVersion: 'v2',
    name: 'EIGOS 0.3.0 修订版摘要',
    occurredAt: '2026-11-28T10:00:00Z',
    supersedesId: summaryV1.id,
  }));
  assert.equal((await readOne('ProjectSummary', summaryV1.id)).properties.status, 'stale');
  assert.equal((await readOne('ProjectSummary', summaryV2.id)).properties.status, 'active');

  // Revoke v2 -> cannot transition to stale or revoke again
  const v2Rev = (await readOne('ProjectSummary', summaryV2.id)).revision;
  await ok(action('RevokeProjectSummary', 'sum-v2-revoke', {
    summary: summaryV2, expectedRevision: v2Rev, revocationReason: '上游口径修正撤回',
  }));
  const v2RevAfter = (await readOne('ProjectSummary', summaryV2.id)).revision;
  assert.equal((await readOne('ProjectSummary', summaryV2.id)).properties.status, 'revoked');
  assert.equal((await action('MarkProjectSummaryStale', 'sum-v2-after-revoke', {
    summary: summaryV2, expectedRevision: v2RevAfter,
  })).status, 409);
  assert.equal((await action('RevokeProjectSummary', 'sum-v2-revoke-again', {
    summary: summaryV2, expectedRevision: v2RevAfter, revocationReason: '重复撤销',
  })).status, 409);

  // Publish v3 (valid) and v4 (already expired) -> executive overview counts only active non-expired summary (1)
  await ok(action('PublishProjectSummary', 'sum-v3', {
    ...summaryV1Input,
    summaryVersion: 'v3',
    name: 'EIGOS 0.3.0 正式口径摘要',
    occurredAt: '2026-11-28T11:00:00Z',
    expiresAt: '2026-12-28T00:00:00Z',
  }));
  await ok(action('PublishProjectSummary', 'sum-v4-expired', {
    ...summaryV1Input,
    summaryVersion: 'v4',
    name: 'EIGOS 0.3.0 过期测试摘要',
    occurredAt: '2026-11-20T11:00:00Z',
    expiresAt: '2026-11-25T00:00:00Z',
  }));

  // =========================================================================
  // Part 8: 0.2.0 Executive Home Dashboard read-only Query Functions (5 questions + overview)
  // =========================================================================
  const overview = await fn('GetExecutiveOverview', {
    referenceTime: '2026-11-28T10:00:00Z', withinDays: 14,
  }, 'reader');
  assert.equal(overview.pendingDecisions.count, 1);
  assert.equal(overview.pendingDecisions.items[0].id, dec2.id);
  assert.equal(overview.attentionCommitments.count, 1);
  assert.equal(overview.attentionCommitments.items[0].id, pendingReviewCommit.id);
  assert.equal(overview.attentionCommitments.dueSoonCount, 1);
  assert.equal(overview.activeOpportunities.count, 1);
  assert.equal(overview.activeOpportunities.totalAmountUsd, 120000);
  assert.equal(overview.activeOpportunities.items[0].organizationName, '合成客户集团');
  assert.equal(overview.pendingAcceptances.count, 1);
  assert.equal(overview.pendingAcceptances.items[0].commitmentId, pendingReviewCommit.id);
  assert.equal(overview.ownedProductsAndAssets.ownedProducts.length, 1);
  assert.equal(overview.ownedProductsAndAssets.ownedProducts[0].assetCount, 1);
  assert.equal(overview.ownedProductsAndAssets.assets.length, 2);
  assert.equal(overview.activeProjectSummariesCount, 1);
  assert.equal(overview.pendingCommercialMilestonesCount, 0);

  // Verify individual read-only functions also work with reader token
  assert.equal((await fn('ListPendingDecisions', {}, 'reader')).count, 1);
  assert.equal((await fn('ListActiveOpportunities', { stage: 'negotiation' }, 'reader')).count, 1);
  assert.equal((await fn('ListOwnedProductsAndAssets', { assetKind: 'website' }, 'reader')).assets.length, 1);

  console.log(JSON.stringify({
    ontology: model.document.id,
    version: model.document.version,
    definitionDigest: model.digest,
    release: published.release,
    cases: [
      'authorization', 'owner-isolation', 'acceptance-evidence', 'revision-conflict',
      'concurrent-submit', 'idempotency', 'version-lineage', 'machinery-log',
      'project-dimensions', 'crm-entities', 'workitem-dependency-blocking',
      'decision-lifecycle', 'owned-products-assets', 'project-summary-federation',
      'commercial-milestone-guard', 'executive-query-functions',
    ],
  }));
} finally {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  try {
    if (db) await db.query('DROP SCHEMA IF EXISTS ' + db.schema + ' CASCADE');
  } finally {
    try { await db?.close(); } finally { await rm(fixture, { recursive: true, force: true }); }
  }
}
