import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const PORT = Number(process.env.MDN_MCP_PORT ?? 4782);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TOKENS_FILE = resolve(process.env.MDN_MCP_TOKENS_FILE ?? join(homedir(), '.mdn-mcp', 'tokens.json'));

function rawHttp({ path, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: PORT, path, method, headers },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () =>
          resolveReq({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', rejectReq);
    if (body) req.write(body);
    req.end();
  });
}

async function rpc(token, method, params = {}, id = 1) {
  const res = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  assert.equal(res.status, 200, `Expected 200 for ${method}, got ${res.status}`);
  const payload = await res.json();
  assert.equal(payload.error, undefined, `Unexpected RPC error for ${method}: ${JSON.stringify(payload.error)}`);
  return payload.result;
}

function extractText(callResult) {
  return (callResult?.content ?? [])
    .filter(c => c.type === 'text')
    .map(c => c.text)
    .join('\n');
}

async function main() {
  const tokensDoc = JSON.parse(readFileSync(TOKENS_FILE, 'utf8'));
  const hermesToken = tokensDoc.tokens?.hermes?.token;
  const codexToken = tokensDoc.tokens?.codex?.token;
  assert.ok(hermesToken && codexToken, 'Expected hermes and codex tokens in ~/.mdn-mcp/tokens.json');

  // 1. Health check
  const healthRes = await fetch(`${BASE_URL}/health`);
  assert.equal(healthRes.status, 200, 'Expected /health 200');
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.ontologies.company.ok, true);
  assert.equal(health.ontologies.personal.ok, true);

  // 2. Security checks: unauth 401, bad token 401, DNS-rebinding Host 403
  const unauth = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(unauth.status, 401, 'Unauthenticated /mcp must return 401');

  const badAuth = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(badAuth.status, 401, 'Invalid token must return 401');

  const evilHost = await rawHttp({
    path: '/health',
    method: 'GET',
    headers: { Host: `evil.example:${PORT}` },
  });
  assert.equal(evilHost.status, 403, 'Disallowed Host header must return 403');

  // 3. Handshake & notification check (with both hermes & codex tokens)
  for (const [label, tok] of [
    ['hermes', hermesToken],
    ['codex', codexToken],
  ]) {
    const init = await rpc(tok, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: `verify-${label}`, version: '1.0.0' },
    });
    assert.equal(init.serverInfo.name, 'mdn');
    assert.equal(init.protocolVersion, '2025-03-26');

    const notif = await fetch(`${BASE_URL}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tok}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(notif.status, 202, 'Notification must return 202');
  }

  // 4. Tool discovery (27 tools)
  const listed = await rpc(codexToken, 'tools/list', {});
  assert.equal(listed.tools.length, 27, `Expected 27 tools, got ${listed.tools.length}`);
  const names = new Set(listed.tools.map(t => t.name));
  for (const reqTool of [
    'mdn_list_ontologies',
    'mdn_list_upstream_tools',
    'mdn_call_upstream_tool',
    'company_describe_ontology',
    'company_apply_action',
    'personal_describe_ontology',
    'personal_apply_action',
  ]) {
    assert.ok(names.has(reqTool), `Missing expected tool ${reqTool}`);
  }

  // 5. Ontology discovery + strict namespace isolation
  const ontList = await rpc(hermesToken, 'tools/call', {
    name: 'mdn_list_ontologies',
    arguments: {},
  });
  assert.equal(ontList.isError, undefined);
  assert.ok(extractText(ontList).includes('MDNCompany'));
  assert.ok(extractText(ontList).includes('PersonalLife'));

  const compDesc = await rpc(codexToken, 'tools/call', {
    name: 'company_describe_ontology',
    arguments: {},
  });
  const compText = extractText(compDesc);
  assert.ok(compText.includes('MDNCompany'), 'company_describe_ontology must describe MDNCompany');
  assert.ok(compText.includes('Opportunity'), 'MDNCompany must contain Opportunity');
  assert.ok(!compText.includes('ContactIdentity'), 'MDNCompany must not leak PersonalLife ContactIdentity');

  const persDesc = await rpc(hermesToken, 'tools/call', {
    name: 'personal_describe_ontology',
    arguments: {},
  });
  const persText = extractText(persDesc);
  assert.ok(persText.includes('PersonalLife'), 'personal_describe_ontology must describe PersonalLife');
  assert.ok(persText.includes('ContactIdentity'), 'PersonalLife must contain ContactIdentity');
  assert.ok(!persText.includes('CommercialMilestone'), 'PersonalLife must not leak MDNCompany CommercialMilestone');

  // 6. Operator-level live read checks on BOTH ontologies (zero writes)
  const compExec = await rpc(codexToken, 'tools/call', {
    name: 'company_evaluate_ontology',
    arguments: { function: 'GetExecutiveOverviewIncludingRestricted', input: {} },
  });
  assert.notEqual(compExec.isError, true, `Operator company function failed: ${extractText(compExec).slice(0, 200)}`);

  const persPortfolio = await rpc(hermesToken, 'tools/call', {
    name: 'personal_evaluate_ontology',
    arguments: { function: 'GetActiveMattersPortfolio', input: {} },
  });
  assert.notEqual(persPortfolio.isError, true, `Operator personal function failed: ${extractText(persPortfolio).slice(0, 200)}`);
  assert.ok(health.ontologies.company.releaseId, 'Expected non-null company releaseId');
  assert.ok(health.ontologies.personal.releaseId, 'Expected non-null personal releaseId');

  // 7. Full 176-tool escape hatch verification on BOTH ontologies
  for (const ontKey of ['company', 'personal']) {
    const upList = await rpc(codexToken, 'tools/call', {
      name: 'mdn_list_upstream_tools',
      arguments: { ontology: ontKey, filter: 'action_log' },
    });
    const upParsed = JSON.parse(extractText(upList));
    assert.ok(upParsed.totalUpstreamTools >= 170, `${ontKey} should expose >=170 upstream tools`);
    assert.ok(
      upParsed.tools.some(t => t.name === 'ontology_list_action_log'),
      `${ontKey} should include ontology_list_action_log`,
    );

    const logCall = await rpc(hermesToken, 'tools/call', {
      name: 'mdn_call_upstream_tool',
      arguments: {
        ontology: ontKey,
        tool: 'ontology_list_action_log',
        arguments: { limit: 1 },
      },
    });
    assert.notEqual(logCall.isError, true, `${ontKey} ontology_list_action_log failed`);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        checks: [
          'health_200_both_upstreams',
          'security_unauth_401_bad_token_401_host_403',
          'mcp_initialize_and_notification_202_hermes_and_codex',
          'tools_list_27_namespaced_tools',
          'isolation_MDNCompany_vs_PersonalLife',
          'operator_live_function_MDNCompany_GetExecutiveOverviewIncludingRestricted',
          'operator_live_function_PersonalLife_GetActiveMattersPortfolio',
          'escape_hatch_176_tools_and_action_log_both_ontologies',
        ],
        toolCount: listed.tools.length,
        companyRelease: health.ontologies.company.releaseId,
        personalRelease: health.ontologies.personal.releaseId,
      },
      null,
      2,
    ),
  );
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
