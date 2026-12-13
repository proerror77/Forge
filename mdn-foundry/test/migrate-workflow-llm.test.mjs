import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  AIP_CONSULTATION_SYSTEM_PROMPT,
  AIP_POST_MEETING_SYSTEM_PROMPT,
  AIP_SALES_COLLATERAL_SYSTEM_PROMPT,
  AIP_TOOL_NUDGE,
  DEFAULT_PROMOTED_AGENT_IDS,
  createPromotedPromptLoader,
  resolveEffectiveSystemPromptForWorkflow,
} from '../implementation.mjs';
import { SEO_GEO_WORKFLOWS } from '../deploy/activate-v080-seo-geo.mjs';
import { scanFilesForLeakage, scanSensitiveLeakage } from '../evolve/pii-guard.mjs';
import { RETIRED_FOR_FOUNDRY_WORKFLOWS } from '../evolve/run-crm-evolve.mjs';
import {
  AIP_EXTERNAL_DISTRIBUTION_NO_TOOL_REMINDER,
  AIP_EXTERNAL_DISTRIBUTION_SYSTEM_PROMPT,
  EXTERNAL_DISTRIBUTION_DEFECT_CARRYOVER_CODE,
  applyGovernedExternalDistributionPlan,
  applyMigrationPlan,
  buildBehaviorPreservingMigrationPlan,
  buildExternalDistributionGovernedRevisionPlan,
  buildSyntheticLegacyPromptSurface,
  extractWorkflowBody,
  foundryDigest,
  jcsDigest,
  parseCliArgs,
  runCli,
  sha256Prefixed,
} from '../scripts/migrate-workflow-llm.mjs';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const MDN_FOUNDRY_DIR = join(HERE, '..');

const SAMPLE_PROMOTED_CONSULTATION = [
  '你是 ManDoNothing（Operation Front / MDNCompany）企业级 CRM 本体的受控 AIP 沟通线索会诊顾问（AipCommunicationIntakeConsultation）。',
  '1. 处置枚举（recommendedDisposition）仅允许：submit_sales_signal / archive_noise / keep_decision_pending / escalate_delivery_issue。',
  '2. 组织与商机精准匹配（matchedOrganizationId / matchedOpportunityId）：严禁编造上下文中不存在的 ID；无匹配填 null。',
  '3. 零敏感信息泄漏（PII Guard）：严禁包含手机号、邮箱、证件号或密钥。',
  '4. 输出精简与成本控制：consultationSummary 控制在 60-120 字。',
].join('\n');

const SAMPLE_PROMOTED_OUTREACH = [
  '你是 ManDoNothing（Operation Front / MDNCompany）企业级 CRM 本体的受控 AIP 沉默外联跟进策略顾问（OutreachFollowUpProposal）。',
  '1. 真实 Ontology 合法枚举：strategyAction 仅允许 send_follow_up | switch_channel | mark_dormant；cadenceStage 仅允许 d1_receipt_check | d3_nudge | d7_value_add | d14_channel_switch | dormant。',
  '2. 跨渠道微信查收确认规则：crossChannelHint.recommendedChannel === "wechat_manual_task" 时使用 d1_receipt_check + switch_channel + feishu_task + task_create。',
  '3. 严格遵循语言规则：en 线程草稿 100% 英文，内部摘要保持中文；异步沟通严禁主动提议打电话。',
].join('\n');

const extDistSpec = SEO_GEO_WORKFLOWS.find(w => w.name === 'ExternalDistributionProposalWorkflow');

function makeFixtureWorkflows() {
  return [
    {
      id: 'e889649c-8572-4021-96db-2b79414e4d20',
      name: 'AipCommunicationIntakeConsultationWorkflow',
      description: 'Controlled AIP communication intake consultation',
      revision: 3,
      publication: { revision: 3, targetType: 'CommunicationIntake' },
      steps: [],
      proposal: {
        name: 'AipCommunicationIntakeConsultation',
        mergeAction: 'MergeCommunicationIntakeConsultation',
        mergeObjectParameter: 'intake',
        goal: '调用 GetCommunicationIntakeContext 读取线索，调用 ProposeCommunicationIntakeConsultation 暂存提案，调用 submit_workflow_proposal 提交审阅。',
        actions: ['ProposeCommunicationIntakeConsultation'],
        functions: ['GetCommunicationIntakeContext', 'ListActiveOpportunities', 'ListPendingDecisions'],
        validation: { function: 'ValidateCommunicationIntakeConsultation', objectParameter: 'intake' },
        reviewers: ['sonic-reviewer'],
        timeoutSeconds: 86400,
        maxToolCalls: 12,
      },
    },
    {
      id: '9cd15574-3064-4736-b228-dabd0619bbef',
      name: 'OutreachFollowUpProposalWorkflow',
      description: 'Controlled AIP outreach follow-up proposal',
      revision: 8,
      // Intentionally unpublished to mirror Section 3 (`activate-v051-rules.mjs`)!
      steps: [],
      proposal: {
        name: 'OutreachFollowUpProposal',
        mergeAction: 'MergeOutreachFollowUpProposal',
        mergeObjectParameter: 'thread',
        goal: '调用 GetOutreachFollowUpContext 读取沉默外联线程，调用 ProposeOutreachFollowUp 暂存提案，调用 submit_workflow_proposal 提交审阅。',
        actions: ['ProposeOutreachFollowUp'],
        functions: ['GetOutreachFollowUpContext', 'ListOutreachThreads', 'ListActiveOpportunities'],
        validation: { function: 'ValidateOutreachFollowUpProposal', objectParameter: 'thread' },
        reviewers: ['sonic-reviewer'],
        timeoutSeconds: 86400,
        maxToolCalls: 12,
      },
    },
    {
      id: '00000000-0000-4000-8000-000000000103',
      name: 'ExternalDistributionProposalWorkflow',
      description: extDistSpec.description,
      revision: 1,
      steps: [],
      proposal: structuredClone(extDistSpec.proposal),
    },
    {
      id: '00000000-0000-4000-8000-000000000104',
      name: 'TailoredSalesCollateralProposalWorkflow',
      description: 'Sales collateral cognitive workflow',
      revision: 1,
      publication: { revision: 1, targetType: 'SalesCollateralRequest' },
      steps: [],
      proposal: {
        name: 'SalesCollateralProposal',
        mergeAction: 'MergeSalesCollateralProposal',
        mergeObjectParameter: 'request',
        goal: '调用 GetSalesCollateralContext 并调用 ProposeTailoredSalesCollateral 暂存定制物料提案。',
        actions: ['ProposeTailoredSalesCollateral'],
        functions: ['GetSalesCollateralContext'],
        validation: { function: 'ValidateSalesCollateralProposal', objectParameter: 'request' },
        reviewers: ['sonic-reviewer'],
        timeoutSeconds: 86400,
        maxToolCalls: 10,
      },
    },
    {
      id: '00000000-0000-4000-8000-000000000105',
      name: 'PostMeetingFollowThroughProposalWorkflow',
      description: 'Post-meeting follow-through cognitive workflow',
      revision: 2,
      publication: { revision: 2, targetType: 'Evidence' },
      steps: [],
      proposal: {
        name: 'PostMeetingFollowThroughProposal',
        mergeAction: 'MergePostMeetingFollowThrough',
        mergeObjectParameter: 'evidence',
        goal: '调用 GetMeetingFollowThroughContext 并调用 ProposePostMeetingFollowThrough 暂存会后跟进提案。',
        actions: ['ProposePostMeetingFollowThrough'],
        functions: ['GetMeetingFollowThroughContext'],
        validation: { function: 'ValidatePostMeetingFollowThrough', objectParameter: 'evidence' },
        reviewers: ['sonic-reviewer'],
        timeoutSeconds: 86400,
        maxToolCalls: 10,
      },
    },
    {
      id: '00000000-0000-4000-8000-000000000106',
      name: 'ProcessCrmSalesSignal',
      description: 'Deterministic non-cognitive workflow',
      revision: 1,
      publication: { revision: 1, targetType: 'Evidence' },
      steps: [
        { name: 'AssociateOpportunity', action: 'ApplyCrmSalesSignal', input: { evidence: { object: true } } },
      ],
    },
  ];
}

function makePromotedFixture() {
  return {
    consultation: {
      releaseId: '1bab2970-1d9e-4996-8dc1-5d00fd69988e',
      agentId: DEFAULT_PROMOTED_AGENT_IDS.consultation,
      agentVersionId: 'b1ca40ac-8145-4bd2-bba6-55cbc4f60840',
      version: 2,
      rawPrompt: SAMPLE_PROMOTED_CONSULTATION,
    },
    outreach: {
      releaseId: '4706cce1-113d-4178-9b84-794c427bb190',
      agentId: DEFAULT_PROMOTED_AGENT_IDS.outreach,
      agentVersionId: '969f17d8-9ae8-4886-9166-cb2155a9cccc',
      version: 2,
      rawPrompt: SAMPLE_PROMOTED_OUTREACH,
    },
  };
}

test('Phase 1 dry-run migration preserves exact production prompt parity, noToolReminder, and ExternalDistribution carry-over', async () => {
  const workflows = makeFixtureWorkflows();
  const promotedPrompts = makePromotedFixture();

  // Compute exact legacy runtime prompts for parity comparison
  const mockAgentsServer = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    for (const key of ['consultation', 'outreach']) {
      const entry = promotedPrompts[key];
      if (req.url === `/api/agents/${entry.agentId}/releases`) {
        res.end(JSON.stringify([{
          id: entry.releaseId,
          agent_version_id: entry.agentVersionId,
          status: 'promoted',
          environment: 'production',
        }]));
        return;
      }
      if (req.url === `/api/agents/${entry.agentId}/versions`) {
        res.end(JSON.stringify([{
          id: entry.agentVersionId,
          version: entry.version,
          model: 'deepseek-chat',
          system_prompt: entry.rawPrompt,
        }]));
        return;
      }
    }
    res.writeHead(404).end();
  });
  mockAgentsServer.listen(0, '127.0.0.1');
  await once(mockAgentsServer, 'listening');

  try {
    const legacyLoader = createPromotedPromptLoader({
      baseUrl: `http://127.0.0.1:${mockAgentsServer.address().port}`,
      token: 'synthetic-parity-token',
      env: {},
      envFile: null,
    });

    const plan = await buildBehaviorPreservingMigrationPlan({
      workflows,
      promotedPrompts,
      ontologyRelease: 'a'.repeat(64),
    });

    assert.equal(plan.planKind, 'phase1_behavior_preserving_workflow_llm_migration');
    assert.equal(plan.digestContract, 'mdn-jcs-v1');
    assert.match(plan.planDigest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(plan.summary.totalWorkflows, 6);
    assert.equal(plan.summary.cognitiveWorkflows, 5);
    assert.equal(plan.summary.toMigrate, 5);
    assert.equal(plan.summary.skippedNoProposal, 1);
    assert.deepEqual(plan.summary.carriedOverKnownDefects, ['ExternalDistributionProposalWorkflow']);

    const byName = new Map(plan.items.map(item => [item.workflowName, item]));

    // 1. Verify exact byte-for-byte parity between legacy effective prompt & migrated proposal.llm!
    for (const wf of workflows.filter(w => w.proposal)) {
      const item = byName.get(wf.name);
      assert.equal(item.action, 'migrate');
      const legacyEff = await resolveEffectiveSystemPromptForWorkflow(
        buildSyntheticLegacyPromptSurface(wf, item.targetType),
        { promptLoader: legacyLoader },
      );
      const migratedLlm = item.savePayload.proposal.llm;
      assert.deepEqual(migratedLlm.model, { provider: 'deepseek', name: 'deepseek-flash' });
      assert.equal(
        migratedLlm.systemPrompt,
        legacyEff.systemPrompt,
        `Migrated systemPrompt must match legacy effective prompt byte-for-byte for ${wf.name}`,
      );
      assert.equal(item.promptSha256, sha256Prefixed(legacyEff.systemPrompt));
      assert.equal(item.llmConfigurationDigest, foundryDigest(migratedLlm));
      if (legacyEff.nudge === AIP_TOOL_NUDGE) {
        assert.equal(Object.hasOwn(migratedLlm, 'noToolReminder'), false);
      } else {
        assert.equal(migratedLlm.noToolReminder, legacyEff.nudge);
      }
      // Verify ONLY proposal.llm changed (zero drift to steps, goal, actions, functions, validation, reviewers)
      assert.deepEqual(item.changes.map(c => c.path), ['/proposal/llm']);
      assert.equal(item.savePayload.proposal.goal, wf.proposal.goal);
      assert.deepEqual(item.savePayload.proposal.actions, wf.proposal.actions);
      assert.deepEqual(item.savePayload.proposal.functions, wf.proposal.functions);
      assert.deepEqual(item.savePayload.proposal.reviewers, wf.proposal.reviewers);
      // Verify raw prompt text is redacted from diff summary
      assert.equal(JSON.stringify(item.changes).includes(migratedLlm.systemPrompt.slice(0, 40)), false);
    }

    // 2. Verify ExternalDistributionProposalWorkflow carry-over metadata per Section 7.2 Step 6
    const extItem = byName.get('ExternalDistributionProposalWorkflow');
    assert.equal(extItem.legacyWorkflowKey, 'unmapped');
    assert.equal(extItem.savePayload.proposal.llm.systemPrompt, AIP_CONSULTATION_SYSTEM_PROMPT);
    assert.equal(extItem.hasExplicitNoToolReminder, false);
    assert.equal(extItem.defectCarryOver.carriedOverKnownDefect, true);
    assert.equal(extItem.defectCarryOver.defectCode, EXTERNAL_DISTRIBUTION_DEFECT_CARRYOVER_CODE);

    // 3. Verify SalesCollateral & PostMeeting use their exact inline prompts
    assert.equal(
      byName.get('TailoredSalesCollateralProposalWorkflow').savePayload.proposal.llm.systemPrompt,
      AIP_SALES_COLLATERAL_SYSTEM_PROMPT,
    );
    assert.equal(
      byName.get('PostMeetingFollowThroughProposalWorkflow').savePayload.proposal.llm.systemPrompt,
      AIP_POST_MEETING_SYSTEM_PROMPT,
    );

    // 4. Verify non-cognitive workflow skipped cleanly
    assert.equal(byName.get('ProcessCrmSalesSignal').action, 'skipped_no_proposal');

    // 5. Verify live loopback promptLoader resolution matches fixture planDigest identically!
    const planViaLoader = await buildBehaviorPreservingMigrationPlan({
      workflows,
      promptLoader: legacyLoader,
      ontologyRelease: 'a'.repeat(64),
    });
    assert.equal(planViaLoader.planDigest, plan.planDigest);
  } finally {
    await new Promise(resolve => mockAgentsServer.close(resolve));
  }
});

test('Migration fails closed on missing promoted prompts, mismatched release prefix, and protects already-evolved workflows', async () => {
  const workflows = makeFixtureWorkflows();

  // 1. Missing promoted prompt source fails closed (no silent inline downgrade!)
  await assert.rejects(
    buildBehaviorPreservingMigrationPlan({ workflows }),
    /No promoted prompt source provided for 'consultation'/,
  );

  // 2. Wrong promoted release prefix fails closed unless --allow-any-promoted-release
  const wrongRelease = makePromotedFixture();
  wrongRelease.consultation.releaseId = 'deadbeef-0000-4000-8000-000000000000';
  await assert.rejects(
    buildBehaviorPreservingMigrationPlan({ workflows, promotedPrompts: wrongRelease }),
    /Promoted release mismatch for 'consultation': expected prefix '1bab2970'/,
  );

  // 3. Already-configured/evolved workflow is protected (skipped_already_configured)
  const evolvedWf = structuredClone(workflows[0]);
  evolvedWf.proposal.llm = {
    model: { provider: 'deepseek', name: 'deepseek-chat' },
    systemPrompt: 'Already evolved revision v9.',
  };
  const protectedPlan = await buildBehaviorPreservingMigrationPlan({
    workflows: [evolvedWf],
    promotedPrompts: makePromotedFixture(),
  });
  assert.equal(protectedPlan.items[0].action, 'skipped_already_configured');
  assert.equal(protectedPlan.summary.skippedAlreadyConfigured, 1);
  assert.equal(protectedPlan.summary.toMigrate, 0);
});

test('CLI defaults to read-only --dry-run, rejects unconfirmed --apply, and applies + verifies readback on explicit confirmation', async t => {
  const state = {
    workflows: makeFixtureWorkflows().slice(0, 3),
    published: [
      { id: 'e889649c-8572-4021-96db-2b79414e4d20', revision: 3, targetType: 'CommunicationIntake' },
    ],
    writes: [],
  };

  const foundryMock = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    res.setHeader('content-type', 'application/json');

    if (req.url === '/health') {
      res.end(JSON.stringify({ status: 'ok', ontologyRelease: 'b'.repeat(64) }));
      return;
    }
    if (req.url === '/ontology/services/workflows') {
      res.end(JSON.stringify({ items: structuredClone(state.workflows) }));
      return;
    }
    if (req.url === '/ontology/services/rules') {
      res.end(JSON.stringify({
        items: [
          { id: 'r1', workflow: '9cd15574-3064-4736-b228-dabd0619bbef', query: { type: 'OutreachThread' } },
          { id: 'r2', workflow: '00000000-0000-4000-8000-000000000103', query: { type: 'WebPage' } },
        ],
      }));
      return;
    }
    if (req.url === '/ontology/services/published_workflows') {
      res.end(JSON.stringify({ items: structuredClone(state.published) }));
      return;
    }
    if (req.url === '/ontology/services/save_workflow') {
      state.writes.push({ op: 'save_workflow', body });
      const idx = state.workflows.findIndex(w => w.id === body.id);
      assert.ok(idx >= 0, `Unknown workflow ${body.id}`);
      assert.equal(state.workflows[idx].revision, body.revision);
      const nextRev = body.revision + 1;
      state.workflows[idx] = {
        ...state.workflows[idx],
        name: body.name,
        description: body.description,
        steps: body.steps,
        proposal: body.proposal,
        revision: nextRev,
      };
      res.end(JSON.stringify({ id: body.id, revision: nextRev, name: body.name }));
      return;
    }
    if (req.url === '/ontology/services/publish_workflow') {
      state.writes.push({ op: 'publish_workflow', body });
      const wf = state.workflows.find(w => w.id === body.id);
      assert.ok(wf);
      assert.equal(wf.revision, body.revision);
      wf.publication = { revision: body.revision, targetType: body.targetType };
      state.published = state.published.filter(p => p.id !== body.id);
      state.published.push({ id: body.id, revision: body.revision, targetType: body.targetType });
      res.end(JSON.stringify({ id: body.id, revision: body.revision, targetType: body.targetType }));
      return;
    }
    res.writeHead(404).end(JSON.stringify({ error: 'not found' }));
  });
  foundryMock.listen(0, '127.0.0.1');
  await once(foundryMock, 'listening');
  t.after(() => new Promise(resolve => foundryMock.close(resolve)));

  const tmpDir = await mkdtemp(join(tmpdir(), 'mdn-migrate-llm-test-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const promotedFile = join(tmpDir, 'promoted.json');
  await writeFile(promotedFile, JSON.stringify(makePromotedFixture()), 'utf8');

  const foundryUrl = `http://127.0.0.1:${foundryMock.address().port}`;
  const baseArgs = ['--foundry-url', foundryUrl, '--token', 'synthetic-op-token', '--promoted-prompts-file', promotedFile];

  // 1. Default CLI mode is --dry-run (ZERO writes!)
  assert.equal(parseCliArgs([]).mode, 'dry-run');
  const dryRunResult = await runCli(baseArgs);
  assert.equal(dryRunResult.mode, 'dry-run');
  assert.equal(dryRunResult.summary.toMigrate, 3);
  assert.equal(state.writes.length, 0, 'Dry-run MUST perform zero writes');

  // 2. --apply without confirmation flags fails closed (ZERO writes!)
  await assert.rejects(
    runCli([...baseArgs, '--apply']),
    /--confirm-operator/,
  );
  await assert.rejects(
    runCli([...baseArgs, '--apply', '--confirm-operator', 'sonic']),
    /--confirm-plan-digest mismatch/,
  );
  await assert.rejects(
    runCli([...baseArgs, '--apply', '--confirm-operator', 'sonic', '--confirm-plan-digest', 'sha256:' + '0'.repeat(64)]),
    /--confirm-plan-digest mismatch/,
  );
  assert.equal(state.writes.length, 0);

  // 3. Direct applyMigrationPlan refuses live production gateway port unless --allow-live-apply
  await assert.rejects(
    applyMigrationPlan(
      { service: async () => { throw new Error('must not be called'); } },
      dryRunResult,
      {
        confirmOperator: 'sonic',
        confirmPlanDigest: dryRunResult.planDigest,
        isProductionGateway: true,
        allowLiveApply: false,
      },
    ),
    /--allow-live-apply/,
  );

  // 4. --apply with exact operator + planDigest confirmation succeeds & verifies readback
  const applyResult = await runCli([
    ...baseArgs,
    '--apply',
    '--confirm-operator',
    'sonic',
    '--confirm-plan-digest',
    dryRunResult.planDigest,
  ]);
  assert.equal(applyResult.mode, 'apply');
  assert.equal(applyResult.applied.length, 3);
  assert.ok(applyResult.readback.every(r => r.verified === true));
  assert.equal(state.writes.filter(w => w.op === 'save_workflow').length, 3);
  assert.equal(state.writes.filter(w => w.op === 'publish_workflow').length, 3);

  // 5. Re-running dry-run after apply is 100% idempotent (all unchanged!)
  const secondDryRun = await runCli(baseArgs);
  assert.equal(secondDryRun.summary.toMigrate, 0);
  assert.equal(secondDryRun.summary.unchanged, 3);
});

test('Explicit opt-in ExternalDistribution governed follow-up plan & fixture enforce trial + approval gates', async t => {
  const fixturePath = join(MDN_FOUNDRY_DIR, 'scripts', 'fixtures', 'external-distribution-governed-revision.json');
  const fixtureData = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const plan = buildExternalDistributionGovernedRevisionPlan(fixtureData.workflows[0], {
    ontologyRelease: 'c'.repeat(64),
  });

  assert.equal(plan.planKind, 'governed_external_distribution_followup_revision');
  assert.equal(plan.artifactKind, 'workflow_revision');
  assert.equal(plan.artifact.kind, 'workflow_revision');
  assert.equal(plan.artifact.target_ontology, 'MDNCompany');
  assert.equal(plan.artifact.targetType, 'WebPage');
  assert.equal(plan.artifact.candidateStepConfig.stepId, 'ExternalDistributionProposal');
  assert.equal(plan.remediatesDefectCode, EXTERNAL_DISTRIBUTION_DEFECT_CARRYOVER_CODE);
  assert.equal(plan.governanceGates.requiresTrialValidation, true);
  assert.equal(plan.governanceGates.requiresOwnerAuthorization, true);
  assert.equal(plan.artifact.baseRevision, 2);
  assert.equal(plan.artifact.candidateRevision, 3);
  assert.equal(plan.artifact.candidateStepConfig.llm.systemPrompt, AIP_EXTERNAL_DISTRIBUTION_SYSTEM_PROMPT);
  assert.equal(plan.artifact.candidateStepConfig.llm.noToolReminder, AIP_EXTERNAL_DISTRIBUTION_NO_TOOL_REMINDER);
  assert.equal(plan.artifactDigest, jcsDigest(plan.artifact));
  assert.notEqual(plan.summary.candidateBodyDigest, plan.summary.baseBodyDigest);
  assert.equal(plan.summary.candidateBodyDigest, foundryDigest(extractWorkflowBody(plan.savePayload)));

  // CLI dry-run against the explicit opt-in fixture works offline
  const cliOut = await runCli(['--plan', 'external-distribution-fix', '--fixture', fixturePath]);
  assert.equal(cliOut.mode, 'dry-run');
  assert.equal(cliOut.artifactKind, 'workflow_revision');
  assert.equal(cliOut.artifactDigest, plan.artifactDigest);

  // Governed apply fails closed without trial receipt + approval ID + operator confirmation
  const noopClient = { service: async () => { throw new Error('must not mutate'); } };
  await assert.rejects(
    applyGovernedExternalDistributionPlan(noopClient, plan, {
      confirmOperator: 'sonic',
      confirmPlanDigest: plan.planDigest,
    }),
    /--confirm-governed-trial-approved/,
  );
  await assert.rejects(
    applyGovernedExternalDistributionPlan(noopClient, plan, {
      confirmOperator: 'sonic',
      confirmPlanDigest: plan.planDigest,
      confirmGovernedTrialApproved: true,
      trialReceiptDigest: 'bad-digest',
      approvalId: 'appr-1',
    }),
    /--trial-receipt-digest/,
  );
  await assert.rejects(
    applyGovernedExternalDistributionPlan(noopClient, plan, {
      confirmOperator: 'sonic',
      confirmPlanDigest: plan.planDigest,
      confirmGovernedTrialApproved: true,
      trialReceiptDigest: 'sha256:' + 'e'.repeat(64),
    }),
    /--approval-id/,
  );

  // Succeeds when ALL governed confirmations are present against a fake client
  const recorded = [];
  const fakeClient = {
    async service(op, body) {
      recorded.push({ op, body });
      if (op === 'save_workflow') return { id: body.id, revision: body.revision + 1 };
      if (op === 'publish_workflow') return { id: body.id, revision: body.revision, targetType: body.targetType };
      throw new Error(op);
    },
  };
  const applied = await applyGovernedExternalDistributionPlan(fakeClient, plan, {
    confirmOperator: 'sonic',
    confirmPlanDigest: plan.planDigest,
    confirmGovernedTrialApproved: true,
    trialReceiptDigest: 'sha256:' + 'e'.repeat(64),
    approvalId: 'appr-001',
  });
  assert.equal(applied.mode, 'apply_governed_followup');
  assert.equal(applied.publishedRevision, 3);
  assert.deepEqual(recorded.map(r => r.op), ['save_workflow', 'publish_workflow']);
});

test('Retired shadow-agent runner CLI fails closed by default and all new/updated files contain ZERO PII or secrets', async () => {
  assert.equal(RETIRED_FOR_FOUNDRY_WORKFLOWS, true);

  let exitCode = 0;
  let stderr = '';
  try {
    await execFileAsync(process.execPath, [join(MDN_FOUNDRY_DIR, 'evolve', 'run-crm-evolve.mjs')], {
      timeout: 5000,
    });
  } catch (err) {
    exitCode = err.code;
    stderr = String(err.stderr ?? '');
  }
  assert.equal(exitCode, 2);
  assert.match(stderr, /RETIRED for Foundry workflow targets/);

  const findings = scanFilesForLeakage([
    join(MDN_FOUNDRY_DIR, 'scripts', 'migrate-workflow-llm.mjs'),
    join(MDN_FOUNDRY_DIR, 'scripts', 'fixtures', 'external-distribution-governed-revision.json'),
    join(MDN_FOUNDRY_DIR, 'test', 'configured-deepseek.test.mjs'),
    join(MDN_FOUNDRY_DIR, 'test', 'ensure-published-workflow.test.mjs'),
    join(MDN_FOUNDRY_DIR, 'test', 'migrate-workflow-llm.test.mjs'),
    join(MDN_FOUNDRY_DIR, 'evolve', 'README.md'),
    join(MDN_FOUNDRY_DIR, 'evolve', 'LIVE-EVOLVE-REPORT.md'),
    join(MDN_FOUNDRY_DIR, 'evolve', 'run-crm-evolve.mjs'),
    join(MDN_FOUNDRY_DIR, 'evolve', 'promoted-prompt-loader.mjs'),
  ]);
  assert.deepEqual(findings, [], `Unexpected PII/secret findings: ${JSON.stringify(findings)}`);
  assert.deepEqual(scanSensitiveLeakage(AIP_EXTERNAL_DISTRIBUTION_SYSTEM_PROMPT), []);
});
