import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { resolveDefaultFoundryEngineDir } from '../workshop/solution-package.mjs';
import { mountCrmConsoleRoutes } from './crm-console-api.mjs';

function loadExpress() {
  try {
    const engineDir = resolveDefaultFoundryEngineDir();
    return createRequire(resolve(engineDir, '../../package.json'))('express');
  } catch {
    return createRequire(import.meta.url)('express');
  }
}

const OP_TOKEN = 'test_operator_token_aaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const REV_TOKEN = 'test_reviewer_token_bbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function encodeCoseP256(xBuf, yBuf) {
  // Deterministic CBOR map(5): { 1: 2, 3: -7, -1: 1, -2: bstr(32), -3: bstr(32) }
  // 1 -> 0x01, 2 -> 0x02
  // 3 -> 0x03, -7 -> 0x26 (major 1, val 6 => -1 - 6 = -7)
  // -1 -> 0x20, 1 -> 0x01
  // -2 -> 0x21, bstr(32) -> 0x58, 0x20, ...x
  // -3 -> 0x22, bstr(32) -> 0x58, 0x20, ...y
  return Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    xBuf,
    Buffer.from([0x22, 0x58, 0x20]),
    yBuf,
  ]);
}

function buildAttestedAuthData({ rpId = 'localhost', flags = 0x45, signCount = 1, credentialIdBuf, coseKeyBuf }) {
  const rpIdHash = createHash('sha256').update(rpId, 'utf8').digest();
  const flagBuf = Buffer.from([flags]);
  const cntBuf = Buffer.alloc(4);
  cntBuf.writeUInt32BE(signCount, 0);
  const aaguid = Buffer.alloc(16, 0);
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(credentialIdBuf.length, 0);
  return Buffer.concat([rpIdHash, flagBuf, cntBuf, aaguid, lenBuf, credentialIdBuf, coseKeyBuf]);
}

function buildAssertionAuthData({ rpId = 'localhost', flags = 0x05, signCount = 2 }) {
  const rpIdHash = createHash('sha256').update(rpId, 'utf8').digest();
  const flagBuf = Buffer.from([flags]);
  const cntBuf = Buffer.alloc(4);
  cntBuf.writeUInt32BE(signCount, 0);
  return Buffer.concat([rpIdHash, flagBuf, cntBuf]);
}

async function startServer({ opToken = OP_TOKEN, revToken = REV_TOKEN, rejectService409 = false } = {}) {
  const express = loadExpress();
  const homeDir = mkdtempSync(join(tmpdir(), 'mdn-crm-auth-test-'));
  mkdirSync(join(homeDir, 'runtime'), { recursive: true });
  mkdirSync(join(homeDir, 'state'), { recursive: true });
  writeFileSync(join(homeDir, 'runtime', 'crm-console.html'), '<html><body>CRM v0.10.1</body></html>');
  writeFileSync(
    join(homeDir, 'state', 'crm-approval-watch.json'),
    JSON.stringify({ records: { 'wf-run-1': { scenario: 'sc-1', state: 'waiting-approval' } } }),
  );

  const sentCards = [];
  const gatewayCalls = [];
  const rejectedIds = new Set();
  const mockFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    const authHeader = init.headers?.Authorization || init.headers?.authorization || '';
    const body = init.body ? JSON.parse(init.body) : undefined;
    gatewayCalls.push({ path: parsed.pathname, authHeader, body });
    if (parsed.pathname === '/ontology/services/reject_scenario_review' && rejectService409) {
      return {
        ok: false,
        status: 409,
        text: async () =>
          JSON.stringify({
            status: 409,
            error: 'The published Scenario rejection Action is unavailable',
            code: 'CONFLICT',
            retryable: false,
          }),
      };
    }
    let data = { items: [] };
    if (parsed.pathname === '/ontology/services/pending_scenario_reviews') {
      data = { items: [{ id: 'sc-1', name: 'AipCommunicationIntakeConsultation', revision: 4, snapshot: 'snap-1' }] };
    } else if (parsed.pathname === '/ontology/services/inspect_scenario_review') {
      data = {
        id: body.id,
        name: 'AipCommunicationIntakeConsultation',
        revision: 4,
        snapshot: 'snap-1',
        objects: [{ ref: { type: 'CommunicationIntake', id: 'comm-1' }, after: { triageState: 'archived_noise' } }],
      };
    } else if (parsed.pathname === '/ontology/services/read_object') {
      data = { item: { properties: { channel: 'feishu_im', peerLabel: '测试群', topicSummary: '测试摘要' } } };
    } else if (parsed.pathname === '/ontology/services/approve_scenario_review') {
      data = { status: 'approved', id: body.id };
    } else if (parsed.pathname === '/ontology/actions') {
      if (body?.action === 'RejectScenarioReview') {
        rejectedIds.add(body.input.id);
      }
      data = { type: 'OntologyScenario', id: body?.input?.id || body?.input?.scenarioId || 'sc-1', action: body?.action };
    } else if (parsed.pathname === '/ontology/services/cancel_workflow') {
      data = { id: body.id, state: 'canceled' };
    } else if (parsed.pathname === '/ontology/query' && body?.query?.type === 'OntologyScenario') {
      data = { items: [...rejectedIds].map(id => ({ ref: { type: 'OntologyScenario', id }, properties: { reviewStatus: 'rejected' } })) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(data) };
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
        operator: { token: opToken },
        'operator-reviewer': { token: revToken },
      },
    },
    express,
    fetchImpl: mockFetch,
    ownerFeishuUserId: 'ou_test_owner',
    sendFeishuCard: async payload => {
      sentCards.push(payload);
      return { messageId: 'om_login_1' };
    },
  });

  return {
    port,
    baseUrl: `http://localhost:${port}`,
    ipUrl: `http://127.0.0.1:${port}`,
    sentCards,
    gatewayCalls,
    async close() {
      server.closeAllConnections?.();
      await new Promise(r => server.close(r));
      rmSync(homeDir, { recursive: true, force: true });
    },
  };
}

function extractSessionCookie(res) {
  const raw = res.headers.get('set-cookie') || '';
  const m = /(mdn_crm_session=[^;]+)/.exec(raw);
  return m ? m[1] : null;
}

test('Preserves unauthenticated 401, dual-token Bearer separation, and cross-site navigation HTML access', async t => {
  const h = await startServer();
  t.after(() => h.close());

  // Top-level HTML navigation from Feishu Web succeeds on GET /crm-console
  const htmlRes = await fetch(`${h.baseUrl}/crm-console`, {
    headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', Referer: 'https://feishu.cn/' },
  });
  assert.equal(htmlRes.status, 200);

  // Cross-site API fetch is strictly blocked 403
  const apiCross = await fetch(`${h.baseUrl}/api/crm/dashboard`, {
    headers: { Authorization: `Bearer ${OP_TOKEN}`, 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(apiCross.status, 403);

  // Unauthenticated dashboard is 401
  const unauth = await fetch(`${h.baseUrl}/api/crm/dashboard`);
  assert.equal(unauth.status, 401);

  // Operator-only Bearer does not inject reviewer
  const opDash = await fetch(`${h.baseUrl}/api/crm/dashboard`, {
    headers: { Authorization: `Bearer ${OP_TOKEN}` },
  }).then(r => r.json());
  assert.equal(opDash.reviewerAuthenticated, false);
});

test('Feishu one-click passwordless login + poll + 30-day HttpOnly cookie + CSRF guard + jump ticket', async t => {
  const h = await startServer();
  t.after(() => h.close());

  const startRes = await fetch(`${h.baseUrl}/api/crm/auth/feishu/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
    body: '{}',
  });
  assert.equal(startRes.status, 200);
  const { pollToken } = await startRes.json();
  assert.equal(h.sentCards.length, 1);
  const loginUrl = new URL(h.sentCards[0].loginUrl);
  const ticket = loginUrl.searchParams.get('ticket');
  assert.ok(ticket && ticket.length >= 32);

  // Poll before click -> pending
  const poll1 = await fetch(`${h.baseUrl}/api/crm/auth/feishu/poll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
    body: JSON.stringify({ pollToken }),
  }).then(r => r.json());
  assert.equal(poll1.status, 'pending');

  // Redeem one-time ticket -> sets 30-day HttpOnly cookie
  const redeemRes = await fetch(`${h.baseUrl}/api/crm/auth/redeem`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
    body: JSON.stringify({ ticket }),
  });
  assert.equal(redeemRes.status, 200);
  const setCookieHeader = redeemRes.headers.get('set-cookie') || '';
  assert.match(setCookieHeader, /HttpOnly/i);
  assert.match(setCookieHeader, /Max-Age=2592000/i);
  const cookie = extractSessionCookie(redeemRes);
  assert.ok(cookie);

  // Replay of login ticket must fail 401
  const replay = await fetch(`${h.baseUrl}/api/crm/auth/redeem`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
    body: JSON.stringify({ ticket }),
  });
  assert.equal(replay.status, 401);

  // Original waiting tab polls -> approved + cookie!
  const poll2Res = await fetch(`${h.baseUrl}/api/crm/auth/feishu/poll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
    body: JSON.stringify({ pollToken }),
  });
  const poll2 = await poll2Res.json();
  assert.equal(poll2.status, 'approved');
  assert.ok(extractSessionCookie(poll2Res));

  // Dashboard via cookie succeeds with reviewerAuthenticated=true AND server-hydrated baseProperties
  const dash = await fetch(`${h.baseUrl}/api/crm/dashboard`, {
    headers: { Cookie: cookie },
  }).then(r => r.json());
  assert.equal(dash.reviewerAuthenticated, true);
  assert.equal(dash.pendingReviews[0].objects[0].baseProperties.peerLabel, '测试群');

  // State-changing POST with cookie WITHOUT X-CRM-Session header is blocked 403 (CSRF guard)
  const csrfBlocked = await fetch(`${h.baseUrl}/api/crm/approve-and-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ scenarioId: 'sc-1', mode: 'merge_only' }),
  });
  assert.equal(csrfBlocked.status, 403);

  // State-changing POST with cookie + X-CRM-Session: 1 succeeds!
  const okApprove = await fetch(`${h.baseUrl}/api/crm/approve-and-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CRM-Session': '1' },
    body: JSON.stringify({ scenarioId: 'sc-1', mode: 'merge_only' }),
  });
  assert.equal(okApprove.status, 200);

  // Card jump ticket (minted by feishu-approval-cards.mjs) is reusable across multiple clicks
  const jumpRes = await fetch(`${h.ipUrl}/api/crm/auth/mint-jump-ticket`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OP_TOKEN}`,
      'Content-Type': 'application/json',
      'X-CRM-Session': '1',
    },
    body: JSON.stringify({ scenarioId: 'sc-1' }),
  }).then(r => r.json());
  const jumpUrl = new URL(jumpRes.url);
  assert.equal(jumpUrl.hostname, 'localhost');
  assert.equal(jumpUrl.hash, '#scenario=sc-1');
  const jumpTicket = jumpUrl.searchParams.get('ticket');
  for (let i = 0; i < 2; i++) {
    const jr = await fetch(`${h.baseUrl}/api/crm/auth/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
      body: JSON.stringify({ ticket: jumpTicket }),
    });
    assert.equal(jr.status, 200);
  }
});

test('WebAuthn Mac Touch ID Passkey end-to-end registration, login, logout, and tamper rejection', async t => {
  const h = await startServer();
  t.after(() => h.close());

  // 1. Bootstrap owner session via emergency dual token
  const login0 = await fetch(`${h.baseUrl}/api/crm/auth/token-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
    body: JSON.stringify({ operatorToken: OP_TOKEN, reviewerToken: REV_TOKEN }),
  });
  assert.equal(login0.status, 200);
  const cookie0 = extractSessionCookie(login0);

  // 2. Request WebAuthn registration options
  const regOptRes = await fetch(`${h.baseUrl}/api/crm/auth/passkey/register-options`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie0, 'X-CRM-Session': '1' },
    body: '{}',
  }).then(r => r.json());
  assert.equal(regOptRes.options.rp.id, 'localhost');

  // 3. Generate real P-256 keypair (simulating macOS Secure Enclave Touch ID)
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const coseKeyBuf = encodeCoseP256(Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url'));
  const credIdBuf = randomBytes(32);
  const credIdB64 = credIdBuf.toString('base64url');
  const regAuthData = buildAttestedAuthData({ credentialIdBuf: credIdBuf, coseKeyBuf, signCount: 1 });
  const regClientData = Buffer.from(JSON.stringify({
    type: 'webauthn.create',
    challenge: regOptRes.options.challenge,
    origin: `http://localhost:${h.port}`,
  }), 'utf8');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });

  const regVer = await fetch(`${h.baseUrl}/api/crm/auth/passkey/register-verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie0, 'X-CRM-Session': '1' },
    body: JSON.stringify({
      credentialId: credIdB64,
      clientDataJSON: regClientData.toString('base64url'),
      authenticatorData: regAuthData.toString('base64url'),
      publicKeySpki: spkiDer.toString('base64url'),
      label: 'MacBook Pro Touch ID',
    }),
  });
  assert.equal(regVer.status, 200);

  // 4. Logout session 0 -> dashboard must return 401
  await fetch(`${h.baseUrl}/api/crm/auth/logout`, {
    method: 'POST',
    headers: { Cookie: cookie0, 'X-CRM-Session': '1' },
  });
  assert.equal((await fetch(`${h.baseUrl}/api/crm/dashboard`, { headers: { Cookie: cookie0 } })).status, 401);

  // 5. Touch ID Login: request login-options & sign real ECDSA assertion
  const logOpt = await fetch(`${h.baseUrl}/api/crm/auth/passkey/login-options`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
    body: '{}',
  }).then(r => r.json());
  assert.equal(logOpt.options.allowCredentials[0].id, credIdB64);

  const assertAuthData = buildAssertionAuthData({ flags: 0x05, signCount: 2 });
  const assertClientData = Buffer.from(JSON.stringify({
    type: 'webauthn.get',
    challenge: logOpt.options.challenge,
    origin: `http://localhost:${h.port}`,
  }), 'utf8');
  const toSign = Buffer.concat([assertAuthData, createHash('sha256').update(assertClientData).digest()]);
  const sig = cryptoSign('sha256', toSign, privateKey);

  const logVer = await fetch(`${h.baseUrl}/api/crm/auth/passkey/login-verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
    body: JSON.stringify({
      credentialId: credIdB64,
      clientDataJSON: assertClientData.toString('base64url'),
      authenticatorData: assertAuthData.toString('base64url'),
      signature: sig.toString('base64url'),
    }),
  });
  assert.equal(logVer.status, 200);
  const touchIdCookie = extractSessionCookie(logVer);
  assert.ok(touchIdCookie);

  // Dashboard now works via Touch ID session cookie!
  const dashRes = await fetch(`${h.baseUrl}/api/crm/dashboard`, { headers: { Cookie: touchIdCookie } });
  assert.equal(dashRes.status, 200);

  // 6. Negative tamper checks: missing UV bit (0x01) & non-increasing signCount (2) must fail 401
  for (const badAuthData of [
    buildAssertionAuthData({ flags: 0x01, signCount: 3 }), // UV missing
    buildAssertionAuthData({ flags: 0x05, signCount: 2 }), // stale signCount
  ]) {
    const optN = await fetch(`${h.baseUrl}/api/crm/auth/passkey/login-options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
      body: '{}',
    }).then(r => r.json());
    const cdN = Buffer.from(JSON.stringify({
      type: 'webauthn.get',
      challenge: optN.options.challenge,
      origin: `http://localhost:${h.port}`,
    }), 'utf8');
    const sigN = cryptoSign('sha256', Buffer.concat([badAuthData, createHash('sha256').update(cdN).digest()]), privateKey);
    const badRes = await fetch(`${h.baseUrl}/api/crm/auth/passkey/login-verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
      body: JSON.stringify({
        credentialId: credIdB64,
        clientDataJSON: cdN.toString('base64url'),
        authenticatorData: badAuthData.toString('base64url'),
        signature: sigN.toString('base64url'),
      }),
    });
    assert.equal(badRes.status, 401);
  }
});

test('Scenario Reject fallback (409 -> RejectScenarioReview + cancel_workflow) and MergeScenarioProposal closure', async t => {
  const h = await startServer({ rejectService409: true });
  t.after(() => h.close());

  const loginRes = await fetch(`${h.baseUrl}/api/crm/auth/token-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CRM-Session': '1' },
    body: JSON.stringify({ operatorToken: OP_TOKEN, reviewerToken: REV_TOKEN }),
  });
  const cookie = extractSessionCookie(loginRes);

  // 1) Approve merge_only invokes BOTH approve_scenario_review (REV_TOKEN) and MergeScenarioProposal (OP_TOKEN)
  const appRes = await fetch(`${h.baseUrl}/api/crm/approve-and-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CRM-Session': '1' },
    body: JSON.stringify({ scenarioId: 'sc-1', revision: 4, snapshot: 'snap-1', mode: 'merge_only' }),
  });
  assert.equal(appRes.status, 200);
  const mergeCall = h.gatewayCalls.find(c => c.path === '/ontology/actions' && c.body?.action === 'MergeScenarioProposal');
  assert.ok(mergeCall, 'MergeScenarioProposal action must be called on merge_only approval');
  assert.equal(mergeCall.authHeader, `Bearer ${OP_TOKEN}`);
  assert.deepEqual(mergeCall.body.input, { scenarioId: 'sc-1', expectedRevision: 4 });

  // 2) Reject falls back from 409 service error to RejectScenarioReview action (REV_TOKEN) + cancel_workflow (OP_TOKEN)
  const rejRes = await fetch(`${h.baseUrl}/api/crm/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CRM-Session': '1' },
    body: JSON.stringify({ scenarioId: 'sc-1', revision: 4, snapshot: 'snap-1' }),
  });
  assert.equal(rejRes.status, 200);
  const rejActionCall = h.gatewayCalls.find(c => c.path === '/ontology/actions' && c.body?.action === 'RejectScenarioReview');
  assert.ok(rejActionCall, 'RejectScenarioReview action fallback must be invoked');
  assert.equal(rejActionCall.authHeader, `Bearer ${REV_TOKEN}`);
  const cancelWfCall = h.gatewayCalls.find(c => c.path === '/ontology/services/cancel_workflow');
  assert.ok(cancelWfCall, 'cancel_workflow must be invoked for waiting-approval workflow run');
  assert.equal(cancelWfCall.authHeader, `Bearer ${OP_TOKEN}`);
  assert.equal(cancelWfCall.body.id, 'wf-run-1');

  // 3) Subsequent /api/crm/dashboard filters out rejected scenario immediately
  const dashAfter = await fetch(`${h.baseUrl}/api/crm/dashboard`, { headers: { Cookie: cookie } }).then(r => r.json());
  assert.equal(dashAfter.pendingReviews.length, 0);
});
