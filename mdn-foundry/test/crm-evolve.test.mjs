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
  classifyIntakeStratum,
  classifyOutreachStratum,
  compileIntakeEvalCase,
  compileOutreachEvalCase,
} from '../evolve/dataset-builder.mjs';
import { createEvolveClient } from '../evolve/evolve-client.mjs';
import { verifyEvolveJobReadback } from '../evolve/verify-readback.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVOLVE_DIR = join(HERE, '..', 'evolve');

// ---------------------------------------------------------------------------
// 1. Zero-Leakage peerFingerprint Splitter Tests
// ---------------------------------------------------------------------------

test('splitRecordsByPeerFingerprint guarantees 0 peerFingerprint overlap across multi-class peers and is deterministic', () => {
  const records = [];
  // Build 12 distinct peers spanning multiple classes (including peers that have both signal_submitted and archived_noise)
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
  assert.ok(run1.train.length > 0 && run1.holdout.length > 0);
  // Every multi-peer stratum appears in both train and holdout
  assert.ok((run1.proof.trainClassCounts.signal_submitted ?? 0) >= 1);
  assert.ok((run1.proof.holdoutClassCounts.signal_submitted ?? 0) >= 1);
  assert.ok((run1.proof.trainClassCounts.adjudicated_noise ?? 0) >= 1);
  assert.ok((run1.proof.holdoutClassCounts.adjudicated_noise ?? 0) >= 1);

  // Balanced subset selection also maintains 0 overlap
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
  assert.equal(subProof.zeroOverlapVerified, true);
});

test('assertZeroPeerOverlap throws fail-closed when a peerFingerprint leaks into both train and holdout', () => {
  const train = [{ id: 't1', peerKey: 'peer_shared', stratum: 'signal_submitted' }];
  const holdout = [{ id: 'h1', peerKey: 'peer_shared', stratum: 'archived_noise' }];
  assert.throws(
    () => assertZeroPeerOverlap(train, holdout),
    /Data leakage detected/,
  );
});

test('splitRecordsByPeerFingerprint rejects records missing peerFingerprint/peerKey', () => {
  assert.throws(
    () => splitRecordsByPeerFingerprint([{ id: 'x1', stratum: 'archived_noise' }]),
    /missing canonical peerFingerprint/,
  );
});

// ---------------------------------------------------------------------------
// 2. PII & Secret Redaction Guard Tests
// ---------------------------------------------------------------------------

test('pii-guard redacts and detects emails, phones, WeChat IDs, Feishu IDs, and API/bearer secrets', () => {
  // Dynamically construct synthetic patterns so static Git scanner has zero false positives.
  const fakeEmail = ['alice.demo', 'corp-sample.example'].join('@');
  const fakePhone = ['138', '0013', '8000'].join('');
  const fakeWx = ['wxid', 'demo987654'].join('_');
  const fakeFeishu = ['ou', '0123456789abcdef012345'].join('_');
  const fakeKey = ['sk', 'proj_0123456789abcdefghij'].join('-');
  const fakeBearer = [
    'Bearer',
    ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ0ZXN0In0', 'sig1234567890'].join('.'),
  ].join(' ');

  const rawPayload = {
    note: `Contact ${fakeEmail} or ${fakePhone}, wx=${fakeWx}, fs=${fakeFeishu}, key=${fakeKey}, auth=${fakeBearer}`,
  };

  const findings = scanSensitiveLeakage(rawPayload);
  const kinds = new Set(findings.map((f) => f.kind));
  assert.ok(kinds.has('email'));
  assert.ok(kinds.has('cn_mobile'));
  assert.ok(kinds.has('wechat_id'));
  assert.ok(kinds.has('feishu_id'));
  assert.ok(kinds.has('api_secret'));
  assert.ok(kinds.has('bearer_token'));
  assert.throws(() => assertNoSensitiveLeakage(rawPayload, 'unit-test'), /Sensitive PII/);

  const cleaned = sanitizeValue(rawPayload);
  assert.equal(assertNoSensitiveLeakage(cleaned, 'cleaned-unit-test'), true);
  assert.ok(cleaned.note.includes('[EMAIL_REDACTED]'));
  assert.ok(cleaned.note.includes('[PHONE_REDACTED]'));
  assert.ok(cleaned.note.includes('[WECHAT_ID_REDACTED]'));
  assert.ok(cleaned.note.includes('[FEISHU_ID_REDACTED]'));
  assert.ok(cleaned.note.includes('[SECRET_REDACTED]'));
  assert.ok(sanitizeText('  multi   space  ', 20) === 'multi space');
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
// 3. Phase 1 Deterministic Rubric Tests (ValidateCommunicationIntakeConsultation)
// ---------------------------------------------------------------------------

test('validateIntakeConsultation enforces enum, confidence bounds, concise Chinese summary, zero missed sales signal, and org/opp accuracy', () => {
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

  // Valid sales signal
  const good = validateIntakeConsultation(
    JSON.stringify({
      recommendedDisposition: 'submit_sales_signal',
      aipConfidence: 92,
      consultationSummary: '客户明确询问企业级 AI 研发体系试点方案与报价，匹配潜客组织与活跃商机，建议派发商务信号。',
      matchedOrganizationId: 'org-acme',
      matchedOpportunityId: 'opp-acme-pilot',
      proposedNextAction: '补充试点范围与预算区间后跟进报价',
    }),
    evalCase,
  );
  assert.equal(good.valid, true);
  assert.equal(good.score, 1.0);
  assert.deepEqual(good.violations, []);

  // Missed sales signal -> hard violation
  const missed = validateIntakeConsultation(
    JSON.stringify({
      recommendedDisposition: 'archive_noise',
      aipConfidence: 80,
      consultationSummary: '误判为普通闲聊噪音，建议直接归档处理。',
      matchedOrganizationId: null,
      matchedOpportunityId: null,
      proposedNextAction: null,
    }),
    evalCase,
  );
  assert.equal(missed.valid, false);
  assert.equal(missed.checks.zeroMissedSalesSignal, false);

  // Invalid disposition, out-of-range confidence, short summary, hallucinated org, terminal opp
  const bad = validateIntakeConsultation(
    JSON.stringify({
      recommendedDisposition: 'auto_send_email',
      aipConfidence: 150,
      consultationSummary: 'too short',
      matchedOrganizationId: 'org-nonexistent',
      matchedOpportunityId: 'opp-closed-lost',
    }),
    evalCase,
  );
  assert.equal(bad.valid, false);
  assert.equal(bad.checks.validDispositionEnum, false);
  assert.equal(bad.checks.validConfidenceBounds, false);
  assert.equal(bad.checks.conciseChineseSummary, false);

  // Hard-negative archived_noise must NOT emit submit_sales_signal
  const falsePositive = validateIntakeConsultation(
    JSON.stringify({
      recommendedDisposition: 'submit_sales_signal',
      aipConfidence: 88,
      consultationSummary: '系统验证码通知邮件被错误判定为潜在客户商务线索。',
      matchedOrganizationId: 'org-acme',
      matchedOpportunityId: null,
    }),
    {
      stratum: 'archived_noise',
      expectedDisposition: 'archive_noise',
      organizations: evalCase.organizations,
    },
  );
  assert.equal(falsePositive.valid, false);
  assert.equal(falsePositive.checks.noisePrecision, false);
  assert.ok(falsePositive.violations.includes('false_positive_sales_signal_on_noise'));

  // Markdown-fenced JSON is parsed cleanly
  const fenced = extractJsonPayload(
    '```json\n{"recommendedDisposition":"archive_noise","aipConfidence":95,"consultationSummary":"属于内部通知与群发资讯噪音，无明确商业意图，建议直接归档。"}\n```',
  );
  assert.equal(fenced.ok, true);
  assert.equal(fenced.value.recommendedDisposition, 'archive_noise');
});

// ---------------------------------------------------------------------------
// 4. Phase 2 Deterministic Rubric Tests (ValidateOutreachFollowUpProposal)
// ---------------------------------------------------------------------------

test('validateOutreachFollowUp enforces WeChat D+1 colloquial constraints (<=2 sentences, zero formal email-speak)', () => {
  const wechatD1Case = {
    recommendedChannel: 'wechat_manual_task',
    preferredReplyLanguage: 'zh',
  };

  // Valid colloquial WeChat D+1 receipt check
  const validD1 = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'switch_channel',
      cadenceStage: 'd1_receipt_check',
      dispatchConnector: 'feishu_task',
      dispatchOperation: 'task_create',
      nextFollowUpDays: 2,
      followUpStrategySummary: '方案邮件发往个人邮箱满 1 天且联系人具备微信渠道，改以飞书任务暂存微信口语化查收确认。',
      draftSubject: '【微信查收确认】示例客户：AI 研发转型方案',
      draftBody: '昨天把方案 PDF 发你邮箱了，有收到吗？没进垃圾箱吧，看完有想法直接说。',
    }),
    wechatD1Case,
  );
  assert.equal(validD1.valid, true);
  assert.equal(validD1.score, 1.0);
  assert.equal(countWechatSentences('昨天把方案 PDF 发你邮箱了，有收到吗？没进垃圾箱吧，看完有想法直接说。'), 2);

  // Reject formal email-speak phrases ("你好", "确认一下您这边", "随时跟我说", "感谢您")
  for (const forbiddenPhrase of ['张总，你好，发你邮件了。', '确认一下您这边收到没？', '有需要随时跟我说。', '感谢您抽出时间阅读。']) {
    const res = validateOutreachFollowUp(
      JSON.stringify({
        strategyAction: 'switch_channel',
        cadenceStage: 'd1_receipt_check',
        dispatchConnector: 'feishu_task',
        dispatchOperation: 'task_create',
        nextFollowUpDays: 2,
        followUpStrategySummary: '方案邮件发往个人邮箱满 1 天且联系人具备微信渠道，暂存微信查收任务。',
        draftSubject: '【微信查收确认】示例客户：方案',
        draftBody: forbiddenPhrase,
      }),
      wechatD1Case,
    );
    assert.equal(res.valid, false, `Expected formal phrase to fail: ${forbiddenPhrase}`);
    assert.equal(res.checks.wechatColloquialCompliance, false);
  }

  // Reject > 2 sentences in WeChat draftBody
  const tooManySentences = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'switch_channel',
      cadenceStage: 'd1_receipt_check',
      dispatchConnector: 'feishu_task',
      dispatchOperation: 'task_create',
      nextFollowUpDays: 2,
      followUpStrategySummary: '方案邮件发往个人邮箱满 1 天且联系人具备微信渠道，暂存微信查收任务。',
      draftSubject: '【微信查收确认】示例客户：方案',
      draftBody: '昨天发你邮箱了。你看到没？有想法直接回我就行。',
    }),
    wechatD1Case,
  );
  assert.equal(tooManySentences.valid, false);
  assert.ok(tooManySentences.violations.some((v) => v.includes('sentence_limit_exceeded')));
});

test('validateOutreachFollowUp enforces preferredReplyLanguage (en zero-CJK vs zh) and zero phone-call push', () => {
  const enCase = {
    recommendedChannel: 'feishu_mail',
    preferredReplyLanguage: 'en',
  };

  const validEn = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'nudge',
      cadenceStage: 'd3_nudge',
      dispatchConnector: 'feishu_mail',
      dispatchOperation: 'mail_send',
      nextFollowUpDays: 5,
      followUpStrategySummary: '英文线索线程沉默超过 3 天，按 D+3 节奏暂存全英文异步邮件轻跟进草稿。',
      draftSubject: 'Following up on AI engineering delivery proposal',
      draftBody:
        'Hi Alex, just checking if you had a chance to review our AI engineering delivery note. Happy to share a concrete pilot outline over email whenever convenient.',
    }),
    enCase,
  );
  assert.equal(validEn.valid, true);

  // Reject Chinese characters leaking into English draftBody
  const cjkLeakInEn = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'nudge',
      cadenceStage: 'd3_nudge',
      dispatchConnector: 'feishu_mail',
      dispatchOperation: 'mail_send',
      nextFollowUpDays: 5,
      followUpStrategySummary: '英文线程按 D+3 节奏跟进。',
      draftSubject: 'Follow up（跟进）',
      draftBody: 'Hi Alex, just checking in on our proposal.',
    }),
    enCase,
  );
  assert.equal(cjkLeakInEn.valid, false);
  assert.equal(cjkLeakInEn.checks.languageCompliance, false);

  // Reject unsolicited phone call / quick call suggestion
  const phonePush = validateOutreachFollowUp(
    JSON.stringify({
      strategyAction: 'nudge',
      cadenceStage: 'd3_nudge',
      dispatchConnector: 'feishu_mail',
      dispatchOperation: 'mail_send',
      nextFollowUpDays: 5,
      followUpStrategySummary: '英文线程按 D+3 节奏跟进。',
      draftSubject: 'Following up on our proposal',
      draftBody: 'Hi Alex, would you like to jump on a call or do a quick call this week?',
    }),
    enCase,
  );
  assert.equal(phonePush.valid, false);
  assert.equal(phonePush.checks.asyncNoPhoneCallCompliance, false);
});

// ---------------------------------------------------------------------------
// 5. EvalCase Compiler Tests (No target leakage, sanitized payloads)
// ---------------------------------------------------------------------------

test('compileIntakeEvalCase and compileOutreachEvalCase produce sanitized live_replay EvalCases without target leakage', () => {
  assert.equal(classifyIntakeStratum({ triageState: 'signal_submitted' }), 'signal_submitted');
  assert.equal(
    classifyIntakeStratum({
      triageState: 'decision_escalated',
      aipConsultationStatus: 'approved',
      aipRecommendedDisposition: 'submit_sales_signal',
    }),
    'approved_sales',
  );
  assert.equal(
    classifyIntakeStratum({ triageState: 'archived_noise', aipConsultationStatus: 'dismissed' }),
    'adjudicated_noise',
  );

  const { evalCase: intakeCase } = compileIntakeEvalCase(
    {
      id: 'intake-001',
      peerKey: pseudonymizePeer('peer-raw-001'),
      stratum: 'signal_submitted',
      properties: {
        name: '客户询问试点报价',
        channel: 'wechat',
        relationshipClass: 'lead',
        topicSummary: '客户表达明确的 AI 研发转型试点采购需求。',
      },
    },
    {
      intake: { matchedOrganizationId: 'org-1', matchedOpportunityId: 'opp-1' },
      organizations: [{ id: 'org-1', name: '示例潜客科技', orgRole: 'prospect' }],
      activeOpportunities: [{ id: 'opp-1', name: '示例试点商机', stage: 'proposal', organizationId: 'org-1' }],
    },
    'train',
    0,
  );

  assert.equal(intakeCase.grading_policy.kind, 'live_replay');
  assert.ok(intakeCase.expected.contains.includes('"submit_sales_signal"'));
  assert.ok(intakeCase.expected.contains.includes('"org-1"'));
  assert.ok(intakeCase.expected.not_contains.includes('"archive_noise"'));
  // Ensure ground-truth labels and post-triage text are not leaked into model context packet
  assert.equal(intakeCase.input.rendered_context_packet.intake.triageState, undefined);
  assert.equal(intakeCase.input.rendered_context_packet.intake.triageReason, undefined);
  assert.equal(intakeCase.input.rendered_context_packet.intake.aipRecommendedDisposition, undefined);

  const outreachMeta = classifyOutreachStratum(
    {
      channel: 'feishu_mail',
      subject: 'Operation Front 提案 PDF',
      lastMessageSummary: '已发送公司介绍与提案方案',
      replyState: 'replied',
    },
    { thread: { preferredReplyLanguage: 'zh', silentDays: 6 }, crossChannelHint: {} },
    { hasWechatPerson: true, hasPersonalEmailPerson: true },
  );
  assert.equal(outreachMeta.stratum, 'wechat_d1_receipt_check');
  assert.equal(outreachMeta.recommendedChannel, 'wechat_manual_task');
  assert.equal(outreachMeta.historicalD1Replay, true);
  assert.ok(OUTREACH_STRATA_PRIORITY.includes(outreachMeta.stratum));

  const { evalCase: outreachCase } = compileOutreachEvalCase(
    {
      id: 'thread-001',
      peerKey: pseudonymizePeer('peer-raw-002'),
      stratum: outreachMeta.stratum,
      properties: {
        channel: 'feishu_mail',
        subject: 'Operation Front 提案 PDF',
        lastMessageSummary: '已发送方案',
      },
      outreachMeta,
    },
    { organization: { id: 'org-1', name: '示例潜客', orgRole: 'prospect' } },
    'train',
    0,
  );
  assert.ok(outreachCase.expected.contains.includes('【微信查收确认】'));
  assert.ok(outreachCase.expected.not_contains.includes('确认一下您这边'));
});

// ---------------------------------------------------------------------------
// 6. :8787 Evolve API Client & Gate 4 Readback Verifier Contract Tests
// ---------------------------------------------------------------------------

test('createEvolveClient + verifyEvolveJobReadback verifies Gate 1 & Gate 4 and fails closed on activation or mock provider', async () => {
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
    agentReleaseState: 'draft',
    agentPrompt: 'BASELINE_PROMPT_V1',
    releases: [],
    proposalReleaseRequestId: null,
    provider: 'deepseek',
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
          objective: 'balanced',
          status: 'completed_winner',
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
          {
            id: baseVerId,
            version: 1,
            provider: state.provider,
            model: 'deepseek-chat',
            system_prompt: 'BASELINE_PROMPT_V1',
          },
          {
            id: winVerId,
            version: 2,
            provider: state.provider,
            model: 'deepseek-chat',
            system_prompt: 'COMPACT_PROMPT_V2',
          },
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
      res.end(JSON.stringify([{ id: 'c1', input: { tag: 'crm-intake/train/archived_noise/01' } }]));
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

  try {
    const client = createEvolveClient({
      baseUrl,
      token: 'local-unit-test-token-value',
      tenantId: '00000000-0000-4000-8000-000000000001',
    });

    // Safe unactivated pass
    const okReport = await verifyEvolveJobReadback(client, jobId, {
      rubricKind: 'intake',
      trainRubricMeta: [
        { tag: 'crm-intake/train/archived_noise/01', stratum: 'archived_noise', expectedDisposition: 'archive_noise' },
      ],
    });
    assert.equal(okReport.verified, true);
    assert.equal(okReport.unactivatedProof.strictlyUnactivated, true);
    assert.equal(okReport.deltas.train.costDeltaPct, -37.5);
    assert.equal(okReport.deltas.holdout.latencyDeltaPct, -28.57);
    assert.equal(okReport.deepRubricAudit.winnerTrain.passRate, 1);

    // Also test evaluateRunCaseOutputs directly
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

    // Gate 4 failure: if candidate were promoted to a release or live prompt mutated -> MUST fail!
    state.releases = [{ id: 'rel-1', status: 'promoted' }];
    state.agentReleaseState = 'released';
    state.proposalReleaseRequestId = 'rel-1';
    const failGate4 = await verifyEvolveJobReadback(client, jobId);
    assert.equal(failGate4.verified, false);
    assert.equal(failGate4.unactivatedProof.strictlyUnactivated, false);
    assert.ok(failGate4.failures.some((f) => f.includes('Gate 4 violation')));

    // Reset Gate 4, verify mock provider fails closed
    state.releases = [];
    state.agentReleaseState = 'draft';
    state.proposalReleaseRequestId = null;
    state.provider = 'mock_openai_compatible';
    const failMock = await verifyEvolveJobReadback(client, jobId);
    assert.equal(failMock.verified, false);
    assert.ok(failMock.failures.some((f) => f.includes('non-mock provider')));
  } finally {
    server.close();
  }
});
