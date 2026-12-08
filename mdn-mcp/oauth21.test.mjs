import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  createGatewayServer,
  sqlAppScopeViolations,
  sqlEvidenceViolations,
  sqlIdentifierTokens,
} from './gateway.mjs';
import { createOAuth21Controller } from './oauth21.mjs';

const REPO_APP_SCOPES = resolve(import.meta.dirname, 'app-scopes.json');

function sha256Base64Url(input) {
  return createHash('sha256').update(input, 'utf8').digest('base64url');
}

function startOAuthHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-oauth21-test-'));
  const readRequestBody = req =>
    new Promise((resolveBody, rejectBody) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
      req.on('error', rejectBody);
    });

  let publicOrigin = 'http://127.0.0.1:0';
  let controller = null;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', publicOrigin);
    const handled = await controller.handleRequest(req, res, url);
    if (!handled) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
    }
  });

  return new Promise((resolveReady, rejectReady) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      publicOrigin = `http://127.0.0.1:${addr.port}`;
      controller = createOAuth21Controller({
        homeDir: dir,
        publicOrigin,
        readRequestBody,
      });
      resolveReady({
        dir,
        origin: publicOrigin,
        controller,
        async close() {
          server.closeAllConnections?.();
          await new Promise(r => server.close(r));
          rmSync(dir, { recursive: true, force: true });
        },
      });
    });
    server.on('error', rejectReady);
  });
}

test('OAuth 2.1 metadata, DCR redirect allowlist, PKCE S256, hashed storage, refresh rotation, and revocation', async t => {
  const h = await startOAuthHarness();
  t.after(() => h.close());

  // 1. Metadata discovery (RFC 8414 & RFC 9728)
  const asMetaRes = await fetch(`${h.origin}/.well-known/oauth-authorization-server`);
  assert.equal(asMetaRes.status, 200);
  const asMeta = await asMetaRes.json();
  assert.equal(asMeta.issuer, h.origin);
  assert.deepEqual(asMeta.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(asMeta.scopes_supported, ['mdn:readonly', 'mdn:editor', 'offline_access']);

  const prReadonly = await (await fetch(`${h.origin}/.well-known/oauth-protected-resource/mdn-readonly/mcp`)).json();
  assert.equal(prReadonly.resource, `${h.origin}/mdn-readonly/mcp`);
  assert.deepEqual(prReadonly.scopes_supported, ['mdn:readonly', 'offline_access']);

  const prEditor = await (await fetch(`${h.origin}/.well-known/oauth-protected-resource/mdn-editor/mcp`)).json();
  assert.equal(prEditor.resource, `${h.origin}/mdn-editor/mcp`);
  assert.deepEqual(prEditor.scopes_supported, ['mdn:editor', 'offline_access']);

  // 2. Dynamic Client Registration (RFC 7591) rejects arbitrary non-allowlisted redirect URIs
  const badDcr = await fetch(`${h.origin}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Evil Client',
      redirect_uris: ['https://evil.example/callback'],
    }),
  });
  assert.equal(badDcr.status, 400);
  assert.equal((await badDcr.json()).error, 'invalid_redirect_uri');

  // Valid DCR with loopback redirect URI
  const redirectUri = 'http://127.0.0.1:9999/cb';
  const dcrRes = await fetch(`${h.origin}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Test MCP Client',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
    }),
  });
  assert.equal(dcrRes.status, 201);
  const client = await dcrRes.json();
  assert.match(client.client_id, /^mdn_dcr_/);

  // 3. Reject plain PKCE on /oauth/authorize
  const plainAuthRes = await fetch(
    `${h.origin}/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=abc&code_challenge_method=plain`,
  );
  assert.equal(plainAuthRes.status, 400);

  // 4. Valid PKCE S256 consent GET + wrong passcode rejection + valid passcode approval
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = sha256Base64Url(codeVerifier);
  const state = 'state-xyz-123';

  const getConsent = await fetch(
    `${h.origin}/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${encodeURIComponent(codeChallenge)}&code_challenge_method=S256&scope=mdn:editor&state=${state}`,
  );
  assert.equal(getConsent.status, 200);
  assert.match(await getConsent.text(), /授权连接 MDN Foundry/);

  // Wrong passcode -> 403
  const wrongPassRes = await fetch(`${h.origin}/oauth/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    redirect: 'manual',
    body: new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirectUri,
      scope: 'mdn:editor',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      decision: 'approve',
      passcode: 'MDN-WRONG-WRONG-WRONG',
    }),
  });
  assert.equal(wrongPassRes.status, 403);

  // Valid passcode from generated oauth-admin.json
  const adminDoc = JSON.parse(readFileSync(join(h.dir, 'oauth-admin.json'), 'utf8'));
  const approveRes = await fetch(`${h.origin}/oauth/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    redirect: 'manual',
    body: new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirectUri,
      scope: 'mdn:editor',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      decision: 'approve',
      passcode: adminDoc.passcode,
    }),
  });
  assert.equal(approveRes.status, 302);
  const redirLoc = new URL(approveRes.headers.get('location'));
  const authCode = redirLoc.searchParams.get('code');
  assert.ok(authCode?.startsWith('mdn_code_'));
  assert.equal(redirLoc.searchParams.get('state'), state);

  // 5. Token exchange fails with wrong PKCE verifier (and code is consumed or remains rejected)
  const badVerifierRes = await fetch(`${h.origin}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code: authCode,
      code_verifier: 'wrong-verifier-value',
    }),
  });
  assert.equal(badVerifierRes.status, 400);

  // Re-issue a fresh code for clean exchange
  const approveRes2 = await fetch(`${h.origin}/oauth/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    redirect: 'manual',
    body: new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirectUri,
      scope: 'mdn:readonly',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      decision: 'approve',
      passcode: adminDoc.passcode,
    }),
  });
  const authCode2 = new URL(approveRes2.headers.get('location')).searchParams.get('code');

  const tokenRes = await fetch(`${h.origin}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code: authCode2,
      code_verifier: codeVerifier,
    }),
  });
  assert.equal(tokenRes.status, 200);
  const tokenPayload = await tokenRes.json();
  assert.ok(tokenPayload.access_token.startsWith('mdn_oat_'));
  assert.ok(tokenPayload.refresh_token.startsWith('mdn_ort_'));

  // 6. Authorization code replay must be rejected
  const replayRes = await fetch(`${h.origin}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code: authCode2,
      code_verifier: codeVerifier,
    }),
  });
  assert.equal(replayRes.status, 400);

  // 7. Hashed storage invariant: raw tokens NEVER appear in oauth-state.json
  const rawStateText = readFileSync(join(h.dir, 'oauth-state.json'), 'utf8');
  assert.equal(rawStateText.includes(tokenPayload.access_token), false, 'plaintext access_token must never be persisted');
  assert.equal(rawStateText.includes(tokenPayload.refresh_token), false, 'plaintext refresh_token must never be persisted');

  // 8. Scope & role verification: mdn:readonly grants viewer, NEVER operator, and fails editor mode
  const roCheck = h.controller.verifyAccessToken(tokenPayload.access_token, 'readonly');
  assert.equal(roCheck.principal.role, 'viewer');
  assert.equal(roCheck.principal.allowLiveActions, false);
  const edCheck = h.controller.verifyAccessToken(tokenPayload.access_token, 'editor');
  assert.equal(edCheck.forbidden, true);

  // 9. Refresh token rotation invalidates old refresh token
  const refreshRes = await fetch(`${h.origin}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: tokenPayload.refresh_token,
    }),
  });
  assert.equal(refreshRes.status, 200);
  const refreshed = await refreshRes.json();
  assert.notEqual(refreshed.access_token, tokenPayload.access_token);
  assert.notEqual(refreshed.refresh_token, tokenPayload.refresh_token);

  const reuseOldRefresh = await fetch(`${h.origin}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: tokenPayload.refresh_token,
    }),
  });
  assert.equal(reuseOldRefresh.status, 400);

  // 10. Revocation invalidates refreshed access token immediately
  const revokeRes = await fetch(`${h.origin}/oauth/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      token: refreshed.access_token,
      client_id: client.client_id,
    }),
  });
  assert.equal(revokeRes.status, 200);
  assert.equal(h.controller.verifyAccessToken(refreshed.access_token, 'readonly'), null);
});

test('SQL table-scope guard strips comments/literals and blocks out-of-scope ontology tables', () => {
  const route = {
    deniedTableNames: new Set(['FeishuTaskCompletionSignal', 'CommitmentStateLog', 'InternalSecret']),
    deniedLinkNames: new Set(['SecretAuditLink']),
    allowedObjectSet: new Set(['Organization', 'Opportunity', 'OutreachThread']),
    allowedInterfaceSet: new Set(['Accountable']),
    allowedLinkSet: new Set(['OpportunityOrganization']),
  };

  // Comments and string literals must not trigger false positives or hide tables
  const tokens = sqlIdentifierTokens(
    `SELECT id, 'FeishuTaskCompletionSignal' AS note -- CommitmentStateLog
     FROM "Opportunity" /* InternalSecret */
     JOIN Organization ON Opportunity.orgId = Organization.id`,
  );
  assert.equal(tokens.includes('Opportunity'), true);
  assert.equal(tokens.includes('Organization'), true);
  assert.equal(tokens.includes('FeishuTaskCompletionSignal'), false);
  assert.equal(tokens.includes('CommitmentStateLog'), false);
  assert.equal(tokens.includes('InternalSecret'), false);

  assert.deepEqual(
    sqlAppScopeViolations(
      `SELECT id FROM Opportunity WHERE name <> 'FeishuTaskCompletionSignal'`,
      route,
    ),
    [],
  );

  // Direct reference to disallowed table (plain, double-quoted, or links.*) must be caught
  assert.deepEqual(
    sqlAppScopeViolations('SELECT * FROM FeishuTaskCompletionSignal LIMIT 5', route),
    ['FeishuTaskCompletionSignal'],
  );
  assert.deepEqual(
    sqlAppScopeViolations('SELECT * FROM public."CommitmentStateLog" LIMIT 5', route),
    ['CommitmentStateLog'],
  );
  assert.deepEqual(
    sqlAppScopeViolations('SELECT * FROM links.SecretAuditLink LIMIT 5', route),
    ['links.SecretAuditLink'],
  );

  // Evidence verification catches missing evidence or upstream SQL evidence touching out-of-scope objects/links
  assert.deepEqual(
    sqlEvidenceViolations({ objectTypes: ['Opportunity', 'Organization'], interfaces: ['Accountable'], linkTypes: ['OpportunityOrganization'] }, route),
    [],
  );
  assert.deepEqual(
    sqlEvidenceViolations({ objectTypes: ['Opportunity', 'FeishuTaskCompletionSignal'], linkTypes: ['SecretAuditLink'] }, route),
    ['FeishuTaskCompletionSignal', 'links.SecretAuditLink'],
  );
  assert.deepEqual(
    sqlEvidenceViolations(null, route),
    ['(upstream read evidence missing)'],
  );
});

test('Caller ∩ app-scope enforces SQL/semantic/handoff restrictions by role on live gateway server', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-scope-guard-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const appScopes = JSON.parse(readFileSync(REPO_APP_SCOPES, 'utf8'));

  // Minimal mock upstream returning SQL query results with valid read evidence
  const mockUpstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', ontologyRelease: 'rel-1', definitionDigest: 'dig-1' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                rows: [{ id: 'opp-1' }],
                readEvidence: { objectTypes: ['Opportunity'], interfaces: [], linkTypes: [] },
              }),
            },
          ],
          structuredContent: {
            rows: [{ id: 'opp-1' }],
            readEvidence: { objectTypes: ['Opportunity'], interfaces: [], linkTypes: [] },
          },
        },
      }),
    );
  });
  await new Promise(r => mockUpstream.listen(0, '127.0.0.1', r));
  t.after(async () => {
    mockUpstream.closeAllConnections?.();
    await new Promise(r => mockUpstream.close(r));
  });
  const upPort = mockUpstream.address().port;

  // Build synthetic ontology JSONs matching app-scopes.json plus an unexposed table
  const makeOnt = key => {
    const scope = appScopes.ontologies[key];
    return {
      version: '0.7.2',
      digest: `dig-${key}`,
      document: {
        id: scope.id,
        version: '0.7.2',
        objectTypes: [
          ...scope.allowedObjectTypes.map(apiName => ({ apiName, properties: { id: { schema: { type: 'string' } } } })),
          { apiName: 'FeishuTaskCompletionSignal', properties: { id: { schema: { type: 'string' } } } },
        ],
        functionTypes: [...scope.exposedQueries, ...(scope.restrictedQueries ?? [])].map(apiName => ({
          apiName,
          parameters: { type: 'object', properties: {} },
        })),
        actionTypes: scope.exposedActions.map(apiName => ({
          apiName,
          parameters: { type: 'object', properties: {} },
        })),
        linkTypes: [],
      },
    };
  };

  const compOnt = join(dir, 'comp-ont.json');
  const persOnt = join(dir, 'pers-ont.json');
  const compTok = join(dir, 'comp-tok.json');
  const persTok = join(dir, 'pers-tok.json');
  const gwTok = join(dir, 'gw-tok.json');

  writeFileSync(compOnt, JSON.stringify(makeOnt('company')));
  writeFileSync(persOnt, JSON.stringify(makeOnt('personal')));
  writeFileSync(compTok, JSON.stringify({ tokens: { operator: { token: 'up_comp_op_11111111111111111111' }, viewer: { token: 'up_comp_vw_11111111111111111111' } } }));
  writeFileSync(persTok, JSON.stringify({ tokens: { operator: { token: 'up_pers_op_11111111111111111111' }, viewer: { token: 'up_pers_vw_11111111111111111111' } } }));
  writeFileSync(
    gwTok,
    JSON.stringify({
      tokens: {
        operator: { token: 'gw_op_token_11111111111111111111', clientId: 'op-cli', role: 'operator', ontologies: ['company', 'personal'] },
        reviewer: { token: 'gw_rv_token_11111111111111111111', clientId: 'rv-cli', role: 'reviewer', ontologies: ['company'] },
        viewer: { token: 'gw_vw_token_11111111111111111111', clientId: 'vw-cli', role: 'viewer', ontologies: ['company'] },
      },
    }),
  );

  const gw = createGatewayServer({
    homeDir: dir,
    port: 0,
    host: '127.0.0.1',
    tokensFile: gwTok,
    appScopesFile: REPO_APP_SCOPES,
    companyMcpUrl: `http://127.0.0.1:${upPort}/mcp`,
    companyHealthUrl: `http://127.0.0.1:${upPort}/health`,
    companyTokensFile: compTok,
    companyOntologyFile: compOnt,
    personalMcpUrl: `http://127.0.0.1:${upPort}/mcp`,
    personalHealthUrl: `http://127.0.0.1:${upPort}/health`,
    personalTokensFile: persTok,
    personalOntologyFile: persOnt,
    auditLogger: () => {},
  });
  const info = await gw.listen();
  t.after(() => gw.close());

  async function rpc(token, method, params) {
    const res = await fetch(info.mcpUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const j = await res.json();
    return j.result;
  }

  // Viewer cannot call SQL, semantic search, or hermes_handoff
  for (const forbiddenTool of ['company_sql_query', 'company_semantic_search', 'mdn_handoff_to_hermes_pa']) {
    const r = await rpc('gw_vw_token_11111111111111111111', 'tools/call', {
      name: forbiddenTool,
      arguments: forbiddenTool === 'mdn_handoff_to_hermes_pa' ? { subject: 's', message: 'm' } : {},
    });
    assert.equal(r.isError, true, `viewer must be denied ${forbiddenTool}`);
    assert.equal(r.structuredContent.status, 403);
  }

  // Reviewer cannot call SQL or semantic search, and ApproveExternalDispatch is outside app-scope
  for (const forbiddenTool of ['company_sql_query', 'company_semantic_search', 'company_ApproveExternalDispatch']) {
    const r = await rpc('gw_rv_token_11111111111111111111', 'tools/call', { name: forbiddenTool, arguments: {} });
    assert.equal(r.isError, true, `reviewer must be denied ${forbiddenTool}`);
  }

  // Operator SQL query on out-of-scope table is blocked by SQL table-scope guard BEFORE reaching upstream
  const badSql = await rpc('gw_op_token_11111111111111111111', 'tools/call', {
    name: 'company_sql_query',
    arguments: { query: 'SELECT "id" FROM "FeishuTaskCompletionSignal" LIMIT 5' },
  });
  assert.equal(badSql.isError, true);
  assert.equal(badSql.structuredContent.status, 403);

  // Operator SQL query on in-scope table succeeds
  const okSql = await rpc('gw_op_token_11111111111111111111', 'tools/call', {
    name: 'company_sql_query',
    arguments: { query: 'SELECT "id" FROM "Opportunity" LIMIT 5' },
  });
  assert.equal(Boolean(okSql.isError), false);
});
