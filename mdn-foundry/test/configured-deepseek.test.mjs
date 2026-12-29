import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createDeepSeekAgentDriver, resolveSystemPromptForWorkflow } from '../implementation.mjs';

const token = 'synthetic-driver-token';
const model = { provider: 'deepseek', name: 'deepseek-flash' };
const configuration = {
  model,
  systemPrompt: '  合成 system prompt\r\n\n',
  workflow: { id: 'synthetic-workflow', revision: 2, step: 'synthetic-proposal' },
};
const prompt = 'Use GetCommunicationIntakeContext for the existing synthetic goal.';
const genericReminder = '请使用工具完成操作：先读取上下文，调用对应发布 Action 暂存提案，最后调 submit_workflow_proposal({})。';
const consultationReminder = '请使用工具完成操作：先调 evaluate_function(GetCommunicationIntakeContext)，再调 apply_action(ProposeCommunicationIntakeConsultation)，最后调 submit_workflow_proposal({})。';
const outreachReminder = '请使用工具完成操作：先调 evaluate_function(GetOutreachFollowUpContext)，再调 apply_action(ProposeOutreachFollowUp)，最后调 submit_workflow_proposal({})。';
const exactReminder = '  合成提醒 🧪\r\n\n';

function completion(tool, args) {
  return { choices: [{ message: { tool_calls: [
    { id: 'call-' + tool, type: 'function', function: { name: tool, arguments: JSON.stringify(args) } },
  ] } }] };
}

test('认知任务只按目标、获准的读取函数和提案动作选择专用提示', () => {
  const routes = [
    ['Evidence', 'GetMeetingFollowThroughContext', 'ProposePostMeetingFollowThrough', 'post_meeting'],
    ['OutreachThread', 'GetOutreachFollowUpContext', 'ProposeOutreachFollowUp', 'outreach'],
    ['SalesCollateralRequest', 'GetSalesCollateralContext', 'ProposeTailoredSalesCollateral', 'sales_collateral'],
    ['CommunicationIntake', 'GetCommunicationIntakeContext', 'ProposeCommunicationIntakeConsultation', 'consultation'],
  ];
  const route = (type, functions, actions) => resolveSystemPromptForWorkflow('Instructions\n' + JSON.stringify({
    scenarioId: 'assigned', object: { type, id: 'one' }, goal: '提及 GetMeetingFollowThroughContext 和 OutreachThread',
    ontology: { functions, actions, objects: routes.map(([apiName]) => ({ apiName })) },
  }));
  for (const [type, fn, action, expected] of routes) {
    const functions = [{ apiName: fn, description: 'GetMeetingFollowThroughContext' }];
    const actions = [{ apiName: action }];
    assert.equal(route(type, functions, actions).workflowKey, expected);
    for (const decision of [route(type, [], actions), route(type, functions, []), route('Other', functions, actions)]) {
      assert.equal(decision.workflowKey, 'unmapped');
      assert.match(decision.systemPrompt, /Scenario/);
      assert.doesNotMatch(decision.systemPrompt + decision.nudge, /GetCommunicationIntakeContext|Propose[A-Z]/);
    }
  }
});

test('configured driver controls every HTTP turn and retains exact prompt and goal', async t => {
  const requests = [];
  const events = [];
  const provenance = [];
  const configured = { ...configuration, noToolReminder: exactReminder };
  let mode = 'tools';
  let redirectHits = 0;
  const server = createServer(async (req, res) => {
    if (req.url === '/redirected') {
      redirectHits++;
      res.end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    events.push('fetch');
    requests.push({ url: req.url, authorization: req.headers.authorization, body });
    if (mode === 'redirect') {
      res.writeHead(307, { location: '/redirected' }).end();
      return;
    }
    if (mode === 'error') {
      res.writeHead(503).end(body.messages[0].content);
      return;
    }
    if (mode === 'no-tool') {
      res.end(JSON.stringify({ choices: [{ message: { content: 'Synthetic reply without tools.' } }] }));
      return;
    }
    const first = body.messages.length === 2;
    res.end(JSON.stringify(first ? completion('read_fixture', { id: 'only' }) : completion('submit_workflow_proposal', {})));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const installedEnv = {
    MDN_AIP_PROVIDER: model.provider, MDN_AIP_MODEL: model.name,
    MDN_AIP_BASE_URL: endpoint + '/v1', MDN_AIP_API_KEY: token, MDN_AIP_MAX_TURNS: '10',
  };
  const previous = Object.fromEntries(Object.keys(installedEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, installedEnv);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let overlayReads = 0;
  const driver = createDeepSeekAgentDriver({
    promptLoader: { resolveForWorkflow() { overlayReads++; throw new Error('Unexpected overlay lookup'); } },
    onPromptResolved: entry => provenance.push(entry),
    logger: entry => provenance.push(entry),
  });
  assert.deepEqual(driver.supportedModels, [model]);
  assert.ok(Object.isFrozen(driver.supportedModels[0]));
  // A configured run uses the installed transport. All test URLs are loopback.
  process.env.MDN_AIP_BASE_URL = endpoint + '/env-drift';
  process.env.MDN_AIP_MODEL = 'uninstalled-model';
  const signal = AbortSignal.timeout(5000);
  const denial = new Error('synthetic clearance revoked');
  let revoked = false;
  let revokeOnTool = false;
  const authorize = async () => {
    events.push('authorize');
    if (revoked) throw denial;
  };
  const tools = new Map([
    ['read_fixture', { description: 'Read synthetic record', async invoke(args) {
      events.push('tool');
      assert.deepEqual(args, { id: 'only' });
      if (revokeOnTool) revoked = true;
      return { value: 'synthetic-tool-result' };
    } }],
    ['submit_workflow_proposal', { description: 'Complete synthetic test', async invoke() {
      events.push('complete');
      return { completed: true };
    } }],
  ]);

  for (const [invalid, error] of [
    [{ ...configuration, model: { ...model, provider: 'other' } }, /does not support/],
    [{ ...configuration, model: { ...model, name: 'uninstalled-model' } }, /does not support/],
    [{ ...configuration, baseUrl: endpoint + '/redirected' }, /Invalid configured/],
    [{ ...configuration, model: { ...model, url: endpoint + '/redirected' } }, /Invalid configured/],
    [{ ...configuration, systemPrompt: '  \n' }, /Invalid configured/],
    [{ ...configuration, workflow: { ...configuration.workflow, revision: 0 } }, /Invalid configured/],
    ...[null, undefined, 42, false, [], {}, new String('synthetic'), '', ' \r\n\t'].map(noToolReminder => [
      { ...configuration, noToolReminder }, /Invalid configured/,
    ]),
  ]) {
    await assert.rejects(driver.runConfigured(prompt, tools, signal, invalid, authorize), error);
  }
  await assert.rejects(driver.runConfigured(prompt, tools, signal, configuration), /requires send authorization/);
  await assert.rejects(driver.run(prompt, tools, signal, configuration), /requires runConfigured/);
  revoked = true;
  await assert.rejects(driver.runConfigured(prompt, tools, signal, configuration, authorize), error => error === denial);
  assert.deepEqual(events.splice(0), ['authorize']);
  assert.equal(requests.length, 0);
  revoked = false;

  await driver.runConfigured(prompt, tools, signal, configured, authorize);
  assert.deepEqual(events.splice(0), ['authorize', 'fetch', 'tool', 'authorize', 'fetch', 'complete']);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.authorization, 'Bearer ' + token);
    assert.equal(request.body.model, model.name);
    assert.deepEqual(request.body.messages.slice(0, 2), [
      { role: 'system', content: configuration.systemPrompt }, { role: 'user', content: prompt },
    ]);
  }
  assert.deepEqual(requests[1].body.messages.at(-1), {
    role: 'tool', tool_call_id: 'call-read_fixture', content: '{"value":"synthetic-tool-result"}',
  });
  assert.equal(requests.some(({ body }) => body.messages.some(message => message.content === exactReminder)), false);

  revokeOnTool = true;
  await assert.rejects(driver.runConfigured(prompt, tools, signal, configuration, authorize), error => error === denial);
  assert.deepEqual(events.splice(0), ['authorize', 'fetch', 'tool', 'authorize']);
  assert.equal(requests.length, 3);
  revoked = false;

  mode = 'redirect';
  await assert.rejects(driver.runConfigured(prompt, tools, signal, configuration, authorize), /fetch failed/);
  assert.deepEqual(events.splice(0), ['authorize', 'fetch']);
  assert.equal(redirectHits, 0);
  mode = 'error';
  await assert.rejects(driver.runConfigured(prompt, tools, signal, configuration, authorize), {
    message: 'DeepSeek AIP API HTTP 503',
  });
  assert.deepEqual(events.splice(0), ['authorize', 'fetch']);
  assert.equal(requests.length, 5);
  mode = 'no-tool';
  const controller = new AbortController();
  const cancellation = new Error('Synthetic cancellation during second authorization');
  let checks = 0;
  await assert.rejects(driver.runConfigured(prompt, tools, controller.signal, configured, async () => {
    events.push('authorize');
    if (++checks === 2) controller.abort(cancellation);
  }), error => error === cancellation);
  assert.deepEqual(events.splice(0), ['authorize', 'fetch', 'authorize']);
  assert.equal(requests.length, 6);

  Object.assign(process.env, installedEnv);
  const legacyDriver = createDeepSeekAgentDriver({
    promptLoader: { async resolveForWorkflow(workflowKey, systemPrompt) {
      return { systemPrompt, provenance: { workflowKey, source: 'synthetic-inline' } };
    } },
    logger: null,
  });
  process.env.MDN_AIP_MAX_TURNS = '4';
  for (const [goal, expected, legacy] of [
    [prompt, consultationReminder, true],
    ['Use GetOutreachFollowUpContext for the synthetic goal.', outreachReminder, true],
    ['Use an unmapped synthetic tool.', genericReminder, true],
    [prompt, genericReminder, false],
    [prompt, exactReminder, false],
  ]) {
    const start = requests.length;
    if (legacy) {
      await legacyDriver.run(goal, tools, signal);
    } else {
      const selected = expected === genericReminder ? configuration : { ...configuration, noToolReminder: expected };
      await driver.runConfigured(goal, tools, signal, selected, authorize);
    }
    const turns = requests.slice(start);
    assert.deepEqual(turns.map(({ body }) => body.messages.length), [2, 4, 6, 8]);
    for (const { body } of turns.slice(1)) {
      for (let index = 2; index < body.messages.length; index += 2) {
        assert.equal(body.messages[index].role, 'assistant');
        assert.equal(body.messages[index + 1].role, 'user');
        assert.deepEqual(Buffer.from(body.messages[index + 1].content, 'utf8'), Buffer.from(expected, 'utf8'));
      }
    }
    assert.deepEqual(events.splice(0), Array.from({ length: 4 }, () => legacy ? ['fetch'] : ['authorize', 'fetch']).flat());
  }
  for (const [maxTurns, expected] of [['1', 4], ['100', 20]]) {
    process.env.MDN_AIP_MAX_TURNS = maxTurns;
    await driver.runConfigured(prompt, tools, signal, configuration, authorize);
    assert.deepEqual(events.splice(0), Array.from({ length: expected }, () => ['authorize', 'fetch']).flat());
    await legacyDriver.run(prompt, tools, signal);
    assert.deepEqual(events.splice(0), Array(expected).fill('fetch'));
  }
  assert.equal(overlayReads, 0);
  assert.deepEqual(provenance, []);
  assert.deepEqual(driver.getPromptProvenanceHistory(), []);

  for (const userRequest of ['经营总览', '商机管线', '客户', '查询 ProposePostMeetingFollowThrough 的定义']) {
    const ordinary = 'Use the authorized Ontology\n' + JSON.stringify({
      taskId: 'task', userRequest, ontology: {
        objects: [{ apiName: 'OutreachThread' }], functions: [{ apiName: 'GetMeetingFollowThroughContext' }],
      },
    });
    requests.length = 0;
    process.env.MDN_AIP_MAX_TURNS = '4';
    await legacyDriver.run(ordinary, tools, signal);
    const first = requests[0].body.messages;
    assert.equal(first[1].content, ordinary);
    assert.match(first[0].content, /Ontology/);
    assert.match(requests[1].body.messages.at(-1).content, /Ontology/);
    for (const { body } of requests) {
      const prompts = body.messages.filter((_, i) => i !== 1).map(m => m.content).join(' ');
      assert.doesNotMatch(prompts, /GetMeetingFollowThroughContext|OutreachThread|submit_workflow_proposal|Propose[A-Z]/);
    }
  }
});

test('configured driver honors multi-model supportedModels, fails closed on unsupported models, and retires default overlay with legacy_prompt_mapping logs', async t => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push({ url: req.url, authorization: req.headers.authorization, body });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(completion('submit_workflow_proposal', {})));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  // Stand up a canary :8787-like agents server; default driver MUST NEVER touch it!
  let agentsHits = 0;
  const agentsCanary = createServer((_req, res) => {
    agentsHits += 1;
    res.writeHead(500).end();
  });
  agentsCanary.listen(0, '127.0.0.1');
  await once(agentsCanary, 'listening');
  t.after(() => new Promise(resolve => agentsCanary.close(resolve)));

  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const canaryUrl = `http://127.0.0.1:${agentsCanary.address().port}`;
  const envPatch = {
    MDN_AIP_PROVIDER: 'deepseek',
    MDN_AIP_MODEL: 'deepseek-flash',
    MDN_AIP_SUPPORTED_MODELS: 'deepseek-flash, deepseek-chat',
    MDN_AIP_BASE_URL: endpoint + '/v1',
    MDN_AIP_API_KEY: token,
    MDN_AGENTS_API_URL: canaryUrl,
    MDN_AGENTS_READ_TOKEN: 'synthetic-unused-read-token',
    MDN_EVOLVE_PROMPT_LOG: '0',
  };
  const previous = Object.fromEntries(Object.keys(envPatch).map(key => [key, process.env[key]]));
  Object.assign(process.env, envPatch);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  // 1. Default driver retires promoted overlay (promptLoader === null) and declares explicit multi-model support
  const driver = createDeepSeekAgentDriver();
  assert.equal(driver.promptLoader, null);
  assert.deepEqual(driver.supportedModels, [
    { provider: 'deepseek', name: 'deepseek-flash' },
    { provider: 'deepseek', name: 'deepseek-chat' },
  ]);
  assert.ok(Object.isFrozen(driver.supportedModels));
  assert.ok(Object.isFrozen(driver.supportedModels[0]));
  assert.ok(Object.isFrozen(driver.supportedModels[1]));

  // 2. Invalid supportedModels declarations fail visibly on construction
  assert.throws(
    () => createDeepSeekAgentDriver({ supportedModels: [{ provider: 'openai', name: 'gpt-4o' }] }),
    /mismatched provider/,
  );
  assert.throws(
    () => createDeepSeekAgentDriver({ supportedModels: ['bad model name!'] }),
    /Invalid supported model declaration/,
  );
  assert.throws(
    () => createDeepSeekAgentDriver({ supportedModels: 'deepseek-flash' }),
    /expected an array/,
  );

  // 3. runConfigured honors configuration.model.name ('deepseek-chat' != default 'deepseek-flash')
  //    and invokes authorizeSend before every send, with ZERO env fallback and ZERO overlay reads.
  const tools = new Map([
    ['submit_workflow_proposal', { description: 'submit', async invoke() { return { completed: true }; } }],
  ]);
  const signal = AbortSignal.timeout(5000);
  let authCalls = 0;
  const authorizeSend = async () => { authCalls += 1; };

  process.env.MDN_AIP_MODEL = 'should-never-be-read';
  await driver.runConfigured(
    prompt,
    tools,
    signal,
    {
      model: { provider: 'deepseek', name: 'deepseek-chat' },
      systemPrompt: 'Explicit configured chat model prompt.',
      workflow: { id: 'wf-model-swap', revision: 4, step: 'AipCommunicationIntakeConsultation' },
    },
    authorizeSend,
  );
  assert.equal(authCalls, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.model, 'deepseek-chat');
  assert.equal(requests[0].body.messages[0].content, 'Explicit configured chat model prompt.');
  assert.deepEqual(driver.getPromptProvenanceHistory(), []);

  // 4. Fail-closed on unsupported model or provider (throws visibly, ZERO HTTP calls, ZERO fallback)
  for (const badModel of [
    { provider: 'deepseek', name: 'deepseek-reasoner' },
    { provider: 'openai', name: 'gpt-4o-mini' },
  ]) {
    await assert.rejects(
      driver.runConfigured(
        prompt,
        tools,
        signal,
        {
          model: badModel,
          systemPrompt: 'Must fail closed.',
          workflow: { id: 'wf-bad', revision: 1, step: 'StepA' },
        },
        authorizeSend,
      ),
      /does not support the configured Workflow model/,
    );
  }
  assert.equal(requests.length, 1);
  assert.equal(authCalls, 1);

  // 5. Default legacy run() NEVER calls :8787 overlay and ALWAYS emits structured legacy_prompt_mapping log
  process.env.MDN_AIP_MODEL = 'deepseek-flash';
  const stderrLines = [];
  const origWrite = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => {
    stderrLines.push(String(chunk));
    return true;
  };
  try {
    await driver.run(prompt, tools, signal);
  } finally {
    process.stderr.write = origWrite;
  }

  assert.equal(agentsHits, 0, 'Default driver MUST NEVER call retired :8787 promoted overlay');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.model, 'deepseek-flash');
  assert.equal(driver.lastPromptProvenance.event, 'legacy_prompt_mapping');
  assert.equal(driver.lastPromptProvenance.legacy_prompt_mapping, true);
  assert.equal(driver.lastPromptProvenance.source, 'inline_fallback');
  assert.equal(driver.lastPromptProvenance.fallbackReason, 'promoted_overlay_retired');

  const parsedLogs = stderrLines
    .join('')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
  assert.equal(parsedLogs.length, 1);
  assert.equal(parsedLogs[0].event, 'legacy_prompt_mapping');
  assert.equal(parsedLogs[0].legacy_prompt_mapping, true);
  assert.equal(parsedLogs[0].workflowKey, 'consultation');
  assert.equal(parsedLogs[0].fallbackReason, 'promoted_overlay_retired');
});
