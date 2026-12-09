import assert from 'node:assert/strict';
import http from 'node:http';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertNoSensitiveLeakage,
  pseudonymizePeer,
  sanitizeText,
  sanitizeValue,
  scanFilesForLeakage,
  scanSensitiveLeakage,
} from '../evolve/pii-guard.mjs';
import {
  INTAKE_STRATA_PRIORITY,
  OUTREACH_STRATA_PRIORITY,
  assertZeroPeerOverlap,
  selectBalancedEvalSubset,
  splitRecordsByPeerFingerprint,
} from '../evolve/splitter.mjs';
import {
  countWechatSentences,
  evaluateRunCaseOutputs,
  extractJsonPayload,
  validateIntakeConsultation,
  validateOutreachFollowUp,
} from '../evolve/rubrics.mjs';
import {
  PHASE2_BASELINE_SYSTEM_PROMPT,
} from '../evolve/prompts.mjs';
import {
  classifyIntakeStratum,
  classifyOutreachStratum,
  compileIntakeEvalCase,
  compileOutreachEvalCase,
  createReadOnlyFoundryClient,
  inferDispatchForChannel,
} from '../evolve/dataset-builder.mjs';
import {
  assertLoopbackHttpUrl,
  assertUuidPathParam,
  createEvolveClient,
} from '../evolve/evolve-client.mjs';
import {
  PINNED_PRODUCTION_WORKFLOWS,
  verifyEvolveJobReadback,
} from '../evolve/verify-readback.mjs';
import { parseCliArgs } from '../evolve/run-crm-evolve.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVOLVE_DIR = join(HERE, '..', 'evolve');

// ---------------------------------------------------------------------------
// 1. Zero-Leakage peerFingerprint Splitter & Normalization Tests (P2-4)
// ---------------------------------------------------------------------------

test('splitRecordsByPeerFingerprint guarantees 0 peerFingerprint overlap across multi-class peers and is deterministic', () => {
  const records = [];
  const peerSpecs = [
    { peer: 'fp-alpha', strata: ['signal_submitted', 'archived_noise', 'decision_escalated'] },
    { peer: 'fp-beta', strata: ['signal_submitted', 'archived_noise'] },
    { peer: 'fp-gamma', strata: ['signal_submitted'] },
    { peer: 'fp-delta', strata: ['signal_submitted', 'decision_escalated'] },
    { peer: 'fp-epsilon', strata: ['adjudicated_noise', 'archived_noise'] },
    { peer: 'fp-zeta', strata: ['adjudicated_noise'] },
    { peer: 'fp-eta', strata: ['adjudicated_noise', 'archived_noise'] },
    { peer: 'fp-theta', strata: ['decision_escalated', 'archived_noise'] },
    { peer: 'fp-iota', strata: ['decision_escalated'] },
    { peer: 'fp-kappa', strata: ['archived_noise', 'archived_noise'] },
    { peer: 'fp-lambda', strata: ['archived_noise'] },
    { peer: 'fp-mu', strata: ['archived_noise'] },
  ];
  let seq = 1;
  for (const spec of peerSpecs) {
    for (const stratum of spec.strata) {
      records.push({
        id: `rec-${seq++}`,
        peerKey: pseudonymizePeer(spec.peer),
        stratum,
      });
    }
  }

  const run1 = splitRecordsByPeerFingerprint(records, {
    holdoutRatio: 0.35,
    strataPriority: INTAKE_STRATA_PRIORITY,
  });
  const run2 = splitRecordsByPeerFingerprint(records, {
    holdoutRatio: 0.35,
    strataPriority: INTAKE_STRATA_PRIORITY,
  });

  assert.equal(run1.proof.zeroOverlapVerified, true);
  assert.equal(run1.proof.overlapPeerCount, 0);
  assert.equal(run1.proof.totalPeerCount, 12);
  assert.equal(run1.proof.totalRecordCount, records.length);
  assert.equal(run1.proof.splitDigest, run2.proof.splitDigest);
  assert.ok((run1.proof.trainClassCounts.signal_submitted ?? 0) >= 1);
  assert.ok((run1.proof.holdoutClassCounts.signal_submitted ?? 0) >= 1);
  assert.ok((run1.proof.trainClassCounts.adjudicated_noise ?? 0) >= 1);
  assert.ok((run1.proof.holdoutClassCounts.adjudicated_noise ?? 0) >= 1);

  const trainSub = selectBalancedEvalSubset(run1.train, {
    maxCases: 6,
    maxPerPeer: 1,
    quotaByStratum: { signal_submitted: 2, adjudicated_noise: 1, archived_noise: 2 },
    strataPriority: INTAKE_STRATA_PRIORITY,
  });
  const holdoutSub = selectBalancedEvalSubset(run1.holdout, {
    maxCases: 4,
    maxPerPeer: 1,
    quotaByStratum: { signal_submitted: 1, adjudicated_noise: 1, archived_noise: 1 },
    strataPriority: INTAKE_STRATA_PRIORITY,
  });
  const subProof = assertZeroPeerOverlap(trainSub, holdoutSub);
  assert.equal(subProof.overlapPeerCount, 0);
});

test('P2-4: pseudonymizePeer lowercases before hashing and fails closed on missing/empty peerFingerprint', () => {
  assert.equal(pseudonymizePeer('  Peer-Alpha-01 '), pseudonymizePeer('peer-alpha-01'));
  assert.throws(() => pseudonymizePeer(''), /Missing or empty peerFingerprint/);
  assert.throws(() => pseudonymizePeer('   '), /Missing or empty peerFingerprint/);
  assert.throws(() => pseudonymizePeer(null), /Missing or empty peerFingerprint/);
  assert.throws(() => pseudonymizePeer(undefined), /Missing or empty peerFingerprint/);
  assert.throws(
    () => assertZeroPeerOverlap([{ id: 't1', peerKey: 'peer_x' }], [{ id: 'h1', peerKey: 'peer_x' }]),
    /Data leakage detected/,
  );
  assert.throws(
    () => splitRecordsByPeerFingerprint([{ id: 'x1', stratum: 'archived_noise' }]),
    /missing canonical peerFingerprint/,
  );
});

// ---------------------------------------------------------------------------
// 2. PII & Secret Redaction Guard Tests (P2-1)
// ---------------------------------------------------------------------------

test('P2-1: pii-guard detects & redacts formatted CN mobiles, landlines, E.164 intl phones, emails, WeChat/Feishu IDs, and secrets without false-positiving on UUIDs/SHAs', () => {
  const fakeEmail = ['alice.demo', 'corp-sample.example'].join('@');
  const fakeMobPlain = ['138', '0013', '8000'].join('');
  const fakeMobDash = ['138', '1234', '5678'].join('-');
  const fakeMobSpace = ['139', '2222', '3333'].join(' ');
  const fakeMob86 = ['86', '136', '1111', '2222'].join('');
  const fakeLandline = ['010', '88886666'].join('-');
  const fakeIntlUs = ['+1', '415', '555', '2671'].join('-');
  const fakeIntlHk = ['+852', '9123', '4567'].join(' ');
  const fakeWx = ['wxid', 'demo987654'].join('_');
  const fakeFeishu = ['ou', '0123456789abcdef012345'].join('_');
  const fakeKey = ['sk', 'proj_0123456789abcdefghij'].join('-');
  const fakeBearer = [
    'Bearer',
    ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ0ZXN0In0', 'sig1234567890'].join('.'),
  ].join(' ');

  const rawPayload = {
    a: `email=${fakeEmail} mob=${fakeMobPlain} dash=${fakeMobDash} sp=${fakeMobSpace} cn86=${fakeMob86}`,
    b: `land=${fakeLandline} us=${fakeIntlUs} hk=${fakeIntlHk} wx=${fakeWx} fs=${fakeFeishu} k=${fakeKey} auth=${fakeBearer}`,
  };

  const findings = scanSensitiveLeakage(rawPayload);
  const kinds = new Set(findings.map((f) => f.kind));
  assert.ok(kinds.has('email'));
  assert.ok(kinds.has('cn_mobile'));
  assert.ok(kinds.has('cn_landline'));
  assert.ok(kinds.has('intl_phone'));
  assert.ok(kinds.has('wechat_id'));
  assert.ok(kinds.has('feishu_id'));
  assert.ok(kinds.has('api_secret'));
  assert.ok(kinds.has('bearer_token'));
  assert.throws(() => assertNoSensitiveLeakage(rawPayload, 'unit-test'), /Sensitive PII/);

  const cleaned = sanitizeValue(rawPayload);
  assert.equal(assertNoSensitiveLeakage(cleaned, 'cleaned-unit-test'), true);
  assert.ok(cleaned.a.includes('[EMAIL_REDACTED]'));
  assert.ok(cleaned.a.includes('[PHONE_REDACTED]'));
  assert.ok(cleaned.b.includes('[PHONE_REDACTED]'));
  assert.ok(cleaned.b.includes('[WECHAT_ID_REDACTED]'));
  assert.ok(cleaned.b.includes('[FEISHU_ID_REDACTED]'));
  assert.ok(cleaned.b.includes('[SECRET_REDACTED]'));
  assert.equal(sanitizeText('  multi   space  ', 20), 'multi space');

  // Verify safe technical identifiers (UUIDs, SHA-256 digests, ISO timestamps) do NOT false-positive
  const safeTech = {
    jobId: '0b61403e-6ed6-4e8d-b166-5de7dc1eff9f',
    digest: 'sha256:e9171440d8ba14eb25ad11915d824677573ce1e0ddfbfb143a0629c6bd69d6f4',
    timestamp: '2026-12-09T11:04:17Z',
    latency: '3706.92 ms (-66.97%)',
  };
  assert.deepEqual(scanSensitiveLeakage(safeTech), []);
});

test('Git-committed evolve harness files contain ZERO PII or secret patterns', () => {
  const findings = scanFilesForLeakage([EVOLVE_DIR, fileURLToPath(import.meta.url)]);
  assert.deepEqual(
    findings,
    [],
    `Unexpected PII/secret patterns found in committed files: ${JSON.stringify(findings)}`,
  );
});

// ---------------------------------------------------------------------------
// 3. Phase 1 Deterministic Rubric Tests (P2-3)
// ---------------------------------------------------------------------------

test('P2-3: validateIntakeConsultation checks schema bounds, zero missed sales, and rejects hallucinated org/opp across ALL dispositions', () => {
  const evalCase = {
    stratum: 'signal_submitted',
    expectedDisposition: 'submit_sales_signal',
    expectedOrganizationId: 'org-acme',
    expectedOpportunityId: 'opp-acme-pilot',
    organizations: [
      { id: 'org-acme', orgRole: 'prospect' },
      { id: 'org-vendor', orgRole: 'vendor_partner' },
    ],
    activeOpportunities: [
      { id: 'opp-acme-pilot', stage: 'proposal', organizationId: 'org-acme' },
      { id: 'opp-closed-lost', stage: 'lost', organizationId: 'org-acme' },
    ],
  };

  // Valid sales signal with realistic >320-char summary (real Ontology maxLength=8000, no artificial 320 cap)
  const longValidSummary = '客户明确询问企业级研发转型试点方案与报价，匹配潜客组织与活跃商机，建议派发商务信号。'.repeat(12);
  assert.ok(longValidSummary.length > 400);
  const good = validateIntakeConsultation(
    JSON.stringify({
      recommendedDisposition: 'submit_sales_signal',
      aipConfidence: 92,
      consultationSummary: longValidSummary,
      matchedOrganizationId: 'org-acme',
      matchedOpportunityId: 'opp-acme-pilot',
      proposedNextAction: '补充试点范围与预算区间后跟进报价',
    }),
    evalCase,
  );
  assert.equal(good.valid, true);
  assert.equal(good.score, 1.0);

  // Hallucinated org/opp under archive_noise MUST ALSO fail orgOppAccuracy (not only submit_sales_signal)
  const hallucinatedUnderNoise = validateIntakeConsultation(
    JSON.stringify({
      recommendedDisposition: 'archive_noise',
      aipConfidence: 90,
      consultationSummary: '属于系统验证码通知噪音，建议直接归档处理。',
      matchedOrganizationId: 'org-hallucinated-999',
      matchedOpportunityId: null,
    }),
    {
      stratum: 'archived_noise',
      expectedDisposition: 'archive_noise',
      organizations: evalCase.organizations,
      activeOpportunities: evalCase.activeOpportunities,
    },
  );
  assert.equal(hallucinatedUnderNoise.valid, false);
  assert.equal(hallucinatedUnderNoise.checks.orgOppAccuracy, false);
  assert.ok(hallucinatedUnderNoise.violations.some((v) => v.includes('hallucinated_organization_id')));

  // Missed sales signal -> hard violation
  const missed = validateIntakeConsultation(
    JSON.stringify({
      recommendedDisposition: 'archive_noise',
      aipConfidence: 80,
      consultationSummary: '误判为普通闲聊噪音，建议直接归档处理。',
      matchedOrganizationId: null,
      matchedOpportunityId: null,
    }),
    evalCase,
  );
  assert.equal(missed.valid, false);
  assert.equal(missed.checks.zeroMissedSalesSignal, false);

  // Markdown-fenced JSON parsing
  const fenced = extractJsonPayload(
    '```json\n{"recommendedDisposition":"archive_noise","aipConfidence":95,"consultationSummary":"属于内部通知与群发资讯噪音，无明确商业意图，建议直接归档。"}\n```',
  );
  assert.equal(fenced.ok, true);
});

// ---------------------------------------------------------------------------
// 4. Phase 2 Ontology Alignment & Rubric Tests (P1-1, P2-3)
// ---------------------------------------------------------------------------

test('P1-1 & P2-3: validateOutreachFollowUp enforces real ProposeOutreachFollowUp enums (send_follow_up, mail_draft), direct-WeChat feishu_task/task_create, body>=10, integer nextFollowUpDays[1..30], and English period sentences', () => {
  // Verify PHASE2_BASELINE_SYSTEM_PROMPT uses real Ontology enum values
  assert.ok(PHASE2_BASELINE_SYSTEM_PROMPT.includes('"send_follow_up"'));
  assert.ok(PHASE2_BASELINE_SYSTEM_PROMPT.includes('"mail_draft"'));
  assert.ok(!PHASE2_BASELINE_SYSTEM_PROMPT.includes('"strategyAction":"nudge"'));

  // 1. Valid send_follow_up + mail_draft (real Ontology schema!)
  const validMailDraft = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'send_follow_up',
      cadenceStage: 'd3_nudge',
      dispatchConnector: 'feishu_mail',
      dispatchOperation: 'mail_draft',
      nextFollowUpDays: 5,
      followUpStrategySummary: '客户邮件线程沉默超过 3 天，按 D+3 策略暂存温和的中文邮件跟进草稿供审阅。'.repeat(10),
      draftSubject: '关于 AI 研发体系试点方案的进展确认',
      draftBody: '上次发送的方案资料不知是否方便翻阅，如有任何问题或关注点欢迎直接回复邮件交流。',
    }),
    { recommendedChannel: 'feishu_mail', preferredReplyLanguage: 'zh' },
  );
  assert.equal(validMailDraft.valid, true);

  // 2. Reject invented strategyAction values ("nudge", "value_add")
  for (const invented of ['nudge', 'value_add']) {
    const res = validateOutreachFollowUp(
      JSON.stringify({
        strategyAction: invented,
        cadenceStage: 'd3_nudge',
        dispatchConnector: 'feishu_mail',
        dispatchOperation: 'mail_send',
        nextFollowUpDays: 5,
        followUpStrategySummary: '客户邮件线程沉默超过 3 天，按 D+3 策略暂存中文跟进邮件草稿。',
        draftSubject: '跟进确认',
        draftBody: '上次发送的方案资料不知是否方便查阅，欢迎直接回复邮件沟通。',
      }),
      { recommendedChannel: 'feishu_mail', preferredReplyLanguage: 'zh' },
    );
    assert.equal(res.valid, false, `Invented strategyAction '${invented}' MUST be rejected`);
    assert.equal(res.checks.validStateAndCadence, false);
  }

  // 3. Direct WeChat channel MUST enforce feishu_task / task_create (reject feishu_im / im_send)
  const badDirectWechat = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'send_follow_up',
      cadenceStage: 'd3_nudge',
      dispatchConnector: 'feishu_im',
      dispatchOperation: 'im_send',
      nextFollowUpDays: 5,
      followUpStrategySummary: '微信渠道沉默线程需暂存提醒任务由人工发送。',
      draftSubject: '微信跟进提醒',
      draftBody: '上次聊的方案看完了吗？有想法直接回我。',
    }),
    { recommendedChannel: 'wechat', preferredReplyLanguage: 'zh' },
  );
  assert.equal(badDirectWechat.valid, false);
  assert.equal(badDirectWechat.checks.wechatColloquialCompliance, false);

  const okDirectWechat = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'send_follow_up',
      cadenceStage: 'd3_nudge',
      dispatchConnector: 'feishu_task',
      dispatchOperation: 'task_create',
      nextFollowUpDays: 5,
      followUpStrategySummary: '微信渠道沉默线程通过飞书任务暂存人工口语化微信跟进文案。',
      draftSubject: '微信跟进提醒：示例客户',
      draftBody: '上次发的 proposal.pdf 看完了吗？有想法直接回我。',
    }),
    { recommendedChannel: 'wechat', preferredReplyLanguage: 'zh' },
  );
  assert.equal(okDirectWechat.valid, true);

  // 4. WeChat D+1 colloquial constraints: reject formal phrases & >2 English/Chinese sentences
  assert.equal(countWechatSentences('Sent deck.pdf (v0.5.1). Did you get it?'), 2);
  assert.equal(countWechatSentences('Sent the PDF. Did you get it? Let me know.'), 3);

  const tooManyEnSentences = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'switch_channel',
      cadenceStage: 'd1_receipt_check',
      dispatchConnector: 'feishu_task',
      dispatchOperation: 'task_create',
      nextFollowUpDays: 2,
      followUpStrategySummary: '提案邮件发往个人邮箱满 1 天且联系人有微信，暂存微信查收确认任务。',
      draftSubject: '【微信查收确认】示例客户：方案',
      draftBody: 'Sent the PDF yesterday. Did you receive it. Ping me anytime.',
    }),
    { recommendedChannel: 'wechat_manual_task', preferredReplyLanguage: 'zh' },
  );
  assert.equal(tooManyEnSentences.valid, false);
  assert.ok(tooManyEnSentences.violations.some((v) => v.includes('sentence_limit_exceeded')));

  // 5. Reject draftBody < 10 chars & non-integer / out-of-range nextFollowUpDays
  const shortBodyBadDays = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'send_follow_up',
      cadenceStage: 'd3_nudge',
      dispatchConnector: 'feishu_mail',
      dispatchOperation: 'mail_send',
      nextFollowUpDays: 45,
      followUpStrategySummary: '沉默超过 3 天，按 D+3 策略跟进。',
      draftSubject: 'Follow up',
      draftBody: 'Hi there!',
    }),
    { recommendedChannel: 'feishu_mail', preferredReplyLanguage: 'en' },
  );
  assert.equal(shortBodyBadDays.valid, false);
  assert.ok(shortBodyBadDays.violations.some((v) => v.includes('invalid_draftBody_len')));
  assert.ok(shortBodyBadDays.violations.some((v) => v.includes('invalid_nextFollowUpDays')));

  // 6. English preferredReplyLanguage zero-CJK + zero phone-call check
  const cjkLeakInEn = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'send_follow_up',
      cadenceStage: 'd3_nudge',
      dispatchConnector: 'feishu_mail',
      dispatchOperation: 'mail_send',
      nextFollowUpDays: 5,
      followUpStrategySummary: '英文线程按 D+3 节奏跟进。',
      draftSubject: 'Follow up（跟进）',
      draftBody: 'Hi Alex, just checking in on our AI engineering proposal over email.',
    }),
    { recommendedChannel: 'feishu_mail', preferredReplyLanguage: 'en' },
  );
  assert.equal(cjkLeakInEn.valid, false);
  assert.equal(cjkLeakInEn.checks.languageCompliance, false);

  const phonePush = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'send_follow_up',
      cadenceStage: 'd3_nudge',
      dispatchConnector: 'feishu_mail',
      dispatchOperation: 'mail_send',
      nextFollowUpDays: 5,
      followUpStrategySummary: '英文线程按 D+3 节奏跟进。',
      draftSubject: 'Following up on our proposal',
      draftBody: 'Hi Alex, would you like to jump on a call or do a quick call this week?',
    }),
    { recommendedChannel: 'feishu_mail', preferredReplyLanguage: 'en' },
  );
  assert.equal(phonePush.valid, false);
  assert.equal(phonePush.checks.asyncNoPhoneCallCompliance, false);
});

// ---------------------------------------------------------------------------
// 5. Zero Post-Hoc Label / Adjudication Leakage & Channel Inference (P1-2, P2-2)
// ---------------------------------------------------------------------------

test('P1-2: compileIntakeEvalCase strips ALL post-hoc fields (proposedNextAction, escalatedDecision.status, adjudicated org/opp links) and uses opaque non-leaky case tags', () => {
  assert.equal(classifyIntakeStratum({ triageState: 'signal_submitted' }), 'signal_submitted');

  const adjudicatedRecord = {
    id: 'intake-adj-001',
    peerKey: pseudonymizePeer('peer-raw-adj'),
    stratum: 'approved_sales',
    properties: {
      name: '客户询问试点报价',
      channel: 'wechat',
      relationshipClass: 'lead',
      sellerSide: true,
      actionableSales: false,
      triageState: 'decision_escalated',
      triageReason: '已人工升级会诊',
      aipConsultationStatus: 'approved',
      aipRecommendedDisposition: 'submit_sales_signal',
      proposedNextAction: 'LEAKY_POST_HOC_NEXT_ACTION_SHOULD_NOT_APPEAR',
      topicSummary: '客户表达明确的 AI 研发转型试点采购需求。',
      // Absent at ingest: matchedOrganizationId is null on record.properties
    },
  };

  // Post-hoc graph links populated ONLY after adjudication
  const contextWithPostHocLinks = {
    intake: {
      matchedOrganizationId: 'org-posthoc-1',
      matchedOpportunityId: 'opp-posthoc-1',
      proposedNextAction: 'LEAKY_POST_HOC_NEXT_ACTION_SHOULD_NOT_APPEAR',
    },
    escalatedDecision: {
      status: 'decided',
      question: '请确认是否归属新商机？',
    },
    organizations: [
      { id: 'org-posthoc-1', name: '示例潜客科技', orgRole: 'prospect' },
      { id: 'org-other-2', name: '对比客户公司', orgRole: 'client' },
    ],
    activeOpportunities: [
      { id: 'opp-posthoc-1', name: '示例试点商机', stage: 'proposal', organizationId: 'org-posthoc-1' },
    ],
  };

  const { evalCase } = compileIntakeEvalCase(
    adjudicatedRecord,
    contextWithPostHocLinks,
    'train',
    0,
  );

  // Opaque tag MUST NOT contain ground-truth stratum or split names
  assert.match(evalCase.input.tag, /^case-[0-9a-f]{12}$/);
  const serializedInput = JSON.stringify(evalCase.input);
  const serializedContext = JSON.stringify(evalCase.input.rendered_context_packet);

  assert.ok(!serializedContext.includes('proposedNextAction'));
  for (const forbidden of [
    'proposedNextActionHint',
    'LEAKY_POST_HOC_NEXT_ACTION',
    'triageState',
    'triageReason',
    'aipConsultationStatus',
    'aipRecommendedDisposition',
    '"decided"',
    'approved_sales',
    'signal_submitted',
    'adjudicated_noise',
    'archived_noise',
    'decision_escalated',
    'train',
    'holdout',
  ]) {
    assert.ok(
      !serializedInput.includes(forbidden),
      `Leaky token '${forbidden}' MUST NOT appear anywhere inside evalCase.input`,
    );
  }

  // Adjudicated post-hoc org/opp links MUST NOT appear in intake hints or prompt
  assert.equal(evalCase.input.rendered_context_packet.intake.preTriageOrganizationId, undefined);
  assert.equal(evalCase.input.rendered_context_packet.intake.preTriageOpportunityId, undefined);
  assert.equal(evalCase.input.rendered_context_packet.escalatedDecision, null);
  assert.ok(!evalCase.input.prompt.includes('org-posthoc-1'));
});

test('P2-2: inferDispatchForChannel & compileOutreachEvalCase infer connector from actual channel (gmail->gws_gmail) and allow channel switch/dormant when silentDays>=14', () => {
  assert.deepEqual(inferDispatchForChannel('gmail', 'gmail'), {
    connector: 'gws_gmail',
    operation: 'mail_send',
  });
  assert.deepEqual(inferDispatchForChannel('wechat', 'wechat'), {
    connector: 'feishu_task',
    operation: 'task_create',
  });

  // English Gmail thread with silentDays=5 -> expects gws_gmail (NOT hardcoded feishu_mail!)
  const gmailEnMeta = classifyOutreachStratum(
    { channel: 'gmail', subject: 'AI Delivery Proposal', lastMessageSummary: 'Sent note', replyState: 'follow_up_due' },
    { thread: { preferredReplyLanguage: 'en', silentDays: 5 }, crossChannelHint: {} },
    { hasWechatPerson: false, hasPersonalEmailPerson: false },
  );
  const { evalCase: gmailEnCase } = compileOutreachEvalCase(
    {
      id: 'thread-gmail-en',
      peerKey: pseudonymizePeer('peer-gmail-en'),
      stratum: gmailEnMeta.stratum,
      properties: { channel: 'gmail', subject: 'AI Delivery Proposal', lastMessageSummary: 'Sent note' },
      outreachMeta: gmailEnMeta,
    },
    { organization: { id: 'org-1', name: 'Acme Labs', orgRole: 'prospect' } },
    'train',
    0,
  );
  assert.match(gmailEnCase.input.tag, /^case-[0-9a-f]{12}$/);
  assert.ok(gmailEnCase.expected.contains.includes('"gws_gmail"'));
  assert.ok(!gmailEnCase.expected.contains.includes('"feishu_mail"'));
  assert.ok(gmailEnCase.expected.not_contains.includes('"nudge"'));
  assert.ok(gmailEnCase.expected.not_contains.includes('"value_add"'));

  // Thread with silentDays=14 MUST NOT force original channel connector (allows d14_channel_switch / dormant)
  const silent14Meta = classifyOutreachStratum(
    { channel: 'feishu_mail', subject: '提案跟进', lastMessageSummary: '两周前已发', replyState: 'follow_up_due' },
    { thread: { preferredReplyLanguage: 'zh', silentDays: 14 }, crossChannelHint: {} },
    { hasWechatPerson: false, hasPersonalEmailPerson: false },
  );
  const { evalCase: silent14Case } = compileOutreachEvalCase(
    {
      id: 'thread-silent-14',
      peerKey: pseudonymizePeer('peer-s14'),
      stratum: silent14Meta.stratum,
      properties: { channel: 'feishu_mail', subject: '提案跟进', lastMessageSummary: '两周前已发' },
      outreachMeta: silent14Meta,
    },
    {},
    'holdout',
    0,
  );
  assert.ok(!silent14Case.expected.contains.includes('"feishu_mail"'));
  assert.ok(OUTREACH_STRATA_PRIORITY.includes(silent14Meta.stratum));
});

// ---------------------------------------------------------------------------
// 6. SSRF / Loopback URL Guard, Path Param Validation & CLI Validation (P1-4, P2-4)
// ---------------------------------------------------------------------------

test('P1-4 & P2-4: assertLoopbackHttpUrl, assertUuidPathParam, clients, and parseCliArgs fail closed on invalid/unsafe inputs', () => {
  assert.equal(assertLoopbackHttpUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787');
  assert.equal(assertLoopbackHttpUrl('http://localhost:4780'), 'http://localhost:4780');
  assert.equal(assertLoopbackHttpUrl('http://[::1]:8787'), 'http://[::1]:8787');

  for (const badUrl of [
    'https://127.0.0.1:8787',
    'http://evil.example.com:8787',
    'http://10.0.0.1:8787',
    'http://user:pass@127.0.0.1:8787',
    'file:///etc/passwd',
    'not-a-url',
  ]) {
    assert.throws(() => assertLoopbackHttpUrl(badUrl, 'testUrl'));
  }

  // Clients refuse non-loopback URLs before attaching credentials
  assert.throws(
    () =>
      createEvolveClient({
        baseUrl: 'http://attacker.example:8787',
        token: 'local-unit-test-token-value',
        tenantId: '00000000-0000-4000-8000-000000000001',
      }),
    /non-loopback/,
  );
  assert.throws(
    () =>
      createReadOnlyFoundryClient({
        baseUrl: 'http://192.168.1.50:4780',
        token: 'local-unit-test-token-value',
      }),
    /non-loopback/,
  );

  // Path traversal / non-UUID params fail closed
  assert.equal(
    assertUuidPathParam('11111111-1111-4111-8111-111111111111', 'jobId'),
    '11111111-1111-4111-8111-111111111111',
  );
  for (const badId of ['../admin', '1234', '11111111-1111-4111-8111-111111111111/../../evil', '']) {
    assert.throws(() => assertUuidPathParam(badId, 'jobId'), /Invalid UUID/);
  }

  // CLI numeric flag validation (P2-4)
  assert.equal(parseCliArgs(['--phase', 'intake', '--max-rounds', '3', '--min-quality', '0.85']).maxRounds, 3);
  assert.throws(() => parseCliArgs(['--max-rounds', '0']), /Invalid --max-rounds/);
  assert.throws(() => parseCliArgs(['--max-rounds', 'abc']), /Invalid --max-rounds/);
  assert.throws(() => parseCliArgs(['--max-rounds', '2.5']), /Invalid --max-rounds/);
  assert.throws(() => parseCliArgs(['--min-quality', '1.5']), /Invalid --min-quality/);
  assert.throws(() => parseCliArgs(['--min-quality', 'NaN']), /Invalid --min-quality/);
  assert.throws(() => parseCliArgs(['--max-train-cases', '100']), /Invalid --max-train-cases/);
  assert.throws(() => parseCliArgs(['--phase', 'unknown']), /Unsupported --phase/);
  assert.throws(() => parseCliArgs(['--objective', 'invalid']), /Unsupported --objective/);
});

// ---------------------------------------------------------------------------
// 7. :8787 Evolve API Client & Non-Tautological Gate 4 Readback Verifier (P1-3)
// ---------------------------------------------------------------------------

test('P1-3: verifyEvolveJobReadback enforces terminal winner status, pinned Foundry workflow immutability, Gate 4 unactivated state, and non-mock provider', async () => {
  const jobId = '11111111-1111-4111-8111-111111111111';
  const agentId = '22222222-2222-4222-8222-222222222222';
  const primarySuiteId = '33333333-3333-4333-8333-333333333333';
  const holdoutSuiteId = '44444444-4444-4444-8444-444444444444';
  const baseVerId = '55555555-5555-4555-8555-555555555555';
  const winVerId = '66666666-6666-4666-8666-666666666666';
  const proposalId = '77777777-7777-4777-8777-777777777777';
  const baseRunId = '88888888-8888-4888-8888-888888888888';
  const winRunId = '99999999-9999-4999-8999-999999999999';
  const baseHoldRunId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const winHoldRunId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const digest = 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

  const state = {
    jobStatus: 'completed_winner',
    agentReleaseState: 'draft',
    agentPrompt: 'BASELINE_PROMPT_V1',
    releases: [],
    proposalReleaseRequestId: null,
    provider: 'deepseek',
    foundrySnapshot: {
      AipCommunicationIntakeConsultationWorkflow: {
        ...PINNED_PRODUCTION_WORKFLOWS.AipCommunicationIntakeConsultationWorkflow,
      },
      OutreachFollowUpProposalWorkflow: {
        ...PINNED_PRODUCTION_WORKFLOWS.OutreachFollowUpProposalWorkflow,
      },
    },
  };

  const server = http.createServer((req, res) => {
    const url = req.url || '';
    res.setHeader('content-type', 'application/json');
    if (url === `/api/evolve/jobs/${jobId}`) {
      res.end(
        JSON.stringify({
          id: jobId,
          agent_id: agentId,
          baseline_version_id: baseVerId,
          eval_suite_id: primarySuiteId,
          holdout_eval_suite_id: holdoutSuiteId,
          objective: 'minimize_cost',
          status: state.jobStatus,
          max_rounds: 2,
          current_round: 2,
          tokens_used: 9500,
          execution_config_json: {
            execution_mode: 'live_replay',
            synthesizer_mode: 'provider',
          },
          baseline_eval_run_id: baseRunId,
          winning_eval_run_id: winRunId,
          baseline_holdout_eval_run_id: baseHoldRunId,
          winning_holdout_eval_run_id: winHoldRunId,
          winning_version_id: winVerId,
          winning_candidate_digest: digest,
          proposal_id: proposalId,
          baseline_aggregate_metrics_json: {
            median_quality: 0.85,
            min_safety: 1.0,
            median_cost_usd: 0.008,
            median_latency_ms: 4200,
            median_tokens: 3200,
            case_count: 10,
          },
          rounds: [
            {
              round_number: 1,
              candidate_version_id: winVerId,
              candidate_digest: digest,
              constraints_passed: true,
              constraint_violations_json: [],
              objective_delta_vs_baseline: 0.28,
              selected_as_best: true,
              selection_reason: 'best',
              tokens_used: 4100,
              aggregate_metrics_json: {
                median_quality: 0.95,
                min_safety: 1.0,
                median_cost_usd: 0.005,
                median_latency_ms: 2800,
                median_tokens: 2100,
                case_count: 10,
              },
            },
          ],
          proposal: {
            id: proposalId,
            status: 'verified',
            release_request_id: state.proposalReleaseRequestId,
            policy_revision_id: null,
            verification_report: {
              winning_candidate_digest: digest,
              winning_metrics: {
                median_quality: 0.95,
                min_safety: 1.0,
                median_cost_usd: 0.005,
                median_latency_ms: 2800,
                median_tokens: 2100,
                case_count: 10,
              },
              holdout_verification: {
                passed: true,
                violations: [],
                objective_delta_vs_baseline: 0.24,
                baseline_holdout_eval_run_id: baseHoldRunId,
                candidate_holdout_eval_run_id: winHoldRunId,
                baseline_metrics: {
                  median_quality: 0.85,
                  min_safety: 1.0,
                  median_cost_usd: 0.006,
                  median_latency_ms: 3500,
                  median_tokens: 2400,
                  case_count: 6,
                },
                candidate_metrics: {
                  median_quality: 0.95,
                  min_safety: 1.0,
                  median_cost_usd: 0.004,
                  median_latency_ms: 2500,
                  median_tokens: 1700,
                  case_count: 6,
                },
              },
            },
          },
        }),
      );
      return;
    }
    if (url === '/api/agents') {
      res.end(
        JSON.stringify([
          {
            id: agentId,
            name: 'evolve/test-target',
            provider: state.provider,
            model: 'deepseek-chat',
            release_state: state.agentReleaseState,
            system_prompt: state.agentPrompt,
          },
        ]),
      );
      return;
    }
    if (url === `/api/agents/${agentId}/versions`) {
      res.end(
        JSON.stringify([
          { id: baseVerId, version: 1, provider: state.provider, model: 'deepseek-chat', system_prompt: 'BASELINE_PROMPT_V1' },
          { id: winVerId, version: 2, provider: state.provider, model: 'deepseek-chat', system_prompt: 'COMPACT_PROMPT_V2' },
        ]),
      );
      return;
    }
    if (url === `/api/agents/${agentId}/releases`) {
      res.end(JSON.stringify(state.releases));
      return;
    }
    if (url === '/api/eval/evolve-proposals') {
      res.end(JSON.stringify([]));
      return;
    }
    if (url === `/api/eval/datasets/${primarySuiteId}/runs`) {
      res.end(
        JSON.stringify([
          {
            id: winRunId,
            details: {
              provider: state.provider,
              cases: [
                {
                  case_id: 'c1',
                  passed: true,
                  details: {
                    provider: state.provider,
                    live_transcript: {
                      final_message: JSON.stringify({
                        recommendedDisposition: 'archive_noise',
                        aipConfidence: 94,
                        consultationSummary: '系统通知与非商务杂音，无有效客户需求，建议直接归档。',
                        matchedOrganizationId: null,
                        matchedOpportunityId: null,
                        proposedNextAction: null,
                      }),
                    },
                  },
                },
              ],
            },
          },
        ]),
      );
      return;
    }
    if (url === `/api/eval/datasets/${holdoutSuiteId}/runs`) {
      res.end(JSON.stringify([]));
      return;
    }
    if (url === `/api/eval/datasets/${primarySuiteId}/cases`) {
      res.end(JSON.stringify([{ id: 'c1', input: { tag: 'case-000000000001' } }]));
      return;
    }
    if (url === `/api/eval/datasets/${holdoutSuiteId}/cases`) {
      res.end(JSON.stringify([]));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const stubFoundryClient = {
    listWorkflowsSnapshot: async () => state.foundrySnapshot,
  };

  try {
    const client = createEvolveClient({
      baseUrl,
      token: 'local-unit-test-token-value',
      tenantId: '00000000-0000-4000-8000-000000000001',
    });

    // 1. Valid unactivated pass with non-tautological pinned Foundry baseline check
    const okReport = await verifyEvolveJobReadback(client, jobId, {
      rubricKind: 'intake',
      trainRubricMeta: [
        { tag: 'case-000000000001', stratum: 'archived_noise', expectedDisposition: 'archive_noise' },
      ],
      foundryClient: stubFoundryClient,
    });
    assert.equal(okReport.verified, true);
    assert.equal(okReport.unactivatedProof.strictlyUnactivated, true);
    assert.equal(okReport.unactivatedProof.foundryWorkflowsUnchanged.baselineSource, 'pinned_production_baseline');
    assert.equal(okReport.deepRubricAudit.winnerTrain.passRate, 1);

    // 2. Non-terminal / failed / budget_exhausted / no-winner job statuses MUST fail closed (P1-3)
    for (const badStatus of ['failed', 'running', 'cancelled', 'queued', 'budget_exhausted', 'completed_no_better_candidate']) {
      state.jobStatus = badStatus;
      const badStatusReport = await verifyEvolveJobReadback(client, jobId);
      assert.equal(badStatusReport.verified, false, `Status '${badStatus}' MUST fail readback`);
    }
    state.jobStatus = 'completed_winner';

    // 3. Foundry workflow drift MUST fail closed against pinned baseline (P1-3)
    state.foundrySnapshot = {
      ...state.foundrySnapshot,
      AipCommunicationIntakeConsultationWorkflow: {
        ...PINNED_PRODUCTION_WORKFLOWS.AipCommunicationIntakeConsultationWorkflow,
        revision: 4,
      },
    };
    const driftedReport = await verifyEvolveJobReadback(client, jobId, {
      foundryClient: stubFoundryClient,
    });
    assert.equal(driftedReport.verified, false);
    assert.equal(driftedReport.unactivatedProof.strictlyUnactivated, false);
    assert.ok(driftedReport.failures.some((f) => f.includes('production workflows mutated')));
    state.foundrySnapshot = {
      AipCommunicationIntakeConsultationWorkflow: {
        ...PINNED_PRODUCTION_WORKFLOWS.AipCommunicationIntakeConsultationWorkflow,
      },
      OutreachFollowUpProposalWorkflow: {
        ...PINNED_PRODUCTION_WORKFLOWS.OutreachFollowUpProposalWorkflow,
      },
    };

    // 4. Gate 4 failure: promoted release MUST fail closed
    state.releases = [{ id: 'rel-1', status: 'promoted' }];
    state.agentReleaseState = 'released';
    state.proposalReleaseRequestId = 'rel-1';
    const failGate4 = await verifyEvolveJobReadback(client, jobId);
    assert.equal(failGate4.verified, false);
    assert.ok(failGate4.failures.some((f) => f.includes('Gate 4 violation')));

    // 5. Mock provider MUST fail closed
    state.releases = [];
    state.agentReleaseState = 'draft';
    state.proposalReleaseRequestId = null;
    state.provider = 'mock_openai_compatible';
    const failMock = await verifyEvolveJobReadback(client, jobId);
    assert.equal(failMock.verified, false);
    assert.ok(failMock.failures.some((f) => f.includes('non-mock provider')));

    // 6. Direct evaluateRunCaseOutputs sanity check
    const evalOut = evaluateRunCaseOutputs(
      [
        {
          case_id: 'c1',
          tag: 't1',
          passed: true,
          details: {
            live_transcript: {
              final_message: JSON.stringify({
                recommendedDisposition: 'archive_noise',
                aipConfidence: 91,
                consultationSummary: '纯广告推销消息，无客户商务意图，建议归档噪音。',
              }),
            },
          },
        },
      ],
      new Map([['t1', { stratum: 'archived_noise', expectedDisposition: 'archive_noise' }]]),
      validateIntakeConsultation,
    );
    assert.equal(evalOut.passed, 1);
  } finally {
    server.close();
  }
});
