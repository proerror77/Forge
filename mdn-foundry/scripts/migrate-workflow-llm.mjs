#!/usr/bin/env node
/**
 * Behavior-Preserving Workflow LLM Migration Tool (AIP Evolve Phase 1, Section 7.2 Step 6).
 *
 * Reads cognitive proposal workflows from a local JSON fixture or a loopback Foundry gateway
 * (`--foundry-url`, strictly read-only in default `--dry-run` mode), resolves the exact model,
 * systemPrompt, and optional noToolReminder that production runs today, and computes immutable
 * published revision plans with Foundry canonical digests and RFC 8785 JCS (`mdn-jcs-v1`)
 * plan digests.
 *
 * SAFETY BOUNDARIES:
 * - Defaults to `--dry-run` (read-only diff + digest report; ZERO writes).
 * - `--apply` is refused unless ALL explicit operator confirmation flags are supplied:
 *     `--apply --confirm-operator <name> --confirm-plan-digest <sha256:...>`
 *   plus `--allow-live-apply` when targeting a live loopback Foundry gateway.
 * - `ExternalDistributionProposalWorkflow` carries over its known `unmapped` fallback
 *   (`AIP_CONSULTATION_SYSTEM_PROMPT`) as-is during Phase 1 migration so zero behavior changes.
 *   Remediating it is strictly a separate explicit opt-in governed revision plan
 *   (`--plan external-distribution-fix`) requiring trial validation + owner approval evidence.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  AIP_CONSULTATION_SYSTEM_PROMPT,
  AIP_TOOL_NUDGE,
  DEFAULT_PROMOTED_AGENT_IDS,
  adaptPromotedPromptForFoundryTools,
  assertLoopbackHttpUrl,
  createPromotedPromptLoader,
  resolveSystemPromptForWorkflow,
} from '../implementation.mjs';

export const DEFAULT_MIGRATION_MODEL = Object.freeze({
  provider: 'deepseek',
  name: 'deepseek-flash',
});

export const EXPECTED_PRODUCTION_PROMOTED_RELEASE_PREFIXES = Object.freeze({
  consultation: '1bab2970',
  outreach: '4706cce1',
});

export const KNOWN_WORKFLOW_TARGET_TYPES = Object.freeze({
  AipCommunicationIntakeConsultationWorkflow: 'CommunicationIntake',
  OutreachFollowUpProposalWorkflow: 'OutreachThread',
  ExternalDistributionProposalWorkflow: 'WebPage',
  TailoredSalesCollateralProposalWorkflow: 'SalesCollateralRequest',
  PostMeetingFollowThroughProposalWorkflow: 'Evidence',
});

const OBJECT_PARAM_TARGET_TYPE_HINTS = Object.freeze({
  intake: 'CommunicationIntake',
  thread: 'OutreachThread',
  targetPage: 'WebPage',
  request: 'SalesCollateralRequest',
  evidence: 'Evidence',
});

const MODEL_IDENTIFIER_RE = /^[A-Za-z0-9_.:/-]{1,160}$/;
const SHA256_PREFIXED_RE = /^sha256:[0-9a-f]{64}$/;

/**
 * Dedicated system prompt for the FIRST GOVERNED FOLLOW-UP REVISION of
 * `ExternalDistributionProposalWorkflow` (explicit opt-in AFTER Phase 1 migration,
 * validated with `trial_workflow_step` and published with owner authorization).
 */
export const AIP_EXTERNAL_DISTRIBUTION_SYSTEM_PROMPT = [
  '你是 ManDoNothing（Operation Front）企业本体 MDNCompany 的受控站外分发（External Distribution）AIP 提案助手，运行在 Foundry 隔离 Scenario 沙箱内。',
  '你的职责是为 GEO / 官网实体共现内容在隔离 Scenario 中起草站外分发资产（DistributionAsset）与 Tier-2 外发草稿（ExternalDispatch），校验零保密信息与零 PII 泄露后提交独立审阅人把关（绝不自动外发或绕过 Scenario）。',
  '严格遵守以下执行顺序与合规红线：',
  '1. 所有 evaluate_function 和 apply_action 调用都必须携带用户载荷中提供的 scenarioId。',
  '2. 第一步：先通过 evaluate_function 读取目标 WebPage、关联 BuyerIntentCluster 与已有 DistributionAsset（使用 ListWebPages / ListBuyerIntentClusters / ListDistributionAssets），核验目标页面与引用素材的 dataScope 均严格属于 public_safe（严禁引用任何 client_confidential 或 executive_only 数据，严禁编造不存在的对象 ID 或公开链接）。',
  '3. 第二步：调用一次 apply_action，action="ProposeExternalDistribution"，在隔离 Scenario 中创建 pending_approval 状态的 DistributionAsset 与对应的 Tier-2 ExternalDispatch 暂存草稿，确保标题与草稿引用清晰、不含手机号/邮箱/证件号/密钥等敏感信息。',
  '4. 第三步：调用 evaluate_function，function="ValidateExternalDistributionProposal"，传入 {"targetPage": <用户载荷中的 object>} 校验 Scenario 变更满足零泄密、来源溯源与 Tier-2 暂存规范。',
  '5. 第四步：校验通过后立即调用 submit_workflow_proposal（参数 {}）提交独立审阅人把关，不要在提交后继续额外调用工具。',
].join('\n');

export const AIP_EXTERNAL_DISTRIBUTION_NO_TOOL_REMINDER =
  '请使用工具完成操作：先调 evaluate_function 读取目标页面与意图簇上下文，再调 apply_action(ProposeExternalDistribution) 与 evaluate_function(ValidateExternalDistributionProposal)，最后调 submit_workflow_proposal({})。';

export const EXTERNAL_DISTRIBUTION_DEFECT_CARRYOVER_CODE =
  'external_distribution_unmapped_consultation_prompt';

/**
 * Frozen Foundry internal canonical serialization (mirrors `packages/core/identity.ts`).
 * Keys are sorted with `localeCompare(..., 'en')` so digests match `workflow_revisions.body_digest`
 * and `workflow-model` event `configurationDigest` byte-for-byte.
 */
export function canonicalFoundryJson(value) {
  const normalize = (item) => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === 'object') {
      return Object.fromEntries(
        Object.entries(item)
          .filter(([, v]) => v !== undefined)
          .sort(([left], [right]) => left.localeCompare(right, 'en'))
          .map(([k, v]) => [k, normalize(v)]),
      );
    }
    return item;
  };
  return JSON.stringify(normalize(value));
}

export function foundryDigest(value) {
  return createHash('sha256').update(canonicalFoundryJson(value), 'utf8').digest('hex');
}

/**
 * RFC 8785 (JCS) canonical JSON (`mdn-jcs-v1`, mirrors `packages/core/canonical-json.ts`).
 */
export function jcsCanonicalJson(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error('RFC 8785 JCS does not permit non-finite numbers');
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(item => (item === undefined ? 'null' : jcsCanonicalJson(item))).join(',')}]`;
  }
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${jcsCanonicalJson(value[key])}`).join(',')}}`;
}

export function jcsDigest(value) {
  return `sha256:${createHash('sha256').update(jcsCanonicalJson(value), 'utf8').digest('hex')}`;
}

export function sha256Prefixed(text) {
  return `sha256:${createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')}`;
}

export function extractWorkflowBody(workflow) {
  return {
    name: workflow.name,
    description: typeof workflow.description === 'string' ? workflow.description : '',
    steps: Array.isArray(workflow.steps) ? structuredClone(workflow.steps) : [],
    ...(workflow.proposal ? { proposal: structuredClone(workflow.proposal) } : {}),
  };
}

export function diffJsonSnapshots(before, after, path = '') {
  if (before === after) return [];
  if (
    before !== null
    && after !== null
    && typeof before === 'object'
    && typeof after === 'object'
    && Array.isArray(before) === Array.isArray(after)
  ) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    const out = [];
    for (const key of keys) {
      const seg = key.replaceAll('~', '~0').replaceAll('/', '~1');
      const hasLeft = Object.hasOwn(before, key);
      const hasRight = Object.hasOwn(after, key);
      out.push(
        ...diffJsonSnapshots(
          hasLeft ? before[key] : undefined,
          hasRight ? after[key] : undefined,
          `${path}/${seg}`,
        ),
      );
    }
    return out;
  }
  return [
    {
      path: path || '/',
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
    },
  ];
}

export function resolveWorkflowTargetType(workflow, rules = [], targetTypesByName = {}) {
  if (targetTypesByName && typeof targetTypesByName[workflow.name] === 'string' && targetTypesByName[workflow.name].trim()) {
    return targetTypesByName[workflow.name].trim();
  }
  if (targetTypesByName && workflow.id && typeof targetTypesByName[workflow.id] === 'string' && targetTypesByName[workflow.id].trim()) {
    return targetTypesByName[workflow.id].trim();
  }
  if (typeof workflow.publication?.targetType === 'string' && workflow.publication.targetType.trim()) {
    return workflow.publication.targetType.trim();
  }
  if (typeof workflow.targetType === 'string' && workflow.targetType.trim()) {
    return workflow.targetType.trim();
  }
  if (Array.isArray(rules) && workflow.id) {
    const bound = rules.find(rule => rule && rule.workflow === workflow.id && typeof rule.query?.type === 'string');
    if (bound) return bound.query.type;
  }
  if (Object.hasOwn(KNOWN_WORKFLOW_TARGET_TYPES, workflow.name)) {
    return KNOWN_WORKFLOW_TARGET_TYPES[workflow.name];
  }
  const paramName = workflow.proposal?.validation?.objectParameter ?? workflow.proposal?.mergeObjectParameter;
  if (paramName && Object.hasOwn(OBJECT_PARAM_TARGET_TYPE_HINTS, paramName)) {
    return OBJECT_PARAM_TARGET_TYPE_HINTS[paramName];
  }
  throw new Error(
    `Unable to resolve targetType for cognitive workflow '${workflow.name}' (id=${workflow.id ?? 'unknown'}); supply targetTypes override or bind a rule`,
  );
}

/**
 * Synthesizes the exact cognitive prompt surface that Foundry's `AgentRuntime` passes to the
 * legacy driver so `resolveSystemPromptForWorkflow` selects the exact same branch as production.
 */
export function buildSyntheticLegacyPromptSurface(workflow, targetType) {
  return [
    'Use only the assigned Scenario and listed Ontology tools. Stage edits in order, read the resulting view, then call submit_workflow_proposal.',
    JSON.stringify({
      object: { type: targetType, id: 'migration-probe' },
      goal: workflow.proposal?.goal ?? '',
      ontology: {
        actions: workflow.proposal?.actions ?? [],
        functions: workflow.proposal?.functions ?? [],
      },
    }),
  ].join('\n');
}

function validateModelSpec(model) {
  if (
    !model
    || typeof model !== 'object'
    || typeof model.provider !== 'string'
    || typeof model.name !== 'string'
    || !MODEL_IDENTIFIER_RE.test(model.provider)
    || !MODEL_IDENTIFIER_RE.test(model.name)
  ) {
    throw new Error(`Invalid migration model specification: ${JSON.stringify(model)}`);
  }
  return Object.freeze({ provider: model.provider, name: model.name });
}

function normalizePromotedPromptEntry(workflowKey, entry, { verifyExpectedReleases = true } = {}) {
  if (!entry || typeof entry !== 'object') {
    throw new Error(`Invalid promoted prompt fixture entry for '${workflowKey}'`);
  }
  const releaseId = typeof entry.releaseId === 'string' && entry.releaseId.trim() ? entry.releaseId.trim() : null;
  const expectedPrefix = EXPECTED_PRODUCTION_PROMOTED_RELEASE_PREFIXES[workflowKey] ?? null;
  if (verifyExpectedReleases && expectedPrefix) {
    if (!releaseId || !releaseId.toLowerCase().startsWith(expectedPrefix.toLowerCase())) {
      throw new Error(
        `Promoted release mismatch for '${workflowKey}': expected prefix '${expectedPrefix}', got '${releaseId ?? 'null'}' (pass --allow-any-promoted-release to override)`,
      );
    }
  }
  let systemPrompt;
  let promptSha256 = null;
  let strippedLineCount = 0;
  if (entry.alreadyAdapted === true && typeof entry.systemPrompt === 'string' && entry.systemPrompt.trim()) {
    systemPrompt = entry.systemPrompt;
    promptSha256 = typeof entry.promptSha256 === 'string' ? entry.promptSha256 : sha256Prefixed(systemPrompt);
  } else {
    const rawPrompt = typeof entry.rawPrompt === 'string' ? entry.rawPrompt : entry.systemPrompt;
    const adapted = adaptPromotedPromptForFoundryTools(workflowKey, rawPrompt, {
      releaseId,
      agentId: entry.agentId ?? DEFAULT_PROMOTED_AGENT_IDS[workflowKey] ?? null,
      agentVersionId: entry.agentVersionId ?? null,
      version: entry.version ?? null,
    });
    systemPrompt = adapted.systemPrompt;
    promptSha256 = adapted.promptSha256;
    strippedLineCount = adapted.strippedLineCount;
  }
  return {
    source: 'mdn_agents_promoted',
    workflowKey,
    systemPrompt,
    releaseId,
    agentId: entry.agentId ?? DEFAULT_PROMOTED_AGENT_IDS[workflowKey] ?? null,
    agentVersionId: entry.agentVersionId ?? null,
    version: entry.version ?? null,
    candidateDigest: entry.candidateDigest ?? null,
    promptSha256,
    composedPromptSha256: sha256Prefixed(systemPrompt),
    strippedLineCount,
  };
}

async function resolvePromptForLegacyWorkflow(workflowKey, base, options) {
  const {
    promotedPrompts = null,
    promptLoader = null,
    allowInlineFallback = false,
    verifyExpectedReleases = true,
  } = options;

  const isPromotedKey = workflowKey === 'consultation' || workflowKey === 'outreach';
  if (!isPromotedKey) {
    return {
      source: 'inline_keyword_mapping',
      workflowKey,
      systemPrompt: base.systemPrompt,
      releaseId: null,
      agentId: null,
      agentVersionId: null,
      version: null,
      candidateDigest: null,
      promptSha256: sha256Prefixed(base.systemPrompt),
      composedPromptSha256: sha256Prefixed(base.systemPrompt),
    };
  }

  if (promotedPrompts && Object.hasOwn(promotedPrompts, workflowKey) && promotedPrompts[workflowKey]) {
    return normalizePromotedPromptEntry(workflowKey, promotedPrompts[workflowKey], {
      verifyExpectedReleases,
    });
  }

  if (promptLoader) {
    const resolved = await promptLoader.resolveForWorkflow(workflowKey, base.systemPrompt);
    if (resolved?.provenance?.source === 'mdn_agents_promoted') {
      const releaseId = resolved.provenance.releaseId ?? null;
      const expectedPrefix = EXPECTED_PRODUCTION_PROMOTED_RELEASE_PREFIXES[workflowKey] ?? null;
      if (verifyExpectedReleases && expectedPrefix) {
        if (!releaseId || !releaseId.toLowerCase().startsWith(expectedPrefix.toLowerCase())) {
          throw new Error(
            `Promoted release mismatch for '${workflowKey}': expected prefix '${expectedPrefix}', got '${releaseId ?? 'null'}' (pass --allow-any-promoted-release to override)`,
          );
        }
      }
      return {
        source: 'mdn_agents_promoted',
        workflowKey,
        systemPrompt: resolved.systemPrompt,
        releaseId,
        agentId: resolved.provenance.agentId ?? null,
        agentVersionId: resolved.provenance.agentVersionId ?? null,
        version: resolved.provenance.version ?? null,
        candidateDigest: resolved.provenance.candidateDigest ?? null,
        promptSha256: resolved.provenance.promptSha256 ?? null,
        composedPromptSha256: resolved.provenance.composedPromptSha256 ?? sha256Prefixed(resolved.systemPrompt),
      };
    }
    if (!allowInlineFallback) {
      throw new Error(
        `Failed to resolve promoted prompt for '${workflowKey}' (fallbackReason=${resolved?.provenance?.fallbackReason ?? 'unknown'}); refusing silent inline downgrade during migration (pass --allow-inline-fallback only if intentional)`,
      );
    }
  } else if (!allowInlineFallback) {
    throw new Error(
      `No promoted prompt source provided for '${workflowKey}' (pass --promoted-prompts-file, --agents-url, or --allow-inline-fallback)`,
    );
  }

  return {
    source: 'inline_fallback_explicit',
    workflowKey,
    systemPrompt: base.systemPrompt,
    releaseId: null,
    agentId: null,
    agentVersionId: null,
    version: null,
    candidateDigest: null,
    promptSha256: sha256Prefixed(base.systemPrompt),
    composedPromptSha256: sha256Prefixed(base.systemPrompt),
  };
}

/**
 * Build a deterministic, behavior-preserving Phase 1 migration plan across all cognitive
 * proposal workflows (Section 7.2 Step 6). Purely read-only; performs zero Foundry mutations.
 */
export async function buildBehaviorPreservingMigrationPlan({
  workflows,
  rules = [],
  targetTypesByName = {},
  model = DEFAULT_MIGRATION_MODEL,
  promotedPrompts = null,
  promptLoader = null,
  allowInlineFallback = false,
  verifyExpectedReleases = true,
  overwriteExistingLlm = false,
  ontologyRelease = null,
} = {}) {
  if (!Array.isArray(workflows)) {
    throw new Error('workflows must be an array');
  }
  const targetModel = validateModelSpec(model);
  const items = [];

  for (const workflow of workflows) {
    if (!workflow || typeof workflow !== 'object') continue;
    const beforeBody = extractWorkflowBody(workflow);
    const beforeBodyDigest = foundryDigest(beforeBody);

    if (!workflow.proposal) {
      items.push({
        workflowId: workflow.id ?? null,
        workflowName: workflow.name,
        currentRevision: workflow.revision ?? null,
        publishedRevision: workflow.publication?.revision ?? null,
        action: 'skipped_no_proposal',
        reason: 'Workflow has no cognitive proposal step',
        beforeBodyDigest,
        afterBodyDigest: beforeBodyDigest,
      });
      continue;
    }

    const targetType = resolveWorkflowTargetType(workflow, rules, targetTypesByName);
    const syntheticPrompt = buildSyntheticLegacyPromptSurface(workflow, targetType);
    const legacyBase = resolveSystemPromptForWorkflow(syntheticPrompt);
    const resolvedPrompt = await resolvePromptForLegacyWorkflow(legacyBase.workflowKey, legacyBase, {
      promotedPrompts,
      promptLoader,
      allowInlineFallback,
      verifyExpectedReleases,
    });

    // Preserve exact legacy noToolReminder when distinct from the generic driver default.
    // Unmapped workflows (including ExternalDistributionProposalWorkflow) omit noToolReminder so
    // the driver uses AIP_TOOL_NUDGE and canonical bytes stay minimal per docs/evolve-workflow-llm.md.
    const plannedLlm = {
      model: { provider: targetModel.provider, name: targetModel.name },
      systemPrompt: resolvedPrompt.systemPrompt,
      ...(legacyBase.nudge !== AIP_TOOL_NUDGE ? { noToolReminder: legacyBase.nudge } : {}),
    };
    const plannedLlmDigest = foundryDigest(plannedLlm);

    const isExternalDistributionCarryOver =
      workflow.name === 'ExternalDistributionProposalWorkflow'
      && legacyBase.workflowKey === 'unmapped'
      && plannedLlm.systemPrompt === AIP_CONSULTATION_SYSTEM_PROMPT;

    const defectCarryOver = isExternalDistributionCarryOver
      ? {
          carriedOverKnownDefect: true,
          defectCode: EXTERNAL_DISTRIBUTION_DEFECT_CARRYOVER_CODE,
          note: 'Per Section 7.2 Step 6, ExternalDistributionProposalWorkflow currently falls to unmapped and runs AIP_CONSULTATION_SYSTEM_PROMPT. Phase 1 migration carries it over as-is to preserve production behavior; remediate via the separate opt-in governed revision plan after trial validation and owner authorization.',
          followUpPlanFlag: '--plan external-distribution-fix',
        }
      : { carriedOverKnownDefect: false };

    const existingLlm = workflow.proposal.llm;
    const existingLlmDigest = existingLlm !== undefined ? foundryDigest(existingLlm) : null;
    const alreadyPublishedAtHead =
      workflow.publication?.revision !== undefined
      && Number(workflow.publication.revision) === Number(workflow.revision)
      && workflow.publication?.targetType === targetType;

    if (existingLlm !== undefined) {
      if (existingLlmDigest === plannedLlmDigest && alreadyPublishedAtHead) {
        items.push({
          workflowId: workflow.id ?? null,
          workflowName: workflow.name,
          proposalName: workflow.proposal.name,
          targetType,
          legacyWorkflowKey: legacyBase.workflowKey,
          currentRevision: workflow.revision ?? null,
          publishedRevision: workflow.publication?.revision ?? null,
          nextRevision: workflow.revision ?? null,
          action: 'unchanged',
          publishRequired: false,
          reason: 'Published revision already carries the exact target proposal.llm configuration',
          promptSource: resolvedPrompt.source,
          promotedReleaseId: resolvedPrompt.releaseId,
          beforeBodyDigest,
          afterBodyDigest: beforeBodyDigest,
          llmConfigurationDigest: plannedLlmDigest,
          promptSha256: resolvedPrompt.composedPromptSha256,
          hasExplicitNoToolReminder: Object.hasOwn(plannedLlm, 'noToolReminder'),
          defectCarryOver,
          changes: [],
        });
        continue;
      }
      if (existingLlmDigest === plannedLlmDigest && !alreadyPublishedAtHead) {
        items.push({
          workflowId: workflow.id ?? null,
          workflowName: workflow.name,
          proposalName: workflow.proposal.name,
          targetType,
          legacyWorkflowKey: legacyBase.workflowKey,
          currentRevision: workflow.revision ?? null,
          publishedRevision: workflow.publication?.revision ?? null,
          nextRevision: workflow.revision ?? null,
          action: 'publish_only',
          publishRequired: true,
          reason: 'Current draft already carries the target proposal.llm configuration; publish exact revision only',
          promptSource: resolvedPrompt.source,
          promotedReleaseId: resolvedPrompt.releaseId,
          beforeBodyDigest,
          afterBodyDigest: beforeBodyDigest,
          llmConfigurationDigest: plannedLlmDigest,
          promptSha256: resolvedPrompt.composedPromptSha256,
          hasExplicitNoToolReminder: Object.hasOwn(plannedLlm, 'noToolReminder'),
          defectCarryOver,
          changes: [],
          savePayload: null,
          publishPayload: {
            id: workflow.id ?? null,
            revision: workflow.revision ?? null,
            targetType,
          },
        });
        continue;
      }
      if (!overwriteExistingLlm) {
        items.push({
          workflowId: workflow.id ?? null,
          workflowName: workflow.name,
          proposalName: workflow.proposal.name,
          targetType,
          legacyWorkflowKey: legacyBase.workflowKey,
          currentRevision: workflow.revision ?? null,
          publishedRevision: workflow.publication?.revision ?? null,
          nextRevision: workflow.revision ?? null,
          action: 'skipped_already_configured',
          publishRequired: false,
          reason:
            'Workflow already defines a distinct proposal.llm configuration (possible evolved revision); refusing to overwrite without --overwrite-existing-llm',
          existingLlmDigest,
          plannedLlmDigest,
          beforeBodyDigest,
          afterBodyDigest: beforeBodyDigest,
          defectCarryOver,
          changes: [],
        });
        continue;
      }
    }

    const afterBody = {
      ...beforeBody,
      proposal: {
        ...beforeBody.proposal,
        llm: plannedLlm,
      },
    };
    const afterBodyDigest = foundryDigest(afterBody);
    const rawDiff = diffJsonSnapshots(beforeBody, afterBody);
    // Redact full prompt/reminder text from concise diff summaries while exposing digests and lengths
    const summarizeLlmValue = (val) => {
      if (typeof val === 'string') {
        return { length: val.length, sha256: sha256Prefixed(val) };
      }
      if (val && typeof val === 'object' && Object.hasOwn(val, 'systemPrompt')) {
        return {
          model: val.model,
          systemPromptLength: val.systemPrompt.length,
          systemPromptSha256: sha256Prefixed(val.systemPrompt),
          ...(Object.hasOwn(val, 'noToolReminder')
            ? {
                noToolReminderLength: val.noToolReminder.length,
                noToolReminderSha256: sha256Prefixed(val.noToolReminder),
              }
            : { noToolReminder: null }),
          configurationDigest: foundryDigest(val),
        };
      }
      return val;
    };
    const redactedChanges = rawDiff.map((change) => ({
      path: change.path,
      operation: change.before === undefined ? 'add' : change.after === undefined ? 'remove' : 'replace',
      ...(change.path === '/proposal/llm' || change.path.startsWith('/proposal/llm/')
        ? {
            ...(change.before !== undefined ? { beforeSummary: summarizeLlmValue(change.before) } : {}),
            ...(change.after !== undefined ? { afterSummary: summarizeLlmValue(change.after) } : {}),
          }
        : {}),
    }));

    const unreviewedDraftWarning =
      workflow.publication?.revision !== undefined
      && Number(workflow.publication.revision) !== Number(workflow.revision);

    const nextRevision = Number.isInteger(workflow.revision) ? workflow.revision + 1 : 1;
    items.push({
      workflowId: workflow.id ?? null,
      workflowName: workflow.name,
      proposalName: workflow.proposal.name,
      targetType,
      legacyWorkflowKey: legacyBase.workflowKey,
      currentRevision: workflow.revision ?? null,
      publishedRevision: workflow.publication?.revision ?? null,
      unreviewedDraftWarning,
      nextRevision,
      action: 'migrate',
      publishRequired: true,
      promptSource: resolvedPrompt.source,
      promotedReleaseId: resolvedPrompt.releaseId,
      promotedAgentId: resolvedPrompt.agentId,
      promotedAgentVersionId: resolvedPrompt.agentVersionId,
      promotedCandidateDigest: resolvedPrompt.candidateDigest,
      beforeBodyDigest,
      afterBodyDigest,
      llmConfigurationDigest: plannedLlmDigest,
      promptSha256: resolvedPrompt.composedPromptSha256,
      hasExplicitNoToolReminder: Object.hasOwn(plannedLlm, 'noToolReminder'),
      defectCarryOver,
      changes: redactedChanges,
      savePayload: {
        ...(workflow.id ? { id: workflow.id } : {}),
        revision: workflow.revision ?? 0,
        ...afterBody,
      },
      publishPayload: {
        id: workflow.id ?? null,
        revision: nextRevision,
        targetType,
      },
    });
  }

  const digestInput = {
    planKind: 'phase1_behavior_preserving_workflow_llm_migration',
    digestContract: 'mdn-jcs-v1',
    ontologyRelease,
    model: targetModel,
    items: items.map(item => ({
      workflowId: item.workflowId,
      workflowName: item.workflowName,
      targetType: item.targetType ?? null,
      action: item.action,
      currentRevision: item.currentRevision,
      nextRevision: item.nextRevision ?? null,
      beforeBodyDigest: item.beforeBodyDigest,
      afterBodyDigest: item.afterBodyDigest,
      llmConfigurationDigest: item.llmConfigurationDigest ?? null,
      defectCarryOver: item.defectCarryOver?.carriedOverKnownDefect ?? false,
    })),
  };
  const planDigest = jcsDigest(digestInput);

  const summary = {
    totalWorkflows: items.length,
    cognitiveWorkflows: items.filter(i => i.action !== 'skipped_no_proposal').length,
    toMigrate: items.filter(i => i.action === 'migrate').length,
    publishOnly: items.filter(i => i.action === 'publish_only').length,
    unchanged: items.filter(i => i.action === 'unchanged').length,
    skippedAlreadyConfigured: items.filter(i => i.action === 'skipped_already_configured').length,
    skippedNoProposal: items.filter(i => i.action === 'skipped_no_proposal').length,
    carriedOverKnownDefects: items.filter(i => i.defectCarryOver?.carriedOverKnownDefect).map(i => i.workflowName),
  };

  return {
    planKind: 'phase1_behavior_preserving_workflow_llm_migration',
    digestContract: 'mdn-jcs-v1',
    planDigest,
    ontologyRelease,
    model: targetModel,
    summary,
    items,
  };
}

/**
 * Explicit opt-in plan for the FIRST GOVERNED FOLLOW-UP REVISION after Phase 1 migration:
 * remediates `ExternalDistributionProposalWorkflow` by replacing its carried-over
 * `AIP_CONSULTATION_SYSTEM_PROMPT` with the dedicated `AIP_EXTERNAL_DISTRIBUTION_SYSTEM_PROMPT`.
 *
 * NEVER invoked during default Phase 1 behavior-preserving migration; produces a Phase-4-compatible
 * `workflow_revision` artifact requiring trial validation + owner approval before publication.
 */
export function buildExternalDistributionGovernedRevisionPlan(workflow, {
  model = DEFAULT_MIGRATION_MODEL,
  systemPrompt = AIP_EXTERNAL_DISTRIBUTION_SYSTEM_PROMPT,
  noToolReminder = AIP_EXTERNAL_DISTRIBUTION_NO_TOOL_REMINDER,
  targetType = 'WebPage',
  targetOntology = 'MDNCompany',
  ontologyRelease = null,
} = {}) {
  if (!workflow || typeof workflow !== 'object' || workflow.name !== 'ExternalDistributionProposalWorkflow') {
    throw new Error('Governed ExternalDistribution fix plan requires ExternalDistributionProposalWorkflow');
  }
  if (!workflow.proposal) {
    throw new Error('ExternalDistributionProposalWorkflow is missing its cognitive proposal step');
  }
  const targetModel = validateModelSpec(model);
  if (typeof systemPrompt !== 'string' || !systemPrompt.trim()) {
    throw new Error('Candidate systemPrompt must be a non-blank string');
  }
  if (noToolReminder !== undefined && (typeof noToolReminder !== 'string' || !/\S/.test(noToolReminder))) {
    throw new Error('Candidate noToolReminder must be a non-blank string when provided');
  }

  const baseBody = extractWorkflowBody(workflow);
  const baseBodyDigest = foundryDigest(baseBody);
  const baseRevision = workflow.publication?.revision ?? workflow.revision ?? 1;
  const candidateRevision = (Number.isInteger(workflow.revision) ? workflow.revision : baseRevision) + 1;

  const candidateLlm = {
    model: { provider: targetModel.provider, name: targetModel.name },
    systemPrompt,
    ...(noToolReminder !== undefined ? { noToolReminder } : {}),
  };
  const candidateBody = {
    ...baseBody,
    proposal: {
      ...baseBody.proposal,
      llm: candidateLlm,
    },
  };
  const candidateBodyDigest = foundryDigest(candidateBody);
  const candidateLlmDigest = foundryDigest(candidateLlm);

  // Aligns 1:1 with cross-repo `workflow_revision` artifact contract (`mdn-fde-modes-v1` / `mdn-jcs-v1`)
  const artifact = {
    kind: 'workflow_revision',
    workflowId: workflow.id ?? null,
    baseRevision,
    candidateRevision,
    targetType,
    target_ontology: targetOntology,
    candidateStepConfig: {
      stepId: workflow.proposal.name,
      llm: candidateLlm,
      goal: workflow.proposal.goal,
    },
  };
  const artifactDigest = jcsDigest(artifact);

  const planDigest = jcsDigest({
    planKind: 'governed_external_distribution_followup_revision',
    digestContract: 'mdn-jcs-v1',
    ontologyRelease,
    artifactDigest,
  });

  return {
    planKind: 'governed_external_distribution_followup_revision',
    artifactKind: 'workflow_revision',
    digestContract: 'mdn-jcs-v1',
    planDigest,
    artifactDigest,
    ontologyRelease,
    remediatesDefectCode: EXTERNAL_DISTRIBUTION_DEFECT_CARRYOVER_CODE,
    governanceGates: Object.freeze({
      requiresTrialValidation: true,
      requiresOwnerAuthorization: true,
      fourEyesApproverDistinctFromRequester: true,
      staleBaseFailsClosed: true,
      recommendedTrialModel: { provider: targetModel.provider, name: targetModel.name },
    }),
    artifact,
    summary: {
      workflowId: workflow.id ?? null,
      workflowName: workflow.name,
      targetType,
      baseRevision,
      candidateRevision,
      baseBodyDigest,
      candidateBodyDigest,
      baseLlmDigest: workflow.proposal.llm ? foundryDigest(workflow.proposal.llm) : null,
      candidateLlmDigest,
      candidatePromptSha256: sha256Prefixed(systemPrompt),
      candidateNoToolReminderSha256: noToolReminder ? sha256Prefixed(noToolReminder) : null,
    },
    savePayload: {
      ...(workflow.id ? { id: workflow.id } : {}),
      revision: workflow.revision ?? baseRevision,
      ...candidateBody,
    },
    publishPayload: {
      id: workflow.id ?? null,
      revision: candidateRevision,
      targetType,
    },
  };
}

function createLoopbackFoundryClient(baseUrl, token) {
  const safeBase = assertLoopbackHttpUrl(baseUrl, 'foundryUrl');
  async function request(path, body) {
    const res = await fetch(`${safeBase}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      throw new Error(`Foundry ${path} HTTP ${res.status}: ${typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data)}`);
    }
    return data;
  }
  return {
    baseUrl: safeBase,
    health: () => request('/health'),
    service: (op, body = {}) => request(`/ontology/services/${op}`, body),
  };
}

function resolveOperatorTokenFromEnvOrFile({ token, tokensFile } = {}) {
  if (typeof token === 'string' && token.trim()) return token.trim();
  if (typeof process.env.MDN_OPERATOR_TOKEN === 'string' && process.env.MDN_OPERATOR_TOKEN.trim()) {
    return process.env.MDN_OPERATOR_TOKEN.trim();
  }
  const home = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const candidate = resolve(tokensFile ?? process.env.MDN_COMPANY_TOKENS_FILE ?? join(home, 'tokens.json'));
  if (existsSync(candidate)) {
    const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
    const resolved = parsed?.tokens?.operator?.token ?? parsed?.tokens?.['sonic-operator']?.token ?? null;
    if (typeof resolved === 'string' && resolved.trim().length >= 16) return resolved.trim();
  }
  throw new Error('Missing Foundry operator token (supply --token, MDN_OPERATOR_TOKEN, or --tokens-file)');
}

/**
 * Apply a precomputed behavior-preserving migration plan against a Foundry client.
 * Fails closed unless explicit operator confirmation AND exact planDigest match are provided.
 */
export async function applyMigrationPlan(client, plan, {
  confirmOperator,
  confirmPlanDigest,
  allowLiveApply = false,
  isProductionGateway = false,
} = {}) {
  if (!plan || plan.planKind !== 'phase1_behavior_preserving_workflow_llm_migration') {
    throw new Error('applyMigrationPlan requires a phase1_behavior_preserving_workflow_llm_migration plan');
  }
  if (typeof confirmOperator !== 'string' || !confirmOperator.trim()) {
    throw new Error('Refusing --apply without --confirm-operator <operator-id>');
  }
  if (typeof confirmPlanDigest !== 'string' || confirmPlanDigest.trim() !== plan.planDigest) {
    throw new Error(
      `Refusing --apply: --confirm-plan-digest mismatch (expected '${plan.planDigest}', got '${String(confirmPlanDigest ?? '')}')`,
    );
  }
  if (isProductionGateway && !allowLiveApply) {
    throw new Error(
      'Refusing --apply against live production Foundry port without explicit --allow-live-apply operator flag',
    );
  }

  const applied = [];
  for (const item of plan.items) {
    if (item.action === 'migrate') {
      const saved = await client.service('save_workflow', item.savePayload);
      const published = await client.service('publish_workflow', {
        id: saved.id,
        revision: saved.revision,
        targetType: item.targetType,
      });
      applied.push({
        workflowId: saved.id,
        workflowName: item.workflowName,
        action: 'migrated_and_published',
        previousRevision: item.currentRevision,
        publishedRevision: published.revision ?? saved.revision,
        targetType: item.targetType,
        afterBodyDigest: item.afterBodyDigest,
        llmConfigurationDigest: item.llmConfigurationDigest,
      });
    } else if (item.action === 'publish_only') {
      const published = await client.service('publish_workflow', item.publishPayload);
      applied.push({
        workflowId: item.workflowId,
        workflowName: item.workflowName,
        action: 'published_existing_revision',
        previousRevision: item.publishedRevision,
        publishedRevision: published.revision ?? item.currentRevision,
        targetType: item.targetType,
        afterBodyDigest: item.afterBodyDigest,
        llmConfigurationDigest: item.llmConfigurationDigest,
      });
    }
  }

  // Independent readback verification after apply
  const [workflowsAfter, publishedAfter] = await Promise.all([
    client.service('workflows', {}),
    client.service('published_workflows', {}),
  ]);
  const wfById = new Map((workflowsAfter.items ?? []).map(w => [w.id, w]));
  const publishedSet = new Set(
    (publishedAfter.items ?? []).map(p => `${p.id}@r${p.revision}:${p.targetType}`),
  );

  const readback = applied.map((entry) => {
    const current = wfById.get(entry.workflowId);
    const currentDigest = current ? foundryDigest(extractWorkflowBody(current)) : null;
    const pointerMatches =
      current?.publication?.revision === entry.publishedRevision
      && current?.publication?.targetType === entry.targetType;
    const visibleInPublishedList = publishedSet.has(
      `${entry.workflowId}@r${entry.publishedRevision}:${entry.targetType}`,
    );
    const digestMatches = currentDigest === entry.afterBodyDigest;
    const verified = Boolean(current && pointerMatches && visibleInPublishedList && digestMatches);
    return {
      workflowId: entry.workflowId,
      workflowName: entry.workflowName,
      verified,
      pointerMatches,
      visibleInPublishedList,
      digestMatches,
      observedRevision: current?.publication?.revision ?? null,
      observedBodyDigest: currentDigest,
    };
  });

  if (readback.some(r => !r.verified)) {
    throw new Error(`Post-apply readback verification failed: ${JSON.stringify(readback)}`);
  }

  return {
    mode: 'apply',
    planDigest: plan.planDigest,
    operator: confirmOperator.trim(),
    appliedAt: new Date().toISOString(),
    applied,
    readback,
  };
}

/**
 * Apply the explicit opt-in governed ExternalDistribution follow-up revision.
 * Fails closed unless trial validation receipt digest, independent approval ID, operator confirmation,
 * and exact planDigest match are ALL supplied.
 */
export async function applyGovernedExternalDistributionPlan(client, plan, {
  confirmOperator,
  confirmPlanDigest,
  confirmGovernedTrialApproved = false,
  trialReceiptDigest,
  approvalId,
  allowLiveApply = false,
  isProductionGateway = false,
} = {}) {
  if (!plan || plan.planKind !== 'governed_external_distribution_followup_revision') {
    throw new Error('Expected a governed_external_distribution_followup_revision plan');
  }
  if (!confirmGovernedTrialApproved) {
    throw new Error(
      'Refusing governed ExternalDistribution revision apply without --confirm-governed-trial-approved',
    );
  }
  if (typeof trialReceiptDigest !== 'string' || !SHA256_PREFIXED_RE.test(trialReceiptDigest.trim())) {
    throw new Error('Refusing governed apply without valid --trial-receipt-digest sha256:<64-hex>');
  }
  if (typeof approvalId !== 'string' || !approvalId.trim()) {
    throw new Error('Refusing governed apply without --approval-id <independent-approval-id>');
  }
  if (typeof confirmOperator !== 'string' || !confirmOperator.trim()) {
    throw new Error('Refusing governed apply without --confirm-operator <operator-id>');
  }
  if (typeof confirmPlanDigest !== 'string' || confirmPlanDigest.trim() !== plan.planDigest) {
    throw new Error(
      `Refusing governed apply: --confirm-plan-digest mismatch (expected '${plan.planDigest}', got '${String(confirmPlanDigest ?? '')}')`,
    );
  }
  if (isProductionGateway && !allowLiveApply) {
    throw new Error(
      'Refusing --apply against live production Foundry port without explicit --allow-live-apply operator flag',
    );
  }

  const saved = await client.service('save_workflow', plan.savePayload);
  const published = await client.service('publish_workflow', {
    id: saved.id,
    revision: saved.revision,
    targetType: plan.publishPayload.targetType,
  });

  return {
    mode: 'apply_governed_followup',
    planDigest: plan.planDigest,
    artifactDigest: plan.artifactDigest,
    operator: confirmOperator.trim(),
    approvalId: approvalId.trim(),
    trialReceiptDigest: trialReceiptDigest.trim(),
    appliedAt: new Date().toISOString(),
    workflowId: saved.id,
    publishedRevision: published.revision ?? saved.revision,
    targetType: plan.publishPayload.targetType,
  };
}

export function parseCliArgs(argv) {
  const opts = {
    mode: 'dry-run',
    plan: 'phase1-migration',
    fixture: null,
    foundryUrl: 'http://127.0.0.1:4780',
    token: null,
    tokensFile: null,
    agentsUrl: null,
    agentsToken: null,
    agentsTenantId: null,
    promotedPromptsFile: null,
    provider: DEFAULT_MIGRATION_MODEL.provider,
    model: DEFAULT_MIGRATION_MODEL.name,
    allowInlineFallback: false,
    verifyExpectedReleases: true,
    overwriteExistingLlm: false,
    confirmOperator: null,
    confirmPlanDigest: null,
    allowLiveApply: false,
    confirmGovernedTrialApproved: false,
    trialReceiptDigest: null,
    approvalId: null,
    outputJson: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--dry-run') {
      opts.mode = 'dry-run';
    } else if (arg === '--apply') {
      opts.mode = 'apply';
    } else if (arg === '--plan') {
      if (!next) throw new Error('--plan requires a value (phase1-migration|external-distribution-fix)');
      opts.plan = next;
      i += 1;
    } else if (arg === '--governed-fix-external-distribution') {
      opts.plan = 'external-distribution-fix';
    } else if (arg === '--fixture') {
      if (!next) throw new Error('--fixture requires a file path');
      opts.fixture = resolve(next);
      i += 1;
    } else if (arg === '--foundry-url') {
      if (!next) throw new Error('--foundry-url requires a loopback http:// URL');
      opts.foundryUrl = next;
      i += 1;
    } else if (arg === '--token') {
      if (!next) throw new Error('--token requires a value');
      opts.token = next;
      i += 1;
    } else if (arg === '--tokens-file') {
      if (!next) throw new Error('--tokens-file requires a path');
      opts.tokensFile = resolve(next);
      i += 1;
    } else if (arg === '--agents-url') {
      if (!next) throw new Error('--agents-url requires a loopback http:// URL');
      opts.agentsUrl = next;
      i += 1;
    } else if (arg === '--agents-token') {
      if (!next) throw new Error('--agents-token requires a value');
      opts.agentsToken = next;
      i += 1;
    } else if (arg === '--agents-tenant-id') {
      if (!next) throw new Error('--agents-tenant-id requires a value');
      opts.agentsTenantId = next;
      i += 1;
    } else if (arg === '--promoted-prompts-file') {
      if (!next) throw new Error('--promoted-prompts-file requires a file path');
      opts.promotedPromptsFile = resolve(next);
      i += 1;
    } else if (arg === '--provider') {
      if (!next) throw new Error('--provider requires a value');
      opts.provider = next;
      i += 1;
    } else if (arg === '--model') {
      if (!next) throw new Error('--model requires a value');
      opts.model = next;
      i += 1;
    } else if (arg === '--allow-inline-fallback') {
      opts.allowInlineFallback = true;
    } else if (arg === '--allow-any-promoted-release') {
      opts.verifyExpectedReleases = false;
    } else if (arg === '--overwrite-existing-llm') {
      opts.overwriteExistingLlm = true;
    } else if (arg === '--confirm-operator') {
      if (!next) throw new Error('--confirm-operator requires an operator identifier');
      opts.confirmOperator = next;
      i += 1;
    } else if (arg === '--confirm-plan-digest') {
      if (!next) throw new Error('--confirm-plan-digest requires a sha256:... digest');
      opts.confirmPlanDigest = next;
      i += 1;
    } else if (arg === '--allow-live-apply') {
      opts.allowLiveApply = true;
    } else if (arg === '--confirm-governed-trial-approved') {
      opts.confirmGovernedTrialApproved = true;
    } else if (arg === '--trial-receipt-digest') {
      if (!next) throw new Error('--trial-receipt-digest requires sha256:<64-hex>');
      opts.trialReceiptDigest = next;
      i += 1;
    } else if (arg === '--approval-id') {
      if (!next) throw new Error('--approval-id requires a value');
      opts.approvalId = next;
      i += 1;
    } else if (arg === '--output-json') {
      if (!next) throw new Error('--output-json requires a file path');
      opts.outputJson = resolve(next);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (!['phase1-migration', 'external-distribution-fix'].includes(opts.plan)) {
    throw new Error(`Unsupported --plan '${opts.plan}': expected phase1-migration or external-distribution-fix`);
  }
  return opts;
}

function isProductionFoundryUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.port === '4780';
  } catch {
    return false;
  }
}

export async function runCli(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    return {
      help: [
        'Usage: node mdn-foundry/scripts/migrate-workflow-llm.mjs [options]',
        '  --dry-run                                 Default read-only mode (diff + digest report, ZERO mutations)',
        '  --apply                                   Apply plan (requires --confirm-operator + --confirm-plan-digest)',
        '  --plan <phase1-migration|external-distribution-fix>',
        '  --fixture <path.json>                     Offline JSON fixture containing workflows, rules, promotedPrompts',
        '  --foundry-url <http://127.0.0.1:4780>     Loopback Foundry gateway URL (read-only unless --apply)',
        '  --promoted-prompts-file <path.json>       JSON map of promoted prompts for consultation & outreach',
        '  --agents-url <http://127.0.0.1:8787>      Loopback MDN-Agents URL to read promoted releases (1bab2970, 4706cce1)',
        '  --provider <deepseek> --model <deepseek-flash>',
        '  --confirm-operator <name>                 Required for --apply',
        '  --confirm-plan-digest <sha256:...>        Must match prior --dry-run planDigest for --apply',
        '  --allow-live-apply                        Required in addition when applying to port :4780',
        '  --confirm-governed-trial-approved --trial-receipt-digest <sha256:...> --approval-id <id>',
      ].join('\n'),
    };
  }

  let workflows;
  let rules = [];
  let targetTypesByName = {};
  let promotedPrompts = null;
  let ontologyRelease = null;
  let foundryClient = null;

  if (opts.fixture) {
    const fixtureData = JSON.parse(readFileSync(opts.fixture, 'utf8'));
    workflows = Array.isArray(fixtureData) ? fixtureData : fixtureData.workflows ?? [];
    rules = fixtureData.rules ?? [];
    targetTypesByName = fixtureData.targetTypesByName ?? {};
    promotedPrompts = fixtureData.promotedPrompts ?? null;
    ontologyRelease = fixtureData.ontologyRelease ?? null;
  } else {
    const token = resolveOperatorTokenFromEnvOrFile({ token: opts.token, tokensFile: opts.tokensFile });
    foundryClient = createLoopbackFoundryClient(opts.foundryUrl, token);
    const [health, wfRes, rulesRes] = await Promise.all([
      foundryClient.health(),
      foundryClient.service('workflows', {}),
      foundryClient.service('rules', {}),
    ]);
    ontologyRelease = health?.ontologyRelease ?? null;
    workflows = wfRes?.items ?? [];
    rules = rulesRes?.items ?? [];
  }

  if (opts.promotedPromptsFile) {
    promotedPrompts = JSON.parse(readFileSync(opts.promotedPromptsFile, 'utf8'));
  }

  let promptLoader = null;
  if (!promotedPrompts && opts.agentsUrl) {
    promptLoader = createPromotedPromptLoader({
      baseUrl: assertLoopbackHttpUrl(opts.agentsUrl, 'agentsUrl'),
      ...(opts.agentsToken ? { token: opts.agentsToken } : {}),
      ...(opts.agentsTenantId ? { tenantId: opts.agentsTenantId } : {}),
    });
  }

  const model = { provider: opts.provider, name: opts.model };
  let output;

  if (opts.plan === 'external-distribution-fix') {
    const targetWf = workflows.find(w => w?.name === 'ExternalDistributionProposalWorkflow');
    if (!targetWf) {
      throw new Error('ExternalDistributionProposalWorkflow not found in workflow source');
    }
    const targetType = resolveWorkflowTargetType(targetWf, rules, targetTypesByName);
    const plan = buildExternalDistributionGovernedRevisionPlan(targetWf, {
      model,
      targetType,
      ontologyRelease,
    });
    if (opts.mode === 'dry-run') {
      output = { mode: 'dry-run', ...plan };
    } else {
      if (!foundryClient) {
        throw new Error('Cannot --apply against an offline --fixture; specify a loopback --foundry-url');
      }
      output = await applyGovernedExternalDistributionPlan(foundryClient, plan, {
        confirmOperator: opts.confirmOperator,
        confirmPlanDigest: opts.confirmPlanDigest,
        confirmGovernedTrialApproved: opts.confirmGovernedTrialApproved,
        trialReceiptDigest: opts.trialReceiptDigest,
        approvalId: opts.approvalId,
        allowLiveApply: opts.allowLiveApply,
        isProductionGateway: isProductionFoundryUrl(opts.foundryUrl),
      });
    }
  } else {
    const plan = await buildBehaviorPreservingMigrationPlan({
      workflows,
      rules,
      targetTypesByName,
      model,
      promotedPrompts,
      promptLoader,
      allowInlineFallback: opts.allowInlineFallback,
      verifyExpectedReleases: opts.verifyExpectedReleases,
      overwriteExistingLlm: opts.overwriteExistingLlm,
      ontologyRelease,
    });
    if (opts.mode === 'dry-run') {
      output = { mode: 'dry-run', ...plan };
    } else {
      if (!foundryClient) {
        throw new Error('Cannot --apply against an offline --fixture; specify a loopback --foundry-url');
      }
      output = await applyMigrationPlan(foundryClient, plan, {
        confirmOperator: opts.confirmOperator,
        confirmPlanDigest: opts.confirmPlanDigest,
        allowLiveApply: opts.allowLiveApply,
        isProductionGateway: isProductionFoundryUrl(opts.foundryUrl),
      });
    }
  }

  if (opts.outputJson) {
    writeFileSync(opts.outputJson, JSON.stringify(output, null, 2), 'utf8');
  }
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2))
    .then((result) => {
      if (result?.help) {
        console.log(result.help);
      } else {
        console.log(JSON.stringify(result, null, 2));
      }
    })
    .catch((err) => {
      console.error(err?.stack || err?.message || err);
      process.exit(1);
    });
}
