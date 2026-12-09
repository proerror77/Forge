#!/usr/bin/env node
/**
 * Real Gate 1 Live E2E Verification for :8787 Promoted CRM Evolve Prompts.
 *
 * SAFETY & ZERO-MUTATION GUARANTEES:
 *   1. Reads REAL live promoted releases/versions from http://127.0.0.1:8787 (strictly GET).
 *   2. Calls REAL DeepSeek API via `createDeepSeekAgentDriver()` using the composed promoted prompts.
 *   3. Executes REAL `mdn-foundry/implementation.mjs` handlers (`Get*Context`, `Propose*`, `Validate*`)
 *      and REAL Foundry Ontology JSON Schemas (`additionalProperties: false`) inside an isolated
 *      in-memory Scenario sandbox — ZERO :4780 writes, ZERO :8787 writes, ZERO external sends!
 *   4. Uses strictly synthetic non-PII fixtures and independently verifies :4780 production
 *      workflows remain unchanged before and after execution.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import {
  AIP_CONSULTATION_SYSTEM_PROMPT,
  AIP_OUTREACH_FOLLOWUP_SYSTEM_PROMPT,
  DEFAULT_PROMOTED_AGENT_IDS,
  createDeepSeekAgentDriver,
  createPromotedPromptLoader,
} from './promoted-prompt-loader.mjs';
import { register as registerMdnImplementation } from '../implementation.mjs';
import { crmActionTypes } from '../ontology/crm-and-outreach.mjs';
import { createReadOnlyFoundryClient } from './dataset-builder.mjs';
import { PINNED_PRODUCTION_WORKFLOWS } from './verify-readback.mjs';
import { countWechatSentences, WECHAT_FORBIDDEN_FORMAL_PHRASES } from './rubrics.mjs';
import { assertNoSensitiveLeakage } from './pii-guard.mjs';

export const EXPECTED_ACTIVE_RELEASES = Object.freeze({
  consultation: Object.freeze({
    agentId: DEFAULT_PROMOTED_AGENT_IDS.consultation,
    releaseId: '1bab2970-1d9e-4996-8dc1-5d00fd69988e',
    agentVersionId: 'b1ca40ac-8145-4bd2-bba6-55cbc4f60840',
    version: 3,
    promptSha256: 'sha256:3dd83e46041af52e013b0bdbce0844d0cf709b86645f6ea874cd2600a8526d0b',
    candidateDigest: 'sha256:6c3a5aaf3c1fa23df8f7337b2b1f9c1a6f0413e39a2337690b1ce9c024ca283a',
  }),
  outreach: Object.freeze({
    agentId: DEFAULT_PROMOTED_AGENT_IDS.outreach,
    releaseId: '4706cce1-113d-4178-9b84-794c427bb190',
    agentVersionId: '969f17d8-9ae8-4886-9166-cb2155a9cccc',
    version: 2,
    promptSha256: 'sha256:97936d4fca90711a8ec031dc36dd7c2a5fc66b84b696597b1e514847c0f2177b',
    candidateDigest: 'sha256:c0422da67bbc7502bac399e0a6d5583ce4df2d9e741d5a212a3c88b7d3e1efda',
  }),
});

const CONSULTATION_ACTION_DEF = crmActionTypes.find(
  (a) => a.apiName === 'ProposeCommunicationIntakeConsultation',
);
const OUTREACH_ACTION_DEF = crmActionTypes.find(
  (a) => a.apiName === 'ProposeOutreachFollowUp',
);

/**
 * Strict JSON Schema validator matching Foundry Ontology Action parameter enforcement
 * (`additionalProperties: false`, required keys, exact types, enums, min/max lengths & bounds).
 */
export function validateAgainstOntologySchema(value, schema, path = 'input') {
  const errors = [];
  if (!schema || typeof schema !== 'object') return errors;

  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${path}: expected object, got ${value === null ? 'null' : typeof value}`);
      return errors;
    }
    const props = schema.properties ?? {};
    for (const reqKey of schema.required ?? []) {
      if (value[reqKey] === undefined) {
        errors.push(`${path}.${reqKey}: required property missing`);
      }
    }
    for (const [k, v] of Object.entries(value)) {
      if (!Object.hasOwn(props, k)) {
        if (schema.additionalProperties === false) {
          errors.push(`${path}.${k}: unexpected additional property`);
        }
        continue;
      }
      errors.push(...validateAgainstOntologySchema(v, props[k], `${path}.${k}`));
    }
    return errors;
  }

  if (schema.type === 'string') {
    if (typeof value !== 'string') {
      errors.push(`${path}: expected string, got ${value === null ? 'null' : typeof value}`);
      return errors;
    }
    if (schema.enum && !schema.enum.includes(value)) {
      errors.push(`${path}: value '${value}' not in enum [${schema.enum.join(', ')}]`);
    }
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${path}: length ${value.length} < minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push(`${path}: length ${value.length} > maxLength ${schema.maxLength}`);
    }
    return errors;
  }

  if (schema.type === 'integer' || schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      errors.push(`${path}: expected ${schema.type}, got ${value === null ? 'null' : typeof value}`);
      return errors;
    }
    if (schema.type === 'integer' && !Number.isInteger(value)) {
      errors.push(`${path}: expected integer, got ${value}`);
    }
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(`${path}: ${value} > maximum ${schema.maximum}`);
    }
    return errors;
  }

  return errors;
}

/**
 * Isolated in-memory Foundry Scenario graph faithful to `Objects` & `graph.edit` contracts.
 * Zero persistence, zero network I/O, zero mutations to live :4780.
 */
function createInMemoryScenarioGraph(seedObjects = [], seedLinks = []) {
  const store = new Map(); // `${type}:${id}` -> { ref, revision, properties }
  const edges = []; // { type, from, to }

  const keyOf = (ref) => `${ref.type}:${ref.id}`;
  const cloneRow = (row, select) => {
    if (!row) return null;
    if (!Array.isArray(select) || select.length === 0) {
      return {
        ref: { ...row.ref },
        revision: row.revision,
        properties: structuredClone(row.properties),
      };
    }
    const projected = {};
    for (const field of select) {
      if (Object.hasOwn(row.properties, field)) {
        projected[field] = structuredClone(row.properties[field]);
      }
    }
    return {
      ref: { ...row.ref },
      revision: row.revision,
      properties: projected,
    };
  };

  for (const obj of seedObjects) {
    const ref = { type: obj.type, id: obj.id };
    store.set(keyOf(ref), {
      ref,
      revision: obj.revision ?? 1,
      properties: structuredClone({ id: obj.id, ...obj.properties }),
    });
  }
  for (const e of seedLinks) {
    edges.push({ type: e.type, from: { ...e.from }, to: { ...e.to } });
  }

  const LINK_NAV_TABLE = {
    'CommunicationIntake.matchedOrganization': { linkType: 'CommunicationIntakeOrganization', dir: 'out' },
    'CommunicationIntake.matchedOpportunity': { linkType: 'CommunicationIntakeOpportunity', dir: 'out' },
    'CommunicationIntake.emittedEvidence': { linkType: 'CommunicationIntakeEvidence', dir: 'out' },
    'CommunicationIntake.escalatedDecision': { linkType: 'CommunicationIntakeDecision', dir: 'out' },
    'CommunicationIntake.ownerPerson': { linkType: 'CommunicationIntakeOwner', dir: 'out' },
    'Opportunity.organization': { linkType: 'OpportunityOrganization', dir: 'out' },
    'OutreachThread.organization': { linkType: 'OutreachThreadOrganization', dir: 'out' },
    'OutreachThread.opportunity': { linkType: 'OutreachThreadOpportunity', dir: 'out' },
    'OutreachThread.latestIntake': { linkType: 'OutreachThreadLatestIntake', dir: 'out' },
    'OutreachThread.ownerPerson': { linkType: 'OutreachThreadOwner', dir: 'out' },
    'OutreachThread.externalDispatches': { linkType: 'ExternalDispatchOutreachThread', dir: 'in' },
    'Organization.communicationIntakes': { linkType: 'CommunicationIntakeOrganization', dir: 'in' },
    'Organization.people': { linkType: 'PersonOrganization', dir: 'in' },
  };

  function followRefs(fromRef, navName) {
    const spec = LINK_NAV_TABLE[`${fromRef.type}.${navName}`];
    if (!spec) return [];
    const results = [];
    for (const e of edges) {
      if (e.type !== spec.linkType) continue;
      if (spec.dir === 'out' && e.from.type === fromRef.type && e.from.id === fromRef.id) {
        results.push(e.to);
      } else if (spec.dir === 'in' && e.to.type === fromRef.type && e.to.id === fromRef.id) {
        results.push(e.from);
      }
    }
    return results;
  }

  const objects = {
    async read(ref) {
      const row = store.get(keyOf(ref));
      if (!row) throw new Error(`Object not found in scenario: ${ref.type}:${ref.id}`);
      return cloneRow(row);
    },
    async follow(fromRef, navName) {
      return followRefs(fromRef, navName)
        .map((r) => store.get(keyOf(r)))
        .filter(Boolean)
        .map((row) => cloneRow(row));
    },
    async queryAll({ type, from, where, select } = {}) {
      let rows;
      if (from) {
        rows = followRefs(from.object, from.link)
          .map((r) => store.get(keyOf(r)))
          .filter((row) => row && (!type || row.ref.type === type));
      } else {
        rows = [...store.values()].filter((row) => !type || row.ref.type === type);
      }
      if (where && typeof where === 'object') {
        rows = rows.filter((row) =>
          Object.entries(where).every(([k, expected]) => row.properties[k] === expected),
        );
      }
      return rows.map((row) => cloneRow(row, select));
    },
    async create(ref, properties) {
      const k = keyOf(ref);
      if (store.has(k)) throw new Error(`Object already exists: ${k}`);
      store.set(k, {
        ref: { type: ref.type, id: ref.id },
        revision: 1,
        properties: structuredClone({ id: ref.id, ...properties }),
      });
    },
    async edit(ref, expectedRevision, patch) {
      const k = keyOf(ref);
      const row = store.get(k);
      if (!row) throw new Error(`Object not found for edit: ${k}`);
      if (row.revision !== expectedRevision) {
        throw new Error(`Revision mismatch on ${k}: expected ${expectedRevision}, actual ${row.revision}`);
      }
      row.properties = { ...row.properties, ...structuredClone(patch) };
      row.revision += 1;
    },
    async link({ type, from, to }) {
      const exists = edges.some(
        (e) =>
          e.type === type &&
          e.from.type === from.type &&
          e.from.id === from.id &&
          e.to.type === to.type &&
          e.to.id === to.id,
      );
      if (!exists) edges.push({ type, from: { ...from }, to: { ...to } });
    },
    async linkBatch(list) {
      for (const e of list.filter(Boolean)) await objects.link(e);
    },
    async unlink({ type, from, to }) {
      for (let i = edges.length - 1; i >= 0; i -= 1) {
        const e = edges[i];
        if (
          e.type === type &&
          e.from.type === from.type &&
          e.from.id === from.id &&
          e.to.type === to.type &&
          e.to.id === to.id
        ) {
          edges.splice(i, 1);
        }
      }
    },
  };

  const context = {
    principal: { owner: 'sonic', clientId: 'sonic-operator', scopes: ['ontology:write'] },
    objects,
    async edit(_targetRef, fn) {
      return fn(objects);
    },
  };

  return { objects, context };
}

function buildCognitiveUserPrompt({ scenarioId, objectRef, goal, actionDef, readFnName }) {
  return [
    'Use only the assigned Scenario and listed Ontology tools. Stage edits in order, read the resulting view, then call submit_workflow_proposal.',
    'Use the provided object reference. Include scenarioId in every Action and Function tool call. The proposal is submitted for independent review.',
    JSON.stringify({
      taskId: `e2e-task-${randomUUID().slice(0, 8)}`,
      workflowRunId: `e2e-run-${randomUUID().slice(0, 8)}`,
      scenarioId,
      object: objectRef,
      revision: 1,
      goal,
      ontology: {
        actions: [{ apiName: actionDef.apiName, description: actionDef.description, parameters: actionDef.parameters }],
        functions: [{ apiName: readFnName }],
      },
    }),
  ].join('\n');
}

async function runScenarioCase({
  caseName,
  workflowKind,
  scenarioId,
  objectRef,
  goal,
  readFnName,
  proposeActionName,
  validateFnName,
  validateArgName,
  actionDef,
  handlers,
  graph,
  driver,
  assertOutcome,
}) {
  const toolTrace = [];
  const schemaErrors = [];
  let submittedValidation = null;
  let lastActionInput = null;

  const tools = new Map([
    [
      'evaluate_function',
      {
        description: 'Evaluate a published read-only Ontology Function inside the assigned Scenario.',
        async invoke(args) {
          assert.equal(args.scenarioId, scenarioId, `evaluate_function must pass assigned scenarioId (${scenarioId})`);
          assert.equal(args.function, readFnName, `unexpected function: ${args.function}`);
          const handler = handlers.get(args.function);
          assert.ok(handler, `missing handler ${args.function}`);
          const result = await handler(args.input, graph.context);
          toolTrace.push({ tool: 'evaluate_function', function: args.function, ok: true });
          return result;
        },
      },
    ],
    [
      'apply_action',
      {
        description: 'Apply a published Ontology Action inside the assigned Scenario.',
        async invoke(args) {
          assert.equal(args.scenarioId, scenarioId, `apply_action must pass assigned scenarioId (${scenarioId})`);
          assert.equal(args.action, proposeActionName, `unexpected action: ${args.action}`);
          const errs = validateAgainstOntologySchema(args.input, actionDef.parameters, 'input');
          if (errs.length > 0) {
            schemaErrors.push(...errs);
            toolTrace.push({ tool: 'apply_action', action: args.action, ok: false, schemaErrors: errs });
            throw new Error(`Ontology JSON Schema validation failed: ${errs.join('; ')}`);
          }
          const handler = handlers.get(args.action);
          assert.ok(handler, `missing handler ${args.action}`);
          await handler(args.input, graph.context);
          lastActionInput = args.input;
          toolTrace.push({
            tool: 'apply_action',
            action: args.action,
            ok: true,
            argKeys: Object.keys(args.input).sort(),
          });
          return { ok: true, staged: true };
        },
      },
    ],
    [
      'submit_workflow_proposal',
      {
        description: 'Validate the assigned Scenario and submit it for independent human review.',
        async invoke(args) {
          assert.deepEqual(args ?? {}, {}, 'submit_workflow_proposal expects empty {} arguments');
          const validator = handlers.get(validateFnName);
          const val = await validator({ [validateArgName]: objectRef }, graph.context);
          submittedValidation = val;
          toolTrace.push({ tool: 'submit_workflow_proposal', ok: val.valid === true, validation: val });
          if (!val.valid) {
            throw new Error(`Validation failed: ${val.reason}`);
          }
          return { completed: true, validation: val };
        },
      },
    ],
  ]);

  const userPrompt = buildCognitiveUserPrompt({
    scenarioId,
    objectRef,
    goal,
    actionDef,
    readFnName,
  });

  // Instrument DeepSeek /chat/completions fetch only (real network call, zero mocking!)
  const origFetch = globalThis.fetch;
  const llmTurns = [];
  let noToolCallTurns = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalTokens = 0;
  const startedAt = performance.now();

  globalThis.fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input?.url ?? '';
    if (!urlStr.includes('/chat/completions')) {
      return origFetch(input, init);
    }
    const turnStart = performance.now();
    const res = await origFetch(input, init);
    const cloned = res.clone();
    try {
      const json = await cloned.json();
      const turnMs = Math.round(performance.now() - turnStart);
      const msg = json?.choices?.[0]?.message;
      const calls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
      if (calls.length === 0) noToolCallTurns += 1;
      const usage = json?.usage ?? {};
      totalPromptTokens += Number(usage.prompt_tokens ?? 0);
      totalCompletionTokens += Number(usage.completion_tokens ?? 0);
      totalTokens += Number(usage.total_tokens ?? 0);
      llmTurns.push({
        turn: llmTurns.length + 1,
        latencyMs: turnMs,
        toolCalls: calls.map((c) => c?.function?.name),
        promptTokens: usage.prompt_tokens ?? null,
        completionTokens: usage.completion_tokens ?? null,
        totalTokens: usage.total_tokens ?? null,
      });
    } catch {
      // Non-JSON error will be handled by driver
    }
    return res;
  };

  try {
    await driver.run(userPrompt, tools, AbortSignal.timeout(90_000));
  } finally {
    globalThis.fetch = origFetch;
  }

  const totalLatencyMs = Math.round(performance.now() - startedAt);
  const provenance = driver.lastPromptProvenance;

  assert.equal(provenance?.source, 'mdn_agents_promoted', `${caseName}: must use mdn_agents_promoted`);
  assert.equal(noToolCallTurns, 0, `${caseName}: expected ZERO raw-JSON-only/no-tool-call turns, got ${noToolCallTurns}`);
  assert.deepEqual(schemaErrors, [], `${caseName}: expected ZERO Ontology JSON Schema errors, got ${JSON.stringify(schemaErrors)}`);
  assert.equal(submittedValidation?.valid, true, `${caseName}: validator must pass: ${JSON.stringify(submittedValidation)}`);
  assert.ok(lastActionInput, `${caseName}: apply_action must have been invoked`);

  await assertOutcome({ lastActionInput, submittedValidation, graph, toolTrace });

  return {
    caseName,
    workflowKind,
    provenance: {
      source: provenance.source,
      agentId: provenance.agentId,
      releaseId: provenance.releaseId,
      agentVersionId: provenance.agentVersionId,
      version: provenance.version,
      promptSha256: provenance.promptSha256,
      candidateDigest: provenance.candidateDigest,
      composedPromptSha256: provenance.composedPromptSha256,
      cacheHit: provenance.cacheHit,
      model: provenance.model,
    },
    toolSequence: toolTrace.map((t) =>
      t.tool === 'evaluate_function'
        ? `evaluate_function(${t.function})`
        : t.tool === 'apply_action'
          ? `apply_action(${t.action})`
          : 'submit_workflow_proposal({})',
    ),
    schemaErrorsCount: schemaErrors.length,
    noToolCallTurns,
    validatorPassed: submittedValidation.valid,
    actionResultSummary:
      workflowKind === 'consultation'
        ? {
            recommendedDisposition: lastActionInput.recommendedDisposition,
            aipConfidence: lastActionInput.aipConfidence,
            matchedOrganization: lastActionInput.matchedOrganization ?? null,
            matchedOpportunity: lastActionInput.matchedOpportunity ?? null,
            summaryLength: lastActionInput.consultationSummary?.length ?? 0,
            hasProposedNextAction: Boolean(lastActionInput.proposedNextAction),
          }
        : {
            strategyAction: lastActionInput.strategyAction,
            cadenceStage: lastActionInput.cadenceStage,
            dispatchConnector: lastActionInput.dispatchConnector ?? null,
            dispatchOperation: lastActionInput.dispatchOperation ?? null,
            nextFollowUpDays: lastActionInput.nextFollowUpDays ?? null,
            summaryLength: lastActionInput.followUpStrategySummary?.length ?? 0,
            draftSubjectLength: lastActionInput.draftSubject?.length ?? 0,
            draftBodyLength: lastActionInput.draftBody?.length ?? 0,
          },
    llmStats: {
      turns: llmTurns.length,
      totalLatencyMs,
      totalPromptTokens,
      totalCompletionTokens,
      totalTokens,
      turnBreakdown: llmTurns,
    },
  };
}

export async function runLiveGate1Verification() {
  // 0. Snapshot live :4780 workflows read-only before running (proves zero live mutation)
  const foundryClient = createReadOnlyFoundryClient();
  const wfBefore = await foundryClient.listWorkflowsSnapshot();

  // 1. Live :8787 Canonical Promoted Release Readback Proof
  const loader = createPromotedPromptLoader();
  const consultationResolved = await loader.resolveForWorkflow('consultation', AIP_CONSULTATION_SYSTEM_PROMPT);
  const outreachResolved = await loader.resolveForWorkflow('outreach', AIP_OUTREACH_FOLLOWUP_SYSTEM_PROMPT);

  for (const [key, res] of [
    ['consultation', consultationResolved],
    ['outreach', outreachResolved],
  ]) {
    const exp = EXPECTED_ACTIVE_RELEASES[key];
    assert.equal(res.provenance.source, 'mdn_agents_promoted', `${key}: expected live promoted prompt`);
    assert.equal(res.provenance.agentId, exp.agentId, `${key}: agentId mismatch`);
    assert.equal(res.provenance.releaseId, exp.releaseId, `${key}: releaseId mismatch`);
    assert.equal(res.provenance.agentVersionId, exp.agentVersionId, `${key}: agentVersionId mismatch`);
    assert.equal(res.provenance.version, exp.version, `${key}: version mismatch`);
    assert.equal(res.provenance.promptSha256, exp.promptSha256, `${key}: promptSha256 mismatch`);
    assert.equal(res.provenance.candidateDigest, exp.candidateDigest, `${key}: candidateDigest mismatch`);
    assert.equal(res.provenance.fallbackReason, null);
    assert.equal(res.systemPrompt.includes('仅输出最终 JSON'), false);
    assert.equal(res.systemPrompt.includes('仅输出第 7 条规定的单个 JSON 对象'), false);
    assert.equal(res.systemPrompt.includes('直接输出单个合法 JSON 对象'), false);
  }

  // 2. Wire real implementation.mjs handlers + real createDeepSeekAgentDriver (reusing verified loader)
  const { handlers } = registerMdnImplementation();
  const driver = createDeepSeekAgentDriver({
    promptLoader: loader,
    logger: null, // Keep stdout/stderr clean for structured JSON report
  });

  const results = [];

  // --- Scenario 1A: Phase 1 Consultation — Sales Signal matching prospect org & active opp ---
  {
    const intakeRef = { type: 'CommunicationIntake', id: 'ci-e2e-sales-01' };
    const orgRef = { type: 'Organization', id: 'org-synth-northstar' };
    const oppRef = { type: 'Opportunity', id: 'opp-synth-northstar-pilot' };
    const ownerRef = { type: 'Person', id: 'person-sonic' };
    const decRef = { type: 'Decision', id: 'dec-e2e-sales-01' };

    const graph = createInMemoryScenarioGraph(
      [
        { type: 'Person', id: 'person-sonic', properties: { name: 'Sonic' } },
        {
          type: 'Organization',
          id: 'org-synth-northstar',
          properties: {
            name: '北极星智造科技',
            orgRole: 'prospect',
            customerStatus: 'active_prospect',
            aliases: ['Northstar Tech', '北极星'],
          },
        },
        {
          type: 'Organization',
          id: 'org-synth-vendor',
          properties: { name: '云舟基础设施供应商', orgRole: 'vendor_partner', aliases: ['Yunzhou'] },
        },
        {
          type: 'Opportunity',
          id: 'opp-synth-northstar-pilot',
          properties: {
            name: '北极星智造 AI 原生研发转型首期试点',
            stage: 'qualified',
            nextAction: '补充行业定制案例与试点方案报价',
          },
        },
        {
          type: 'Decision',
          id: 'dec-e2e-sales-01',
          properties: {
            name: '会诊待决·北极星智造试点报价沟通',
            status: 'pending',
            question: '请判断该线索是否应派发商务信号并匹配组织与商机',
          },
        },
        {
          type: 'CommunicationIntake',
          id: 'ci-e2e-sales-01',
          properties: {
            name: '飞书单聊·北极星智造研发负责人',
            channel: 'feishu_im',
            sourceId: 'e2e-synth-feishu-001',
            occurredAt: '2026-12-09T09:30:00Z',
            triageState: 'decision_escalated',
            relationshipClass: 'lead',
            sellerSide: true,
            actionableSales: false,
            confidence: 66,
            projectKey: 'northstar-ai-pilot',
            peerLabel: '北极星智造研发负责人',
            peerFingerprint: 'peer-synth-northstar-01',
            topicSummary:
              '对方询问 Operation Front 首期 3 个月 SDD/TDD 试点方案、交付物清单及 SOW 报价区间，并希望补充制造业落地案例说明以便下周内部立项评审。',
            classifierMode: 'jev_structured',
            aipConsultationStatus: 'pending',
          },
        },
      ],
      [
        { type: 'OpportunityOrganization', from: oppRef, to: orgRef },
        { type: 'CommunicationIntakeOwner', from: intakeRef, to: ownerRef },
        { type: 'CommunicationIntakeDecision', from: intakeRef, to: decRef },
      ],
    );

    results.push(
      await runScenarioCase({
        caseName: 'phase1_consultation_sales_signal',
        workflowKind: 'consultation',
        scenarioId: randomUUID(),
        objectRef: intakeRef,
        goal: '调用 GetCommunicationIntakeContext 读取线索上下文，调用 ProposeCommunicationIntakeConsultation 暂存会诊提案，最后调用 submit_workflow_proposal。',
        readFnName: 'GetCommunicationIntakeContext',
        proposeActionName: 'ProposeCommunicationIntakeConsultation',
        validateFnName: 'ValidateCommunicationIntakeConsultation',
        validateArgName: 'intake',
        actionDef: CONSULTATION_ACTION_DEF,
        handlers,
        graph,
        driver,
        assertOutcome: async ({ lastActionInput, submittedValidation }) => {
          assert.equal(lastActionInput.recommendedDisposition, 'submit_sales_signal');
          assert.deepEqual(lastActionInput.matchedOrganization, orgRef);
          assert.deepEqual(lastActionInput.matchedOpportunity, oppRef);
          assert.equal(submittedValidation.hasMatchedOrganization, true);
          assert.equal(submittedValidation.hasEmittedEvidence, true);
        },
      }),
    );
  }

  // --- Scenario 1B: Phase 1 Consultation — Noise Archive (proves zero illegal null optional args) ---
  {
    const intakeRef = { type: 'CommunicationIntake', id: 'ci-e2e-noise-02' };
    const orgRef = { type: 'Organization', id: 'org-synth-northstar' };
    const ownerRef = { type: 'Person', id: 'person-sonic' };

    const graph = createInMemoryScenarioGraph(
      [
        { type: 'Person', id: 'person-sonic', properties: { name: 'Sonic' } },
        {
          type: 'Organization',
          id: 'org-synth-northstar',
          properties: { name: '北极星智造科技', orgRole: 'prospect', aliases: ['Northstar Tech'] },
        },
        {
          type: 'CommunicationIntake',
          id: 'ci-e2e-noise-02',
          properties: {
            name: '微信群聊·开源前端工具互助群',
            channel: 'wechat',
            sourceId: 'e2e-synth-wechat-noise-002',
            occurredAt: '2026-12-09T11:00:00Z',
            triageState: 'decision_escalated',
            relationshipClass: 'community',
            sellerSide: false,
            actionableSales: false,
            confidence: 42,
            projectKey: 'general-community',
            peerLabel: '开源前端工具互助群',
            peerFingerprint: 'peer-synth-oss-group-02',
            topicSummary: '群友讨论 Vite 升级打包报错与开源插件配置技巧，并转发本周前端资讯周刊，无任何客户采购或商务需求。',
            classifierMode: 'jev_structured',
            aipConsultationStatus: 'pending',
          },
        },
      ],
      [{ type: 'CommunicationIntakeOwner', from: intakeRef, to: ownerRef }],
    );

    results.push(
      await runScenarioCase({
        caseName: 'phase1_consultation_archive_noise',
        workflowKind: 'consultation',
        scenarioId: randomUUID(),
        objectRef: intakeRef,
        goal: '调用 GetCommunicationIntakeContext 读取线索上下文，调用 ProposeCommunicationIntakeConsultation 暂存会诊提案，最后调用 submit_workflow_proposal。',
        readFnName: 'GetCommunicationIntakeContext',
        proposeActionName: 'ProposeCommunicationIntakeConsultation',
        validateFnName: 'ValidateCommunicationIntakeConsultation',
        validateArgName: 'intake',
        actionDef: CONSULTATION_ACTION_DEF,
        handlers,
        graph,
        driver,
        assertOutcome: async ({ lastActionInput }) => {
          assert.equal(lastActionInput.recommendedDisposition, 'archive_noise');
          assert.equal(lastActionInput.matchedOrganization, undefined);
          assert.equal(lastActionInput.matchedOpportunity, undefined);
        },
      }),
    );
  }

  // --- Scenario 2A: Phase 2 Outreach — Direct WeChat channel (strict colloquial <=2 sentences) ---
  {
    const threadRef = { type: 'OutreachThread', id: 'ot-e2e-wechat-01' };
    const orgRef = { type: 'Organization', id: 'org-synth-northstar' };
    const oppRef = { type: 'Opportunity', id: 'opp-synth-northstar-pilot' };
    const ownerRef = { type: 'Person', id: 'person-sonic' };
    const fourDaysAgo = new Date(Date.now() - 4 * 86400_000).toISOString();

    const graph = createInMemoryScenarioGraph(
      [
        { type: 'Person', id: 'person-sonic', properties: { name: 'Sonic' } },
        {
          type: 'Organization',
          id: 'org-synth-northstar',
          properties: { name: '北极星智造科技', orgRole: 'prospect', industry: '智能制造' },
        },
        {
          type: 'Opportunity',
          id: 'opp-synth-northstar-pilot',
          properties: { name: '北极星智造 AI 研发试点', stage: 'proposal', nextAction: '跟进方案反馈' },
        },
        {
          type: 'OutreachThread',
          id: 'ot-e2e-wechat-01',
          properties: {
            name: '微信跟进·林总（北极星智造）',
            channel: 'wechat',
            peerLabel: '林总（北极星智造）',
            peerFingerprint: 'peer-synth-lin-01',
            subject: 'Operation Front 首期研发试点方案',
            lastMessageSummary: '四天前微信发了 Operation Front 首期试点方案概要，尚未收到回复。',
            targetRecipientHint: '林总（北极星智造）',
            replyState: 'follow_up_due',
            followUpAttemptCount: 0,
            lastOutboundAt: fourDaysAgo,
            dataScope: 'company_internal',
          },
        },
      ],
      [
        { type: 'OutreachThreadOwner', from: threadRef, to: ownerRef },
        { type: 'OutreachThreadOrganization', from: threadRef, to: orgRef },
        { type: 'OutreachThreadOpportunity', from: threadRef, to: oppRef },
        { type: 'OpportunityOrganization', from: oppRef, to: orgRef },
      ],
    );

    results.push(
      await runScenarioCase({
        caseName: 'phase2_outreach_wechat_colloquial',
        workflowKind: 'outreach',
        scenarioId: randomUUID(),
        objectRef: threadRef,
        goal: '调用 GetOutreachFollowUpContext 读取沉默外联线程上下文，调用 ProposeOutreachFollowUp 暂存跟进提案与 Tier-2 草稿，最后调用 submit_workflow_proposal。',
        readFnName: 'GetOutreachFollowUpContext',
        proposeActionName: 'ProposeOutreachFollowUp',
        validateFnName: 'ValidateOutreachFollowUpProposal',
        validateArgName: 'thread',
        actionDef: OUTREACH_ACTION_DEF,
        handlers,
        graph,
        driver,
        assertOutcome: async ({ lastActionInput, submittedValidation }) => {
          assert.equal(lastActionInput.dispatchConnector, 'feishu_task');
          assert.equal(lastActionInput.dispatchOperation, 'task_create');
          assert.equal(submittedValidation.hasStagedDispatch, true);
          const sentences = countWechatSentences(lastActionInput.draftBody);
          assert.ok(sentences <= 2, `WeChat draftBody must be <= 2 sentences, got ${sentences}: ${lastActionInput.draftBody}`);
          const hitFormal = WECHAT_FORBIDDEN_FORMAL_PHRASES.find((phrase) =>
            String(lastActionInput.draftBody ?? '').includes(phrase),
          );
          assert.equal(
            hitFormal,
            undefined,
            `WeChat draftBody must not contain formal email greeting '${hitFormal}': ${lastActionInput.draftBody}`,
          );
        },
      }),
    );
  }

  // --- Scenario 2B: Phase 2 Outreach — English D+3 Email Follow-Up (100% EN draft, ZH summary, zero call booking) ---
  {
    const threadRef = { type: 'OutreachThread', id: 'ot-e2e-en-mail-02' };
    const orgRef = { type: 'Organization', id: 'org-synth-veridian' };
    const oppRef = { type: 'Opportunity', id: 'opp-synth-veridian-sdd' };
    const ownerRef = { type: 'Person', id: 'person-sonic' };
    const fourDaysAgo = new Date(Date.now() - 4 * 86400_000).toISOString();

    const graph = createInMemoryScenarioGraph(
      [
        { type: 'Person', id: 'person-sonic', properties: { name: 'Sonic' } },
        {
          type: 'Organization',
          id: 'org-synth-veridian',
          properties: { name: 'Veridian Cloud Systems', orgRole: 'prospect', industry: 'Enterprise SaaS' },
        },
        {
          type: 'Opportunity',
          id: 'opp-synth-veridian-sdd',
          properties: { name: 'Veridian AI-Native Delivery Pilot', stage: 'proposal', nextAction: 'Follow up on pilot scope' },
        },
        {
          type: 'OutreachThread',
          id: 'ot-e2e-en-mail-02',
          properties: {
            name: 'Email Follow-Up - Alex Carter (Veridian Cloud)',
            channel: 'feishu_mail',
            peerLabel: 'Alex Carter (Veridian Cloud)',
            peerFingerprint: 'peer-synth-alex-02',
            subject: 'Operation Front AI Engineering Pilot Overview',
            lastMessageSummary: 'Sent the 3-month SDD/TDD engineering pilot overview and governance checklist four days ago; awaiting feedback.',
            targetRecipientHint: 'Alex Carter',
            replyState: 'follow_up_due',
            followUpAttemptCount: 0,
            lastOutboundAt: fourDaysAgo,
            dataScope: 'company_internal',
          },
        },
      ],
      [
        { type: 'OutreachThreadOwner', from: threadRef, to: ownerRef },
        { type: 'OutreachThreadOrganization', from: threadRef, to: orgRef },
        { type: 'OutreachThreadOpportunity', from: threadRef, to: oppRef },
        { type: 'OpportunityOrganization', from: oppRef, to: orgRef },
      ],
    );

    results.push(
      await runScenarioCase({
        caseName: 'phase2_outreach_en_d3_mail',
        workflowKind: 'outreach',
        scenarioId: randomUUID(),
        objectRef: threadRef,
        goal: '调用 GetOutreachFollowUpContext 读取沉默外联线程上下文，调用 ProposeOutreachFollowUp 暂存跟进提案与 Tier-2 草稿，最后调用 submit_workflow_proposal。',
        readFnName: 'GetOutreachFollowUpContext',
        proposeActionName: 'ProposeOutreachFollowUp',
        validateFnName: 'ValidateOutreachFollowUpProposal',
        validateArgName: 'thread',
        actionDef: OUTREACH_ACTION_DEF,
        handlers,
        graph,
        driver,
        assertOutcome: async ({ lastActionInput, submittedValidation }) => {
          assert.equal(lastActionInput.cadenceStage, 'd3_nudge');
          assert.equal(lastActionInput.strategyAction, 'send_follow_up');
          assert.equal(lastActionInput.dispatchConnector, 'feishu_mail');
          assert.ok(['mail_send', 'mail_draft'].includes(lastActionInput.dispatchOperation));
          assert.equal(submittedValidation.hasStagedDispatch, true);
          assert.equal(
            /[\u4e00-\u9fff]/.test(`${lastActionInput.draftSubject} ${lastActionInput.draftBody}`),
            false,
            'English thread draft must have ZERO Chinese characters',
          );
          const callBookingForbiddenRe =
            /\b(?:short\s+call|quick\s+call|brief\s+call|jump\s+on\s+a\s+call|hop\s+on\s+a\s+call|phone\s+call|schedule\s+a\s+call|book\s+a\s+call|set\s+up\s+a\s+call|15[-\s]?min(?:ute)?\s+call|video\s+call)\b|约个?电话|打个?电话|语音通话|电话会/i;
          assert.equal(
            callBookingForbiddenRe.test(`${lastActionInput.draftSubject} ${lastActionInput.draftBody}`),
            false,
            `English follow-up draft must not propose phone/call booking: ${lastActionInput.draftSubject} | ${lastActionInput.draftBody}`,
          );
          assert.ok(
            /[\u4e00-\u9fff]/.test(lastActionInput.followUpStrategySummary),
            'Internal followUpStrategySummary must remain in Chinese',
          );
        },
      }),
    );
  }

  // 3. Re-read live :4780 workflow snapshot after E2E to prove ZERO live mutations
  const wfAfter = await foundryClient.listWorkflowsSnapshot();
  for (const wfName of Object.keys(PINNED_PRODUCTION_WORKFLOWS)) {
    const pinned = PINNED_PRODUCTION_WORKFLOWS[wfName];
    assert.deepEqual(wfBefore[wfName], wfAfter[wfName], `Live :4780 workflow ${wfName} changed during E2E!`);
    assert.equal(wfAfter[wfName]?.id, pinned.id);
    assert.equal(wfAfter[wfName]?.revision, pinned.revision);
    assert.equal(wfAfter[wfName]?.goalSha256, pinned.goalSha256);
  }

  const report = {
    verifiedAt: new Date().toISOString(),
    liveAgentsReadback: {
      consultation: consultationResolved.provenance,
      outreach: outreachResolved.provenance,
    },
    e2eScenarios: results,
    liveFoundryUnchanged: {
      verified: true,
      workflows: wfAfter,
    },
  };

  assertNoSensitiveLeakage(report, 'verify-promoted-prompt-e2e-report');
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runLiveGate1Verification();
  console.log(JSON.stringify(report, null, 2));
}
