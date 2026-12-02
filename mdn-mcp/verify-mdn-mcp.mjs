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
    const req = httpRequest({ host: '127.0.0.1', port: PORT, path, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () =>
        resolveReq({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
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
  const companyViewerToken = tokensDoc.tokens?.['company-viewer']?.token ?? null;
  assert.ok(hermesToken && codexToken, 'Expected hermes and codex tokens');

  // 1a. Unauthenticated Health check: minimal redacted status only (no digests/releases/upstream URLs)
  const unauthHealthRes = await fetch(`${BASE_URL}/health`);
  assert.equal(unauthHealthRes.status, 200);
  const unauthHealth = await unauthHealthRes.json();
  assert.deepEqual(unauthHealth, {
    ok: true,
    service: 'mdn-mcp',
    status: 'ok',
  });
  const unauthRaw = JSON.stringify(unauthHealth);
  assert.equal(unauthRaw.includes('definitionDigest'), false);
  assert.equal(unauthRaw.includes('releaseId'), false);
  assert.equal(unauthRaw.includes('4780'), false);
  assert.equal(unauthRaw.includes('4781'), false);

  // 1b. Authenticated Health check (OMCP v2.0.0)
  const healthRes = await fetch(`${BASE_URL}/health`, {
    headers: { authorization: `Bearer ${codexToken}` },
  });
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.architecture, 'palantir-omcp');
  assert.equal(health.ontologies.company.ok, true);
  assert.equal(health.ontologies.personal.ok, true);
  assert.ok(health.ontologies.company.releaseId);
  assert.ok(health.ontologies.personal.releaseId);

  // 2. Security guardrails: unauth 401, bad token 401, DNS-rebinding Host 403
  assert.equal(
    (
      await fetch(`${BASE_URL}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await fetch(`${BASE_URL}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer invalid-token' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      })
    ).status,
    401,
  );
  assert.equal(
    (await rawHttp({ path: '/health', method: 'GET', headers: { Host: `evil.example:${PORT}` } })).status,
    403,
  );

  // 3. Handshake & notification 202 for both Hermes & Codex
  for (const [label, tok] of [
    ['hermes', hermesToken],
    ['codex', codexToken],
  ]) {
    const init = await rpc(tok, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: `verify-${label}`, version: '2.0.0' },
    });
    assert.equal(init.serverInfo.name, 'mdn');
    assert.equal(init.serverInfo.version, '2.0.0');
    const notif = await fetch(`${BASE_URL}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(notif.status, 202);
  }

  // 4. Palantir OMCP tool surface verification
  const listed = await rpc(codexToken, 'tools/list', {});
  const byName = new Map(listed.tools.map(t => [t.name, t]));
  assert.equal(listed.tools.length, 78, `Expected 78 compiled OMCP tools, got ${listed.tools.length}`);
  assert.ok(byName.has('mdn_whoami'), 'mdn_whoami must be exposed');

  // 4a. Negative check: NO generic RPC backdoors, NO arbitrary JS execution, NO PMCP/admin tools
  for (const forbidden of [
    'mdn_call_upstream_tool',
    'mdn_list_upstream_tools',
    'company_execute_ontology',
    'company_execute_action',
    'company_apply_action',
    'personal_execute_ontology',
    'personal_execute_action',
    'personal_apply_action',
    'personal_ApproveExternalSync',
    'personal_ExecuteApprovedExternalSync',
    'ontology_migrate_data',
  ]) {
    assert.equal(byName.has(forbidden), false, `Forbidden non-OMCP tool must NOT be exposed: ${forbidden}`);
  }

  // 4b. Positive check: strongly-typed domain schemas compiled directly from ontology.json
  const schedTool = byName.get('personal_ScheduleEvent');
  assert.ok(schedTool, 'personal_ScheduleEvent must exist');
  assert.ok(schedTool.inputSchema.properties.title, 'personal_ScheduleEvent must have top-level title schema');
  assert.ok(schedTool.inputSchema.properties.window, 'personal_ScheduleEvent must have top-level window schema');
  assert.ok(schedTool.inputSchema.properties.timeStatus, 'personal_ScheduleEvent must have top-level timeStatus schema');
  assert.equal(schedTool.annotations?.readOnlyHint, false);

  assert.ok(byName.get('personal_ListSubscriptions'), 'personal_ListSubscriptions must exist');
  assert.ok(byName.get('personal_ListMediaWatchItems'), 'personal_ListMediaWatchItems must exist');
  assert.ok(byName.get('personal_StageExternalSync'), 'personal_StageExternalSync must exist');
  assert.ok(byName.get('personal_MergePerson'), 'personal_MergePerson must exist');

  const oppTool = byName.get('company_AdvanceOpportunityStage');
  assert.ok(oppTool, 'company_AdvanceOpportunityStage must exist');
  assert.ok(oppTool.inputSchema.properties.opportunity, 'company_AdvanceOpportunityStage must have opportunity param');
  assert.ok(oppTool.inputSchema.properties.stage, 'company_AdvanceOpportunityStage must have stage param');

  const persQuerySchema = byName.get('personal_query_objects');
  assert.ok(persQuerySchema.inputSchema.properties.objectType.enum.includes('Matter'));
  assert.ok(persQuerySchema.inputSchema.properties.objectType.enum.includes('Subscription'));
  assert.ok(persQuerySchema.inputSchema.properties.objectType.enum.includes('MediaWatchItem'));
  assert.equal(
    persQuerySchema.inputSchema.properties.objectType.enum.includes('ExternalSyncRecord'),
    false,
    'Hidden ExternalSyncRecord must NOT be in personal_query_objects enum',
  );

  // 5. Runtime App-Scope enforcement (fail-closed on hidden/unscoped object types & unexposed tools)
  const hiddenAttempt = await rpc(hermesToken, 'tools/call', {
    name: 'personal_query_objects',
    arguments: { objectType: 'ExternalSyncRecord', limit: 1 },
  });
  assert.equal(hiddenAttempt.isError, true, 'Querying hidden ExternalSyncRecord must fail closed');

  const unscopedAttempt = await rpc(codexToken, 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'CommitmentStateLog', limit: 1 },
  });
  assert.equal(unscopedAttempt.isError, true, 'Querying unscoped CommitmentStateLog must fail closed');

  const unexposedTool = await rpc(codexToken, 'tools/call', {
    name: 'ontology_migrate_data',
    arguments: {},
  });
  assert.equal(unexposedTool.isError, true, 'Unexposed admin tool must fail closed');

  // 6. Caller identity readback + Live OMCP execution checks across BOTH ontologies
  const whoami = await rpc(hermesToken, 'tools/call', {
    name: 'mdn_whoami',
    arguments: {},
  });
  assert.notEqual(whoami.isError, true);
  assert.deepEqual(whoami.structuredContent?.caller, {
    clientId: 'mdn-hermes-operator',
    role: 'operator',
    ontologies: ['company', 'personal'],
  });

  const overview = await rpc(hermesToken, 'tools/call', {
    name: 'mdn_ontology_overview',
    arguments: { ontology: 'all', includePropertyDetails: true },
  });
  assert.notEqual(overview.isError, true);
  assert.deepEqual(overview.structuredContent?.caller, {
    clientId: 'mdn-hermes-operator',
    role: 'operator',
    ontologies: ['company', 'personal'],
  });
  const ovText = extractText(overview);
  assert.ok(ovText.includes('MDNCompany') && ovText.includes('PersonalLife'));

  const compExec = await rpc(codexToken, 'tools/call', {
    name: 'company_GetExecutiveOverviewIncludingRestricted',
    arguments: {},
  });
  assert.notEqual(compExec.isError, true, `company_GetExecutiveOverviewIncludingRestricted failed: ${extractText(compExec).slice(0, 200)}`);

  const persBrief = await rpc(hermesToken, 'tools/call', {
    name: 'personal_GetPersonalDailyBriefing',
    arguments: {},
  });
  assert.notEqual(persBrief.isError, true, `personal_GetPersonalDailyBriefing failed: ${extractText(persBrief).slice(0, 200)}`);

  const persPortfolio = await rpc(codexToken, 'tools/call', {
    name: 'personal_GetActiveMattersPortfolio',
    arguments: {},
  });
  assert.notEqual(persPortfolio.isError, true);

  const compObjs = await rpc(codexToken, 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'Project', limit: 2 },
  });
  assert.notEqual(compObjs.isError, true, `company_query_objects failed: ${extractText(compObjs).slice(0, 200)}`);

  const persObjs = await rpc(hermesToken, 'tools/call', {
    name: 'personal_query_objects',
    arguments: { objectType: 'Matter', limit: 2 },
  });
  assert.notEqual(persObjs.isError, true, `personal_query_objects failed: ${extractText(persObjs).slice(0, 200)}`);

  // Test personal_get_object + followLinks on a real Matter ID
  const persParsed = JSON.parse(extractText(persObjs));
  const firstMatterId = persParsed?.items?.[0]?.id ?? persParsed?.objects?.[0]?.id;
  if (firstMatterId) {
    const got = await rpc(hermesToken, 'tools/call', {
      name: 'personal_get_object',
      arguments: { objectType: 'Matter', id: firstMatterId, followLinks: ['MatterHasTask'] },
    });
    assert.notEqual(got.isError, true, `personal_get_object failed: ${extractText(got).slice(0, 200)}`);
  }

  // 7. Scoped non-operator token checks (when provisioned by setup-mdn-mcp.mjs)
  const checks = [
    'health_unauth_redacted_and_auth_full_omcp_v2',
    'security_unauth_401_bad_token_401_host_403',
    'handshake_and_202_notifications_hermes_and_codex',
    'exact_78_compiled_domain_typed_tools_with_whoami',
    'caller_identity_readback_in_whoami_and_overview',
    'negative_no_execute_ontology_no_176_backdoor_no_generic_rpc',
    'negative_hidden_ExternalSyncRecord_and_unscoped_ObjectTypes_rejected',
    'positive_compiled_schemas_personal_ScheduleEvent_and_company_AdvanceOpportunityStage',
    'live_typed_queries_GetExecutiveOverviewIncludingRestricted_GetPersonalDailyBriefing_GetActiveMattersPortfolio',
    'live_scoped_object_readers_company_and_personal_with_followLinks',
  ];

  if (companyViewerToken) {
    const viewerListed = await rpc(companyViewerToken, 'tools/list', {});
    const viewerNames = new Set(viewerListed.tools.map(t => t.name));
    assert.equal([...viewerNames].some(n => n.startsWith('personal_')), false);
    assert.equal(viewerNames.has('company_RecordAcceptance'), false);
    assert.equal(viewerNames.has('company_GetExecutiveOverviewIncludingRestricted'), false);

    const viewerDeniedAction = await rpc(companyViewerToken, 'tools/call', {
      name: 'company_RecordAcceptance',
      arguments: {},
    });
    assert.equal(viewerDeniedAction.isError, true);

    const viewerDeniedPersonal = await rpc(companyViewerToken, 'tools/call', {
      name: 'personal_query_objects',
      arguments: { objectType: 'Matter', limit: 1 },
    });
    assert.equal(viewerDeniedPersonal.isError, true);

    const viewerHealthRes = await fetch(`${BASE_URL}/health`, {
      headers: { authorization: `Bearer ${companyViewerToken}` },
    });
    assert.equal(viewerHealthRes.status, 200);
    const viewerHealth = await viewerHealthRes.json();
    assert.ok(viewerHealth.ontologies.company);
    assert.equal(viewerHealth.ontologies.personal, undefined);

    const viewerRead = await rpc(companyViewerToken, 'tools/call', {
      name: 'company_query_objects',
      arguments: { objectType: 'Organization', limit: 1 },
    });
    assert.notEqual(viewerRead.isError, true);
    checks.push('scoped_company_viewer_non_escalating_isolation');
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        architecture: 'palantir-omcp',
        toolCount: listed.tools.length,
        checks,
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
