import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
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
        objects: [{ ref: { type: 'ExternalDispatch', id: 'disp-1' }, properties: { status: 'pending_approval', operation: 'mail_send', payloadJson: '{}' } }],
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
