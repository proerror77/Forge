import assert from 'node:assert/strict';
import test from 'node:test';
import * as impl from '../implementation.mjs';
import {
  digestObject,
  INTAKE_MODEL_NAME,
  OPPORTUNITY_MODEL_NAME,
  scrubPiiText,
} from './common.mjs';
import {
  buildIntakeFeatureVector,
  buildIntakeScoringInput,
  classifyOpportunitySegment,
  computePointInTimePeerHistory,
  deriveIntakeLabel,
  extractIntakeStructuredFeatures,
  extractOpportunityPropensityFeatures,
  fitBilingualTfidf,
  FORBIDDEN_INTAKE_LEAKAGE_FIELDS,
} from './feature-engineering.mjs';
import {
  evaluateBinaryClassifier,
  fitLogisticRegressionL2,
  fitPlattCalibrator,
  scoreLinearModel,
  sealModelArtifact,
  verifyModelArtifact,
} from './linear-model.mjs';
import { createMlScoringServer } from './ml-scoring-server.mjs';
import {
  analyzeRecordedOutcomes,
  derivePendingOutcomePayloads,
} from './outcome-feedback.mjs';
import {
  scoreIntakeWithArtifact,
  scoreOpportunityWithArtifact,
  splitGroupedChronological,
  trainIntakePriorityScorer,
  trainOpportunityPriorityScorer,
} from './train-scorers.mjs';

function makeMinimalUnitFixtureSnapshot() {
  // Deterministic tiny structural fixture strictly for unit testing code invariants
  // (never used for reporting real MDNCompany metrics — real metrics come ONLY from live :4780!)
  const communicationIntakes = [];
  const peers = [
    { key: 'peer_01', startDay: 1, commercial: true, n: 6 },
    { key: 'peer_02', startDay: 2, commercial: false, n: 6 },
    { key: 'peer_03', startDay: 3, commercial: true, n: 6 },
    { key: 'peer_04', startDay: 4, commercial: false, n: 6 },
    { key: 'peer_05', startDay: 5, commercial: true, n: 6 },
    { key: 'peer_06', startDay: 6, commercial: false, n: 6 },
    { key: 'peer_07', startDay: 7, commercial: true, n: 6 },
    { key: 'peer_08', startDay: 8, commercial: false, n: 6 },
    { key: 'peer_09', startDay: 9, commercial: true, n: 6 },
    { key: 'peer_10', startDay: 10, commercial: false, n: 6 },
  ];

  let seq = 1;
  for (const peer of peers) {
    for (let k = 0; k < peer.n; k += 1) {
      const day = String(peer.startDay + Math.floor(k / 3)).padStart(2, '0');
      const hour = String(8 + k).padStart(2, '0');
      const ts = `2026-11-${day}T${hour}:00:00.000Z`;
      const isPos = peer.commercial && k % 2 === 0;
      const isDismissed = peer.key === 'peer_09' && k === 1;
      communicationIntakes.push({
        id: `ci-unit-${seq++}`,
        peerGroupKey: peer.key,
        channel: peer.commercial ? 'feishu_im' : 'wechat',
        direction: isPos ? 'bidirectional' : 'inbound',
        relationshipClass: peer.commercial ? 'lead' : 'service',
        sellerSide: peer.commercial,
        replyState: isPos ? 'awaiting_reply' : 'no_reply_needed',
        collateralIntent: isPos ? 'company_intro' : 'none',
        occurredAt: ts,
        lastInboundAt: ts,
        lastOutboundAt: isPos ? `2026-11-${day}T07:00:00.000Z` : null,
        hasProjectKey: isPos,
        topicSummaryScrubbed: isPos
          ? '讨论 AI 原生研发改造试点方案与顾问报价 SOW'
          : '系统登录验证码提醒无需回复',
        matchedOrganizationId: peer.commercial ? `org-${peer.key}` : null,
        matchedOpportunityId: isPos ? `opp-${peer.key}` : null,
        matchedOrgRole: peer.commercial ? 'prospect' : null,
        matchedOrgCustomerStatus: peer.commercial ? 'prospect' : null,
        matchedOppStage: isPos ? 'lead' : null,
        target: {
          triageState: isDismissed ? 'archived_noise' : (isPos ? 'signal_submitted' : 'archived_noise'),
          actionableSales: isPos && !isDismissed,
          aipConsultationStatus: isDismissed ? 'dismissed' : null,
          aipRecommendedDisposition: null,
        },
      });
    }
  }

  const opportunities = [
    {
      id: 'opp-comm-won',
      stage: 'won',
      pipelineTrack: 'client_sales',
      opportunityType: 'sales',
      sourceSystem: 'operation_forge_crm',
      pricingStatus: 'quoted',
      confirmationState: 'confirmed',
      salesFollowUpOwned: true,
      hasAmount: true,
      amount: 135000,
      currency: 'USD',
      hasNextAction: true,
      hasNextActionDue: true,
      occurredAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-10T10:00:00.000Z',
      organizationId: 'org-u1',
      orgRole: 'client',
      orgCustomerStatus: 'active',
      orgSourceChannel: '朋友介绍',
      outreachThreadIds: ['ot-u1'],
      communicationIntakeIds: [],
      evidenceIds: ['ev-u1'],
      contextTextScrubbed: 'AI 原生研发改造 9 个月试点 SOW 签约',
    },
    {
      id: 'opp-comm-qual',
      stage: 'qualified',
      pipelineTrack: 'client_sales',
      opportunityType: 'sales',
      sourceSystem: 'operation_forge_crm',
      pricingStatus: 'unpriced',
      confirmationState: 'confirmed',
      salesFollowUpOwned: true,
      hasAmount: true,
      amount: 90000,
      currency: 'USD',
      hasNextAction: true,
      hasNextActionDue: true,
      occurredAt: '2026-11-05T10:00:00.000Z',
      updatedAt: '2026-11-12T10:00:00.000Z',
      organizationId: 'org-u2',
      orgRole: 'prospect',
      orgCustomerStatus: 'prospect',
      orgSourceChannel: '活动/社群',
      outreachThreadIds: ['ot-u2'],
      communicationIntakeIds: [],
      evidenceIds: ['ev-u2'],
      contextTextScrubbed: '研发体系评估与架构咨询提案讨论',
    },
    {
      id: 'opp-comm-lead-1',
      stage: 'lead',
      pipelineTrack: 'client_sales',
      opportunityType: 'sales',
      sourceSystem: 'crm_sales_signal',
      pricingStatus: null,
      confirmationState: 'provisional',
      salesFollowUpOwned: true,
      hasAmount: false,
      amount: null,
      currency: null,
      hasNextAction: true,
      hasNextActionDue: false,
      occurredAt: '2026-11-15T10:00:00.000Z',
      updatedAt: '2026-11-18T10:00:00.000Z',
      organizationId: 'org-u3',
      orgRole: 'prospect',
      orgCustomerStatus: 'prospect',
      orgSourceChannel: '日历导入',
      outreachThreadIds: ['ot-u3'],
      communicationIntakeIds: [],
      evidenceIds: ['ev-u3'],
      contextTextScrubbed: '初步对接企业 AI coding 治理需求',
    },
    {
      id: 'opp-comm-lead-2',
      stage: 'lead',
      pipelineTrack: 'client_sales',
      opportunityType: 'sales',
      sourceSystem: 'social_job_leads',
      pricingStatus: null,
      confirmationState: 'provisional',
      salesFollowUpOwned: false,
      hasAmount: false,
      amount: null,
      currency: null,
      hasNextAction: false,
      hasNextActionDue: false,
      occurredAt: '2026-11-20T10:00:00.000Z',
      updatedAt: '2026-11-20T10:00:00.000Z',
      organizationId: 'org-u4',
      orgRole: 'prospect',
      orgCustomerStatus: 'prospect',
      orgSourceChannel: 'social_job_leads',
      outreachThreadIds: ['ot-u4'],
      communicationIntakeIds: [],
      evidenceIds: ['ev-u4'],
      contextTextScrubbed: '社媒公开信号线索尚未回复',
    },
    {
      id: 'opp-comm-lost',
      stage: 'lost',
      pipelineTrack: 'client_sales',
      opportunityType: 'sales',
      sourceSystem: 'operation_forge_crm',
      pricingStatus: 'unpriced',
      confirmationState: 'provisional',
      salesFollowUpOwned: false,
      hasAmount: false,
      amount: null,
      currency: null,
      hasNextAction: false,
      hasNextActionDue: false,
      occurredAt: '2026-11-22T10:00:00.000Z',
      updatedAt: '2026-11-25T10:00:00.000Z',
      organizationId: 'org-u5',
      orgRole: 'prospect',
      orgCustomerStatus: 'churned',
      orgSourceChannel: '活动/社群',
      outreachThreadIds: [],
      communicationIntakeIds: [],
      evidenceIds: ['ev-u5'],
      contextTextScrubbed: '商业项目预算冻结暂缓合作',
    },
    {
      id: 'opp-comm-lead-3',
      stage: 'lead',
      pipelineTrack: 'client_sales',
      opportunityType: 'sales',
      sourceSystem: 'crm_sales_signal',
      pricingStatus: null,
      confirmationState: 'provisional',
      salesFollowUpOwned: true,
      hasAmount: true,
      amount: 50000,
      currency: 'USD',
      hasNextAction: true,
      hasNextActionDue: true,
      occurredAt: '2026-11-28T10:00:00.000Z',
      updatedAt: '2026-11-30T10:00:00.000Z',
      organizationId: 'org-u6',
      orgRole: 'prospect',
      orgCustomerStatus: 'prospect',
      orgSourceChannel: '朋友介绍',
      outreachThreadIds: ['ot-u5'],
      communicationIntakeIds: [],
      evidenceIds: ['ev-u6'],
      contextTextScrubbed: '企业 AI 工程化体系升级顾问对接',
    },
    {
      id: 'opp-boss-interview-lost',
      stage: 'lost',
      pipelineTrack: null,
      opportunityType: null,
      sourceSystem: 'operation_forge_crm',
      pricingStatus: null,
      confirmationState: 'provisional',
      salesFollowUpOwned: false,
      hasAmount: false,
      amount: null,
      currency: null,
      hasNextAction: false,
      hasNextActionDue: false,
      occurredAt: '2026-11-02T10:00:00.000Z',
      updatedAt: '2026-11-02T10:00:00.000Z',
      organizationId: 'org-boss-1',
      orgRole: 'prospect',
      orgCustomerStatus: null,
      orgSourceChannel: '招聘/面试',
      outreachThreadIds: [],
      communicationIntakeIds: [],
      evidenceIds: [],
      contextTextScrubbed: 'BOSS直聘技术总监岗位面试未通过',
    },
    {
      id: 'opp-recruiting-lead',
      stage: 'lead',
      pipelineTrack: 'internal_other',
      opportunityType: 'recruiting',
      sourceSystem: 'social_job_leads',
      pricingStatus: null,
      confirmationState: 'provisional',
      salesFollowUpOwned: false,
      hasAmount: false,
      amount: null,
      currency: null,
      hasNextAction: false,
      hasNextActionDue: false,
      occurredAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:00:00.000Z',
      organizationId: 'org-rec-1',
      orgRole: 'prospect',
      orgCustomerStatus: null,
      orgSourceChannel: 'social_job_leads',
      outreachThreadIds: [],
      communicationIntakeIds: [],
      evidenceIds: [],
      contextTextScrubbed: '工程师岗位招聘沟通',
    },
  ];

  const outreachThreads = [
    { id: 'ot-u1', peerGroupKey: 'p-u1', channel: 'feishu_im', direction: 'bidirectional', replyState: 'replied', occurredAt: '2026-11-02T10:00:00.000Z', updatedAt: '2026-11-03T10:00:00.000Z', organizationId: 'org-u1', opportunityId: 'opp-comm-won' },
    { id: 'ot-u2', peerGroupKey: 'p-u2', channel: 'feishu_mail', direction: 'bidirectional', replyState: 'replied', occurredAt: '2026-11-06T10:00:00.000Z', updatedAt: '2026-11-07T10:00:00.000Z', organizationId: 'org-u2', opportunityId: 'opp-comm-qual' },
    { id: 'ot-u3', peerGroupKey: 'p-u3', channel: 'feishu_im', direction: 'outbound', replyState: 'follow_up_due', occurredAt: '2026-11-16T10:00:00.000Z', updatedAt: '2026-11-16T10:00:00.000Z', organizationId: 'org-u3', opportunityId: 'opp-comm-lead-1' },
    { id: 'ot-u4', peerGroupKey: 'p-u4', channel: 'feishu_im', direction: 'outbound', replyState: 'closed', occurredAt: '2026-11-21T10:00:00.000Z', updatedAt: '2026-11-22T10:00:00.000Z', organizationId: 'org-u4', opportunityId: 'opp-comm-lead-2' },
    { id: 'ot-u5', peerGroupKey: 'p-u6', channel: 'feishu_im', direction: 'bidirectional', replyState: 'replied', occurredAt: '2026-11-29T10:00:00.000Z', updatedAt: '2026-11-30T10:00:00.000Z', organizationId: 'org-u6', opportunityId: 'opp-comm-lead-3' },
  ];
  const outreachThreadStateLogs = [
    { id: 'l1', processId: 'ot-u1', oldState: 'awaiting_reply', newState: 'replied', timestamp: '2026-11-03T10:00:00.000Z' },
    { id: 'l2', processId: 'ot-u2', oldState: 'awaiting_reply', newState: 'replied', timestamp: '2026-11-07T10:00:00.000Z' },
    { id: 'l3', processId: 'ot-u4', oldState: 'awaiting_reply', newState: 'closed', timestamp: '2026-11-22T10:00:00.000Z' },
    { id: 'l4', processId: 'ot-u5', oldState: 'awaiting_reply', newState: 'replied', timestamp: '2026-11-30T10:00:00.000Z' },
  ];

  const payload = {
    schemaVersion: 'mdn-ml-real-snapshot-v1',
    exportedAt: '2026-12-01T00:00:00.000Z',
    counts: {
      communicationIntakes: communicationIntakes.length,
      opportunities: opportunities.length,
      outreachThreads: outreachThreads.length,
      outreachThreadStateLogs: outreachThreadStateLogs.length,
    },
    communicationIntakes,
    opportunities,
    outreachThreads,
    outreachThreadStateLogs,
    evidences: [],
    organizations: [],
  };
  return {
    ...payload,
    datasetSnapshotDigest: digestObject(payload),
  };
}

test('Anti-leakage guard: post-triage fields never affect CommunicationIntake features', () => {
  const base = {
    id: 'ci-1',
    channel: 'feishu_im',
    direction: 'inbound',
    relationshipClass: 'lead',
    sellerSide: true,
    replyState: 'awaiting_reply',
    collateralIntent: 'company_intro',
    occurredAt: '2026-12-05T10:00:00.000Z',
    lastInboundAt: '2026-12-05T09:30:00.000Z',
    topicSummary: '讨论企业 AI 原生研发转型方案',
    matchedOrganizationId: 'org-1',
  };
  const polluted = {
    ...base,
    triageState: 'signal_submitted',
    triageOutcome: '已自动生成待处理商务信号',
    triageReason: 'high confidence',
    actionableSales: true,
    confidence: 99,
    classifierMode: 'jev_structured',
    proposedNextAction: 'send SOW',
    aipConsultationStatus: 'dismissed',
    aipRecommendedDisposition: 'archive_noise',
    aipConsultationSummary: 'noise',
    target: { triageState: 'signal_submitted', actionableSales: true },
  };

  const cleanInput = buildIntakeScoringInput(base);
  const pollutedInput = buildIntakeScoringInput(polluted);
  for (const forbidden of FORBIDDEN_INTAKE_LEAKAGE_FIELDS) {
    assert.equal(Object.hasOwn(cleanInput, forbidden), false);
    assert.equal(Object.hasOwn(pollutedInput, forbidden), false);
  }
  assert.deepEqual(extractIntakeStructuredFeatures(base), extractIntakeStructuredFeatures(polluted));
});

test('Point-in-time peerFingerprint history has zero future-to-past or same-millisecond leakage', () => {
  const rows = [
    { id: 'c3', peerGroupKey: 'p1', occurredAt: '2026-12-03T10:00:00.000Z', sellerSide: true, direction: 'inbound', matchedOrganizationId: 'org-1' },
    { id: 'c1', peerGroupKey: 'p1', occurredAt: '2026-12-01T10:00:00.000Z', sellerSide: false, direction: 'outbound' },
    { id: 'c2a', peerGroupKey: 'p1', occurredAt: '2026-12-02T10:00:00.000Z', sellerSide: true, direction: 'inbound' },
    { id: 'c2b', peerGroupKey: 'p1', occurredAt: '2026-12-02T10:00:00.000Z', sellerSide: false, direction: 'outbound' },
  ];
  const hist = computePointInTimePeerHistory(rows);
  // c1 (index 1, earliest) sees 0 prior messages
  assert.equal(hist[1].priorPeerMessageCount, 0);
  // c2a & c2b (indices 2, 3, same millisecond) both see ONLY c1 (count=1), never each other!
  assert.equal(hist[2].priorPeerMessageCount, 1);
  assert.equal(hist[3].priorPeerMessageCount, 1);
  assert.equal(hist[2].hoursSincePriorPeerMessage, 24);
  // c3 (index 0, latest) sees c1 + c2a + c2b = 3 prior messages
  assert.equal(hist[0].priorPeerMessageCount, 3);
  assert.equal(hist[0].priorPeerHasOrgLink, false);
});

test('PII scrubbing and minPeerGroupDf>=2 prevent customer identifiers from entering TF-IDF vocabulary', () => {
  const scrubbed = scrubPiiText('请联系 alice@secret-corp.com 或拨打 13812345678 微信 wxid_abc998811 查看 https://priv.example.com/deal/9912345');
  assert.equal(scrubbed.includes('alice@secret-corp.com'), false);
  assert.equal(scrubbed.includes('13812345678'), false);
  assert.equal(scrubbed.includes('wxid_abc998811'), false);
  assert.equal(scrubbed.includes('priv.example.com'), false);

  const docs = [
    { peerGroupKey: 'p1', label: 1, text: 'SecretUniqueClientName 讨论研发改造方案与报价' },
    { peerGroupKey: 'p1', label: 1, text: 'SecretUniqueClientName 继续讨论研发改造方案' },
    { peerGroupKey: 'p2', label: 1, text: '另一客户讨论研发改造方案与顾问试点' },
    { peerGroupKey: 'p3', label: 0, text: '普通系统通知验证码' },
    { peerGroupKey: 'p4', label: 0, text: '常规内部同步' },
  ];
  const vec = fitBilingualTfidf(docs, { minDocDf: 2, minPeerGroupDf: 2 });
  assert.equal(vec.vocabulary.some(tok => tok.includes('secretuniqueclientname')), false, 'Single-peer identifier must be excluded by minPeerGroupDf>=2');
  assert.ok(vec.vocabulary.some(tok => tok.includes('研发') || tok.includes('方案')), 'Cross-peer commercial n-grams must be retained');
});

test('Human overrides are explicitly honored in deriveIntakeLabel', () => {
  assert.deepEqual(
    deriveIntakeLabel({ triageState: 'decision_escalated', actionableSales: true, aipConsultationStatus: 'dismissed' }),
    { label: 0, labelReason: 'human_dismissed_override', isHumanOverride: true },
  );
  assert.deepEqual(
    deriveIntakeLabel({ triageState: 'decision_escalated', actionableSales: false, aipConsultationStatus: 'approved', aipRecommendedDisposition: 'archive_noise' }),
    { label: 0, labelReason: 'human_approved_archive_noise', isHumanOverride: true },
  );
  assert.deepEqual(
    deriveIntakeLabel({ triageState: 'decision_escalated', actionableSales: false, aipConsultationStatus: 'approved', aipRecommendedDisposition: 'submit_sales_signal' }),
    { label: 1, labelReason: 'human_approved_sales_signal', isHumanOverride: true },
  );
  assert.equal(deriveIntakeLabel({ triageState: 'signal_submitted', actionableSales: true }).label, 1);
  assert.equal(deriveIntakeLabel({ triageState: 'archived_noise', actionableSales: false }).label, 0);
});

test('L2 Logistic Regression converges accurately, calibrates, and seals/verifies immutable SHA-256 artifact fail-closed', () => {
  const X = [
    { a: 1, b: 0 }, { a: 1, b: 0.2 }, { a: 0.9, b: 0 }, { a: 0.8, b: 0.1 },
    { a: 0, b: 1 }, { a: 0.1, b: 0.9 }, { a: 0, b: 0.8 }, { a: 0.2, b: 1 },
  ];
  const y = [1, 1, 1, 1, 0, 0, 0, 0];
  const model = fitLogisticRegressionL2(X, y, { l2: 0.05, computeFullCovariance: true });
  assert.equal(model.fitStats.converged, true);
  assert.ok(model.fitStats.gradInfNorm < 1e-7);
  assert.ok(model.weights.a > model.weights.b);
  assert.ok(Array.isArray(model.covarianceMatrix));

  const calibrator = fitPlattCalibrator([2.1, 1.8, -1.9, -2.2], [1, 1, 0, 0]);
  assert.ok(calibrator.a > 0);

  const sealed = sealModelArtifact({
    modelName: INTAKE_MODEL_NAME,
    modelVersion: '1.0.0',
    model,
    calibrator,
  });
  assert.equal(verifyModelArtifact(sealed).ok, true);

  const tampered = structuredClone(sealed);
  tampered.model.bias += 0.001;
  assert.throws(() => verifyModelArtifact(tampered), /tamper|mismatch/i);

  const scored = scoreLinearModel(sealed, { a: 1, b: 0 });
  assert.ok(scored.calibratedProbability > 0.7);
  assert.ok(scored.uncertaintyInterval.lower < scored.calibratedProbability);
  assert.ok(scored.uncertaintyInterval.upper > scored.calibratedProbability);
  assert.ok(scored.topAttributions.length > 0);
});

test('Opportunity segmentation separates BOSS job-interview lost and recruiting pipeline from B2B commercial', () => {
  const bossLost = classifyOpportunitySegment({
    stage: 'lost',
    sourceSystem: 'operation_forge_crm',
    orgSourceChannel: '招聘/面试',
    contextTextScrubbed: 'BOSS直聘架构师面试结束',
  });
  assert.equal(bossLost.commercialSegment, 'historical_boss_interview_lost');
  assert.equal(bossLost.isHistoricalJobInterviewLost, true);

  const recruiting = classifyOpportunitySegment({
    stage: 'lead',
    pipelineTrack: 'internal_other',
    opportunityType: 'recruiting',
    sourceSystem: 'social_job_leads',
  });
  assert.equal(recruiting.commercialSegment, 'recruiting_pipeline');
  assert.equal(recruiting.isRecruitingPipeline, true);

  const b2b = classifyOpportunitySegment({
    stage: 'lead',
    pipelineTrack: 'client_sales',
    opportunityType: 'sales',
    sourceSystem: 'social_job_leads',
    contextTextScrubbed: '目标创业公司急招 AI Agent 工程师，具备企业改造需求',
  });
  assert.equal(b2b.commercialSegment, 'b2b_commercial');
  assert.equal(b2b.isHistoricalJobInterviewLost, false);
});

test('Dual-track training enforces 0 peerFingerprint overlap and loopback HTTP server enforces digest pinning & loopback-only', async () => {
  const snapshot = makeMinimalUnitFixtureSnapshot();
  const { artifact: intakeArtifact } = trainIntakePriorityScorer(snapshot, { modelVersion: '1.0.0' });
  const { artifact: opportunityArtifact } = trainOpportunityPriorityScorer(snapshot, { modelVersion: '1.0.0' });

  // Verify 0 peer overlap & honest cold-start notice
  assert.equal(intakeArtifact.splitAudit.trainHoldoutOverlapCount, 0);
  assert.equal(intakeArtifact.splitAudit.trainValOverlapCount, 0);
  assert.equal(intakeArtifact.splitAudit.valHoldoutOverlapCount, 0);
  assert.match(opportunityArtifact.coldStartNotice, /n_won=1/);
  assert.equal(opportunityArtifact.segmentAudit.segmentCounts.historical_boss_interview_lost, 1);
  assert.equal(opportunityArtifact.segmentAudit.segmentCounts.recruiting_pipeline, 1);

  // Refuse non-loopback host
  assert.throws(
    () => createMlScoringServer({ host: '0.0.0.0', port: 0, intakeArtifact, opportunityArtifact }),
    /loopback-only/i,
  );

  // Start real loopback HTTP server on ephemeral port
  const srv = createMlScoringServer({ host: '127.0.0.1', port: 0, intakeArtifact, opportunityArtifact });
  const bound = await srv.listen();
  try {
    const health = await (await fetch(`${bound.baseUrl}/health`)).json();
    assert.equal(health.status, 'ok');
    assert.equal(health.loopbackOnly, true);
    assert.equal(health.models.intake.artifactDigest, intakeArtifact.artifactDigest);

    // Score intake via Foundry ctx.compute.invoke() envelope
    const intakeRes = await fetch(`${bound.baseUrl}/score/intake`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mdn-model-artifact-digest': intakeArtifact.artifactDigest,
        'x-mdn-compute-invocation-id': '11111111-1111-4111-8111-111111111111',
      },
      body: JSON.stringify({
        invocationId: '11111111-1111-4111-8111-111111111111',
        ontology: 'MDNCompany',
        modelArtifactDigest: intakeArtifact.artifactDigest,
        input: {
          channel: 'feishu_im',
          direction: 'bidirectional',
          relationshipClass: 'lead',
          sellerSide: true,
          replyState: 'awaiting_reply',
          collateralIntent: 'company_intro',
          topicSummary: '讨论 AI 原生研发改造试点方案与顾问报价',
          hasMatchedOrganization: true,
          hasMatchedOpportunity: true,
          matchedOrgRole: 'prospect',
        },
      }),
    });
    assert.equal(intakeRes.status, 200);
    const intakeScore = await intakeRes.json();
    assert.equal(intakeScore.modelName, INTAKE_MODEL_NAME);
    assert.equal(intakeScore.artifactDigest, intakeArtifact.artifactDigest);
    assert.ok(intakeScore.priorityScore >= 0 && intakeScore.priorityScore <= 100);
    assert.ok(Array.isArray(intakeScore.topAttributions) && intakeScore.topAttributions.length > 0);

    // Digest pinning mismatch MUST fail closed with HTTP 409
    const mismatchRes = await fetch(`${bound.baseUrl}/score/intake`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mdn-model-artifact-digest': '0'.repeat(64),
      },
      body: JSON.stringify({
        input: { channel: 'feishu_im', relationshipClass: 'lead', sellerSide: true },
      }),
    });
    assert.equal(mismatchRes.status, 409);

    // Score BOSS job-interview lost opportunity -> explicitly separated
    const oppRes = await fetch(`${bound.baseUrl}/score/opportunity`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        modelArtifactDigest: opportunityArtifact.artifactDigest,
        input: {
          stage: 'lost',
          sourceSystem: 'operation_forge_crm',
          orgSourceChannel: '招聘/面试',
          contextText: 'BOSS直聘面试结束',
        },
      }),
    });
    assert.equal(oppRes.status, 200);
    const oppScore = await oppRes.json();
    assert.equal(oppScore.modelName, OPPORTUNITY_MODEL_NAME);
    assert.equal(oppScore.commercialSegment, 'historical_boss_interview_lost');
    assert.equal(oppScore.isHistoricalJobInterviewLost, true);
    assert.equal(oppScore.priorityBand, 'excluded_non_commercial');
    assert.equal(oppScore.priorityScore, 0);
    assert.match(oppScore.coldStartNotice, /n_won=1/);
  } finally {
    await srv.close();
  }
});

test('MDNCompany ontology scoring Functions invoke ctx.compute.invoke() and downstream Actions enqueue RecordMlComputeOutcomeEffect', async () => {
  const reg = impl.register();
  const scoreIntakeFn = reg.handlers.get('ScoreCommunicationIntakePriority');
  const scoreOppFn = reg.handlers.get('ScoreOpportunityPriority');
  const dismissFn = reg.handlers.get('DismissCommunicationIntake');
  const advanceStageFn = reg.handlers.get('AdvanceOpportunityStage');
  assert.equal(typeof scoreIntakeFn, 'function');
  assert.equal(typeof scoreOppFn, 'function');
  assert.equal(reg.effects.has('RecordMlComputeOutcomeEffect'), true);

  const fakeDigest = 'a'.repeat(64);
  const fakeInvId = '22222222-2222-4222-8222-222222222222';
  const fakeOppInvId = '33333333-3333-4333-8333-333333333333';

  const objectsMap = new Map([
    ['CommunicationIntake:ci-1', {
      ref: { type: 'CommunicationIntake', id: 'ci-1' },
      revision: 2,
      properties: {
        id: 'ci-1',
        channel: 'feishu_im',
        direction: 'inbound',
        relationshipClass: 'lead',
        sellerSide: true,
        replyState: 'awaiting_reply',
        triageState: 'decision_escalated',
        occurredAt: '2026-12-08T10:00:00.000Z',
        peerFingerprint: 'fp-1',
        topicSummary: '咨询 AI 原生研发转型',
        lastMlComputeInvocationId: fakeInvId,
        mlCalibratedProbability: 0.72,
        mlPriorityScore: 72,
      },
    }],
    ['Decision:dec-1', {
      ref: { type: 'Decision', id: 'dec-1' },
      revision: 1,
      properties: { id: 'dec-1', status: 'pending' },
    }],
    ['Opportunity:opp-1', {
      ref: { type: 'Opportunity', id: 'opp-1' },
      revision: 1,
      properties: {
        id: 'opp-1',
        name: 'Acme AI Transformation',
        stage: 'lead',
        pipelineTrack: 'client_sales',
        opportunityType: 'sales',
        sourceSystem: 'operation_forge_crm',
        lastMlComputeInvocationId: fakeOppInvId,
        mlEngagementProb: 0.61,
        mlPriorityScore: 61,
      },
    }],
    ['Organization:org-1', {
      ref: { type: 'Organization', id: 'org-1' },
      revision: 1,
      properties: { id: 'org-1', orgRole: 'prospect', customerStatus: 'prospect', sourceChannel: '朋友介绍' },
    }],
  ]);

  const followMap = new Map([
    ['CommunicationIntake:ci-1:matchedOrganization', [objectsMap.get('Organization:org-1')]],
    ['CommunicationIntake:ci-1:matchedOpportunity', [objectsMap.get('Opportunity:opp-1')]],
    ['CommunicationIntake:ci-1:escalatedDecision', [objectsMap.get('Decision:dec-1')]],
    ['Decision:dec-1:sourceIntakes', [objectsMap.get('CommunicationIntake:ci-1')]],
    ['Opportunity:opp-1:organization', [objectsMap.get('Organization:org-1')]],
  ]);

  const computeCalls = [];
  const deferredEffects = [];
  const mockGraph = {
    async read(r) {
      const row = objectsMap.get(`${r.type}:${r.id}`);
      if (!row) throw new Error(`Missing ${r.type}:${r.id}`);
      return row;
    },
    async follow(r, nav) {
      return followMap.get(`${r.type}:${r.id}:${nav}`) ?? [];
    },
    async queryAll({ type }) {
      return [...objectsMap.values()].filter(v => v.ref.type === type);
    },
    async edit(r, _rev, patch) {
      const existing = objectsMap.get(`${r.type}:${r.id}`);
      existing.properties = { ...existing.properties, ...patch };
      existing.revision += 1;
    },
  };

  const mockContext = {
    principal: { owner: 'operator', clientId: 'operator' },
    objects: mockGraph,
    directAction: true,
    deferEffect(eff) {
      deferredEffects.push(eff);
    },
    async edit(subject, fn) {
      await fn(mockGraph);
      return subject;
    },
    compute: {
      async invoke(endpointName, input) {
        computeCalls.push({ endpointName, input });
        if (endpointName === 'crm_intake_priority_scorer') {
          return {
            id: fakeInvId,
            invocationId: fakeInvId,
            endpointId: 'ep-1',
            endpointRid: 'ri.foundry.compute-endpoint.ep-1',
            status: 'succeeded',
            durationMs: 3,
            result: {
              modelName: INTAKE_MODEL_NAME,
              modelVersion: '1.0.0',
              artifactDigest: fakeDigest,
              calibratedProbability: 0.72,
              rawProbability: 0.75,
              priorityScore: 72,
              recommendedTriageLane: 'priority_sales_signal',
              decisionThreshold: 0.35,
              topAttributions: [{ feature: 'num:sellerSide', contribution: 0.9, direction: 'positive' }],
            },
          };
        }
        return {
          id: fakeOppInvId,
          invocationId: fakeOppInvId,
          endpointId: 'ep-2',
          endpointRid: 'ri.foundry.compute-endpoint.ep-2',
          status: 'succeeded',
          durationMs: 4,
          result: {
            modelName: OPPORTUNITY_MODEL_NAME,
            modelVersion: '1.0.0',
            artifactDigest: fakeDigest,
            commercialSegment: 'b2b_commercial',
            isHistoricalJobInterviewLost: false,
            engagementProb: 0.61,
            priorityScore: 61,
            priorityBand: 'p0_immediate_followup',
            uncertaintyInterval: { lower: 0.3, upper: 0.85, confidenceLevel: 0.9, method: 'laplace_full_hessian_90pct' },
            coldStartNotice: 'n_won=1 cold start',
            topAttributions: [{ feature: 'orgSrc:warmReferral', contribution: 0.4, direction: 'positive' }],
          },
        };
      },
    },
  };

  const intakeScored = await scoreIntakeFn({ intake: { type: 'CommunicationIntake', id: 'ci-1' } }, mockContext);
  assert.equal(intakeScored.computeInvocationId, fakeInvId);
  assert.equal(intakeScored.priorityScore, 72);
  assert.equal(computeCalls[0].endpointName, 'crm_intake_priority_scorer');
  // Assert zero leaked post-triage fields sent to compute endpoint
  assert.equal(Object.hasOwn(computeCalls[0].input, 'triageState'), false);
  assert.equal(Object.hasOwn(computeCalls[0].input, 'actionableSales'), false);

  const oppScored = await scoreOppFn({ opportunity: { type: 'Opportunity', id: 'opp-1' } }, mockContext);
  assert.equal(oppScored.computeInvocationId, fakeOppInvId);
  assert.equal(oppScored.commercialSegment, 'b2b_commercial');
  assert.equal(computeCalls[1].endpointName, 'crm_opportunity_priority_scorer');

  // DismissCommunicationIntake enqueues RecordMlComputeOutcomeEffect with actualValue=0
  await dismissFn({
    intake: { type: 'CommunicationIntake', id: 'ci-1' },
    decision: { type: 'Decision', id: 'dec-1' },
    expectedIntakeRevision: 2,
    expectedDecisionRevision: 1,
    disposition: 'no_action',
  }, mockContext);
  assert.equal(deferredEffects.length, 1);
  assert.equal(deferredEffects[0].handler, 'RecordMlComputeOutcomeEffect');
  assert.equal(deferredEffects[0].payload.invocationId, fakeInvId);
  assert.equal(deferredEffects[0].payload.actualValue, 0);
  assert.equal(deferredEffects[0].payload.outcomeLabel, 'dismissed_no_action');

  // AdvanceOpportunityStage enqueues RecordMlComputeOutcomeEffect with actualValue=1
  await advanceStageFn({
    opportunity: { type: 'Opportunity', id: 'opp-1' },
    expectedRevision: 1,
    stage: 'qualified',
  }, mockContext);
  assert.equal(deferredEffects.length, 2);
  assert.equal(deferredEffects[1].payload.invocationId, fakeOppInvId);
  assert.equal(deferredEffects[1].payload.actualValue, 1);
  assert.equal(deferredEffects[1].payload.outcomeLabel, 'opportunity_stage_qualified');
});

test('Outcome reconciler and offline error analyzer derive all 4 business transition paths and compute slices', () => {
  const invA = '44444444-4444-4444-8444-444444444444';
  const invB = '55555555-5555-4555-8555-555555555555';
  const invC = '66666666-6666-4666-8666-666666666666';

  const pending = derivePendingOutcomePayloads({
    intakes: [
      {
        ref: { type: 'CommunicationIntake', id: 'ci-merged' },
        properties: {
          lastMlComputeInvocationId: invA,
          aipConsultationStatus: 'approved',
          aipRecommendedDisposition: 'submit_sales_signal',
          mlCalibratedProbability: 0.81,
          channel: 'feishu_im',
          relationshipClass: 'lead',
        },
      },
      {
        ref: { type: 'CommunicationIntake', id: 'ci-dismissed' },
        properties: {
          lastMlComputeInvocationId: invB,
          aipConsultationStatus: 'dismissed',
          mlCalibratedProbability: 0.65,
          channel: 'wechat',
          relationshipClass: 'existing_client',
        },
      },
    ],
    opportunities: [
      {
        ref: { type: 'Opportunity', id: 'opp-adv' },
        properties: {
          lastMlComputeInvocationId: invC,
          stage: 'qualified',
          mlEngagementProb: 0.58,
          mlCommercialSegment: 'b2b_commercial',
        },
      },
    ],
    outreachThreadsByOppId: new Map([
      ['opp-adv', [{ ref: { type: 'OutreachThread', id: 'ot-1' }, properties: { replyState: 'replied', channel: 'feishu_im' } }]],
    ]),
    existingOutcomes: [],
  });

  assert.equal(pending.length, 4);
  assert.deepEqual(
    pending.map(p => p.outcomeLabel).sort(),
    ['consultation_dismissed', 'consultation_merged_submit_sales_signal', 'opportunity_stage_qualified', 'outreach_replied'],
  );

  // Deduplication: if DismissCommunicationIntake already recorded `dismissed_no_action`, reconciler does not double-record `consultation_dismissed`
  const pendingAfterEffect = derivePendingOutcomePayloads({
    intakes: [
      {
        ref: { type: 'CommunicationIntake', id: 'ci-dismissed' },
        properties: {
          lastMlComputeInvocationId: invB,
          aipConsultationStatus: 'dismissed',
          mlCalibratedProbability: 0.65,
        },
      },
    ],
    existingOutcomes: [
      { invocationId: invB, outcomeLabel: 'dismissed_no_action', linkedObjectId: 'ci-dismissed' },
    ],
  });
  assert.equal(pendingAfterEffect.length, 0);

  const analysis = analyzeRecordedOutcomes([
    {
      id: 'out-1',
      invocationId: invA,
      modelName: INTAKE_MODEL_NAME,
      modelVersion: '1.0.0',
      actualValue: 1,
      outcomeLabel: 'consultation_merged_submit_sales_signal',
      linkedObjectType: 'CommunicationIntake',
      linkedObjectId: 'ci-merged',
      predictedResult: { calibratedProbability: 0.81, modelName: INTAKE_MODEL_NAME },
      metadata: { channel: 'feishu_im', relationshipClass: 'lead' },
    },
    {
      id: 'out-2',
      invocationId: invB,
      modelName: INTAKE_MODEL_NAME,
      modelVersion: '1.0.0',
      actualValue: 0,
      outcomeLabel: 'consultation_dismissed',
      linkedObjectType: 'CommunicationIntake',
      linkedObjectId: 'ci-dismissed',
      predictedResult: { calibratedProbability: 0.65, modelName: INTAKE_MODEL_NAME },
      metadata: { channel: 'wechat', relationshipClass: 'existing_client' },
    },
  ]);

  assert.equal(analysis.totalBinaryEvaluated, 2);
  assert.ok(analysis.overall.brierScore > 0);
  assert.equal(analysis.topHighErrorSlices[0].outcomeLabel, 'consultation_dismissed');
});
