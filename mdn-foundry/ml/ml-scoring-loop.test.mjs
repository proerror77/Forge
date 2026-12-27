import assert from 'node:assert/strict';
import test from 'node:test';
import * as impl from '../implementation.mjs';
import { compileMdnCompanyOntology } from '../ontology.mjs';
import { resolveDefaultFoundryEngineDir } from '../workshop/solution-package.mjs';
import {
  digestObject,
  INTAKE_INPUT_SCHEMA,
  INTAKE_MODEL_NAME,
  OPPORTUNITY_INPUT_SCHEMA,
  OPPORTUNITY_MODEL_NAME,
  scrubPiiText,
} from './common.mjs';
import { exportRealMdnDataset } from './export-real-dataset.mjs';
import {
  buildIntakeFeatureVector,
  buildIntakeScoringInput,
  buildOpportunityScoringInput,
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
  formatOutcomeSyncError,
  listAllComputeOutcomes,
  outcomeSyncCliResult,
  syncDownstreamOutcomes,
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
    { label: 0, labelReason: 'human_dismissed_override', isHumanOverride: true, mutatedInPlacePrivateOnly: false },
  );
  assert.deepEqual(
    deriveIntakeLabel({
      triageState: 'archived_noise',
      triageOutcome: '私人事项，退出公司经营处理',
      aipConsultationStatus: 'dismissed',
    }),
    { label: 0, labelReason: 'human_dismissed_private_only_mutated', isHumanOverride: true, mutatedInPlacePrivateOnly: true },
  );
  assert.deepEqual(
    deriveIntakeLabel({ triageState: 'decision_escalated', actionableSales: false, aipConsultationStatus: 'approved', aipRecommendedDisposition: 'archive_noise' }),
    { label: 0, labelReason: 'human_approved_archive_noise', isHumanOverride: true, mutatedInPlacePrivateOnly: false },
  );
  assert.deepEqual(
    deriveIntakeLabel({ triageState: 'decision_escalated', actionableSales: false, aipConsultationStatus: 'approved', aipRecommendedDisposition: 'submit_sales_signal' }),
    { label: 1, labelReason: 'human_approved_sales_signal', isHumanOverride: true, mutatedInPlacePrivateOnly: false },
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
          mlScoredAt: '2026-12-08T09:00:00.000Z',
          updatedAt: '2026-12-08T10:00:00.000Z',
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
          mlScoredAt: '2026-12-08T09:00:00.000Z',
          updatedAt: '2026-12-08T10:05:00.000Z',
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
          mlScoredAt: '2026-12-08T09:00:00.000Z',
          updatedAt: '2026-12-08T11:00:00.000Z',
          stage: 'qualified',
          mlEngagementProb: 0.58,
          mlCommercialSegment: 'b2b_commercial',
        },
      },
    ],
    outreachThreadsByOppId: new Map([
      ['opp-adv', [{ ref: { type: 'OutreachThread', id: 'ot-1' }, properties: { replyState: 'replied', channel: 'feishu_im', updatedAt: '2026-12-08T11:10:00.000Z' } }]],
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
          mlScoredAt: '2026-12-08T09:00:00.000Z',
          updatedAt: '2026-12-08T10:05:00.000Z',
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

// ===========================================================================
// Round-2 Adversarial Review Regression Tests (P0-1..3, P1-1..3, P2-1..6)
// ===========================================================================

test('[P0-1] exportRealMdnDataset resolves org/opp graph edges 100% symmetrically regardless of triageState', async () => {
  const archivedIntake = {
    ref: { type: 'CommunicationIntake', id: 'ci-arch-1' },
    properties: {
      channel: 'feishu_im',
      relationshipClass: 'lead',
      sellerSide: true,
      peerFingerprint: 'fp-a',
      triageState: 'archived_noise',
      actionableSales: false,
      occurredAt: '2026-12-01T10:00:00Z',
      topicSummary: '常规沟通',
    },
  };
  const escalatedIntake = {
    ref: { type: 'CommunicationIntake', id: 'ci-esc-1' },
    properties: {
      channel: 'feishu_im',
      relationshipClass: 'lead',
      sellerSide: true,
      peerFingerprint: 'fp-b',
      triageState: 'decision_escalated',
      actionableSales: true,
      occurredAt: '2026-12-01T11:00:00Z',
      topicSummary: '商业合作咨询',
    },
  };

  const mockFetcher = async (url, init) => {
    const body = JSON.parse(init.body || '{}');
    const path = new URL(url).pathname;
    const jsonRes = data => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });

    if (path === '/ontology/query') {
      const q = body.query || {};
      if (q.from?.object?.type === 'Organization' && q.from?.link === 'communicationIntakes') {
        return jsonRes({ items: [archivedIntake, escalatedIntake] });
      }
      if (q.from?.object?.type === 'Opportunity' && q.from?.link === 'communicationIntakes') {
        return jsonRes({ items: [archivedIntake, escalatedIntake] });
      }
      const byType = {
        CommunicationIntake: [archivedIntake, escalatedIntake],
        Organization: [{ ref: { type: 'Organization', id: 'org-sym-1' }, properties: { orgRole: 'prospect', customerStatus: 'contacted' } }],
        Opportunity: [{ ref: { type: 'Opportunity', id: 'opp-sym-1' }, properties: { stage: 'lead', sourceSystem: 'operation_forge_crm' } }],
        OutreachThread: [],
        OutreachThreadStateLog: [],
        OpportunityStageLog: [],
        CommunicationIntakeTriageStateLog: [],
        Evidence: [],
      };
      return jsonRes({ items: byType[q.type] || [] });
    }
    if (path === '/ontology/services/follow_links') {
      if (body.object?.type === 'Opportunity' && body.link === 'organization') {
        return jsonRes([{ ref: { type: 'Organization', id: 'org-sym-1' }, properties: { orgRole: 'prospect' } }]);
      }
      return jsonRes([]);
    }
    return new Response('Not found', { status: 404 });
  };

  const exported = await exportRealMdnDataset({
    gatewayUrl: 'http://127.0.0.1:4780',
    token: 'unit-test-token-1234567890',
    writeFile: false,
    fetcher: mockFetcher,
  });

  const arch = exported.snapshot.communicationIntakes.find(x => x.id === 'ci-arch-1');
  const esc = exported.snapshot.communicationIntakes.find(x => x.id === 'ci-esc-1');
  assert.equal(arch.matchedOrganizationId, 'org-sym-1', 'archived_noise intake MUST resolve org link symmetrically');
  assert.equal(arch.matchedOpportunityId, 'opp-sym-1', 'archived_noise intake MUST resolve opp link symmetrically');
  assert.equal(esc.matchedOrganizationId, 'org-sym-1');
  assert.equal(esc.matchedOpportunityId, 'opp-sym-1');
});

test('[P0-2] Track 2 hyperparameter tuning (bestL2) and holdoutModel weights are strictly invariant to holdout labels', () => {
  // Build a 12-org commercial fixture where train/val/holdout split boundaries are stable
  // and mutating holdout labels cannot alter train/val splits, chosen bestL2, or holdoutModel weights.
  const makeSnap = flipHoldoutLabel => {
    const opportunities = [
      // Train chronological window (days 01..06): 3 pos, 3 neg
      { id: 'o1', org: 'g1', day: '01', stage: 'won', src: 'operation_forge_crm', owned: true, next: true, replied: true },
      { id: 'o2', org: 'g2', day: '02', stage: 'lost', src: 'social_job_leads', owned: false, next: false, replied: false },
      { id: 'o3', org: 'g3', day: '03', stage: 'qualified', src: 'operation_forge_crm', owned: true, next: true, replied: true },
      { id: 'o4', org: 'g4', day: '04', stage: 'lead', src: 'social_job_leads', owned: false, next: false, replied: false },
      { id: 'o5', org: 'g5', day: '05', stage: 'lead', src: 'crm_sales_signal', owned: true, next: true, replied: true },
      { id: 'o6', org: 'g6', day: '06', stage: 'lost', src: 'social_job_leads', owned: false, next: false, replied: false },
      // Val chronological window (days 07..08): 1 pos, 1 neg
      { id: 'o7', org: 'g7', day: '07', stage: 'lead', src: 'operation_forge_crm', owned: true, next: true, replied: true },
      { id: 'o8', org: 'g8', day: '08', stage: 'lead', src: 'social_job_leads', owned: false, next: false, replied: false },
      // Holdout chronological window (days 09..12): 2 pos, 2 neg (mutate o10 & o12 labels inside holdout!)
      { id: 'o9', org: 'g9', day: '09', stage: 'lead', src: 'crm_sales_signal', owned: true, next: true, replied: true },
      { id: 'o10', org: 'g10', day: '10', stage: 'lead', src: 'social_job_leads', owned: false, next: false, replied: flipHoldoutLabel },
      { id: 'o11', org: 'g11', day: '11', stage: 'lead', src: 'operation_forge_crm', owned: true, next: true, replied: !flipHoldoutLabel },
      { id: 'o12', org: 'g12', day: '12', stage: 'lead', src: 'social_job_leads', owned: false, next: false, replied: flipHoldoutLabel },
    ].map(r => ({
      id: r.id,
      stage: r.stage,
      pipelineTrack: 'client_sales',
      opportunityType: 'sales',
      sourceSystem: r.src,
      confirmationState: 'provisional',
      salesFollowUpOwned: r.owned,
      hasNextAction: r.next,
      hasNextActionDue: r.next,
      occurredAt: `2026-11-${r.day}T10:00:00.000Z`,
      updatedAt: `2026-11-${r.day}T12:00:00.000Z`,
      organizationId: r.org,
      orgRole: 'prospect',
      orgSourceChannel: r.owned ? '朋友介绍' : 'social_job_leads',
      outreachThreadIds: [`th-${r.id}`],
      communicationIntakeIds: [],
      evidenceIds: [],
      contextTextScrubbed: r.owned ? 'AI 研发改造顾问试点' : '普通线索',
      _replied: r.replied,
    }));

    const outreachThreads = opportunities.map(o => ({
      id: `th-${o.id}`,
      peerGroupKey: `p-${o.id}`,
      channel: 'feishu_im',
      direction: o._replied ? 'bidirectional' : 'outbound',
      replyState: o._replied ? 'replied' : 'follow_up_due',
      occurredAt: o.occurredAt,
      updatedAt: o.updatedAt,
      organizationId: o.organizationId,
      opportunityId: o.id,
    }));
    const outreachThreadStateLogs = outreachThreads
      .filter(t => t.replyState === 'replied')
      .map(t => ({ id: `log-${t.id}`, processId: t.id, oldState: 'awaiting_reply', newState: 'replied', timestamp: t.updatedAt }));

    const cleanOpps = opportunities.map(({ _replied, ...rest }) => rest);
    const payload = {
      schemaVersion: 'mdn-ml-real-snapshot-v1',
      exportedAt: '2026-12-01T00:00:00.000Z',
      counts: { opportunities: cleanOpps.length, outreachThreads: outreachThreads.length },
      communicationIntakes: [],
      opportunities: cleanOpps,
      outreachThreads,
      outreachThreadStateLogs,
      evidences: [],
      organizations: [],
    };
    return { ...payload, datasetSnapshotDigest: digestObject(payload) };
  };

  const resA = trainOpportunityPriorityScorer(makeSnap(false), { modelVersion: '1.0.0' });
  const resB = trainOpportunityPriorityScorer(makeSnap(true), { modelVersion: '1.0.0' });

  // Verify split boundaries are identical and holdout labels differed while train+val & model weights are bit-for-bit identical!
  assert.deepEqual(resA.artifact.splitAudit.counts, resB.artifact.splitAudit.counts);
  assert.notEqual(resA.artifact.evaluation.holdout.nPos, resB.artifact.evaluation.holdout.nPos);
  assert.equal(resA.artifact.hyperparameters.l2, resB.artifact.hyperparameters.l2, 'Mutating holdout labels must NEVER change chosen bestL2');
  assert.deepEqual(resA.artifact.model.weights, resB.artifact.model.weights, 'Mutating holdout labels must NEVER change holdoutModel weights');
  assert.equal(resA.artifact.model.bias, resB.artifact.model.bias, 'Mutating holdout labels must NEVER change holdoutModel bias');
});

test('[P0-3] Zero CONFIDENTIAL/RESTRICTED/compartment-marked ontology properties enter INTERNAL ML schemas or payloads', async () => {
  const engineDir = resolveDefaultFoundryEngineDir();
  const { bundle } = await compileMdnCompanyOntology(engineDir);
  const scoredObjectTypes = ['CommunicationIntake', 'Opportunity', 'Organization', 'Person', 'OutreachThread', 'Evidence'];

  const confidentialProps = [];
  for (const objType of bundle.document.objectTypes) {
    if (!scoredObjectTypes.includes(objType.apiName)) continue;
    for (const [propName, propDef] of Object.entries(objType.properties || {})) {
      const cls = propDef.classification;
      const isRestricted =
        cls &&
        (['CONFIDENTIAL', 'RESTRICTED'].includes(cls.sensitivity) ||
          (Array.isArray(cls.compartments) && cls.compartments.length > 0));
      if (isRestricted) {
        confidentialProps.push({ objectType: objType.apiName, propName, classification: cls });
      }
    }
  }
  assert.ok(confidentialProps.some(x => x.objectType === 'Opportunity' && x.propName === 'amount'), 'Expected Opportunity.amount to be CONFIDENTIAL');

  const intakeSchemaKeys = new Set(Object.keys(INTAKE_INPUT_SCHEMA.properties));
  const oppSchemaKeys = new Set(Object.keys(OPPORTUNITY_INPUT_SCHEMA.properties));
  for (const { objectType, propName } of confidentialProps) {
    assert.equal(intakeSchemaKeys.has(propName), false, `CONFIDENTIAL ${objectType}.${propName} must NOT appear in INTAKE_INPUT_SCHEMA`);
    assert.equal(oppSchemaKeys.has(propName), false, `CONFIDENTIAL ${objectType}.${propName} must NOT appear in OPPORTUNITY_INPUT_SCHEMA`);
  }
  for (const derivedAmountKey of ['amount', 'hasAmount', 'amountUsdApprox', 'currency']) {
    assert.equal(oppSchemaKeys.has(derivedAmountKey), false, `Derived CONFIDENTIAL field ${derivedAmountKey} must NOT appear in OPPORTUNITY_INPUT_SCHEMA`);
  }

  // Runtime check: ScoreOpportunityPriority must NOT send amount/hasAmount/amountUsdApprox even when Opportunity.amount is set
  const reg = impl.register();
  const scoreOppFn = reg.handlers.get('ScoreOpportunityPriority');
  const seenInputs = [];
  const fakeDigest = 'b'.repeat(64);
  const fakeInvId = '77777777-7777-4777-8777-777777777777';
  const mockGraph = {
    async read() {
      return {
        ref: { type: 'Opportunity', id: 'opp-secret-amt' },
        properties: {
          id: 'opp-secret-amt',
          name: 'Confidential Deal',
          stage: 'lead',
          amount: 250000,
          currency: 'USD',
          pricingStatus: 'quoted',
          pipelineTrack: 'client_sales',
          opportunityType: 'sales',
          sourceSystem: 'operation_forge_crm',
        },
      };
    },
    async follow() { return []; },
    async queryAll() { return []; },
  };
  await scoreOppFn(
    { opportunity: { type: 'Opportunity', id: 'opp-secret-amt' } },
    {
      objects: mockGraph,
      compute: {
        async invoke(_ep, input) {
          seenInputs.push(input);
          return {
            id: fakeInvId,
            invocationId: fakeInvId,
            status: 'succeeded',
            modelArtifactDigest: fakeDigest,
            result: {
              modelName: OPPORTUNITY_MODEL_NAME,
              modelVersion: '1.0.0',
              artifactDigest: fakeDigest,
              commercialSegment: 'b2b_commercial',
              isHistoricalJobInterviewLost: false,
              engagementProb: 0.4,
              priorityScore: 40,
              priorityBand: 'p1_active_nurture',
              uncertaintyInterval: { lower: 0.1, upper: 0.7, confidenceLevel: 0.9, method: 'laplace_full_hessian_90pct' },
              coldStartNotice: 'n_won=1',
              topAttributions: [],
            },
          };
        },
      },
    },
  );
  assert.equal(seenInputs.length, 1);
  for (const forbidden of ['amount', 'hasAmount', 'amountUsdApprox', 'currency', 'pricingStatus', 'orgCustomerStatus', 'linkedEvidenceCount', 'linkedIntakeCount', 'daysSinceLastTouch']) {
    assert.equal(Object.hasOwn(seenInputs[0], forbidden), false, `ScoreOpportunityPriority must NOT transmit ${forbidden}`);
  }
});

test('[P1-1] Loopback server handles IPv6 ::1 cleanly, rejects >256KB with real HTTP 413 JSON, and rejects CONFIDENTIAL amount fields', async () => {
  const snapshot = makeMinimalUnitFixtureSnapshot();
  const { artifact: intakeArtifact } = trainIntakePriorityScorer(snapshot, { modelVersion: '1.0.0' });
  const { artifact: opportunityArtifact } = trainOpportunityPriorityScorer(snapshot, { modelVersion: '1.0.0' });

  // 1. Live IPv6 ::1 binding + GET /health
  const ipv6Srv = createMlScoringServer({ host: '::1', port: 0, intakeArtifact, opportunityArtifact });
  const ipv6Bound = await ipv6Srv.listen();
  try {
    assert.match(ipv6Bound.baseUrl, /^http:\/\/\[::1\]:\d+$/);
    const res = await fetch(`${ipv6Bound.baseUrl}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.host, '::1');
  } finally {
    await ipv6Srv.close();
  }

  // 2. Real >256KB POST returns clean HTTP 413 JSON (not UND_ERR_SOCKET) + rejects CONFIDENTIAL amount field with 400
  const ipv4Srv = createMlScoringServer({ host: '127.0.0.1', port: 0, intakeArtifact, opportunityArtifact });
  const ipv4Bound = await ipv4Srv.listen();
  try {
    const oversizedPayload = JSON.stringify({
      channel: 'feishu_im',
      relationshipClass: 'lead',
      sellerSide: true,
      topicSummary: 'x'.repeat(300 * 1024),
    });
    const res413 = await fetch(`${ipv4Bound.baseUrl}/score/intake`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: oversizedPayload,
    });
    assert.equal(res413.status, 413, 'Oversized >256KB POST must return clean HTTP 413 instead of socket drop');
    const errBody = await res413.json();
    assert.match(errBody.error, /exceeded/i);

    const resConf = await fetch(`${ipv4Bound.baseUrl}/score/opportunity`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: { stage: 'lead', amountUsdApprox: 150000 } }),
    });
    assert.equal(resConf.status, 400, 'Server must reject CONFIDENTIAL amountUsdApprox field');
  } finally {
    await ipv4Srv.close();
  }
});

test('[P1-2] Track 2 ignores post-outcome mutable fields & Track 1 excludes in-place private_only mutated overrides', () => {
  const baseOpp = {
    id: 'opp-clean',
    stage: 'lead',
    pipelineTrack: 'client_sales',
    opportunityType: 'sales',
    sourceSystem: 'operation_forge_crm',
    confirmationState: 'provisional',
    salesFollowUpOwned: true,
    hasNextAction: true,
    hasNextActionDue: false,
    orgRole: 'prospect',
    orgSourceChannel: '朋友介绍',
    occurredAt: '2026-11-20T10:00:00Z',
    contextTextScrubbed: '企业研发改造讨论',
  };
  const mutatedOpp = {
    ...baseOpp,
    orgCustomerStatus: 'churned',
    pricingStatus: 'quoted',
    amount: 999999,
    hasAmount: true,
    amountUsdApprox: 999999,
    linkedEvidenceCount: 15,
    linkedIntakeCount: 25,
    linkedSellerSideIntakeCount: 20,
    daysSinceLastTouch: 0.1,
    outreachRepliedCount: 4,
  };
  const inA = buildOpportunityScoringInput(baseOpp, { referenceTimeIso: '2026-12-01T00:00:00Z' });
  const inB = buildOpportunityScoringInput(mutatedOpp, { referenceTimeIso: '2026-12-01T00:00:00Z' });
  assert.deepEqual(extractOpportunityPropensityFeatures(inA), extractOpportunityPropensityFeatures(inB));

  // Track 1: private_only mutated dismissal excluded transparently from training/eval
  const snap = makeMinimalUnitFixtureSnapshot();
  snap.communicationIntakes.push({
    id: 'ci-mutated-private',
    peerGroupKey: 'peer_09',
    channel: 'feishu_im',
    direction: 'inbound',
    relationshipClass: 'personal', // overwritten in place by DismissCommunicationIntake(private_only)
    sellerSide: false, // overwritten in place
    replyState: 'no_reply_needed',
    collateralIntent: 'none',
    occurredAt: '2026-11-10T12:00:00.000Z',
    topicSummaryScrubbed: '私人聊天事项',
    target: {
      triageState: 'archived_noise',
      triageOutcome: '私人事项，退出公司经营处理',
      actionableSales: false,
      aipConsultationStatus: 'dismissed',
      mutatedInPlacePrivateOnly: true,
    },
  });
  const trained = trainIntakePriorityScorer(snap, { modelVersion: '1.0.0' });
  assert.equal(trained.artifact.splitAudit.counts.mutatedInPlacePrivateOnlyExcluded, 1);
});

function outcomeLog(type, processId, newState, timestamp = '2026-11-01T01:30:00Z') {
  const id = `log-${processId}-${newState}`;
  return { ref: { type, id }, properties: { id, processId, newState, timestamp, recordedAt: timestamp } };
}

function outcomeReadFixture(intercept = () => {}) {
  const intakeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const oppId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  const scored = (type, id, invocation, fields) => ({
    ref: { type, id },
    properties: {
      lastMlComputeInvocationId: invocation, mlScoredAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T02:00:00Z', ...fields,
    },
  });
  const calls = [];
  let active = 0;
  let peak = 0;
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    const op = body.query?.type ?? new URL(url).pathname.split('/').at(-1);
    const call = { op, body, signal: init.signal };
    calls.push(call);
    peak = Math.max(peak, ++active);
    try {
      await new Promise(resolve => setImmediate(resolve));
      const override = await intercept(call);
      if (override) return override;
      switch (op) {
        case 'CommunicationIntake':
          return Response.json({ items: [scored(op, 'ci', intakeId, { triageState: 'signal_submitted' })] });
        case 'Opportunity':
          return Response.json({ items: [scored(op, 'opp', oppId, { stage: 'qualified' })] });
        case 'follow_links':
          return Response.json([{ ref: { type: 'OutreachThread', id: 'th' },
            properties: { replyState: 'replied', updatedAt: '2026-11-01T03:00:00Z' } }]);
        case 'record_compute_outcome':
          return Response.json({ id: 'recorded' });
        default:
          return Response.json({ items: [] });
      }
    } finally {
      active -= 1;
    }
  };
  return {
    run: options => syncDownstreamOutcomes({ token: 'offline', gatewayUrl: 'http://fixture.invalid', fetcher, ...options }),
    calls: op => calls.filter(call => call.op === op),
    peak: () => peak,
  };
}

test('结果同步窗口逐页筛选已评分对象，慢页只读取可能产生回写的通讯，保留商机及关联证据', async t => {
  const timers = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    timers.push(ms);
    return new AbortController().signal;
  });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const intakes = [
    { aipConsultationStatus: 'dismissed', triageState: 'signal_submitted' },
    { aipConsultationStatus: 'approved', aipRecommendedDisposition: 'archive_noise' },
    { aipConsultationStatus: 'approved', aipRecommendedDisposition: 'submit_sales_signal' },
    { triageState: 'signal_submitted' },
    { aipConsultationStatus: 'approved', aipRecommendedDisposition: 'keep_decision_pending', triageState: 'signal_submitted' },
    { triageState: 'ingested' },
  ].map((p, i) => ({
    ref: { type: 'CommunicationIntake', id: 'ci-' + i },
    properties: {
      ...p, lastMlComputeInvocationId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc' + i,
      mlScoredAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T02:00:00Z',
    },
  }));
  const fixture = outcomeReadFixture(({ op, body }) => {
    if (op === 'CommunicationIntake') {
      if (!body.query.cursor) return Response.json({ items: intakes.slice(0, 2), cursor: 'second' });
      return Response.json({ items: intakes.slice(2) });
    }
    if (op === 'Opportunity') now += 43_790;
  });
  const { payloads } = await fixture.run({ dryRun: true });
  for (const op of ['CommunicationIntake', 'Opportunity']) {
    for (const { body } of fixture.calls(op)) {
      assert.deepEqual(body.query.filter, { op: 'ne', property: 'lastMlComputeInvocationId', value: null });
    }
  }
  assert.deepEqual(fixture.calls('CommunicationIntake').map(c => c.body.query.cursor), [undefined, 'second']);
  assert.deepEqual(fixture.calls('list_compute_outcomes').map(c => c.body.invocationId), [
    ...intakes.slice(0, 4).map(r => r.properties.lastMlComputeInvocationId), 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  ]);
  const logs = fixture.calls('CommunicationIntakeTriageStateLog');
  assert.deepEqual(logs.map(c => c.body.query.where.processId), ['ci-0', 'ci-1', 'ci-2', 'ci-3']);
  assert.ok(logs.every(c => !c.body.query.filter));
  assert.deepEqual(payloads.filter(p => p.linkedObjectType === 'CommunicationIntake'), derivePendingOutcomePayloads({ intakes }));
  assert.deepEqual(payloads.map(p => p.outcomeLabel), [
    'consultation_dismissed', 'consultation_merged_archive_noise', 'consultation_merged_submit_sales_signal',
    'sales_signal_submitted', 'opportunity_stage_qualified', 'outreach_replied',
  ]);
  assert.deepEqual(timers.slice(0, 4), [3_600_000, 90_000, 90_000, 90_000]);
  assert.ok(timers.length > 4 && timers.slice(4).every(ms => ms === 60_000));
});

test('结果同步窗口拒绝无游标的 has_more 及 HTTP 拒绝正文，不泄露内容', async () => {
  for (const [response, message] of [
    [Response.json({ items: [], has_more: true }), /分页/],
    [Response.json({ error: 'sensitive-body' }, { status: 403 }), /Opportunity.*403/],
  ]) {
    const fixture = outcomeReadFixture(({ op }) => op === 'Opportunity' && response);
    await assert.rejects(fixture.run(), err => message.test(err.message) && !String(err.stack).includes('sensitive-body'));
    assert.equal(fixture.calls('Opportunity').length, 1);
    assert.equal(fixture.calls('record_compute_outcome').length, 0);
  }
});

test('结果同步窗口仅报告固定来源和分类，调用方异常及正文中的敏感内容不进入命令行', async () => {
  const failure = Object.freeze(new Error('sensitive-url', { cause: new Error('sensitive-cause') }));
  for (const phase of ['transport', 'body']) {
    const fixture = outcomeReadFixture(({ op }) => {
      if (op !== 'Opportunity') return;
      if (phase === 'transport') throw failure;
      return { ok: true, async text() { throw failure; } };
    });
    await assert.rejects(fixture.run({ concurrency: 1 }), err => err === failure);
    assert.equal(formatOutcomeSyncError(failure), '下游同步 Opportunity 读取失败');
    assert.equal(fixture.calls('Opportunity').length, 1);
    assert.equal(fixture.calls('record_compute_outcome').length, 0);
  }
  assert.equal(formatOutcomeSyncError(new Error('sensitive-token')), '下游结果同步失败');
});

test('结果同步命令行在部分写入失败时退出非零，保留身份并隐藏错误正文，不改变调用结果', async () => {
  const fixture = outcomeReadFixture(({ op, body }) => {
    if (op === 'record_compute_outcome' && body.outcomeLabel === 'sales_signal_submitted') {
      throw new Error('fixture-raw-write-error');
    }
  });
  const result = await fixture.run();
  const { exitCode, report } = outcomeSyncCliResult(result);
  assert.equal(exitCode, 1);
  assert.equal(fixture.calls('record_compute_outcome').length, 3);
  assert.equal(report.recordedCount, 2);
  assert.equal(report.failedCount, 1);
  assert.equal(result.failed[0].error, 'fixture-raw-write-error');
  assert.deepEqual(report, { ...result, failed: [{ ...result.failed[0], error: '下游结果写入失败' }] });
  const success = outcomeReadFixture();
  for (const dryRun of [true, false]) {
    const ok = await success.run({ dryRun });
    assert.deepEqual(outcomeSyncCliResult(ok), { exitCode: 0, report: ok });
  }
});

test('结果同步窗口识别超时来源，超时后只重读同一页一次', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const fixture = outcomeReadFixture(({ op }) => {
    if (op === 'Opportunity') now += 90_001;
  });
  await assert.rejects(fixture.run({ concurrency: 1 }), { name: 'TimeoutError', message: /Opportunity/ });
  assert.equal(fixture.calls('Opportunity').length, 2);
  assert.equal(fixture.calls('list_compute_outcomes').length, 0);
  assert.equal(fixture.calls('record_compute_outcome').length, 0);
});

test('结果同步窗口读完最后一页仍检查总期限，开始回写后不再使用读取期限', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  for (const late of ['OutreachThreadStateLog', 'record_compute_outcome']) {
    const fixture = outcomeReadFixture(({ op }) => {
      if (op === late) now += 3_600_001;
    });
    if (late === 'record_compute_outcome') {
      assert.equal((await fixture.run()).recordedCount, 3);
    } else {
      for (const dryRun of [true, false]) {
        await assert.rejects(fixture.run({ dryRun }), { name: 'TimeoutError' });
      }
      assert.equal(fixture.calls(late).length, 2);
      assert.equal(fixture.calls('record_compute_outcome').length, 0);
    }
  }
});

test('下游回写只重试超时或断开的当前页，使用新超时信号，完成逐调用分页去重后才写入', async () => {
  const transient = new Set();
  const fixture = outcomeReadFixture(({ op, body }) => {
    if (op === 'CommunicationIntake' && !transient.has(op)) {
      transient.add(op);
      throw new DOMException('timed out', 'TimeoutError');
    }
    if (op === 'list_compute_outcomes' && body.invocationId.endsWith('1')) {
      const item = { invocationId: body.invocationId, linkedObjectId: 'ci' };
      if (!body.cursor) return Response.json({ items: [{ ...item, outcomeLabel: 'other' }], cursor: 'p2' });
      if (!transient.has(op)) {
        transient.add(op);
        throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      }
      return Response.json({ items: [{ ...item, outcomeLabel: 'sales_signal_submitted' }] });
    }
  });
  const result = await fixture.run();
  assert.equal(result.ok, true);
  assert.equal(result.recordedCount, 2);
  const [first, second] = fixture.calls('CommunicationIntake');
  assert.ok(first.signal instanceof AbortSignal);
  assert.notEqual(first.signal, second.signal);
  assert.deepEqual(fixture.calls('list_compute_outcomes').filter(c => c.body.invocationId.endsWith('1'))
    .map(c => c.body.cursor), [undefined, 'p2', 'p2']);
  assert.deepEqual(fixture.calls('record_compute_outcome').map(c => c.body.outcomeLabel),
    ['opportunity_stage_qualified', 'outreach_replied']);
});

test('下游翻页读取后续日志发生超时，重新读取同一游标并保留前一页证据', async () => {
  let timeout = true;
  const fixture = outcomeReadFixture(({ op, body }) => {
    if (op !== 'OpportunityStageLog') return;
    const log = newState => outcomeLog(op, 'opp', newState);
    if (!body.query.cursor) return Response.json({ items: [log('qualified')], nextCursor: 'more' });
    if (timeout) {
      timeout = false;
      throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
    }
    return Response.json({ items: [log('lead')] });
  });
  const result = await fixture.run({ dryRun: true });
  assert.deepEqual(fixture.calls('OpportunityStageLog').map(c => c.body.query.cursor), [undefined, 'more', 'more']);
  assert.ok(fixture.calls('OpportunityStageLog').every(c => c.body.query.where.processId === 'opp'));
  assert.equal(result.payloads.find(p => p.outcomeLabel === 'opportunity_stage_qualified').observedAt, '2026-11-01T01:30:00.000Z');
  assert.equal(fixture.calls('record_compute_outcome').length, 0);
});

test('下游同步的日志和关联读取失败、拒绝、取消均中止整批，不得把缺失证据作为空日志', async () => {
  for (const op of ['CommunicationIntakeTriageStateLog', 'OpportunityStageLog', 'follow_links', 'OutreachThreadStateLog']) {
    const fixture = outcomeReadFixture(call => {
      if (call.op === op) return Response.json({ error: 'denied' }, { status: 403 });
    });
    await assert.rejects(fixture.run(), { status: 403 });
    assert.equal(fixture.calls(op).length, 1);
    assert.equal(fixture.calls('record_compute_outcome').length, 0);
  }
  for (const cause of [
    new DOMException('cancelled', 'AbortError'), new Error('business failure'),
    Object.assign(new Error('HTTP rejection'), { status: 429, code: 'ETIMEDOUT' }),
  ]) {
    const fixture = outcomeReadFixture(({ op }) => { if (op === 'list_compute_outcomes') throw cause; });
    await assert.rejects(fixture.run({ concurrency: 1 }), error => error === cause);
    assert.equal(fixture.calls('list_compute_outcomes').length, 1);
    assert.equal(fixture.calls('record_compute_outcome').length, 0);
  }
});

test('下游读取 HTTP 拒绝正文超时仍保留拒绝状态，残缺或错配的去重结果不允许写入', async () => {
  const denied = outcomeReadFixture(({ op }) => {
    if (op === 'list_compute_outcomes') {
      return { ok: false, status: 401, async text() { throw new DOMException('expired', 'TimeoutError'); } };
    }
  });
  await assert.rejects(denied.run({ concurrency: 1 }), { status: 401 });
  assert.equal(denied.calls('list_compute_outcomes').length, 1);
  assert.equal(denied.calls('record_compute_outcome').length, 0);
  for (const malformed of [{}, { invocationId: 'wrong', outcomeLabel: null, linkedObjectId: null }]) {
    const fixture = outcomeReadFixture(({ op, body }) => {
      if (op === 'list_compute_outcomes') return Response.json({ items: [{ invocationId: body.invocationId, ...malformed }] });
    });
    await assert.rejects(fixture.run({ concurrency: 1 }), /响应无效/);
    assert.equal(fixture.calls('list_compute_outcomes').length, 1);
    assert.equal(fixture.calls('record_compute_outcome').length, 0);
  }
});

test('下游读取单页最多重试一次，全批共享两次重试预算，用尽后零写入', async () => {
  const repeated = outcomeReadFixture(({ op }) => {
    if (op === 'CommunicationIntakeTriageStateLog') throw new DOMException('expired', 'TimeoutError');
  });
  await assert.rejects(repeated.run(), { name: 'TimeoutError' });
  assert.equal(repeated.calls('CommunicationIntakeTriageStateLog').length, 2);
  assert.equal(repeated.calls('record_compute_outcome').length, 0);
  const seen = new Set();
  const run = outcomeReadFixture(({ op }) => {
    if (!seen.has(op)) {
      seen.add(op);
      throw Object.assign(new Error('unavailable'), { code: 'EAI_AGAIN' });
    }
  });
  await assert.rejects(run.run({ concurrency: 1 }), { code: 'EAI_AGAIN' });
  assert.deepEqual(['CommunicationIntake', 'Opportunity', 'list_compute_outcomes'].map(op => run.calls(op).length), [2, 2, 1]);
  assert.equal(run.calls('record_compute_outcome').length, 0);
});

test('下游读取响应损坏、业务失败或分页未完成时不重试，不得写入', async () => {
  for (const response of [
    () => new Response('not-json'), () => Response.json({ ok: false, error: 'rejected', items: [] }),
    () => Response.json({ items: [], truncated: true }),
    () => Response.json({ items: [outcomeLog('OpportunityStageLog', 'opp', 'qualified')], cursor: 'loop' }),
  ]) {
    const fixture = outcomeReadFixture(({ op }) => { if (op === 'OpportunityStageLog') return response(); });
    await assert.rejects(fixture.run());
    assert.ok(fixture.calls('OpportunityStageLog').length <= 2);
    assert.equal(fixture.calls('record_compute_outcome').length, 0);
  }
});

test('下游日志归属、状态或时间无效时整批停写，禁止用 recordedAt 或 updatedAt 补推', async () => {
  for (const [type, id, state] of [
    ['CommunicationIntakeTriageStateLog', 'ci', 'signal_submitted'],
    ['OpportunityStageLog', 'opp', 'qualified'],
    ['OutreachThreadStateLog', 'th', 'replied'],
  ]) {
    for (const [part, key, value] of [
      ['ref', 'type', 'OtherLog'], ['ref', 'id', ''], ['ref', 'id', '  '], ['ref', 'id', undefined],
      ['properties', 'processId', 'other'], ['properties', 'processId', null], ['properties', 'processId', undefined],
      ['properties', 'newState', undefined], ['properties', 'newState', 1], ['properties', 'newState', '  '],
      ['properties', 'timestamp', null], ['properties', 'timestamp', undefined], ['properties', 'timestamp', 'bad'],
      ['properties', 'timestamp', '2026-11-01'], ['properties', 'timestamp', '2026-11-31T02:00:00Z'],
    ]) {
      const row = outcomeLog(type, id, state);
      row[part][key] = value;
      const fixture = outcomeReadFixture(({ op }) => {
        if (op === type) return Response.json({ items: [row] });
      });
      await assert.rejects(fixture.run(), /响应无效/, `${type} ${part}.${key}=${value}`);
      assert.equal(fixture.calls(type).length, 1);
      assert.equal(fixture.calls('record_compute_outcome').length, 0);
    }
  }
});

test('下游完整空页才允许回退，原生 null 状态不产生归因，带时区的时间按真实时点核对', async () => {
  const fixture = outcomeReadFixture(({ op }) => {
    if (op === 'OpportunityStageLog') return Response.json({ items: [outcomeLog(op, 'opp', null)] });
    if (op === 'OutreachThreadStateLog') {
      return Response.json({ items: [outcomeLog(op, 'th', 'replied', '2026-11-01T09:12:13.123456+08:00')] });
    }
  });
  const { payloads } = await fixture.run({ dryRun: true });
  assert.deepEqual(payloads.map(p => [p.outcomeLabel, p.observedAt]), [
    ['sales_signal_submitted', '2026-11-01T02:00:00.000Z'],
    ['outreach_replied', '2026-11-01T01:12:13.123Z'],
  ]);
});

test('下游默认并发为二，关联读取与阶段日志共用同一上限', async () => {
  const fixture = outcomeReadFixture(({ op }) => {
    if (op !== 'Opportunity') return;
    return Response.json({ items: [1, 2, 3].map(n => ({
      ref: { type: 'Opportunity', id: 'opp-' + n },
      properties: { lastMlComputeInvocationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb' + n },
    })) });
  });
  await fixture.run({ dryRun: true });
  assert.equal(fixture.calls('list_compute_outcomes').length, 4);
  assert.equal(fixture.calls('follow_links').length, 3);
  assert.equal(fixture.peak(), 2);
  assert.equal(fixture.calls('record_compute_outcome').length, 0);
});

test('下游只读验证限制实际请求并发，写入超时保留失败且不重发', async () => {
  const fixture = outcomeReadFixture(({ op }) => {
    if (op === 'record_compute_outcome') throw new DOMException('write timed out', 'TimeoutError');
  });
  const check = await fixture.run({ dryRun: true, concurrency: 1 });
  assert.equal(check.pendingCount, 3);
  assert.equal(check.recordedCount, 0);
  assert.equal(fixture.calls('record_compute_outcome').length, 0);
  assert.equal(fixture.peak(), 1);
  const result = await fixture.run();
  assert.equal(result.ok, false);
  assert.equal(result.failedCount, 3);
  assert.equal(fixture.calls('record_compute_outcome').length, 3);
  assert.equal(fixture.peak(), 2);
});

test('[P1-3] Outcome reconciler gates strictly on post-scoring timestamps, skips keep_decision_pending, and uses per-invocation dedupe past 500 rows', async () => {
  const invPre = '88888888-8888-4888-8888-888888888888';
  const invKeep = '99999999-9999-4999-8999-999999999999';
  const invOppPre = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  // 1. Pre-scoring states & keep_decision_pending MUST be skipped
  const skipped = derivePendingOutcomePayloads({
    intakes: [
      {
        ref: { type: 'CommunicationIntake', id: 'ci-already-submitted' },
        properties: {
          lastMlComputeInvocationId: invPre,
          mlScoredAt: '2026-12-08T12:00:00.000Z',
          updatedAt: '2026-12-08T12:00:00.000Z', // updatedAt === mlScoredAt from scoring itself
          triageState: 'signal_submitted',
        },
      },
      {
        ref: { type: 'CommunicationIntake', id: 'ci-keep-pending' },
        properties: {
          lastMlComputeInvocationId: invKeep,
          mlScoredAt: '2026-12-08T09:00:00.000Z',
          updatedAt: '2026-12-08T10:00:00.000Z',
          aipConsultationStatus: 'approved',
          aipRecommendedDisposition: 'keep_decision_pending',
        },
      },
    ],
    opportunities: [
      {
        ref: { type: 'Opportunity', id: 'opp-already-qualified' },
        properties: {
          lastMlComputeInvocationId: invOppPre,
          mlScoredAt: '2026-12-08T12:00:00.000Z',
          updatedAt: '2026-12-08T12:00:00.000Z',
          stage: 'qualified',
        },
      },
    ],
    intakeTriageLogsById: new Map([
      ['ci-already-submitted', [{ properties: { newState: 'signal_submitted', timestamp: '2026-12-08T08:00:00.000Z' } }]],
    ]),
    opportunityStageLogsById: new Map([
      ['opp-already-qualified', [{ properties: { newState: 'qualified', timestamp: '2026-12-07T08:00:00.000Z' } }]],
    ]),
    existingOutcomes: [],
  });
  assert.equal(skipped.length, 0, 'Pre-scoring states and keep_decision_pending must NOT be attributed as outcomes');

  // 2. Per-invocation dedupe in syncDownstreamOutcomes works even when >500 global outcomes exist
  const listCalls = [];
  const mockFetcher = async (url, init) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(init.body || '{}');
    const jsonRes = data => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });

    if (path === '/ontology/query') {
      const q = body.query || {};
      if (q.type === 'CommunicationIntake') {
        return jsonRes({
          items: [{
            ref: { type: 'CommunicationIntake', id: 'ci-old-inv' },
            properties: {
              lastMlComputeInvocationId: invPre,
              mlScoredAt: '2026-11-01T00:00:00.000Z',
              updatedAt: '2026-11-01T02:00:00.000Z',
              triageState: 'signal_submitted',
            },
          }],
        });
      }
      if (q.type === 'CommunicationIntakeTriageStateLog') {
        return jsonRes({ items: [outcomeLog(q.type, 'ci-old-inv', 'signal_submitted', '2026-11-01T02:00:00.000Z')] });
      }
      return jsonRes({ items: [] });
    }
    if (path === '/ontology/services/list_compute_outcomes') {
      listCalls.push(body);
      if (body.invocationId === invPre) {
        return jsonRes({
          items: [{ id: 'existing-old-outcome', invocationId: invPre, outcomeLabel: 'sales_signal_submitted', linkedObjectId: 'ci-old-inv' }],
        });
      }
      // Simulate >500 paginated global outcomes for listAllComputeOutcomes
      if (!body.untilObservedAt) {
        const page1 = Array.from({ length: 500 }, (_, i) => ({
          id: `out-p1-${i}`,
          observedAt: new Date(Date.parse('2026-12-08T10:00:00Z') - i * 1000).toISOString(),
        }));
        return jsonRes({ items: page1 });
      }
      return jsonRes({
        items: [{ id: 'out-p2-0', observedAt: '2026-12-01T00:00:00.000Z' }],
      });
    }
    return jsonRes({ items: [] });
  };

  const synced = await syncDownstreamOutcomes({
    gatewayUrl: 'http://127.0.0.1:4780',
    token: 'unit-test-token-1234567890',
    fetcher: mockFetcher,
  });
  assert.equal(synced.pendingCount, 0, 'Per-invocation lookup must find historical outcome even beyond 500 global rows');
  assert.ok(listCalls.some(c => c.invocationId === invPre), 'syncDownstreamOutcomes must filter list_compute_outcomes by invocationId');

  const allPaginated = await listAllComputeOutcomes('http://127.0.0.1:4780', {
    token: 'unit-test-token-1234567890',
    fetcher: mockFetcher,
  });
  assert.equal(allPaginated.length, 501, 'listAllComputeOutcomes must paginate cleanly beyond 500 rows');
});

test('[P2-1..P2-6] Regression guards for split bound, ontology dependencies, digest mismatch fail-closed, distinct effect names, missing-peer parity, and weighted Hessian', async () => {
  // P2-1: splitGroupedChronological with all-positive earliest groups must terminate with non-empty splits
  const trickyRecords = [
    { id: 'r1', peerGroupKey: 'g1', occurredAt: '2026-11-01T00:00:00Z', label: 1 },
    { id: 'r2', peerGroupKey: 'g2', occurredAt: '2026-11-02T00:00:00Z', label: 1 },
    { id: 'r3', peerGroupKey: 'g3', occurredAt: '2026-11-03T00:00:00Z', label: 0 },
    { id: 'r4', peerGroupKey: 'g4', occurredAt: '2026-11-04T00:00:00Z', label: 1 },
    { id: 'r5', peerGroupKey: 'g5', occurredAt: '2026-11-05T00:00:00Z', label: 0 },
  ];
  const trickySplit = splitGroupedChronological(trickyRecords);
  assert.ok(trickySplit.trainIndices.length > 0 && trickySplit.valIndices.length > 0 && trickySplit.holdoutIndices.length > 0);
  assert.equal(trickySplit.audit.trainHoldoutOverlapCount, 0);

  // P2-2: Ontology dependencies include OutreachThreadStateLog and CommunicationIntake
  const engineDir = resolveDefaultFoundryEngineDir();
  const { bundle } = await compileMdnCompanyOntology(engineDir);
  const fnByName = new Map(bundle.document.functionTypes.map(f => [f.apiName, f]));
  assert.ok(fnByName.get('ScoreOpportunityPriority').dependencies.objectTypes.includes('OutreachThreadStateLog'));
  assert.ok(fnByName.get('RecordOpportunityPriorityScore').dependencies.objectTypes.includes('OutreachThreadStateLog'));
  assert.ok(fnByName.get('SubmitCrmSalesSignal').dependencies.objectTypes.includes('CommunicationIntake'));

  // P2-3: Fail closed when Foundry bound modelArtifactDigest disagrees with server response artifactDigest
  const reg = impl.register();
  const scoreIntakeFn = reg.handlers.get('ScoreCommunicationIntakePriority');
  const stubGraph = {
    async read() { return { ref: { type: 'CommunicationIntake', id: 'ci-d' }, properties: { channel: 'feishu_im', relationshipClass: 'lead', sellerSide: true } }; },
    async follow() { return []; },
    async queryAll() { return []; },
  };
  await assert.rejects(
    () => scoreIntakeFn({ intake: { type: 'CommunicationIntake', id: 'ci-d' } }, {
      objects: stubGraph,
      compute: {
        async invoke() {
          return {
            id: '12345678-1234-4234-8234-1234567890ab',
            status: 'succeeded',
            modelArtifactDigest: 'a'.repeat(64),
            result: {
              artifactDigest: 'b'.repeat(64),
              calibratedProbability: 0.5,
              priorityScore: 50,
              recommendedTriageLane: 'monitor_low_priority',
              topAttributions: [],
            },
          };
        },
      },
    }),
    /artifactDigest mismatch/i,
  );

  // P2-4 & P2-5: TriageCommunicationIntake Case B enqueues BOTH outreach_replied & sales_signal_submitted with distinct effect names
  const triageFn = reg.handlers.get('TriageCommunicationIntake');
  const invIntakeId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const invOppId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const triageEffects = [];
  const store = new Map([
    ['CommunicationIntake:ci-case-b', {
      ref: { type: 'CommunicationIntake', id: 'ci-case-b' },
      revision: 1,
      properties: {
        id: 'ci-case-b',
        name: 'Enterprise Pilot Inquiry',
        channel: 'feishu_im',
        triageState: 'ingested',
        relationshipClass: 'lead',
        sellerSide: true,
        actionableSales: true,
        confidence: 92,
        projectKey: 'proj-pilot',
        peerLabel: 'Prospect',
        peerFingerprint: 'fp-case-b',
        topicSummary: '需要企业级 AI 研发试点报价与方案',
        direction: 'bidirectional',
        threadRef: 'feishu:case-b-thread',
        lastOutboundAt: '2026-12-08T08:00:00Z',
        lastInboundAt: '2026-12-08T09:00:00Z',
        sourceId: 'src-case-b',
        occurredAt: '2026-12-08T09:00:00Z',
        lastMlComputeInvocationId: invIntakeId,
        mlCalibratedProbability: 0.85,
        mlPriorityScore: 85,
      },
    }],
    ['Person:person-owner', { ref: { type: 'Person', id: 'person-owner' }, revision: 1, properties: { id: 'person-owner', name: 'Owner' } }],
    ['Organization:org-b', { ref: { type: 'Organization', id: 'org-b' }, revision: 1, properties: { id: 'org-b', name: 'Org B', orgRole: 'prospect', customerStatus: 'contacted' } }],
    ['Opportunity:opp-b', { ref: { type: 'Opportunity', id: 'opp-b' }, revision: 1, properties: { id: 'opp-b', name: 'Opp B', stage: 'lead', lastMlComputeInvocationId: invOppId, mlEngagementProb: 0.6, mlPriorityScore: 60 } }],
  ]);
  const fMap = new Map([
    ['CommunicationIntake:ci-case-b:ownerPerson', [store.get('Person:person-owner')]],
    ['CommunicationIntake:ci-case-b:matchedOrganization', [store.get('Organization:org-b')]],
    ['CommunicationIntake:ci-case-b:matchedOpportunity', [store.get('Opportunity:opp-b')]],
    ['CommunicationIntake:ci-case-b:emittedEvidence', []],
  ]);
  const triageGraph = {
    async read(r) {
      const row = store.get(`${r.type}:${r.id}`);
      if (!row) throw new Error(`Missing ${r.type}:${r.id}`);
      return row;
    },
    async follow(r, nav) { return fMap.get(`${r.type}:${r.id}:${nav}`) ?? []; },
    async queryAll({ type, where }) {
      return [...store.values()].filter(v => v.ref.type === type && (!where?.id || v.ref.id === where.id));
    },
    async create(r, props) { store.set(`${r.type}:${r.id}`, { ref: r, revision: 1, properties: props }); },
    async edit(r, _rev, patch) { const e = store.get(`${r.type}:${r.id}`); e.properties = { ...e.properties, ...patch }; e.revision += 1; },
    async link() {},
    async linkBatch() {},
  };
  await triageFn({ intake: { type: 'CommunicationIntake', id: 'ci-case-b' } }, {
    principal: { owner: 'operator', clientId: 'operator' },
    directAction: true,
    deferEffect(eff) { triageEffects.push(eff); },
    async edit(subj, fn) { await fn(triageGraph); return subj; },
  });
  const effectNames = triageEffects.map(e => e.name);
  assert.equal(new Set(effectNames).size, effectNames.length, 'Distinct outcome labels must produce distinct effect names');
  assert.ok(triageEffects.some(e => e.payload.outcomeLabel === 'sales_signal_submitted' && e.payload.invocationId === invIntakeId));
  assert.ok(triageEffects.some(e => e.payload.outcomeLabel === 'outreach_replied' && e.payload.invocationId === invOppId));

  // P2-5: Missing peerFingerprint rows are NEVER pooled in computePointInTimePeerHistory
  const missingPeerHist = computePointInTimePeerHistory([
    { id: 'm1', peerGroupKey: null, occurredAt: '2026-12-01T10:00:00Z', sellerSide: true },
    { id: 'm2', peerGroupKey: null, occurredAt: '2026-12-02T10:00:00Z', sellerSide: true },
    { id: 'm3', peerGroupKey: '', occurredAt: '2026-12-03T10:00:00Z', sellerSide: false },
  ]);
  for (const h of missingPeerHist) {
    assert.equal(h.priorPeerMessageCount, 0, 'Missing peerFingerprint rows must NOT be pooled together');
  }

  // P2-6: Weighted logistic regression Fisher Hessian scales consistently with sampleWeights
  const wX = [{ x: 1 }, { x: 0.8 }, { x: -0.9 }, { x: -1.1 }];
  const wY = [1, 1, 0, 0];
  const m1 = fitLogisticRegressionL2(wX, wY, { l2: 0.2, sampleWeights: [1, 1, 1, 1], computeFullCovariance: true });
  const m2 = fitLogisticRegressionL2(wX, wY, { l2: 0.2, sampleWeights: [2, 2, 2, 2], computeFullCovariance: true });
  const ratio = m1.diagVariance.x / m2.diagVariance.x;
  assert.ok(Math.abs(ratio - 2.0) < 0.05, `Expected 2x sampleWeights to halve Hessian variance (ratio=${ratio})`);
});
