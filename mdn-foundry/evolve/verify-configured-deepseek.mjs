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
    migrationReminder: '请使用工具完成操作：先调 evaluate_function(GetCommunicationIntakeContext)，再调 apply_action(ProposeCommunicationIntakeConsultation)，最后调 submit_workflow_proposal({})。',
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
    migrationReminder: '请使用工具完成操作：先调 evaluate_function(GetOutreachFollowUpContext)，再调 apply_action(ProposeOutreachFollowUp)，最后调 submit_workflow_proposal({})。',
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
const noToolReply = 'Synthetic model acknowledgement without a tool call.';
const genericReminder = '请使用工具完成操作：先读取上下文，调用对应发布 Action 暂存提案，最后调 submit_workflow_proposal({})。';
const changedPrompt = '  合成工作流修订版。\r\n\n';
const changedReminder = '  合成工作流提醒修订版 🧪。\r\n\n';
const toolCall = (name, input, turn) => ({
  id: 'synthetic-tool-' + turn, type: 'function', function: { name, arguments: JSON.stringify(input) },
});

// 仅归一化隔离运行生成的标识与时间。每个请求的系统提示词仍独立进行逐字比较。
function comparableRun({ requests, result, scenario }) {
  const { taskId, workflowRunId, object } = requests[0].context;
  const ids = [
    [taskId, '<task>'], [workflowRunId, '<run>'], [scenario.id, '<scenario>'], [object.id, '<target>'],
  ];
  for (const { ref, after } of scenario.objects) {
    if (ref.type === 'ExternalDispatch') {
      assert.ok(after.dedupeKey);
      ids.push([ref.id, '<dispatch>'], [after.dedupeKey, '<dispatch-dedupe>']);
    }
  }
  const normalize = (value, key) => {
    if (Array.isArray(value)) return value.map(item => normalize(item));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, normalize(item, name)]));
    }
    if (typeof value !== 'string') return value;
    if (['nextFollowUpAt', 'occurredAt', 'recordedAt', 'updatedAt'].includes(key)
      && /^\d{4}-\d{2}-\d{2}T.+Z$/.test(value) && Date.parse(value) !== Date.parse(date)) {
      return '<generated-time>';
    }
    return ids.reduce((text, [id, placeholder]) => text.replaceAll(id, placeholder), value);
  };
  const bodies = requests.map(({ body }) => normalize({
    ...body,
    messages: body.messages.map(message => {
      if (message.role === 'tool') return { ...message, content: JSON.parse(message.content) };
      return message;
    }),
  }));
  const sortByDigest = list => list.map(item => normalize(item)).sort((a, b) => digest(a).localeCompare(digest(b)));
  return {
    bodies,
    effects: {
      validator: normalize(result), objects: sortByDigest(scenario.objects), links: sortByDigest(scenario.links),
      scenarioState: scenario.state, scenarioRevision: scenario.revision, review: scenario.review,
    },
  };
}

function compareNoToolRuns(t, fixture, legacy, configured) {
  const actual = comparableRun(configured);
  const expected = comparableRun(legacy);
  assert.equal(actual.bodies.length, expected.bodies.length);
  for (const [turn, body] of actual.bodies.entries()) {
    assert.equal(digest(body), digest(expected.bodies[turn]), fixture.key + ' HTTP turn ' + (turn + 1));
  }
  assert.equal(digest(actual.effects), digest(expected.effects), fixture.key + ' Scenario and validator effects');
  const earlier = legacy.requests[1].body.messages[3].content;
  const later = configured.requests[1].body.messages[3].content;
  assert.deepEqual(Buffer.from(later, 'utf8'), Buffer.from(earlier, 'utf8'));
  const reminderEvidence = text => ({
    codePoints: [...text].length, utf8Bytes: Buffer.byteLength(text), sha256: sha(text),
  });
  t.diagnostic(JSON.stringify({ synthetic: true, workflow: fixture.workflow.name, comparedTurns: actual.bodies.length,
    reminderMatches: earlier === later, legacyReminder: reminderEvidence(earlier), configuredReminder: reminderEvidence(later),
    comparableRequestDigest: digest(actual.bodies), comparableEffectsDigest: digest(actual.effects),
    stagedObjects: actual.effects.objects.map(item => item.ref.type), stagedLinks: actual.effects.links.map(item => item.type),
  }));
}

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
  const fixtureOrigins = new Set();
  let unexpectedFetches = 0;
  const loopback = async (handler) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(done => server.close(done)));
    const origin = 'http://127.0.0.1:' + server.address().port;
    fixtureOrigins.add(origin);
    return origin;
  };
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, options) => {
    if (!fixtureOrigins.has(new URL(input).origin)) {
      unexpectedFetches++;
      throw new Error('Unexpected fetch destination in the isolated fixture');
    }
    return nativeFetch(input, options);
  });
  const modelUrl = await loopback(async (request, response) => {
    try {
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.headers['content-type'], 'application/json');
      assert.equal(request.headers.authorization, 'Bearer ' + modelToken);
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      const context = JSON.parse(body.messages[1].content.split('\n').at(-1));
      const fixture = fixtures.find(item => item.type === context.object.type);
      const toolResults = body.messages.filter(message => message.role === 'tool');
      captured.push({ body, context });
      const firstTurn = body.messages.length === 2;
      if ((firstTurn && context.object.id !== 'consultation-revoked') || context.object.id.endsWith('-turn-cap')) {
        if (context.object.id.endsWith('-reminder-denied')) await clearance(false);
        if (context.object.id.endsWith('-reminder-canceled')) {
          const canceled = await gatewayRequest('/tasks/' + context.taskId + '/cancel', 'POST');
          assert.equal(canceled.state, 'canceled');
        }
        response.end(JSON.stringify({ choices: [{ message: { content: noToolReply } }] }));
        return;
      }
      const { proposal } = fixture.workflow;
      const action = { action: proposal.actions[0], scenarioId: context.scenarioId, input: fixture.actionInput(context.object) };
      const validator = { function: proposal.validation.function, scenarioId: context.scenarioId,
        input: { [proposal.validation.objectParameter]: context.object } };
      const stageCalls = [
        toolCall('evaluate_function', { function: fixture.type === 'WebPage' ? 'ListBuyerIntentClusters' : proposal.functions[0], scenarioId: context.scenarioId,
          input: fixture.contextInput(context.object) }, 0),
        toolCall('apply_action', action, 1),
        ...(!proposal.functions.includes(proposal.validation.function) ? [] : [toolCall('evaluate_function', validator, 2)]),
      ];
      const toolCalls = toolResults.length === 0
        ? (context.object.id === 'consultation-revoked' ? stageCalls.slice(0, 1) : stageCalls)
        : [toolCall('submit_workflow_proposal', {}, 3)];
      for (const result of toolResults) assert.equal(JSON.parse(result.content)?.error, undefined);
      response.end(JSON.stringify({ choices: [{ message: { tool_calls: toolCalls } }] }));
    } catch (error) {
      httpFailure ??= error;
      response.writeHead(500).end();
    }
  });
  Object.assign(process.env, {
    MDN_AIP_PROVIDER: destination.provider, MDN_AIP_MODEL: destination.name, MDN_AIP_API_KEY: modelToken,
    MDN_AIP_BASE_URL: modelUrl + '/v1', MDN_AIP_MAX_TURNS: '5',
    FOUNDRY_RULE_WORKFLOW_RESOLUTION: 'published-v1',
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
  async function gatewayRequest(path, method, input, status = 200) {
    const response = await fetch(gateway + path, {
      method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    const json = await response.json();
    assert.equal(response.status, status, JSON.stringify(json));
    return json;
  }
  const call = (operation, input, status) => gatewayRequest('/ontology/services/' + operation, 'POST', input, status);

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
  async function complete(fixture, queued, expectedPrompt, llm, outcome = 'completed') {
    const configured = llm !== undefined;
    const before = captured.length;
    assert.equal(await automate.runOne(), true);
    const dispatch = await row('workflow_runs', queued.id);
    assert.equal(dispatch.state, 'waiting-proposal', dispatch.error);
    const workerStarted = Date.now();
    assert.equal(await worker.runOne(), true);
    const workerFinished = Date.now();
    assert.ifError(httpFailure);
    const task = await row('tasks', dispatch.proposal_task);
    assert.equal(task.input.message, fixture.workflow.proposal.goal);
    assert.equal(task.state, ['completed', 'canceled'].includes(outcome) ? outcome : 'failed', task.error);
    assert.equal(await automate.runOne(), true);
    const settled = await row('workflow_runs', queued.id);
    assert.equal(settled.state, outcome === 'completed' ? 'waiting-approval' : 'failed', settled.error);
    const requests = captured.slice(before);
    const expectedSends = outcome === 'completed' ? 3 : outcome === 'turn-cap' ? 5 : 1;
    assert.equal(requests.length, expectedSends);
    const reminder = (configured ? llm.noToolReminder : fixture.migrationReminder) ?? genericReminder;
    assert.equal(requests[0].body.messages.length, 2);
    for (const { body } of requests.slice(1, outcome === 'turn-cap' ? undefined : 2)) {
      assert.ok(body.messages.length > 2);
      for (let index = 2; index < body.messages.length; index += 2) {
        assert.deepEqual(body.messages.slice(index, index + 2), [
          { role: 'assistant', content: noToolReply }, { role: 'user', content: reminder },
        ]);
      }
    }
    if (outcome === 'turn-cap') {
      assert.deepEqual(requests.map(({ body }) => body.messages.length), [2, 4, 6, 8, 10]);
    }
    if (outcome === 'completed') {
      const stageCalls = requests[2].body.messages[4].tool_calls;
      const expectedTools = ['evaluate_function', 'apply_action'];
      if (fixture.type === 'WebPage') expectedTools.push('evaluate_function');
      assert.deepEqual(stageCalls.map(call => call.function.name), expectedTools);
      assert.equal(JSON.parse(stageCalls[1].function.arguments).action, fixture.workflow.proposal.actions[0]);
    }
    if (outcome !== 'completed' && queued.object_ref.id !== 'consultation-revoked') {
      assert.equal(task.cognitive_tool_calls, 0);
    }
    for (const { body, context } of requests) {
      assert.equal(body.model, destination.name);
      assert.ok(body.messages[0].role === 'system' && body.messages[0].content === expectedPrompt,
        'System message differs from the effective workflow prompt');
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
      assert.equal(promptEvent.configurationDigest, digest(llm));
    }
    const traceJson = JSON.stringify(trace);
    assert.equal(traceJson.includes(JSON.stringify(expectedPrompt.trim()).slice(1, -1)), false);
    assert.equal(traceJson.includes(JSON.stringify(reminder).slice(1, -1)), false);
    assert.equal(traceJson.includes(fixture.workflow.proposal.goal), false);
    let evidence;
    if (outcome === 'denied') {
      assert.ok(trace.events.some(event => event.kind === 'egress' && event.state === 'blocked'));
    } else if (outcome === 'completed') {
      const validator = fixture.workflow.proposal.validation;
      const result = await gatewayRequest('/ontology/functions', 'POST', {
        function: validator.function, scenarioId: dispatch.proposal_scenario,
        input: { [validator.objectParameter]: queued.object_ref },
      });
      assert.equal(result.valid, true, JSON.stringify(result));
      if (fixture.type !== 'CommunicationIntake') assert.equal(result.hasTier2Dispatch ?? result.hasStagedDispatch, true);
      const scenario = await gatewayRequest('/ontology/scenarios/' + dispatch.proposal_scenario, 'GET');
      assert.equal(scenario.conflicts, false);
      assert.ok(scenario.objects.length > 0);
      if (fixture.key === 'outreach') {
        const thread = scenario.objects.find(item => item.ref.type === fixture.type);
        const scheduledFrom = Date.parse(thread.after.nextFollowUpAt) - 5 * 86400_000;
        assert.ok(scheduledFrom >= workerStarted && scheduledFrom <= workerFinished,
          'Expected a staged follow-up five days after the worker run');
      }
      evidence = { requests, result, scenario };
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
      providerSends: requests.length, taskState: task.state, result: settled.state, outcome, fixtureCase: queued.object_ref.id,
      modelTrace: trace.events.filter(event => event.kind === 'model').map(event => event.state),
    }));
    return evidence;
  }

  for (const fixture of fixtures) {
    const original = await call('save_workflow', fixture.workflow);
    const publish = revision => call('publish_workflow', { id: original.id, revision, targetType: fixture.type });
    await publish(1);
    const rule = { name: fixture.rule, workflow: original.id, query: { type: fixture.type }, enabled: true };
    const binding = await call('save_rule', rule);
    const disable = () => call('save_rule', { ...rule, id: binding.id, revision: binding.revision, enabled: false });
    const expected = effectivePrompts[fixture.key];
    const legacy = await complete(fixture, await enqueue(fixture, 'legacy', 1), expected);
    const save = (revision, llm, status) => call('save_workflow', {
      ...fixture.workflow, id: original.id, revision,
      proposal: { ...fixture.workflow.proposal, llm },
    }, status);
    const migratedLlm = { model: destination, systemPrompt: expected,
      ...(fixture.migrationReminder === undefined ? {} : { noToolReminder: fixture.migrationReminder }),
    };
    if (fixture.key === 'consultation') {
      const sends = captured.length;
      for (const noToolReminder of [null, 42, '', ' \r\n\t']) {
        await save(1, { ...migratedLlm, noToolReminder }, 400);
      }
      assert.equal(captured.length, sends);
    }
    const migration = await save(1, migratedLlm);
    await publish(migration.revision);
    if (fixture.key !== 'consultation') {
      const migrated = await complete(fixture, await enqueue(fixture, 'migrated', 2), expected, migratedLlm);
      compareNoToolRuns(t, fixture, legacy, migrated);
      await disable();
      continue;
    }
    const changedLlm = { model: destination, systemPrompt: changedPrompt, noToolReminder: changedReminder };
    const draft = await save(2, changedLlm);
    const pinned = await enqueue(fixture, 'pinned-before-publication', 2);
    await publish(draft.revision);
    const migrated = await complete(fixture, pinned, expected, migratedLlm);
    compareNoToolRuns(t, fixture, legacy, migrated);
    await complete(fixture, await enqueue(fixture, 'next-publication', 3), changedPrompt, changedLlm);
    const revoked = await enqueue(fixture, 'revoked', 3);
    revokeAfterTurnOne = true;
    await complete(fixture, revoked, changedPrompt, changedLlm, 'denied');
    assert.equal(revokedAfterToolResult, true);
    revokeAfterTurnOne = false;
    await clearance(true);
    await complete(fixture, await enqueue(fixture, 'reminder-denied', 3), changedPrompt, changedLlm, 'denied');
    await clearance(true);
    await complete(fixture, await enqueue(fixture, 'reminder-canceled', 3), changedPrompt, changedLlm, 'canceled');
    await complete(fixture, await enqueue(fixture, 'turn-cap', 3), changedPrompt, changedLlm, 'turn-cap');
    const pending = await enqueue(fixture, 'pinned-before-rollback', 3);
    const readWorkflow = async () => (await call('workflows', {})).items.find(item => item.id === original.id);
    const before = await readWorkflow();
    const input = { id: original.id, revision: migration.revision, targetType: fixture.type,
      expectedGeneration: before.publicationGeneration, requestId: randomUUID() };
    const restored = await call('rollback_workflow', input);
    assert.equal(restored.previousRevision, draft.revision);
    assert.equal(restored.revision, migration.revision);
    assert.deepEqual(await call('rollback_workflow', input), restored);
    const after = await readWorkflow();
    assert.deepEqual(after, { ...before, publicationGeneration: restored.generation,
      publication: { revision: migration.revision, targetType: fixture.type } });
    await complete(fixture, pending, changedPrompt, changedLlm);
    const rolledBack = await complete(fixture, await enqueue(fixture, 'restored-configuration', migration.revision), expected, migratedLlm);
    compareNoToolRuns(t, fixture, legacy, rolledBack);
    t.diagnostic(JSON.stringify({ synthetic: true, rollback: restored, unchangedDraftRevision: after.revision }));
    await disable();
  }

  assert.equal(await automate.runOne(), false);
  assert.equal(await worker.runOne(), false);
  assert.equal(promotedReads, 4);
  assert.equal(unexpectedFetches, 0);
  assert.deepEqual(provenance.map(item => [item.workflowKey, item.source, item.legacy_prompt_mapping]), [
    ['consultation', 'mdn_agents_promoted', true],
    ['outreach', 'mdn_agents_promoted', true],
    ['unmapped', 'inline_fallback', true],
  ]);
  assert.equal((await db.query(`SELECT id FROM ${db.schema}.action_effects`)).rowCount, 0);
  const diagnostics = JSON.stringify([provenance, ...logs.map(log => log.mock.calls.map(call => call.arguments))]);
  for (const prompt of [...Object.values(overlay), ...Object.values(effectivePrompts), changedPrompt, changedReminder,
    genericReminder, ...fixtures.map(item => item.migrationReminder).filter(Boolean),
    ...fixtures.map(item => item.workflow.proposal.goal)]) {
    assert.equal(diagnostics.includes(JSON.stringify(prompt).slice(1, -1)), false);
  }
});
