import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createPolicyMiddleware,
  createTokenVerifier,
  resolveVersionedList,
  rowAllowedForProfile,
} from './resident-host.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));
const matrixPath = resolve(testDir, '../pa/mcp-permissions-matrix.json');
const realMatrix = JSON.parse(readFileSync(matrixPath, 'utf8'));

const TOKENS = {
  operator: 'test_mdn_operator_token_aaaaaaaaaaaaaaaaaaaaaa',
  geoBot: 'test_mdn_geo_bot_token_bbbbbbbbbbbbbbbbbbbbbbb',
};

const RAW_OBJECTS = new Map([
  ['Project:proj-public', { id: 'proj-public', name: 'Public Growth Site', dataScope: 'public_safe' }],
  ['Project:proj-internal', { id: 'proj-internal', name: 'Internal SEO Program', dataScope: 'company_internal' }],
  ['Project:proj-conf', { id: 'proj-conf', name: 'Nova Confidential', dataScope: 'client_confidential' }],
  ['Project:proj-exec', { id: 'proj-exec', name: 'Board Strategy', dataScope: 'executive_only' }],
  ['WebPage:page-public', { id: 'page-public', path: '/guide/', dataScope: 'public_safe' }],
  ['WebPage:page-conf', { id: 'page-conf', path: '/secret-case/', dataScope: 'client_confidential' }],
  ['DistributionAsset:dist-internal', { id: 'dist-internal', name: 'Draft Repo', dataScope: 'company_internal' }],
  ['DistributionAsset:dist-conf', { id: 'dist-conf', name: 'Leak Draft', dataScope: 'client_confidential' }],
  ['GrowthHypothesis:hyp-internal', { id: 'hyp-internal', name: 'Answer-First', dataScope: 'company_internal' }],
  ['GrowthHypothesis:hyp-exec', { id: 'hyp-exec', name: 'Exec Hypothesis', dataScope: 'executive_only' }],
]);

function makeDbReader() {
  return {
    async readRawObject(_owner, ref) {
      return RAW_OBJECTS.get(`${ref.type}:${ref.id}`) ?? null;
    },
    async listRawObjectsByType(_owner, type) {
      const out = [];
      for (const [k, props] of RAW_OBJECTS.entries()) {
        if (k.startsWith(`${type}:`)) {
          out.push({ id: k.slice(type.length + 1), properties: props });
        }
      }
      return out;
    },
  };
}

function makeTestTokensDoc() {
  return {
    owner: 'sonic',
    tokens: {
      operator: {
        token: TOKENS.operator,
        owner: 'sonic',
        clientId: 'sonic-operator',
        profile: 'operator',
        scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'],
      },
      'geo-bot': {
        token: TOKENS.geoBot,
        owner: 'sonic',
        clientId: 'geo-bot',
        profile: 'pa_geo_agent',
        scopes: ['ontology:read', 'ontology:write'],
      },
    },
  };
}

async function startGeoPolicyServer(ontologyVersion = '0.8.0') {
  const verifyToken = createTokenVerifier(makeTestTokensDoc());
  const middleware = createPolicyMiddleware(verifyToken, realMatrix, 'MDNCompany', ontologyVersion, {
    dbReader: makeDbReader(),
  });
  const forwarded = [];

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const urlObj = new URL(req.url, 'http://127.0.0.1');

    const exprReq = {
      method: req.method,
      path: urlObj.pathname,
      url: req.url,
      headers: req.headers,
      query: Object.fromEntries(urlObj.searchParams.entries()),
      body: raw ? JSON.parse(raw) : {},
    };

    const exprRes = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) {
        this.headers[k.toLowerCase()] = v;
      },
      getHeaders() {
        return { ...this.headers };
      },
      getHeaderNames() {
        return Object.keys(this.headers);
      },
      removeHeader(k) {
        delete this.headers[k.toLowerCase()];
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      writeHead(code, reasonOrHeaders, maybeHeaders) {
        this.statusCode = code;
        const h = typeof reasonOrHeaders === 'string' ? maybeHeaders : reasonOrHeaders;
        if (h && typeof h === 'object') {
          for (const [k, v] of Object.entries(h)) this.headers[k.toLowerCase()] = v;
        }
        return this;
      },
      write() {
        return true;
      },
      end(body) {
        if (!res.writableEnded) {
          res.writeHead(this.statusCode, this.headers);
          res.end(body);
        }
      },
      json(obj) {
        this.setHeader('content-type', 'application/json');
        this.end(JSON.stringify(obj));
      },
    };

    await middleware(exprReq, exprRes, () => {
      forwarded.push({
        method: exprReq.method,
        path: exprReq.path,
        body: structuredClone(exprReq.body),
      });

      if (exprReq.path === '/mcp' && exprReq.body?.method === 'tools/call') {
        const rpcId = exprReq.body.id ?? 1;
        const toolName = exprReq.body.params?.name;
        const args = exprReq.body.params?.arguments ?? {};
        let payload;

        if (toolName === 'query_ontology') {
          const type = args.query?.type;
          const items = [];
          for (const [k, props] of RAW_OBJECTS.entries()) {
            if (k.startsWith(`${type}:`)) {
              items.push({ ref: { type, id: k.slice(type.length + 1) }, properties: props });
            }
          }
          payload = { items, total: items.length, injectedFilter: args.query?.filter ?? null };
        } else if (toolName === 'ontology_read_object') {
          const { type, id } = args.object ?? {};
          const props = RAW_OBJECTS.get(`${type}:${id}`);
          payload = props ? { ref: { type, id }, properties: props } : null;
        } else if (toolName === 'evaluate_ontology') {
          payload =
            args.function === 'ListWebPages'
              ? {
                  total: 44,
                  items: [{ ref: { type: 'WebPage', id: 'page-public' }, properties: RAW_OBJECTS.get('WebPage:page-public') }],
                }
              : { ok: true, function: args.function, totalWebPages: 44 };
        } else if (toolName === 'apply_ontology_action') {
          const principal = exprReq.policyContext?.principal;
          if (args.action === 'RegisterWebPage' && args.input?.contentIdentity === 'approved_client_case') {
            const isOp = principal?.clientId === 'sonic-operator';
            if (!isOp) {
              exprRes.status(200).json({
                jsonrpc: '2.0',
                id: rpcId,
                result: {
                  isError: true,
                  content: [
                    {
                      type: 'text',
                      text: JSON.stringify({
                        status: 409,
                        error: 'WebPage.contentIdentity=approved_client_case 仅限 operator 权限写入',
                      }),
                    },
                  ],
                },
              });
              return;
            }
          }
          payload = { ok: true, action: args.action, appliedBy: principal?.clientId ?? null };
        } else {
          payload = { ok: true, toolName };
        }

        exprRes.status(200).json({
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
          },
        });
        return;
      }

      exprRes.status(200).json({ ok: true, path: exprReq.path, body: exprReq.body });
    });
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();

  async function request(method, path, { token, body } = {}) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        accept: 'application/json',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, data };
  }

  return {
    port,
    forwarded,
    request,
    close: () => new Promise(resolveClose => server.close(resolveClose)),
  };
}

test('resolveVersionedList resolves v0_8_0 on 0.8.0 and 0.8.1 and falls back fail-closed for older/newer semver versions', () => {
  const geoSpec = { v0_8_0: ['WebPage', 'GrowthHypothesis'] };
  assert.deepEqual(resolveVersionedList(geoSpec, '0.8.0'), ['WebPage', 'GrowthHypothesis']);
  assert.deepEqual(resolveVersionedList(geoSpec, '0.8.1'), ['WebPage', 'GrowthHypothesis']);
  assert.deepEqual(resolveVersionedList(geoSpec, '0.8.2'), ['WebPage', 'GrowthHypothesis']);
  assert.deepEqual(resolveVersionedList(geoSpec, '0.9.0'), ['WebPage', 'GrowthHypothesis']);
  // Fail-closed: must not activate v0_8_0 grants on older ontology versions
  assert.deepEqual(resolveVersionedList(geoSpec, '0.7.2'), []);
  assert.deepEqual(resolveVersionedList(geoSpec, '0.3.0'), []);

  // Existing v0_3_0 profiles continue resolving cleanly on 0.8.0 and 0.8.1
  const legacySpec = { v0_1_0: ['A'], v0_2_0: ['A', 'B'], v0_3_0: ['A', 'B', 'C'] };
  assert.deepEqual(resolveVersionedList(legacySpec, '0.1.0'), ['A']);
  assert.deepEqual(resolveVersionedList(legacySpec, '0.2.0'), ['A', 'B']);
  assert.deepEqual(resolveVersionedList(legacySpec, '0.8.0'), ['A', 'B', 'C']);
  assert.deepEqual(resolveVersionedList(legacySpec, '0.8.1'), ['A', 'B', 'C']);
});

test('rowAllowedForProfile enforces allowedDataScopes across Project, WebPage, DistributionAsset, and GrowthHypothesis', () => {
  const geoProfile = realMatrix.profiles.pa_geo_agent;
  for (const type of ['Project', 'WebPage', 'DistributionAsset', 'GrowthHypothesis']) {
    assert.equal(rowAllowedForProfile(geoProfile, type, { dataScope: 'public_safe' }), true);
    assert.equal(rowAllowedForProfile(geoProfile, type, { dataScope: 'company_internal' }), true);
    assert.equal(rowAllowedForProfile(geoProfile, type, { dataScope: 'client_confidential' }), false);
    assert.equal(rowAllowedForProfile(geoProfile, type, { dataScope: 'project_restricted' }), false);
    assert.equal(rowAllowedForProfile(geoProfile, type, { dataScope: 'executive_only' }), false);
  }
});

test('createPolicyMiddleware enforces pa_geo_agent dynamic security on MDNCompany v0.8.1', async t => {
  const srv = await startGeoPolicyServer('0.8.1');
  t.after(() => srv.close());

  // 1. Positive SEO/GEO query functions succeed (proves v0_8_0 resolution works)
  for (const fnName of ['GetSeoGeoOpsOverview', 'ListWebPages', 'CheckGrowthMachineryCompliance']) {
    const res = await srv.request('POST', '/mcp', {
      token: TOKENS.geoBot,
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'evaluate_ontology', arguments: { function: fnName, input: {} } },
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.data?.result?.isError, undefined, `${fnName} should be allowed for pa_geo_agent`);
  }

  // 2. Denied executive queries & SQL are blocked with 403 / isError
  for (const fnName of ['GetExecutiveOverview', 'GetExecutiveOverviewIncludingRestricted']) {
    const res = await srv.request('POST', '/mcp', {
      token: TOKENS.geoBot,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'evaluate_ontology', arguments: { function: fnName, input: {} } },
      },
    });
    assert.equal(res.data?.result?.isError, true, `${fnName} must be denied for pa_geo_agent`);
  }

  const sqlRes = await srv.request('POST', '/ontology/sql', {
    token: TOKENS.geoBot,
    body: { query: 'SELECT * FROM "Project"' },
  });
  assert.equal(sqlRes.status, 403);

  // 3. Confidentiality Isolation across Project, WebPage, DistributionAsset, GrowthHypothesis
  for (const [type, confidentialId, allowedId] of [
    ['Project', 'proj-conf', 'proj-public'],
    ['WebPage', 'page-conf', 'page-public'],
    ['DistributionAsset', 'dist-conf', 'dist-internal'],
    ['GrowthHypothesis', 'hyp-exec', 'hyp-internal'],
  ]) {
    const qRes = await srv.request('POST', '/mcp', {
      token: TOKENS.geoBot,
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'query_ontology', arguments: { query: { type } } },
      },
    });
    assert.equal(qRes.status, 200);
    assert.equal(qRes.data?.result?.isError, undefined);
    const parsed = JSON.parse(qRes.data.result.content[0].text);
    const ids = parsed.items.map(i => i.ref.id);
    assert.ok(ids.includes(allowedId), `${type} query should retain allowed row ${allowedId}`);
    assert.equal(ids.includes(confidentialId), false, `${type} query must exclude confidential row ${confidentialId}`);
    assert.deepEqual(parsed.injectedFilter, {
      op: 'in',
      property: 'dataScope',
      values: [null, 'public_safe', 'company_internal'],
    });

    // Direct read of confidential object must be denied
    const directDenied = await srv.request('POST', '/mcp', {
      token: TOKENS.geoBot,
      body: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'ontology_read_object', arguments: { object: { type, id: confidentialId } } },
      },
    });
    assert.equal(directDenied.data?.result?.isError, true, `Direct read of ${type}:${confidentialId} must be denied`);
  }

  // 4. Tier-2 approvals, merges, and operator-only actions are denied
  for (const deniedAction of [
    'ApproveExternalDispatch',
    'RejectExternalDispatch',
    'ExecuteApprovedExternalDispatch',
    'MergeScenarioProposal',
    'MergeExternalDistributionProposal',
    'ResolveDecision',
    'RecordAcceptance',
  ]) {
    const res = await srv.request('POST', '/mcp', {
      token: TOKENS.geoBot,
      body: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'apply_ontology_action', arguments: { action: deniedAction, input: {} } },
      },
    });
    assert.equal(res.data?.result?.isError, true, `${deniedAction} must be denied for pa_geo_agent`);
  }

  // 5. SubmitScenarioReviewForMerge allows targeting MergeExternalDistributionProposal with sonic-reviewer, blocks self-review
  const reviewOk = await srv.request('POST', '/mcp', {
    token: TOKENS.geoBot,
    body: {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'apply_ontology_action',
        arguments: {
          action: 'SubmitScenarioReviewForMerge',
          input: {
            id: '00000000-0000-4000-8000-000000000001',
            revision: 1,
            reviewers: ['sonic-reviewer'],
            merge: { action: 'MergeExternalDistributionProposal', input: {} },
          },
        },
      },
    },
  });
  assert.equal(reviewOk.data?.result?.isError, undefined);

  const selfReview = await srv.request('POST', '/mcp', {
    token: TOKENS.geoBot,
    body: {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'apply_ontology_action',
        arguments: {
          action: 'SubmitScenarioReviewForMerge',
          input: {
            id: '00000000-0000-4000-8000-000000000001',
            revision: 1,
            reviewers: ['sonic'],
            merge: { action: 'MergeExternalDistributionProposal', input: {} },
          },
        },
      },
    },
  });
  assert.equal(selfReview.data?.result?.isError, true, 'Self-review must be denied');
});
