import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  brotliCompress,
  brotliCompressSync,
  brotliDecompressSync,
  constants as zlibConstants,
  gunzipSync,
  gzip,
  gzipSync,
} from 'node:zlib';

import {
  createPolicyMiddleware,
  createTokenVerifier,
  wrapPolicyResponse,
} from './resident-host.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));
const matrixPath = resolve(testDir, '../pa/mcp-permissions-matrix.json');
const realMatrix = JSON.parse(readFileSync(matrixPath, 'utf8'));

const TOKENS = {
  operator: 'test_mdn_operator_token_aaaaaaaaaaaaaaaaaaaaaa',
  operatorReviewer: 'test_mdn_reviewer_token_bbbbbbbbbbbbbbbbbbbbbb',
  geoBot: 'test_mdn_geo_bot_token_ccccccccccccccccccccccc',
  mondayOperator: 'test_monday_operator_token_ddddddddddddddddddd',
};

function makeTestTokensDoc() {
  return {
    owner: 'sonic',
    tokens: {
      operator: {
        token: TOKENS.operator,
        owner: 'sonic',
        clientId: 'sonic-operator',
        scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'],
      },
      'operator-reviewer': {
        token: TOKENS.operatorReviewer,
        owner: 'sonic-reviewer',
        clientId: 'sonic-operator-reviewer',
        scopes: ['ontology:read', 'ontology:write'],
      },
      'geo-bot': {
        token: TOKENS.geoBot,
        owner: 'sonic',
        clientId: 'geo-bot',
        scopes: ['ontology:read', 'ontology:write'],
      },
      'monday-operator': {
        token: TOKENS.mondayOperator,
        owner: 'monday-operator',
        clientId: 'monday-operator',
        scopes: ['ontology:read', 'ontology:write'],
      },
    },
  };
}

/**
 * Mirrors Foundry 0.19.0 `apps/gateway/http-compression.js` dynamic compression middleware:
 * - Honors `res.locals.skipDynamicCompression`
 * - Compresses JSON/JS/text payloads >= 1024 bytes when Accept-Encoding allows `br` or `gzip`
 * - Sets `Content-Encoding`, weakens strong `ETag` to `W/...`, updates `Content-Length`,
 *   and calls the wrapped `origEnd(compressed)`.
 */
function foundryStyleCompressionMiddleware({ thresholdBytes = 1024, onDecision = null } = {}) {
  return (req, res, next) => {
    const accept = String(req.headers['accept-encoding'] ?? '').toLowerCase();
    const encoding = accept.includes('br') ? 'br' : accept.includes('gzip') ? 'gzip' : 'identity';
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    let streamed = false;

    res.write = (...args) => {
      streamed = true;
      return origWrite(...args);
    };

    res.end = (...args) => {
      const skipped = Boolean(
        streamed ||
          res.locals?.skipDynamicCompression ||
          req.method === 'HEAD' ||
          res.statusCode < 200 ||
          res.statusCode === 204 ||
          res.statusCode === 304 ||
          res.getHeader('content-encoding'),
      );
      if (skipped) {
        onDecision?.({
          path: req.path,
          skipDynamicCompression: res.locals?.skipDynamicCompression,
          compressed: false,
          encoding: 'identity',
        });
        return origEnd(...args);
      }

      let chunk;
      let chunkEncoding;
      let cb;
      if (typeof args[0] === 'function') {
        cb = args[0];
      } else {
        chunk = args[0];
        if (typeof args[1] === 'function') cb = args[1];
        else {
          if (typeof args[1] === 'string') chunkEncoding = args[1];
          if (typeof args[2] === 'function') cb = args[2];
        }
      }

      const raw = Buffer.isBuffer(chunk)
        ? chunk
        : typeof chunk === 'string'
          ? Buffer.from(chunk, chunkEncoding ?? 'utf8')
          : chunk instanceof Uint8Array
            ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
            : null;

      if (encoding === 'identity' || !raw || raw.length < thresholdBytes) {
        onDecision?.({
          path: req.path,
          skipDynamicCompression: res.locals?.skipDynamicCompression,
          compressed: false,
          encoding: 'identity',
        });
        return origEnd(...args);
      }

      const finish = (err, compressed) => {
        if (err || !compressed || compressed.length >= raw.length) {
          onDecision?.({
            path: req.path,
            skipDynamicCompression: res.locals?.skipDynamicCompression,
            compressed: false,
            encoding: 'identity',
          });
          res.setHeader('Content-Length', String(raw.length));
          origEnd(raw, cb);
          return;
        }
        const etag = res.getHeader('etag');
        if (typeof etag === 'string' && !etag.startsWith('W/')) {
          res.setHeader('ETag', `W/${etag}`);
        }
        res.setHeader('Content-Encoding', encoding);
        res.setHeader('Content-Length', String(compressed.length));
        onDecision?.({
          path: req.path,
          skipDynamicCompression: res.locals?.skipDynamicCompression,
          compressed: true,
          encoding,
        });
        origEnd(compressed, cb);
      };

      if (encoding === 'br') {
        brotliCompress(
          raw,
          { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.length } },
          finish,
        );
      } else {
        gzip(raw, { level: 6 }, finish);
      }
      return res;
    };

    next();
  };
}

function rawHttpRequest(port, { method, path, headers = {}, body = undefined }) {
  return new Promise((resolveReq, rejectReq) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers,
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode,
            headers: res.headers,
            rawBody: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', rejectReq);
    if (body !== undefined) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function startCompressionPolicyServer({ handler }) {
  const verifyToken = createTokenVerifier(makeTestTokensDoc());
  const policyMiddleware = createPolicyMiddleware(verifyToken, realMatrix, 'MDNCompany', '0.8.1');
  const compressionDecisions = [];
  const compressionMiddleware = foundryStyleCompressionMiddleware({
    thresholdBytes: 1024,
    onDecision: decision => compressionDecisions.push(decision),
  });

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url, 'http://127.0.0.1');
    req.path = parsedUrl.pathname;
    req.query = Object.fromEntries(parsedUrl.searchParams.entries());
    res.locals = Object.create(null);

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    req.body = rawBody ? JSON.parse(rawBody) : undefined;

    res.status = code => {
      res.statusCode = code;
      return res;
    };
    res.json = payload => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(payload));
      return res;
    };

    const runMw = mw =>
      new Promise((resolveNext, rejectNext) => {
        Promise.resolve(
          mw(req, res, err => {
            if (err) rejectNext(err);
            else resolveNext();
          }),
        ).catch(rejectNext);
      });

    try {
      await runMw(policyMiddleware);
      if (res.writableEnded) return;
      await runMw(compressionMiddleware);
      if (res.writableEnded) return;
      await handler(req, res);
    } catch (error) {
      if (!res.writableEnded) {
        res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
      }
    }
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();

  return {
    port,
    compressionDecisions,
    async close() {
      server.closeAllConnections?.();
      await new Promise(resolveClose => server.close(resolveClose));
    },
  };
}

test('intercepted >2KB JSON responses behind Foundry dynamic compression succeed for Accept-Encoding gzip and br', async t => {
  const largeDraftText = 'Follow-up proposal detail '.repeat(140); // > 3.3 KB JSON payload
  const srv = await startCompressionPolicyServer({
    handler: (req, res) => {
      res.setHeader('ETag', '"upstream-etag-1234"');
      if (req.path === '/ontology/services/inspect_scenario_review') {
        res.status(200).json({
          id: 'sc-review-001',
          name: 'Outreach follow-up batch',
          revision: 4,
          objects: [
            {
              ref: { type: 'ExternalDispatch', id: 'disp-001' },
              after: {
                connector: 'gmail',
                targetSummary: 'client@example.com',
                payloadJson: JSON.stringify({ subject: 'Proposal follow-up', body: largeDraftText }),
              },
            },
          ],
        });
        return;
      }
      if (req.path === '/ontology/query') {
        res.status(200).json({
          total: 2,
          items: [
            {
              ref: { type: 'WebPage', id: 'page-public' },
              properties: { path: '/guide/', dataScope: 'public_safe', summary: largeDraftText },
            },
            {
              ref: { type: 'WebPage', id: 'page-secret' },
              properties: { path: '/confidential/', dataScope: 'client_confidential', summary: largeDraftText },
            },
          ],
        });
        return;
      }
      if (req.path === '/mcp') {
        const mcpPayload = {
          items: [
            {
              ref: { type: 'WebPage', id: 'page-public' },
              properties: { path: '/guide/', dataScope: 'public_safe', summary: largeDraftText },
            },
            {
              ref: { type: 'WebPage', id: 'page-secret' },
              properties: { path: '/confidential/', dataScope: 'client_confidential', summary: largeDraftText },
            },
          ],
          total: 2,
        };
        res.status(200).json({
          jsonrpc: '2.0',
          id: req.body?.id ?? 1,
          result: {
            content: [{ type: 'text', text: JSON.stringify(mcpPayload) }],
            structuredContent: mcpPayload,
          },
        });
        return;
      }
      res.status(404).json({ error: 'Not found' });
    },
  });
  t.after(() => srv.close());

  for (const acceptEncoding of ['gzip', 'br', 'gzip, deflate, br']) {
    // 1. operator-reviewer calling /ontology/services/inspect_scenario_review via raw HTTP
    const rawRes = await rawHttpRequest(srv.port, {
      method: 'POST',
      path: '/ontology/services/inspect_scenario_review',
      headers: {
        authorization: `Bearer ${TOKENS.operatorReviewer}`,
        'content-type': 'application/json',
        'accept-encoding': acceptEncoding,
      },
      body: { id: 'sc-review-001' },
    });
    assert.equal(rawRes.status, 200, `inspect_scenario_review with Accept-Encoding: ${acceptEncoding}`);
    assert.equal(rawRes.headers['content-encoding'], undefined, 'intercepted response must not carry Content-Encoding');
    assert.equal(rawRes.headers.etag, undefined, 'intercepted rewritten response must not carry stale ETag');
    assert.equal(Number(rawRes.headers['content-length']), rawRes.rawBody.length);
    const parsedReview = JSON.parse(rawRes.rawBody.toString('utf8'));
    assert.equal(parsedReview.id, 'sc-review-001');
    assert.equal(parsedReview.objects.length, 1);

    // 2. Real Node undici fetch() (what crm-console-api.mjs uses) succeeds cleanly without Z_DATA_ERROR
    const fetchRes = await fetch(`http://127.0.0.1:${srv.port}/ontology/services/inspect_scenario_review`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TOKENS.operatorReviewer}`,
        'content-type': 'application/json',
        'accept-encoding': acceptEncoding,
      },
      body: JSON.stringify({ id: 'sc-review-001' }),
    });
    assert.equal(fetchRes.status, 200);
    const fetchedReview = await fetchRes.json();
    assert.equal(fetchedReview.id, 'sc-review-001');

    // 3. pa_geo_agent /ontology/query >2KB JSON is cleanly intercepted AND policy-filtered
    const geoRes = await fetch(`http://127.0.0.1:${srv.port}/ontology/query`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TOKENS.geoBot}`,
        'content-type': 'application/json',
        'accept-encoding': acceptEncoding,
      },
      body: JSON.stringify({ query: { type: 'WebPage' } }),
    });
    assert.equal(geoRes.status, 200);
    const geoPayload = await geoRes.json();
    assert.deepEqual(
      geoPayload.items.map(i => i.ref.id),
      ['page-public'],
      'row policy must still drop client_confidential rows on >2KB payloads',
    );
    assert.equal(geoPayload.total, 1);

    // 4. pa_geo_agent /mcp >2KB JSON-RPC response is cleanly intercepted AND sanitized
    const mcpRes = await fetch(`http://127.0.0.1:${srv.port}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TOKENS.geoBot}`,
        'content-type': 'application/json',
        accept: 'application/json',
        'accept-encoding': acceptEncoding,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'query_ontology', arguments: { query: { type: 'WebPage' } } },
      }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpRpc = await mcpRes.json();
    assert.deepEqual(
      mcpRpc.result.structuredContent.items.map(i => i.ref.id),
      ['page-public'],
      'MCP structuredContent must filter confidential rows on >2KB responses',
    );
  }

  // Every intercepted call opted out of dynamic compression via res.locals.skipDynamicCompression
  assert.ok(srv.compressionDecisions.length >= 12);
  for (const decision of srv.compressionDecisions) {
    assert.equal(decision.skipDynamicCompression, true);
    assert.equal(decision.compressed, false);
  }
});

test('pre-compressed GET /ontology responses (sendPrecompressed br/gzip + ETag) are decoded, policy-filtered, and stripped of stale headers', async t => {
  const fullOntologyDoc = {
    id: 'MDNCompany',
    version: '0.8.1',
    objectTypes: [
      { apiName: 'WebPage', description: 'Public SEO page '.repeat(80) },
      { apiName: 'CommercialMilestone', description: 'Private billing milestone '.repeat(80) },
    ],
    linkTypes: [],
    functionTypes: [],
    actionTypes: [],
  };
  const rawDocBuf = Buffer.from(JSON.stringify(fullOntologyDoc), 'utf8');
  const brDocBuf = brotliCompressSync(rawDocBuf);
  const gzDocBuf = gzipSync(rawDocBuf);

  const srv = await startCompressionPolicyServer({
    handler: (req, res) => {
      assert.equal(req.path, '/ontology');
      // Mimics Foundry host.js sendPrecompressed (sets Content-Encoding + ETag regardless of skipDynamicCompression)
      const accept = String(req.headers['accept-encoding'] ?? '').toLowerCase();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('ETag', '"unfiltered-ontology-etag"');
      if (accept.includes('br')) {
        res.setHeader('Content-Encoding', 'br');
        res.setHeader('Content-Length', String(brDocBuf.length));
        res.status(200).end(brDocBuf);
        return;
      }
      if (accept.includes('gzip')) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(gzDocBuf.length));
        res.status(200).end(gzDocBuf);
        return;
      }
      res.status(200).end(rawDocBuf);
    },
  });
  t.after(() => srv.close());

  for (const acceptEncoding of ['br', 'gzip']) {
    const rawRes = await rawHttpRequest(srv.port, {
      method: 'GET',
      path: '/ontology',
      headers: {
        authorization: `Bearer ${TOKENS.geoBot}`,
        'accept-encoding': acceptEncoding,
      },
    });
    assert.equal(rawRes.status, 200, `GET /ontology should succeed for restricted role under ${acceptEncoding}`);
    assert.equal(rawRes.headers['content-encoding'], undefined, 'filtered /ontology must strip Content-Encoding');
    assert.equal(rawRes.headers.etag, undefined, 'filtered /ontology must strip unfiltered ETag');
    assert.equal(Number(rawRes.headers['content-length']), rawRes.rawBody.length);
    const filteredDoc = JSON.parse(rawRes.rawBody.toString('utf8'));
    assert.deepEqual(
      filteredDoc.objectTypes.map(o => o.apiName),
      ['WebPage'],
      'CommercialMilestone must be filtered out for pa_geo_agent',
    );
  }
});

test('failClosed() HTTP 403 responses never carry stale Content-Encoding or ETag headers', async t => {
  const cases = [
    {
      name: 'malformed JSON with Content-Encoding: gzip and ETag',
      respond: res => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('ETag', 'W/"stale-etag-malformed"');
        res.status(200).end(gzipSync(Buffer.from('{not valid json', 'utf8')));
      },
      expectedErrorPattern: /rejected malformed JSON response/,
    },
    {
      name: 'non-JSON content-type with Content-Encoding: br and ETag',
      respond: res => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Encoding', 'br');
        res.setHeader('ETag', '"stale-etag-html"');
        res.status(200).end(brotliCompressSync(Buffer.from('<html>not json</html>', 'utf8')));
      },
      expectedErrorPattern: /rejected non-JSON response content-type/,
    },
    {
      name: 'corrupt gzip bytes with Content-Encoding: gzip and ETag',
      respond: res => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('ETag', '"stale-etag-corrupt"');
        res.status(200).end(Buffer.from([0x1f, 0x8b, 0x00, 0xff, 0xaa, 0xbb]));
      },
      expectedErrorPattern: /rejected compressed JSON response/,
    },
    {
      name: 'unsupported content-encoding (zstd) with ETag',
      respond: res => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'zstd');
        res.setHeader('ETag', '"stale-etag-zstd"');
        res.status(200).end(Buffer.from('binary-zstd-bytes'));
      },
      expectedErrorPattern: /unsupported content-encoding 'zstd'/,
    },
    {
      name: 'malformed JSON with Content-Encoding and ETag passed via writeHead',
      respond: res => {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Encoding': 'gzip',
          ETag: '"writehead-etag"',
        });
        res.end(gzipSync(Buffer.from('{"broken":', 'utf8')));
      },
      expectedErrorPattern: /rejected malformed JSON response/,
    },
    {
      name: 'transformFn error with Content-Encoding: br and ETag',
      transformThrows: true,
      respond: res => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'br');
        res.setHeader('ETag', '"stale-etag-transform"');
        res.status(200).end(brotliCompressSync(Buffer.from(JSON.stringify({ ok: true }), 'utf8')));
      },
      expectedErrorPattern: /Response policy filter failed: boom/,
    },
  ];

  const server = http.createServer((req, res) => {
    const idx = Number(new URL(req.url, 'http://127.0.0.1').searchParams.get('case'));
    const scenario = cases[idx];
    res.status = code => {
      res.statusCode = code;
      return res;
    };
    wrapPolicyResponse(res, {
      roleName: 'operator_reviewer',
      transformFn: async (_status, body) => {
        if (scenario.transformThrows) throw new Error('boom');
        return { body };
      },
    });
    assert.equal(res.locals.skipDynamicCompression, true);
    scenario.respond(res);
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => new Promise(resolveClose => server.close(resolveClose)));
  const { port } = server.address();

  for (let i = 0; i < cases.length; i += 1) {
    const scenario = cases[i];
    // 1. Inspect raw wire headers
    const rawRes = await rawHttpRequest(port, {
      method: 'GET',
      path: `/?case=${i}`,
      headers: { 'accept-encoding': 'gzip, br' },
    });
    assert.equal(rawRes.status, 403, `${scenario.name}: expected HTTP 403`);
    assert.equal(rawRes.headers['content-encoding'], undefined, `${scenario.name}: must NOT leak Content-Encoding`);
    assert.equal(rawRes.headers.etag, undefined, `${scenario.name}: must NOT leak ETag`);
    assert.equal(Number(rawRes.headers['content-length']), rawRes.rawBody.length);
    const parsed = JSON.parse(rawRes.rawBody.toString('utf8'));
    assert.equal(parsed.policyRole, 'operator_reviewer');
    assert.match(parsed.error, scenario.expectedErrorPattern);

    // 2. Verify undici fetch() reads the 403 JSON body cleanly without Z_DATA_ERROR
    const fetchRes = await fetch(`http://127.0.0.1:${port}/?case=${i}`);
    assert.equal(fetchRes.status, 403, `${scenario.name}: fetch should receive 403 without termination`);
    const fetchedErr = await fetchRes.json();
    assert.match(fetchedErr.error, scenario.expectedErrorPattern);
  }
});

test('non-intercepted routes keep res.locals.skipDynamicCompression unset and preserve br/gzip compression', async t => {
  const largePayload = {
    ok: true,
    items: Array.from({ length: 40 }, (_, i) => ({
      id: `item-${i}`,
      text: 'Compressible foundry operator payload block for verification ',
    })),
  };
  const largeWorkbenchAsset = 'export const workbench = "' + 'A'.repeat(4096) + '";\n';

  const srv = await startCompressionPolicyServer({
    handler: (req, res) => {
      if (req.path === '/workbench/app.js') {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('ETag', '"wb-asset-1"');
        res.status(200).end(largeWorkbenchAsset);
        return;
      }
      res.setHeader('ETag', '"operator-etag-1"');
      res.status(200).json({ ...largePayload, path: req.path });
    },
  });
  t.after(() => srv.close());

  const nonInterceptedRequests = [
    {
      label: 'operator GET /ontology (br)',
      method: 'GET',
      path: '/ontology',
      token: TOKENS.operator,
      encoding: 'br',
    },
    {
      label: 'operator POST /ontology/services/raw_definition (gzip)',
      method: 'POST',
      path: '/ontology/services/raw_definition',
      token: TOKENS.operator,
      body: {},
      encoding: 'gzip',
    },
    {
      label: 'unauthenticated Workbench asset (br)',
      method: 'GET',
      path: '/workbench/app.js',
      token: null,
      encoding: 'br',
    },
    {
      label: 'nativeRbacScope monday-operator POST /ontology/query (gzip)',
      method: 'POST',
      path: '/ontology/query',
      token: TOKENS.mondayOperator,
      body: { ontology: 'MondayV2', organization: 'monday', query: { type: 'Deal' } },
      encoding: 'gzip',
    },
  ];

  for (const spec of nonInterceptedRequests) {
    const rawRes = await rawHttpRequest(srv.port, {
      method: spec.method,
      path: spec.path,
      headers: {
        ...(spec.token ? { authorization: `Bearer ${spec.token}` } : {}),
        ...(spec.body !== undefined ? { 'content-type': 'application/json' } : {}),
        'accept-encoding': spec.encoding,
      },
      body: spec.body,
    });
    assert.equal(rawRes.status, 200, `${spec.label}: expected 200`);
    assert.equal(rawRes.headers['content-encoding'], spec.encoding, `${spec.label}: must remain ${spec.encoding}-compressed`);
    const decoded =
      spec.encoding === 'br'
        ? brotliDecompressSync(rawRes.rawBody).toString('utf8')
        : gunzipSync(rawRes.rawBody).toString('utf8');
    assert.ok(rawRes.rawBody.length < Buffer.byteLength(decoded), `${spec.label}: compressed body must be smaller than raw`);
    if (spec.path === '/workbench/app.js') {
      assert.equal(decoded, largeWorkbenchAsset);
    } else {
      const parsed = JSON.parse(decoded);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.path, spec.path);
    }
  }

  assert.equal(srv.compressionDecisions.length, nonInterceptedRequests.length);
  for (const decision of srv.compressionDecisions) {
    assert.equal(decision.skipDynamicCompression, undefined, 'non-intercepted route must leave skipDynamicCompression unset');
    assert.equal(decision.compressed, true, 'non-intercepted route must stay compressed');
  }
});
