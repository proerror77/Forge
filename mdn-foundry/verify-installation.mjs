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
  assert.equal(model.document.version, '0.3.0');

  // Verify published 0.3.0 structural contracts
  assert.equal(model.resolvedDocument.dataSources.length, 4);
  assert(model.interfaces.has('ProvenanceTracked'));
  assert(model.interfaces.has('OwnedRecord'));
  assert(model.interfaces.has('Blockable'));
  assert(model.interfaces.has('Scenario'));
  assert(model.interfaces.has('ProcessLog'));
  assert(model.objects.has('OntologyScenario'));
  assert(model.objects.has('CommitmentStateLog'));
  assert(model.objects.has('DecisionStatusLog'));
  assert(model.objects.has('OpportunityStageLog'));
  assert(model.objects.has('CommercialMilestoneStatusLog'));
  assert(model.actions.has('MergeScenarioProposal'));
  assert(model.actions.has('SubmitScenarioReviewForMerge'));
  assert(model.actions.has('ApproveAndMergeScenarioReview'));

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
    ['pa-curator', { owner, scopes: write, clientId: 'pa-hermes-curator' }],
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
  const service = (op, body, token = 'operator') => ok(call('/ontology/services/' + op, body, token));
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
  // Part 1: 0.1.0 full regression suite + 0.3.0 CommitmentCurrentDelivery & 1:N Criteria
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

  // Verify default ownership boundary, multi-dimensional status & immutable recordedAt
  const projectDoc = await readOne('Project', project.id);
  const projectOrigRecordedAt = projectDoc.properties.recordedAt;
  assert(projectOrigRecordedAt);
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

  // 0.3.0: 1:N AcceptanceCriterion per Commitment
  const extraCriterion = await ok(action('AddAcceptanceCriterion', 'ac-extra-1', {
    commitment,
    id: 'demo-commitment-ac-2',
    name: '脱敏合规检查',
    requirement: '所有样本数据均不含真实客户 PII',
  }));
  const criteriaList = await follow(commitment, 'criteria', 'AcceptanceCriterion');
  assert.equal(criteriaList.length, 2);

  // 0.3.0: UpdateCommitmentMetadata preserves recordedAt and updates updatedAt
  const commBeforeMeta = await readOne('Commitment', commitment.id);
  await ok(action('UpdateCommitmentMetadata', 'comm-meta-1', {
    commitment,
    expectedRevision: commBeforeMeta.revision,
    dueCondition: '下次样本评审（已更新口径）',
  }));
  const commAfterMeta = await readOne('Commitment', commitment.id);
  assert.equal(commAfterMeta.properties.recordedAt, commBeforeMeta.properties.recordedAt);
  assert(commAfterMeta.properties.updatedAt >= commBeforeMeta.properties.updatedAt);

  const currentCommitment = () => readOne('Commitment', commitment.id);
  const submitInput = (version, expectedRevision) => ({
    commitment, expectedRevision, version, name: '样本演示 ' + version,
    artifactRef: 'fixture:artifact/' + version, verification: source('test', version),
  });
  const reviewInput = (delivery, expectedRevision, result, decisionEvidence, extra = {}) => ({
    commitment, delivery, expectedRevision, result, reviewer: '示例授权验收人',
    authorityBasis: '示例范围确认', decisionEvidence, ...extra,
  });

  let current = await currentCommitment();
  assert.equal(current.properties.state, 'open');
  const v1Input = submitInput('v1', current.revision);
  const v1 = await ok(action('SubmitDeliverable', 'v1', v1Input));
  current = await currentCommitment();
  assert.equal(current.properties.state, 'in_review');
  assert.equal(current.properties.currentDeliveryId, undefined); // string pseudo-FK removed!
  assert.equal((await follow(commitment, 'currentDelivery', 'DeliverableVersion'))[0].ref.id, v1.id);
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
  assert.equal((await follow(commitment, 'currentDelivery', 'DeliverableVersion'))[0].ref.id, v2.id);
  assert.equal((await action('RecordAcceptance', 'old-version',
    reviewInput(v1, current.revision, 'accepted', source('decision', 'wrong-version')))).status, 409);
  assert.equal((await currentCommitment()).revision, current.revision);

  const decision = reviewInput(v2, current.revision, 'accepted', source('decision', 'v2'), { criterion: extraCriterion });
  const review = await ok(action('RecordAcceptance', 'accepted', decision));
  assert.deepEqual(await ok(action('RecordAcceptance', 'accepted', decision)), review);
  assert.equal((await currentCommitment()).properties.state, 'fulfilled');
  // Fulfilled commitment rejects adding criteria or editing metadata
  assert.equal((await action('AddAcceptanceCriterion', 'ac-after-fulfilled', {
    commitment, id: 'demo-commitment-ac-3', name: '事后追加', requirement: '不应允许',
  })).status, 409);
  assert.equal((await action('UpdateCommitmentMetadata', 'meta-after-fulfilled', {
    commitment, expectedRevision: (await currentCommitment()).revision, dueCondition: '事后修改',
  })).status, 409);

  assert.equal((await follow(v1, 'review', 'AcceptanceReview'))[0].ref.id, changes.id);
  assert.equal((await follow(review, 'criterion', 'AcceptanceCriterion'))[0].ref.id, extraCriterion.id);
  assert.equal((await follow(review, 'decisionEvidence', 'Evidence'))[0].properties.kind, 'acceptance_decision');
  assert.equal((await follow(review, 'delivery', 'DeliverableVersion'))[0].properties.version, 'v2');
  assert.equal((await follow(commitment, 'scopeEvidence', 'Evidence'))[0].properties.kind, 'confirmed_scope');
  assert.equal((await query({ type: 'AcceptanceReview' })).length, 2);

  const logs = await follow(commitment, 'stateLogs', 'CommitmentStateLog');
  assert.deepEqual(logs.map(row => row.properties.newState).sort(),
    ['fulfilled', 'in_review', 'in_review', 'needs_changes', 'open']);
  assert(logs.every(row => row.properties.release === published.release));

  // =========================================================================
  // Part 2: 0.3.0 CRM Pipeline Sync vs Human-Owned Edit Separation, M:N PersonOrg & Org Merge
  // =========================================================================
  // 1) Pipeline sync creates Organization with structured fields (no Kitchen Sink in notes!)
  const org = await ok(action('SyncOrganizationFromSource', 'org-sync-1', {
    id: 'org-acc_synth_001',
    name: '合成客户集团',
    orgRole: 'prospect',
    aliases: ['SynthClient'],
    customerStatus: 'negotiation',
    industry: '企业软件',
    sourceChannel: '合作伙伴引荐',
    customerType: '中大型企业',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'acc_synth_001',
    sourceVersion: 'ttl:v1',
    occurredAt: '2026-11-01T00:00:00Z',
    confirmationState: 'provisional',
  }));
  const orgV1 = await readOne('Organization', org.id);
  assert.equal(orgV1.properties.legalName, undefined);
  assert.equal(orgV1.properties.industry, '企业软件');
  assert.equal(orgV1.properties.customerStatus, 'negotiation');

  // 2) Human operator confirms legalName & confirmationState via UpdateOrganizationProfile
  await ok(action('UpdateOrganizationProfile', 'org-human-confirm', {
    organization: org,
    expectedRevision: orgV1.revision,
    legalName: 'Synthetic Client Holdings Ltd.',
    orgRole: 'client',
    confirmationState: 'confirmed',
  }));
  const orgConfirmed = await readOne('Organization', org.id);
  assert.equal(orgConfirmed.properties.legalName, 'Synthetic Client Holdings Ltd.');
  assert.equal(orgConfirmed.properties.confirmationState, 'confirmed');
  assert.equal(orgConfirmed.properties.recordedAt, orgV1.properties.recordedAt);

  // 3) Subsequent pipeline sync updates sync fields WITHOUT clobbering confirmed legalName or confirmationState!
  await ok(action('SyncOrganizationFromSource', 'org-sync-2', {
    id: 'org-acc_synth_001',
    name: '合成客户集团',
    orgRole: 'client',
    aliases: ['SynthGroup'],
    customerStatus: 'signed',
    industry: '企业级 AI 软件',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'acc_synth_001',
    sourceVersion: 'ttl:v2',
    occurredAt: '2026-11-10T00:00:00Z',
    confirmationState: 'provisional', // must NOT downgrade 'confirmed'!
  }));
  const orgAfterResync = await readOne('Organization', org.id);
  assert.equal(orgAfterResync.properties.customerStatus, 'signed');
  assert.equal(orgAfterResync.properties.industry, '企业级 AI 软件');
  assert.deepEqual(orgAfterResync.properties.aliases, ['SynthClient', 'SynthGroup']);
  assert.equal(orgAfterResync.properties.legalName, 'Synthetic Client Holdings Ltd.');
  assert.equal(orgAfterResync.properties.confirmationState, 'confirmed');
  assert.equal(orgAfterResync.properties.recordedAt, orgV1.properties.recordedAt);

  // Create internal org & partner org (for M:N PersonOrganization and MergeOrganizations)
  const mdnOrg = await ok(action('RegisterOrganization', 'org-mdn', {
    id: 'org-mandonothing',
    name: 'ManDoNothing',
    orgRole: 'internal',
    sourceSystem: 'forge_repo',
    sourceId: 'Forge/AGENTS.md',
    sourceVersion: 'git:synth',
    confirmationState: 'confirmed',
  }));
  const dupPartnerOrg = await ok(action('SyncOrganizationFromSource', 'org-partner-dup', {
    id: 'org-par_synth_001',
    name: '合成渠道伙伴（双身份）',
    orgRole: 'partner',
    partnerType: 'channel',
    partnerStatus: 'active',
    cooperationMode: '联合交付与渠道分成',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'par_synth_001',
    sourceVersion: 'ttl:v1',
    confirmationState: 'provisional',
  }));

  // 4) Person with M:N PersonOrganization + internal owner Person
  const internalOwner = await ok(action('RegisterPerson', 'person-owner', {
    id: 'person-sonic',
    name: '示例负责人',
    organization: mdnOrg,
    roleTitle: 'MDN Operator',
    contactValidity: 'reachable',
    sourceSystem: 'mdn_company_manual',
    sourceId: 'internal:sonic',
    confirmationState: 'confirmed',
  }));
  const person = await ok(action('SyncPersonFromSource', 'person-sync-1', {
    id: 'person-con_synth_001',
    name: '合成业务负责人',
    organizations: [org, dupPartnerOrg],
    roleTitle: 'VP Engineering',
    contactValidity: 'reachable',
    channelRef: 'crm:contact/con_synth_001',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'con_synth_001',
    sourceVersion: 'ttl:v1',
    confirmationState: 'confirmed',
  }));
  assert.equal((await follow(person, 'organizations', 'Organization')).length, 2);

  // UpdatePersonProfile updates roleTitle & removes one org link cleanly
  const personRev1 = (await readOne('Person', person.id)).revision;
  await ok(action('UpdatePersonProfile', 'person-update-1', {
    person,
    expectedRevision: personRev1,
    roleTitle: 'SVP Engineering',
    removeOrganizations: [dupPartnerOrg],
  }));
  assert.equal((await follow(person, 'organizations', 'Organization')).length, 1);

  // 5) UpdateProjectDimensions preserves recordedAt & links canonical owner Org + Person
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
    clientOrganization: org,
    businessOwnerOrg: org,
    primaryOwnerPerson: internalOwner,
    confirmationState: 'confirmed',
  }));
  assert.equal((await action('UpdateProjectDimensions', 'proj-dim-stale', {
    project, expectedRevision: projectDoc.revision, billingStage: 'paid',
  })).status, 409);
  const updatedProject = await readOne('Project', project.id);
  assert.equal(updatedProject.properties.recordedAt, projectOrigRecordedAt);
  assert.equal(updatedProject.properties.commercialStage, 'contracted');
  assert.equal((await follow(project, 'businessOwnerOrg', 'Organization'))[0].ref.id, org.id);
  assert.equal((await follow(project, 'primaryOwnerPerson', 'Person'))[0].ref.id, internalOwner.id);

  // 6) Opportunity: amount + ISO 4217 currency, UpdateOpportunityDetails (same stage), SyncOpportunityFromSource & Machinery!
  const oppWon = await ok(action('RecordOpportunity', 'opp-1', {
    id: 'opp-opp_synth_001',
    name: '合成一期咨询商机',
    stage: 'qualified',
    primaryOwner: '示例负责人',
    organization: org,
    primaryContact: person,
    ownerPerson: internalOwner,
    opportunityType: 'sales',
    amount: 45000,
    currency: 'USD',
    pricingStatus: 'quoted',
    winRate: 70,
    nextAction: '确认一期 SOW 范围',
    nextActionDue: '2026-11-15',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'opp_synth_001',
    sourceVersion: 'ttl:v1',
    confirmationState: 'confirmed',
  }));
  const oppWonDoc1 = await readOne('Opportunity', oppWon.id);
  // Same-stage detail update via UpdateOpportunityDetails succeeds!
  await ok(action('UpdateOpportunityDetails', 'opp-details-1', {
    opportunity: oppWon,
    expectedRevision: oppWonDoc1.revision,
    nextAction: '发送最终版一期 SOW 签字',
    winRate: 85,
  }));
  const oppWonDoc2 = await readOne('Opportunity', oppWon.id);
  assert.equal(oppWonDoc2.properties.recordedAt, oppWonDoc1.properties.recordedAt);
  assert.equal(oppWonDoc2.properties.winRate, 85);

  // Same stage rejected by CanAdvanceOpportunityStage
  assert.equal((await action('AdvanceOpportunityStage', 'opp-noop', {
    opportunity: oppWon, expectedRevision: oppWonDoc2.revision, stage: 'qualified',
  })).status, 409);
  await ok(action('AdvanceOpportunityStage', 'opp-win', {
    opportunity: oppWon, expectedRevision: oppWonDoc2.revision, stage: 'won', pricingStatus: 'contracted', winRate: 100,
  }));
  const oppWonDoc3 = await readOne('Opportunity', oppWon.id);
  assert.equal(oppWonDoc3.properties.recordedAt, oppWonDoc1.properties.recordedAt);
  // Terminal stage 'won' rejects AdvanceOpportunityStage, UpdateOpportunityDetails, AND stage-mutating SyncOpportunityFromSource!
  assert.equal((await action('AdvanceOpportunityStage', 'opp-after-won', {
    opportunity: oppWon, expectedRevision: oppWonDoc3.revision, stage: 'negotiation',
  })).status, 409);
  assert.equal((await action('UpdateOpportunityDetails', 'opp-details-after-won', {
    opportunity: oppWon, expectedRevision: oppWonDoc3.revision, winRate: 50,
  })).status, 409);
  assert.equal((await action('SyncOpportunityFromSource', 'opp-sync-mutate-won', {
    id: oppWon.id, name: '合成一期咨询商机', stage: 'negotiation', primaryOwner: '示例负责人',
    sourceSystem: 'operation_forge_crm', sourceId: 'opp_synth_001', sourceVersion: 'ttl:v2',
  })).status, 409);

  // Verify OpportunityStageLog Machinery recorded full lineage
  const oppStageLogs = await follow(oppWon, 'stageLogs', 'OpportunityStageLog');
  assert.deepEqual(oppStageLogs.map(row => row.properties.newState).sort(), ['qualified', 'won']);

  // Active opportunities in USD & CNY + SyncOpportunityFromSource same-stage update + RecordEvidence
  const oppActive = await ok(action('SyncOpportunityFromSource', 'opp-2', {
    id: 'opp-opp_synth_002',
    name: '合成二期平台化商机',
    stage: 'negotiation',
    primaryOwner: '示例负责人',
    organization: org,
    primaryContact: person,
    ownerPerson: internalOwner,
    opportunityType: 'sales',
    amount: 120000,
    currency: 'USD',
    pricingStatus: 'quoted',
    winRate: 60,
    nextAction: '评审二期报价条款',
    nextActionDue: '2026-12-05',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'opp_synth_002',
    sourceVersion: 'ttl:v1',
    confirmationState: 'provisional',
  }));
  // Same-stage incremental CRM sync updates nextAction & amount cleanly!
  await ok(action('SyncOpportunityFromSource', 'opp-2-resync', {
    id: 'opp-opp_synth_002',
    name: '合成二期平台化商机',
    stage: 'negotiation',
    primaryOwner: '示例负责人',
    organization: org,
    primaryContact: person,
    ownerPerson: internalOwner,
    opportunityType: 'sales',
    amount: 135000,
    currency: 'USD',
    pricingStatus: 'quoted',
    winRate: 65,
    nextAction: '二期商务条款最终核对',
    nextActionDue: '2026-12-06',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'opp_synth_002',
    sourceVersion: 'ttl:v2',
    confirmationState: 'provisional',
  }));
  assert.equal((await readOne('Opportunity', oppActive.id)).properties.amount, 135000);

  // RecordEvidence with EvidenceOrganization & EvidenceOpportunity links
  const actEvidence = await ok(action('RecordEvidence', 'ev-act-1', {
    id: 'ev-act_synth_001',
    name: '二期报价对齐会议纪要',
    kind: 'outreach_activity',
    sourceRef: 'crm://activity/act_synth_001',
    sourceVersion: 'ttl:v2',
    occurredAt: '2026-11-27T09:00:00Z',
    organization: org,
    opportunity: oppActive,
    sourceSystem: 'operation_forge_crm',
    sourceId: 'act_synth_001',
    confirmationState: 'provisional',
    notes: '客户认可阶段二交付方案，等待内部预算终审。',
  }));
  assert.equal((await follow(actEvidence, 'organization', 'Organization'))[0].ref.id, org.id);
  assert.equal((await follow(actEvidence, 'opportunity', 'Opportunity'))[0].ref.id, oppActive.id);

  // Check machinery_next_actions on active Opportunity
  const oppNextActions = await service('machinery_next_actions', { object: oppActive });
  assert(oppNextActions);

  // =========================================================================
  // Part 3: Blockable Dependency Links (all 4 types), WorkItem & CommercialMilestone Machinery
  // =========================================================================
  const deliveryCommitment = await ok(action('RecordCommitment', 'commit-2', {
    project,
    id: 'demo-commitment-2',
    name: '完成二期接入验收包',
    recipient: '合成客户集团',
    primaryOwner: '示例负责人',
    ownerPerson: internalOwner,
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
    ownerPerson: internalOwner,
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

  // Non-Blockable target rejected at objectParameters validation (400)
  assert.equal((await action('RecordDependency', 'dep-bad-target', {
    id: 'dep-invalid',
    name: '非法阻塞目标',
    kind: 'blocks',
    blockedTarget: org, // Organization does NOT implement Blockable!
    reason: '应被拒绝',
  })).status, 400);

  // RecordDependency targeting Blockable Commitment + WorkItem
  const dep = await ok(action('RecordDependency', 'dep-1', {
    id: 'dep-synth-sec',
    name: '等待客户只读测试账号开通',
    kind: 'blocks',
    blockedTarget: deliveryCommitment,
    reason: '缺少客户测试租户 OAuth Client ID',
    project,
    blockedWorkItem: workItem,
    blockerOwner: '合成业务负责人',
    blockerOwnerPerson: person,
  }));
  const depDoc = await readOne('Dependency', dep.id);
  assert.equal(depDoc.properties.blockingTargetType, undefined); // string polymorphism eliminated!
  assert.equal(depDoc.properties.blockingTargetId, undefined);
  assert.equal((await follow(deliveryCommitment, 'blockingDependencies', 'Dependency'))[0].ref.id, dep.id);
  assert.equal((await follow(workItem, 'blockingDependencies', 'Dependency'))[0].ref.id, dep.id);

  // Also verify Project & CommercialMilestone as Blockable targets!
  const depProject = await ok(action('RecordDependency', 'dep-proj-1', {
    id: 'dep-synth-proj',
    name: '等待客户安全架构评审',
    kind: 'external_wait',
    blockedTarget: project,
    reason: '需客户安全委员会确认接入范围',
    project,
  }));
  assert.equal((await follow(project, 'blockingDependencies', 'Dependency'))[0].ref.id, depProject.id);

  // Query detects blocked & due-soon commitment with typed refs
  const blockedBefore = await fn('ListAttentionCommitments', {
    projectId: project.id, referenceTime: '2026-11-28T10:00:00Z', withinDays: 14,
  }, 'reader');
  assert.equal(blockedBefore.blockedCount, 1);
  assert.equal(blockedBefore.dueSoonCount, 1);
  assert.equal(blockedBefore.items[0].id, deliveryCommitment.id);
  assert.deepEqual(blockedBefore.items[0].ref, deliveryCommitment);
  assert.deepEqual(blockedBefore.items[0].ownerPersonRef, internalOwner);
  assert.equal(blockedBefore.items[0].activeBlockers[0].id, dep.id);
  assert.deepEqual(blockedBefore.items[0].activeBlockers[0].blockerOwnerPersonRef, person);

  // Resolve dependency & verify repeat resolve rejected
  await ok(action('ResolveDependency', 'dep-resolve', {
    dependency: dep, expectedRevision: depDoc.revision, status: 'resolved', resolutionNote: '客户已下发测试只读账号',
  }));
  const depRev2 = (await readOne('Dependency', dep.id)).revision;
  assert.equal((await action('ResolveDependency', 'dep-resolve-again', {
    dependency: dep, expectedRevision: depRev2, status: 'waived',
  })).status, 409);

  // Submit deliverable for commitment-2 (internal verification ONLY, NOT accepted yet)
  const c2Rev1 = (await readOne('Commitment', deliveryCommitment.id)).revision;
  const c2Delivery = await ok(action('SubmitDeliverable', 'c2-v1', {
    commitment: deliveryCommitment,
    expectedRevision: c2Rev1,
    version: 'v1',
    name: '二期接入验收包 v1',
    artifactRef: 'fixture:artifact/c2-v1',
    verification: source('internal-test-c2', 'v1'),
  }));

  const pendingAcc = await fn('ListPendingAcceptances', { projectId: project.id }, 'reader');
  assert.equal(pendingAcc.count, 1);
  assert.equal(pendingAcc.items[0].deliveryId, c2Delivery.id);
  assert.deepEqual(pendingAcc.items[0].deliveryRef, c2Delivery);

  // CommercialMilestone: strict legal transitions + Guard receipt validation + Blockable + Machinery!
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
  // Block milestone via DependencyBlockedMilestone
  const depMs = await ok(action('RecordDependency', 'dep-ms-1', {
    id: 'dep-synth-ms',
    name: '等待客户采购单号',
    kind: 'requires_input',
    blockedTarget: milestone,
    reason: '开票前需采购单号',
    project,
  }));
  assert.equal((await follow(milestone, 'blockingDependencies', 'Dependency'))[0].ref.id, depMs.id);

  const msDoc1 = await readOne('CommercialMilestone', milestone.id);
  // Premature trigger & illegal transitions rejected with 409
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-premature-trigger', {
    milestone, expectedRevision: msDoc1.revision, status: 'trigger_met',
  })).status, 409);
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-premature-invoice', {
    milestone, expectedRevision: msDoc1.revision, status: 'invoiced', invoiceRef: 'INV-PREMATURE',
  })).status, 409);

  // Record real acceptance on commitment-2 -> now test strict milestone state machine!
  const c2Rev2 = (await readOne('Commitment', deliveryCommitment.id)).revision;
  await ok(action('RecordAcceptance', 'c2-accept', {
    commitment: deliveryCommitment,
    expectedRevision: c2Rev2,
    delivery: c2Delivery,
    result: 'accepted',
    reviewer: '合成业务负责人',
    reviewerPerson: person,
    authorityBasis: 'SOW-SYNTH-2026-02 第 4 条',
    decisionEvidence: source('client-signoff-c2', 'signed-2026-12-04'),
  }));
  // Illegal skip: scheduled -> invoiced (must go via trigger_met) -> 409
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-skip-trigger', {
    milestone, expectedRevision: msDoc1.revision, status: 'invoiced', invoiceRef: 'INV-SKIP',
  })).status, 409);
  // Legal: scheduled -> trigger_met
  await ok(action('AdvanceCommercialMilestone', 'ms-trigger-ok', {
    milestone, expectedRevision: msDoc1.revision, status: 'trigger_met',
  }));
  const msDoc2 = await readOne('CommercialMilestone', milestone.id);
  assert.equal(msDoc2.properties.recordedAt, msDoc1.properties.recordedAt);
  // Illegal skip: trigger_met -> paid (must go via invoiced) -> 409
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-skip-invoice', {
    milestone, expectedRevision: msDoc2.revision, status: 'paid', paymentReceipt: source('wire', 'v1'),
  })).status, 409);
  // Invoiced without invoiceRef -> rejected 409 by Guard
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-no-inv-ref', {
    milestone, expectedRevision: msDoc2.revision, status: 'invoiced',
  })).status, 409);
  // Legal: trigger_met -> invoiced
  await ok(action('AdvanceCommercialMilestone', 'ms-invoice-ok', {
    milestone, expectedRevision: msDoc2.revision, status: 'invoiced', invoiceRef: 'INV-SYNTH-002',
  }));
  const msDoc3 = await readOne('CommercialMilestone', milestone.id);
  // Paid WITHOUT paymentReceipt / paymentEvidenceRef -> rejected 409 by Guard (NOT 500)!
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-paid-no-receipt', {
    milestone, expectedRevision: msDoc3.revision, status: 'paid',
  })).status, 409);
  // Legal: invoiced -> paid WITH paymentReceipt
  await ok(action('AdvanceCommercialMilestone', 'ms-paid-ok', {
    milestone,
    expectedRevision: msDoc3.revision,
    status: 'paid',
    paymentReceipt: source('bank-wire-c2', 'wire-2026-12-10'),
  }));
  const msDoc4 = await readOne('CommercialMilestone', milestone.id);
  assert.equal(msDoc4.properties.recordedAt, msDoc1.properties.recordedAt);
  assert.equal((await follow(milestone, 'paymentReceipt', 'Evidence'))[0].properties.kind, 'billing_receipt');
  // Paid milestone is terminal
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-after-paid', {
    milestone, expectedRevision: msDoc4.revision, status: 'disputed',
  })).status, 409);

  // Verify CommercialMilestoneStatusLog Machinery recorded all 4 states
  const msLogs = await follow(milestone, 'statusLogs', 'CommercialMilestoneStatusLog');
  assert.deepEqual(msLogs.map(row => row.properties.newState).sort(), ['invoiced', 'paid', 'scheduled', 'trigger_met']);

  // Create one more in_review commitment for executive overview
  const pendingReviewCommit = await ok(action('RecordCommitment', 'commit-3', {
    project,
    id: 'demo-commitment-3',
    name: '提交阶段三治理清单',
    recipient: '合成客户集团',
    primaryOwner: '示例负责人',
    ownerPerson: internalOwner,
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
  // Part 4: Decision lifecycle (preserving original outcome on superseded) & MergeOrganizations
  // =========================================================================
  const dec1 = await ok(action('RecordDecision', 'dec-1', {
    id: 'dec-synth-crm-sync',
    name: '确定 CRM 来源同步策略',
    question: 'Operation Forge CRM 保留独立运行并同步，还是直接迁入 Foundry？',
    decider: '示例负责人',
    deciderPerson: internalOwner,
    affectedScope: 'CRM 与 MDNCompany 经营台账',
    project,
    optionsSummary: 'A: 保留独立运行+版本化同步；B: 一次性迁入',
    dueAt: '2026-12-01T10:00:00Z',
  }));
  const dec2 = await ok(action('RecordDecision', 'dec-2', {
    id: 'dec-synth-pa-write',
    name: '决定 PA 整理写入授权边界',
    question: '是否允许整理类 PA 写入非验收类草稿对象？',
    decider: '示例负责人',
    deciderPerson: internalOwner,
    affectedScope: 'PA MCP 接入权限矩阵',
    project,
    dueAt: '2026-12-02T10:00:00Z',
  }));
  const mergeDec = await ok(action('RecordDecision', 'dec-merge', {
    id: 'dec-synth-org-merge',
    name: '批准合成客户与双身份伙伴归并',
    question: '是否将 org-par_synth_001 归并至 org-acc_synth_001？',
    decider: '示例负责人',
    deciderPerson: internalOwner,
    affectedScope: 'Organization 双身份实体归并',
  }));

  // MergeOrganizations rejected while Decision is still pending
  assert.equal((await action('MergeOrganizations', 'merge-pending-dec', {
    sourceOrganization: dupPartnerOrg,
    sourceExpectedRevision: (await readOne('Organization', dupPartnerOrg.id)).revision,
    targetOrganization: org,
    targetExpectedRevision: (await readOne('Organization', org.id)).revision,
    decision: mergeDec,
  })).status, 409);

  // Decide mergeDec -> now MergeOrganizations succeeds!
  await ok(action('ResolveDecision', 'dec-merge-decide', {
    decision: mergeDec,
    expectedRevision: (await readOne('Decision', mergeDec.id)).revision,
    status: 'decided',
    decisionOutcome: '批准将双身份伙伴归并至客户主组织',
    rationale: '经人工核对为同一机构，按 ID 映射归并并保留合作方属性',
  }));
  await ok(action('MergeOrganizations', 'merge-ok', {
    sourceOrganization: dupPartnerOrg,
    sourceExpectedRevision: (await readOne('Organization', dupPartnerOrg.id)).revision,
    targetOrganization: org,
    targetExpectedRevision: (await readOne('Organization', org.id)).revision,
    decision: mergeDec,
  }));
  const mergedSrc = await readOne('Organization', dupPartnerOrg.id);
  const mergedDst = await readOne('Organization', org.id);
  assert.equal(mergedSrc.properties.confirmationState, 'superseded');
  assert.equal(mergedDst.properties.orgRole, 'mixed');
  assert.equal(mergedDst.properties.partnerStatus, 'active');
  assert(mergedDst.properties.aliases.includes('合成渠道伙伴（双身份）'));
  assert.equal((await follow(dupPartnerOrg, 'mergedInto', 'Organization'))[0].ref.id, org.id);
  assert.equal((await follow(dupPartnerOrg, 'mergeDecision', 'Decision'))[0].ref.id, mergeDec.id);
  // Superseded org rejects subsequent CRM sync overwrite!
  assert.equal((await action('SyncOrganizationFromSource', 'sync-merged-src', {
    id: dupPartnerOrg.id, name: '不应复活', orgRole: 'partner',
    sourceSystem: 'operation_forge_crm', sourceId: 'par_synth_001', sourceVersion: 'ttl:v3',
  })).status, 409);

  // Resolve dec1 -> decided -> superseded WITHOUT clobbering original decisionOutcome/rationale/decidedAt/decidedBy!
  const dec1Doc1 = await readOne('Decision', dec1.id);
  await ok(action('ResolveDecision', 'dec-1-decide', {
    decision: dec1,
    expectedRevision: dec1Doc1.revision,
    status: 'decided',
    decisionOutcome: '保留 CRM 独立运行，通过版本化 Provenance 同步到 MDNCompany',
    rationale: '降低切换风险并保留飞书 Base 投影工作流',
    basisEvidence: source('adr-crm', 'v1'),
  }));
  const dec1Decided = await readOne('Decision', dec1.id);
  // Cannot decide again once decided
  assert.equal((await action('ResolveDecision', 'dec-1-redecide', {
    decision: dec1,
    expectedRevision: dec1Decided.revision,
    status: 'decided',
    decisionOutcome: '重复定案',
    rationale: '不应允许',
  })).status, 409);
  // Cannot supersede without supersededBy or with self-reference
  assert.equal((await action('ResolveDecision', 'dec-1-sup-missing', {
    decision: dec1,
    expectedRevision: dec1Decided.revision,
    status: 'superseded',
    supersededReason: '缺少替代决定',
  })).status, 409);
  assert.equal((await action('ResolveDecision', 'dec-1-sup-self', {
    decision: dec1,
    expectedRevision: dec1Decided.revision,
    status: 'superseded',
    supersededBy: dec1,
    supersededReason: '不能自我替代',
  })).status, 409);
  // Valid supersede with DecisionSupersedes link -> original audit fields 100% preserved!
  await ok(action('ResolveDecision', 'dec-1-supersede', {
    decision: dec1,
    expectedRevision: dec1Decided.revision,
    status: 'superseded',
    supersededBy: dec2,
    supersededReason: '阶段二统一架构 ADR 替代旧口径',
  }));
  const dec1Superseded = await readOne('Decision', dec1.id);
  assert.equal(dec1Superseded.properties.status, 'superseded');
  assert.equal(dec1Superseded.properties.decisionOutcome, dec1Decided.properties.decisionOutcome);
  assert.equal(dec1Superseded.properties.rationale, dec1Decided.properties.rationale);
  assert.equal(dec1Superseded.properties.decidedAt, dec1Decided.properties.decidedAt);
  assert.equal(dec1Superseded.properties.decidedBy, dec1Decided.properties.decidedBy);
  assert.equal(dec1Superseded.properties.recordedAt, dec1Doc1.properties.recordedAt);
  assert(dec1Superseded.properties.supersededAt);
  assert.equal(dec1Superseded.properties.supersededByActor, owner);
  assert.equal(dec1Superseded.properties.supersededReason, '阶段二统一架构 ADR 替代旧口径');
  assert.equal((await follow(dec1, 'supersededBy', 'Decision'))[0].ref.id, dec2.id);
  assert.equal((await follow(dec2, 'supersedes', 'Decision'))[0].ref.id, dec1.id);
  // Terminal 'superseded' cannot transition further
  assert.equal((await action('ResolveDecision', 'dec-1-after-superseded', {
    decision: dec1,
    expectedRevision: dec1Superseded.revision,
    status: 'superseded',
    supersededBy: dec2,
    supersededReason: '不应允许',
  })).status, 409);

  const decisionLogs = await follow(dec1, 'statusLogs', 'DecisionStatusLog');
  assert.deepEqual(decisionLogs.map(row => row.properties.newState).sort(), ['decided', 'pending', 'superseded']);

  // =========================================================================
  // Part 5: Owned Product, Assets & UpdateAsset
  // =========================================================================
  const ownedProduct = await ok(action('RegisterProject', 'owned-prod-1', {
    id: 'prod-eigos-synth',
    name: 'EIGOS 自有产品（合成）',
    kind: 'owned_product',
    objective: '构建可复用的企业级 Ontology 与 Agent 运行时底座',
    businessOwner: 'ManDoNothing',
    businessOwnerOrg: mdnOrg,
    primaryOwner: '示例负责人',
    primaryOwnerPerson: internalOwner,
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
  const engineAsset = await ok(action('RegisterAsset', 'asset-1', {
    id: 'asset-foundry-engine',
    name: 'MDN Foundry Engine',
    assetKind: 'engine',
    version: '0.3.0',
    owner: 'ManDoNothing',
    ownerOrg: mdnOrg,
    maintainer: '示例负责人',
    maintainerPerson: internalOwner,
    reuseScope: 'company_internal',
    status: 'active',
    project: ownedProduct,
    canonicalRef: 'repo:MDN-Man-Do-Nothing-Foundry@v0.3.0',
    description: '公司核心本体与运行时引擎',
  }));
  const assetDoc1 = await readOne('Asset', engineAsset.id);
  await ok(action('UpdateAsset', 'asset-update-1', {
    asset: engineAsset,
    expectedRevision: assetDoc1.revision,
    description: '公司核心本体与运行时引擎（v0.3.0 硬化版）',
  }));
  assert.equal((await readOne('Asset', engineAsset.id)).properties.recordedAt, assetDoc1.properties.recordedAt);

  await ok(action('RegisterAsset', 'asset-2', {
    id: 'asset-forge-landing',
    name: 'Forge Landing Website',
    assetKind: 'website',
    version: '1.2.0',
    owner: 'ManDoNothing',
    ownerOrg: mdnOrg,
    maintainer: '示例负责人',
    maintainerPerson: internalOwner,
    reuseScope: 'open_source',
    status: 'active',
    canonicalRef: 'https://mandonothing.example.com',
  }));

  // =========================================================================
  // Part 6: Federated ProjectSummary (required project, expiresAt > occurredAt,
  //         CRM-MAPPING-SPEC exact idempotency vs 409 conflict, Links & disclosureLevel)
  // =========================================================================
  const summaryV1Input = {
    project: ownedProduct,
    sourceInstallation: 'eigos-prod-synth',
    sourceOntology: 'Eigos',
    sourceObjectId: 'release-0.3.0',
    summaryVersion: 'v1',
    name: 'EIGOS 0.3.0 稳定版摘要',
    occurredAt: '2026-11-28T09:00:00Z',
    disclosureLevel: 'company_internal',
    evidenceRef: 'eigos:release/v0.3.0#sha256:abc123',
    summaryKind: 'release',
    summaryText: 'Foundry 0.3.0 引擎通过硬化测试套件并标记发版。',
  };
  // Missing project -> 400
  const { project: _omitProj, ...summaryNoProj } = summaryV1Input;
  assert.equal((await action('PublishProjectSummary', 'sum-no-proj', summaryNoProj)).status, 400);
  // expiresAt <= occurredAt -> 409
  assert.equal((await action('PublishProjectSummary', 'sum-bad-ttl', {
    ...summaryV1Input,
    summaryVersion: 'v-bad-ttl',
    expiresAt: '2026-11-28T08:00:00Z',
  })).status, 409);

  const summaryV1 = await ok(action('PublishProjectSummary', 'sum-v1', summaryV1Input));
  assert.equal((await follow(summaryV1, 'evidence', 'Evidence')).length, 1);
  // Same requestId + same input -> idempotent replay (200)
  assert.deepEqual(await ok(action('PublishProjectSummary', 'sum-v1', summaryV1Input)), summaryV1);
  // DIFFERENT requestId + same 4-tuple + IDENTICAL content -> idempotent 200 returning existing ref!
  assert.deepEqual(await ok(action('PublishProjectSummary', 'sum-v1-idempotent-replay', summaryV1Input)), summaryV1);
  // DIFFERENT requestId + same 4-tuple + DIFFERENT content -> 409 Conflict (anti-tampering)!
  assert.equal((await action('PublishProjectSummary', 'sum-v1-tamper', {
    ...summaryV1Input,
    summaryText: '篡改后的摘要正文',
  })).status, 409);

  // Publish v2 superseding v1 -> v1 becomes stale (preserving recordedAt) & SummarySupersedes linked!
  const v1DocBefore = await readOne('ProjectSummary', summaryV1.id);
  const summaryV2 = await ok(action('PublishProjectSummary', 'sum-v2', {
    ...summaryV1Input,
    summaryVersion: 'v2',
    name: 'EIGOS 0.3.0 修订版摘要',
    occurredAt: '2026-11-28T10:00:00Z',
    supersedes: summaryV1,
  }));
  const v1DocAfter = await readOne('ProjectSummary', summaryV1.id);
  assert.equal(v1DocAfter.properties.status, 'stale');
  assert.equal(v1DocAfter.properties.recordedAt, v1DocBefore.properties.recordedAt);
  assert.equal((await readOne('ProjectSummary', summaryV2.id)).properties.status, 'active');
  assert.equal((await follow(summaryV2, 'supersedes', 'ProjectSummary'))[0].ref.id, summaryV1.id);

  // Revoke v2 -> terminal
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

  // Publish v3 (company_internal, valid), v4 (expired), and v5 (executive_only, valid)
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
  await ok(action('PublishProjectSummary', 'sum-v5-exec-only', {
    ...summaryV1Input,
    summaryVersion: 'v5',
    name: 'EIGOS 经营高管专属财务风险摘要',
    occurredAt: '2026-11-28T11:30:00Z',
    disclosureLevel: 'executive_only',
    summaryKind: 'risk',
    expiresAt: '2026-12-28T00:00:00Z',
  }));

  // =========================================================================
  // Part 7: Polymorphic Interface Queries & Native Object Set APIs
  // =========================================================================
  const crmTracked = await query({ type: 'ProvenanceTracked', where: { sourceSystem: 'operation_forge_crm' } }, 'reader');
  const crmTrackedTypes = new Set(crmTracked.map(item => item.ref.type));
  assert(crmTrackedTypes.has('Organization'));
  assert(crmTrackedTypes.has('Person'));
  assert(crmTrackedTypes.has('Opportunity'));
  assert(crmTrackedTypes.has('Evidence'));

  const ownedRecords = await query({ type: 'OwnedRecord' }, 'reader');
  const ownedTypes = new Set(ownedRecords.map(item => item.ref.type));
  assert(ownedTypes.has('Project'));
  assert(ownedTypes.has('Commitment'));
  assert(ownedTypes.has('Opportunity'));
  assert(ownedTypes.has('WorkItem'));
  assert(ownedTypes.has('Asset'));

  // Search Around via Blockable interface using native Object Set traverse
  const blockedTraverse = await service('evaluate_set', {
    set: {
      op: 'traverse',
      set: { op: 'query', query: { type: 'Blockable' } },
      path: [{ link: 'blockingDependencies', as: 'Blockable' }],
    },
  }, 'reader');
  assert(blockedTraverse.total >= 3); // dep, depProject, depMs

  // Native Object Set aggregation over Opportunity by currency
  const oppAgg = await service('aggregate_set', {
    set: { op: 'query', query: { type: 'Opportunity' } },
    groupBy: ['currency'],
    metrics: { totalAmount: { op: 'sum', property: 'amount' }, count: { op: 'count' } },
  }, 'reader');
  assert.equal(oppAgg.count, 2);
  assert.equal(oppAgg.items[0].metrics.totalAmount, 180000);

  // =========================================================================
  // Part 8: Executive Dashboard Read-Only Query Functions + Disclosure Filtering
  // =========================================================================
  const overviewReader = await fn('GetExecutiveOverview', {
    referenceTime: '2026-11-28T10:00:00Z', withinDays: 14,
  }, 'reader');
  assert.equal(overviewReader.disclosureContext, 'standard');
  assert.equal(overviewReader.activeProjectSummariesCount, 1); // excludes executive_only & expired!
  assert.equal(overviewReader.pendingDecisions.count, 1);
  assert.equal(overviewReader.pendingDecisions.items[0].id, dec2.id);
  assert.deepEqual(overviewReader.pendingDecisions.items[0].ref, dec2);
  assert.deepEqual(overviewReader.pendingDecisions.items[0].deciderPersonRef, internalOwner);
  assert.equal(overviewReader.attentionCommitments.count, 1);
  assert.equal(overviewReader.attentionCommitments.items[0].id, pendingReviewCommit.id);
  assert.equal(overviewReader.attentionCommitments.dueSoonCount, 1);
  assert.equal(overviewReader.activeOpportunities.count, 1);
  assert.deepEqual(overviewReader.activeOpportunities.totalsByCurrency, [{ currency: 'USD', totalAmount: 135000 }]);
  assert.equal(overviewReader.activeOpportunities.items[0].organizationName, '合成客户集团');
  assert.deepEqual(overviewReader.activeOpportunities.items[0].organizationRef, org);
  assert.deepEqual(overviewReader.activeOpportunities.items[0].ownerPersonRef, internalOwner);
  assert.equal(overviewReader.pendingAcceptances.count, 1);
  assert.equal(overviewReader.pendingAcceptances.items[0].commitmentId, pendingReviewCommit.id);
  assert.equal(overviewReader.ownedProductsAndAssets.ownedProducts.length, 1);
  assert.equal(overviewReader.ownedProductsAndAssets.ownedProducts[0].assetCount, 1);
  assert.deepEqual(overviewReader.ownedProductsAndAssets.ownedProducts[0].businessOwnerOrgRef, mdnOrg);
  assert.equal(overviewReader.ownedProductsAndAssets.assets.length, 2);
  assert.equal(overviewReader.pendingCommercialMilestonesCount, 0);

  // Unauthorized elevation (reader & pa-curator) MUST NOT include executive_only summaries!
  const readerElevate = await fn('GetExecutiveOverview', {
    referenceTime: '2026-11-28T10:00:00Z', includeExecutiveOnly: true,
  }, 'reader');
  assert.equal(readerElevate.disclosureContext, 'standard');
  assert.equal(readerElevate.activeProjectSummariesCount, 1);

  const paCuratorElevate = await fn('GetExecutiveOverview', {
    referenceTime: '2026-11-28T10:00:00Z', includeExecutiveOnly: true,
  }, 'pa-curator');
  assert.equal(paCuratorElevate.disclosureContext, 'standard');
  assert.equal(paCuratorElevate.activeProjectSummariesCount, 1);

  // Authorized operator default excludes executive_only; explicit includeExecutiveOnly=true includes it!
  const operatorDefault = await fn('GetExecutiveOverview', {
    referenceTime: '2026-11-28T10:00:00Z',
  }, 'operator');
  assert.equal(operatorDefault.disclosureContext, 'standard');
  assert.equal(operatorDefault.activeProjectSummariesCount, 1);

  const operatorExec = await fn('GetExecutiveOverview', {
    referenceTime: '2026-11-28T10:00:00Z', includeExecutiveOnly: true,
  }, 'operator');
  assert.equal(operatorExec.disclosureContext, 'executive_only_included');
  assert.equal(operatorExec.activeProjectSummariesCount, 2);

  // Individual read-only functions work with reader token
  assert.equal((await fn('ListPendingDecisions', {}, 'reader')).count, 1);
  assert.equal((await fn('ListActiveOpportunities', { stage: 'negotiation' }, 'reader')).count, 1);
  assert.equal((await fn('ListOwnedProductsAndAssets', { assetKind: 'website' }, 'reader')).assets.length, 1);

  // =========================================================================
  // Part 9: Native HITL Scenario Review + MergeScenarioProposal Closed Loop
  // =========================================================================
  const createdScenario = await ok(call('/ontology/scenarios', {
    requestId: 'scen-create-1',
    name: 'synth-org-proposal',
    description: '合成提案：通过 Scenario Review 合并新增组织',
    kind: 'persisted',
  }, 'operator'));
  await ok(call('/ontology/actions', {
    action: 'RegisterOrganization',
    requestId: 'scen-stage-org',
    scenarioId: createdScenario.id,
    input: {
      id: 'org-scen-proposal',
      name: '场景审阅提案组织',
      orgRole: 'prospect',
      customerStatus: 'target',
      sourceSystem: 'mdn_company_manual',
      sourceId: 'scen:org-proposal',
      confirmationState: 'provisional',
    },
  }, 'operator'));
  // Staged org MUST NOT appear in live ledger before approval & merge
  assert.deepEqual(await query({ type: 'Organization', where: { id: 'org-scen-proposal' } }, 'operator'), []);

  const beforeSubmit = await ok(call('/ontology/scenarios/' + createdScenario.id, undefined, 'operator'));
  await ok(action('SubmitScenarioReviewForMerge', 'scen-submit-merge', {
    id: createdScenario.id,
    revision: beforeSubmit.revision,
    reviewers: [otherOwner],
    merge: {
      action: 'MergeScenarioProposal',
      input: {
        scenarioId: createdScenario.id,
        expectedRevision: beforeSubmit.revision + 1,
      },
    },
  }, 'operator'));

  // Reviewer (separate identity: otherOwner) inspects and atomically approves & merges
  const pendingReviews = await service('pending_scenario_reviews', {}, 'other');
  assert(pendingReviews.items.some(item => item.id === createdScenario.id));
  const inspected = await service('inspect_scenario_review', { id: createdScenario.id }, 'other');
  assert.equal(inspected.conflicts, false);
  await ok(action('ApproveAndMergeScenarioReview', 'scen-approve-merge', {
    id: createdScenario.id,
    revision: inspected.revision,
    snapshot: inspected.snapshot,
  }, 'other'));
  // Merged org is now live in operator's ledger!
  const mergedLiveOrg = await readOne('Organization', 'org-scen-proposal', 'operator');
  assert.equal(mergedLiveOrg.properties.name, '场景审阅提案组织');

  console.log(JSON.stringify({
    ontology: model.document.id,
    version: model.document.version,
    definitionDigest: model.digest,
    release: published.release,
    counts: {
      objectTypes: model.resolvedDocument.objectTypes.length,
      interfaceTypes: model.resolvedDocument.interfaceTypes.length,
      linkTypes: model.resolvedDocument.linkTypes.length,
      actionTypes: model.resolvedDocument.actionTypes.length,
      functionTypes: model.resolvedDocument.functionTypes.length,
      dataSources: model.resolvedDocument.dataSources.length,
      sharedProperties: model.document.sharedProperties.length,
    },
    cases: [
      'authorization', 'owner-isolation', 'acceptance-evidence', 'revision-conflict',
      'concurrent-submit', 'idempotency', 'version-lineage', 'commitment-1n-criteria',
      'immutable-recorded-at', 'crm-sync-protects-human-fields', 'org-merge-governance',
      'person-mn-organizations', 'opportunity-currency-details-machinery', 'evidence-links',
      'blockable-interface-dependencies', 'commercial-milestone-guard-machinery',
      'decision-supersedes-preserves-outcome', 'owned-products-assets-update',
      'project-summary-idempotency-and-links', 'interfaces-and-object-sets',
      'executive-query-disclosure-filtering', 'scenario-review-and-merge-closed-loop',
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
