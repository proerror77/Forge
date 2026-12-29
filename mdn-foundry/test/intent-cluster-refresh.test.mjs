import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildSeoGeoDataConnections,
  ensureSeoGeoObjectSets,
  SEO_GEO_OBJECT_SETS,
  SEO_GEO_PIPELINES,
  SEO_GEO_SEMANTIC_INDEXES,
} from '../deploy/activate-v080-seo-geo.mjs';
import {
  buildIntentCandidateCluster,
  cosineSimilarity,
  deriveEditPolicies,
  embedTextLocal,
  extractSanitizedPainThemes,
  FIELD_AUTHORITY,
  matchQueryToIntentCluster,
  mergeFanOutQueries,
  normalizeIntentQuery,
  resolveIntentClusterRefreshRow,
  sanitizeIntentSignalText,
  synthesizeIntentClusterPainSignals,
} from '../implementation.mjs';
import {
  buildGscQueryId,
  classifyBrandNavQuery,
  deriveGscQueryLocale,
  extractGscQueries,
  extractSeoGeoInputs,
  GSC_QUERIES_HEADERS,
  ingestIntentClusterTspSeries,
  normalizeGscQueryText,
  syncIntentClusterSignals,
} from '../sync/extract-seo-geo-inputs.mjs';

function parseCsvLine(line) {
  const cols = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cols.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
}

function parseCsvRows(csvText) {
  const lines = csvText.trim().split('\n');
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const values = parseCsvLine(line);
    return Object.fromEntries(headers.map((h, i) => [h, values[i] ?? '']));
  });
}

function createMockObjectsGraph({
  objectsByType = {},
  links = {},
} = {}) {
  const byType = new Map(Object.entries(objectsByType));
  return {
    async queryAll(query) {
      return [...(byType.get(query?.type) ?? [])];
    },
    async follow(ref, linkName) {
      const key = `${ref.type}:${ref.id}:${linkName}`;
      return [...(links[key] ?? [])];
    },
    async linkedTargets(refs, linkName) {
      const result = new Map();
      for (const ref of refs) {
        const key = `${ref.type}:${ref.id}:${linkName}`;
        result.set(`${ref.type}:${ref.id}`, [...(links[key] ?? [])]);
      }
      return result;
    },
  };
}

// ---------------------------------------------------------------------------
// Contract A: mdn-gsc-queries-csv extraction, deterministic IDs & fail-closed
// ---------------------------------------------------------------------------

test('Contract A: deterministic IDs, locale derivation, brand-nav classification, and 15-column mdn_gsc_queries.csv extraction', async () => {
  assert.deepEqual(GSC_QUERIES_HEADERS, [
    'id', 'query', 'normalizedQuery', 'locale', 'url', 'path', 'windowKind',
    'impressions', 'clicks', 'ctr', 'position', 'isBrandNav',
    'sourceSystem', 'sourceVersion', 'occurredAt',
  ]);
  assert.equal(GSC_QUERIES_HEADERS.length, 15);

  // Deterministic ID formula: gscq:<window>:<sha256(locale|norm_query|norm_path)[0:16]>
  const normObj = normalizeGscQueryText('  Enterprise  Ontology  VS  RAG  ');
  assert.equal(normObj.normalizedQuery, 'enterprise ontology vs rag');
  const normQ = normObj.normalizedQuery;
  const expectedHash = createHash('sha256').update('en|enterprise ontology vs rag|/guides/business-ontology-vs-rag/').digest('hex').slice(0, 16);
  assert.equal(
    buildGscQueryId('28d', 'en', normQ, '/guides/business-ontology-vs-rag/'),
    `gscq:28d:${expectedHash}`,
  );
  assert.equal(
    buildGscQueryId('7d', 'zh', '企业级业务本体 选型', '/zh/guides/ontology/'),
    buildGscQueryId('7d', 'zh', '企业级业务本体 选型', '/zh/guides/ontology/'),
  );

  // Locale derivation
  assert.equal(deriveGscQueryLocale('/zh/'), 'zh');
  assert.equal(deriveGscQueryLocale('/zh/guides/business-ontology-vs-rag/'), 'zh');
  assert.equal(deriveGscQueryLocale('/'), 'en');
  assert.equal(deriveGscQueryLocale('/guides/business-ontology-vs-rag/'), 'en');

  // isBrandNav classification
  assert.equal(classifyBrandNavQuery('mandonothing'), true);
  assert.equal(classifyBrandNavQuery('Man Do Nothing'), true);
  assert.equal(classifyBrandNavQuery('mandonothing.com'), true);
  assert.equal(classifyBrandNavQuery('mandonothing website'), true);
  assert.equal(classifyBrandNavQuery('mandonothing 官网'), true);
  assert.equal(classifyBrandNavQuery('mandonothing pricing'), false, 'Brand + pricing is commercial buyer intent, not pure nav');
  assert.equal(classifyBrandNavQuery('mandonothing vs palantir'), false, 'Comparison query is commercial intent, not pure brand nav');
  assert.equal(classifyBrandNavQuery('enterprise business ontology vs rag'), false);
  assert.equal(classifyBrandNavQuery('mdn web docs'), false, 'Bare "mdn" MUST NOT trigger false-positive brand nav');
  assert.equal(classifyBrandNavQuery('ai native software delivery transformation'), false);

  // Real Search Analytics extraction with dimensions: ['query', 'page'] for 7d + 28d
  const requests = [];
  const res = await extractGscQueries({
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    tokenResolver: () => ({ ok: true, token: 'GSC_QUERY_SECRET', source: 'env' }),
    now: new Date('2026-12-14T01:10:00Z'),
    fetcher: async (url, init) => {
      assert.ok(String(url).includes('/searchAnalytics/query'));
      const body = JSON.parse(init.body);
      requests.push(body);
      assert.deepEqual(body.dimensions, ['query', 'page']);
      assert.equal(body.startRow ?? 0, 0);
      const is7d = body.startDate === '2026-12-05';
      if (is7d) {
        return Response.json({
          rows: [
            // Variant URLs (trailing slash) MUST aggregate onto canonical path with weighted position & recomputed ctr
            { keys: ['Enterprise  Ontology  vs RAG', 'https://www.mandonothing.com/guides/business-ontology-vs-rag'], impressions: 10, clicks: 2, ctr: 2 / 10, position: 4.0 },
            { keys: ['enterprise ontology vs rag', 'https://www.mandonothing.com/guides/business-ontology-vs-rag/'], impressions: 20, clicks: 4, ctr: 4 / 20, position: 7.0 },
            { keys: ['mandonothing', 'https://www.mandonothing.com/'], impressions: 15, clicks: 10, ctr: 10 / 15, position: 1.2 },
          ],
        });
      }
      return Response.json({
        rows: [
          { keys: ['enterprise ontology vs rag', 'https://www.mandonothing.com/guides/business-ontology-vs-rag/'], impressions: 80, clicks: 12, ctr: 12 / 80, position: 5.5 },
          { keys: ['企业级 业务本体 与 rag 区别', 'https://www.mandonothing.com/zh/guides/business-ontology-vs-rag/'], impressions: 18, clicks: 3, ctr: 3 / 18, position: 6.2 },
          // Leaked /hyperframes/ path MUST remain in CSV so native Foundry Quarantine catches it!
          { keys: ['leaked hyperframes demo', 'https://www.mandonothing.com/hyperframes/enterprise-ontology/'], impressions: 9, clicks: 0, ctr: 0 / 9, position: 19.0 },
        ],
      });
    },
  });

  assert.equal(res.status, 'measured');
  assert.equal(res.incompletePagination, false);
  assert.equal(requests.length, 2, 'MUST query both 7d and 28d windows');
  assert.equal(res.stats.rows7d, 2);
  assert.equal(res.stats.rows28d, 3);
  assert.equal(res.rows.length, 5);
  assert.equal(res.stats.brandNavRows, 1);
  assert.equal(res.stats.hyperframesLeakRows, 1);

  const agg7d = res.rows.find((r) => r.windowKind === '7d' && r.normalizedQuery === 'enterprise ontology vs rag');
  assert.ok(agg7d);
  assert.equal(agg7d.impressions, 30);
  assert.equal(agg7d.clicks, 6);
  assert.equal(agg7d.ctr, 0.2);
  assert.equal(agg7d.position, 6, 'Weighted avg position (10*4 + 20*7) / 30 = 6');
  assert.equal(agg7d.locale, 'en');
  assert.equal(agg7d.path, '/guides/business-ontology-vs-rag/');
  assert.equal(agg7d.url, 'https://www.mandonothing.com/guides/business-ontology-vs-rag/');
  assert.equal(agg7d.isBrandNav, false);
  assert.equal(agg7d.sourceSystem, 'pipe-mdn-gsc-queries');

  const zhRow = res.rows.find((r) => r.locale === 'zh');
  assert.ok(zhRow);
  assert.equal(zhRow.windowKind, '28d');
  assert.equal(zhRow.path, '/zh/guides/business-ontology-vs-rag/');

  const brandRow = res.rows.find((r) => r.isBrandNav === true);
  assert.ok(brandRow);
  assert.equal(brandRow.normalizedQuery, 'mandonothing');

  const hyperRow = res.rows.find((r) => r.path.startsWith('/hyperframes/'));
  assert.ok(hyperRow, 'Leaked /hyperframes/* row MUST pass to CSV for native Foundry Quarantine');
});

// GSC 写入页面快照前必须先读到真实结构的 WebPage 登记表。
function registryRows(type) {
  return type === 'WebPage' ? [fixtureObject('WebPage', 'page-en-ontology', {
    url: 'https://www.mandonothing.com/ontology/', path: '/ontology/', locale: 'en', pageRole: 'decision_guide',
  })] : [];
}

test('Contract A: fail-closed on GSC API failure/auth error/pagination overflow preserves prior CSV with zero fake 0s & triggers no pipeline', async (t) => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'mdn-gsc-queries-failclosed-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const outDir = join(tmpDir, 'inputs');
  const statusFile = join(tmpDir, 'status.json');
  const secretTok = 'GSC_SUPER_SECRET_TOKEN_XYZ';

  let gscQueryFail500 = false;
  let gscQueryOverflow = false;
  let gscQueryClicks = 5;
  let override = {};
  let unconfirmedBranch;
  let build = { indexTxIds: ['tx-1'] };
  const clusterPoints = [];
  const existing = fixtureObject('BuyerIntentCluster', 'existing', {
    locale: 'en', fanOutQueries: ['enterprise business ontology'], confirmationState: 'confirmed',
  });
  const objects = createMockObjectsGraph({ objectsByType: { BuyerIntentCluster: [existing] } });
  const triggeredPipelines = [];

  const gw = createServer(async (req, res) => {
    res.setHeader('Connection', 'close');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.url === '/ontology/services/get_pipeline_build') return res.end(JSON.stringify(build));
    if (req.url === '/ontology/services/index_status') {
      if (body.id === unconfirmedBranch) return res.writeHead(404).end();
      return res.end(JSON.stringify({ state: 'applied' }));
    }
    if (req.url === '/ontology/functions' && (unconfirmedBranch === 'signal' || build.emittedRows === 0)) {
      return res.end(JSON.stringify({ sourceRows: [{ id: 'signal-row' }] }));
    }
    if (req.url === '/ontology/services/submit_stream_batch') return res.end(JSON.stringify({ id: 'signal' }));
    if (req.url === '/ontology/query' && body.query.type === 'BuyerIntentCluster' && override.impressions === 0) {
      const row = await resolveIntentClusterRefreshRow({ ...zeroObservation, query: 'enterprise business ontology', ...override }, { objects });
      return res.end(JSON.stringify({ items: [{ ref: existing.ref, properties: {
        ...row, gscImpressions28d: row.cluster_gsc_impressions_28d, gscClicks28d: row.cluster_gsc_clicks_28d,
      } }] }));
    }
    if (req.url === '/ontology/query') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items: registryRows(body.query.type) }));
      return;
    }
    if (req.url === '/ontology/services/ingest_time_series') {
      if (body.seriesId.includes('cluster_gsc')) clusterPoints.push(body.points[0].value);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, written: 1 }));
      return;
    }
    if (req.url === '/ontology/services/list_pipelines') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        items: [
          { id: '11111111-1111-4111-8111-111111111101', name: 'pipe-mdn-gsc-sync', version: '1.0.0', definition: { inputs: [{ alias: 'gsc', connectionName: 'mdn-gsc-sync-csv' }] } },
          { id: '11111111-1111-4111-8111-111111111102', name: 'pipe-mdn-intent-cluster-refresh', version: '1.0.0', definition: { inputs: [{ alias: 'gscQueries', connectionName: 'mdn-gsc-queries-csv' }] } },
        ],
      }));
      return;
    }
    if (req.url === '/ontology/services/capture_input_snapshot') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: '22222222-2222-4222-8222-222222222201' }));
      return;
    }
    if (req.url === '/ontology/services/run_pipeline') {
      triggeredPipelines.push(body.pipelineId);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: '33333333-3333-4333-8333-333333333301', pipelineId: body.pipelineId, state: 'succeeded' }));
      return;
    }
    res.writeHead(404).end();
  });
  gw.listen(0, '127.0.0.1');
  await once(gw, 'listening');
  t.after(() => new Promise((r) => gw.close(r)));
  const gatewayUrl = `http://127.0.0.1:${gw.address().port}`;

  const fetcher = async (url, init) => {
    const s = String(url);
    if (s.startsWith(gatewayUrl)) return fetch(url, init);
    if (s.includes('/searchAnalytics/query')) {
      const body = JSON.parse(init.body);
      if (Array.isArray(body.dimensions) && body.dimensions.includes('query')) {
        if (gscQueryFail500) {
          return new Response(JSON.stringify({ error: { message: `GSC 500 with ${secretTok}` } }), { status: 500 });
        }
        if (gscQueryOverflow) {
          // Return full page of 2 rows when rowLimit is 2 so maxPages=1 triggers pagination fail-closed
          return Response.json({
            rows: [
              { keys: ['q1', 'https://www.mandonothing.com/ontology/'], impressions: 5, clicks: 1, ctr: 1 / 5, position: 4 },
              { keys: ['q2', 'https://www.mandonothing.com/ontology/'], impressions: 6, clicks: 1, ctr: 1 / 6, position: 5 },
            ],
          });
        }
        return Response.json({
          rows: [
            { keys: ['enterprise business ontology', 'https://www.mandonothing.com/ontology/'], impressions: 25, clicks: gscQueryClicks, ctr: gscQueryClicks / 25, position: 4.5, ...override },
          ],
        });
      }
      return Response.json({ rows: [{ keys: ['https://www.mandonothing.com/ontology/'], impressions: 25, clicks: gscQueryClicks, ctr: gscQueryClicks / 25, position: 4.5 }] });
    }
    return Response.json({
      inspectionResult: { indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-13T08:00:00Z' } },
    });
  };

  const baseOpts = {
    outputDir: outDir,
    statusFile,
    gatewayUrl,
    token: 'operator-secret',
    skipCrawl: true,
    skipFunnel: true,
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: secretTok, source: 'env' }),
    fetcher,
  };

  // 1. Healthy run writes 15-column mdn_gsc_queries.csv & triggers pipe-mdn-intent-cluster-refresh
  const t0 = new Date('2026-12-14T01:10:00Z');
  const r1 = await extractSeoGeoInputs({ ...baseOpts, now: t0 });
  assert.equal(r1.status, 'ok');
  assert.equal(r1.gscQueries.status, 'measured');
  assert.equal(r1.csvChanges.gscQueries.changed, true);
  const queriesPath = join(outDir, 'mdn_gsc_queries.csv');
  assert.ok(existsSync(queriesPath));
  const csv1 = readFileSync(queriesPath, 'utf8');
  const parsed1 = parseCsvRows(csv1);
  assert.equal(parsed1.length, 2, '7d + 28d rows');
  assert.deepEqual(Object.keys(parsed1[0]), GSC_QUERIES_HEADERS);
  assert.ok(triggeredPipelines.includes('11111111-1111-4111-8111-111111111102'));

  // 2. Unchanged snapshot (+60s advancing clock) -> no_change, mtime preserved, 0 pipeline triggers
  const pinned = new Date('2025-06-06T00:00:00.000Z');
  utimesSync(queriesPath, pinned, pinned);
  triggeredPipelines.length = 0;
  const r2 = await extractSeoGeoInputs({ ...baseOpts, now: new Date(t0.getTime() + 60_000) });
  assert.equal(r2.csvChanges.gscQueries.changed, false);
  assert.equal(r2.pipelineTrigger.status, 'no_change');
  assert.equal(triggeredPipelines.length, 0);
  assert.equal(statSync(queriesPath).mtimeMs, pinned.getTime());

  // 无效原始观测使整个查询批次失败。此前的 CSV 和现有簇均保持不变。
  for (override of [{ impressions: null, clicks: null, ctr: null }, { clicks: null }, { ctr: undefined },
    { impressions: '' }, { clicks: false }, { position: 0.5 }, { clicks: -1 }, { ctr: 1.1 }, { ctr: NaN }, { ctr: '0' }]) {
    const bad = await extractSeoGeoInputs({ ...baseOpts, now: t0 });
    assert.equal(bad.gscQueries.status, 'api_error');
    assert.equal(bad.clusterTspIngest.pointsIngested, 0);
    assert.equal(readFileSync(queriesPath, 'utf8'), csv1);
    assert.equal(statSync(queriesPath).mtimeMs, pinned.getTime());
    assert.deepEqual(triggeredPipelines, []);
    assert.deepEqual(clusterPoints, []);
    await assert.rejects(resolveIntentClusterRefreshRow({
      ...zeroObservation, query: 'enterprise business ontology', ...override,
    }, { objects }), /Invalid GSC/);
  }
  override = {};

  // 3. GSC Search Analytics HTTP 500 -> fail-closed: preserves prior CSV byte-for-byte, zero fake 0s, scrubs secret, no pipeline trigger!
  gscQueryFail500 = true;
  triggeredPipelines.length = 0;
  const r500 = await extractSeoGeoInputs({ ...baseOpts, now: new Date(t0.getTime() + 120_000) });
  assert.equal(r500.status, 'ok_with_warnings');
  assert.equal(r500.gscQueries.status, 'api_error');
  assert.equal(r500.csvChanges.gscQueries.changed, false);
  assert.equal(r500.csvChanges.gscQueries.preserved, true);
  assert.equal(readFileSync(queriesPath, 'utf8'), csv1, 'Prior valid CSV MUST be preserved untouched on GSC API error');
  assert.equal(statSync(queriesPath).mtimeMs, pinned.getTime());
  assert.ok(!triggeredPipelines.includes('11111111-1111-4111-8111-111111111102'));
  assert.ok(!JSON.stringify(r500).includes(secretTok), 'GSC secret token MUST be scrubbed from error telemetry');
  assert.ok(!readFileSync(statusFile, 'utf8').includes(secretTok));
  gscQueryFail500 = false;

  // 4. Pagination cap overflow -> fail-closed via extractGscQueries directly
  gscQueryOverflow = true;
  const overflowRes = await extractGscQueries({
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    tokenResolver: () => ({ ok: true, token: secretTok, source: 'env' }),
    rowLimit: 2,
    maxPages: 1,
    fetcher,
    now: t0,
  });
  assert.equal(overflowRes.status, 'api_error');
  assert.equal(overflowRes.incompletePagination, true);
  assert.deepEqual(overflowRes.rows, []);
  assert.match(overflowRes.warning, /pagination truncated/i);
  gscQueryOverflow = false;

  // 5. Real metric delta -> atomically updates mdn_gsc_queries.csv and triggers pipe-mdn-intent-cluster-refresh
  gscQueryClicks = 9;
  triggeredPipelines.length = 0;
  const rChanged = await extractSeoGeoInputs({ ...baseOpts, now: new Date(t0.getTime() + 180_000) });
  assert.equal(rChanged.status, 'ok', `Unexpected status on rChanged: ${JSON.stringify(rChanged)}`);
  assert.equal(rChanged.csvChanges.gscQueries.changed, true);
  assert.ok(triggeredPipelines.includes('11111111-1111-4111-8111-111111111102'));

  override = { impressions: 0, clicks: 0, ctr: 0, position: 2, sourceVersion: parsed1[0].sourceVersion };
  const zero = await extractSeoGeoInputs({ ...baseOpts, now: t0 });
  assert.equal(zero.gscQueries.status, 'measured');
  assert.equal(zero.clusterTspIngest.status, 'ok', JSON.stringify(zero.clusterTspIngest));
  assert.deepEqual(clusterPoints, [0, 0]);
  for (unconfirmedBranch of ['tx-1', 'signal']) {
    override = { impressions: unconfirmedBranch === 'tx-1' ? 1 : 2 };
    const receipt = await extractSeoGeoInputs({ ...baseOpts, now: t0 });
    assert.equal(receipt.status, 'ok_with_warnings');
    const index = unconfirmedBranch === 'signal' ? receipt.intentSignalSync : receipt.clusterTspIngest;
    assert.equal(index.status, 'unconfirmed');
    assert.equal(index.txId, unconfirmedBranch);
    assert.ok(index.warning);
    assert.deepEqual(clusterPoints, [0, 0]);
  }

  unconfirmedBranch = undefined;
  for (const emittedRows of [0, 1]) {
    build = { state: 'succeeded', emittedRows, indexTxIds: [] };
    override = { impressions: 10 + emittedRows };
    const receipt = await extractSeoGeoInputs({ ...baseOpts, now: t0 });
    assert.equal(receipt.status, emittedRows ? 'ok_with_warnings' : 'ok');
    assert.equal(receipt.clusterTspIngest.status, emittedRows ? 'unconfirmed' : 'no_points');
    assert.equal(receipt.intentSignalSync.status, emittedRows ? 'skipped' : 'ok');
    assert.equal(receipt.intentSignalSync.sourceRowsSubmitted, emittedRows ? 0 : 1);
    assert.deepEqual(clusterPoints, [0, 0]);
  }
});

// ---------------------------------------------------------------------------
// Contract B: 3-tier deterministic merge, Field Authority, candidate & PII guards
// ---------------------------------------------------------------------------

test('Contract B: 3-tier deterministic merge (exact fanOut -> PrimaryPage path -> same-locale semantic >=0.86), multi-window accumulation & Field Authority', async () => {
  const cluster1 = {
    ref: { type: 'BuyerIntentCluster', id: 'intent-en-01' },
    properties: {
      id: 'intent-en-01',
      clusterCode: 'B01',
      name: 'Business Ontology vs RAG',
      buyerQuestion: 'How does an enterprise business ontology differ from RAG for AI decision systems?',
      locale: 'en',
      intentType: 'architecture_governance',
      priority: 'P1',
      fanOutQueries: ['enterprise business ontology vs rag', 'business ontology vs vector rag'],
      evidenceOrigin: 'crm_opportunity',
      searchVolumeStatus: 'unmeasured',
      dataScope: 'company_internal',
      confirmationState: 'confirmed',
    },
  };
  const cluster2 = {
    ref: { type: 'BuyerIntentCluster', id: 'intent-en-02' },
    properties: {
      id: 'intent-en-02',
      clusterCode: 'B02',
      name: 'AI-Native Delivery Transformation',
      buyerQuestion: 'How do software teams run an AI-native delivery transformation with SDD and TDD governance?',
      locale: 'en',
      intentType: 'system_workflow',
      priority: 'P1',
      fanOutQueries: ['ai native software delivery transformation', 'sdd tdd engineering governance'],
      evidenceOrigin: 'buyer_interview',
      searchVolumeStatus: 'unmeasured',
      dataScope: 'company_internal',
      confirmationState: 'confirmed',
    },
  };
  const clusterZh = {
    ref: { type: 'BuyerIntentCluster', id: 'intent-zh-01' },
    properties: {
      id: 'intent-zh-01',
      clusterCode: 'Z01',
      name: '企业级研发组织 AI 转型',
      buyerQuestion: '软件企业如何推进 AI 原生研发组织改造与可控交付治理？',
      locale: 'zh',
      intentType: 'system_workflow',
      priority: 'P1',
      fanOutQueries: ['ai原生研发组织改造', '企业软件ai交付治理'],
      evidenceOrigin: 'crm_opportunity',
      searchVolumeStatus: 'unmeasured',
      dataScope: 'company_internal',
      confirmationState: 'confirmed',
    },
  };
  const pageOnt = {
    ref: { type: 'WebPage', id: 'page-en-ont-vs-rag' },
    properties: { id: 'page-en-ont-vs-rag', path: '/guides/business-ontology-vs-rag/', pageRole: 'decision_guide', locale: 'en' },
  };
  const pageDelivery = {
    ref: { type: 'WebPage', id: 'page-en-delivery' },
    properties: { id: 'page-en-delivery', path: '/services/ai-native-delivery/', pageRole: 'p1_commercial', locale: 'en' },
  };
  const geoRunMeasured = {
    ref: { type: 'GeoCitationRun', id: 'georun-m1' },
    properties: {
      id: 'georun-m1',
      platform: 'chatgpt_search',
      measurementStatus: 'measured',
      brandMentioned: false,
      citedUrls: [],
      competitorsMentioned: ['Palantir'],
      recordedAt: '2026-12-12T10:00:00Z',
    },
  };
  const geoRunUnmeasured = {
    ref: { type: 'GeoCitationRun', id: 'georun-u1' },
    properties: {
      id: 'georun-u1',
      platform: 'perplexity',
      measurementStatus: 'unmeasured_auth_blocked',
      recordedAt: '2026-12-13T10:00:00Z',
    },
  };

  const graph = createMockObjectsGraph({
    objectsByType: {
      BuyerIntentCluster: [cluster1, cluster2, clusterZh],
      WebPage: [pageOnt, pageDelivery],
      GeoCitationRun: [geoRunMeasured, geoRunUnmeasured],
      Opportunity: [],
      CommunicationIntake: [],
      Organization: [],
      Person: [],
      Project: [],
    },
    links: {
      'BuyerIntentCluster:intent-en-01:primaryPage': [pageOnt],
      'BuyerIntentCluster:intent-en-02:primaryPage': [pageDelivery],
      'GeoCitationRun:georun-m1:cluster': [cluster1],
      'GeoCitationRun:georun-u1:cluster': [cluster1],
    },
  });

  // Tier 1: exact fanOut match on 7d then 28d -> merges metrics monotonically & preserves Action-owned fields
  const r7 = await resolveIntentClusterRefreshRow({
    query: 'Enterprise Business Ontology vs RAG',
    normalizedQuery: 'enterprise business ontology vs rag',
    locale: 'en',
    path: '/other-landing/',
    windowKind: '7d',
    impressions: 12,
    clicks: 2,
    ctr: 0.1667,
    position: 4.5,
    sourceVersion: 'gsc-queries:2026-12-14',
    occurredAt: '2026-12-14T01:10:00Z',
  }, { objects: graph });
  assert.equal(r7.id, 'intent-en-01');
  assert.equal(r7.clusterEligible, true);
  assert.equal(r7._mergeSeq, 1);
  assert.equal(r7.searchVolumeStatus, 'measured');
  assert.equal(r7.clusterCode, 'B01');
  assert.equal(r7.priority, 'P1');
  assert.equal(r7.intentType, 'architecture_governance');
  assert.equal(r7.buyerQuestion, cluster1.properties.buyerQuestion, 'buyerQuestion MUST NEVER be mutated on existing confirmed cluster');
  assert.equal(r7.confirmationState, 'confirmed', 'confirmed state MUST NEVER be downgraded');
  assert.ok(r7.latestGeoCitationGapSummary.includes('chatgpt_search') && r7.latestGeoCitationGapSummary.includes('brand_missing'));
  assert.ok(!r7.latestGeoCitationGapSummary.includes('perplexity'), 'Unmeasured GeoCitationRun MUST be ignored');

  // Tier 2: path reverse-lookup via BuyerIntentClusterPrimaryPage (different query landing on cluster1 primaryPage)
  const r28 = await resolveIntentClusterRefreshRow({
    query: 'enterprise knowledge graph operational layer',
    normalizedQuery: 'enterprise knowledge graph operational layer',
    locale: 'en',
    path: '/guides/business-ontology-vs-rag/',
    windowKind: '28d',
    impressions: 38,
    clicks: 6,
    ctr: 0.1579,
    position: 5.2,
    sourceVersion: 'gsc-queries:2026-12-14',
    occurredAt: '2026-12-14T01:10:00Z',
  }, { objects: graph });
  assert.equal(r28.id, 'intent-en-01');
  assert.equal(r28._mergeSeq, 2);
  assert.ok(r28.fanOutQueries.includes('enterprise knowledge graph operational layer'), 'New query MUST append to fanOutQueries');
  assert.ok(r28.fanOutQueries.includes('enterprise business ontology vs rag'), 'Existing fanOutQueries MUST be preserved');
  const summary = JSON.parse(r28.gscMetricsSummary);
  assert.equal(summary.window7d.impressions, 12);
  assert.equal(summary.window28d.impressions, 38);
  assert.deepEqual(summary.matchTiers, ['exact_fanout', 'primary_page_path']);
  assert.equal(r28.cluster_gsc_impressions_7d.seriesId, 'intent-en-01:cluster_gsc_impressions_7d');
  assert.equal(r28.cluster_gsc_impressions_28d.seriesId, 'intent-en-01:cluster_gsc_impressions_28d');

  // Tier 3: same-locale semantic similarity >= 0.86 single merge (no primary page match)
  const nearSyn = 'ai native software delivery transformation framework';
  const sim = cosineSimilarity(
    embedTextLocal({ text: normalizeIntentQuery(nearSyn) }),
    embedTextLocal({ text: normalizeIntentQuery('ai native software delivery transformation') }),
  );
  assert.ok(sim >= 0.86, `Expected near-synonym similarity >= 0.86, got ${sim}`);
  const rSem = await resolveIntentClusterRefreshRow({
    query: nearSyn,
    normalizedQuery: nearSyn,
    locale: 'en',
    path: '/blog/new-post/',
    windowKind: '28d',
    impressions: 9,
    clicks: 1,
    ctr: 0.1111,
    position: 7.0,
    sourceVersion: 'gsc-queries:2026-12-14',
    occurredAt: '2026-12-14T01:10:00Z',
  }, { objects: graph });
  assert.equal(rSem.id, 'intent-en-02');
  assert.equal(rSem.buyerQuestion, cluster2.properties.buyerQuestion);
  assert.ok(rSem.fanOutQueries.includes(nearSyn));

  // Unmatched high-signal query (28d impressions >= 3, split across 7d + two 28d pages: 2 + 2 = 4 >= 3)
  const lowFirst = await resolveIntentClusterRefreshRow({
    query: 'foundry style agent os pricing model',
    normalizedQuery: 'foundry style agent os pricing model',
    locale: 'en',
    path: '/pricing/',
    windowKind: '28d',
    impressions: 2,
    clicks: 0,
    ctr: 0,
    position: 11.0,
    sourceVersion: 'gsc-queries:2026-12-14',
    occurredAt: '2026-12-14T01:10:00Z',
  }, { objects: graph });
  assert.equal(lowFirst.clusterEligible, false, '28d impressions 2 < 3 MUST NOT emit candidate yet');

  const highSecond = await resolveIntentClusterRefreshRow({
    query: 'foundry style agent os pricing model',
    normalizedQuery: 'foundry style agent os pricing model',
    locale: 'en',
    path: '/pilot/',
    windowKind: '28d',
    impressions: 2,
    clicks: 1,
    ctr: 0.5,
    position: 8.0,
    sourceVersion: 'gsc-queries:2026-12-14',
    occurredAt: '2026-12-14T01:10:00Z',
  }, { objects: graph });
  assert.equal(highSecond.clusterEligible, true, 'Cumulative 28d impressions 4 >= 3 MUST emit provisional candidate');
  assert.match(highSecond.id, /^intent-cand-en-[0-9a-f]{8}$/);
  assert.equal(highSecond.confirmationState, 'provisional');
  assert.equal(highSecond.priority, 'backlog');
  assert.equal(highSecond.searchVolumeStatus, 'measured');
  assert.equal(highSecond.dataScope, 'company_internal');
  assert.equal(JSON.parse(highSecond.gscMetricsSummary).window28d.impressions, 4);

  // Unmatched low-signal query (28d impressions = 1) -> dropped
  const dropped = await resolveIntentClusterRefreshRow({
    query: 'random one off search phrase',
    normalizedQuery: 'random one off search phrase',
    locale: 'en',
    path: '/',
    windowKind: '28d',
    impressions: 1,
    clicks: 0,
    ctr: 0,
    position: 42.0,
    sourceVersion: 'gsc-queries:2026-12-14',
    occurredAt: '2026-12-14T01:10:00Z',
  }, { objects: graph });
  assert.equal(dropped.clusterEligible, false);

  // Cross-locale guard: zh query MUST NOT merge into en cluster
  const zhCand = await resolveIntentClusterRefreshRow({
    query: 'agent os 审批流 合规审计 架构',
    normalizedQuery: 'agent os 审批流 合规审计 架构',
    locale: 'zh',
    path: '/zh/guides/agent-os/',
    windowKind: '28d',
    impressions: 7,
    clicks: 1,
    ctr: 0.1429,
    position: 9.0,
    sourceVersion: 'gsc-queries:2026-12-14',
    occurredAt: '2026-12-14T01:10:00Z',
  }, { objects: graph });
  assert.equal(zhCand.clusterEligible, true);
  assert.match(zhCand.id, /^intent-cand-zh-[0-9a-f]{8}$/);
  assert.equal(zhCand.locale, 'zh');
  assert.equal(zhCand.confirmationState, 'provisional');
});

test('Contract B: SynthesizeIntentClusterPainSignals enforces zero PII/confidential/noise leakage and never fabricates 0 search volume', async () => {
  const clientOrg = {
    ref: { type: 'Organization', id: 'org-acme-secret' },
    properties: { id: 'org-acme-secret', name: 'Acme Fintech Holdings', legalName: 'Acme Fintech Ltd', aliases: ['AcmeFin'], orgRole: 'customer' },
  };
  const contactPerson = {
    ref: { type: 'Person', id: 'person-alice' },
    properties: { id: 'person-alice', name: 'Alice Zhang' },
  };
  const confidentialProject = {
    ref: { type: 'Project', id: 'proj-secret-client' },
    properties: { id: 'proj-secret-client', name: 'Secret Project', dataScope: 'client_confidential' },
  };
  const activeSafeOpp = {
    ref: { type: 'Opportunity', id: 'opp-safe-1' },
    properties: { id: 'opp-safe-1', stage: 'qualified', confirmationState: 'confirmed' },
  };
  const activeSecretOpp = {
    ref: { type: 'Opportunity', id: 'opp-secret-1' },
    properties: { id: 'opp-secret-1', stage: 'negotiation', confirmationState: 'confirmed' },
  };

  // Two valid non-confidential CRM signals about "governance approval workflow audit" (containing client name & PII that MUST be redacted!)
  const safeEvidence = {
    ref: { type: 'Evidence', id: 'ev-min-safe-1' },
    properties: {
      id: 'ev-min-safe-1',
      kind: 'meeting_minutes',
      sourceSystem: 'feishu_minutes',
      notes: 'Alice Zhang at Acme Fintech Holdings (alice@example.com, +86 13800138000) asked about enterprise agent approval workflow governance audit trail',
      occurredAt: '2026-12-12T08:00:00Z',
    },
  };
  const safeIntake = {
    ref: { type: 'CommunicationIntake', id: 'ci-safe-1' },
    properties: {
      id: 'ci-safe-1',
      triageState: 'signal_submitted',
      sourceSystem: 'feishu_im',
      dataScope: 'company_internal',
      topicSummary: 'AcmeFin team needs enterprise agent approval workflow governance audit trail for production deployments',
      occurredAt: '2026-12-13T08:00:00Z',
    },
  };

  // Disallowed signals that MUST NEVER enter pain themes!
  const jobLeadEvidence = {
    ref: { type: 'Evidence', id: 'ev-job-1' },
    properties: { id: 'ev-job-1', kind: 'outreach_activity', sourceSystem: 'social_job_leads', notes: 'hiring react frontend developer job posting urgent' },
  };
  const secretOppEvidence = {
    ref: { type: 'Evidence', id: 'ev-secret-opp-1' },
    properties: { id: 'ev-secret-opp-1', kind: 'meeting_minutes', sourceSystem: 'feishu_minutes', notes: 'TOP_SECRET_CONFIDENTIAL_TOKEN_ALPHA proprietary pricing formula' },
  };
  const noiseIntake = {
    ref: { type: 'CommunicationIntake', id: 'ci-noise-1' },
    properties: { id: 'ci-noise-1', triageState: 'archived_noise', sourceSystem: 'gmail', dataScope: 'company_internal', topicSummary: 'NOISE_SPAM_NEWSLETTER_TOKEN unsubscribe promo' },
  };
  const confidentialIntake = {
    ref: { type: 'CommunicationIntake', id: 'ci-conf-1' },
    properties: { id: 'ci-conf-1', triageState: 'decision_escalated', sourceSystem: 'feishu_im', dataScope: 'client_confidential', topicSummary: 'CONFIDENTIAL_NDA_SECRET_BETA board litigation' },
  };
  const confidentialIntake2 = {
    ref: { type: 'CommunicationIntake', id: 'ci-conf-2' },
    properties: { id: 'ci-conf-2', triageState: 'signal_submitted', sourceSystem: 'feishu_im', dataScope: 'client_confidential', topicSummary: 'CONFIDENTIAL_NDA_SECRET_BETA board litigation review' },
  };
  const secretEvidenceFromIntake = {
    ref: { type: 'Evidence', id: 'ev-from-conf-intake' },
    properties: { id: 'ev-from-conf-intake', kind: 'confirmed_scope', sourceSystem: 'feishu_im', notes: 'SECRET_EMITTED_FROM_CONFIDENTIAL_INTAKE_GAMMA' },
  };

  const graph = createMockObjectsGraph({
    objectsByType: {
      BuyerIntentCluster: [],
      WebPage: [],
      GeoCitationRun: [],
      Opportunity: [activeSafeOpp, activeSecretOpp],
      CommunicationIntake: [safeIntake, noiseIntake, confidentialIntake, confidentialIntake2],
      Organization: [clientOrg],
      Person: [contactPerson],
      Project: [confidentialProject],
    },
    links: {
      'Project:proj-secret-client:originOpportunity': [activeSecretOpp],
      'Opportunity:opp-safe-1:evidences': [safeEvidence, jobLeadEvidence, secretEvidenceFromIntake],
      'Opportunity:opp-secret-1:evidences': [secretOppEvidence],
      'Evidence:ev-from-conf-intake:sourceIntake': [confidentialIntake],
    },
  });

  const synth = await synthesizeIntentClusterPainSignals(
    { minPainFrequency: 2, referenceTime: '2026-12-14T01:15:00Z' },
    { objects: graph },
  );

  assert.equal(synth.scannedPainSignals, 2, 'ONLY the 2 sanitized non-confidential non-noise non-job-leads signals should enter');
  assert.equal(synth.provisionalCandidates.length, 1);
  const cand = synth.provisionalCandidates[0];
  assert.match(cand.id, /^intent-cand-en-[0-9a-f]{8}$/);
  assert.equal(cand.confirmationState, 'provisional');
  assert.equal(cand.searchVolumeStatus, 'unmeasured', 'CRM-only candidate MUST keep searchVolumeStatus=unmeasured (never fake 0)');
  const candSourceRow = synth.sourceRows.find((r) => r.id === cand.id);
  assert.ok(candSourceRow);
  assert.equal(candSourceRow.priority, 'backlog');
  assert.equal(candSourceRow.evidenceOrigin, 'crm_opportunity');
  assert.equal(candSourceRow.searchVolumeStatus, 'unmeasured');
  assert.equal(candSourceRow.gscMetricsSummary, undefined, 'CRM-only candidate MUST NOT fabricate 0 GSC metrics');
  assert.equal(candSourceRow.dataScope, 'company_internal');

  // Strict zero PII / zero client real name / zero confidential text leakage audit
  const serialized = JSON.stringify(synth);
  for (const forbidden of [
    'Acme Fintech Holdings',
    'AcmeFin',
    'Alice Zhang',
    'alice@example.com',
    '13800138000',
    'TOP_SECRET_CONFIDENTIAL_TOKEN_ALPHA',
    'NOISE_SPAM_NEWSLETTER_TOKEN',
    'CONFIDENTIAL_NDA_SECRET_BETA',
    'SECRET_EMITTED_FROM_CONFIDENTIAL_INTAKE_GAMMA',
    'hiring react frontend developer',
  ]) {
    assert.ok(!serialized.includes(forbidden), `Forbidden PII/confidential/noise string leaked: ${forbidden}`);
  }
});

test('Contract B & C: pipeline spec, ConfirmedBuyerPainSignals Object Set idempotency, Field Authority & Semantic Auto-Index preservation', async () => {
  // 1. DataConnection & Pipeline registration specs
  const conns = buildSeoGeoDataConnections('/tmp/inputs');
  const gscQueriesConn = conns.find((c) => c.name === 'mdn-gsc-queries-csv');
  assert.ok(gscQueriesConn);
  assert.equal(gscQueriesConn.datasource, 'BuyerIntentClusterRefreshSource');
  assert.equal(gscQueriesConn.config.path, '/tmp/inputs/mdn_gsc_queries.csv');

  const pipe = SEO_GEO_PIPELINES.find((p) => p.name === 'pipe-mdn-intent-cluster-refresh');
  assert.ok(pipe);
  assert.equal(pipe.targetDatasource, 'BuyerIntentClusterRefreshSource');
  assert.equal(pipe.definition.fullSyncBehavior, 'upsert');
  assert.ok(pipe.definition.steps.some((s) => s.id === 'quarantine_hyperframes_path' && s.onFalse === 'quarantine'));
  assert.ok(pipe.definition.steps.some((s) => s.id === 'drop_brand_nav_queries' && s.onFalse === 'drop'));
  assert.ok(pipe.definition.steps.some((s) => s.id === 'resolve_intent_cluster' && s.functionName === 'ResolveIntentClusterRefreshRow'));
  assert.ok(pipe.definition.steps.some((s) => s.id === 'dedup_intent_cluster_id' && s.orderBy?.field === '_mergeSeq'));
  assert.ok(pipe.definition.expectations.some((e) => e.name === 'cluster_no_hyperframes_leak'));

  // 2. ConfirmedBuyerPainSignals dynamic Object Set + idempotent second ensureSeoGeoObjectSets call
  const painSetSpec = SEO_GEO_OBJECT_SETS.find((s) => s.name === 'ConfirmedBuyerPainSignals');
  assert.ok(painSetSpec);
  assert.equal(painSetSpec.mode, 'dynamic');
  assert.equal(painSetSpec.set.op, 'union');

  // Simulate Foundry adding `where: {}` on every nested query node when storing the set
  function addDefaultWhere(node) {
    if (!node || typeof node !== 'object') return node;
    if (node.op === 'query') return { ...node, query: { where: {}, ...node.query } };
    if (node.op === 'union' || node.op === 'intersection') return { ...node, sets: node.sets.map(addDefaultWhere) };
    if (node.op === 'difference') return { ...node, left: addDefaultWhere(node.left), right: addDefaultWhere(node.right) };
    if (node.op === 'traverse') return { ...node, set: addDefaultWhere(node.set) };
    return node;
  }

  const storedSets = [];
  let seq = 0;
  const mockSvc = async (op, body) => {
    if (op === 'list_sets') return { items: storedSets };
    if (op === 'save_set') {
      seq += 1;
      const saved = { id: `set-${seq}`, name: body.name, mode: body.mode, revision: 1, set: addDefaultWhere(body.set) };
      storedSets.push(saved);
      return saved;
    }
    if (op === 'evaluate_set') return { total: 0, items: [] };
    throw new Error(`Unexpected op: ${op}`);
  };
  const firstRun = await ensureSeoGeoObjectSets(mockSvc);
  assert.ok(firstRun.every((r) => r.action === 'created'));
  assert.ok(firstRun.some((r) => r.name === 'ConfirmedBuyerPainSignals'));

  const secondRun = await ensureSeoGeoObjectSets(mockSvc);
  assert.ok(secondRun.every((r) => r.action === 'unchanged'), 'Nested ConfirmedBuyerPainSignals Object Set MUST be idempotent on 2nd run');

  // 3. Field Authority + Semantic Auto-Index preservation (Contract C)
  const policies = deriveEditPolicies();
  const bicPolicy = policies.find((p) => p.type === 'BuyerIntentCluster');
  assert.ok(bicPolicy);
  assert.equal(bicPolicy.policy, 'latest_value');
  assert.equal(bicPolicy.propertyPolicies.buyerQuestion, 'user_wins');
  assert.equal(bicPolicy.propertyPolicies.confirmationState, 'user_wins');
  assert.equal(bicPolicy.propertyPolicies.priority, 'user_wins');
  assert.equal(bicPolicy.propertyPolicies.clusterCode, 'user_wins');
  assert.equal(bicPolicy.propertyPolicies.searchVolumeStatus, undefined);
  assert.equal(bicPolicy.propertyPolicies.fanOutQueries, undefined);
  assert.ok(FIELD_AUTHORITY.BuyerIntentCluster);

  const semanticIdx = SEO_GEO_SEMANTIC_INDEXES.find((idx) => idx.name === 'BuyerIntentQuestionEmbedding');
  assert.ok(semanticIdx);
  assert.equal(semanticIdx.type, 'BuyerIntentCluster');
  assert.equal(semanticIdx.property, 'buyerQuestion');

  // Helper sanity: sanitizeIntentSignalText & mergeFanOutQueries & buildIntentCandidateCluster
  assert.equal(sanitizeIntentSignalText('Contact bob@example.com +1-555-123-4567 https://secret.co/x', { redactTerms: ['CorpName'] }), 'Contact');
  assert.deepEqual(mergeFanOutQueries(['A query', 'B query'], ['a   query', 'C query']), ['A query', 'B query', 'C query']);
  const candObj = buildIntentCandidateCluster({
    locale: 'en',
    query: 'business ontology vs rag architecture',
    normalizedQuery: 'business ontology vs rag architecture',
    evidenceOrigin: 'gsc_query',
    searchVolumeStatus: 'measured',
  });
  assert.equal(candObj.intentType, 'alternative_comparison');
  assert.equal(candObj.confirmationState, 'provisional');
});

test('Contract B: promoted candidate preservation, homepage/multi-cluster path ambiguity guard, and OAuth-unavailable fail-closed', async (t) => {
  // 1. Existing promoted candidate (intent-cand-en-<hash8> already confirmed by human) MUST NEVER be downgraded to provisional
  const promotedQuery = 'palantir foundry alternative for midmarket';
  const promotedHash8 = createHash('sha256').update(`en|${promotedQuery}`).digest('hex').slice(0, 8);
  const promotedId = `intent-cand-en-${promotedHash8}`;
  const promotedCluster = {
    ref: { type: 'BuyerIntentCluster', id: promotedId },
    properties: {
      id: promotedId,
      clusterCode: 'B85',
      name: 'Human-Curated Foundry Alternative Cluster',
      buyerQuestion: 'What is the best Foundry-grade operational ontology platform for mid-market teams?',
      locale: 'en',
      intentType: 'alternative_comparison',
      priority: 'P1',
      fanOutQueries: ['foundry operational ontology midmarket'],
      evidenceOrigin: 'gsc_query',
      searchVolumeStatus: 'unmeasured',
      dataScope: 'company_internal',
      confirmationState: 'confirmed',
    },
  };
  // 2. Homepage `/` bound to a cluster MUST NOT absorb unrelated queries via Tier-2 path reverse-lookup
  const homePage = {
    ref: { type: 'WebPage', id: 'page-en-home' },
    properties: { id: 'page-en-home', path: '/', pageRole: 'homepage', locale: 'en' },
  };
  const homeCluster = {
    ref: { type: 'BuyerIntentCluster', id: 'intent-en-home' },
    properties: {
      id: 'intent-en-home',
      clusterCode: 'B00',
      name: 'Homepage Overview Cluster',
      buyerQuestion: 'What is ManDoNothing Operation Front?',
      locale: 'en',
      intentType: 'architecture_governance',
      priority: 'P1',
      fanOutQueries: ['operation front platform overview'],
      evidenceOrigin: 'market_research',
      searchVolumeStatus: 'unmeasured',
      dataScope: 'company_internal',
      confirmationState: 'confirmed',
    },
  };
  // 3. Multi-cluster non-homepage path MUST NOT blindly pick an unrelated cluster via Tier-2
  const sharedPage = {
    ref: { type: 'WebPage', id: 'page-en-shared' },
    properties: { id: 'page-en-shared', path: '/services/', pageRole: 'p1_commercial', locale: 'en' },
  };
  const sharedA = {
    ref: { type: 'BuyerIntentCluster', id: 'intent-en-shared-a' },
    properties: {
      id: 'intent-en-shared-a',
      clusterCode: 'B90',
      name: 'Shared A',
      buyerQuestion: 'How do freight forwarders automate customs clearance?',
      locale: 'en',
      intentType: 'vertical_pain',
      priority: 'P2',
      fanOutQueries: ['freight customs clearance automation'],
      evidenceOrigin: 'crm_opportunity',
      searchVolumeStatus: 'unmeasured',
      dataScope: 'company_internal',
      confirmationState: 'confirmed',
    },
  };
  const sharedB = {
    ref: { type: 'BuyerIntentCluster', id: 'intent-en-shared-b' },
    properties: {
      id: 'intent-en-shared-b',
      clusterCode: 'B91',
      name: 'Shared B',
      buyerQuestion: 'How do insurers govern claims adjudication?',
      locale: 'en',
      intentType: 'vertical_pain',
      priority: 'P2',
      fanOutQueries: ['insurance claims adjudication governance'],
      evidenceOrigin: 'crm_opportunity',
      searchVolumeStatus: 'unmeasured',
      dataScope: 'company_internal',
      confirmationState: 'confirmed',
    },
  };

  const graph = createMockObjectsGraph({
    objectsByType: {
      BuyerIntentCluster: [promotedCluster, homeCluster, sharedA, sharedB],
      WebPage: [homePage, sharedPage],
      GeoCitationRun: [],
      Opportunity: [],
      CommunicationIntake: [],
      Organization: [],
      Person: [],
      Project: [],
    },
    links: {
      'BuyerIntentCluster:intent-en-home:primaryPage': [homePage],
      'BuyerIntentCluster:intent-en-shared-a:primaryPage': [sharedPage],
      'BuyerIntentCluster:intent-en-shared-b:primaryPage': [sharedPage],
    },
  });

  // Promoted candidate MUST keep confirmed state, P1 priority, B85 clusterCode, and curated buyerQuestion
  const rPromoted = await resolveIntentClusterRefreshRow({
    query: promotedQuery,
    normalizedQuery: promotedQuery,
    locale: 'en',
    path: '/alternatives/',
    windowKind: '28d',
    impressions: 11,
    clicks: 2,
    ctr: 0.1818,
    position: 4.0,
    sourceVersion: 'gsc-queries:2026-12-14',
    occurredAt: '2026-12-14T01:10:00Z',
  }, { objects: graph });
  assert.equal(rPromoted.id, promotedId);
  assert.equal(rPromoted.confirmationState, 'confirmed', 'Previously promoted candidate MUST NEVER downgrade to provisional');
  assert.equal(rPromoted.clusterCode, 'B85');
  assert.equal(rPromoted.priority, 'P1');
  assert.equal(rPromoted.buyerQuestion, promotedCluster.properties.buyerQuestion);
  assert.equal(rPromoted.searchVolumeStatus, 'measured');
  assert.ok(rPromoted.fanOutQueries.includes(promotedQuery));

  // Unrelated query landing on homepage `/` MUST NOT hijack homeCluster; it should form its own provisional candidate
  const rHomeUnrelated = await resolveIntentClusterRefreshRow({
    query: 'enterprise compliance audit log software',
    normalizedQuery: 'enterprise compliance audit log software',
    locale: 'en',
    path: '/',
    windowKind: '28d',
    impressions: 6,
    clicks: 1,
    ctr: 0.1667,
    position: 8.5,
    sourceVersion: 'gsc-queries:2026-12-14',
    occurredAt: '2026-12-14T01:10:00Z',
  }, { objects: graph });
  assert.notEqual(rHomeUnrelated.id, 'intent-en-home', 'Homepage path MUST NOT absorb unrelated query via Tier-2');
  assert.match(rHomeUnrelated.id, /^intent-cand-en-[0-9a-f]{8}$/);

  // Unrelated query landing on shared multi-cluster `/services/` MUST NOT pick arbitrarily
  const rSharedUnrelated = await resolveIntentClusterRefreshRow({
    query: 'kubernetes gpu cluster observability pricing',
    normalizedQuery: 'kubernetes gpu cluster observability pricing',
    locale: 'en',
    path: '/services/',
    windowKind: '28d',
    impressions: 5,
    clicks: 0,
    ctr: 0,
    position: 14.0,
    sourceVersion: 'gsc-queries:2026-12-14',
    occurredAt: '2026-12-14T01:10:00Z',
  }, { objects: graph });
  assert.notEqual(rSharedUnrelated.id, 'intent-en-shared-a');
  assert.notEqual(rSharedUnrelated.id, 'intent-en-shared-b');
  assert.match(rSharedUnrelated.id, /^intent-cand-en-[0-9a-f]{8}$/);

  // 4. OAuth auth_unavailable fail-closed preserves existing mdn_gsc_queries.csv untouched
  const tmpDir = mkdtempSync(join(tmpdir(), 'mdn-gsc-auth-fail-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const outDir = join(tmpDir, 'inputs');
  const existingCsvPath = join(outDir, 'mdn_gsc_queries.csv');
  const priorCsv = `${GSC_QUERIES_HEADERS.join(',')}\ngscq:28d:0123456789abcdef,test,test,en,https://www.mandonothing.com/,/,28d,10,1,0.1,5,false,pipe-mdn-gsc-queries,gsc-queries:2026-12-13,2026-12-13T23:59:59Z\n`;
  writeFileSync(join(tmpDir, 'placeholder'), '');
  const readOnlyRegistry = {
    token: 'fixture',
    triggerPipelines: false,
    ingestTsp: false,
    fetcher: async (url, init) => {
      assert.ok(url.endsWith('/ontology/query'));
      return Response.json({ items: registryRows(JSON.parse(init.body).query.type) });
    },
  };
  const rFirst = await extractSeoGeoInputs({
    outputDir: outDir,
    statusFile: join(tmpDir, 'status.json'),
    skipCrawl: true,
    skipFunnel: true,
    ...readOnlyRegistry,
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: false, error: 'OAuth token expired' }),
    now: new Date('2026-12-14T01:10:00Z'),
  });
  assert.equal(rFirst.gscQueries.status, 'auth_unavailable');
  assert.equal(existsSync(existingCsvPath), false, 'MUST NOT create fake 0-row CSV when OAuth is unavailable on fresh dir');

  // Seed prior valid CSV and verify OAuth failure preserves it verbatim
  writeFileSync(existingCsvPath, priorCsv, 'utf8');
  const rSecond = await extractSeoGeoInputs({
    outputDir: outDir,
    statusFile: join(tmpDir, 'status.json'),
    skipCrawl: true,
    skipFunnel: true,
    ...readOnlyRegistry,
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: false, error: 'OAuth token expired' }),
    now: new Date('2026-12-14T01:15:00Z'),
  });
  assert.equal(rSecond.gscQueries.status, 'auth_unavailable');
  assert.equal(rSecond.csvChanges.gscQueries.preserved, true);
  assert.equal(readFileSync(existingCsvPath, 'utf8'), priorCsv, 'Prior valid mdn_gsc_queries.csv MUST be preserved verbatim on OAuth failure');
});

test('Codex review regressions: non-canonical host isolation, short-name redaction, sourceIntake deduplication, cluster TSP ingest & signal sync', async (t) => {
  // 1. [4905873545] Subdomain staging.mandonothing.com MUST NOT merge into canonical www.mandonothing.com metrics!
  const hostRes = await extractGscQueries({
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    tokenResolver: () => ({ ok: true, token: 'GSC_HOST_TEST_TOKEN', source: 'env' }),
    now: new Date('2026-12-14T01:10:00Z'),
    fetcher: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.startDate === '2026-12-05') return Response.json({ rows: [] });
      return Response.json({
        rows: [
          { keys: ['enterprise ontology guide', 'https://www.mandonothing.com/guides/ontology/'], impressions: 1, clicks: 0, ctr: 0 / 1, position: 8.0 },
          { keys: ['enterprise ontology guide', 'https://staging.mandonothing.com/guides/ontology/'], impressions: 100, clicks: 10, ctr: 10 / 100, position: 2.0 },
        ],
      });
    },
  });
  assert.equal(hostRes.status, 'measured');
  assert.equal(hostRes.rows.length, 2, 'Canonical and staging subdomain rows MUST NOT merge');
  assert.equal(hostRes.stats.nonCanonicalHostRows, 1);
  assert.equal(hostRes.stats.highSignalQueries28d, 0, 'Staging 100 impressions MUST NOT promote 1-impression canonical query');
  const canonRow = hostRes.rows.find((r) => r.url === 'https://www.mandonothing.com/guides/ontology/');
  const stagingRow = hostRes.rows.find((r) => r.url === 'https://staging.mandonothing.com/guides/ontology/');
  assert.ok(canonRow && stagingRow);
  assert.notEqual(canonRow.id, stagingRow.id);
  assert.equal(canonRow.impressions, 1, 'Canonical impressions MUST stay 1 (NOT 101)');
  assert.equal(stagingRow.impressions, 100, 'Staging row keeps its non-canonical URL for pipeline quarantine');

  // 2. [4905873548] Short registered names (IBM, Amy, SAP, Li) MUST be redacted while preserving domain terms (AI, RAG, ERP, API) & prepositions
  const redacted = sanitizeIntentSignalText(
    'Amy from IBM asked to integrate SAP ERP with AI RAG API in production',
    { redactTerms: ['IBM', 'Amy', 'SAP', 'Li'] },
  );
  assert.ok(!/\bIBM\b/i.test(redacted), `Short org name IBM leaked: ${redacted}`);
  assert.ok(!/\bAmy\b/i.test(redacted), `Short person name Amy leaked: ${redacted}`);
  assert.ok(!/\bSAP\b/i.test(redacted), `Short org name SAP leaked: ${redacted}`);
  for (const keep of ['ERP', 'AI', 'RAG', 'API', 'to', 'in']) {
    assert.ok(redacted.includes(keep), `Domain term/preposition "${keep}" MUST be preserved: ${redacted}`);
  }

  // 3. [4905873555] Single triaged CommunicationIntake + its emitted outreach_activity Evidence MUST count ONCE (signalCount = 1, NOT 2!)
  const orgIbm = { ref: { type: 'Organization', id: 'org-ibm' }, properties: { id: 'org-ibm', name: 'IBM', orgRole: 'client' } };
  const personAmy = { ref: { type: 'Person', id: 'person-amy' }, properties: { id: 'person-amy', name: 'Amy' } };
  const opp1 = { ref: { type: 'Opportunity', id: 'opp-dedupe-1' }, properties: { id: 'opp-dedupe-1', stage: 'qualified', confirmationState: 'confirmed' } };
  const triagedIntake = {
    ref: { type: 'CommunicationIntake', id: 'ci-triaged-single' },
    properties: {
      id: 'ci-triaged-single',
      triageState: 'signal_submitted',
      sourceSystem: 'feishu_im',
      dataScope: 'project_restricted',
      topicSummary: 'Amy at IBM needs multi-region warehouse inventory ontology sync',
      occurredAt: '2026-12-13T08:00:00Z',
    },
  };
  const emittedEvidence = {
    ref: { type: 'Evidence', id: 'ev-emitted-single' },
    properties: {
      id: 'ev-emitted-single',
      kind: 'outreach_activity',
      sourceSystem: 'feishu_im',
      notes: 'Amy at IBM needs multi-region warehouse inventory ontology sync',
      occurredAt: '2026-12-13T08:00:00Z',
    },
  };
  const dedupeGraph = createMockObjectsGraph({
    objectsByType: {
      BuyerIntentCluster: [],
      WebPage: [],
      GeoCitationRun: [],
      Opportunity: [opp1],
      CommunicationIntake: [triagedIntake],
      Organization: [orgIbm],
      Person: [personAmy],
      Project: [],
    },
    links: {
      'Opportunity:opp-dedupe-1:evidences': [emittedEvidence],
      'Evidence:ev-emitted-single:sourceIntake': [triagedIntake],
    },
  });
  const dedupeSynth = await synthesizeIntentClusterPainSignals(
    { minPainFrequency: 2, referenceTime: '2026-12-14T01:15:00Z' },
    { objects: dedupeGraph },
  );
  assert.equal(dedupeSynth.scannedPainSignals, 1, 'Triaged intake + its emitted Evidence MUST deduplicate to 1 signal');
  assert.equal(dedupeSynth.provisionalCandidates.length, 0, 'Single underlying observation MUST NOT reach frequency=2 candidate threshold');

  // Also verify with minPainFrequency=1 that IBM & Amy are redacted from the resulting candidate
  const freq1Synth = await synthesizeIntentClusterPainSignals(
    { minPainFrequency: 1, referenceTime: '2026-12-14T01:15:00Z' },
    { objects: dedupeGraph },
  );
  assert.equal(freq1Synth.provisionalCandidates.length, 1);
  assert.ok(!JSON.stringify(freq1Synth).includes('IBM'), 'Short client name IBM MUST be redacted');
  assert.ok(!JSON.stringify(freq1Synth).includes('Amy'), 'Short contact name Amy MUST be redacted');

  // 4 & 5. [4905873531 & 4905873539] ingestIntentClusterTspSeries & syncIntentClusterSignals HTTP integration
  const tspPosts = [];
  const submitIndexPosts = [];
  const mockGw = createServer(async (req, res) => {
    res.setHeader('Connection', 'close');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.url === '/ontology/services/get_pipeline_build') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: body.buildId, indexTxIds: ['tx-1'] }));
      return;
    }
    if (req.url === '/ontology/services/index_status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: body.id, state: 'applied' }));
      return;
    }
    if (req.url === '/ontology/query') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        items: [
          {
            ref: { type: 'BuyerIntentCluster', id: 'intent-en-01' },
            properties: {
              id: 'intent-en-01',
              searchVolumeStatus: 'measured',
              gscMetricsSummary: JSON.stringify({
                sourceVersion: 'gsc-queries:2026-12-11',
                window7d: { impressions: 15, clicks: 3, ctr: 0.2, avgPosition: 4.2, queryCount: 1 },
                window28d: { impressions: 59, clicks: 10, ctr: 0.1695, avgPosition: 5.2, queryCount: 2 },
              }),
              gscImpressions7d: { sync: 'mdn-intent-cluster-refresh', seriesId: 'intent-en-01:cluster_gsc_impressions_7d', valueKind: 'numeric', unit: 'impressions' },
              gscClicks7d: { sync: 'mdn-intent-cluster-refresh', seriesId: 'intent-en-01:cluster_gsc_clicks_7d', valueKind: 'numeric', unit: 'clicks' },
              gscImpressions28d: { sync: 'mdn-intent-cluster-refresh', seriesId: 'intent-en-01:cluster_gsc_impressions_28d', valueKind: 'numeric', unit: 'impressions' },
              gscClicks28d: { sync: 'mdn-intent-cluster-refresh', seriesId: 'intent-en-01:cluster_gsc_clicks_28d', valueKind: 'numeric', unit: 'clicks' },
              gscAvgPosition28d: { sync: 'mdn-intent-cluster-refresh', seriesId: 'intent-en-01:cluster_gsc_avg_position_28d', valueKind: 'numeric', unit: 'position' },
            },
          },
          {
            ref: { type: 'BuyerIntentCluster', id: 'intent-en-unmeasured' },
            properties: { id: 'intent-en-unmeasured', searchVolumeStatus: 'unmeasured' },
          },
        ],
      }));
      return;
    }
    if (req.url === '/ontology/services/ingest_time_series') {
      tspPosts.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ sync: body.sync, seriesId: body.seriesId, written: body.points.length }));
      return;
    }
    if (req.url === '/ontology/functions' && body.function === 'SynthesizeIntentClusterPainSignals') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        scannedPainSignals: 2,
        provisionalCandidates: [{ id: 'intent-cand-en-12345678', confirmationState: 'provisional', searchVolumeStatus: 'unmeasured' }],
        geoCitationGapUpdates: [{ clusterId: 'intent-en-04' }],
        crmMatchedClusterUpdates: [],
        sourceRows: [{ id: 'intent-cand-en-12345678', searchVolumeStatus: 'unmeasured', confirmationState: 'provisional' }],
      }));
      return;
    }
    if (req.url === '/ontology/services/submit_stream_batch') {
      submitIndexPosts.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'tx-signals-1', batchId: body.batchId, offset: 1, duplicate: false }));
      return;
    }
    res.writeHead(404).end();
  });
  mockGw.listen(0, '127.0.0.1');
  await once(mockGw, 'listening');
  t.after(() => new Promise((r) => mockGw.close(r)));
  const gwUrl = `http://127.0.0.1:${mockGw.address().port}`;

  const tspRes = await ingestIntentClusterTspSeries({
    gatewayUrl: gwUrl,
    token: 'tok-test',
    buildId: 'build-1',
    observedAt: '2026-12-14T01:10:00Z',
    expectedSourceVersion: 'gsc-queries:2026-12-11',
  });
  assert.equal(tspRes.status, 'ok');
  assert.equal(tspRes.clustersWithMetrics, 1);
  assert.equal(tspRes.seriesSucceeded, 5, 'All 5 cluster_gsc_* TSP series MUST be ingested');
  assert.deepEqual(tspPosts.map((p) => [p.seriesId, p.points[0].value]).sort(), [
    ['intent-en-01:cluster_gsc_avg_position_28d', 5.2],
    ['intent-en-01:cluster_gsc_clicks_28d', 10],
    ['intent-en-01:cluster_gsc_clicks_7d', 3],
    ['intent-en-01:cluster_gsc_impressions_28d', 59],
    ['intent-en-01:cluster_gsc_impressions_7d', 15],
  ]);

  const sigRes = await syncIntentClusterSignals({
    gatewayUrl: gwUrl,
    token: 'tok-test',
    referenceTime: '2026-12-14T01:10:00Z',
  });
  assert.equal(sigRes.status, 'ok');
  assert.equal(sigRes.sourceRowsSubmitted, 1);
  assert.equal(submitIndexPosts.length, 1);
  assert.equal(submitIndexPosts[0].source, 'BuyerIntentClusterRefreshSource');
  assert.equal(submitIndexPosts[0].stream, 'mdn-intent-cluster-signals');

  // 6. [4905934471] Query consisting solely of registered identity / email / URL MUST be dropped (never emit empty fanOutQueries!)
  for (const identityOnly of ['IBM', 'alice@example.com', 'https://internal.client.com/doc']) {
    const resDrop = await resolveIntentClusterRefreshRow({
      query: identityOnly,
      normalizedQuery: identityOnly.toLowerCase(),
      locale: 'en',
      path: '/guides/test/',
      windowKind: '28d',
      impressions: 10,
      clicks: 2,
      ctr: 0.2,
      position: 3.0,
      sourceVersion: 'gsc-queries:2026-12-14',
      occurredAt: '2026-12-14T01:10:00Z',
    }, { objects: dedupeGraph });
    assert.equal(resDrop.clusterEligible, false, `Identity/PII-only query "${identityOnly}" MUST be dropped after sanitization`);
  }

  // 7. [4905934464] ConfirmedBuyerPainSignals Object Set excludes BOTH client_confidential AND executive_only across ALL branches
  const painSetJson = JSON.stringify(SEO_GEO_OBJECT_SETS.find((s) => s.name === 'ConfirmedBuyerPainSignals'));
  assert.ok(!painSetJson.includes('["client_confidential"]'), 'Every confidential subtraction in ConfirmedBuyerPainSignals MUST include executive_only too');

  // 8. [4905934480] ingestIntentClusterTspSeries follows legacy `nextCursor` across pages!
  const pagedTspPosts = [];
  let pageCalls = 0;
  const pagedGw = createServer(async (req, res) => {
    res.setHeader('Connection', 'close');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.url === '/ontology/services/get_pipeline_build') return res.end(JSON.stringify({ indexTxIds: ['tx-1'] }));
    if (req.url === '/ontology/services/index_status') return res.end(JSON.stringify({ state: 'applied' }));
    if (req.url === '/ontology/query') {
      pageCalls += 1;
      if (!body.query?.cursor) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          items: [{ ref: { type: 'BuyerIntentCluster', id: 'intent-p1' }, properties: { id: 'intent-p1', searchVolumeStatus: 'unmeasured' } }],
          nextCursor: 'page-2-token',
        }));
        return;
      }
      assert.equal(body.query.cursor, 'page-2-token');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        items: [{
          ref: { type: 'BuyerIntentCluster', id: 'intent-p2-measured' },
          properties: {
            id: 'intent-p2-measured',
            searchVolumeStatus: 'measured',
            gscMetricsSummary: JSON.stringify({
              sourceVersion: 'gsc-queries:2026-12-11',
              window28d: { impressions: 33, clicks: 4, ctr: 0.1212, avgPosition: 6.1, queryCount: 2 },
            }),
            gscImpressions28d: { sync: 'mdn-intent-cluster-refresh', seriesId: 'intent-p2-measured:cluster_gsc_impressions_28d', valueKind: 'numeric', unit: 'impressions' },
          },
        }],
      }));
      return;
    }
    if (req.url === '/ontology/services/ingest_time_series') {
      pagedTspPosts.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ sync: body.sync, seriesId: body.seriesId, written: body.points.length }));
      return;
    }
    res.writeHead(404).end();
  });
  pagedGw.listen(0, '127.0.0.1');
  await once(pagedGw, 'listening');
  t.after(() => new Promise((r) => pagedGw.close(r)));
  const pagedRes = await ingestIntentClusterTspSeries({
    gatewayUrl: `http://127.0.0.1:${pagedGw.address().port}`,
    token: 'tok-paged',
    buildId: 'build-paged',
    observedAt: '2026-12-14T01:10:00Z',
    expectedSourceVersion: 'gsc-queries:2026-12-11',
  });
  assert.equal(pageCalls, 2, 'MUST follow nextCursor to second page');
  assert.equal(pagedRes.status, 'ok');
  assert.equal(pagedRes.clustersScanned, 2);
  assert.equal(pagedRes.seriesSucceeded, 1);
  assert.equal(pagedTspPosts[0].points[0].value, 33);

  // 9. [4905963487] CRM-only themes with empty path MUST NOT match homepage-linked clusters via Tier-2 path lookup
  const homePageOnly = {
    ref: { type: 'WebPage', id: 'page-en-home' },
    properties: { id: 'page-en-home', path: '/', pageRole: 'homepage', locale: 'en' },
  };
  const homeAgentCluster = {
    ref: { type: 'BuyerIntentCluster', id: 'intent-en-home-agent' },
    properties: {
      id: 'intent-en-home-agent',
      clusterCode: 'B01',
      name: 'AI Agent Governance',
      buyerQuestion: 'How do enterprises automate AI agent governance and compliance workflows?',
      locale: 'en',
      intentType: 'architecture_governance',
      priority: 'P1',
      fanOutQueries: ['enterprise ai agent governance automation'],
      evidenceOrigin: 'market_research',
      searchVolumeStatus: 'unmeasured',
      dataScope: 'company_internal',
      confirmationState: 'confirmed',
    },
  };
  const insIntake1 = {
    ref: { type: 'CommunicationIntake', id: 'ci-ins-1' },
    properties: {
      id: 'ci-ins-1',
      triageState: 'signal_submitted',
      sourceSystem: 'feishu_im',
      dataScope: 'company_internal',
      topicSummary: 'Insurance claims triage automation workflow for regional health underwriters',
      occurredAt: '2026-12-13T09:00:00Z',
    },
  };
  const insIntake2 = {
    ref: { type: 'CommunicationIntake', id: 'ci-ins-2' },
    properties: {
      id: 'ci-ins-2',
      triageState: 'decision_escalated',
      sourceSystem: 'feishu_im',
      dataScope: 'company_internal',
      topicSummary: 'Insurance claims triage automation workflow for health policy operations',
      occurredAt: '2026-12-13T10:00:00Z',
    },
  };
  const crmPathGraph = createMockObjectsGraph({
    objectsByType: {
      BuyerIntentCluster: [homeAgentCluster],
      WebPage: [homePageOnly],
      GeoCitationRun: [],
      Opportunity: [],
      CommunicationIntake: [insIntake1, insIntake2],
      Organization: [],
      Person: [],
      Project: [],
    },
    links: {
      'BuyerIntentCluster:intent-en-home-agent:primaryPage': [homePageOnly],
    },
  });
  const crmPathSynth = await synthesizeIntentClusterPainSignals(
    { minPainFrequency: 2, referenceTime: '2026-12-14T01:15:00Z' },
    { objects: crmPathGraph },
  );
  assert.equal(crmPathSynth.crmMatchedClusterUpdates.length, 0, 'Unrelated CRM theme with path="" MUST NOT match homepage-linked cluster via Tier-2');
  assert.equal(crmPathSynth.provisionalCandidates.length, 1, 'Unrelated CRM theme MUST emit its own provisional candidate');

  // 10. [4905963490] syncIntentClusterSignals MUST propagate terminal index_status failed/canceled as status='error'
  const failIdxGw = createServer(async (req, res) => {
    res.setHeader('Connection', 'close');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.url === '/ontology/functions' && body.function === 'SynthesizeIntentClusterPainSignals') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        scannedPainSignals: 2,
        provisionalCandidates: [{ id: 'intent-cand-en-99999999' }],
        geoCitationGapUpdates: [],
        crmMatchedClusterUpdates: [],
        sourceRows: [{ id: 'intent-cand-en-99999999', searchVolumeStatus: 'unmeasured' }],
      }));
      return;
    }
    if (req.url === '/ontology/services/submit_stream_batch') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'tx-fail-1', batchId: body.batchId, offset: 1, duplicate: false }));
      return;
    }
    if (req.url === '/ontology/services/index_status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: body.id, state: 'failed', error: 'schema constraint rejected' }));
      return;
    }
    res.writeHead(404).end();
  });
  failIdxGw.listen(0, '127.0.0.1');
  await once(failIdxGw, 'listening');
  t.after(() => new Promise((r) => failIdxGw.close(r)));
  const failSigRes = await syncIntentClusterSignals({
    gatewayUrl: `http://127.0.0.1:${failIdxGw.address().port}`,
    token: 'tok-fail-secret',
    referenceTime: '2026-12-14T01:10:00Z',
  });
  assert.equal(failSigRes.status, 'error', 'Terminal failed index transaction MUST propagate as status=error');
  assert.equal(failSigRes.sourceRowsSubmitted, 0);
  assert.match(failSigRes.warning, /schema constraint rejected/i);

  // 11. [4905993750 P1] Required refresh-context Ontology query failures (Organization/Person/Project) MUST fail closed!
  for (const failingType of ['Organization', 'Person', 'Project']) {
    const failingGraph = {
      async queryAll(query) {
        if (query?.type === failingType) {
          throw new Error(`Simulated ${failingType} query permission/DB failure`);
        }
        return [];
      },
      async follow() { return []; },
      async linkedTargets() { return new Map(); },
    };
    await assert.rejects(
      () => synthesizeIntentClusterPainSignals({ minPainFrequency: 2 }, { objects: failingGraph }),
      new RegExp(`Simulated ${failingType} query permission/DB failure`),
      `SynthesizeIntentClusterPainSignals MUST fail closed when ${failingType} query fails`,
    );
    await assert.rejects(
      () => resolveIntentClusterRefreshRow({
        query: 'enterprise ontology governance',
        normalizedQuery: 'enterprise ontology governance',
        locale: 'en',
        path: '/guides/ontology/',
        windowKind: '28d',
        impressions: 10,
        clicks: 2,
        ctr: 0.2,
        position: 4.0,
      }, { objects: failingGraph }),
      new RegExp(`Simulated ${failingType} query permission/DB failure`),
      `ResolveIntentClusterRefreshRow MUST fail closed when ${failingType} query fails`,
    );
  }
});

const fixtureObject = (type, id, properties = {}) => ({ ref: { type, id }, properties: { id, ...properties } });
const zeroObservation = { impressions: 0, clicks: 0, ctr: 0, position: 2, windowKind: '28d', locale: 'en' };

const oldGap = { platform: 'chatgpt', locale: 'en', measurementStatus: 'measured',
  occurredAt: '2026-12-01T00:00:00Z', brandMentioned: false, websiteCited: false, entityGapSummary: 'old gap' };
const recovered = { ...oldGap, occurredAt: '2026-12-14T00:00:00Z',
  brandMentioned: true, websiteCited: true, entityGapSummary: '' };

async function refreshGeo(runs, previous = '[chatgpt/en brand_missing,site_uncited] old gap') {
  const query = 'enterprise governance workflow';
  const cluster = fixtureObject('BuyerIntentCluster', 'geo-test', {
    locale: 'en', fanOutQueries: [query], latestGeoCitationGapSummary: previous,
    confirmationState: 'confirmed', searchVolumeStatus: 'unmeasured',
  });
  const observations = Object.entries(runs).map(([id, props]) => fixtureObject('GeoCitationRun', id, props));
  const objects = createMockObjectsGraph({
    objectsByType: { BuyerIntentCluster: [cluster], GeoCitationRun: observations },
    links: Object.fromEntries(observations.map(run => [`GeoCitationRun:${run.ref.id}:cluster`, [cluster]])),
  });
  const gsc = await resolveIntentClusterRefreshRow({ ...zeroObservation, query }, { objects });
  assert.equal(gsc.id, cluster.ref.id);
  return { gsc, ...await synthesizeIntentClusterPainSignals({}, { objects }) };
}

test('同平台同语言最新实测恢复后，GSC 和无流量的 GEO 更新都清除旧摘要', async () => {
  const { gsc, sourceRows, geoCitationGapUpdates } = await refreshGeo({ recovered, oldGap });
  assert.equal(sourceRows.length, 1);
  assert.equal(sourceRows[0].id, 'geo-test');
  assert.equal(sourceRows[0].searchVolumeStatus, 'unmeasured');
  assert.equal(sourceRows[0].confirmationState, 'confirmed');
  assert.equal(geoCitationGapUpdates.length, 1);
  for (const row of [gsc, sourceRows[0], geoCitationGapUpdates[0]]) {
    assert.equal(row.latestGeoCitationGapSummary, undefined);
  }
  assert.deepEqual((await refreshGeo({ recovered }, null)).sourceRows, []);
});

test('部分恢复只保留其余平台或语言的最新缺口，按 recordedAt 和 ID 稳定排序', async () => {
  for (const [platform, locale] of [['perplexity', 'en'], ['chatgpt', 'zh']]) {
    const remaining = { ...oldGap, platform, locale, entityGapSummary: 'remaining gap' };
    const expected = `[${platform}/${locale} brand_missing,site_uncited] remaining gap`;
    const success = { ...recovered, occurredAt: undefined, recordedAt: '2026-12-13T19:00:00-05:00' };
    const tiedGap = { ...oldGap, occurredAt: recovered.occurredAt };
    for (const runs of [{ oldGap, z: tiedGap, a: success, remaining }, { remaining, a: success, z: tiedGap, oldGap }]) {
      const { gsc, sourceRows } = await refreshGeo(runs);
      assert.equal(gsc.latestGeoCitationGapSummary, expected);
      assert.equal(sourceRows[0].latestGeoCitationGapSummary, expected);
    }
  }
});

test('缺测和保密记录不能清除已有 GEO 摘要', async () => {
  const { gsc, sourceRows } = await refreshGeo({
    blocked: { ...recovered, measurementStatus: 'unmeasured_auth_blocked' },
    restricted: { ...recovered, dataScope: 'client_confidential' },
  }, 'existing summary');
  assert.equal(gsc.latestGeoCitationGapSummary, 'existing summary');
  assert.deepEqual(sourceRows, []);
});

test('意向关联按来源 ID 批读，反序回包、隐藏字段和保密排除与逐条结果一致', async () => {
  const project = fixtureObject('Project', 'p', { dataScope: 'client_confidential' });
  const restricted = fixtureObject('Opportunity', 'restricted');
  const intakes = [1, 2, 3, 4].map(i => fixtureObject('CommunicationIntake', 'ci' + i, {
    triageState: 'signal_submitted', topicSummary: 'synthetic delivery ' + i,
  }));
  const ev = fixtureObject('Evidence', 'ev');
  const other = fixtureObject('Evidence', 'other');
  const commitment = fixtureObject('Commitment', 'c');
  const links = {
    'Project:p:originOpportunity': [restricted],
    'CommunicationIntake:ci1:matchedOpportunity': [restricted],
    'CommunicationIntake:ci2:emittedEvidence': [ev],
    'Evidence:ev:opportunity': [restricted],
    'CommunicationIntake:ci3:emittedEvidence': [other],
    'Evidence:other:confirmedCommitment': [commitment],
    'Commitment:c:project': [fixtureObject('Project', 'linked', { dataScope: 'executive_only' })],
  };
  const fields = { originOpportunity: 'id', matchedOpportunity: 'id', opportunity: 'id', project: 'dataScope' };
  const graph = createMockObjectsGraph({ objectsByType: { Project: [project], CommunicationIntake: intakes }, links });
  const singles = [];
  const batches = [];
  const objects = {
    ...graph,
    linkedTargets(refs, link) {
      if (!(link in fields)) return graph.linkedTargets(refs, link);
    },
    follow(ref, link) {
      singles.push(link);
      return graph.follow(ref, link);
    },
    async followBatch(refs, link, type, view, options) {
      assert.equal(type, refs[0].type);
      assert.equal(view, type);
      assert.deepEqual(options, { targetFields: [fields[link]] });
      batches.push([link, refs.length]);
      const bySource = new Map();
      for (const ref of [...refs].reverse()) {
        const rows = await graph.follow(ref, link);
        // 即使 id 属性被遮蔽，引用仍由引擎返回。
        bySource.set(ref.id, rows.map(({ ref, properties }) => ({
          ref, properties: link === 'project' ? { dataScope: properties.dataScope } : {},
        })));
      }
      return { bySource, truncated: false };
    },
  };
  const run = () => synthesizeIntentClusterPainSignals({ referenceTime: '2026-12-29T00:00:00Z' }, { objects });
  const expected = await run();
  assert.equal(expected.scannedPainSignals, 1);
  assert.equal(singles.length, 8);
  singles.length = 0;
  objects.supportsFollowBatchTargetFields = true;
  assert.deepEqual(await run(), expected);
  assert.deepEqual(singles, []);
  assert.deepEqual(batches, [['originOpportunity', 1], ['matchedOpportunity', 4], ['opportunity', 2], ['project', 1]]);
  const valid = objects.followBatch;
  for (const damage of [
    result => { result.truncated = true; },
    result => { result.bySource.delete('ci1'); result.bySource.set('extra', []); },
    result => { result.bySource.set('ci1', [project]); },
    () => { throw new Error('拒绝访问'); },
  ]) {
    objects.followBatch = async (...args) => {
      const result = await valid(...args);
      if (args[1] === 'matchedOpportunity') damage(result);
      return result;
    };
    await assert.rejects(run(), /matchedOpportunity|拒绝访问/);
    assert.deepEqual(singles, []);
  }
});

test('受限承诺同时排除证据和原始通信，无商机也不能为低曝光查询佐证', async () => {
  const set = SEO_GEO_OBJECT_SETS.find(s => s.name === 'ConfirmedBuyerPainSignals').set;
  const intakeBranch = set.sets.find(s => s.left.query?.type === 'CommunicationIntake');
  assert.equal(intakeBranch.op, 'difference');
  assert.equal(intakeBranch.right.op, 'union');
  const exclusion = intakeBranch.right.sets.find(s => s.path[0].link === 'commitments');
  assert.deepEqual(exclusion.path.map(p => p.link), ['commitments', 'scopeEvidence', 'sourceIntake']);
  assert.equal(exclusion.set.query.type, 'Project');
  assert.equal(exclusion.set.query.filter.property, 'dataScope');
  const query = 'synthetic quartz delivery arbitration';
  for (const dataScope of ['client_confidential', 'executive_only']) {
    assert.ok(exclusion.set.query.filter.values.includes(dataScope));
    for (const qualified of [true, false]) {
      const project = fixtureObject('Project', 'restricted', { dataScope });
      const opp = fixtureObject('Opportunity', 'unrelated', { stage: 'qualified' });
      const intakes = [1, 2].map(n => fixtureObject('CommunicationIntake', 'ci' + n, {
        dataScope: 'project_restricted', triageState: 'signal_submitted', topicSummary: query,
      }));
      const evidence = intakes.map(ci => fixtureObject('Evidence', 'ev' + ci.ref.id, { kind: 'outreach_activity', notes: query }));
      const commitments = intakes.map(ci => fixtureObject('Commitment', 'c' + ci.ref.id));
      const links = { 'Project:restricted:commitments': commitments, 'Opportunity:unrelated:evidences': evidence };
      intakes.forEach((ci, i) => {
        links['CommunicationIntake:' + ci.ref.id + ':emittedEvidence'] = [evidence[i]];
        links['Evidence:' + evidence[i].ref.id + ':confirmedCommitment'] = [commitments[i]];
        links['Commitment:' + commitments[i].ref.id + ':project'] = [project];
        links['Commitment:' + commitments[i].ref.id + ':scopeEvidence'] = [evidence[i]];
        links['Evidence:' + evidence[i].ref.id + ':sourceIntake'] = [ci];
      });
      const objects = createMockObjectsGraph({ objectsByType: {
        Project: [project], Opportunity: qualified ? [opp] : [], CommunicationIntake: intakes,
      }, links });
      let removed = [project];
      for (const { link } of exclusion.path) removed = (await Promise.all(removed.map(o => objects.follow(o.ref, link)))).flat();
      assert.deepEqual(removed, intakes);
      const synth = await synthesizeIntentClusterPainSignals({}, { objects });
      assert.equal(synth.scannedPainSignals, 0);
      assert.deepEqual(synth.sourceRows, []);
      assert.doesNotMatch(JSON.stringify(synth), /quartz/);
      const row = await resolveIntentClusterRefreshRow({ ...zeroObservation, query, impressions: 1 }, { objects });
      assert.equal(row.clusterEligible, false);
      for (const link of ['commitments', 'scopeEvidence', 'sourceIntake', 'emittedEvidence', 'confirmedCommitment', 'project', 'originOpportunity']) {
        const broken = { ...objects, linkedTargets(refs, name) {
          if (name === link) throw new Error('read failure ' + name);
          return objects.linkedTargets(refs, name);
        } };
        await assert.rejects(synthesizeIntentClusterPainSignals({}, { objects: broken }), /read failure/);
      }
      const incomplete = { ...objects, linkedTargets(refs, name) {
        return name === 'emittedEvidence' ? new Map() : objects.linkedTargets(refs, name);
      } };
      await assert.rejects(synthesizeIntentClusterPainSignals({}, { objects: incomplete }), /Incomplete Ontology/);
      // 单向读取也应足以触发排除。
      for (const missing of ['commitments', 'emittedEvidence']) {
        const partial = { ...objects, linkedTargets(refs, name) {
          return name === missing ? new Map(refs.map(r => [r.id, []])) : objects.linkedTargets(refs, name);
        } };
        assert.equal((await synthesizeIntentClusterPainSignals({}, { objects: partial })).scannedPainSignals, 0);
      }
    }
  }
});

test('国际号码、混合文字实名和别名不能进入候选或 GEO 摘要', async () => {
  const text = '星云ABC 星云Ａｂｃ 远山 Ltd Amy IBM +442079460123 00442079460123 +44 (20) 7946-0123 alice@example.com enterprise approval governance workflow';
  const cluster = fixtureObject('BuyerIntentCluster', 'existing', { locale: 'en', buyerQuestion: 'How to compare data lakes?' });
  const objects = createMockObjectsGraph({ objectsByType: {
    Organization: [fixtureObject('Organization', 'org', { name: '星云Abc', aliases: ['IBM'] })],
    Project: [fixtureObject('Project', 'pr', { name: '远山Ltd' })],
    Person: [fixtureObject('Person', 'person', { name: 'Amy' })],
    CommunicationIntake: [1, 2].map(n => fixtureObject('CommunicationIntake', 'ci' + n, { triageState: 'signal_submitted', topicSummary: text })),
    GeoCitationRun: [fixtureObject('GeoCitationRun', 'gap', { measurementStatus: 'measured', entityGapSummary: text })],
    BuyerIntentCluster: [cluster],
  }, links: { 'GeoCitationRun:gap:cluster': [cluster] } });
  const synth = await synthesizeIntentClusterPainSignals({}, { objects });
  const crm = synth.sourceRows.find(row => row.confirmationState === 'provisional');
  const gsc = await resolveIntentClusterRefreshRow({ ...zeroObservation, query: text, impressions: 10 }, { objects });
  for (const field of [crm.name, crm.buyerQuestion, ...crm.fanOutQueries, gsc.name, gsc.buyerQuestion,
    ...gsc.fanOutQueries, synth.geoCitationGapUpdates[0].latestGeoCitationGapSummary]) {
    assert.match(field, /governance/);
    assert.doesNotMatch(field, /星云|远山|IBM|Amy|4420|7946|0123|alice|@/i);
  }
  for (const query of ['+442079460123', 'alice@example.com', 'identity@unknown', 'phone: unresolved', '星云ABC']) {
    assert.equal(buildIntentCandidateCluster({ query, redactTerms: ['星云Abc'] }), null);
  }
});

test('非主站来源分桶后保留原网址并命中隔离条件', async () => {
  const canonical = 'https://www.mandonothing.com/a/';
  const invalid = ['https://www.mandonothing.com:8443/a/', 'https://user@www.mandonothing.com/a/',
    canonical + '?q=x', canonical + '#x', 'https://staging.mandonothing.com/a/', 'https://mandonothing.com/a/', 'http://www.mandonothing.com/a/'];
  const result = await extractGscQueries({
    gscConfigOverride: { siteUrl: canonical, gscProperty: 'sc-domain:mandonothing.com' },
    tokenResolver: () => ({ ok: true, token: 'fixture' }),
    fetcher: async () => Response.json({ rows: [canonical, ...invalid].map(url => ({
      keys: ['query', url], impressions: url === canonical ? 1 : 100, clicks: 0, ctr: 0, position: 2,
    })) }),
  });
  const step = SEO_GEO_PIPELINES.find(p => p.name === 'pipe-mdn-intent-cluster-refresh').definition.steps.find(s => s.id === 'quarantine_non_canonical_url');
  assert.equal(step.onFalse, 'quarantine');
  const accepted = new RegExp(step.predicate.pattern);
  assert.equal(result.stats.highSignalQueries28d, 0);
  for (const windowKind of ['7d', '28d']) {
    const rows = result.rows.filter(r => r.windowKind === windowKind);
    assert.deepEqual(rows.filter(r => accepted.test(r.url)).map(r => [r.url, r.impressions]), [[canonical, 1]]);
    assert.deepEqual(rows.filter(r => !accepted.test(r.url)).map(r => r.url).sort(), [...invalid].sort());
  }
});

test('两条索引路径只接受有效事务的 applied 状态，未确认不读旧簇、不写点', async () => {
  for (const state of ['failed', 'cancelled', '404', 'pending', 'network', 'missing', 'blank', 'applied']) {
    const id = state === 'missing' ? undefined : state === 'blank' ? ' ' : 'tx-check';
    let queries = 0;
    const fetcher = async url => {
      if (url.endsWith('/get_pipeline_build')) return Response.json({ indexTxIds: id ? [id] : [] });
      if (url.endsWith('/functions')) return Response.json({ sourceRows: [{ id: 'row' }] });
      if (url.endsWith('/submit_stream_batch')) return Response.json({ id });
      if (url.endsWith('/index_status')) {
        if (state === 'network') throw new Error('offline');
        if (state === '404') return new Response('', { status: 404 });
        return Response.json({ id, state });
      }
      if (url.endsWith('/query')) { queries++; return Response.json({ items: [] }); }
      throw new Error('unexpected write');
    };
    const opts = { gatewayUrl: 'http://fixture.invalid', token: 'fixture', fetcher, indexApplyTimeoutMs: 5 };
    const gsc = await ingestIntentClusterTspSeries({ ...opts, buildId: 'build' });
    const signal = await syncIntentClusterSignals(opts);
    assert.equal(queries, state === 'applied' ? 1 : 0);
    if (state === 'applied') {
      assert.equal(gsc.status, 'no_points');
      assert.equal(signal.status, 'ok');
    } else {
      for (const receipt of [gsc, signal]) {
        assert.equal(receipt.status, ['failed', 'cancelled'].includes(state) ? 'error' : 'unconfirmed');
        assert.ok(receipt.warning);
        assert.equal(receipt.txId, id?.trim() || null);
      }
      assert.equal(gsc.pointsIngested, 0);
      assert.ok(gsc.errors.length);
    }
  }
});

test('ApplyCrmSalesSignal 新建受限来源商机后，未匹配商机的通信也不能进入对象集或佐证查询', async () => {
  const branches = SEO_GEO_OBJECT_SETS.find(s => s.name === 'ConfirmedBuyerPainSignals').set.sets;
  const query = 'needs synthetic quartz customs arbitration workflow for bonded warehouse';
  for (const dataScope of ['client_confidential', 'executive_only']) {
    const opp = fixtureObject('Opportunity', 'opp-sales-x', { stage: 'won' });
    const project = fixtureObject('Project', 'prj-x', { dataScope });
    const intakes = [0, 1].map(i => fixtureObject('CommunicationIntake', 'ci-' + i, {
      triageState: 'signal_submitted', dataScope: 'company_internal', topicSummary: query,
    }));
    const evidence = intakes.map((ci, i) => fixtureObject('Evidence', 'ev-sales-' + i, {
      kind: 'outreach_activity', notes: query,
    }));
    const links = {
      'Project:prj-x:originOpportunity': [opp],
      'Opportunity:opp-sales-x:projects': [project],
      'Opportunity:opp-sales-x:evidences': evidence,
    };
    intakes.forEach((ci, i) => {
      links['CommunicationIntake:' + ci.ref.id + ':emittedEvidence'] = [evidence[i]];
      links['Evidence:' + evidence[i].ref.id + ':sourceIntake'] = [ci];
      links['Evidence:' + evidence[i].ref.id + ':opportunity'] = [opp];
    });
    const objects = createMockObjectsGraph({ objectsByType: {
      Opportunity: [opp], Project: [project], CommunicationIntake: intakes, Evidence: evidence,
    }, links });
    const synth = await synthesizeIntentClusterPainSignals({}, { objects });
    assert.equal(synth.scannedPainSignals, 0);
    assert.deepEqual(synth.sourceRows, []);
    const row = await resolveIntentClusterRefreshRow({ ...zeroObservation, query, impressions: 1 }, { objects });
    assert.equal(row.clusterEligible, false);
    const incomplete = { ...objects, linkedTargets(refs, name) {
      return name === 'opportunity' ? new Map() : objects.linkedTargets(refs, name);
    } };
    await assert.rejects(synthesizeIntentClusterPainSignals({}, { objects: incomplete }), /Incomplete Ontology/);

    // 直接沿对象集差集的路径求值，再验证通信匹配受限商机、证据另挂商机的反向情形。
    async function excludedByOrigin(branch) {
      assert.equal(branch.op, 'difference');
      assert.equal(branch.right.op, 'union');
      const removed = new Set();
      for (const traversal of branch.right.sets) {
        const { type, filter } = traversal.set.query;
        assert.equal(type, 'Project');
        assert.equal(filter.property, 'dataScope');
        assert.ok(filter.values.includes(dataScope));
        let targets = [project];
        for (const { link } of traversal.path) targets = (await Promise.all(targets.map(o => objects.follow(o.ref, link)))).flat();
        for (const item of targets) removed.add(item.ref.id);
      }
      return removed;
    }
    const intakeBranch = branches.find(s => s.left.query?.type === 'CommunicationIntake');
    assert.deepEqual(await excludedByOrigin(intakeBranch), new Set(intakes.map(ci => ci.ref.id)));
    links['Opportunity:opp-sales-x:communicationIntakes'] = intakes;
    links['Opportunity:opp-sales-x:evidences'] = [];
    assert.deepEqual(await excludedByOrigin(branches.find(s => s !== intakeBranch)), new Set(evidence.map(ev => ev.ref.id)));
  }
});

test('分隔号码和即时通讯账号不能进入候选、搜索问句或 GEO 摘要', async () => {
  for (const text of [
    'call 020/7946/0123 about customs approval workflow',
    'call 138–0013–8000 about customs approval workflow',
    'call 138/0013/8000 about customs approval workflow',
    'call 138_0013_8000 about customs approval workflow',
    '微信号：zhang_san_88 想了解报关审批流程',
    '微信号: zhang_san_88 想了解报关审批流程',
    '加微信 zhang_san_88 了解报关审批流程',
    '加微信zhang_san_88 了解报关审批流程',
    '微信号zhang_san_88 想了解报关审批流程',
    'WeChat zhang.san88 wants customs approval workflow',
    'WeChat: zhang_san_88 wants customs approval workflow',
    'VX：zhang_san_88 想了解报关审批流程',
    '我微信是zhang_san_88 想了解报关审批流程',
    '客户微信号为 zhang_san_88 关注报关审批流程',
    'my WeChat is zhang_san_88 wants customs approval workflow',
    'WeChat id is zhang_san_88 wants customs approval workflow',
    'line: zhang.san wants customs approval workflow',
  ]) {
    const cluster = fixtureObject('BuyerIntentCluster', 'existing', { locale: 'en', buyerQuestion: 'How to compare data lakes?' });
    const objects = createMockObjectsGraph({ objectsByType: {
      Opportunity: [fixtureObject('Opportunity', 'active', { stage: 'qualified' })],
      GeoCitationRun: [fixtureObject('GeoCitationRun', 'gap', { measurementStatus: 'measured', entityGapSummary: text })],
      BuyerIntentCluster: [cluster],
    }, links: {
      'GeoCitationRun:gap:cluster': [cluster],
      'Opportunity:active:evidences': [1, 2].map(n => fixtureObject('Evidence', 'ev' + n, { kind: 'meeting_minutes', notes: text })),
    } });
    const synth = await synthesizeIntentClusterPainSignals({}, { objects });
    const crm = synth.sourceRows.find(row => row.confirmationState === 'provisional');
    const gsc = await resolveIntentClusterRefreshRow({ ...zeroObservation, query: text, impressions: 10 }, { objects });
    for (const field of [sanitizeIntentSignalText(text), crm.name, crm.buyerQuestion, ...crm.fanOutQueries,
      gsc.name, gsc.buyerQuestion, ...gsc.fanOutQueries, synth.geoCitationGapUpdates[0].latestGeoCitationGapSummary]) {
      assert.doesNotMatch(field, /020|7946|0123|138|0013|8000|zhang|[._]san/i, text);
      assert.match(field, /approval|审批/);
    }
  }
  for (const label of ['wx', 'WhatsApp', 'telegram id', 'LINE', '手机号', '电话号码', 'tel', 'mobile']) {
    assert.equal(sanitizeIntentSignalText(label + ': zhang_san_88 报关审批'), '报关审批');
  }
  const normal = '2026-12-14 pipeline governance ISO 27001 GB/T 22239-2019';
  assert.equal(sanitizeIntentSignalText(normal), normal);
  assert.doesNotMatch(sanitizeIntentSignalText('call 2026-12-14 or 138．0013．8000'), /2026|0013/);
});

test('登记客户名称先于联系方式完整脱敏，CRM 和 GSC 候选都不残留名称片段', async () => {
  for (const [name, topic] of [
    ['Bluewater Line', 'needs customs approval workflow automation'],
    ['Bluewater Line', 'phase_2 tracking api integration'],
    ['Zenith Mobile Banking Group', 'wants approval workflow governance'],
    ['Global Telematics Systems', 'requested freight audit workflow'],
  ]) {
    const objects = createMockObjectsGraph({ objectsByType: {
      Organization: [fixtureObject('Organization', 'org', { name, orgRole: 'client' })],
      CommunicationIntake: [1, 2].map(n => fixtureObject('CommunicationIntake', 'ci' + n, {
        triageState: 'signal_submitted', dataScope: 'company_internal', topicSummary: name + ' ' + topic,
      })),
    } });
    const { sourceRows } = await synthesizeIntentClusterPainSignals({}, { objects });
    assert.equal(sourceRows.length, 1);
    const query = name.toLowerCase() + ' ' + topic;
    const gsc = await resolveIntentClusterRefreshRow({ ...zeroObservation, query, impressions: 5 }, { objects });
    for (const row of [sourceRows[0], gsc]) {
      assert.equal(row.name, '[CAND] ' + topic);
      assert.deepEqual(row.fanOutQueries, [topic]);
      assert.doesNotMatch(row.buyerQuestion, /bluewater|line|zenith|mobile|banking|group|global|telematics|systems/i);
      assert.ok(row.buyerQuestion.includes(topic));
    }
  }
});

test('技术词、行业名和集成查询不会被当作联系方式', async () => {
  const objects = createMockObjectsGraph();
  for (const query of [
    'fleet telematics data integration', 'telematics api for logistics', 'agent telemetry pipeline',
    'telehealth workflow for hospital', 'telemedicine claims automation', 'telecommunications billing reconciliation',
    'telephony integration for crm', 'production line optimization with ai', 'assembly line automation',
    'line items reconciliation for erp', 'mobile banking compliance workflow', 'wechat integration for crm',
    'whatsapp business api integration', 'telegram integration for alerts', '企业微信 webhook 集成', '企业微信 OAuth2 登录',
    '企业微信: webhook 集成', 'smartphone: workflow integration', 'Bluewater Line', 'wechat2cloud integration',
  ]) {
    assert.equal(sanitizeIntentSignalText(query), query);
    const row = await resolveIntentClusterRefreshRow({ ...zeroObservation, query, impressions: 5 }, { objects });
    assert.deepEqual(row.fanOutQueries, [query]);
  }
});

test('空值、单字和采集器占位符不会误删正文', () => {
  for (const label of ['我', '未知', '飞书单聊', '飞书会话', '飞书邮件联系人', 'Gmail联系人', '外部联系人',
    '已过滤来源', '未知联系人', 'UNKNOWN', 'External Contact', '李']) {
    const text = label + ' 关注报关审批流程';
    assert.equal(sanitizeIntentSignalText(text, { peerLabels: [label] }), text);
  }
  assert.equal(sanitizeIntentSignalText('报关审批流程', { peerLabels: null }), '报关审批流程');
});

test('采集器组合标签中的单聊姓名、群成员和邮箱用户名不会进入候选', async () => {
  for (const [peerLabel, names] of [
    ['飞书单聊·赵雷鸣', '赵雷鸣'], ['飞书单聊·Zhao Leiming', 'Zhao Leiming'],
    ['ACME报关项目群（赵雷鸣、钱多多）', '赵雷鸣 钱多多'],
    ['微信群聊: ACME (赵雷鸣,钱多多/Zhao Leiming)', '钱多多 Zhao Leiming 赵雷鸣'],
    ['微信单聊-zhao.leiming', 'Zhao Leiming zhao.leiming'],
    ['飞书群聊·Bluewater Line', 'Bluewater Line phase_2'],
  ]) {
    const objects = createMockObjectsGraph({ objectsByType: {
      CommunicationIntake: [1, 2].map(n => fixtureObject('CommunicationIntake', 'ci' + n, {
        triageState: 'signal_submitted', dataScope: 'company_internal', peerLabel,
        topicSummary: names + ' 关注报关审批流程自动化方案',
      })),
    } });
    const { sourceRows } = await synthesizeIntentClusterPainSignals({}, { objects });
    assert.equal(sourceRows.length, 1, peerLabel);
    const [row] = sourceRows;
    assert.ok(row.fanOutQueries.length);
    for (const field of [row.name, row.buyerQuestion, ...row.fanOutQueries]) {
      assert.doesNotMatch(field, /赵雷鸣|钱多多|Zhao|Leiming|Bluewater/i, peerLabel);
      assert.match(field, /关注报关审批流程自动化方案/);
      if (names.includes('phase_2')) assert.match(field, /phase_2/);
    }
  }
});

test('未登记的 peerLabel 只对本条通信及其发出的证据脱敏', async () => {
  const text = 'Zhao Leiming asked for approval workflow governance in customs';
  for (const useEvidence of [false, true]) {
    const intakes = [0, 1].map(i => fixtureObject('CommunicationIntake', 'ci-peer-' + i, {
      triageState: 'signal_submitted', dataScope: 'company_internal', peerLabel: 'Zhao Leiming', topicSummary: text,
    }));
    const links = {};
    if (useEvidence) {
      links['Opportunity:active:evidences'] = intakes.map((ci, i) => {
        const ev = fixtureObject('Evidence', 'ev-peer-' + i, { kind: 'outreach_activity', notes: text });
        links['Evidence:' + ev.ref.id + ':sourceIntake'] = [ci];
        links['CommunicationIntake:' + ci.ref.id + ':emittedEvidence'] = [ev];
        return ev;
      });
    }
    const objects = createMockObjectsGraph({ objectsByType: {
      CommunicationIntake: intakes, Opportunity: [fixtureObject('Opportunity', 'active', { stage: 'qualified' })],
    }, links });
    const synth = await synthesizeIntentClusterPainSignals({}, { objects });
    assert.equal(synth.scannedPainSignals, 2);
    assert.equal(synth.sourceRows.length, 1);
    const [row] = synth.sourceRows;
    for (const field of [row.name, row.buyerQuestion, ...row.fanOutQueries]) {
      assert.doesNotMatch(field, /Zhao|Leiming/i);
      assert.match(field, /approval workflow/);
    }
  }
});

test('仅已成功且明确零输出的构建可在无索引事务时正常结束', async () => {
  for (const [build, expected] of [
    [{ state: 'succeeded', emittedRows: 0, indexTxIds: [] }, 'no_points'],
    [{ state: 'succeeded', emittedRows: 1, indexTxIds: [] }, 'unconfirmed'],
    [{ state: 'failed', emittedRows: 0, indexTxIds: [] }, 'unconfirmed'],
    [{ state: 'succeeded', emittedRows: 0 }, 'unconfirmed'],
    [{ state: 'succeeded', emittedRows: 0, indexTxIds: [null] }, 'unconfirmed'],
  ]) {
    const calls = [];
    const receipt = await ingestIntentClusterTspSeries({
      gatewayUrl: 'http://fixture.invalid', token: 'fixture', buildId: 'build',
      fetcher: async url => { calls.push(url); return Response.json(build); },
    });
    assert.deepEqual(calls, ['http://fixture.invalid/ontology/services/get_pipeline_build']);
    assert.equal(receipt.status, expected);
    assert.equal(receipt.errors.length, expected === 'no_points' ? 0 : 1);
    assert.equal(receipt.pointsIngested, 0);
  }
});

test('意图查询与扇出查询按 NFKC 去重', () => {
  assert.equal(normalizeIntentQuery('ＩＢＭ  workﬂow'), 'ibm workflow');
  assert.deepEqual(mergeFanOutQueries(['ＩＢＭ workﬂow'], ['ibm workflow', 'ＡＰＩ']), ['IBM workflow', 'API']);
});
