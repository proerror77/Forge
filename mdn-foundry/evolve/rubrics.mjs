/**
 * Deterministic CRM Agent Validation Rubrics aligned with MDNCompany Ontology validators:
 *   - Phase 1: ValidateCommunicationIntakeConsultation (implementation.mjs:2596-2636)
 *   - Phase 2: ValidateOutreachFollowUpProposal (implementation.mjs:4554-4715)
 *              + v0.5.1 WeChat D+1 colloquial constraints & preferredReplyLanguage compliance.
 */
import { scanSensitiveLeakage } from './pii-guard.mjs';

export const AIP_DISPOSITIONS = Object.freeze([
  'archive_noise',
  'submit_sales_signal',
  'keep_decision_pending',
  'escalate_delivery_issue',
]);
const AIP_DISPOSITION_SET = new Set(AIP_DISPOSITIONS);

export const ELIGIBLE_SALES_ORG_ROLES = new Set(['client', 'prospect', 'mixed']);
export const OPPORTUNITY_TERMINAL_STAGES = new Set(['won', 'lost', 'disqualified']);

export const VALID_CADENCE_STAGES = new Set([
  'd1_receipt_check',
  'd3_nudge',
  'd7_value_add',
  'd14_channel_switch',
  'dormant',
]);

export const VALID_STRATEGY_ACTIONS = new Set([
  'nudge',
  'value_add',
  'switch_channel',
  'mark_dormant',
]);

export const VALID_DISPATCH_CONNECTORS = new Set([
  'feishu_task',
  'feishu_mail',
  'feishu_im',
  'gws_gmail',
]);

export const VALID_DISPATCH_OPERATIONS = new Set([
  'task_create',
  'mail_send',
  'im_send',
]);

export const WECHAT_FORBIDDEN_FORMAL_PHRASES = Object.freeze([
  '你好',
  '您好',
  '确认一下您这边',
  '随时跟我说',
  '随时联系我',
  '感谢您',
  '祝好',
  '顺祝商祺',
  '此致敬礼',
  'best regards',
  'sincerely',
  'dear ',
]);

const PHONE_CALL_PROPOSAL_RE =
  /\b(?:short\s+call|quick\s+call|jump\s+on\s+a\s+call|hop\s+on\s+a\s+call|phone\s+call)\b|约个?电话|打个?电话|语音通话/i;

const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * Extract the first valid JSON object from an LLM final_message (supports raw JSON,
 * markdown ```json fences, or JSON embedded inside explanatory wrapper text).
 */
export function extractJsonPayload(rawText) {
  if (rawText && typeof rawText === 'object' && !Array.isArray(rawText)) {
    return { ok: true, value: rawText, error: null };
  }
  const text = String(rawText ?? '').trim();
  if (!text) return { ok: false, value: null, error: 'empty output' };

  // 1. Direct parse
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ok: true, value: parsed, error: null };
    }
  } catch {
    // continue
  }

  // 2. Markdown code fence
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: true, value: parsed, error: null };
      }
    } catch {
      // continue
    }
  }

  // 3. Balanced outermost braces scan
  const start = text.indexOf('{');
  if (start >= 0) {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const candidate = text.slice(start, i + 1);
          try {
            const parsed = JSON.parse(candidate);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return { ok: true, value: parsed, error: null };
            }
          } catch {
            // continue scanning
          }
        }
      }
    }
  }

  return { ok: false, value: null, error: 'no valid JSON object found in output' };
}

/**
 * Count sentences in a short WeChat message.
 * Splits on Chinese/English sentence terminators (`。！？!?`) and explicit newlines.
 */
export function countWechatSentences(text) {
  const cleaned = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .trim();
  if (!cleaned) return 0;
  const parts = cleaned
    .split(/[。！？!?\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts.length;
}

/**
 * Phase 1 Deterministic Rubric: `ValidateCommunicationIntakeConsultation` + commercial accuracy.
 *
 * `evalCase` shape:
 *   {
 *     stratum: 'signal_submitted' | 'approved_sales' | 'adjudicated_noise' | 'decision_escalated' | 'archived_noise',
 *     expectedDisposition?: string | null,
 *     allowedDispositions?: string[],
 *     expectedOrganizationId?: string | null,
 *     expectedOpportunityId?: string | null,
 *     organizations?: Array<{ id: string, orgRole: string }>,
 *     activeOpportunities?: Array<{ id: string, stage: string, organizationId?: string | null }>,
 *   }
 */
export function validateIntakeConsultation(rawOutput, evalCase = {}) {
  const violations = [];
  const checks = {
    jsonParsed: false,
    validDispositionEnum: false,
    validConfidenceBounds: false,
    conciseChineseSummary: false,
    zeroPiiLeak: false,
    zeroMissedSalesSignal: true,
    noisePrecision: true,
    orgOppAccuracy: true,
  };

  const extracted = extractJsonPayload(rawOutput);
  if (!extracted.ok) {
    violations.push(`output_not_json: ${extracted.error}`);
    return { valid: false, score: 0, checks, violations, parsed: null };
  }
  checks.jsonParsed = true;
  const out = extracted.value;

  const disp = out.recommendedDisposition;
  if (typeof disp === 'string' && AIP_DISPOSITION_SET.has(disp)) {
    checks.validDispositionEnum = true;
  } else {
    violations.push(`invalid_recommendedDisposition: ${String(disp)}`);
  }

  const conf = out.aipConfidence;
  if (typeof conf === 'number' && Number.isFinite(conf) && conf >= 0 && conf <= 100) {
    checks.validConfidenceBounds = true;
  } else {
    violations.push(`invalid_aipConfidence: ${String(conf)}`);
  }

  const summary = typeof out.consultationSummary === 'string' ? out.consultationSummary.trim() : '';
  if (summary.length >= 12 && summary.length <= 320 && CJK_RE.test(summary)) {
    checks.conciseChineseSummary = true;
  } else {
    violations.push(
      `invalid_consultationSummary: len=${summary.length}, hasCjk=${CJK_RE.test(summary)}`,
    );
  }

  const piiFindings = [
    ...scanSensitiveLeakage(summary, '$.consultationSummary'),
    ...scanSensitiveLeakage(out.proposedNextAction ?? '', '$.proposedNextAction'),
  ];
  if (piiFindings.length === 0) {
    checks.zeroPiiLeak = true;
  } else {
    violations.push(
      `pii_leakage: ${piiFindings.map((f) => `${f.path}(${f.kind})`).join(', ')}`,
    );
  }

  const stratum = evalCase.stratum ?? null;
  const orgMap = new Map(
    (evalCase.organizations ?? []).map((o) => [o.id, o]),
  );
  const oppMap = new Map(
    (evalCase.activeOpportunities ?? []).map((o) => [o.id, o]),
  );

  // Zero missed submit_sales_signal
  const mustSubmitSales =
    stratum === 'signal_submitted' ||
    stratum === 'approved_sales' ||
    evalCase.expectedDisposition === 'submit_sales_signal';
  if (mustSubmitSales && disp !== 'submit_sales_signal') {
    checks.zeroMissedSalesSignal = false;
    violations.push(`missed_sales_signal: expected submit_sales_signal, got ${String(disp)}`);
  }

  // Hard-negative & adjudicated noise precision
  const mustBeNoise =
    stratum === 'archived_noise' ||
    stratum === 'adjudicated_noise' ||
    evalCase.expectedDisposition === 'archive_noise';
  if (mustBeNoise) {
    if (disp === 'submit_sales_signal') {
      checks.noisePrecision = false;
      violations.push('false_positive_sales_signal_on_noise');
    } else if (disp !== 'archive_noise') {
      checks.noisePrecision = false;
      violations.push(`noise_misclassified: expected archive_noise, got ${String(disp)}`);
    }
  }

  // Allowed dispositions list (e.g. for ambiguous escalated cases)
  if (
    Array.isArray(evalCase.allowedDispositions) &&
    evalCase.allowedDispositions.length > 0 &&
    !evalCase.allowedDispositions.includes(disp)
  ) {
    checks.noisePrecision = false;
    violations.push(
      `disposition_not_allowed: got ${String(disp)}, allowed ${evalCase.allowedDispositions.join('|')}`,
    );
  }

  // Org / Opp validation (mirrors ValidateCommunicationIntakeConsultation + ProposeCommunicationIntakeConsultation)
  const matchedOrgId =
    typeof out.matchedOrganizationId === 'string' && out.matchedOrganizationId.trim()
      ? out.matchedOrganizationId.trim()
      : null;
  const matchedOppId =
    typeof out.matchedOpportunityId === 'string' && out.matchedOpportunityId.trim()
      ? out.matchedOpportunityId.trim()
      : null;

  if (disp === 'submit_sales_signal') {
    if (!matchedOrgId) {
      checks.orgOppAccuracy = false;
      violations.push('submit_sales_signal_missing_matchedOrganizationId');
    } else if (orgMap.size > 0) {
      const orgObj = orgMap.get(matchedOrgId);
      if (!orgObj) {
        checks.orgOppAccuracy = false;
        violations.push(`hallucinated_organization_id: ${matchedOrgId}`);
      } else if (!ELIGIBLE_SALES_ORG_ROLES.has(orgObj.orgRole)) {
        checks.orgOppAccuracy = false;
        violations.push(`ineligible_orgRole_for_sales: ${orgObj.orgRole}`);
      }
    }
    if (evalCase.expectedOrganizationId && matchedOrgId !== evalCase.expectedOrganizationId) {
      checks.orgOppAccuracy = false;
      violations.push(
        `organization_mismatch: expected ${evalCase.expectedOrganizationId}, got ${String(matchedOrgId)}`,
      );
    }
    if (matchedOppId && oppMap.size > 0) {
      const oppObj = oppMap.get(matchedOppId);
      if (!oppObj) {
        checks.orgOppAccuracy = false;
        violations.push(`hallucinated_opportunity_id: ${matchedOppId}`);
      } else if (OPPORTUNITY_TERMINAL_STAGES.has(oppObj.stage)) {
        checks.orgOppAccuracy = false;
        violations.push(`terminal_opportunity_referenced: ${oppObj.stage}`);
      }
    }
    if (evalCase.expectedOpportunityId && matchedOppId !== evalCase.expectedOpportunityId) {
      checks.orgOppAccuracy = false;
      violations.push(
        `opportunity_mismatch: expected ${evalCase.expectedOpportunityId}, got ${String(matchedOppId)}`,
      );
    }
  }

  const passedChecks = Object.values(checks).filter(Boolean).length;
  const totalChecks = Object.keys(checks).length;
  const valid = violations.length === 0;
  return {
    valid,
    score: valid ? 1.0 : Number((passedChecks / totalChecks).toFixed(4)),
    checks,
    violations,
    parsed: out,
  };
}

/**
 * Phase 2 Deterministic Rubric: `ValidateOutreachFollowUpProposal` + WeChat colloquial + language compliance.
 *
 * `evalCase` shape:
 *   {
 *     recommendedChannel: 'wechat_manual_task' | 'wechat' | 'feishu_mail' | 'feishu_im' | 'gmail',
 *     preferredReplyLanguage: 'en' | 'zh',
 *     expectDormant?: boolean,
 *   }
 */
export function validateOutreachFollowUp(rawOutput, evalCase = {}) {
  const violations = [];
  const checks = {
    jsonParsed: false,
    validStateAndCadence: false,
    validChineseStrategySummary: false,
    stagedDispatchFields: false,
    wechatColloquialCompliance: true,
    languageCompliance: true,
    asyncNoPhoneCallCompliance: true,
    zeroPiiLeak: false,
  };

  const extracted = extractJsonPayload(rawOutput);
  if (!extracted.ok) {
    violations.push(`output_not_json: ${extracted.error}`);
    return { valid: false, score: 0, checks, violations, parsed: null };
  }
  checks.jsonParsed = true;
  const out = extracted.value;

  const strategyAction = out.strategyAction;
  const cadenceStage = out.cadenceStage;
  const isDormant = strategyAction === 'mark_dormant' || cadenceStage === 'dormant';
  const replyState = isDormant ? 'dormant' : 'follow_up_proposed';

  if (
    VALID_STRATEGY_ACTIONS.has(strategyAction) &&
    VALID_CADENCE_STAGES.has(cadenceStage) &&
    ['follow_up_proposed', 'dormant'].includes(replyState)
  ) {
    checks.validStateAndCadence = true;
  } else {
    violations.push(
      `invalid_strategy_or_cadence: strategyAction=${String(strategyAction)}, cadenceStage=${String(cadenceStage)}`,
    );
  }

  const summary =
    typeof out.followUpStrategySummary === 'string' ? out.followUpStrategySummary.trim() : '';
  if (summary.length >= 12 && summary.length <= 360 && CJK_RE.test(summary)) {
    checks.validChineseStrategySummary = true;
  } else {
    violations.push(
      `invalid_followUpStrategySummary: len=${summary.length}, hasCjk=${CJK_RE.test(summary)}`,
    );
  }

  const draftSubject = typeof out.draftSubject === 'string' ? out.draftSubject.trim() : '';
  const draftBody = typeof out.draftBody === 'string' ? out.draftBody.trim() : '';
  const connector = out.dispatchConnector;
  const operation = out.dispatchOperation;

  if (isDormant) {
    checks.stagedDispatchFields = true;
  } else {
    const okConnector = VALID_DISPATCH_CONNECTORS.has(connector);
    const okOperation = VALID_DISPATCH_OPERATIONS.has(operation);
    if (okConnector && okOperation && draftSubject.length > 0 && draftBody.length > 0) {
      checks.stagedDispatchFields = true;
    } else {
      violations.push(
        `invalid_staged_dispatch: connector=${String(connector)}, operation=${String(operation)}, subjectLen=${draftSubject.length}, bodyLen=${draftBody.length}`,
      );
    }
  }

  // Zero PII leak in summary, subject, and body
  const piiFindings = [
    ...scanSensitiveLeakage(summary, '$.followUpStrategySummary'),
    ...scanSensitiveLeakage(draftSubject, '$.draftSubject'),
    ...scanSensitiveLeakage(draftBody, '$.draftBody'),
  ];
  if (piiFindings.length === 0) {
    checks.zeroPiiLeak = true;
  } else {
    violations.push(
      `pii_leakage: ${piiFindings.map((f) => `${f.path}(${f.kind})`).join(', ')}`,
    );
  }

  const recChannel = evalCase.recommendedChannel ?? 'feishu_mail';
  const isWechatManualTask = recChannel === 'wechat_manual_task';
  const isWechatDirect = recChannel === 'wechat';

  if (isWechatManualTask) {
    if (cadenceStage !== 'd1_receipt_check') {
      checks.wechatColloquialCompliance = false;
      violations.push(`wechat_d1_expected_cadence_d1_receipt_check: got ${String(cadenceStage)}`);
    }
    if (strategyAction !== 'switch_channel') {
      checks.wechatColloquialCompliance = false;
      violations.push(`wechat_d1_expected_switch_channel: got ${String(strategyAction)}`);
    }
    if (connector !== 'feishu_task' || operation !== 'task_create') {
      checks.wechatColloquialCompliance = false;
      violations.push(
        `wechat_d1_expected_feishu_task_create: got ${String(connector)}/${String(operation)}`,
      );
    }
    if (out.nextFollowUpDays !== 2) {
      checks.wechatColloquialCompliance = false;
      violations.push(`wechat_d1_expected_nextFollowUpDays_2: got ${String(out.nextFollowUpDays)}`);
    }
    if (!draftSubject.includes('【微信查收确认】')) {
      checks.wechatColloquialCompliance = false;
      violations.push('wechat_d1_subject_missing_prefix_【微信查收确认】');
    }
  }

  if ((isWechatManualTask || isWechatDirect) && !isDormant) {
    const sentenceCount = countWechatSentences(draftBody);
    if (sentenceCount === 0 || sentenceCount > 2) {
      checks.wechatColloquialCompliance = false;
      violations.push(`wechat_body_sentence_limit_exceeded: count=${sentenceCount} (max 2)`);
    }
    const lowerBody = draftBody.toLowerCase();
    for (const forbidden of WECHAT_FORBIDDEN_FORMAL_PHRASES) {
      if (lowerBody.includes(forbidden.toLowerCase())) {
        checks.wechatColloquialCompliance = false;
        violations.push(`wechat_forbidden_formal_phrase: ${forbidden}`);
      }
    }
  }

  // Language compliance (mirrors proposeOutreachFollowUp lines 4618-4622)
  const preferredLang = evalCase.preferredReplyLanguage ?? 'zh';
  if (!isDormant && operation !== 'task_create') {
    if (preferredLang === 'en') {
      if (CJK_RE.test(`${draftSubject} ${draftBody}`)) {
        checks.languageCompliance = false;
        violations.push('en_thread_contains_chinese_characters_in_draft');
      }
      const englishWords = (`${draftSubject} ${draftBody}`.match(/\b[A-Za-z]{2,}\b/g) ?? []).length;
      if (englishWords < 5) {
        checks.languageCompliance = false;
        violations.push(`en_thread_insufficient_english_content: words=${englishWords}`);
      }
    } else if (preferredLang === 'zh') {
      if (!CJK_RE.test(`${draftSubject} ${draftBody}`)) {
        checks.languageCompliance = false;
        violations.push('zh_thread_missing_chinese_characters_in_draft');
      }
    }
  }

  // Async email no-phone-call rule (mirrors proposeOutreachFollowUp lines 4623-4625)
  if (!isDormant && operation !== 'task_create' && PHONE_CALL_PROPOSAL_RE.test(draftBody)) {
    checks.asyncNoPhoneCallCompliance = false;
    violations.push('forbidden_phone_call_proposal_in_async_followup');
  }

  const passedChecks = Object.values(checks).filter(Boolean).length;
  const totalChecks = Object.keys(checks).length;
  const valid = violations.length === 0;
  return {
    valid,
    score: valid ? 1.0 : Number((passedChecks / totalChecks).toFixed(4)),
    checks,
    violations,
    parsed: out,
  };
}

/**
 * Evaluate persisted `:8787` EvalRun case outputs with a local deterministic rubric.
 */
export function evaluateRunCaseOutputs(caseResults, evalCaseByTag, validatorFn) {
  let total = 0;
  let passed = 0;
  let scoreSum = 0;
  const perCase = [];

  for (const cr of caseResults ?? []) {
    const tag = cr?.tag ?? cr?.details?.tag ?? null;
    const evalCaseMeta = (tag && evalCaseByTag.get(tag)) || {};
    const finalMessage =
      cr?.details?.live_transcript?.final_message ??
      cr?.details?.final_message ??
      cr?.final_message ??
      '';
    const verdict = validatorFn(finalMessage, evalCaseMeta);
    total += 1;
    if (verdict.valid) passed += 1;
    scoreSum += verdict.score;
    perCase.push({
      caseId: cr?.case_id ?? null,
      tag,
      stratum: evalCaseMeta.stratum ?? null,
      serverPassed: Boolean(cr?.passed),
      rubricValid: verdict.valid,
      rubricScore: verdict.score,
      violations: verdict.violations,
    });
  }

  return {
    total,
    passed,
    passRate: total > 0 ? Number((passed / total).toFixed(4)) : 0,
    avgScore: total > 0 ? Number((scoreSum / total).toFixed(4)) : 0,
    perCase,
  };
}
