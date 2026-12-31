import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { register } from '../implementation.mjs';
import {
  HITL_APPROVAL_GATE_ACTIONS,
  SYSTEM_ORCHESTRATION_ACTIONS,
  classifyActionGovernanceTier,
  compileMdnCompanyOntology,
  ontology,
} from '../ontology.mjs';
import { classifyBossThread } from '../sync/social-job-leads-boss.mjs';
import { planOntologyActionsForLead } from '../sync/collect-social-job-leads.mjs';
import { resolveDefaultFoundryEngineDir } from '../workshop/solution-package.mjs';

function createInMemoryGraph() {
  const handlers = register().handlers;
  const rows = new Map();
  const links = [];
  const key = r => `${r.type}/${r.id}`;

  const add = (type, id, properties = {}) => {
    const ref = { type, id };
    rows.set(key(ref), { ref, revision: 1, properties: { id, ...properties } });
    return ref;
  };

  const graph = {
    async queryAll({ type, where = {} }) {
      return [...rows.values()].filter(
        r => r.ref.type === type && Object.entries(where).every(([k, v]) => r.properties[k] === v),
      );
    },
    async read(ref) {
      const row = rows.get(key(ref));
      if (!row) throw Object.assign(new Error(`Missing ${key(ref)}`), { name: 'NotFound', status: 404 });
      return row;
    },
    async create(ref, properties) {
      assert.equal(rows.has(key(ref)), false, `Duplicate create ${key(ref)}`);
      add(ref.type, ref.id, properties);
    },
    async edit(ref, revision, properties) {
      const row = await graph.read(ref);
      assert.equal(row.revision, revision, `Revision mismatch on ${key(ref)}`);
      Object.assign(row.properties, properties);
      row.revision += 1;
    },
    async link(edge) {
      if (!links.some(l => l.type === edge.type && key(l.from) === key(edge.from) && key(l.to) === key(edge.to))) {
        links.push(edge);
      }
    },
    async unlink(edge) {
      const i = links.findIndex(
        l => l.type === edge.type && key(l.from) === key(edge.from) && key(l.to) === key(edge.to),
      );
      if (i >= 0) links.splice(i, 1);
    },
    async readLinks(ref, navName) {
      const linkDef = ontology.linkTypes.find(l =>
        [l.from, l.to].some(side => side.type === ref.type && side.name === navName),
      );
      assert.ok(linkDef, `Unknown link navigation ${ref.type}.${navName}`);
      const [selfSide, targetSide] =
        linkDef.from.type === ref.type && linkDef.from.name === navName ? ['from', 'to'] : ['to', 'from'];
      return links
        .filter(l => l.type === linkDef.apiName && key(l[selfSide]) === key(ref))
        .map(l => ({ target: rows.get(key(l[targetSide])), properties: l.properties }));
    },
    async follow(ref, navName) {
      return (await graph.readLinks(ref, navName)).map(l => l.target).filter(Boolean);
    },
  };

  const run = (name, input, extraCtx = {}) =>
    handlers.get(name)(input, {
      now: '2026-12-23T03:00:00.000Z',
      objects: graph,
      edit: async (_subject, fn) => fn(graph),
      deferEffect: () => {},
      ...extraCtx,
    });

  return { add, run, graph, links, rows };
}

test('v0.10.x 3-tier Action Governance partitions all 92 compiled Actions and matches mdn-mcp app-scopes.json 1:1', async () => {
  const { model, bundle } = await compileMdnCompanyOntology(resolveDefaultFoundryEngineDir());
  const doc = bundle.document;
  assert.equal(doc.version, '0.10.10');
  assert.equal(doc.actionTypes.length, 92);

  for (const fnName of ['GetExecutiveOverview', 'GetExecutiveOverviewIncludingRestricted']) {
    const itemProps = doc.functionTypes.find(f => f.apiName === fnName).returns.properties.activeOpportunities.properties.items.items.properties;
    assert.ok(itemProps.referredByPersonRef, `${fnName} must declare referredByPersonRef`);
    assert.ok(itemProps.referredByPersonName, `${fnName} must declare referredByPersonName`);
    assert.ok(itemProps.pipelineTrack, `${fnName} must declare pipelineTrack`);
  }
  assert.ok(model);

  const byTier = { business_intent: [], system_orchestration: [], hitl_approval_gate: [] };
  for (const action of doc.actionTypes) {
    const tierClass = (action.typeClasses ?? []).find(c => c.kind === 'action-tier');
    assert.ok(tierClass, `${action.apiName} missing action-tier typeClass`);
    assert.equal(tierClass.name, classifyActionGovernanceTier(action.apiName));
    assert.equal(action.renderHints?.actionTier, tierClass.name);
    byTier[tierClass.name].push(action.apiName);
  }

  assert.equal(byTier.business_intent.length, 57);
  assert.equal(byTier.system_orchestration.length, SYSTEM_ORCHESTRATION_ACTIONS.length);
  assert.equal(byTier.hitl_approval_gate.length, HITL_APPROVAL_GATE_ACTIONS.length);

  const appScopesPath = resolve(import.meta.dirname, '../../mdn-mcp/app-scopes.json');
  const appScopes = JSON.parse(readFileSync(appScopesPath, 'utf8'));
  assert.deepEqual(
    [...appScopes.ontologies.company.exposedActions].sort(),
    [...byTier.business_intent].sort(),
    'OMCP exposedActions must match business_intent Actions 1:1 with zero internal plumbing or HITL bypass',
  );
});

test('v0.10.0 Person taxonomy, referral chain (PersonIntroducedByPerson + OpportunityReferredByPerson), and Opportunity track normalization', async () => {
  const { add, run, graph } = createInMemoryGraph();
  const sonic = add('Person', 'person-sonic', { name: 'Sonic', personCategory: 'team_member' });
  const jie = add('Person', 'person-con_jie', { name: '戒。', roleTitle: '引荐人' });
  const chint = add('Organization', 'org-chint', { name: '正泰集团', orgRole: 'prospect', customerStatus: 'target' });

  // Tagging personCategory on CRM person-con_* succeeds because personCategory is MDN_OWNED
  await run('UpdatePersonProfile', {
    person: jie,
    expectedRevision: 1,
    personCategory: 'referrer',
  });
  assert.equal((await graph.read(jie)).properties.personCategory, 'referrer');

  // Register Charles introduced by 戒。 as partner_candidate
  await run('RegisterPerson', {
    id: 'person-charles',
    name: 'Charles 吴裔杰',
    personCategory: 'partner_candidate',
    introducedBy: jie,
    roleTitle: '潜在团队合作方（FDE Echo 团队 / Global Market）',
  });
  const charles = { type: 'Person', id: 'person-charles' };
  const introducers = await graph.follow(charles, 'introducedBy');
  assert.equal(introducers.length, 1);
  assert.equal(introducers[0].ref.id, 'person-con_jie');

  // Record partnership opportunity without pipelineTrack -> auto-normalizes to partner_ecosystem
  await run('RecordOpportunity', {
    id: 'opp-charles-fde-team',
    name: 'Charles 加入 FDE Echo 团队开拓 Global Market',
    stage: 'research',
    opportunityType: 'partnership',
    ownerPerson: sonic,
    primaryContact: charles,
    referredByPerson: jie,
  });
  const partnerOpp = await graph.read({ type: 'Opportunity', id: 'opp-charles-fde-team' });
  assert.equal(partnerOpp.properties.pipelineTrack, 'partner_ecosystem');

  // Record Chint client_sales opportunity referred by Charles + recruiting opportunity
  await run('RecordOpportunity', {
    id: 'opp-chint-ai',
    name: '正泰集团 AI 转型',
    stage: 'lead',
    opportunityType: 'sales',
    ownerPerson: sonic,
    organization: chint,
    referredByPerson: charles,
  });
  await run('RecordOpportunity', {
    id: 'opp-job-1',
    name: 'Veeva · Product Manager',
    stage: 'lead',
    opportunityType: 'recruiting',
    ownerPerson: sonic,
  });
  assert.equal((await graph.read({ type: 'Opportunity', id: 'opp-chint-ai' })).properties.pipelineTrack, 'client_sales');
  assert.equal((await graph.read({ type: 'Opportunity', id: 'opp-job-1' })).properties.pipelineTrack, 'talent_recruiting');

  // ListActiveOpportunities excludes recruiting when excludeRecruiting=true and returns referredByPerson
  const allActive = await run('ListActiveOpportunities', {});
  assert.equal(allActive.count, 3);
  const commercialOnly = await run('ListActiveOpportunities', { excludeRecruiting: true });
  assert.equal(commercialOnly.count, 2);
  const chintItem = commercialOnly.items.find(i => i.id === 'opp-chint-ai');
  assert.equal(chintItem.referredByPersonName, 'Charles 吴裔杰');
  assert.equal(chintItem.pipelineTrack, 'client_sales');
});

test('v0.10.0 WorkItem & Decision link directly to Opportunity and external contactPerson', async () => {
  const { add, run, graph } = createInMemoryGraph();
  const sonic = add('Person', 'person-sonic', { name: 'Sonic' });
  const charles = add('Person', 'person-charles', { name: 'Charles' });
  const proj = add('Project', 'proj-ops', { name: '日常经营', kind: 'internal_initiative' });
  const opp = add('Opportunity', 'opp-chint', { name: '正泰 AI 转型', stage: 'lead' });

  await run('RecordWorkItem', {
    id: 'wi-jan5',
    name: '1 月 5 日与 Charles 碰面',
    project: proj,
    ownerPerson: sonic,
    opportunity: opp,
    contactPerson: charles,
  });
  const wiRef = { type: 'WorkItem', id: 'wi-jan5' };
  assert.equal((await graph.follow(wiRef, 'opportunity'))[0]?.ref.id, 'opp-chint');
  assert.equal((await graph.follow(wiRef, 'contactPerson'))[0]?.ref.id, 'person-charles');

  await run('RecordDecision', {
    id: 'dec-1',
    name: '合作方式确认',
    question: '是否推进试点？',
    affectedScope: '正泰线索',
    deciderPerson: sonic,
    project: proj,
    opportunity: opp,
  });
  assert.equal((await graph.follow({ type: 'Decision', id: 'dec-1' }, 'opportunity'))[0]?.ref.id, 'opp-chint');
});

test('v0.10.0 Lifecycle Closure Actions: CancelSalesCollateralRequest, RetractEvidence, MergePersons, CancelCommitment, ReopenOpportunity', async () => {
  const { add, run, graph } = createInMemoryGraph();
  const sonic = add('Person', 'person-sonic', { name: 'Sonic' });
  const org = add('Organization', 'org-1', { name: '潜客公司', orgRole: 'prospect', customerStatus: 'target' });
  const proj = add('Project', 'proj-1', { name: '项目A', kind: 'client_delivery' });

  // 1. Organization disqualified is terminal (blocks resurrection)
  await run('UpdateOrganizationProfile', { organization: org, expectedRevision: 1, customerStatus: 'disqualified' });
  await assert.rejects(
    run('UpdateOrganizationProfile', { organization: org, expectedRevision: 2, customerStatus: 'contacted' }),
    /终态 disqualified/,
  );

  // 2. CancelSalesCollateralRequest transitions request -> rejected & cancels linked pending_approval ExternalDispatch
  const disp = add('ExternalDispatch', 'disp-1', { name: '草稿邮件', status: 'pending_approval' });
  const colReq = add('SalesCollateralRequest', 'colreq-auto-1', {
    name: '[自动触发] 误判 Pitch Deck',
    status: 'requested',
  });
  await graph.link({ type: 'SalesCollateralRequestDispatch', from: colReq, to: disp });
  assert.equal(await run('CanCancelSalesCollateralRequest', { request: colReq }), true);
  await run('CancelSalesCollateralRequest', {
    request: colReq,
    expectedRevision: 1,
    reason: '自动分诊误触发，客户尚未进入方案定制阶段',
  });
  assert.equal((await graph.read(colReq)).properties.status, 'rejected');
  assert.equal((await graph.read(disp)).properties.status, 'cancelled');
  assert.equal(await run('CanCancelSalesCollateralRequest', { request: colReq }), false);

  // 3. RetractEvidence blocks pipeline-owned ev-min-* but retracts MDN evidence & aborts pending leadProcessing
  const minEv = add('Evidence', 'ev-min-001', {
    name: '会议纪要',
    kind: 'meeting_minutes',
    confirmationState: 'confirmed',
  });
  assert.equal(await run('CanRetractEvidence', { evidence: minEv }), false);

  const wrongSalesEv = add('Evidence', 'ev-sales-wrong1', {
    name: '误判商机信号',
    kind: 'outreach_activity',
    leadProcessing: 'pending',
    confirmationState: 'provisional',
    notes: '原群聊记录',
  });
  assert.equal(await run('CanRetractEvidence', { evidence: wrongSalesEv }), true);
  await run('RetractEvidence', {
    evidence: wrongSalesEv,
    expectedRevision: 1,
    reason: 'FDE 群日常闲聊，非真实商务线索',
  });
  const retractedProps = (await graph.read(wrongSalesEv)).properties;
  assert.equal(retractedProps.confirmationState, 'revoked');
  assert.equal(retractedProps.leadProcessing, 'applied');
  assert.equal(retractedProps.salesFollowUpApplied, false);
  assert.match(retractedProps.notes, /\[已撤回：FDE 群日常闲聊/);

  // 4. MergePersons deduplicates cross-channel person into canonical target and migrates organizations
  const dupPerson = add('Person', 'person-wx-charles', { name: '孩子与笔记', confirmationState: 'provisional' });
  const mainPerson = add('Person', 'person-charles-main', { name: '吴裔杰 Charles', confirmationState: 'confirmed' });
  await graph.link({ type: 'PersonOrganization', from: dupPerson, to: org });
  assert.equal(await run('CanMergePersons', { sourcePerson: dupPerson, targetPerson: mainPerson }), true);
  await run('MergePersons', {
    sourcePerson: dupPerson,
    sourceExpectedRevision: 1,
    targetPerson: mainPerson,
    targetExpectedRevision: 1,
    targetPersonCategory: 'partner_candidate',
  });
  assert.equal((await graph.read(dupPerson)).properties.confirmationState, 'superseded');
  assert.deepEqual((await graph.read(mainPerson)).properties.mergedAliases, ['孩子与笔记']);
  assert.equal((await graph.read(mainPerson)).properties.personCategory, 'partner_candidate');
  assert.equal((await graph.follow(dupPerson, 'mergedInto'))[0]?.ref.id, 'person-charles-main');
  assert.equal((await graph.follow(mainPerson, 'organizations'))[0]?.ref.id, 'org-1');

  // 5. CancelCommitment transitions open -> cancelled and blocks subsequent metadata edits
  await run('RecordCommitment', {
    id: 'comm-1',
    name: '阶段交付包',
    dueCondition: '月底交付',
    criterion: '通过验收测试',
    project: proj,
    ownerPerson: sonic,
    recipientOrg: org,
    scopeEvidence: {
      sourceRef: 'sow:1',
      sourceVersion: 'v1',
      occurredAt: '2026-12-20T00:00:00.000Z',
    },
  });
  const commRef = { type: 'Commitment', id: 'comm-1' };
  assert.equal(await run('CanCancelCommitment', { commitment: commRef }), true);
  await run('CancelCommitment', {
    commitment: commRef,
    expectedRevision: 1,
    reason: '客户调整合作范围，本阶段承诺豁免取消',
  });
  assert.equal((await graph.read(commRef)).properties.state, 'cancelled');
  assert.equal(await run('CanUpdateCommitmentMetadata', { commitment: commRef }), false);

  // 6. ReopenOpportunity recovers accidental lost opportunity with mandatory audit reason
  const lostOpp = add('Opportunity', 'opp-accidental-lost', {
    name: '正泰集团 AI 转型',
    stage: 'lost',
    nextAction: '误标关闭',
  });
  assert.equal(await run('CanReopenOpportunity', { opportunity: lostOpp, targetStage: 'lead' }), true);
  await run('ReopenOpportunity', {
    opportunity: lostOpp,
    expectedRevision: 1,
    targetStage: 'lead',
    reason: '操作员误归类，客户实际仍为有效在途 Lead',
    nextAction: '等 Charles 确认对接时间',
  });
  const reopened = (await graph.read(lostOpp)).properties;
  assert.equal(reopened.stage, 'lead');
  assert.match(reopened.nextAction, /\[重开自 lost：操作员误归类/);
});

test('v0.10.0 CommunicationIntake 2D classification (peerRelation x messageIntent) & Boss job-lead recruiting isolation', async () => {
  const { add, run, graph } = createInMemoryGraph();
  add('Person', 'person-sonic', { name: 'Sonic' });
  add('Organization', 'org-partner', { name: '生态合作方', orgRole: 'partner' });

  // Casual peer_community chat is archived cleanly with 2D tags instead of escalating to Decision Hub
  const casualIntake = add('CommunicationIntake', 'comm-in-fde-casual', {
    name: 'FDE✘project 群闲聊',
    channel: 'feishu_im',
    triageState: 'ingested',
    relationshipClass: 'lead',
    peerRelation: 'peer_community',
    sellerSide: true,
    actionableSales: false,
    confidence: 55,
    peerLabel: 'FDE✘project',
    topicSummary: '今天天气不错，有空出来聚聚',
    ownerPersonId: 'person-sonic',
  });
  await run('TriageCommunicationIntake', { intake: casualIntake });
  const triagedCasual = (await graph.read(casualIntake)).properties;
  assert.equal(triagedCasual.triageState, 'archived_noise');
  assert.equal(triagedCasual.peerRelation, 'peer_community');
  assert.equal(triagedCasual.messageIntent, 'casual_chat');

  // Partner team discussion never auto-emits buyer sales signal even when sellerSide & actionableSales=true
  const partnerIntake = add('CommunicationIntake', 'comm-in-partner-team', {
    name: 'Charles 探讨合作',
    channel: 'feishu_im',
    triageState: 'ingested',
    relationshipClass: 'lead',
    sellerSide: true,
    actionableSales: true,
    confidence: 85,
    peerLabel: 'Charles',
    topicSummary: '我们可以一起做 FDE team 开拓 global market',
    ownerPersonId: 'person-sonic',
    matchedOrganizationId: 'org-partner',
  });
  await run('TriageCommunicationIntake', { intake: partnerIntake });
  const triagedPartner = (await graph.read(partnerIntake)).properties;
  assert.equal(triagedPartner.triageState, 'decision_escalated');
  assert.equal(triagedPartner.peerRelation, 'partner_candidate');
  assert.equal(triagedPartner.messageIntent, 'partnership_discussion');

  // Boss Zhipin generic recruiting reply mentioning "架构/项目" stays personal_ai_role -> talent_recruiting (not client_sales!)
  const bossClass = classifyBossThread({
    messages: [
      { direction: 'incoming', text: '您好，我们在研新项目正在招 AI Agent 架构师，方便聊下吗？' },
    ],
  });
  assert.equal(bossClass.leadType, 'personal_ai_role');

  const plan = planOntologyActionsForLead({
    sourceChannel: 'boss_zhipin',
    sourceTimestamp: '2026-12-23T02:00:00.000Z',
    sourceUrl: 'https://www.zhipin.com/job_detail/synthetic.html',
    companyName: '测试招聘公司',
    contactName: '张HR',
    contactTitle: 'HRBP',
    positionTitle: 'AI 架构师',
    leadType: 'personal_ai_role',
    intentSignal: 'warm_engaged',
    summary: '招聘 AI 架构师岗位',
  });
  const recOpp = plan.plannedOntologyActions.find(a => a.action === 'RecordOpportunity');
  assert.ok(recOpp);
  assert.deepEqual(plan.schemaValidationErrors, []);
  assert.equal(recOpp.input.opportunityType, 'recruiting');
  assert.equal(recOpp.input.pipelineTrack, 'talent_recruiting');
});
