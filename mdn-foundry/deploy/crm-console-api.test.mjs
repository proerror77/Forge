import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { readDueOutreach } from '../sync/crm-approval-watch.mjs';
import { resolveDefaultFoundryEngineDir } from '../workshop/solution-package.mjs';
import { constantTimeTokenEqual, extractBearerToken, mountCrmConsoleRoutes } from './crm-console-api.mjs';

function loadExpress() {
  try {
    const engineDir = resolveDefaultFoundryEngineDir();
    const req = createRequire(resolve(engineDir, '../../package.json'));
    return req('express');
  } catch {
    return createRequire(import.meta.url)('express');
  }
}

const OP_TOKEN = 'test_operator_token_aaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const REV_TOKEN = 'test_reviewer_token_bbbbbbbbbbbbbbbbbbbbbbbbbbbb';

async function startCrmTestServer({ opToken = OP_TOKEN, revToken = REV_TOKEN, pageResponse, unavailableId, gatewayResponse } = {}) {
  const express = loadExpress();
  const homeDir = mkdtempSync(join(tmpdir(), 'mdn-crm-api-test-'));
  const gatewayCalls = [];

  const mockFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    const authHeader = init.headers?.Authorization || init.headers?.authorization || '';
    const body = init.body ? JSON.parse(init.body) : undefined;
    gatewayCalls.push({ path: parsed.pathname, authHeader, body });

    if (gatewayResponse) {
      const reply = await gatewayResponse(parsed.pathname, body, authHeader);
      return Response.json(reply);
    }
    let responseData = { items: [] };
    if (parsed.pathname === '/ontology/services/pending_scenario_reviews') {
      responseData = pageResponse ? pageResponse(body.page) : { items: [{ id: 'sc-1', name: 'Test Proposal', revision: 1, snapshot: 'snap-1' }] };
    } else if (parsed.pathname === '/ontology/services/inspect_scenario_review') {
      if (unavailableId === body.id) throw new Error("unavailable");
      responseData = {
        id: body.id,
        name: 'Test Proposal',
        revision: 1,
        snapshot: 'snap-1',
        objects: [{ ref: { type: 'ExternalDispatch', id: 'disp-1' }, properties: { status: 'pending_approval', operation: 'mail_send', connector: 'feishu_mail', payloadJson: '{}' } }],
      };
    } else if (parsed.pathname === '/ontology/services/approve_scenario_review') {
      responseData = { status: 'approved', id: body.id };
    } else if (parsed.pathname === '/ontology/services/reject_scenario_review') {
      responseData = { status: 'rejected', id: body.id };
    } else if (parsed.pathname === '/ontology/query' && body?.query?.type === 'ExternalDispatch') {
      responseData = {
        items: [
          {
            ref: { type: 'ExternalDispatch', id: 'disp-1' },
            revision: 2,
            properties: { status: 'pending_approval', operation: 'mail_send', connector: 'feishu_mail', payloadJson: '{}' },
          },
        ],
      };
    } else if (parsed.pathname === '/ontology/actions') {
      responseData = { status: 'ok', action: body.action };
    }

    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(responseData),
    };
  };

  const app = express();
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  mountCrmConsoleRoutes(app, {
    homeDir,
    port,
    tokensDoc: {
      tokens: {
        operator: { token: opToken, owner: 'company' },
        'operator-reviewer': { token: revToken, owner: 'reviewer' },
      },
    },
    express,
    fetchImpl: mockFetch,
    ownerFeishuUserId: 'ou_test_owner',
  });

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    gatewayCalls, homeDir,
    async close() {
      server.closeAllConnections?.();
      await new Promise(r => server.close(r));
      rmSync(homeDir, { recursive: true, force: true });
    },
  };
}

test('constantTimeTokenEqual & extractBearerToken handle valid/invalid inputs safely', () => {
  assert.equal(constantTimeTokenEqual('abc123', 'abc123'), true);
  assert.equal(constantTimeTokenEqual('abc123', 'abc124'), false);
  assert.equal(constantTimeTokenEqual('short', 'much-longer-token'), false);
  assert.equal(constantTimeTokenEqual('', ''), false);
  assert.equal(extractBearerToken('Bearer tok_123'), 'tok_123');
  assert.equal(extractBearerToken('bearer   tok_456  '), 'tok_456');
  assert.equal(extractBearerToken('Basic abc'), null);
  assert.equal(extractBearerToken(''), null);
});

test('All /api/crm/* routes reject unauthenticated and invalid Bearer requests with HTTP 401', async t => {
  const h = await startCrmTestServer();
  t.after(() => h.close());

  const endpoints = [
    ['GET', '/api/crm/dashboard', undefined],
    ['POST', '/api/crm/approve-and-send', { scenarioId: 'sc-1' }],
    ['POST', '/api/crm/reject', { scenarioId: 'sc-1' }],
    ['POST', '/api/crm/resolve-decision', { decisionId: 'dec-1', revision: 1 }],
    ['POST', '/api/crm/vault', { email: 'user@example.com', name: 'Test' }],
    ['POST', '/api/crm/decision-card', { key: 'a'.repeat(40), disposition: 'no_action', messageId: 'om_1', chatId: 'oc_1' }],
  ];

  for (const [method, path, body] of endpoints) {
    const res = await fetch(`${h.baseUrl}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(res.status, 401, `${method} ${path} unauthenticated must return 401`);
    assert.match(res.headers.get('www-authenticate') || '', /Bearer/i);

    const badTokRes = await fetch(`${h.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: 'Bearer invalid_token_value',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(badTokRes.status, 401, `${method} ${path} invalid token must return 401`);
  }

  assert.equal(h.gatewayCalls.length, 0, 'Unauthenticated requests must make zero upstream gateway calls');
});

test('Strict dual-identity separation: operator-only never injects revToken or approves/rejects scenarios', async t => {
  const h = await startCrmTestServer();
  t.after(() => h.close());

  // 1. Operator-only GET /api/crm/dashboard returns 200 with reviewerAuthenticated=false and ZERO revToken calls
  const dashRes = await fetch(`${h.baseUrl}/api/crm/dashboard`, {
    headers: { Authorization: `Bearer ${OP_TOKEN}` },
  });
  assert.equal(dashRes.status, 200);
  const dash = await dashRes.json();
  assert.equal(dash.reviewerAuthenticated, false);
  assert.deepEqual(dash.pendingReviews, []);
  assert.equal(
    h.gatewayCalls.some(c => c.authHeader.includes(REV_TOKEN)),
    false,
    'Operator-only dashboard must NEVER inject revToken',
  );

  // 2. Operator-only POST /api/crm/approve-and-send (with scenarioId) must be rejected 403
  h.gatewayCalls.length = 0;
  const opOnlyApprove = await fetch(`${h.baseUrl}/api/crm/approve-and-send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OP_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ scenarioId: 'sc-1', dispatchId: 'disp-1', mode: 'send' }),
  });
  assert.equal(opOnlyApprove.status, 403);
  assert.equal(h.gatewayCalls.length, 0, 'Operator-only approve-and-send must make zero gateway calls');

  // 3. Reusing opToken in X-Reviewer-Authorization must ALSO be rejected 403
  const spoofRevApprove = await fetch(`${h.baseUrl}/api/crm/approve-and-send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OP_TOKEN}`,
      'X-Reviewer-Authorization': `Bearer ${OP_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ scenarioId: 'sc-1', dispatchId: 'disp-1', mode: 'send' }),
  });
  assert.equal(spoofRevApprove.status, 403);
  assert.equal(h.gatewayCalls.length, 0);

  // 4. Operator-only POST /api/crm/reject on scenarioId must be rejected 403
  const opOnlyReject = await fetch(`${h.baseUrl}/api/crm/reject`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OP_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ scenarioId: 'sc-1' }),
  });
  assert.equal(opOnlyReject.status, 403);
  assert.equal(h.gatewayCalls.length, 0);

  // 5. Two-person POST /api/crm/approve-and-send with BOTH opToken and revToken succeeds with separated tokens
  const dualApprove = await fetch(`${h.baseUrl}/api/crm/approve-and-send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OP_TOKEN}`,
      'X-Reviewer-Authorization': `Bearer ${REV_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ scenarioId: 'sc-1', dispatchId: 'disp-1', mode: 'send' }),
  });
  assert.equal(dualApprove.status, 200);
  const scenarioCall = h.gatewayCalls.find(c => c.path === '/ontology/services/approve_scenario_review');
  const dispatchCall = h.gatewayCalls.find(c => c.path === '/ontology/actions' && c.body?.action === 'ApproveExternalDispatch');
  assert.equal(scenarioCall?.authHeader, `Bearer ${REV_TOKEN}`, 'Scenario approval must use verified revToken');
  assert.equal(dispatchCall?.authHeader, `Bearer ${OP_TOKEN}`, 'ExternalDispatch approval must use verified opToken');

  // 6. Reviewer-only Authorization works for scenario-only reject, but is denied operator-only routes
  h.gatewayCalls.length = 0;
  const revReject = await fetch(`${h.baseUrl}/api/crm/reject`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${REV_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ scenarioId: 'sc-1' }),
  });
  assert.equal(revReject.status, 200);
  assert.equal(
    h.gatewayCalls.find(c => c.path === '/ontology/services/reject_scenario_review')?.authHeader,
    `Bearer ${REV_TOKEN}`,
  );

  const revDashboard = await fetch(`${h.baseUrl}/api/crm/dashboard`, {
    headers: { Authorization: `Bearer ${REV_TOKEN}` },
  });
  assert.equal(revDashboard.status, 403);
});

function decisionFixture() {
  const decisionType = 'CommercialDecisionRecord';
  const prior = ['supported', 'refuted', 'insufficient'].map((assessment, i) => ({
    decision: { type: decisionType, id: 'decision-' + i },
    version: String(i).repeat(64),
    assessment, lesson: '核对上一轮证据', appliesWhen: '同一线程',
    judgment: { reason: 'PRIVATE' }, outcome: { actualMetrics: { detail: 'PRIVATE' } },
  }));
  const memory = { policy: 'OutreachPolicy', decisionType, matchKey: 'PRIVATE', context: { note: 'PRIVATE' }, prior };
  const review = { id: 'sc-1', revision: 2, snapshot: 'snap-2', objects: [], conflicts: false, decisionMemory: memory };
  const gatewayResponse = path => {
    if (path.endsWith('/pending_scenario_reviews')) return { items: [{ id: review.id }] };
    if (path.endsWith('/inspect_scenario_review')) return review;
    return { items: [] };
  };
  const judgment = { reason: '同一线程有明确进展', alternative: '等待', rejectedBecause: '已到约定时间' };
  const request = { scenarioId: review.id, revision: review.revision, snapshot: review.snapshot, mode: 'merge_only' };
  const headers = { Authorization: 'Bearer ' + OP_TOKEN, 'X-Reviewer-Authorization': 'Bearer ' + REV_TOKEN };
  return { review, memory, gatewayResponse, judgment, request, headers };
}

test('双身份审阅只展示当前策略返回的复盘结论，不传判断原文、指标或匹配条件', async t => {
  const { memory, gatewayResponse, headers } = decisionFixture();
  const h = await startCrmTestServer({ gatewayResponse });
  t.after(() => h.close());
  const dashboard = async auth => (await fetch(h.baseUrl + '/api/crm/dashboard', { headers: auth })).json();
  assert.deepEqual((await dashboard({ Authorization: headers.Authorization })).pendingReviews, []);
  const prior = memory.prior.map(({ decision, version, assessment, lesson, appliesWhen }) =>
    ({ decision, version, assessment, lesson, appliesWhen }));
  memory.prior.push({ ...prior[0], version: 'bad-version' });
  const [item] = (await dashboard(headers)).pendingReviews;
  assert.deepEqual(item.decisionMemory, { policy: memory.policy, prior });
  assert.doesNotMatch(JSON.stringify(item), /PRIVATE/);
  memory.policy = '';
  assert.equal((await dashboard(headers)).pendingReviews[0].decisionMemory, undefined);
});

test('判断与采纳版本按审阅人最新快照提交，旧审批参数不变', async t => {
  const { memory, review, gatewayResponse, judgment, request, headers } = decisionFixture();
  const h = await startCrmTestServer({ gatewayResponse });
  t.after(() => h.close());
  const post = (body, auth = headers) => fetch(h.baseUrl + '/api/crm/approve-and-send', {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const submit = decision => ({ ...request, decisionPolicy: memory.policy, decision });
  const ref = ({ decision, version }) => ({ decision, version });
  const approvals = () => h.gatewayCalls.filter(call => call.path.endsWith('/approve_scenario_review'));
  const base = { id: review.id, revision: review.revision, snapshot: review.snapshot };
  for (const input of [request, submit(judgment), ...memory.prior.slice(0, 2).map(item =>
    submit({ ...judgment, adoptedLesson: ref(item) }))]) {
    assert.equal((await post(input)).status, 200);
    const approval = approvals().at(-1);
    assert.equal(approval.authHeader, 'Bearer ' + REV_TOKEN);
    assert.deepEqual(approval.body, input.decision ? { ...base, decision: input.decision } : base);
  }
  h.gatewayCalls.length = 0;
  const valid = submit(judgment);
  assert.equal((await post(valid, { Authorization: headers.Authorization })).status, 403);
  assert.equal(h.gatewayCalls.length, 0);
  for (const bad of [
    { ...valid, revision: 1 }, { ...valid, snapshot: 'stale' }, { ...valid, snapshot: undefined },
    { ...valid, decisionPolicy: 'ChangedPolicy' }, { ...valid, scenarioId: null, dispatchId: 'standalone' },
    submit(null), submit({ ...judgment, alternative: '  ' }), submit({ ...judgment, reason: 'r'.repeat(1001) }),
    submit({ ...judgment, rejectedBecause: undefined }), submit({ ...judgment, outcome: {} }),
    submit({ ...judgment, adoptedLesson: ref(memory.prior[2]) }),
    submit({ ...judgment, adoptedLesson: { ...ref(memory.prior[0]), version: 'a'.repeat(64) } }),
    submit({ ...judgment, adoptedLesson: { ...ref(memory.prior[0]), decision: memory.prior[1].decision } }),
  ]) assert.ok([400, 409].includes((await post(bad)).status));
  review.evidenceChanged = true;
  assert.equal((await post(valid)).status, 409);
  review.evidenceChanged = false;
  delete review.decisionMemory;
  assert.equal((await post(valid)).status, 409);
  assert.equal(approvals().length, 0);
  assert.ok(h.gatewayCalls.every(call => call.path.endsWith('/inspect_scenario_review')));
});

const im = { status: 'pending_approval', connector: 'feishu_im', operation: 'im_send', payloadJson: '{"chatId":"oc_test","text":"<查收>"}' };
const task = { status: 'pending_approval', connector: 'feishu_task', operation: 'task_create', payloadJson: '{"summary":"人工跟进","description":"微信确认","tasklistKind":"crm"}' };
const mail = { status: 'pending_approval', connector: 'feishu_mail', operation: 'mail_send', payloadJson: '{"to":["test@example.invalid"],"subject":"跟进","body":"正文"}' };

async function dispatchFixture(t, live, editedRevision = 4) {
  const { review, request, headers, gatewayResponse, judgment, memory } = decisionFixture();
  const ref = { type: 'ExternalDispatch', id: 'ext-test' };
  const staged = { ref, after: im };
  review.objects.push(staged);
  let updated;
  const h = await startCrmTestServer({ gatewayResponse(path, body) {
    if (path === '/ontology/query' && body.query.type === 'ExternalDispatch') {
      return { items: [{ ref, revision: updated ? editedRevision : 3, properties: { ...staged.after, ...updated, ...live } }] };
    }
    if (body.action === 'UpdateExternalDispatchDraft') updated = body.input;
    return gatewayResponse(path);
  } });
  t.after(() => h.close());
  const post = (body, route = 'approve-and-send') => fetch(h.baseUrl + '/api/crm/' + route, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { h, review, staged, request, post, judgment, memory, dispatchId: ref.id };
}

test('非邮件场景仅合入时保留判断，原飞书卡片和独立派发仍按原动作审批', async t => {
  const { h, staged, request, post, judgment, memory, dispatchId } = await dispatchFixture(t);
  for (const props of [im, task]) {
    staged.after = props;
    h.gatewayCalls.length = 0;
    assert.equal((await post({ ...request, decision: judgment, decisionPolicy: memory.policy })).status, 200);
    assert.deepEqual(h.gatewayCalls.map(c => c.body.action ?? c.path), [
      '/ontology/services/inspect_scenario_review', '/ontology/services/approve_scenario_review', 'MergeScenarioProposal',
    ]);
    assert.deepEqual(h.gatewayCalls[1].body.decision, judgment);
    assert.equal(h.gatewayCalls[1].authHeader, 'Bearer ' + REV_TOKEN);
    assert.equal(h.gatewayCalls[2].authHeader, 'Bearer ' + OP_TOKEN);
    assert.deepEqual(h.gatewayCalls[2].body.input, { scenarioId: request.scenarioId, expectedRevision: request.revision });
    for (const scope of [request, { revision: 3 }]) {
      h.gatewayCalls.length = 0;
      assert.equal((await post({ ...scope, dispatchId, mode: 'send' })).status, 200);
      const actions = h.gatewayCalls.filter(c => c.path === '/ontology/actions');
      assert.deepEqual(actions.map(c => c.body.action), scope.scenarioId
        ? ['MergeScenarioProposal', 'ApproveExternalDispatch'] : ['ApproveExternalDispatch']);
      assert.deepEqual(actions.at(-1).body.input.dispatch, staged.ref);
    }
  }
});

test('渠道、操作、编辑和提案绑定错误在审批前拒绝，不写入任何上游变更', async t => {
  const { h, review, staged, request, post, dispatchId } = await dispatchFixture(t);
  const send = { ...request, dispatchId, mode: 'send' };
  for (const bad of [{ editedConnector: 'feishu_mail' }, { editedOperation: 'mail_send' },
    { editedPayload: { subject: '错误编辑' } }, { mode: 'draft' }, { dispatchId: undefined }]) {
    assert.equal((await post({ ...send, ...bad })).status, 400);
  }
  assert.equal((await post({ ...send, dispatchId: 'other' })).status, 409);
  assert.equal((await post({ ...send, dispatchId: 'other' }, 'reject')).status, 409);
  staged.after = mail;
  for (const bad of [{ editedConnector: 'feishu_im' }, { editedOperation: 'im_send' },
    { editedOperation: 'mail_draft' }, { mode: 'merge_only', editedPayload: {} }, { editedPayload: { text: 'IM' } }]) {
    assert.equal((await post({ ...send, ...bad })).status, 400);
  }
  review.objects = [];
  assert.equal((await post(send)).status, 409);
  assert.equal((await post({ ...request, editedPayload: {} })).status, 400);
  assert.ok(h.gatewayCalls.every(c => c.path.endsWith('/inspect_scenario_review')));
});

test('邮件仍可按邮件渠道编辑并存草稿，独立非邮件拒绝邮件编辑', async t => {
  const { h, staged, request, post, dispatchId } = await dispatchFixture(t);
  assert.equal((await post({ dispatchId, revision: 3, mode: 'send', editedPayload: { subject: '错误' } })).status, 400);
  assert.ok(h.gatewayCalls.every(c => c.path === '/ontology/query'));
  staged.after = mail;
  assert.equal((await post({ ...request, dispatchId, mode: 'draft', editedConnector: 'gws_gmail', editedPayload: { body: '修改' } })).status, 200);
  const edit = h.gatewayCalls.find(c => c.body.action === 'UpdateExternalDispatchDraft').body.input;
  assert.equal(edit.connector, 'gws_gmail');
  assert.equal(edit.operation, 'mail_draft');
  assert.deepEqual(JSON.parse(edit.payloadJson), { ...JSON.parse(mail.payloadJson), body: '修改' });
});

test('预览 IM 后变为邮件或缺失独立版本时，不能编辑、批准或驳回当前派发', async t => {
  const { h, post, dispatchId } = await dispatchFixture(t, mail);
  for (const revision of [2, undefined, '3']) {
    const request = { dispatchId, revision, mode: 'send' };
    for (const response of [await post(request), await post({ ...request, editedPayload: { body: '编辑' } }),
      await post(request, 'reject')]) {
      assert.equal(response.status, 409);
      assert.match((await response.json()).error, /刷新/);
    }
  }
  assert.ok(h.gatewayCalls.every(c => c.path === '/ontology/query'));
});

test('独立派发不能批准草稿或失败记录，仅草稿仍可驳回', async t => {
  for (const status of ['draft', 'failed']) {
    const { h, post, dispatchId } = await dispatchFixture(t, { status });
    const request = { dispatchId, revision: 3, mode: 'send' };
    const response = await post(request);
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /批准/);
    assert.equal((await post(request, 'reject')).status, status === 'draft' ? 200 : 409);
    const actions = h.gatewayCalls.filter(c => c.path === '/ontology/actions');
    assert.deepEqual(actions.map(c => c.body.action), status === 'draft' ? ['RejectExternalDispatch'] : []);
  }
});

test('独立邮件编辑只允许批准本次编辑生成的版本，额外的修改需要重新审阅', async t => {
  for (const revision of [5, 4]) {
    const { h, post, staged, dispatchId } = await dispatchFixture(t, undefined, revision);
    staged.after = mail;
    const response = await post({ dispatchId, revision: 3, mode: 'send', editedPayload: { body: '新正文' } });
    assert.equal(response.status, revision === 4 ? 200 : 409);
    const actions = h.gatewayCalls.filter(c => c.path === '/ontology/actions');
    assert.deepEqual(actions.map(c => c.body.input.expectedRevision), revision === 4 ? [3, 4] : [3]);
  }
});

test('驳回同一提案的派发时绑定已核对的派发版本', async t => {
  const { h, post, request, dispatchId } = await dispatchFixture(t);
  assert.equal((await post({ ...request, dispatchId }, 'reject')).status, 200);
  const actions = h.gatewayCalls.filter(c => c.path === '/ontology/actions');
  assert.deepEqual(actions.map(c => [c.body.action, c.body.input.expectedRevision]), [['RejectExternalDispatch', 3]]);
});

for (const [reason, preview, live] of [
  ['群聊', im, { payloadJson: '{"chatId":"oc_other","text":"<查收>"}' }],
  ['消息正文', im, { payloadJson: '{"chatId":"oc_test","text":"未审阅"}' }],
  ['邮件收件人', mail, { payloadJson: '{"to":["other@example.invalid"],"subject":"跟进","body":"正文"}' }],
  ['目标摘要', mail, { targetSummary: '另一个客户' }],
  ['审批状态', mail, { status: 'draft' }],
]) {
  test(`合入后${reason}变化时不编辑、批准或驳回派发`, async t => {
    const { h, staged, request, post, dispatchId } = await dispatchFixture(t, live);
    staged.after = { ...preview, targetSummary: '原客户' };
    const send = { ...request, dispatchId, mode: 'send' };
    if (preview === mail) send.editedPayload = { body: '已审阅修改' };
    assert.equal((await post(send)).status, 409);
    assert.equal((await post({ ...request, dispatchId }, 'reject')).status, 409);
    assert.deepEqual(h.gatewayCalls.filter(c => c.path === '/ontology/actions').map(c => c.body.action),
      ['MergeScenarioProposal']);
  });
}

test('编辑回读的版本匹配但内容不符时不批准派发', async t => {
  const { h, post, dispatchId } = await dispatchFixture(t, mail);
  const response = await post({ dispatchId, revision: 3, mode: 'send', editedPayload: { body: '新正文' } });
  assert.equal(response.status, 409);
  assert.deepEqual(h.gatewayCalls.filter(c => c.path === '/ontology/actions').map(c => c.body.action),
    ['UpdateExternalDispatchDraft']);
});

test('合入后渠道变化时停止，不编辑或批准其他动作', async t => {
  const { h, request, post, dispatchId } = await dispatchFixture(t, mail);
  assert.equal((await post({ ...request, dispatchId, mode: 'send' })).status, 409);
  assert.deepEqual(h.gatewayCalls.map(c => c.body.action ?? c.path), [
    '/ontology/services/inspect_scenario_review', '/ontology/services/approve_scenario_review', 'MergeScenarioProposal', '/ontology/query',
  ]);
});

function consoleUi(fixture, document) {
  const html = readFileSync(new URL('./crm-console.html', import.meta.url), 'utf8');
  const script = html.slice(html.lastIndexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
  const ui = { fixture, document, location: { hostname: '127.0.0.1' } };
  runInNewContext(script + '\nSTATE = fixture;', ui);
  return ui;
}

test('退出会话后，迟到的旧审批数据不能重新出现在页面', async () => {
  const root = { innerHTML: '先前的审批记录' };
  const ui = consoleUi({}, { getElementById: id => id === 'tab-approvals' ? root : {} });
  let finish;
  ui.fetch = () => new Promise(resolve => { finish = resolve; });
  ui.apiPost = async () => ({});
  ui.fetchAuthStatus = ui.openAuthModal = () => {};
  ui.renderKpis = ui.renderTracks = ui.renderOutreach = ui.renderDecks = ui.renderMachinery = () => {};
  ui.toast = message => assert.fail(message);
  const pending = ui.loadDashboard();
  await ui.logoutSession();
  finish(Response.json({ reviewerAuthenticated: true, pendingReviews: [{ id: 'stale' }] }));
  await pending;
  assert.match(root.innerHTML, /已退出安全会话/);
  assert.doesNotMatch(root.innerHTML, /stale|先前的审批记录/);
});

test('网页只为邮件渲染和提交邮件字段，IM 与人工待办可预览、合入或驳回', async () => {
  const root = {};
  const calls = [];
  const review = { step: 'approve_scenario_review' };
  let result, message;
  const { request } = decisionFixture();
  const rv = { id: request.scenarioId, revision: request.revision, snapshot: request.snapshot };
  const STATE = { reviewerAuthenticated: true, pendingReviews: [rv] };
  const ui = consoleUi(STATE, {
    getElementById: id => id === 'tab-approvals' ? root : { value: id === 'sc-conn-0' ? 'feishu_mail' : '编辑' },
  });
  ui.apiPost = (route, body) => { calls.push(JSON.parse(JSON.stringify(body))); return result; };
  ui.toast = text => { message = text; };
  ui.loadDashboard = () => {};
  rv.objects = [{ type: 'CommunicationIntake', properties: { triageState: 'archived_noise' } }];
  rv.decisionMemory = decisionFixture().memory;
  ui.renderApprovals();
  assert.match(root.innerHTML, /采纳建议（归档为噪音）/);
  assert.match(root.innerHTML, /核对上一轮证据/);
  assert.doesNotMatch(root.innerHTML, /<option value="2">/);
  delete rv.objects;
  delete rv.decisionMemory;
  for (const properties of [im, task, mail]) {
    rv.stagedDispatch = { id: 'ext-test', properties, parsedPayload: JSON.parse(properties.payloadJson) };
    ui.renderApprovals();
    if (properties === mail) {
      assert.match(root.innerHTML, /id="sc-conn-0"/);
      for (const [response, expected] of [
        [{}, '审批结果尚未确认，请刷新核对'],
        [{ status: 'merge_pending', steps: [review] }, '提案已批准，正在等待合并，请稍后刷新'],
        [{ status: 'ok', steps: [review] }, '提案已批准'],
        [{ status: 'ok', steps: [review, { step: 'approve_external_dispatch' }] }, '已提交派发审批，请查看执行回执'],
      ]) {
        result = response;
        await ui.approveScenario(0, 'send');
        assert.equal(message, expected);
        assert.equal(calls.at(-1).editedPayload.subject, '编辑');
      }
    } else {
      assert.match(root.innerHTML, properties === im ? /&lt;查收&gt;/ : /微信确认/);
      assert.doesNotMatch(root.innerHTML, /sc-(conn|to|subj|body)-0|'send'|'draft'/);
      assert.match(root.innerHTML, /'merge_only'/);
      result = { status: 'ok', steps: [review] };
      await ui.approveScenario(0, 'merge_only');
      assert.equal(message, '提案已批准');
      assert.deepEqual(calls.at(-1), request);
      await ui.rejectScenario(0);
      assert.deepEqual(calls.at(-1), { scenarioId: rv.id, revision: rv.revision, snapshot: rv.snapshot });
    }
    STATE.pendingDispatches = [{ id: 'ext-test', revision: 2, status: 'pending_approval', ...properties, parsedPayload: rv.stagedDispatch.parsedPayload }];
    ui.renderApprovals();
    assert.match(root.innerHTML, /approveStandaloneDispatch/);
    if (properties !== mail) assert.doesNotMatch(root.innerHTML, /dp-(to|subj|body)-0|'draft'/);
    await ui.approveStandaloneDispatch(0, 'send');
    if (properties === mail) {
      assert.equal(calls.at(-1).editedPayload.body, '编辑');
      assert.equal(calls.at(-1).revision, 2);
    } else {
      assert.deepEqual(calls.at(-1), { dispatchId: 'ext-test', revision: 2, mode: 'send' });
    }
    await ui.rejectStandaloneDispatch(0);
    assert.deepEqual(calls.at(-1), { dispatchId: 'ext-test', revision: 2 });
    for (const status of ['draft', 'failed']) {
      STATE.pendingDispatches[0].status = status;
      ui.renderApprovals();
      assert.doesNotMatch(root.innerHTML, /approveStandaloneDispatch|dp-(to|subj|body)-0/);
      assert.equal(root.innerHTML.includes('rejectStandaloneDispatch'), status === 'draft');
      if (properties === mail) assert.match(root.innerHTML, /test@example.invalid\n跟进\n正文/);
    }
    STATE.pendingDispatches = [];
  }
});

test('冲突和证据变化禁止审批，兼容布尔冲突标记与旧版列表', async t => {
  const { review, memory, gatewayResponse, judgment, request, headers } = decisionFixture();
  const h = await startCrmTestServer({ gatewayResponse });
  t.after(() => h.close());
  for (const [conflicts, evidenceChanged, blocked] of [
    [[], false, false], [true, false, true], [['changed'], false, true], [false, true, true],
  ]) {
    Object.assign(review, { conflicts, evidenceChanged });
    const dashboard = await fetch(h.baseUrl + '/api/crm/dashboard', { headers }).then(r => r.json());
    const [item] = dashboard.pendingReviews;
    assert.equal(item.conflicts || item.evidenceChanged, blocked);
    if (blocked) assert.equal(item.decisionMemory, undefined);
    const response = await fetch(h.baseUrl + '/api/crm/approve-and-send', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, decisionPolicy: memory.policy, decision: judgment }),
    });
    assert.equal(response.status, blocked ? 409 : 200);
  }
  assert.equal(h.gatewayCalls.filter(call => call.path.endsWith('/approve_scenario_review')).length, 1);
});

test('Cross-origin Origin, Sec-Fetch-Site, Referer, and DNS rebinding Host headers are rejected with HTTP 403', async t => {
  const h = await startCrmTestServer();
  t.after(() => h.close());

  const evilOrigin = await fetch(`${h.baseUrl}/api/crm/dashboard`, {
    headers: { Authorization: `Bearer ${OP_TOKEN}`, Origin: 'https://evil.example' },
  });
  assert.equal(evilOrigin.status, 403);

  const crossSiteFetch = await fetch(`${h.baseUrl}/api/crm/dashboard`, {
    headers: { Authorization: `Bearer ${OP_TOKEN}`, 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(crossSiteFetch.status, 403);

  const evilReferer = await fetch(`${h.baseUrl}/api/crm/dashboard`, {
    headers: { Authorization: `Bearer ${OP_TOKEN}`, Referer: 'https://evil.example/phish' },
  });
  assert.equal(evilReferer.status, 403);

  // DNS rebinding Host header check via raw http.request
  const rebindStatus = await new Promise((resolveStatus, rejectErr) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: h.port,
        path: '/api/crm/dashboard',
        method: 'GET',
        headers: { Host: `evil.example:${h.port}`, Authorization: `Bearer ${OP_TOKEN}` },
      },
      res => {
        res.resume();
        res.on('end', () => resolveStatus(res.statusCode));
      },
    );
    req.on('error', rejectErr);
    req.end();
  });
  assert.equal(rebindStatus, 403);
  assert.equal(h.gatewayCalls.length, 0);
});

test('Fail-closed misconfiguration: identical operator and reviewer tokens refuse reviewer actions', async t => {
  const h = await startCrmTestServer({ opToken: OP_TOKEN, revToken: OP_TOKEN });
  t.after(() => h.close());

  const res = await fetch(`${h.baseUrl}/api/crm/approve-and-send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OP_TOKEN}`,
      'X-Reviewer-Authorization': `Bearer ${OP_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ scenarioId: 'sc-1', mode: 'merge_only' }),
  });
  assert.equal(res.status, 403);
});

test('审批台读取后续页，按提议去重，仅双身份展示审批值班', async t => {
  const h = await startCrmTestServer({ pageResponse: page => page === 1 ?
    { items: [{ id: 'one' }], nextPage: 2 } : { items: [{ id: 'one' }, { id: 'two' }] } });
  t.after(() => h.close());
  mkdirSync(join(h.homeDir, 'state'), { recursive: true });
  writeFileSync(join(h.homeDir, 'state/crm-approval-watch.json'), JSON.stringify({
    checkedAt: new Date(), counts: { expired7d: 1 }, records: {
      run: { id: 'run', state: 'expired', updated: new Date(), reason: 'expired_review', privateData: 'secret' },
    },
  }));
  const headers = { Authorization: 'Bearer ' + OP_TOKEN };
  const load = () => fetch(h.baseUrl + '/api/crm/dashboard', { headers }).then(r => r.json());
  assert.equal((await load()).approvalWatch, null);
  headers['X-Reviewer-Authorization'] = 'Bearer ' + REV_TOKEN;
  const data = await load();
  assert.deepEqual(data.pendingReviews.map(x => x.id), ['one', 'two']);
  assert.equal(data.approvalWatch.items.length, 1);
  assert.equal(data.approvalWatch.items[0].privateData, undefined);
});

test('待审视图须双身份，只读取审批数据，分页、去重和不可核验标记与看板一致', async t => {
  const h = await startCrmTestServer({ pageResponse: page => page === 1
    ? { items: [{ id: 'one' }], nextPage: 2 } : { items: [{ id: 'one' }, { id: 'missing' }] },
    unavailableId: 'missing' });
  t.after(() => h.close());
  const url = h.baseUrl + '/api/crm/dashboard?view=pendingReviews';
  const operator = { Authorization: 'Bearer ' + OP_TOKEN };
  const headers = { ...operator, 'X-Reviewer-Authorization': 'Bearer ' + REV_TOKEN };
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: operator })).status, 403);
  assert.equal((await fetch(url, { headers: { ...operator, 'X-Reviewer-Authorization': operator.Authorization } })).status, 403);
  assert.equal(h.gatewayCalls.length, 0);
  const result = await (await fetch(url, { headers })).json();
  assert.deepEqual(h.gatewayCalls.map(c => [c.body?.query?.type ?? c.path.split('/').at(-1), c.authHeader]), [
    ['pending_scenario_reviews', 'Bearer ' + REV_TOKEN], ['OntologyScenario', 'Bearer ' + OP_TOKEN],
    ['pending_scenario_reviews', 'Bearer ' + REV_TOKEN],
    ['inspect_scenario_review', 'Bearer ' + REV_TOKEN], ['inspect_scenario_review', 'Bearer ' + REV_TOKEN],
  ]);
  const full = await (await fetch(h.baseUrl + '/api/crm/dashboard', { headers })).json();
  assert.deepEqual(result, { status: 'ok', reviewerAuthenticated: true,
    pendingReviews: full.pendingReviews, unavailableReviewIds: ['missing'] });
  assert.deepEqual(result.pendingReviews.map(r => r.id), ['one']);
});

test('卡片刷新绕过故障的组织查询，仍排除已拒绝提案', async t => {
  const h = await startCrmTestServer({ gatewayResponse: (path, body) => {
    if (body.query?.type === 'Organization') throw new Error('组织查询不可用');
    if (body.query?.type === 'OntologyScenario') return body.query.cursor === 'second'
      ? { items: [{ ref: { id: 'rejected' } }] } : { items: [], nextCursor: 'second' };
    if (path.endsWith('/pending_scenario_reviews')) return { items: [{ id: 'rejected' }] };
    return { items: [] };
  } });
  t.after(() => h.close());
  const script = fileURLToPath(new URL('../sync/feishu-approval-cards.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [script, '--refresh-pending', '--dry-run'], {
    env: { MDN_COMPANY_HOME: h.homeDir, MDN_GATEWAY_URL: h.baseUrl,
      MDN_COMPANY_OPERATOR_TOKEN: OP_TOKEN, MDN_COMPANY_REVIEWER_TOKEN: REV_TOKEN },
  });
  assert.equal(JSON.parse(stdout).status, 'ok');
  assert.equal(h.gatewayCalls.length, 3);
  assert.equal(h.gatewayCalls.at(-1).body.query.cursor, 'second');
});

test('拒绝记录后页缺失时不把队列当作空，默认看板仍可用', async t => {
  const h = await startCrmTestServer({ gatewayResponse: (path, body) => {
    if (body.query?.type === 'OntologyScenario') return body.query.cursor
      ? {} : { items: [], cursor: 'second' };
    return { items: [] };
  } });
  t.after(() => h.close());
  const headers = { Authorization: 'Bearer ' + OP_TOKEN, 'X-Reviewer-Authorization': 'Bearer ' + REV_TOKEN };
  const url = h.baseUrl + '/api/crm/dashboard';
  assert.equal((await fetch(url + '?view=pendingReviews', { headers })).status, 500);
  assert.equal((await fetch(url, { headers })).status, 200);
});

test('分页游标异常不伪装成零个待审批', async t => {
  const h = await startCrmTestServer({ pageResponse: () => ({ items: [], nextPage: 1 }) });
  t.after(() => h.close());
  const r = await fetch(h.baseUrl + '/api/crm/dashboard', { headers: {
    Authorization: 'Bearer ' + OP_TOKEN, 'X-Reviewer-Authorization': 'Bearer ' + REV_TOKEN,
  } });
  assert.equal(r.status, 500);
});

test('单条提议详情不可用时仅展示其 ID，不提供操作，其他审批仍可用', async t => {
  const h = await startCrmTestServer({ pageResponse: () => ({ items: [{ id: 'missing' }, { id: 'ok' }] }),
    unavailableId: 'missing' });
  t.after(() => h.close());
  const res = await fetch(h.baseUrl + '/api/crm/dashboard', { headers: {
    Authorization: 'Bearer ' + OP_TOKEN, 'X-Reviewer-Authorization': 'Bearer ' + REV_TOKEN,
  } });
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.summary.pendingReviews, 2);
  assert.deepEqual(data.unavailableReviewIds, ['missing']);
  assert.deepEqual(data.pendingReviews.map(x => x.id), ['ok']);
});

const acceptance = {
  scenarioId: 'sc-acceptance', revision: 6, snapshot: 'e'.repeat(64), messageId: 'om_acceptance',
  expectedWorkItemId: 'wi-crm-acceptance-1215', operatorId: 'ou_test_owner', mode: 'merge_only',
};
function internalReview() {
  const { scenarioId: id, expectedWorkItemId: workId, snapshot, revision } = acceptance;
  const work = { type: 'WorkItem', id: workId };
  const after = { id: workId, sourceId: id, sourceSystem: 'internal_test', status: 'done' };
  const link = (type, target, key) => ({
    type, from: work, to: { type: target, id: key }, removed: false, conflict: false,
  });
  return { id, revision, snapshot, conflicts: false,
    objects: [{ ref: work, before: null, after, conflict: false }],
    links: [link('WorkItemProject', 'Project', 'proj-foundry-integration-acceptance'),
      link('WorkItemOwnerPerson', 'Person', 'person-sonic')] };
}

async function internalServer(t, gatewayResponse) {
  const h = await startCrmTestServer({ gatewayResponse });
  t.after(() => h.close());
  const { operatorId, ...rest } = acceptance;
  mkdirSync(join(h.homeDir, 'state'), { recursive: true });
  writeFileSync(join(h.homeDir, 'state', 'feishu-review-cards.json'), JSON.stringify({
    pushed: { 'sc-acceptance:rev6': { ...rest, recipientOpenId: operatorId } },
  }));
  const post = (overrides = {}, headers = {}) => fetch(h.baseUrl + '/api/crm/approve-and-send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OP_TOKEN,
      'X-Reviewer-Authorization': 'Bearer ' + REV_TOKEN, ...headers },
    body: JSON.stringify({ ...acceptance, ...overrides }),
  });
  return { ...h, post };
}

test('Internal merge validates pinned graph, retries a lost response with one receipt and verifies the operator readback', async t => {
  const diff = internalReview();
  let lost = true;
  let wrong = true;
  const h = await internalServer(t, (path, body) => {
    if (path.endsWith('inspect_scenario_review')) return diff;
    if (path === '/ontology/actions') {
      if (lost) { lost = false; throw new Error('response lost'); }
      return { type: 'OntologyScenario', id: diff.id };
    }
    if (path.endsWith('read_object')) {
      const row = diff.objects[0];
      const properties = wrong ? { ...row.after, sourceId: 'unrelated' } : row.after;
      wrong = false;
      return { ref: row.ref, properties };
    }
    throw new Error('unexpected path');
  });
  assert.equal((await h.post()).status, 500);
  assert.equal((await h.post()).status, 502);
  const result = await (await h.post()).json();
  assert.equal(result.status, 'ok');
  assert.equal(result.verifiedWorkItemId, acceptance.expectedWorkItemId);
  assert.equal(h.gatewayCalls.filter(c => c.path.endsWith('inspect_scenario_review')).length, 1);
  for (const c of h.gatewayCalls) {
    assert.equal(c.authHeader, 'Bearer ' + (c.path.endsWith('read_object') ? OP_TOKEN : REV_TOKEN));
    if (c.path === '/ontology/actions') {
      assert.equal(c.body.action, 'ApproveAndMergeScenarioReview');
      assert.equal(c.body.requestId, result.requestId);
      assert.deepEqual(c.body.input, { id: diff.id, snapshot: diff.snapshot, revision: diff.revision });
    }
  }
});

test('Internal approval rejects wrong identity, message, revision, scope and missing IDs before dispatch', async t => {
  let diff;
  const h = await internalServer(t, () => diff);
  assert.equal((await h.post({}, { Authorization: 'Bearer ' + REV_TOKEN })).status, 403);
  for (const bad of [{ mode: 'send' }, { dispatchId: 'x' }, { editedPayload: {} }, { expectedWorkItemId: 'bad' },
    { snapshot: 'f'.repeat(64) }, { revision: 7 }, { operatorId: 'ou_other' }, { messageId: 'om_other' }]) {
    assert.ok((await h.post(bad)).status >= 400);
  }
  assert.equal(h.gatewayCalls.length, 0);
  diff = internalReview();
  assert.equal((await h.post({ expectedWorkItemId: undefined, mode: 'send', dispatchId: 'disp' })).status, 409);
  for (const mutate of [
    d => d.objects.push({ ref: { type: 'ExternalDispatch' } }),
    d => d.links[0].to.id = 'other-project', d => d.links[1].to.id = 'other-owner',
    d => d.links[1].removed = true, d => d.objects[0].after.sourceSystem = 'feishu_task',
    d => d.objects[0].after.sourceId = 'other', d => d.conflicts = true,
    d => d.snapshot = 'b'.repeat(64), d => d.revision++,
  ]) {
    diff = internalReview();
    mutate(diff);
    assert.equal((await h.post()).status, 409);
  }
  assert.ok(h.gatewayCalls.every(c => c.path.endsWith('inspect_scenario_review')));
});

test('Internal approval card callback forwards bound expectedWorkItemId, messageId, operatorId and integer revision end-to-end', async t => {
  const { buildApprovalCard20, handleCardCallbackEvent } = await import('../sync/feishu-approval-cards.mjs');
  const diff = internalReview();
  const h = await internalServer(t, path => {
    if (path.endsWith('inspect_scenario_review')) return diff;
    if (path === '/ontology/actions') return { type: 'OntologyScenario', id: diff.id };
    if (path.endsWith('read_object')) return { ref: diff.objects[0].ref, properties: diff.objects[0].after };
    throw new Error('unexpected path: ' + path);
  });
  const card = buildApprovalCard20({
    id: diff.id,
    name: 'CRM 内部集成验收测试',
    revision: diff.revision,
    snapshot: diff.snapshot,
    stagedDispatch: null,
    conflicts: false,
    objects: [{ type: 'WorkItem', id: acceptance.expectedWorkItemId, properties: diff.objects[0].after }],
  });
  const buttonCol = card.body.elements.find(e => e.tag === 'column_set' && e.columns?.[0]?.elements?.[0]?.tag === 'button');
  const approveValue = buttonCol.columns[0].elements[0].behaviors[0].value;
  assert.equal(approveValue.op, 'approve_merge');
  assert.equal(approveValue.expectedWorkItemId, acceptance.expectedWorkItemId);
  assert.equal(approveValue.revision, String(acceptance.revision));

  const patched = [];
  await handleCardCallbackEvent(
    {
      type: 'card.action.trigger',
      operator_id: acceptance.operatorId,
      message_id: acceptance.messageId,
      action_value: approveValue,
    },
    {
      gateway: h.baseUrl,
      selfUserId: acceptance.operatorId,
      getAuthHeaders: () => ({
        Authorization: 'Bearer ' + OP_TOKEN,
        'X-Reviewer-Authorization': 'Bearer ' + REV_TOKEN,
      }),
      execFileImpl: async (cmd, args) => {
        patched.push({ cmd, args });
        return { stdout: '{"ok":true}', stderr: '' };
      },
    },
  );

  assert.equal(h.gatewayCalls.filter(c => c.path === '/ontology/actions').length, 1);
  assert.equal(h.gatewayCalls.find(c => c.path === '/ontology/actions').body.input.revision, acceptance.revision);
  assert.equal(h.gatewayCalls.filter(c => c.path.endsWith('read_object')).length, 1);
  assert.equal(patched.length, 1);
  assert.equal(JSON.parse(patched[0].args[patched[0].args.indexOf('--params') + 1]).message_id, acceptance.messageId);
});

test('审批值班仅展示双身份本次可见且仍待跟进的线程，支持后续页、去重和旧快照', async t => {
  const thread = (id, replyState = 'follow_up_due') => ({ ref: { type: 'OutreachThread', id }, properties: { replyState } });
  const h = await startCrmTestServer({ gatewayResponse: (path, body) => {
    if (body.query?.type !== 'OutreachThread') return { items: [] };
    return body.query.cursor
      ? { items: [thread('old', 'closed'), thread('current'), thread('new')] }
      : { items: [thread('old', 'closed'), thread('current')], nextCursor: 'next' };
  } });
  t.after(() => h.close());
  const dir = join(h.homeDir, 'state');
  mkdirSync(dir);
  const save = owner => writeFileSync(join(dir, 'crm-approval-watch.json'), JSON.stringify({
    checkedAt: new Date(), counts: {}, records: {},
    outreach: { owner, reviewer: 'reviewer', items: ['old', 'hidden', 'current'].map(threadId => ({
      threadId, runId: 'a', state: 'canceled', secret: 'hidden', dispatched: true, hasDispatch: true, active: false,
    })) },
  }));
  const headers = { Authorization: 'Bearer ' + OP_TOKEN };
  const load = () => fetch(h.baseUrl + '/api/crm/dashboard', { headers }).then(r => r.json());
  save('company');
  assert.equal((await load()).approvalWatch, null);
  headers['X-Reviewer-Authorization'] = 'Bearer ' + REV_TOKEN;
  assert.deepEqual((await load()).approvalWatch.outreach, [
    { threadId: 'current', runId: 'a', state: 'canceled', dispatched: true, hasDispatch: true, active: false },
    { threadId: 'new', state: 'not_checked' },
  ]);
  save('other');
  assert.equal((await load()).approvalWatch.outreach, null);
  assert.ok(h.gatewayCalls.every(c => !c.path.includes('/actions')));
});

test('值班按公司当前投影列出全部待跟进线程，跨发布读取最近提案且不把历史派发当成完成', {
  skip: !process.env.MDN_TEST_DATABASE_URL,
}, async t => {
  const url = new URL(process.env.MDN_TEST_DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.password, 'synthetic-only');
  const { Client } = createRequire(resolve(resolveDefaultFoundryEngineDir(), '../../package.json'))('pg');
  const db = new Client({ connectionString: url.href });
  await db.connect();
  t.after(() => db.end());
  await db.query(`
    CREATE TEMP TABLE ontology AS SELECT 'MDNCompany' AS id,'new' AS release;
    CREATE TEMP TABLE releases AS SELECT 'new' AS digest,'current' AS projection;
    CREATE TEMP TABLE objects AS SELECT 'current' AS projection,'company' AS owner,'OutreachThread' AS type,
      't'||i AS id,'{"replyState":"follow_up_due"}'::jsonb AS properties FROM generate_series(1,110) i;
    INSERT INTO objects VALUES ('current','company','ExternalDispatch','out','{"status":"dispatched"}'),
      ('current','company','ExternalDispatch','draft','{"status":"draft"}'),
      ('current','company','OutreachThread','done','{"replyState":"closed"}'),
      ('old','company','OutreachThread','old','{"replyState":"follow_up_due"}'),
      ('current','other','OutreachThread','other','{"replyState":"follow_up_due"}');
    CREATE TEMP TABLE links AS SELECT 'current' AS projection,'company' AS owner,'ExternalDispatchOutreachThread' AS type,
      'ExternalDispatch' AS from_type,'OutreachThread' AS to_type, null::text AS from_owner,null::text AS to_owner,
      d AS from_id,'t1' AS to_id FROM (VALUES ('out'),('draft')) v(d);
    INSERT INTO links SELECT projection,owner,type,from_type,to_type,'other',null,'out','t2' FROM links LIMIT 1;
    CREATE TEMP TABLE workflows AS SELECT 'flow' AS id,'MDNCompany' AS ontology,'company' AS owner,
      'OutreachFollowUpProposalWorkflow' AS name;
    CREATE TEMP TABLE workflow_runs AS SELECT id,'flow' AS workflow_id,owner,ontology,created AS created_at,
      jsonb_build_object('type','OutreachThread','id',thread) AS object_ref,state,'{}'::jsonb AS body,
      'old' AS release, null::text AS rule_id FROM (VALUES
       ('1','company','MDNCompany',1,'t1','expired'),('2','company','MDNCompany',2,'t1','canceled'),
       ('3','other','MDNCompany',3,'t1','completed'),('4','company','PersonalLife',4,'t1','completed'),
       ('5','company','MDNCompany',5,'t2','waiting-approval'),('6','company','MDNCompany',6,'t2','expired'),
       ('7','company','MDNCompany',7,'t110','waiting-proposal')) x(id,owner,ontology,created,thread,state);
    BEGIN READ ONLY;
  `);
  const rows = await readDueOutreach({ schema: 'pg_temp', query: db.query.bind(db) }, 'company');
  assert.equal(rows.length, 110);
  assert.deepEqual(rows.find(r => r.threadId === 't1'), {
    threadId: 't1', runId: '2', state: 'canceled', active: false, hasDispatch: true, dispatched: true,
  });
  assert.deepEqual(rows.find(r => r.threadId === 't2'), {
    threadId: 't2', runId: '6', state: 'expired', active: true, hasDispatch: false, dispatched: false,
  });
  assert.equal(rows.find(r => r.threadId === 't110').state, 'waiting-proposal');
  assert.equal(rows.filter(r => r.state === 'missing').length, 107);
});
