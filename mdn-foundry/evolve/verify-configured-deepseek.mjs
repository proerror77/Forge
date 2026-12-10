// 仅在隔离 Foundry 和全新 PostgreSQL 实例中运行。模型输出与所有业务输入均为合成数据。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AIP_CONSULTATION_SYSTEM_PROMPT, DEFAULT_PROMOTED_AGENT_IDS,
  adaptPromotedPromptForFoundryTools, createDeepSeekAgentDriver, createPromotedPromptLoader,
} from '../implementation.mjs';
import { SEO_GEO_WORKFLOWS } from '../deploy/activate-v080-seo-geo.mjs';
import {
  ALL_SECURITY_GROUPS, configureNativeFoundrySecurity, propertySecurityGrants,
} from '../deploy/resident-host.mjs';

const engine = process.env.FORGE_CONFIGURED_FOUNDRY_ENGINE;
const databaseUrl = process.env.FORGE_CONFIGURED_TEST_DATABASE;
assert.ok(engine && databaseUrl, '需要 FORGE_CONFIGURED_FOUNDRY_ENGINE 和 FORGE_CONFIGURED_TEST_DATABASE');
const dbEndpoint = new URL(databaseUrl);
assert.equal(dbEndpoint.protocol, 'postgres:');
assert.equal(dbEndpoint.hostname, '127.0.0.1');
assert.ok(dbEndpoint.password === 'synthetic-only' && dbEndpoint.pathname === '/forge_configured',
  '需要独立的 forge_configured 测试库及合成口令');

const fromEngine = path => import(pathToFileURL(resolve(engine, path)).href);
const [
  { loadInstallation }, { Database }, { Metadata }, { Automation }, { Objects }, { digest },
  { Access, businessGrants, setGrants }, { setModelClearance }, { readConfig }, { createHostApp }, { createWorker },
] = await Promise.all([
  'packages/runtime/installation.js', 'packages/runtime/database.js', 'packages/runtime/metadata.js',
  'packages/runtime/automation.js', 'packages/runtime/objects.js', 'packages/core/identity.js',
  'packages/runtime/access.js', 'packages/runtime/model-egress.js', 'packages/core/config.js',
  'apps/gateway/host.js', 'apps/worker/start.js',
].map(fromEngine));

const sha = text => createHash('sha256').update(text).digest('hex');
const ref = (type, id) => ({ type, id });
const date = '2026-01-01T01:00:00Z';
const person = ref('Person', 'synthetic-owner');
const cluster = ref('BuyerIntentCluster', 'synthetic-cluster');
const destination = { provider: 'deepseek', name: 'deepseek-flash' };
const reviewer = 'synthetic-reviewer';
const operator = {
  owner: 'synthetic-operator', clientId: 'sonic-operator',
  scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write', 'actions:write'],
};
const token = 'synthetic-gateway-token-'.repeat(2);
const modelToken = 'synthetic-loopback-model-token';
const coreWorkflow = (name, goal, action, context, validator, mergeAction, parameter, extraFunctions) => ({
  name: name + 'Workflow', steps: [],
  proposal: {
    name, goal, actions: [action], functions: [context, ...extraFunctions], mergeAction,
    mergeObjectParameter: parameter, validation: { function: validator, objectParameter: parameter },
    reviewers: [reviewer], timeoutSeconds: 86400, maxToolCalls: 12,
  },
});
const distribution = SEO_GEO_WORKFLOWS.find(workflow => workflow.name === 'ExternalDistributionProposalWorkflow');
const fixtures = [
  {
    type: 'CommunicationIntake', rule: 'EscalatedCommunicationIntakeAipRule', key: 'consultation',
    workflow: coreWorkflow('AipCommunicationIntakeConsultation',
      '调用 GetCommunicationIntakeContext 读取合成沟通线索。调用 ProposeCommunicationIntakeConsultation 暂存提案，提交审批。',
      'ProposeCommunicationIntakeConsultation', 'GetCommunicationIntakeContext', 'ValidateCommunicationIntakeConsultation',
      'MergeCommunicationIntakeConsultation', 'intake', ['ListActiveOpportunities', 'ListPendingDecisions']),
    stateProperty: 'aipConsultationStatus', initial: 'pending',
    contextInput: object => ({ intake: object }),
    actionInput: object => ({
      intake: object, recommendedDisposition: 'archive_noise',
      consultationSummary: '合成测试，仅在场景中暂存会诊建议。', aipConfidence: 73,
    }),
  },
  {
    type: 'OutreachThread', rule: 'DueOutreachFollowUpRule', key: 'outreach',
    workflow: coreWorkflow('OutreachFollowUpProposal',
      '调用 GetOutreachFollowUpContext 读取合成外联线程，再用 ProposeOutreachFollowUp 暂存提案，提交审批。',
      'ProposeOutreachFollowUp', 'GetOutreachFollowUpContext', 'ValidateOutreachFollowUpProposal',
      'MergeOutreachFollowUpProposal', 'thread', ['ListOutreachThreads', 'ListActiveOpportunities']),
    stateProperty: 'replyState', initial: 'follow_up_due',
    contextInput: object => ({ thread: object }),
    actionInput: object => ({
      thread: object, strategyAction: 'send_follow_up', cadenceStage: 'd3_nudge',
      followUpStrategySummary: '合成测试，仅在场景中起草跟进建议。', nextFollowUpDays: 5,
      dispatchConnector: 'feishu_task', dispatchOperation: 'task_create',
      draftSubject: 'Synthetic follow-up', draftBody: 'Synthetic local draft.',
    }),
  },
  {
    type: 'WebPage', rule: 'SyntheticExternalDistributionRule', key: 'unmapped',
    workflow: { ...distribution, proposal: { ...distribution.proposal, reviewers: [reviewer] } },
    contextInput: () => ({}),
    actionInput: object => ({
      id: 'dist-local-' + object.id, name: 'Synthetic local distribution', channel: 'github_repo', locale: 'en',
      contentIdentity: 'open_reference_code', draftRef: 'synthetic-local.md',
      targetPage: object, cluster, ownerPerson: person,
    }),
  },
];
const overlay = {
  consultation: '合成会诊发布提示词。逐条核对测试线索、记录标识及上下文信息。仅在隔离场景生成草案，交由独立审核人判断。'.repeat(3),
  outreach: '合成外联发布提示词。逐条核对测试外联记录与模拟上下文。仅在隔离场景中草拟下一步联络内容，交由独立审核人判断。'.repeat(3),
};
const effectivePrompts = {
  consultation: adaptPromotedPromptForFoundryTools('consultation', overlay.consultation).systemPrompt,
  outreach: adaptPromotedPromptForFoundryTools('outreach', overlay.outreach).systemPrompt,
  unmapped: AIP_CONSULTATION_SYSTEM_PROMPT,
};
const changedPrompt = '  合成工作流修订版。\r\n\n';
const toolCall = (name, input, turn) => ({
  id: 'synthetic-tool-' + turn, type: 'function', function: { name, arguments: JSON.stringify(input) },
});

test('Forge DeepSeek transport through isolated Foundry Rules, Worker and Forge validators', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'forge-driver-evidence-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const schema = 'eigos_forge_driver_' + randomUUID().replaceAll('-', '');
  const db = new Database(databaseUrl, schema);
  t.after(async () => {
    try { await db.query('DROP SCHEMA IF EXISTS ' + db.schema + ' CASCADE'); }
    finally { await db.close(); }
  });
  await db.initialize();
  const captured = [];
  let httpFailure;
  let promotedReads = 0;
  let revokeAfterTurnOne = false;
  let revokedAfterToolResult = false;
  const clearance = active => setModelClearance(db, {
    owner: operator.owner, provider: destination.provider, model: destination.name, active,
    clearance: { sensitivity: 'CONFIDENTIAL', compartments: [] },
  });
  const loopback = async (handler) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(done => server.close(done)));
    return 'http://127.0.0.1:' + server.address().port;
  };
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, options) => {
    assert.equal(new URL(input).hostname, '127.0.0.1');
    return nativeFetch(input, options);
  });
  const modelUrl = await loopback(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.headers.authorization, 'Bearer ' + modelToken);
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      const context = JSON.parse(body.messages[1].content.split('\n').at(-1));
      const fixture = fixtures.find(item => item.type === context.object.type);
      const turn = body.messages.filter(message => message.role === 'tool').length;
      captured.push({ body, context, turn });
      const { proposal } = fixture.workflow;
      const action = { action: proposal.actions[0], scenarioId: context.scenarioId, input: fixture.actionInput(context.object) };
      const validator = { function: proposal.validation.function, scenarioId: context.scenarioId,
        input: { [proposal.validation.objectParameter]: context.object } };
      const calls = [
        toolCall('evaluate_function', { function: proposal.functions[0], scenarioId: context.scenarioId,
          input: fixture.contextInput(context.object) }, 0),
        toolCall('apply_action', action, 1),
        ...(!proposal.functions.includes(proposal.validation.function) ? [] : [toolCall('evaluate_function', validator, 2)]),
        toolCall('submit_workflow_proposal', {}, 3),
      ];
      if (turn > 0) assert.equal(JSON.parse(body.messages.at(-1).content)?.error, undefined);
      response.end(JSON.stringify({ choices: [{ message: { tool_calls: [calls[turn]] } }] }));
    } catch (error) {
      httpFailure ??= error;
      response.writeHead(500).end();
    }
  });
  Object.assign(process.env, {
    MDN_AIP_PROVIDER: destination.provider, MDN_AIP_MODEL: destination.name, MDN_AIP_API_KEY: modelToken,
    MDN_AIP_BASE_URL: modelUrl + '/v1', FOUNDRY_RULE_WORKFLOW_RESOLUTION: 'published-v1',
  });
  const manifest = execFileSync(process.execPath, [
    fileURLToPath(new URL('../package-installation.mjs', import.meta.url)), engine, dir,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const promotedToken = 'synthetic-promoted-read-token';
  const release = { id: randomUUID(), agent_version_id: randomUUID(), status: 'promoted',
    environment: 'production', candidate_digest: sha('synthetic-loopback-release') };
  const agentsUrl = await loopback((request, response) => {
    const [, agent, collection] = /^\/api\/agents\/([^/]+)\/(releases|versions)$/.exec(request.url) ?? [];
    const key = Object.keys(overlay).find(key => DEFAULT_PROMOTED_AGENT_IDS[key] === agent);
    if (!key || request.headers.authorization !== 'Bearer ' + promotedToken) {
      response.writeHead(404).end();
      return;
    }
    promotedReads++;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(collection === 'releases' ? [release] : [
      { id: release.agent_version_id, version: 2, model: 'deepseek-chat', system_prompt: overlay[key] },
    ]));
  });
  const provenance = [];
  const driver = createDeepSeekAgentDriver({
    promptLoader: createPromotedPromptLoader({
      baseUrl: agentsUrl, token: promotedToken, tenantId: 'synthetic-tenant', env: {}, envFile: null,
    }),
    logger: entry => provenance.push(entry),
  });
  // Fault injection after a real runtime Tool has returned to the driver, before its next send.
  const runConfigured = driver.runConfigured;
  t.mock.method(driver, 'runConfigured', async (prompt, tools, signal, config, authorizeSend) => {
    if (!revokeAfterTurnOne) return runConfigured(prompt, tools, signal, config, authorizeSend);
    const hookedTools = new Map(tools);
    const read = tools.get('evaluate_function');
    hookedTools.set('evaluate_function', { ...read, async invoke(input) {
      const result = await read.invoke(input);
      assert.equal(result?.error, undefined);
      assert.equal(result.intake.id, 'consultation-revoked');
      await clearance(false);
      revokedAfterToolResult = true;
      return result;
    } });
    return runConfigured(prompt, hookedTools, signal, config, authorizeSend);
  });
  const logs = ['info', 'warn', 'error'].map(level => t.mock.method(console, level, () => {}));
  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, installation.model.document.id);
  const ontology = installation.model.document.id;
  await setGrants(db, 'synthetic-publisher', [{ resource: ontology, permission: 'manage_definition' }]);
  const model = await metadata.publish(installation.model.document, capabilities,
    await Access.load(db, { owner: 'synthetic-publisher', scopes: [] }));
  await setGrants(db, operator.owner, [
    ...businessGrants(model), ...propertySecurityGrants(ontology),
    { resource: ontology, permission: 'manage_definition' },
  ]);
  await configureNativeFoundrySecurity(db, ontology, {
    memberships: [{ subject: operator.owner, groups: [...ALL_SECURITY_GROUPS] }],
  });
  await clearance(true);
  const access = await Access.load(db, operator);
  const objects = new Objects(db, model, access);
  await objects.create(person, { id: person.id, name: 'Synthetic owner' });
  const automate = new Automation(db, metadata, capabilities.actions, driver);
  const worker = createWorker(db, metadata, capabilities, driver, {}, { configuredWorkflows: true });
  const host = createHostApp(readConfig({ DATABASE_URL: databaseUrl, EIGOS_AUTH_MODE: 'development', EIGOS_DEV_TOKEN: token }),
    db, capabilities, ontology, async credential => credential === token ? operator : undefined, undefined,
    { licenseGate: false, warmKernel: false, workflowLlmDriver: driver });
  const gateway = await loopback(host.app);
  async function call(operation, input, status = 200) {
    const response = await fetch(gateway + '/ontology/services/' + operation, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    const json = await response.json();
    assert.equal(response.status, status, JSON.stringify(json));
    return json;
  }

  const times = { occurredAt: date, recordedAt: date, updatedAt: date };
  async function seed(object) {
    const base = { id: object.id, name: 'Synthetic record' };
    if (object.type === 'CommunicationIntake') {
      await objects.create(object, { ...base, ...times, channel: 'wechat', sourceSystem: 'synthetic',
        sourceId: object.id, projectKey: 'synthetic', dataScope: 'company_internal', triageState: 'decision_escalated', aipConsultationStatus: 'pending',
        peerLabel: 'Synthetic peer', peerFingerprint: 'synthetic-peer', topicSummary: 'Synthetic consultation context.',
        relationshipClass: 'lead', sellerSide: true, actionableSales: false, confidence: 58, classifierMode: 'jev_structured' });
    } else if (object.type === 'OutreachThread') {
      await objects.create(object, { ...base, recordedAt: date, updatedAt: date, threadRef: object.id, channel: 'gmail',
        peerLabel: 'Synthetic peer', peerFingerprint: 'synthetic-peer', subject: 'Synthetic follow-up',
        direction: 'outbound', replyState: 'follow_up_due', cadenceStage: 'initial', followUpAttemptCount: 0,
        lastOutboundAt: date, dataScope: 'company_internal', lastMessageSummary: 'Synthetic outreach context.' });
      await objects.link({ type: 'OutreachThreadOwner', from: object, to: person });
    } else {
      await objects.create(object, { ...base, ...times, url: 'https://example.invalid/' + object.id, path: '/' + object.id,
        locale: 'en', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'unmeasured', dataScope: 'public_safe',
        sourceSystem: 'synthetic', sourceId: object.id });
      if (object.id.endsWith('-legacy')) {
        await objects.create(cluster, { id: cluster.id, name: 'Synthetic intent', clusterCode: 'SYN', locale: 'en',
          buyerQuestion: 'Synthetic question?', intentType: 'system_workflow', priority: 'P1', fanOutQueries: ['Synthetic subquestion?'],
          evidenceOrigin: 'market_research', searchVolumeStatus: 'unmeasured', sourceSystem: 'synthetic',
          sourceId: cluster.id, dataScope: 'public_safe', ...times });
      }
    }
  }

  const row = async (table, id) => (await db.query(`SELECT * FROM ${db.schema}.${table} WHERE id=$1`, [id])).rows[0];
  const enqueue = async (fixture, key, revision) => {
    const object = ref(fixture.type, fixture.key + '-' + key);
    await seed(object);
    assert.equal(await automate.scanObjectRules(true), true);
    const { rows: [queued, duplicate] } = await db.query(`SELECT * FROM ${db.schema}.workflow_runs WHERE object_ref=$1`, [object]);
    assert.ok(queued, 'Missing run for ' + object.id);
    assert.equal(duplicate, undefined);
    assert.equal(queued.workflow_revision, revision);
    return queued;
  };
  async function complete(fixture, queued, expectedPrompt, configured, denied = false) {
    const before = captured.length;
    assert.equal(await automate.runOne(), true);
    const dispatch = await row('workflow_runs', queued.id);
    assert.equal(dispatch.state, 'waiting-proposal', dispatch.error);
    assert.equal(await worker.runOne(), true);
    assert.ifError(httpFailure);
    const task = await row('tasks', dispatch.proposal_task);
    assert.equal(task.input.message, fixture.workflow.proposal.goal);
    assert.equal(task.state, denied ? 'failed' : 'completed', task.error);
    assert.equal(await automate.runOne(), true);
    const settled = await row('workflow_runs', queued.id);
    assert.equal(settled.state, denied ? 'failed' : 'waiting-approval', settled.error);
    const requests = captured.slice(before);
    assert.equal(requests.length, denied ? 1 : fixture.type === 'WebPage' ? 4 : 3);
    for (const { body, context } of requests) {
      assert.equal(body.model, destination.name);
      assert.deepEqual(body.messages[0], { role: 'system', content: expectedPrompt });
      assert.equal(context.goal, fixture.workflow.proposal.goal);
      assert.equal(context.scenarioId, dispatch.proposal_scenario);
    }
    const trace = await call('execution_trace', { taskId: task.id });
    const promptEvent = trace.events.find(event => event.kind === 'workflow-model');
    assert.equal(Boolean(promptEvent), configured);
    if (configured) {
      assert.deepEqual(promptEvent.workflow, { id: queued.workflow_id, revision: queued.workflow_revision,
        step: fixture.workflow.proposal.name });
      assert.deepEqual(promptEvent.effectiveModel, destination);
      assert.equal(promptEvent.configurationDigest, digest({ model: destination, systemPrompt: expectedPrompt }));
    }
    assert.equal(JSON.stringify(trace).includes(JSON.stringify(expectedPrompt.trim()).slice(1, -1)), false);
    if (denied) {
      assert.ok(trace.events.some(event => event.kind === 'egress' && event.state === 'blocked'));
    } else {
      const validator = fixture.workflow.proposal.validation;
      const validation = await fetch(gateway + '/ontology/functions', {
        method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ function: validator.function, scenarioId: dispatch.proposal_scenario,
          input: { [validator.objectParameter]: queued.object_ref } }),
      });
      const result = await validation.json();
      assert.equal(validation.status, 200, JSON.stringify(result));
      assert.equal(result.valid, true, JSON.stringify(result));
      if (fixture.type !== 'CommunicationIntake') assert.equal(result.hasTier2Dispatch ?? result.hasStagedDispatch, true);
    }
    if (fixture.stateProperty) {
      const live = await objects.read(queued.object_ref);
      assert.equal(live.properties[fixture.stateProperty], fixture.initial);
    }
    assert.equal((await objects.queryAll({ type: 'ExternalDispatch' })).length, 0);
    assert.equal((await objects.queryAll({ type: 'DistributionAsset' })).length, 0);
    t.diagnostic(JSON.stringify({ synthetic: true, ontologyRelease: model.release, run: queued.id,
      task: task.id, scenario: dispatch.proposal_scenario, workflowId: queued.workflow_id,
      workflow: fixture.workflow.name, revision: queued.workflow_revision,
      configured, configurationDigest: promptEvent?.configurationDigest, promptSha256: sha(expectedPrompt),
      providerSends: requests.length, result: settled.state }));
    return requests[0].body.messages[0].content;
  }

  for (const fixture of fixtures) {
    const original = await call('save_workflow', fixture.workflow);
    const publish = revision => call('publish_workflow', { id: original.id, revision, targetType: fixture.type });
    await publish(1);
    const rule = { name: fixture.rule, workflow: original.id, query: { type: fixture.type }, enabled: true };
    const binding = await call('save_rule', rule);
    const disable = () => call('save_rule', { ...rule, id: binding.id, revision: binding.revision, enabled: false });
    const expected = effectivePrompts[fixture.key];
    const legacy = await complete(fixture, await enqueue(fixture, 'legacy', 1), expected, false);
    const save = (revision, systemPrompt) => call('save_workflow', {
      ...fixture.workflow, id: original.id, revision,
      proposal: { ...fixture.workflow.proposal, llm: { model: destination, systemPrompt } },
    });
    const migration = await save(1, legacy);
    await publish(migration.revision);
    if (fixture.key !== 'consultation') {
      await complete(fixture, await enqueue(fixture, 'migrated', 2), expected, true);
      await disable();
      continue;
    }
    const draft = await save(2, changedPrompt);
    const pinned = await enqueue(fixture, 'pinned-before-publication', 2);
    await publish(draft.revision);
    await complete(fixture, pinned, expected, true);
    await complete(fixture, await enqueue(fixture, 'next-publication', 3), changedPrompt, true);
    const revoked = await enqueue(fixture, 'revoked', 3);
    revokeAfterTurnOne = true;
    await complete(fixture, revoked, changedPrompt, true, true);
    assert.equal(revokedAfterToolResult, true);
    revokeAfterTurnOne = false;
    await clearance(true);
    await disable();
  }

  assert.equal(await automate.runOne(), false);
  assert.equal(await worker.runOne(), false);
  assert.equal(promotedReads, 4);
  assert.deepEqual(provenance.map(item => [item.workflowKey, item.source, item.legacy_prompt_mapping]), [
    ['consultation', 'mdn_agents_promoted', true],
    ['outreach', 'mdn_agents_promoted', true],
    ['unmapped', 'inline_fallback', true],
  ]);
  assert.equal((await db.query(`SELECT id FROM ${db.schema}.action_effects`)).rowCount, 0);
  const diagnostics = JSON.stringify([provenance, ...logs.map(log => log.mock.calls.map(call => call.arguments))]);
  for (const prompt of [...Object.values(overlay), ...Object.values(effectivePrompts), changedPrompt]) {
    assert.equal(diagnostics.includes(JSON.stringify(prompt).slice(1, -1)), false);
  }
});
