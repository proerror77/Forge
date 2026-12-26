import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkGrowthMachineryCompliance,
  evaluateGrowthReleaseDrift,
  isSourceObject,
  resolveAttestedDeployReceipt,
  shaPrefixMatches,
} from './implementation.mjs';
import { crmObjectTypes } from './ontology/crm-and-outreach.mjs';
import {
  buildSeoGeoEvaluationTrial,
  ensureSeoGeoChangeSubscription,
  SEO_GEO_CHANGE_SUBSCRIPTION,
  SEO_GEO_EVALUATION_SUITE_SPEC,
  SEO_GEO_OBJECT_SETS,
} from './deploy/activate-v080-seo-geo.mjs';
import {
  buildSuiteEvaluationChecks,
  requiredEvaluationSuitesForVersion,
} from './deploy/attest-release-bundle.mjs';
import {
  installSeoGeoExtractLaunchd,
  renderSeoGeoExtractPlist,
  SEO_GEO_EXTRACT_LABEL,
} from './deploy/install-seo-geo-extract-launchd.mjs';
import {
  CRM_FUNNEL_HEADERS,
  DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID,
  evaluateHreflangReciprocity,
  extractCrmFunnelLinks,
  extractGscSync,
  extractSeoGeoInputs,
  FEISHU_WEBSITE_INQUIRY_SAFE_FIELD_IDS,
  fetchFeishuWebsiteInquiries,
  gscPropertyCoversUrl,
  inspectGscUrls,
  loadFeishuWebsiteInquiriesConfig,
  mapGscUrlInspectionToIndexStatus,
  parseHtmlSeoSignals,
  parseSitemapUrls,
  parseValidIsoTimestamp,
  VALID_WEBPAGE_INDEX_STATUSES,
} from './sync/extract-seo-geo-inputs.mjs';

// ---------------------------------------------------------------------------
// Deliverable 2: Batched-Deploy Ancestor SHA Compliance Fix
// ---------------------------------------------------------------------------

function directHtml(url, body) {
  return Object.defineProperty(new Response(body, { headers: { 'content-type': 'text/html' } }), 'url', { value: url });
}

test('Deliverable 2: direct single-PR match clears release_drift', () => {
  const drift = evaluateGrowthReleaseDrift({
    hyp: {
      ref: { type: 'GrowthHypothesis', id: 'hyp-202612-pr39' },
      properties: {
        stage: 'deployed',
        mergeSha: '8d72c3ddaa5817634bc9bfdf0816655e750c2890',
        mergedAt: '2026-12-08T21:36:22Z',
        deployedAt: '2026-12-08T22:20:37Z',
      },
    },
    targetPage: {
      ref: { type: 'WebPage', id: 'page-en-guide-palantir-foundry-alternative-apac' },
      properties: { deployedSha: '8d72c3ddaa5817634bc9bfdf0816655e750c2890' },
    },
    linkedEvidences: [],
  });
  assert.equal(drift, null);
});

test('Deliverable 2: batched descendant deploy (pr36/pr38/pr39 @ 8d72c3dd) clears release_drift via BOTH direct property AND confirmed mdn_deploy_readback Evidence', async () => {
  const batchedSha = '8d72c3ddaa5817634bc9bfdf0816655e750c2890';
  const hypotheses = [
    // Exact live :4780 v0.8.0 shape for pr36 (no deployedSha property on hyp, confirmed mdn_deploy_readback Evidence linked)
    {
      ref: { type: 'GrowthHypothesis', id: 'hyp-202612-pr36' },
      properties: {
        stage: 'deployed',
        mergeSha: 'aa43c3a2937c1ff90973c431dd861a088d8167a6',
        occurredAt: '2026-12-08T22:00:16.872Z',
        deployedAt: '2026-12-08T22:20:37Z',
      },
    },
    // v0.8.1 persisted deployedSha shape for pr38
    {
      ref: { type: 'GrowthHypothesis', id: 'hyp-202612-pr38' },
      properties: {
        stage: 'deployed',
        mergeSha: '995089779c870e3b73c63c41e9202d26fd085275',
        mergedAt: '2026-12-08T20:27:44Z',
        deployedSha: batchedSha,
        deploymentEvidenceRef: 'cf-pages:090ce040-7805-4f4d-beaa-33fe5d710fb5',
        deployedAt: '2026-12-08T22:20:37Z',
      },
    },
    // Direct match for pr39
    {
      ref: { type: 'GrowthHypothesis', id: 'hyp-202612-pr39' },
      properties: {
        stage: 'deployed',
        mergeSha: batchedSha,
        mergedAt: '2026-12-08T21:36:22Z',
        deployedSha: batchedSha,
        deployedAt: '2026-12-08T22:20:37Z',
      },
    },
  ];
  const pages = [
    { ref: { type: 'WebPage', id: 'page-en-home' }, properties: { deployedSha: batchedSha, contentIdentity: 'brand_overview' } },
    { ref: { type: 'WebPage', id: 'page-en-guide-business-ontology-vs-rag' }, properties: { deployedSha: batchedSha, contentIdentity: 'architecture_guide' } },
    { ref: { type: 'WebPage', id: 'page-en-guide-palantir-foundry-alternative-apac' }, properties: { deployedSha: batchedSha, contentIdentity: 'architecture_guide' } },
  ];
  const evByHyp = new Map([
    [
      'hyp-202612-pr36',
      [
        {
          ref: { type: 'Evidence', id: 'ev-deploy-hyp-202612-pr36-8d72c3dd' },
          properties: {
            sourceSystem: 'mdn_deploy_readback',
            sourceId: `hyp-202612-pr36:${batchedSha}`,
            sourceVersion: `sha:${batchedSha}`,
            occurredAt: '2026-12-08T22:20:37Z',
            confirmationState: 'confirmed',
          },
        },
      ],
    ],
    ['hyp-202612-pr38', []],
    ['hyp-202612-pr39', []],
  ]);
  const pageByHyp = new Map([
    ['hyp-202612-pr36', [pages[0]]],
    ['hyp-202612-pr38', [pages[1]]],
    ['hyp-202612-pr39', [pages[2]]],
  ]);

  const mockObjects = {
    queryAll: async ({ type }) => {
      if (type === 'WebPage') return pages;
      if (type === 'GrowthHypothesis') return hypotheses;
      return [];
    },
    follow: async (objRef, link) => {
      if (link === 'targetPage') return pageByHyp.get(objRef.id) ?? [];
      if (link === 'evidences') return evByHyp.get(objRef.id) ?? [];
      return [];
    },
  };

  const result = await checkGrowthMachineryCompliance(
    { referenceTime: '2026-12-09T00:00:00Z' },
    { objects: mockObjects },
  );
  assert.equal(result.compliant, true);
  assert.equal(result.totalDrifts, 0);
  assert.deepEqual(result.drifts.release_drift, []);

  const receipt = resolveAttestedDeployReceipt(hypotheses[0], evByHyp.get('hyp-202612-pr36'));
  assert.equal(receipt?.source, 'deploy_readback_evidence');
  assert.equal(receipt?.attestedDeployedSha, batchedSha);
});

test('Deliverable 2: catches un-deployed pr_merged, rolled-back/mismatched page.deployedSha, missing page.deployedSha, and deployedAt < mergedAt', () => {
  // 1. Un-deployed pr_merged (even if page happens to carry a SHA)
  const unDeployed = evaluateGrowthReleaseDrift({
    hyp: {
      ref: { type: 'GrowthHypothesis', id: 'hyp-202612-undeployed' },
      properties: {
        stage: 'pr_merged',
        mergeSha: 'aa43c3a2937c1ff90973c431dd861a088d8167a6',
        mergedAt: '2026-12-08T16:08:14Z',
      },
    },
    targetPage: {
      ref: { type: 'WebPage', id: 'page-en-home' },
      properties: { deployedSha: 'aa43c3a2937c1ff90973c431dd861a088d8167a6' },
    },
  });
  assert.ok(unDeployed, 'Un-deployed pr_merged MUST be flagged as release_drift');
  assert.equal(unDeployed.stage, 'pr_merged');

  // 2. Rolled-back / unconfirmed overwrite on page.deployedSha
  const rolledBack = evaluateGrowthReleaseDrift({
    hyp: {
      ref: { type: 'GrowthHypothesis', id: 'hyp-202612-pr36' },
      properties: {
        stage: 'deployed',
        mergeSha: 'aa43c3a2937c1ff90973c431dd861a088d8167a6',
        mergedAt: '2026-12-08T16:08:14Z',
        deployedSha: '8d72c3ddaa5817634bc9bfdf0816655e750c2890',
        deployedAt: '2026-12-08T22:20:37Z',
      },
    },
    targetPage: {
      ref: { type: 'WebPage', id: 'page-en-home' },
      properties: { deployedSha: '0000000deadbeef' },
    },
  });
  assert.ok(rolledBack, 'Rolled-back page.deployedSha MUST be flagged as release_drift');
  assert.equal(rolledBack.attestedDeployedSha, '8d72c3ddaa5817634bc9bfdf0816655e750c2890');

  // 3. Missing page.deployedSha
  const missingPageSha = evaluateGrowthReleaseDrift({
    hyp: {
      ref: { type: 'GrowthHypothesis', id: 'hyp-202612-missing-sha' },
      properties: {
        stage: 'deployed',
        mergeSha: 'aa43c3a2937c1ff90973c431dd861a088d8167a6',
        deployedSha: '8d72c3ddaa5817634bc9bfdf0816655e750c2890',
        deployedAt: '2026-12-08T22:20:37Z',
      },
    },
    targetPage: {
      ref: { type: 'WebPage', id: 'page-en-home' },
      properties: {},
    },
  });
  assert.ok(missingPageSha, 'Missing page.deployedSha MUST be flagged');

  // 4. deployedAt < mergedAt
  const timeTravel = evaluateGrowthReleaseDrift({
    hyp: {
      ref: { type: 'GrowthHypothesis', id: 'hyp-202612-bad-timeline' },
      properties: {
        stage: 'deployed',
        mergeSha: '8d72c3ddaa5817634bc9bfdf0816655e750c2890',
        mergedAt: '2026-12-08T22:30:00Z',
        deployedSha: '8d72c3ddaa5817634bc9bfdf0816655e750c2890',
        deployedAt: '2026-12-08T22:20:37Z',
      },
    },
    targetPage: {
      ref: { type: 'WebPage', id: 'page-en-home' },
      properties: { deployedSha: '8d72c3ddaa5817634bc9bfdf0816655e750c2890' },
    },
  });
  assert.ok(timeTravel, 'deployedAt < mergedAt MUST be flagged as release_drift');
  assert.match(timeTravel.reason, /早于/);

  // 5. Unconfirmed mdn_deploy_readback Evidence MUST NOT clear drift
  const unconfirmedReceipt = evaluateGrowthReleaseDrift({
    hyp: {
      ref: { type: 'GrowthHypothesis', id: 'hyp-202612-unconf' },
      properties: {
        stage: 'deployed',
        mergeSha: 'aa43c3a2937c1ff90973c431dd861a088d8167a6',
        occurredAt: '2026-12-08T16:08:14Z',
        deployedAt: '2026-12-08T22:20:37Z',
      },
    },
    targetPage: {
      ref: { type: 'WebPage', id: 'page-en-home' },
      properties: { deployedSha: '8d72c3ddaa5817634bc9bfdf0816655e750c2890' },
    },
    linkedEvidences: [
      {
        ref: { type: 'Evidence', id: 'ev-deploy-hyp-202612-unconf-8d72c3dd' },
        properties: {
          sourceSystem: 'mdn_deploy_readback',
          sourceId: 'hyp-202612-unconf:8d72c3ddaa5817634bc9bfdf0816655e750c2890',
          sourceVersion: 'sha:8d72c3ddaa5817634bc9bfdf0816655e750c2890',
          confirmationState: 'provisional',
        },
      },
    ],
  });
  assert.ok(unconfirmedReceipt, 'Provisional deploy evidence MUST NOT clear batched-deploy drift');
  assert.equal(shaPrefixMatches('8d72c3dd', '8d72c3ddaa5817634bc9bfdf0816655e750c2890'), true);
  assert.equal(shaPrefixMatches('8d72c3dd', '995089779c870e3b73c63c41e9202d26fd085275'), false);
});

// ---------------------------------------------------------------------------
// Deliverable 1: Read-Only SEO/GEO Extractor & Launchd Template
// ---------------------------------------------------------------------------

test('Deliverable 1: sitemap parser, multi-line HTML canonical/hreflang parser, and reciprocity check', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <urlset>
    <url><loc>https://www.mandonothing.com/</loc></url>
    <url><loc>https://www.mandonothing.com/zh/</loc></url>
    <url><loc>https://evil.example.com/</loc></url>
  </urlset>`;
  assert.deepEqual(
    parseSitemapUrls(xml, 'https://www.mandonothing.com'),
    ['https://www.mandonothing.com/', 'https://www.mandonothing.com/zh/'],
  );

  const enHtml = `<head>
    <title>ManDoNothing</title>
    <meta name="robots" content="index, follow" />
    <link rel="canonical" href="https://www.mandonothing.com/" />
    <link rel="alternate" hreflang="en" href="https://www.mandonothing.com/" />
    <link
      rel="alternate"
      hreflang="zh-Hans"
      href="https://www.mandonothing.com/zh/"
    />
  </head>`;
  const zhHtml = `<head>
    <link rel="canonical" href="https://www.mandonothing.com/zh/" />
    <link rel="alternate" hreflang="en" href="https://www.mandonothing.com/" />
    <link rel="alternate" hreflang="zh-Hans" href="https://www.mandonothing.com/zh/" />
  </head>`;

  const enSig = parseHtmlSeoSignals(enHtml, 'https://www.mandonothing.com/');
  const zhSig = parseHtmlSeoSignals(zhHtml, 'https://www.mandonothing.com/zh/');
  assert.equal(enSig.canonicalOk, true);
  assert.equal(zhSig.canonicalOk, true);
  assert.equal(enSig.hreflangs.length, 2);

  const recMap = evaluateHreflangReciprocity(new Map([
    ['https://www.mandonothing.com/', { httpStatus: 200, hreflangs: enSig.hreflangs }],
    ['https://www.mandonothing.com/zh/', { httpStatus: 200, hreflangs: zhSig.hreflangs }],
  ]));
  assert.equal(recMap.get('https://www.mandonothing.com/'), true);
  assert.equal(recMap.get('https://www.mandonothing.com/zh/'), true);
});

test('Deliverable 1: extractGscSync preserves existing TSP and emits 0 rows on OAuth failure (never fabricates 0s)', async () => {
  const res = await extractGscSync({
    existingWebPages: [{ properties: { id: 'page-en-home', url: 'https://www.mandonothing.com/', path: '/' } }],
    sitemapUrls: ['https://www.mandonothing.com/'],
    tokenResolver: () => ({ ok: false, error: 'GSC OAuth token expired (invalid_grant)' }),
  });
  assert.equal(res.status, 'auth_unavailable');
  assert.equal(res.tspPreserved, true);
  assert.equal(res.dependencyId, 'dep-gsc-oauth');
  assert.deepEqual(res.rows, []);
  assert.deepEqual(res.tspPoints, []);

  // Also test HTTP 401 from GSC API
  const api401 = await extractGscSync({
    existingWebPages: [{ properties: { id: 'page-en-home', url: 'https://www.mandonothing.com/', path: '/' } }],
    sitemapUrls: ['https://www.mandonothing.com/'],
    tokenResolver: () => ({ ok: true, token: 'expired-token' }),
    fetcher: async () => new Response(JSON.stringify({ error: { message: 'Invalid Credentials' } }), { status: 401 }),
  });
  assert.equal(api401.status, 'auth_unavailable');
  assert.equal(api401.tspPreserved, true);
  assert.deepEqual(api401.rows, []);
  assert.deepEqual(api401.tspPoints, []);
  assert.equal(api401.urlInspection.status, 'skipped');
});

test('GSC URL Inspection: verdict & coverageState map strictly onto MDNCompany WebPage.indexStatus enum', () => {
  const validSet = new Set(VALID_WEBPAGE_INDEX_STATUSES);
  const cases = [
    [{ verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-09T08:52:09Z' }, undefined, 'indexed'],
    [{ verdict: 'PASS', coverageState: 'Indexed, not submitted in sitemap' }, undefined, 'indexed'],
    [{ verdict: 'PARTIAL', coverageState: 'Indexed, though blocked by robots.txt' }, undefined, 'indexed'],
    [{ verdict: 'NEUTRAL', coverageState: 'Discovered - currently not indexed' }, undefined, 'discovered_not_indexed'],
    [{ verdict: 'NEUTRAL', coverageState: '已发现 - 尚未编入索引' }, undefined, 'discovered_not_indexed'],
    [{ verdict: 'NEUTRAL', coverageState: 'Crawled - currently not indexed', lastCrawlTime: '2026-12-09T04:00:00Z' }, undefined, 'crawled_not_indexed'],
    [{ verdict: 'NEUTRAL', coverageState: '已抓取 - 尚未编入索引', lastCrawlTime: '2026-12-09T04:00:00Z' }, undefined, 'crawled_not_indexed'],
    [{ verdict: 'NEUTRAL', coverageState: 'URL is unknown to Google', pageFetchState: 'PAGE_FETCH_STATE_UNSPECIFIED' }, undefined, 'unknown'],
    [{ verdict: 'NEUTRAL', coverageState: 'Google 不知道该网址' }, undefined, 'unknown'],
    [{ verdict: 'NEUTRAL', coverageState: "Excluded by 'noindex' tag", indexingState: 'BLOCKED_BY_META_TAG' }, undefined, 'noindex_intended'],
    [{ verdict: 'NEUTRAL', indexingState: 'BLOCKED_BY_HTTP_HEADER' }, undefined, 'noindex_intended'],
    [{ verdict: 'FAIL', coverageState: "Submitted URL marked 'noindex'", indexingState: 'BLOCKED_BY_META_TAG', lastCrawlTime: '2026-12-09T02:00:00Z' }, { pageRole: 'decision_guide' }, 'crawled_not_indexed'],
    [{ verdict: 'FAIL', coverageState: "Submitted URL marked 'noindex'", indexingState: 'BLOCKED_BY_META_TAG' }, { pageRole: 'embed_noindex' }, 'noindex_intended'],
    [{ verdict: 'NEUTRAL', coverageState: 'Duplicate without user-selected canonical', lastCrawlTime: '2026-12-09T01:00:00Z' }, undefined, 'crawled_not_indexed'],
    [{ verdict: 'FAIL', coverageState: 'Server error (5xx)', lastCrawlTime: '2026-12-09T01:00:00Z' }, undefined, 'crawled_not_indexed'],
    [{ verdict: 'FAIL', coverageState: 'Submitted URL blocked by robots.txt', pageFetchState: 'BLOCKED_ROBOTS_TXT' }, undefined, 'unknown'],
    [{ verdict: 'NEUTRAL', coverageState: 'Blocked by robots.txt' }, undefined, 'unknown'],
  ];

  for (const [input, ctx, expected] of cases) {
    const mapped = mapGscUrlInspectionToIndexStatus(input, ctx);
    assert.equal(mapped, expected, `Unexpected mapping for ${JSON.stringify(input)}`);
    assert.ok(validSet.has(mapped), `Mapped value "${mapped}" MUST be in MDNCompany WebPage.indexStatus enum`);
  }

  // Unusable/missing verdicts return null so callers treat them as inspection failures/degraded
  assert.equal(mapGscUrlInspectionToIndexStatus(null), null);
  assert.equal(mapGscUrlInspectionToIndexStatus({}), null);
  assert.equal(mapGscUrlInspectionToIndexStatus({ verdict: 'VERDICT_UNSPECIFIED', coverageState: 'Unknown' }), null);
  assert.equal(mapGscUrlInspectionToIndexStatus({ verdict: 'SOMETHING_UNEXPECTED' }), null);
});

test('GSC URL Inspection: ISO8601 lastCrawlAt validation and gscPropertyCoversUrl checks', () => {
  assert.equal(parseValidIsoTimestamp('2026-12-09T08:52:09Z'), '2026-12-09T08:52:09Z');
  assert.equal(parseValidIsoTimestamp('2026-12-09T08:52:09.123456Z'), '2026-12-09T08:52:09.123456Z');
  assert.equal(parseValidIsoTimestamp('2026-12-09T16:52:09+08:00'), '2026-12-09T16:52:09+08:00');
  assert.equal(parseValidIsoTimestamp('2024-02-29T12:00:00Z'), '2024-02-29T12:00:00Z');

  // Invalid / missing / non-date-time / calendar rollover values must become empty string
  for (const bad of [
    null,
    undefined,
    '',
    '   ',
    12345,
    '2026-12-09',
    '2026-12-09T08:52:09',
    '2026-02-29T00:00:00Z',
    '2026-02-31T00:00:00Z',
    '2026-12-09T25:00:00Z',
    '2026-12-09T08:52:09+25:00',
    'not-a-timestamp',
  ]) {
    assert.equal(parseValidIsoTimestamp(bad), '', `Expected invalid timestamp ${JSON.stringify(bad)} to normalize to ""`);
  }

  assert.equal(gscPropertyCoversUrl('sc-domain:mandonothing.com', 'https://www.mandonothing.com/guides/business-ontology-vs-rag/'), true);
  assert.equal(gscPropertyCoversUrl('sc-domain:mandonothing.com', 'https://mandonothing.com/'), true);
  assert.equal(gscPropertyCoversUrl('SC-DOMAIN:MANDONOTHING.COM', 'https://www.mandonothing.com/about/'), true);
  assert.equal(gscPropertyCoversUrl('sc-domain:mandonothing.com', 'https://evil-mandonothing.com/'), false);
  assert.equal(gscPropertyCoversUrl('https://www.mandonothing.com/', 'https://www.mandonothing.com/about/'), true);
  assert.equal(gscPropertyCoversUrl('https://WWW.MANDONOTHING.COM/', 'https://www.mandonothing.com/about/'), true);
  assert.equal(gscPropertyCoversUrl('https://www.mandonothing.com', 'https://www.mandonothing.com/about/'), true);
  // Host spoofing & path-segment boundary spoofing MUST be rejected
  assert.equal(gscPropertyCoversUrl('https://www.mandonothing.com', 'https://www.mandonothing.com.evil.com/'), false);
  assert.equal(gscPropertyCoversUrl('https://www.mandonothing.com/guides', 'https://www.mandonothing.com/guides/a/'), true);
  assert.equal(gscPropertyCoversUrl('https://www.mandonothing.com/guides', 'https://www.mandonothing.com/guides-evil/'), false);
  assert.equal(gscPropertyCoversUrl('https://www.mandonothing.com/', 'https://other.example.com/about/'), false);
  assert.equal(gscPropertyCoversUrl('https://www.mandonothing.com/', 'http://www.mandonothing.com/about/'), false);
  // Non-http/https schemes MUST be rejected
  assert.equal(gscPropertyCoversUrl('sc-domain:mandonothing.com', 'ftp://www.mandonothing.com/'), false);
  assert.equal(gscPropertyCoversUrl('sc-domain:mandonothing.com', 'javascript:alert(1)'), false);
  assert.equal(gscPropertyCoversUrl('ftp://www.mandonothing.com/', 'ftp://www.mandonothing.com/about/'), false);
  assert.equal(gscPropertyCoversUrl('file:///etc/', 'file:///etc/passwd'), false);
});

test('GSC URL Inspection: merges indexStatus & lastCrawlAt with 7d/28d Search Analytics + TSP while preserving /hyperframes/* isolation', async () => {
  const inspectedUrls = [];
  const urls = {
    guideOnt: 'https://www.mandonothing.com/guides/business-ontology-vs-rag/',
    guideApac: 'https://www.mandonothing.com/guides/palantir-foundry-alternative-apac/',
    guideSafe: 'https://www.mandonothing.com/guides/ai-agent-erp-crm-writeback-safety/',
    guideDisc: 'https://www.mandonothing.com/practice/auto-claims/',
    hyperLeak1: 'https://www.mandonothing.com/hyperframes/enterprise-ontology/',
    hyperLeak2: 'https://www.mandonothing.com/hyperframes/operating-layer-concept',
  };

  const existingWebPages = [
    {
      properties: {
        id: 'page-en-guide-business-ontology-vs-rag',
        name: 'Business Ontology vs RAG (EN)',
        url: urls.guideOnt,
        path: '/guides/business-ontology-vs-rag/',
        locale: 'en',
        pageRole: 'decision_guide',
        contentIdentity: 'architecture_guide',
        indexStatus: 'unknown',
      },
    },
    {
      properties: {
        id: 'page-en-guide-palantir-foundry-alternative-apac',
        name: 'Palantir Foundry Alternative APAC (EN)',
        url: urls.guideApac,
        path: '/guides/palantir-foundry-alternative-apac/',
        locale: 'en',
        pageRole: 'decision_guide',
        contentIdentity: 'architecture_guide',
        indexStatus: 'unknown',
      },
    },
    {
      properties: {
        id: 'page-en-guide-ai-agent-erp-crm-writeback-safety',
        name: 'AI Agent ERP/CRM Write-Back Safety (EN)',
        url: urls.guideSafe,
        path: '/guides/ai-agent-erp-crm-writeback-safety/',
        locale: 'en',
        pageRole: 'decision_guide',
        contentIdentity: 'architecture_guide',
        indexStatus: 'unknown',
      },
    },
    {
      properties: {
        id: 'page-en-practice-auto-claims',
        name: 'Auto Claims (EN)',
        url: urls.guideDisc,
        path: '/practice/auto-claims/',
        locale: 'en',
        pageRole: 'p2_vertical',
        contentIdentity: 'workflow_demo',
        indexStatus: 'unknown',
      },
    },
  ];

  const mockFetcher = async (endpoint, init) => {
    const body = JSON.parse(init.body);
    if (endpoint.includes('/searchAnalytics/query')) {
      const is7d = body.startDate === '2026-12-01';
      return Response.json({
        rows: is7d
          ? [
              { keys: [urls.guideOnt], impressions: 14, clicks: 2, position: 6.25 },
              { keys: [urls.hyperLeak1], impressions: 3, clicks: 0, position: 12 },
            ]
          : [
              { keys: [urls.guideOnt], impressions: 40, clicks: 5, position: 7.1 },
              { keys: [urls.guideApac], impressions: 9, clicks: 1, position: 11.4 },
              { keys: [urls.hyperLeak1], impressions: 8, clicks: 0, position: 13 },
              { keys: [urls.hyperLeak2], impressions: 2, clicks: 0, position: 18 },
            ],
      });
    }
    if (endpoint.includes('/urlInspection/index:inspect')) {
      inspectedUrls.push(body.inspectionUrl);
      assert.equal(body.siteUrl, 'sc-domain:mandonothing.com');
      assert.equal(body.languageCode, 'en-US');
      if (body.inspectionUrl === urls.guideOnt) {
        return Response.json({
          inspectionResult: {
            indexStatusResult: {
              verdict: 'PASS',
              coverageState: 'Submitted and indexed',
              lastCrawlTime: '2026-12-09T08:52:09Z',
            },
          },
        });
      }
      if (body.inspectionUrl === urls.guideApac) {
        return Response.json({
          inspectionResult: {
            indexStatusResult: {
              verdict: 'PASS',
              coverageState: 'Submitted and indexed',
              lastCrawlTime: '2026-12-09T09:52:01Z',
            },
          },
        });
      }
      if (body.inspectionUrl === urls.guideSafe) {
        return Response.json({
          inspectionResult: {
            indexStatusResult: {
              verdict: 'NEUTRAL',
              coverageState: 'URL is unknown to Google',
              pageFetchState: 'PAGE_FETCH_STATE_UNSPECIFIED',
            },
          },
        });
      }
      if (body.inspectionUrl === urls.guideDisc) {
        return Response.json({
          inspectionResult: {
            indexStatusResult: {
              verdict: 'NEUTRAL',
              coverageState: 'Discovered - currently not indexed',
            },
          },
        });
      }
    }
    throw new Error(`Unexpected request to ${endpoint}`);
  };

  const res = await extractGscSync({
    existingWebPages,
    sitemapUrls: [urls.guideOnt, urls.guideApac, urls.guideSafe, urls.guideDisc],
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    tokenResolver: () => ({ ok: true, token: 'SECRET_TOKEN_SHOULD_NOT_LEAK', source: 'env' }),
    fetcher: mockFetcher,
    urlInspectionRetryBaseDelayMs: 0,
    now: new Date('2026-12-10T00:40:00Z'),
  });

  assert.equal(res.status, 'measured');
  assert.equal(res.warning, null);
  assert.equal(res.tspPreserved, true);
  assert.equal(res.stats.rowsEmitted, 6);
  assert.equal(res.stats.measuredPages7d, 2);
  assert.equal(res.stats.measuredPages28d, 4);
  assert.equal(res.stats.unregisteredLeakedUrls, 2);

  // /hyperframes/* leaks MUST NOT be inspected (even if a /hyperframes/* URL were accidentally in sitemapUrls)!
  assert.deepEqual([...inspectedUrls].sort(), [urls.guideSafe, urls.guideOnt, urls.guideApac, urls.guideDisc].sort());

  // Regression check: authoritative URL Inspection verdict overrides stale 28d impressions AND /hyperframes/* in sitemapUrls stays isolated
  const regRes = await extractGscSync({
    existingWebPages: [
      { properties: { id: 'page-en-ontology', url: 'https://www.mandonothing.com/ontology/', path: '/ontology/', indexStatus: 'indexed', lastCrawlAt: '2026-12-08T01:00:00Z' } },
    ],
    sitemapUrls: ['https://www.mandonothing.com/ontology/', urls.hyperLeak1],
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    tokenResolver: () => ({ ok: true, token: 'REG_TOKEN', source: 'env' }),
    urlInspectionMaxRetries: 0,
    fetcher: async (endpoint, init) => {
      const body = JSON.parse(init.body);
      if (endpoint.includes('/searchAnalytics/query')) {
        return Response.json({
          rows: [
            { keys: ['https://www.mandonothing.com/ontology/'], impressions: 25, clicks: 3, position: 5.0 },
            { keys: [urls.hyperLeak1], impressions: 4, clicks: 0, position: 15.0 },
          ],
        });
      }
      assert.equal(body.inspectionUrl, 'https://www.mandonothing.com/ontology/', '/hyperframes/* MUST never be inspected even if in sitemapUrls');
      return Response.json({
        inspectionResult: {
          indexStatusResult: {
            verdict: 'NEUTRAL',
            coverageState: 'Crawled - currently not indexed',
            lastCrawlTime: '2026-12-09T07:00:00Z',
          },
        },
      });
    },
    now: new Date('2026-12-10T00:40:00Z'),
  });
  const regById = new Map(regRes.rows.map(r => [r.id, r]));
  assert.equal(regById.get('page-en-ontology').indexStatus, 'crawled_not_indexed');
  assert.equal(regById.get('page-en-ontology').lastCrawlAt, '2026-12-09T07:00:00Z');
  assert.equal(regById.get('page-en-hyperframes-enterprise-ontology').inSitemap, false);
  assert.equal(regById.get('page-en-hyperframes-enterprise-ontology').indexStatus, 'unknown');
  assert.equal(regById.get('page-en-hyperframes-enterprise-ontology').gsc_impressions_7d, '');
  assert.equal(regRes.stats.unregisteredLeakedUrls, 1);

  const byId = new Map(res.rows.map(r => [r.id, r]));
  assert.equal(byId.get('page-en-guide-business-ontology-vs-rag').indexStatus, 'indexed');
  assert.equal(byId.get('page-en-guide-business-ontology-vs-rag').lastCrawlAt, '2026-12-09T08:52:09Z');
  assert.equal(byId.get('page-en-guide-palantir-foundry-alternative-apac').indexStatus, 'indexed');
  assert.equal(byId.get('page-en-guide-palantir-foundry-alternative-apac').lastCrawlAt, '2026-12-09T09:52:01Z');
  assert.equal(byId.get('page-en-guide-ai-agent-erp-crm-writeback-safety').indexStatus, 'unknown');
  assert.equal(byId.get('page-en-guide-ai-agent-erp-crm-writeback-safety').lastCrawlAt, '');
  assert.equal(byId.get('page-en-practice-auto-claims').indexStatus, 'discovered_not_indexed');
  assert.equal(byId.get('page-en-practice-auto-claims').lastCrawlAt, '');

  // /hyperframes/* rows stay isolated: inSitemap=false, indexStatus=unknown, lastCrawlAt='', zero TSP descriptors
  const hyper1 = byId.get('page-en-hyperframes-enterprise-ontology');
  assert.equal(hyper1.inSitemap, false);
  assert.equal(hyper1.indexStatus, 'unknown');
  assert.equal(hyper1.lastCrawlAt, '');
  assert.equal(hyper1.gsc_impressions_7d, '');
  assert.equal(hyper1.gsc_impressions_28d, '');

  // TSP points emitted ONLY for sitemap-registered pages actually observed in Search Analytics (3 for 7d guideOnt + 1 for 28d guideOnt + 1 for 28d guideApac = 5)
  assert.equal(res.tspPoints.length, 5);
  assert.ok(res.tspPoints.every(p => !p.seriesId.includes('hyperframes')));

  assert.equal(res.urlInspection.status, 'measured');
  assert.equal(res.urlInspection.targetUrls, 4);
  assert.equal(res.urlInspection.inspected, 4);
  assert.equal(res.urlInspection.failed, 0);
  assert.equal(res.urlInspection.indexed, 2);
  assert.equal(res.urlInspection.nonIndexed, 2);
  assert.equal(res.urlInspection.withLastCrawlAt, 2);
  assert.deepEqual(res.urlInspection.statusBreakdown, {
    indexed: 2,
    discovered_not_indexed: 1,
    crawled_not_indexed: 0,
    unknown: 1,
    noindex_intended: 0,
    unmeasured: 0,
  });
  assert.ok(!JSON.stringify(res).includes('SECRET_TOKEN_SHOULD_NOT_LEAK'));
});

test('GSC URL Inspection: retries 429/5xx, respects bounded concurrency, and enforces time budget cap', async () => {
  // 1. Retry on 429 + 503 then succeed on attempt 3
  let attempts = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const retryRes = await inspectGscUrls({
    urls: [
      'https://www.mandonothing.com/',
      'https://www.mandonothing.com/about/',
      'https://www.mandonothing.com/ontology/',
      'https://www.mandonothing.com/privacy/',
      'https://www.mandonothing.com/terms/',
    ],
    siteUrl: 'https://www.mandonothing.com/',
    gscProperty: 'sc-domain:mandonothing.com',
    token: 'RETRY_SECRET_TOKEN',
    concurrency: 2,
    maxRetries: 2,
    retryBaseDelayMs: 0,
    fetcher: async (_url, init) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(r => setTimeout(r, 5));
      try {
        const { inspectionUrl } = JSON.parse(init.body);
        if (inspectionUrl === 'https://www.mandonothing.com/') {
          attempts += 1;
          if (attempts === 1) {
            return new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }), {
              status: 429,
              headers: { 'Retry-After': '0' },
            });
          }
          if (attempts === 2) {
            return new Response(JSON.stringify({ error: { message: 'Backend 503' } }), { status: 503 });
          }
        }
        return Response.json({
          inspectionResult: {
            indexStatusResult: {
              verdict: 'PASS',
              coverageState: 'Submitted and indexed',
              lastCrawlTime: '2026-12-09T08:00:00Z',
            },
          },
        });
      } finally {
        inFlight -= 1;
      }
    },
  });
  assert.equal(retryRes.status, 'measured');
  assert.equal(retryRes.inspected, 5);
  assert.equal(retryRes.failed, 0);
  assert.equal(retryRes.retries, 2);
  assert.ok(maxInFlight <= 2, `Concurrency cap violated: maxInFlight=${maxInFlight}`);

  // 2. Budget cap stops cleanly when wall clock exceeds budgetMs
  let fakeClock = 1_000;
  const budgetRes = await inspectGscUrls({
    urls: [
      'https://www.mandonothing.com/',
      'https://www.mandonothing.com/about/',
      'https://www.mandonothing.com/ontology/',
    ],
    siteUrl: 'https://www.mandonothing.com/',
    gscProperty: 'sc-domain:mandonothing.com',
    token: 'BUDGET_TOKEN',
    concurrency: 1,
    budgetMs: 1_500,
    nowMsFn: () => fakeClock,
    fetcher: async () => {
      fakeClock += 2_000;
      return Response.json({
        inspectionResult: {
          indexStatusResult: {
            verdict: 'PASS',
            coverageState: 'Submitted and indexed',
            lastCrawlTime: '2026-12-09T08:00:00Z',
          },
        },
      });
    },
  });
  assert.equal(budgetRes.status, 'partial');
  assert.equal(budgetRes.inspected, 1);
  assert.equal(budgetRes.failed, 2);
  assert.equal(budgetRes.resultsByUrl.get('https://www.mandonothing.com/about/').reason, 'budget_exceeded');
});

test('GSC URL Inspection: partial and total URL Inspection failures degrade gracefully without losing Search Analytics or TSP', async () => {
  const uOk = 'https://www.mandonothing.com/';
  const uExisting = 'https://www.mandonothing.com/about/';
  const uImpressions = 'https://www.mandonothing.com/ontology/';
  const uUnknown = 'https://www.mandonothing.com/guides/ai-agent-erp-crm-writeback-safety/';

  const existingWebPages = [
    { properties: { id: 'page-en-home', url: uOk, path: '/', indexStatus: 'unknown' } },
    { properties: { id: 'page-en-about', url: uExisting, path: '/about/', indexStatus: 'indexed', lastCrawlAt: '2026-12-08T04:00:00Z' } },
    { properties: { id: 'page-en-ontology', url: uImpressions, path: '/ontology/', indexStatus: 'unknown' } },
    { properties: { id: 'page-en-guide-ai-agent-erp-crm-writeback-safety', url: uUnknown, path: '/guides/ai-agent-erp-crm-writeback-safety/', indexStatus: 'unknown' } },
  ];

  // 1. Partial failure (1 PASS with invalid lastCrawlTime ignored + 3 URL Inspection failures)
  const partial = await extractGscSync({
    existingWebPages,
    sitemapUrls: [uOk, uExisting, uImpressions, uUnknown],
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    tokenResolver: () => ({ ok: true, token: 'PARTIAL_SECRET_TOKEN', source: 'env' }),
    urlInspectionMaxRetries: 1,
    urlInspectionRetryBaseDelayMs: 0,
    fetcher: async (endpoint, init) => {
      const body = JSON.parse(init.body);
      if (endpoint.includes('/searchAnalytics/query')) {
        return Response.json({
          rows: [
            { keys: [uOk], impressions: 10, clicks: 1, position: 4.5 },
            { keys: [uImpressions], impressions: 6, clicks: 0, position: 9.0 },
          ],
        });
      }
      if (body.inspectionUrl === uOk) {
        return Response.json({
          inspectionResult: {
            indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: 'bad-timestamp' },
          },
        });
      }
      if (body.inspectionUrl === uExisting) {
        return new Response(JSON.stringify({ error: { message: 'Quota exceeded for PARTIAL_SECRET_TOKEN' } }), { status: 429 });
      }
      if (body.inspectionUrl === uImpressions) {
        return new Response(JSON.stringify({ error: { message: 'Internal error' } }), { status: 500 });
      }
      const err = new Error('The operation timed out');
      err.name = 'TimeoutError';
      throw err;
    },
    now: new Date('2026-12-10T00:40:00Z'),
  });

  assert.equal(partial.status, 'measured');
  assert.equal(partial.tspPreserved, true);
  assert.equal(partial.stats.rowsEmitted, 4);
  assert.equal(partial.tspPoints.length, 8); // 2 pages * (3 7d + 1 28d)
  assert.equal(partial.urlInspection.status, 'partial');
  assert.equal(partial.urlInspection.inspected, 1);
  assert.equal(partial.urlInspection.failed, 3);
  assert.equal(partial.urlInspection.invalidLastCrawlTime, 1);
  assert.equal(partial.urlInspection.degradedFromExisting, 1);
  assert.equal(partial.urlInspection.degradedFromImpressions, 1);
  assert.equal(partial.urlInspection.degradedToUnknown, 1);
  assert.ok(partial.warning && partial.warning.includes('3/4'));
  assert.ok(!JSON.stringify(partial).includes('PARTIAL_SECRET_TOKEN'), 'Secret token MUST never appear in warnings/output');

  const pById = new Map(partial.rows.map(r => [r.id, r]));
  assert.equal(pById.get('page-en-home').indexStatus, 'indexed');
  assert.equal(pById.get('page-en-home').lastCrawlAt, ''); // Invalid timestamp rejected!
  assert.equal(pById.get('page-en-about').indexStatus, 'indexed');
  assert.equal(pById.get('page-en-about').lastCrawlAt, '2026-12-08T04:00:00Z'); // Existing valid timestamp preserved!
  assert.equal(pById.get('page-en-ontology').indexStatus, 'indexed'); // Safe fallback from positive impressions!
  assert.equal(pById.get('page-en-ontology').lastCrawlAt, ''); // NEVER fabricated!
  assert.equal(pById.get('page-en-guide-ai-agent-erp-crm-writeback-safety').indexStatus, 'unknown');
  assert.equal(pById.get('page-en-guide-ai-agent-erp-crm-writeback-safety').lastCrawlAt, '');

  // 2. Total URL Inspection failure (HTTP 403 on all URLs, VERDICT_UNSPECIFIED, and gscProperty mismatch)
  const tmpDir = mkdtempSync(join(tmpdir(), 'mdn-seo-geo-total-fail-'));
  try {
    const totalFail = await extractGscSync({
      existingWebPages,
      sitemapUrls: [uOk, uExisting, uImpressions, uUnknown],
      gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
      tokenResolver: () => ({ ok: true, token: 'TOTAL_FAIL_TOKEN', source: 'env' }),
      urlInspectionMaxRetries: 0,
      fetcher: async endpoint => {
        if (endpoint.includes('/searchAnalytics/query')) {
          return Response.json({ rows: [{ keys: [uImpressions], impressions: 7, clicks: 1, position: 8.1 }] });
        }
        return new Response(JSON.stringify({ error: { message: 'insufficientPermissions' } }), { status: 403 });
      },
      now: new Date('2026-12-10T00:40:00Z'),
    });
    assert.equal(totalFail.status, 'measured');
    assert.equal(totalFail.tspPreserved, true);
    assert.equal(totalFail.stats.rowsEmitted, 4);
    assert.equal(totalFail.tspPoints.length, 4);
    assert.equal(totalFail.urlInspection.status, 'unavailable');
    assert.equal(totalFail.urlInspection.inspected, 0);
    assert.equal(totalFail.urlInspection.failed, 4);
    assert.equal(totalFail.urlInspection.degradedFromExisting, 1);
    assert.equal(totalFail.urlInspection.degradedFromImpressions, 1);
    assert.equal(totalFail.urlInspection.degradedToUnknown, 2);

    // Unusable verdict (VERDICT_UNSPECIFIED) and gscProperty mismatch must also degrade cleanly
    const unspecified = await extractGscSync({
      existingWebPages: [existingWebPages[2]],
      sitemapUrls: [uImpressions],
      gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
      tokenResolver: () => ({ ok: true, token: 'UNSPEC_TOKEN', source: 'env' }),
      fetcher: async endpoint => {
        if (endpoint.includes('/searchAnalytics/query')) {
          return Response.json({ rows: [{ keys: [uImpressions], impressions: 5, clicks: 0, position: 10 }] });
        }
        return Response.json({ inspectionResult: { indexStatusResult: { verdict: 'VERDICT_UNSPECIFIED' } } });
      },
      now: new Date('2026-12-10T00:40:00Z'),
    });
    assert.equal(unspecified.urlInspection.status, 'unavailable');
    assert.equal(unspecified.urlInspection.failed, 1);
    assert.equal(unspecified.urlInspection.degradedFromImpressions, 1);
    assert.equal(unspecified.rows[0].indexStatus, 'indexed');
    assert.equal(unspecified.rows[0].lastCrawlAt, '');

    const propMismatch = await extractGscSync({
      existingWebPages: [existingWebPages[3]],
      sitemapUrls: [uUnknown],
      gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:elsewhere.example' },
      tokenResolver: () => ({ ok: true, token: 'MISMATCH_TOKEN', source: 'env' }),
      fetcher: async endpoint => {
        if (endpoint.includes('/searchAnalytics/query')) {
          return Response.json({ rows: [] });
        }
        throw new Error('Should not invoke urlInspection when gscProperty does not cover siteUrl');
      },
      now: new Date('2026-12-10T00:40:00Z'),
    });
    assert.equal(propMismatch.status, 'measured');
    assert.equal(propMismatch.urlInspection.status, 'unavailable');
    assert.equal(propMismatch.urlInspection.failed, 1);
    assert.equal(propMismatch.urlInspection.degradedToUnknown, 1);
    assert.equal(propMismatch.rows[0].indexStatus, 'unknown');

    // Also verify extractSeoGeoInputs propagates urlInspection degraded status -> overallStatus 'ok_with_warnings' & writes CSV
    const degradedReceipt = await extractSeoGeoInputs({
      outputDir: join(tmpDir, 'inputs-degraded'),
      statusFile: join(tmpDir, 'status-degraded.json'),
      skipGateway: false,
      token: 'operator',
      skipCrawl: true,
      skipFunnel: true,
      gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
      gscTokenResolver: () => ({ ok: true, token: 'TOTAL_FAIL_TOKEN', source: 'env' }),
      urlInspectionMaxRetries: 0,
      fetcher: async (endpoint, init) => {
        if (endpoint.includes('/ontology/query')) {
          const req = JSON.parse(init.body);
          return Response.json({ items: req.query.type === 'WebPage' ? existingWebPages : [] });
        }
        if (endpoint.includes('/searchAnalytics/query')) {
          return Response.json({ rows: [{ keys: [uImpressions], impressions: 7, clicks: 1, position: 8.1 }] });
        }
        return new Response(JSON.stringify({ error: { message: 'insufficientPermissions' } }), { status: 403 });
      },
      now: new Date('2026-12-10T00:40:00Z'),
    });
    assert.equal(degradedReceipt.status, 'ok_with_warnings');
    assert.equal(degradedReceipt.gsc.status, 'measured');
    assert.equal(degradedReceipt.gsc.tspPreserved, true);
    assert.equal(degradedReceipt.gsc.urlInspection.status, 'unavailable');
    assert.equal(degradedReceipt.gsc.urlInspection.failed, 4);
    const csvText = readFileSync(join(tmpDir, 'inputs-degraded', 'mdn_gsc_sync.csv'), 'utf8');
    assert.equal(csvText.trim().split('\n').length, 5); // header + 4 rows
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GSC URL Inspection regression [P1 #1]: disambiguates colliding trailing-slash variant IDs while preserving canonical & non-colliding /hyperframes/* IDs', async () => {
  const canonicalAbout = 'https://www.mandonothing.com/about/';
  const variantAbout = 'https://www.mandonothing.com/about';
  const hyper1 = 'https://www.mandonothing.com/hyperframes/enterprise-ontology/';
  const hyper2a = 'https://www.mandonothing.com/hyperframes/operating-layer-concept';
  const hyper2b = 'https://www.mandonothing.com/hyperframes/operating-layer-concept/';
  const inspectedUrls = [];

  const res = await extractGscSync({
    existingWebPages: [
      {
        properties: {
          id: 'page-en-about',
          name: 'About ManDoNothing (EN)',
          url: canonicalAbout,
          path: '/about/',
          locale: 'en',
          pageRole: 'about_legal',
          contentIdentity: 'brand_overview',
          indexStatus: 'unknown',
        },
      },
    ],
    sitemapUrls: [canonicalAbout],
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    tokenResolver: () => ({ ok: true, token: 'COLLISION_TOKEN', source: 'env' }),
    urlInspectionMaxRetries: 0,
    fetcher: async (endpoint, init) => {
      const body = JSON.parse(init.body);
      if (endpoint.includes('/searchAnalytics/query')) {
        return Response.json({
          rows: [
            { keys: [variantAbout], impressions: 4, clicks: 0, position: 8.5 },
            { keys: [canonicalAbout], impressions: 12, clicks: 2, position: 4.1 },
            { keys: [hyper1], impressions: 3, clicks: 0, position: 15 },
            { keys: [hyper2a], impressions: 2, clicks: 0, position: 18 },
            { keys: [hyper2b], impressions: 1, clicks: 0, position: 19 },
          ],
        });
      }
      inspectedUrls.push(body.inspectionUrl);
      return Response.json({
        inspectionResult: {
          indexStatusResult: {
            verdict: 'PASS',
            coverageState: 'Submitted and indexed',
            lastCrawlTime: '2026-12-09T08:00:00Z',
          },
        },
      });
    },
    now: new Date('2026-12-10T00:40:00Z'),
  });

  // Strictly 0 duplicate primary-key IDs across ALL emitted CSV rows
  assert.equal(res.rows.length, 5);
  const ids = res.rows.map(r => r.id);
  assert.equal(new Set(ids).size, res.rows.length, `Duplicate IDs emitted: ${JSON.stringify(ids)}`);

  // Only canonical inSitemap URL was sent to URL Inspection
  assert.deepEqual(inspectedUrls, [canonicalAbout]);

  // Canonical row keeps exact ID 'page-en-about', indexStatus='indexed', lastCrawlAt, and TSP descriptors
  const canonicalRow = res.rows.find(r => r.url === canonicalAbout);
  assert.ok(canonicalRow);
  assert.equal(canonicalRow.id, 'page-en-about');
  assert.equal(canonicalRow.inSitemap, true);
  assert.equal(canonicalRow.indexStatus, 'indexed');
  assert.equal(canonicalRow.lastCrawlAt, '2026-12-09T08:00:00Z');
  assert.ok(canonicalRow.gsc_impressions_7d.includes('page-en-about:gsc_impressions_7d'));

  // Colliding non-sitemap variant (/about) is deterministically disambiguated and NEVER collides with canonical ID
  const variantRow = res.rows.find(r => r.url === variantAbout);
  assert.ok(variantRow);
  assert.notEqual(variantRow.id, 'page-en-about');
  assert.match(variantRow.id, /^page-en-about-var-[0-9a-f]{8}$/);
  assert.equal(variantRow.inSitemap, false);
  assert.equal(variantRow.indexStatus, 'unknown');
  assert.equal(variantRow.lastCrawlAt, '');
  assert.equal(variantRow.gsc_impressions_7d, '');

  // Non-colliding /hyperframes/* row preserves its exact ID; colliding /hyperframes/* pair gets unique IDs
  const hyper1Row = res.rows.find(r => r.url === hyper1);
  assert.equal(hyper1Row.id, 'page-en-hyperframes-enterprise-ontology');
  const hyper2aRow = res.rows.find(r => r.url === hyper2a);
  const hyper2bRow = res.rows.find(r => r.url === hyper2b);
  assert.equal(hyper2aRow.id, 'page-en-hyperframes-operating-layer-concept');
  assert.match(hyper2bRow.id, /^page-en-hyperframes-operating-layer-concept-var-[0-9a-f]{8}$/);
});

test('GSC URL Inspection regression [P1 #2]: sanitizes invalid legacy existing.indexStatus across all fallback & leak paths', async () => {
  const validSet = new Set(VALID_WEBPAGE_INDEX_STATUSES);
  const uNoImp = 'https://www.mandonothing.com/guides/a/';
  const uWithImp = 'https://www.mandonothing.com/guides/b/';
  const uVerified = 'https://www.mandonothing.com/guides/c/';
  const uLeaked = 'https://www.mandonothing.com/legacy-unlisted/';

  const existingWebPages = [
    { properties: { id: 'page-en-guides-a', url: uNoImp, path: '/guides/a/', indexStatus: 'BOGUS_LEGACY_STATUS' } },
    { properties: { id: 'page-en-guides-b', url: uWithImp, path: '/guides/b/', indexStatus: 'BOGUS_LEGACY_STATUS' } },
    { properties: { id: 'page-en-guides-c', url: uVerified, path: '/guides/c/', indexStatus: 'BOGUS_LEGACY_STATUS' } },
    { properties: { id: 'page-en-legacy-unlisted', url: uLeaked, path: '/legacy-unlisted/', indexStatus: 'BOGUS_LEGACY_STATUS', lastCrawlAt: '2026-12-01T00:00:00Z' } },
  ];

  const res = await extractGscSync({
    existingWebPages,
    sitemapUrls: [uNoImp, uWithImp, uVerified],
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    tokenResolver: () => ({ ok: true, token: 'BOGUS_GUARD_TOKEN', source: 'env' }),
    urlInspectionMaxRetries: 0,
    fetcher: async (endpoint, init) => {
      const body = JSON.parse(init.body);
      if (endpoint.includes('/searchAnalytics/query')) {
        return Response.json({ rows: [{ keys: [uWithImp], impressions: 5, clicks: 1, position: 6 }] });
      }
      if (body.inspectionUrl === uVerified) {
        return Response.json({
          inspectionResult: {
            indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-09T10:00:00Z' },
          },
        });
      }
      return new Response(JSON.stringify({ error: { message: 'Backend failure' } }), { status: 500 });
    },
    now: new Date('2026-12-10T00:40:00Z'),
  });

  for (const row of res.rows) {
    assert.ok(validSet.has(row.indexStatus), `Invalid indexStatus leaked into CSV: ${row.id}=${row.indexStatus}`);
  }
  const byId = new Map(res.rows.map(r => [r.id, r]));
  assert.equal(byId.get('page-en-guides-a').indexStatus, 'unknown');
  assert.equal(byId.get('page-en-guides-b').indexStatus, 'indexed');
  assert.equal(byId.get('page-en-guides-c').indexStatus, 'indexed');
  assert.equal(byId.get('page-en-legacy-unlisted').indexStatus, 'unknown');

  // [P2 #4] withLastCrawlAtCount MUST count ONLY canonical inspectable pages (uVerified=1), excluding non-sitemap uLeaked!
  assert.equal(res.urlInspection.withLastCrawlAt, 1);

  // Also verify skipUrlInspection path never leaks BOGUS_LEGACY_STATUS
  const skipped = await extractGscSync({
    existingWebPages: [existingWebPages[0]],
    sitemapUrls: [uNoImp],
    skipUrlInspection: true,
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    tokenResolver: () => ({ ok: true, token: 'BOGUS_SKIP_TOKEN', source: 'env' }),
    fetcher: async () => Response.json({ rows: [] }),
    now: new Date('2026-12-10T00:40:00Z'),
  });
  assert.equal(skipped.rows[0].indexStatus, 'unknown');
});

test('GSC URL Inspection regression [P2 #5]: Retry-After HTTP-date uses nowMsFn and extractSeoGeoInputs forwards options.siteUrl', async () => {
  // 1. parseRetryAfterMs uses injected nowMsFn for HTTP-date Retry-After headers
  const fakeNow = Date.parse('2026-12-10T01:00:00Z');
  const sleepDelays = [];
  let attempts = 0;
  const retryDateRes = await inspectGscUrls({
    urls: ['https://www.mandonothing.com/'],
    siteUrl: 'https://www.mandonothing.com/',
    gscProperty: 'sc-domain:mandonothing.com',
    token: 'DATE_RETRY_TOKEN',
    maxRetries: 1,
    retryMaxDelayMs: 5_000,
    nowMsFn: () => fakeNow,
    sleepFn: async ms => { sleepDelays.push(ms); },
    fetcher: async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: { message: 'Too many requests' } }), {
          status: 429,
          headers: { 'Retry-After': 'Thu, 10 Dec 2026 01:00:03 GMT' },
        });
      }
      return Response.json({
        inspectionResult: {
          indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-09T08:00:00Z' },
        },
      });
    },
  });
  assert.equal(retryDateRes.status, 'measured');
  assert.equal(retryDateRes.retries, 1);
  assert.deepEqual(sleepDelays, [3_000]);

  // 2. extractSeoGeoInputs forwards options.siteUrl into extractGscSync without needing gscConfigOverride.siteUrl
  const tmpDir = mkdtempSync(join(tmpdir(), 'mdn-seo-geo-siteurl-'));
  try {
    const stagingUrl = 'https://staging.mandonothing.com/about/';
    const inspected = [];
    const receipt = await extractSeoGeoInputs({
      outputDir: join(tmpDir, 'inputs'),
      statusFile: join(tmpDir, 'status.json'),
      siteUrl: 'https://staging.mandonothing.com/',
      skipGateway: false,
      token: 'operator',
      skipCrawl: true,
      skipFunnel: true,
      gscConfigOverride: { gscProperty: 'sc-domain:mandonothing.com' },
      gscTokenResolver: () => ({ ok: true, token: 'STAGING_TOKEN', source: 'env' }),
      urlInspectionMaxRetries: 0,
      fetcher: async (endpoint, init) => {
        if (endpoint.includes('/ontology/query')) {
          const req = JSON.parse(init.body);
          return Response.json({
            items: req.query.type === 'WebPage'
              ? [{ properties: { id: 'page-en-about', url: stagingUrl, path: '/about/', indexStatus: 'unknown' } }]
              : [],
          });
        }
        if (endpoint.includes('/searchAnalytics/query')) {
          const body = JSON.parse(init.body);
          if (Array.isArray(body.dimensions) && body.dimensions.includes('query')) {
            return Response.json({ rows: [{ keys: ['enterprise ontology platform', stagingUrl], impressions: 3, clicks: 0, ctr: 0 / 3, position: 7 }] });
          }
          return Response.json({ rows: [{ keys: [stagingUrl], impressions: 3, clicks: 0, position: 7 }] });
        }
        if (endpoint.includes('/urlInspection/index:inspect')) {
          const body = JSON.parse(init.body);
          inspected.push(body.inspectionUrl);
          return Response.json({
            inspectionResult: {
              indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-09T08:00:00Z' },
            },
          });
        }
        if (endpoint.includes('/ontology/services/ingest_time_series')) {
          const body = JSON.parse(init.body);
          return Response.json({ sync: body.sync, seriesId: body.seriesId, written: body.points.length });
        }
        if (endpoint.includes('/ontology/services/list_pipelines')) {
          return Response.json({
            items: [
              { id: '33333333-3333-4333-8333-333333333301', name: 'pipe-mdn-site-crawl', version: '1.0.0', definition: { inputs: [{ alias: 'crawl', connectionName: 'mdn-site-crawl-csv' }] } },
              { id: '33333333-3333-4333-8333-333333333302', name: 'pipe-mdn-gsc-sync', version: '1.0.0', definition: { inputs: [{ alias: 'gsc', connectionName: 'mdn-gsc-sync-csv' }] } },
              { id: '33333333-3333-4333-8333-333333333303', name: 'pipe-mdn-crm-funnel-link', version: '1.0.0', definition: { inputs: [{ alias: 'funnel', connectionName: 'mdn-crm-funnel-link-csv' }] } },
              { id: '33333333-3333-4333-8333-333333333304', name: 'pipe-mdn-intent-cluster-refresh', version: '1.0.0', definition: { inputs: [{ alias: 'gscQueries', connectionName: 'mdn-gsc-queries-csv' }] } },
            ],
          });
        }
        if (endpoint.includes('/ontology/services/capture_input_snapshot')) {
          return Response.json({ id: '44444444-4444-4444-8444-444444444401' });
        }
        if (endpoint.includes('/ontology/services/run_pipeline')) {
          const body = JSON.parse(init.body);
          return Response.json({ id: '55555555-5555-4555-8555-555555555501', pipelineId: body.pipelineId, state: 'succeeded' });
        }
        if (endpoint.includes('/ontology/services/index_status')) return Response.json({ state: 'applied' });
        if (endpoint.includes('/ontology/services/get_pipeline_build')) {
          return Response.json({ id: '55555555-5555-4555-8555-555555555501', indexTxIds: ['tx-intent'] });
        }
        if (endpoint.includes('/ontology/functions')) {
          return Response.json({ scannedPainSignals: 0, provisionalCandidates: [], geoCitationGapUpdates: [], crmMatchedClusterUpdates: [], sourceRows: [] });
        }
        throw new Error(`Unexpected endpoint: ${endpoint}`);
      },
      now: new Date('2026-12-10T00:40:00Z'),
    });
    assert.deepEqual(inspected, [stagingUrl]);
    assert.equal(receipt.status, 'ok');
    assert.equal(receipt.tspIngest.status, 'ok');
    assert.equal(receipt.tspIngest.pointsIngested, 4);
    assert.equal(receipt.pipelineTrigger.status, 'ok');
    assert.equal(receipt.gsc.unregisteredLeakedUrls, 0);
    assert.equal(receipt.gsc.urlInspection.indexed, 1);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Deliverable 1: extractCrmFunnelLinks handles 0-row and real attributed CRM opportunities cleanly', () => {
  const empty = extractCrmFunnelLinks({
    existingWebPages: [{ properties: { path: '/guides/business-ontology-vs-rag/' } }],
    existingOpportunities: [{ ref: { id: 'opp-1' }, properties: { sourceId: 'feishu-123', name: 'Normal opp' } }],
    existingEvidences: [],
  });
  assert.equal(empty.rows.length, 0);

  const matched = extractCrmFunnelLinks({
    existingWebPages: [{ properties: { path: '/guides/business-ontology-vs-rag/' } }],
    existingOpportunities: [
      {
        ref: { id: 'opp-web-002' },
        properties: {
          name: 'Second Inquiry',
          sourceId: 'inq_20261209_002',
          stage: 'qualified',
          occurredAt: '2026-12-09T09:00:00Z',
          notes: 'Landing page /guides/business-ontology-vs-rag/',
        },
      },
      {
        ref: { id: 'opp-web-001' },
        properties: {
          name: 'APAC Enterprise Pilot Inquiry',
          sourceId: 'inq_20261209_001',
          stage: 'qualified',
          occurredAt: '2026-12-09T08:00:00Z',
          notes: 'Landing page /guides/business-ontology-vs-rag/',
        },
      },
    ],
    existingEvidences: [],
    now: new Date('2026-12-10T00:40:00Z'),
  });
  const matchedLater = extractCrmFunnelLinks({
    existingWebPages: [{ properties: { path: '/guides/business-ontology-vs-rag/' } }],
    existingOpportunities: [
      {
        ref: { id: 'opp-web-001' },
        properties: {
          name: 'APAC Enterprise Pilot Inquiry',
          sourceId: 'inq_20261209_001',
          stage: 'qualified',
          occurredAt: '2026-12-09T08:00:00Z',
          notes: 'Landing page /guides/business-ontology-vs-rag/',
        },
      },
      {
        ref: { id: 'opp-web-002' },
        properties: {
          name: 'Second Inquiry',
          sourceId: 'inq_20261209_002',
          stage: 'qualified',
          occurredAt: '2026-12-09T09:00:00Z',
          notes: 'Landing page /guides/business-ontology-vs-rag/',
        },
      },
    ],
    existingEvidences: [],
    now: new Date('2026-12-12T15:30:00Z'),
  });
  assert.equal(matched.rows.length, 2);
  // Deterministic content-hash sourceVersion, stable recordedAt (no volatile now fallback), and sorted by id
  assert.deepEqual(matched.rows, matchedLater.rows);
  assert.ok(matched.rows[0].id.localeCompare(matched.rows[1].id) < 0);
  const firstOpp = matched.rows.find((r) => r.matchedOpportunityId === 'opp-web-001');
  assert.equal(firstOpp.inquiryId, 'inq_20261209_001');
  assert.equal(firstOpp.recordedAt, '2026-12-09T08:00:00Z');
  assert.equal(firstOpp.landingPageRegistered, true);
  assert.equal(firstOpp.isTest, false);
});

test('Deliverable 1: launchd plist template renders cleanly without worktree references', () => {
  const xml = renderSeoGeoExtractPlist({
    home: '/Users/example',
    mdnCompanyHome: '/Users/example/.mdn-company',
  });
  assert.match(xml, new RegExp(`<string>${SEO_GEO_EXTRACT_LABEL}</string>`));
  assert.match(xml, /<integer>8<\/integer>/);
  assert.match(xml, /<integer>40<\/integer>/);
  assert.ok(!xml.includes('__HOME__'));
  assert.ok(!xml.includes('/orca/workspaces/'));

  const dry = installSeoGeoExtractLaunchd({
    apply: false,
    home: '/Users/example',
    mdnCompanyHome: '/Users/example/.mdn-company',
  });
  assert.equal(dry.mode, 'dry-run');
  assert.equal(dry.label, SEO_GEO_EXTRACT_LABEL);
  assert.equal(dry.triggerHelperDst, '/Users/example/.mdn-company/runtime/sync/foundry-pipeline-trigger.mjs');
});

// ---------------------------------------------------------------------------
// Deliverable 3 & 4: Change Subscription, Dynamic Object Sets & Eval Suite Gate
// ---------------------------------------------------------------------------

test('Deliverable 3: SEO/GEO Change Subscription is strictly disjoint from legacy 5-type wake subscription and idempotent', async () => {
  const legacyTypes = new Set(['Commitment', 'ExternalDispatch', 'Opportunity', 'OutreachThread', 'SalesCollateralRequest']);
  for (const t of SEO_GEO_CHANGE_SUBSCRIPTION.types) {
    assert.equal(legacyTypes.has(t), false, `SEO/GEO wake subscription type ${t} must not overlap legacy v1 subscription`);
  }
  assert.deepEqual([...SEO_GEO_CHANGE_SUBSCRIPTION.types].sort(), ['DistributionAsset', 'GrowthHypothesis', 'WebPage']);

  const calls = [];
  const sub1 = await ensureSeoGeoChangeSubscription(async (op, body) => {
    calls.push({ op, body });
    if (op === 'list_change_subscriptions') return [];
    if (op === 'subscribe_changes') return { id: 'sub-new-1', position: '10', footprint: { types: body.types } };
    throw new Error(`Unexpected op ${op}`);
  });
  assert.equal(sub1.action, 'created');
  assert.equal(calls.length, 2);

  // Second run sees existing subscription -> unchanged (0 subscribe_changes calls)
  const sub2 = await ensureSeoGeoChangeSubscription(async (op) => {
    if (op === 'list_change_subscriptions') {
      return [{
        id: 'sub-new-1',
        requestId: SEO_GEO_CHANGE_SUBSCRIPTION.requestId,
        conversationId: SEO_GEO_CHANGE_SUBSCRIPTION.conversationId,
        footprint: { types: [...SEO_GEO_CHANGE_SUBSCRIPTION.types] },
        position: '10',
      }];
    }
    throw new Error(`Should not call ${op} when already subscribed`);
  });
  assert.equal(sub2.action, 'unchanged');
});

test('Deliverable 4: Dynamic Object Sets, MDN_SEO_GEO_Evaluation_Suite spec, and v0.8.1 Candidate Bundle gate checks', () => {
  assert.deepEqual(
    SEO_GEO_OBJECT_SETS.map(s => s.name),
    ['ActiveGrowthHypotheses', 'UnindexedCoreWebPages', 'PendingDistributionAssets', 'ConfirmedBuyerPainSignals'],
  );
  for (const s of SEO_GEO_OBJECT_SETS) {
    assert.equal(s.mode, 'dynamic');
  }

  const trial = buildSeoGeoEvaluationTrial({
    mdnOrg: { ref: { type: 'Organization', id: 'org-mandonothing' }, revision: 1 },
    sonicPerson: { ref: { type: 'Person', id: 'person-sonic' }, revision: 1 },
    growthProject: { ref: { type: 'Project', id: 'proj-mdn-website-growth' }, revision: 1 },
    sampleCluster: { ref: { type: 'BuyerIntentCluster', id: 'intent-B01' }, revision: 1 },
    sampleWebPage: { ref: { type: 'WebPage', id: 'page-en-home' }, revision: 1 },
  });
  assert.equal(trial.cases[0].name, SEO_GEO_EVALUATION_SUITE_SPEC.caseName);
  assert.equal(trial.variants.length, 3);
  for (const v of trial.variants) {
    assert.ok(v.steps.length <= 10, `Variant ${v.name} exceeds 10-step limit (${v.steps.length})`);
  }
  const budget = trial.cases.length * trial.variants.reduce((acc, v) => acc + v.steps.length + trial.metrics.length, 0);
  assert.ok(budget <= 120, `Trial budget ${budget} exceeds 120`);

  // Candidate Bundle gate requires BOTH Q4 Operating Plan & SEO/GEO Evaluation Suites on v0.8.1+
  assert.deepEqual(requiredEvaluationSuitesForVersion('0.8.1'), [
    'MDN_Q4_Operating_Plan_Evaluation_Suite',
    'MDN_SEO_GEO_Evaluation_Suite',
  ]);
  const missingChecks = buildSuiteEvaluationChecks(
    [{ id: '1', name: 'MDN_Q4_Operating_Plan_Evaluation_Suite', revision: 1, status: 'ok', passed: true, variantCount: 3 }],
    { requiredSuites: requiredEvaluationSuitesForVersion('0.8.1') },
  );
  assert.equal(missingChecks.every(c => c.passed), false, 'Bundle gate MUST fail when MDN_SEO_GEO_Evaluation_Suite is missing');

  const bothPassedChecks = buildSuiteEvaluationChecks(
    [
      { id: '1', name: 'MDN_Q4_Operating_Plan_Evaluation_Suite', revision: 1, status: 'ok', passed: true, variantCount: 3 },
      { id: '2', name: 'MDN_SEO_GEO_Evaluation_Suite', revision: 1, status: 'ok', passed: true, variantCount: 3 },
    ],
    { requiredSuites: requiredEvaluationSuitesForVersion('0.8.1') },
  );
  assert.equal(bothPassedChecks.every(c => c.passed), true);
});

// ---------------------------------------------------------------------------
// Wave 2 Track A: Real Local Loopback HTTP E2E for SEO/GEO TSP + Instant run_pipeline
// ---------------------------------------------------------------------------

test('Wave 2 Track A E2E: SEO/GEO ingests real http_latency_ms & gsc_* TSP points, skips fake 0s on OAuth failure, preserves mtime when unchanged, and triggers pipelines in dependency order', async (t) => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'mdn-seo-wave2-e2e-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const outDir = join(tmpDir, 'pipeline-inputs');
  const statusFile = join(tmpDir, 'seo-geo-status.json');
  const secretToken = 'tok-seo-wave2-secret-never-leak-777';

  const tspIngestedCalls = [];
  const pipelineRunCalls = [];
  const snapshotCalls = [];
  let failFoundry500 = false;

  const pageHome = 'https://www.mandonothing.com/';
  const pageAbout = 'https://www.mandonothing.com/about/';
  const pageHyper = 'https://www.mandonothing.com/hyperframes/internal-demo/';

  const existingWebPages = [
    {
      properties: {
        id: 'page-en-home',
        name: 'MDN Homepage (EN)',
        url: pageHome,
        path: '/',
        locale: 'en',
        pageRole: 'homepage',
        contentIdentity: 'brand_overview',
        indexStatus: 'indexed',
        deployedSha: '8d72c3ddaa5817634bc9bfdf0816655e750c2890',
      },
    },
    {
      properties: {
        id: 'page-en-about',
        name: 'About ManDoNothing (EN)',
        url: pageAbout,
        path: '/about/',
        locale: 'en',
        pageRole: 'about_legal',
        contentIdentity: 'brand_overview',
        indexStatus: 'unknown',
        deployedSha: '8d72c3ddaa5817634bc9bfdf0816655e750c2890',
      },
    },
  ];
  const existingOpportunities = [
    {
      ref: { type: 'Opportunity', id: 'opp-web-e2e-1' },
      properties: {
        name: 'Website Pilot Inquiry',
        sourceId: 'inq_20261209_e2e1',
        stage: 'qualified',
        occurredAt: '2026-12-09T10:00:00Z',
        notes: 'Landing page /about/',
      },
    },
  ];
  let aboutCanonicalOk = true;

  let snapSeq = 0;
  let buildSeq = 0;
  const gatewayServer = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    assert.equal(req.headers.authorization, `Bearer ${secretToken}`);

    if (req.url === '/ontology/query') {
      const items = body.query?.type === 'WebPage'
        ? existingWebPages
        : body.query?.type === 'Opportunity'
          ? existingOpportunities
          : [];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items }));
      return;
    }

    if (failFoundry500 && req.url.startsWith('/ontology/services/')) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `Simulated gateway failure leaking ${secretToken}` }));
      return;
    }

    if (req.url === '/ontology/services/ingest_time_series') {
      tspIngestedCalls.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ sync: body.sync, seriesId: body.seriesId, written: body.points.length }));
      return;
    }

    if (req.url === '/ontology/services/list_pipelines') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        items: [
          { id: '66666666-6666-4666-8666-666666666601', name: 'pipe-mdn-site-crawl', version: '1.0.0', definition: { primaryInput: 'crawl', inputs: [{ alias: 'crawl', connectionName: 'mdn-site-crawl-csv' }] } },
          { id: '66666666-6666-4666-8666-666666666602', name: 'pipe-mdn-gsc-sync', version: '1.0.0', definition: { primaryInput: 'gsc', inputs: [{ alias: 'gsc', connectionName: 'mdn-gsc-sync-csv' }] } },
          { id: '66666666-6666-4666-8666-666666666603', name: 'pipe-mdn-crm-funnel-link', version: '1.0.0', definition: { primaryInput: 'funnel', inputs: [{ alias: 'funnel', connectionName: 'mdn-crm-funnel-link-csv' }] } },
          { id: '66666666-6666-4666-8666-666666666604', name: 'pipe-mdn-intent-cluster-refresh', version: '1.0.0', definition: { primaryInput: 'gscQueries', inputs: [{ alias: 'gscQueries', connectionName: 'mdn-gsc-queries-csv' }] } },
        ],
      }));
      return;
    }

    if (req.url === '/ontology/services/capture_input_snapshot') {
      snapSeq += 1;
      snapshotCalls.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: `77777777-7777-4777-8777-${String(snapSeq).padStart(12, '0')}` }));
      return;
    }

    if (req.url === '/ontology/services/get_pipeline_build') return res.end(JSON.stringify({ indexTxIds: ['tx-intent'] }));
    if (req.url === '/ontology/services/index_status') return res.end(JSON.stringify({ state: 'applied' }));
    if (req.url === '/ontology/services/run_pipeline') {
      buildSeq += 1;
      pipelineRunCalls.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: `88888888-8888-4888-8888-${String(buildSeq).padStart(12, '0')}`,
        pipelineId: body.pipelineId,
        state: 'succeeded',
        inputRows: 2,
        emittedRows: 2,
        quarantinedRows: 0,
      }));
      return;
    }

    res.writeHead(404).end();
  });

  gatewayServer.listen(0, '127.0.0.1');
  await once(gatewayServer, 'listening');
  t.after(() => new Promise((r) => gatewayServer.close(r)));
  const gatewayUrl = `http://127.0.0.1:${gatewayServer.address().port}`;

  // Hybrid fetcher: routes gateway calls to real loopback HTTP server, intercepts external mandonothing.com & Google APIs
  const hybridFetcher = async (url, init) => {
    const s = String(url);
    if (s.startsWith(gatewayUrl)) {
      return fetch(url, init);
    }
    if (s === 'https://www.mandonothing.com/sitemap.xml') {
      return new Response(`<urlset><url><loc>${pageHome}</loc></url><url><loc>${pageAbout}</loc></url></urlset>`);
    }
    if (s === pageHome) {
      return directHtml(s, `<html><head><title>MDN</title><link rel="canonical" href="${pageHome}"/><link rel="alternate" hreflang="en" href="${pageHome}"/></head></html>`);
    }
    if (s === pageAbout) {
      const canonHref = aboutCanonicalOk ? pageAbout : 'https://www.mandonothing.com/wrong-canonical/';
      return directHtml(s, `<html><head><title>About</title><link rel="canonical" href="${canonHref}"/><link rel="alternate" hreflang="en" href="${pageAbout}"/></head></html>`);
    }
    if (s.includes('/searchAnalytics/query')) {
      const body = JSON.parse(init.body);
      if (Array.isArray(body.dimensions) && body.dimensions.includes('query')) {
        return Response.json({
          rows: [
            { keys: ['enterprise business ontology vs rag', pageHome], impressions: 42, clicks: 5, ctr: 5 / 42, position: 3.5 },
            { keys: ['leaked hyperframes query', pageHyper], impressions: 9, clicks: 0, ctr: 0 / 9, position: 15.0 },
          ],
        });
      }
      // ONLY pageHome observed in GSC (pageAbout unobserved -> MUST NOT fabricate 0s; pageHyper leaked -> MUST NOT emit TSP)
      return Response.json({
        rows: [
          { keys: [pageHome], impressions: 42, clicks: 5, position: 3.5 },
          { keys: [pageHyper], impressions: 9, clicks: 0, position: 15.0 },
        ],
      });
    }
    if (s.includes('/urlInspection/index:inspect')) {
      return Response.json({
        inspectionResult: {
          indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-09T08:00:00Z' },
        },
      });
    }
    throw new Error(`Unexpected external fetch: ${s}`);
  };

  const fixedNow = new Date('2026-12-10T00:40:00Z');

  // Run 1: Full crawl + GSC + funnel -> posts real http_latency_ms (2 pages) + GSC TSP (4 series for pageHome ONLY!) + triggers all 3 pipelines in exact order
  const r1 = await extractSeoGeoInputs({
    outputDir: outDir,
    statusFile,
    gatewayUrl,
    token: secretToken,
    skipFeishuInquiries: true,
    gscConfigOverride: { siteUrl: pageHome, gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'GSC_SECRET_TOKEN', source: 'env' }),
    fetcher: hybridFetcher,
    now: fixedNow,
  });

  assert.equal(r1.status, 'ok');
  assert.equal(r1.tspIngest.status, 'ok');
  assert.equal(r1.tspIngest.seriesSucceeded, 6, '2 http_latency_ms + 4 GSC metrics for observed pageHome ONLY');
  assert.equal(r1.tspIngest.pointsIngested, 6);
  const ingestedIds = tspIngestedCalls.map((c) => c.seriesId).sort();
  assert.deepEqual(ingestedIds, [
    'page-en-about:http_latency_ms',
    'page-en-home:gsc_avg_position_7d',
    'page-en-home:gsc_clicks_7d',
    'page-en-home:gsc_impressions_28d',
    'page-en-home:gsc_impressions_7d',
    'page-en-home:http_latency_ms',
  ]);
  assert.ok(tspIngestedCalls.every((c) => !c.seriesId.includes('page-en-about:gsc_')), 'Unobserved page MUST NOT get fake 0 GSC TSP');
  assert.ok(tspIngestedCalls.every((c) => !c.seriesId.includes('hyperframes')), 'Leaked /hyperframes/* MUST NOT get TSP');

  // Verify deployedSha is Action-owned (NEVER emitted into CSVs)
  assert.ok(!readFileSync(join(outDir, 'mdn_site_crawl.csv'), 'utf8').includes('deployedSha'));
  assert.ok(!readFileSync(join(outDir, 'mdn_gsc_sync.csv'), 'utf8').includes('deployedSha'));

  // Verify exact dependency order: pipe-mdn-site-crawl -> pipe-mdn-gsc-sync -> pipe-mdn-crm-funnel-link -> pipe-mdn-intent-cluster-refresh
  assert.equal(r1.pipelineTrigger.status, 'ok');
  assert.deepEqual(r1.pipelineTrigger.triggered.map((x) => x.name), [
    'pipe-mdn-site-crawl',
    'pipe-mdn-gsc-sync',
    'pipe-mdn-crm-funnel-link',
    'pipe-mdn-intent-cluster-refresh',
  ]);
  assert.deepEqual(pipelineRunCalls.map((c) => c.pipelineId), [
    '66666666-6666-4666-8666-666666666601',
    '66666666-6666-4666-8666-666666666602',
    '66666666-6666-4666-8666-666666666603',
    '66666666-6666-4666-8666-666666666604',
  ]);
  assert.ok(!readFileSync(statusFile, 'utf8').includes(secretToken), 'Operator token MUST NEVER appear in status file');

  // Run 2 (P1-1 advancing clock: +60s!): semantic crawl, finalized GSC & funnel data unchanged
  // -> CSVs NOT rewritten (mtime preserved) and run_pipeline NOT called, while fresh TSP points still carry the new observedAt!
  const pinned = new Date('2025-04-04T00:00:00.000Z');
  for (const f of ['mdn_site_crawl.csv', 'mdn_gsc_sync.csv', 'mdn_crm_funnel_link.csv', 'mdn_gsc_queries.csv']) {
    utimesSync(join(outDir, f), pinned, pinned);
  }
  const advancingNow = new Date(fixedNow.getTime() + 60_000);
  tspIngestedCalls.length = 0;
  pipelineRunCalls.length = 0;
  snapshotCalls.length = 0;
  const r2 = await extractSeoGeoInputs({
    outputDir: outDir,
    statusFile,
    gatewayUrl,
    token: secretToken,
    skipFeishuInquiries: true,
    gscConfigOverride: { siteUrl: pageHome, gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'GSC_SECRET_TOKEN', source: 'env' }),
    fetcher: hybridFetcher,
    now: advancingNow,
  });
  assert.equal(r2.csvChanges.siteCrawl.changed, false);
  assert.equal(r2.csvChanges.gscSync.changed, false);
  assert.equal(r2.csvChanges.crmFunnelLink.changed, false);
  assert.equal(r2.csvChanges.gscQueries.changed, false);
  for (const f of ['mdn_site_crawl.csv', 'mdn_gsc_sync.csv', 'mdn_crm_funnel_link.csv', 'mdn_gsc_queries.csv']) {
    assert.equal(statSync(join(outDir, f)).mtimeMs, pinned.getTime(), `${f} mtime MUST be preserved on advancing clock when unchanged`);
  }
  assert.equal(r2.pipelineTrigger.status, 'no_change');
  assert.equal(pipelineRunCalls.length, 0);
  // TSP points still record the real advancing observation timestamp!
  assert.equal(r2.tspIngest.status, 'ok');
  assert.equal(tspIngestedCalls.length, 6);
  assert.ok(tspIngestedCalls.every((c) => c.points[0].ts === advancingNow.toISOString()));

  // Run 2b (P2-2): --skip-crawl / --skip-gsc / --skip-funnel MUST NOT overwrite existing CSVs or trigger skipped pipelines
  pipelineRunCalls.length = 0;
  const beforeSkipContents = Object.fromEntries(
    ['mdn_site_crawl.csv', 'mdn_gsc_sync.csv', 'mdn_crm_funnel_link.csv', 'mdn_gsc_queries.csv'].map((f) => [f, readFileSync(join(outDir, f), 'utf8')]),
  );
  const rSkipped = await extractSeoGeoInputs({
    outputDir: outDir,
    statusFile,
    gatewayUrl,
    token: secretToken,
    skipCrawl: true,
    skipGsc: true,
    skipFunnel: true,
    forceTrigger: true,
    fetcher: hybridFetcher,
    now: new Date(fixedNow.getTime() + 120_000),
  });
  assert.equal(rSkipped.csvChanges.siteCrawl.skipped, true);
  assert.equal(rSkipped.csvChanges.gscSync.skipped, true);
  assert.equal(rSkipped.csvChanges.crmFunnelLink.skipped, true);
  assert.equal(rSkipped.csvChanges.gscQueries.skipped, true);
  assert.equal(rSkipped.pipelineTrigger.status, 'no_change');
  assert.equal(pipelineRunCalls.length, 0, 'Skipped pipelines MUST NOT trigger even with forceTrigger');
  for (const f of ['mdn_site_crawl.csv', 'mdn_gsc_sync.csv', 'mdn_crm_funnel_link.csv', 'mdn_gsc_queries.csv']) {
    assert.equal(readFileSync(join(outDir, f), 'utf8'), beforeSkipContents[f], `${f} MUST NOT be overwritten when skipped`);
    assert.equal(statSync(join(outDir, f)).mtimeMs, pinned.getTime());
  }

  // 登记巡检的原生核验拒绝 canonical 错误。只保留诊断，其他数据源继续更新。
  aboutCanonicalOk = false;
  pipelineRunCalls.length = 0;
  tspIngestedCalls.length = 0;
  const r2c = await extractSeoGeoInputs({
    outputDir: outDir,
    statusFile,
    gatewayUrl,
    token: secretToken,
    skipFeishuInquiries: true,
    gscConfigOverride: { siteUrl: pageHome, gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'GSC_SECRET_TOKEN', source: 'env' }),
    fetcher: hybridFetcher,
    now: new Date(fixedNow.getTime() + 180_000),
  });
  assert.equal(r2c.csvChanges.siteCrawl.changed, false);
  assert.equal(r2c.csvChanges.siteCrawl.preserved, true);
  assert.equal(readFileSync(join(outDir, 'mdn_site_crawl.csv'), 'utf8'), beforeSkipContents['mdn_site_crawl.csv']);
  assert.equal(statSync(join(outDir, 'mdn_site_crawl.csv')).mtimeMs, pinned.getTime());
  assert.deepEqual(r2c.siteCrawl.unverifiedPages, [
    { path: '/about/', httpStatus: 200, reason: 'SEO_TAG_MISMATCH', canonicalOk: false, hreflangOk: true },
  ]);
  assert.equal(tspIngestedCalls.length, 4);
  assert.ok(tspIngestedCalls.every(c => c.seriesId.includes(':gsc_')));
  assert.equal(r2c.csvChanges.gscSync.changed, false);
  assert.equal(r2c.csvChanges.crmFunnelLink.changed, false);
  assert.deepEqual(r2c.pipelineTrigger.triggered, []);
  assert.deepEqual(pipelineRunCalls, []);
  aboutCanonicalOk = true;

  // Run 3: GSC OAuth failure -> ZERO GSC TSP points posted (only real crawl http_latency_ms!)
  tspIngestedCalls.length = 0;
  const r3 = await extractSeoGeoInputs({
    outputDir: outDir,
    statusFile,
    gatewayUrl,
    token: secretToken,
    skipFeishuInquiries: true,
    gscConfigOverride: { siteUrl: pageHome, gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: false, error: 'GSC OAuth expired' }),
    fetcher: hybridFetcher,
    now: fixedNow,
  });
  assert.equal(r3.gsc.status, 'auth_unavailable');
  assert.equal(r3.gsc.tspPreserved, true);
  assert.equal(r3.tspIngest.status, 'ok');
  assert.deepEqual(
    tspIngestedCalls.map((c) => c.seriesId).sort(),
    ['page-en-about:http_latency_ms', 'page-en-home:http_latency_ms'],
    'GSC OAuth failure MUST post ZERO GSC TSP points (strictly no fabricated zeros)',
  );

  // Run 4: dryRun / --no-tsp-ingest / --no-trigger -> 0 service calls
  tspIngestedCalls.length = 0;
  pipelineRunCalls.length = 0;
  const rDry = await extractSeoGeoInputs({
    outputDir: outDir,
    statusFile,
    gatewayUrl,
    token: secretToken,
    skipFeishuInquiries: true,
    gscConfigOverride: { siteUrl: pageHome, gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'GSC_SECRET_TOKEN', source: 'env' }),
    fetcher: hybridFetcher,
    dryRun: true,
    forceTrigger: true,
    now: fixedNow,
  });
  assert.equal(rDry.tspIngest.status, 'skipped');
  assert.equal(rDry.pipelineTrigger.status, 'skipped');
  assert.equal(tspIngestedCalls.length, 0);
  assert.equal(pipelineRunCalls.length, 0);

  // Run 5: Gateway HTTP 500 degrades non-fatally with ok_with_warnings & ZERO token leakage
  failFoundry500 = true;
  const r500 = await extractSeoGeoInputs({
    outputDir: outDir,
    statusFile,
    gatewayUrl,
    token: secretToken,
    skipFeishuInquiries: true,
    gscConfigOverride: { siteUrl: pageHome, gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'GSC_SECRET_TOKEN', source: 'env' }),
    fetcher: hybridFetcher,
    forceTrigger: true,
    now: fixedNow,
  });
  assert.equal(r500.status, 'ok_with_warnings');
  assert.equal(r500.tspIngest.status, 'error');
  assert.equal(r500.pipelineTrigger.status, 'error');
  assert.ok(!JSON.stringify(r500).includes(secretToken), 'Token MUST NEVER leak on gateway HTTP 500');
  assert.ok(!readFileSync(statusFile, 'utf8').includes(secretToken));
});

// ---------------------------------------------------------------------------
// Item #176 Phase 1: Feishu Website Inquiries (tblr1YajEUwf6sRA) Funnel Extract
// ---------------------------------------------------------------------------

test('Item #176 Phase 1: maps Feishu Website Inquiries (tblr1YajEUwf6sRA) across all 17 columns, rich-text/link shapes, zero PII, FIELD_AUTHORITY prefix, hypothesis tie-break, and deduplication', () => {
  const existingWebPages = [
    { ref: { type: 'WebPage', id: 'page-en-home' }, properties: { id: 'page-en-home', path: '/' } },
    { ref: { type: 'WebPage', id: 'page-en-ontology' }, properties: { id: 'page-en-ontology', path: '/ontology/' } },
    { ref: { type: 'WebPage', id: 'page-en-contact' }, properties: { id: 'page-en-contact', path: '/contact/' } },
    { ref: { type: 'WebPage', id: 'page-zh-guide' }, properties: { id: 'page-zh-guide', path: '/zh/guides/business-ontology-vs-rag/' } },
  ];
  const existingOpportunities = [
    {
      ref: { type: 'Opportunity', id: 'opp-opp_recMatchedCanon' },
      properties: {
        id: 'opp-opp_recMatchedCanon',
        name: 'Enterprise Ontology Inquiry',
        sourceId: 'opp_recMatchedCanon',
        stage: 'qualified',
      },
    },
    {
      ref: { type: 'Opportunity', id: 'opp-recLegacyDirect' },
      properties: {
        id: 'opp-recLegacyDirect',
        name: 'Legacy Direct Opportunity',
        sourceId: 'recLegacyDirect',
        stage: 'lead',
      },
    },
    {
      // Same inquiryId as Feishu record #1 -> Feishu record MUST win without duplicate row
      ref: { type: 'Opportunity', id: 'opp-dup-gateway' },
      properties: {
        id: 'opp-dup-gateway',
        name: 'Duplicate Gateway Opp',
        sourceId: 'inq_20261213_canon',
        stage: 'qualified',
        occurredAt: '2026-12-13T01:00:00Z',
        notes: 'Landing page /ontology/',
      },
    },
  ];
  const existingHypotheses = [
    { ref: { type: 'GrowthHypothesis', id: 'hyp-202612-closed' }, properties: { id: 'hyp-202612-closed', stage: 'closed_won' } },
    { ref: { type: 'GrowthHypothesis', id: 'hyp-202612-b-ont' }, properties: { id: 'hyp-202612-b-ont', stage: 'observing' } },
    { ref: { type: 'GrowthHypothesis', id: 'hyp-202612-a-ont' }, properties: { id: 'hyp-202612-a-ont', stage: 'deployed' } },
    { ref: { type: 'GrowthHypothesis', id: 'hyp-202612-cancel' }, properties: { id: 'hyp-202612-cancel', stage: 'cancelled' } },
  ];
  const hypothesisTargetPathsById = new Map([
    ['hyp-202612-closed', ['/ontology/']],
    ['hyp-202612-b-ont', ['/ontology/']],
    ['hyp-202612-a-ont', ['/ontology/']],
    ['hyp-202612-cancel', ['/zh/guides/business-ontology-vs-rag/']],
  ]);

  const feishuInquiryRecords = [
    // 1. Real matched inquiry (field IDs + rich text + link object + PII fields that MUST be ignored/scrubbed)
    {
      record_id: 'recInq001',
      created_time: 1797123600000,
      last_modified_time: 1797127200000,
      fields: {
        fldlvMldZR: [{ type: 'text', text: 'inq_20261213_canon' }],
        fld5reTCuW: '2026-12-13T10:00:00.000+08:00',
        fldYd1Rrqb: { link: 'https://www.mandonothing.com/ontology?utm_source=google&email=ceo@secret.example#hero', text: 'Ontology' },
        fldLcf3KIi: [{ id: 'recMatchedCanon', text: 'Enterprise Ontology Inquiry' }],
        fldKy6Nu4F: false,
        fld2TR8dp3: [{ type: 'text', text: 'google' }],
        fld0w9fahC: 'organic',
        fldU73dooH: 'q4-ontology-alice@secret.example-13800138000',
        fldfexmWLy: 'https://www.mandonothing.com/contact/?phone=13800138000',
        fldK6mDciS: 'tab_first_touch',
        fldQHLtIYk: 'organic_search',
        fldIzE6Yr7: 'google',
        fldlkLryyX: 'https://www.google.com/search?q=ceo@secret.example',
        fld1GEpyEl: 'en',
        // Explicit PII fields injected into raw fixture to guarantee zero-PII enforcement
        fld63oM2cg: 'ceo@secret.example',
        fldGuxwCfS: '13800138000',
        fldttHPi2i: 'Zhang San',
        邮箱: 'ceo@secret.example',
        联系方式: '+86 138-0013-8000',
        姓名: 'Zhang San',
      },
    },
    // 1b. Older duplicate of same inquiryId -> MUST be deduplicated cleanly (newer record wins)
    {
      record_id: 'recInq001Old',
      fields: {
        fldlvMldZR: 'inq_20261213_canon',
        fld5reTCuW: '2026-12-12T10:00:00.000+08:00',
        fldYd1Rrqb: '/',
        fldKy6Nu4F: false,
      },
    },
    // 2. Real inquiry linked to OpenAPI record_ids shape NOT yet in existingOpportunities -> canonical fallback opp-opp_<rec>
    {
      record_id: 'recInq002',
      fields: {
        咨询编号: '550e8400-e29b-41d4-a716-446655440000',
        接收时间: 1797130800000,
        首次着陆页: '/zh/guides/business-ontology-vs-rag/',
        关联机会: [{ record_ids: ['recUnseenOpp99'], table_id: 'tbl3jEDpS7YNphIJ', text: 'Pending Sync Opp' }],
        测试记录: false,
        'UTM Source': 'linkedin',
        'UTM Medium': 'social',
        'UTM Campaign': 'apac-launch',
        提交页面: '/zh/contact/',
        归因范围: 'tab_first_touch',
        渠道: 'social',
        来源: 'linkedin',
        来源域名: 'linkedin.com',
        语言: 'zh',
      },
    },
    // 3. Real UNLINKED inquiry on UNREGISTERED landing page -> matchedOpportunityId='', confirmationState='provisional', landingPageRegistered=false
    {
      record_id: 'recInq003',
      fields: {
        fldlvMldZR: 'inq_20261213_unlinked',
        fld5reTCuW: '2026-12-13T12:00:00+08:00',
        fldYd1Rrqb: '/promo/unregistered-lp/',
        fldLcf3KIi: [],
        fldKy6Nu4F: false,
        fldQHLtIYk: 'direct',
        fldIzE6Yr7: 'direct',
        fld1GEpyEl: 'en',
      },
    },
    // 4. Test inquiry with empty landingPage -> defaults to '/', isTest=true (for Foundry native drop_test_inquiries)
    {
      record_id: 'recInq004',
      fields: {
        fldlvMldZR: 'inq_20261213_smoke',
        fld5reTCuW: '2026-09-26T15:08:54.323+08:00',
        fldYd1Rrqb: '',
        fldLcf3KIi: { link_record_ids: ['recLegacyDirect'] },
        fldKy6Nu4F: true,
        fldQHLtIYk: 'direct',
        fldIzE6Yr7: 'direct',
      },
    },
  ];

  const runA = extractCrmFunnelLinks({
    existingWebPages,
    existingOpportunities,
    existingEvidences: [],
    existingHypotheses,
    hypothesisTargetPathsById,
    feishuInquiryRecords,
    now: new Date('2026-12-13T10:00:00Z'),
  });
  const runB = extractCrmFunnelLinks({
    existingWebPages,
    existingOpportunities,
    existingEvidences: [],
    existingHypotheses,
    hypothesisTargetPathsById,
    feishuInquiryRecords: [...feishuInquiryRecords].reverse(),
    now: new Date('2026-12-15T22:45:00Z'),
  });

  // Strict advancing-clock + input-order determinism
  assert.deepEqual(runA.rows, runB.rows);
  assert.equal(runA.rows.length, 4, 'Duplicate Feishu row and duplicate Gateway Opp MUST deduplicate to 4 unique rows');
  assert.equal(runA.stats.feishuRecordsScanned, 5);
  assert.equal(runA.stats.feishuRowsEmitted, 4);
  assert.equal(runA.stats.feishuTestRowsEmitted, 1);
  assert.equal(runA.stats.feishuRealMatchedRowsEmitted, 2);
  assert.equal(runA.stats.feishuRealUnmatchedRowsEmitted, 1);
  assert.equal(runA.stats.feishuUnregisteredLandingRowsEmitted, 1);

  // Sorted ascending by id; all 17 exact CRM_FUNNEL_HEADERS keys present; zero PII leaked
  for (let i = 1; i < runA.rows.length; i += 1) {
    assert.ok(runA.rows[i - 1].id.localeCompare(runA.rows[i].id) < 0, 'Rows MUST be sorted ascending by id');
  }
  const serialized = JSON.stringify(runA.rows);
  for (const pii of ['ceo@secret.example', 'alice@secret.example', '13800138000', 'Zhang San']) {
    assert.ok(!serialized.includes(pii), `PII "${pii}" MUST NEVER appear in emitted funnel rows`);
  }

  const evidenceKindEnum = new Set(
    crmObjectTypes.find(t => t.apiName === 'Evidence').properties.kind.schema.enum,
  );
  for (const row of runA.rows) {
    assert.deepEqual(Object.keys(row), [...CRM_FUNNEL_HEADERS]);
    assert.equal(row.kind, 'outreach_activity', 'Must satisfy strict Evidence.kind enum');
    assert.ok(evidenceKindEnum.has(row.kind), `row.kind "${row.kind}" MUST be in live Evidence.properties.kind.schema.enum`);
    assert.equal(row.sourceSystem, 'website_inquiry');
    assert.match(row.id, /^ev-funnel-inq-/);
    assert.ok(row.id.length >= 1 && row.id.length <= 200);
    assert.ok(row.name.length >= 1 && row.name.length <= 2000);
    assert.ok(row.notes.length >= 1 && row.notes.length <= 2000);
    assert.equal(isSourceObject('Evidence', row.id, row), true, 'id prefix ev-funnel- MUST satisfy FIELD_AUTHORITY.Evidence');
    assert.match(row.sourceVersion, /^feishu-website-inquiries:[0-9a-f]{12}$/);
    const parsedNotes = JSON.parse(row.notes);
    assert.deepEqual(Object.keys(parsedNotes), [
      'utmSource', 'utmMedium', 'utmCampaign', 'submitPagePath',
      'attributionScope', 'channel', 'source', 'referrerDomain', 'locale',
    ]);
  }

  const byInq = new Map(runA.rows.map(r => [r.inquiryId, r]));

  // Row 1: matched canon opp + active hypothesis deterministic tie-break ('hyp-202612-a-ont' < 'hyp-202612-b-ont', closed_won ignored)
  const rCanon = byInq.get('inq_20261213_canon');
  assert.equal(rCanon.id, 'ev-funnel-inq-inq_20261213_canon');
  assert.equal(rCanon.name, 'Website Inquiry Attribution: /ontology/ (inq_20261213_canon)');
  assert.equal(rCanon.sourceRef, '/ontology/');
  assert.equal(rCanon.landingPagePath, '/ontology/');
  assert.equal(rCanon.landingPageRegistered, true);
  assert.equal(rCanon.isTest, false);
  assert.equal(rCanon.occurredAt, '2026-12-13T02:00:00.000Z');
  assert.equal(rCanon.recordedAt, new Date(1797123600000).toISOString(), 'recordedAt MUST use immutable created_time, never last_modified_time');
  assert.equal(rCanon.matchedOpportunityId, 'opp-opp_recMatchedCanon');
  assert.equal(rCanon.confirmationState, 'confirmed');
  assert.equal(rCanon.hypothesisId, 'hyp-202612-a-ont');
  const rCanonNotes = JSON.parse(rCanon.notes);
  assert.equal(rCanonNotes.utmSource, 'google');
  assert.equal(rCanonNotes.utmMedium, 'organic');
  assert.equal(rCanonNotes.submitPagePath, '/contact/');
  assert.equal(rCanonNotes.referrerDomain, 'www.google.com');
  assert.equal(rCanonNotes.attributionScope, 'tab_first_touch');
  assert.equal(rCanonNotes.locale, 'en');

  // Row 2: UUID inquiryId intact, OpenAPI record_ids fallback to canonical opp-opp_<rec>, cancelled hypothesis ignored
  const rUuid = byInq.get('550e8400-e29b-41d4-a716-446655440000');
  assert.equal(rUuid.id, 'ev-funnel-inq-550e8400-e29b-41d4-a716-446655440000');
  assert.equal(rUuid.matchedOpportunityId, 'opp-opp_recUnseenOpp99');
  assert.equal(rUuid.confirmationState, 'confirmed');
  assert.equal(rUuid.hypothesisId, '');
  assert.equal(rUuid.landingPageRegistered, true);
  assert.equal(rUuid.isTest, false);

  // Row 3: unlinked real inquiry + unregistered landing page -> provisional + empty matchedOpportunityId + landingPageRegistered=false
  const rUnlinked = byInq.get('inq_20261213_unlinked');
  assert.equal(rUnlinked.matchedOpportunityId, '');
  assert.equal(rUnlinked.confirmationState, 'provisional');
  assert.equal(rUnlinked.landingPagePath, '/promo/unregistered-lp/');
  assert.equal(rUnlinked.landingPageRegistered, false);
  assert.equal(rUnlinked.isTest, false);

  // Row 4: test record + empty landing page defaults to '/' + link_record_ids matched legacy opp-recLegacyDirect
  const rTest = byInq.get('inq_20261213_smoke');
  assert.equal(rTest.landingPagePath, '/');
  assert.equal(rTest.sourceRef, '/');
  assert.equal(rTest.landingPageRegistered, true);
  assert.equal(rTest.isTest, true);
  assert.equal(rTest.matchedOpportunityId, 'opp-recLegacyDirect');
  assert.equal(rTest.occurredAt, '2026-09-26T07:08:54.323Z');
  assert.equal(rTest.recordedAt, '2026-09-26T07:08:54.323Z');
});

test('Item #176 Phase 1: fetchFeishuWebsiteInquiries projects strictly non-PII field IDs via lark-cli NDJSON pagination, cleans scratch dir, and degrades non-fatally on CLI failure', async (t) => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'mdn-feishu-larkcli-test-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  const seoCrmPath = join(tmpDir, 'seo-crm.json');
  writeFileSync(seoCrmPath, JSON.stringify({
    version: 1,
    baseToken: 'appTestBaseToken',
    inquiries: {
      tableId: DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID,
      fields: {
        id: { id: 'fldlvMldZR', type: 'text' },
        receivedAt: { id: 'fld5reTCuW', type: 'datetime' },
        landingPath: { id: 'fldYd1Rrqb', type: 'text' },
        opportunity: { id: 'fldLcf3KIi', type: 'link' },
        test: { id: 'fldKy6Nu4F', type: 'checkbox' },
      },
    },
  }));

  const cfg = loadFeishuWebsiteInquiriesConfig({ seoCrmConfigPath: seoCrmPath, env: {} });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.appToken, 'appTestBaseToken');
  assert.equal(cfg.tableId, 'tblr1YajEUwf6sRA');
  assert.equal(cfg.safeFieldIds.length, 14);
  for (const piiFieldId of ['fld63oM2cg', 'fldGuxwCfS', 'fldttHPi2i', 'fld8pDSrfM', 'fldP74DqIB']) {
    assert.ok(!cfg.safeFieldIds.includes(piiFieldId), `PII field ${piiFieldId} MUST NEVER be projected`);
  }

  const cliCalls = [];
  let observedScratchDir = null;
  const okRes = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: seoCrmPath,
    env: {},
    larkCliRunner: (args, cwd) => {
      cliCalls.push(args);
      observedScratchDir = cwd;
      // Verify ONLY the 14 safe --field-id flags are requested
      const requestedFieldIds = [];
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '--field-id') requestedFieldIds.push(args[i + 1]);
      }
      assert.deepEqual([...requestedFieldIds].sort(), [...FEISHU_WEBSITE_INQUIRY_SAFE_FIELD_IDS].sort());

      const outName = args[args.indexOf('--output') + 1];
      const offset = Number(args[args.indexOf('--offset') + 1]);
      const isPage0 = offset === 0;
      const rows = isPage0
        ? [{
            record_id: 'recPage0',
            'Renamed Inquiry ID': 'inq_page_0',
            '首次着陆页': '/ontology/',
            '接收时间': '2026-12-13T10:00:00+08:00',
            '测试记录': false,
            '关联机会': [{ id: 'recOppPage0' }],
            'Unexpected Email Leak': 'leak@example.com',
          }]
        : [{
            record_id: 'recPage1',
            'Renamed Inquiry ID': 'inq_page_1',
            '首次着陆页': '/',
            '接收时间': '2026-12-13T11:00:00+08:00',
            '测试记录': true,
            '关联机会': [],
          }];
      const manifest = {
        base_token: 'appTestBaseToken',
        table_id: 'tblr1YajEUwf6sRA',
        rev: 7,
        records_count: rows.length,
        has_more: isPage0,
        ...(isPage0 ? { next_offset: 1 } : {}),
        columns: {
          'Renamed Inquiry ID': { field_id: 'fldlvMldZR', field_type: 'text' },
          '首次着陆页': { field_id: 'fldYd1Rrqb', field_type: 'text' },
          '接收时间': { field_id: 'fld5reTCuW', field_type: 'datetime' },
          '测试记录': { field_id: 'fldKy6Nu4F', field_type: 'checkbox' },
          '关联机会': { field_id: 'fldLcf3KIi', field_type: 'link' },
          'Unexpected Email Leak': { field_id: 'fld63oM2cg', field_type: 'text' },
        },
      };
      writeFileSync(join(cwd, outName), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      writeFileSync(join(cwd, outName.replace(/\.ndjson$/, '.manifest.json')), JSON.stringify(manifest));
      return { ok: true };
    },
  });

  assert.equal(okRes.status, 'measured');
  assert.equal(okRes.transport, 'lark_cli');
  assert.equal(okRes.stats.pagesFetched, 2);
  assert.equal(okRes.stats.recordsFetched, 2);
  assert.equal(cliCalls.length, 2);
  assert.ok(observedScratchDir && !existsSync(observedScratchDir), 'Temp scratch export dir MUST be cleaned up');
  assert.equal(okRes.records[0].fields.fldlvMldZR, 'inq_page_0');
  assert.equal(Object.hasOwn(okRes.records[0].fields, 'fld63oM2cg'), false, 'Non-allowlisted PII field MUST be dropped');
  assert.ok(!JSON.stringify(okRes).includes('leak@example.com'));

  // Graceful non-fatal degradation on lark-cli failure
  const failedRes = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: seoCrmPath,
    env: {},
    larkCliRunner: () => {
      throw new Error('lark-cli unavailable (ENOENT)');
    },
  });
  assert.equal(failedRes.status, 'unavailable');
  assert.equal(failedRes.transport, 'lark_cli');
  assert.deepEqual(failedRes.records, []);
  assert.match(failedRes.warning, /ENOENT/);
});

test('Item #176 Phase 1 E2E: real dual loopback HTTP (Gateway + Feishu OpenAPI) verifies 17-col CSV, hypothesis follow_links, +60s advancing-clock idempotency, real-change run_pipeline trigger, and non-fatal Feishu API degradation', async (t) => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'mdn-feishu-funnel-e2e-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const outDir = join(tmpDir, 'pipeline-inputs');
  const statusFile = join(tmpDir, 'seo-geo-status.json');
  const gatewaySecret = 'tok-gw-e2e-never-leak-999';
  const feishuAppSecret = 'sec-feishu-e2e-never-leak-888';
  const feishuTenantToken = 't-feishu-tenant-never-leak-777';

  const pageHome = 'https://www.mandonothing.com/';
  const pageOnt = 'https://www.mandonothing.com/ontology/';
  const existingWebPages = [
    { ref: { type: 'WebPage', id: 'page-en-home' }, properties: { id: 'page-en-home', name: 'Home', url: pageHome, path: '/', locale: 'en', pageRole: 'homepage', contentIdentity: 'brand_overview', indexStatus: 'indexed' } },
    { ref: { type: 'WebPage', id: 'page-en-ontology' }, properties: { id: 'page-en-ontology', name: 'Ontology', url: pageOnt, path: '/ontology/', locale: 'en', pageRole: 'p1_commercial', contentIdentity: 'self_used_prod', indexStatus: 'indexed' } },
  ];
  const existingOpportunities = [
    { ref: { type: 'Opportunity', id: 'opp-opp_recFeishuOpp1' }, properties: { id: 'opp-opp_recFeishuOpp1', name: 'Ontology Pilot Opp', sourceId: 'opp_recFeishuOpp1', stage: 'qualified' } },
    { ref: { type: 'Opportunity', id: 'opp-gw-fallback' }, properties: { id: 'opp-gw-fallback', name: 'Gateway Native Inquiry Opp', sourceId: 'inq_20261210_gw1', stage: 'qualified', occurredAt: '2026-12-10T05:00:00Z', notes: 'Landing page /ontology/' } },
  ];
  const existingHypotheses = [
    { ref: { type: 'GrowthHypothesis', id: 'hyp-202612-ont-01' }, properties: { id: 'hyp-202612-ont-01', name: 'Ontology Answer-First', stage: 'observing' } },
  ];

  // Mutable live Feishu table state for Run 1 -> Run 2 (idempotent + last_modified_time ignored) -> Run 3 (real change) -> Run 4 (HTTP 500)
  // Note: fldlvMldZR is intentionally renamed to 'Website Inquiry Code' to verify /fields field_id -> field_name resolution!
  const feishuTableSchemaFields = [
    { field_id: 'fldlvMldZR', field_name: 'Website Inquiry Code', type: 1 },
    { field_id: 'fld5reTCuW', field_name: '接收时间', type: 5 },
    { field_id: 'fldYd1Rrqb', field_name: '首次着陆页', type: 1 },
    { field_id: 'fldLcf3KIi', field_name: '关联机会', type: 18 },
    { field_id: 'fldKy6Nu4F', field_name: '测试记录', type: 7 },
    { field_id: 'fld2TR8dp3', field_name: 'UTM Source', type: 1 },
    { field_id: 'fld0w9fahC', field_name: 'UTM Medium', type: 1 },
    { field_id: 'fldU73dooH', field_name: 'UTM Campaign', type: 1 },
    { field_id: 'fldfexmWLy', field_name: '提交页面', type: 1 },
    { field_id: 'fldK6mDciS', field_name: '归因范围', type: 1 },
    { field_id: 'fldQHLtIYk', field_name: '渠道', type: 1 },
    { field_id: 'fldIzE6Yr7', field_name: '来源', type: 1 },
    { field_id: 'fldlkLryyX', field_name: '来源域名', type: 1 },
    { field_id: 'fld1GEpyEl', field_name: '语言', type: 1 },
    // Non-allowlisted PII columns in table schema that MUST NEVER be requested in POST /records/search
    { field_id: 'fld63oM2cg', field_name: '邮箱', type: 1 },
    { field_id: 'fldGuxwCfS', field_name: '联系方式', type: 1 },
    { field_id: 'fldttHPi2i', field_name: '姓名', type: 1 },
  ];
  const expectedSafeFieldNames = feishuTableSchemaFields
    .filter(f => !['fld63oM2cg', 'fldGuxwCfS', 'fldttHPi2i'].includes(f.field_id))
    .map(f => f.field_name)
    .sort((a, b) => a.localeCompare(b));

  let feishuFail500 = false;
  let feishuRecords = [
    {
      record_id: 'recTest1',
      created_time: 1790406534323,
      last_modified_time: 1790406534323,
      fields: {
        'Website Inquiry Code': [{ type: 'text', text: 'inq_test_20260926_1' }],
        接收时间: 1790406534323,
        首次着陆页: [{ type: 'text', text: '/' }],
        关联机会: { link_record_ids: [] },
        测试记录: true,
        渠道: [{ type: 'text', text: 'direct' }],
        来源: [{ type: 'text', text: 'direct' }],
        邮箱: 'test-pii@secret.example',
        姓名: 'Private Tester',
      },
    },
    {
      record_id: 'recRealUnlinked',
      created_time: 1797123600000,
      last_modified_time: 1797123600000,
      fields: {
        'Website Inquiry Code': [{ type: 'text', text: '8f3c1111-2222-4333-8444-555555555555' }],
        接收时间: 1797123600000,
        首次着陆页: [{ type: 'text', text: '/ontology/' }],
        关联机会: { link_record_ids: [] },
        测试记录: false,
        'UTM Source': [{ type: 'text', text: 'google' }],
        'UTM Medium': [{ type: 'text', text: 'organic' }],
        'UTM Campaign': [{ type: 'text', text: 'ontology-apac' }],
        提交页面: [{ type: 'text', text: '/contact/' }],
        归因范围: [{ type: 'text', text: 'tab_first_touch' }],
        渠道: [{ type: 'text', text: 'organic_search' }],
        来源: [{ type: 'text', text: 'google' }],
        来源域名: [{ type: 'text', text: 'google.com' }],
        语言: [{ type: 'text', text: 'en' }],
        联系方式: '13900139000',
        邮箱: 'buyer@client.example',
      },
    },
  ];

  const feishuFieldsCalls = [];
  const feishuSearchCalls = [];

  // Loopback server 1: Mock Feishu OpenAPI (enforces GET /fields + server-side projected POST /records/search)
  const feishuServer = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (feishuFail500) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 99999, msg: `Feishu internal outage ${feishuAppSecret} ${feishuTenantToken}` }));
      return;
    }
    if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
      const body = JSON.parse(raw || '{}');
      assert.equal(body.app_id, 'cli_test_app');
      assert.equal(body.app_secret, feishuAppSecret);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 0, tenant_access_token: feishuTenantToken, expire: 7200 }));
      return;
    }
    if (req.method === 'GET' && req.url.startsWith('/open-apis/bitable/v1/apps/appTestBase/tables/tblr1YajEUwf6sRA/fields')) {
      assert.equal(req.headers.authorization, `Bearer ${feishuTenantToken}`);
      feishuFieldsCalls.push(req.url);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        code: 0,
        data: {
          has_more: false,
          items: feishuTableSchemaFields,
        },
      }));
      return;
    }
    if (req.method === 'POST' && req.url.startsWith('/open-apis/bitable/v1/apps/appTestBase/tables/tblr1YajEUwf6sRA/records/search')) {
      assert.equal(req.headers.authorization, `Bearer ${feishuTenantToken}`);
      const body = JSON.parse(raw || '{}');
      feishuSearchCalls.push({ url: req.url, body });
      assert.equal(body.automatic_fields, true);
      assert.deepEqual(body.field_names, expectedSafeFieldNames, 'OpenAPI search MUST request ONLY the allowlisted safe field_names');
      for (const piiCol of ['邮箱', '联系方式', '姓名']) {
        assert.ok(!body.field_names.includes(piiCol), `PII column ${piiCol} MUST NEVER be requested over HTTP`);
      }
      const requestedSet = new Set(body.field_names);
      const projectedItems = feishuRecords.map(rec => ({
        record_id: rec.record_id,
        created_time: rec.created_time,
        last_modified_time: rec.last_modified_time,
        fields: Object.fromEntries(
          Object.entries(rec.fields).filter(([k]) => requestedSet.has(k)),
        ),
      }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        code: 0,
        data: {
          has_more: false,
          items: projectedItems,
        },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  feishuServer.listen(0, '127.0.0.1');
  await once(feishuServer, 'listening');
  t.after(() => new Promise(r => feishuServer.close(r)));
  const feishuOpenApiBase = `http://127.0.0.1:${feishuServer.address().port}/open-apis`;

  // Loopback server 2: Mock Foundry Gateway
  const pipelineRunCalls = [];
  const followLinksCalls = [];
  let snapSeq = 0;
  let buildSeq = 0;
  const gatewayServer = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    assert.equal(req.headers.authorization, `Bearer ${gatewaySecret}`);

    if (req.url === '/ontology/query') {
      const type = body.query?.type;
      const items = type === 'WebPage'
        ? existingWebPages
        : type === 'Opportunity'
          ? existingOpportunities
          : type === 'GrowthHypothesis'
            ? existingHypotheses
            : [];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items }));
      return;
    }
    if (req.url === '/ontology/services/follow_links') {
      followLinksCalls.push(body);
      const targets = body.object?.id === 'hyp-202612-ont-01' && body.link === 'targetPage'
        ? [existingWebPages[1]]
        : [];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(targets));
      return;
    }
    if (req.url === '/ontology/services/ingest_time_series') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ sync: body.sync, seriesId: body.seriesId, written: body.points.length }));
      return;
    }
    if (req.url === '/ontology/services/list_pipelines') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        items: [
          { id: '99999999-9999-4999-8999-999999999901', name: 'pipe-mdn-site-crawl', version: '1.0.0', definition: { primaryInput: 'crawl', inputs: [{ alias: 'crawl', connectionName: 'mdn-site-crawl-csv' }] } },
          { id: '99999999-9999-4999-8999-999999999902', name: 'pipe-mdn-gsc-sync', version: '1.0.0', definition: { primaryInput: 'gsc', inputs: [{ alias: 'gsc', connectionName: 'mdn-gsc-sync-csv' }] } },
          { id: '99999999-9999-4999-8999-999999999903', name: 'pipe-mdn-crm-funnel-link', version: '1.0.0', definition: { primaryInput: 'funnel', inputs: [{ alias: 'funnel', connectionName: 'mdn-crm-funnel-link-csv' }] } },
          { id: '99999999-9999-4999-8999-999999999904', name: 'pipe-mdn-intent-cluster-refresh', version: '1.0.0', definition: { primaryInput: 'gscQueries', inputs: [{ alias: 'gscQueries', connectionName: 'mdn-gsc-queries-csv' }] } },
        ],
      }));
      return;
    }
    if (req.url === '/ontology/services/capture_input_snapshot') {
      snapSeq += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(snapSeq).padStart(12, '0')}` }));
      return;
    }
    if (req.url === '/ontology/services/get_pipeline_build') return res.end(JSON.stringify({ indexTxIds: ['tx-intent'] }));
    if (req.url === '/ontology/services/index_status') return res.end(JSON.stringify({ state: 'applied' }));
    if (req.url === '/ontology/services/run_pipeline') {
      buildSeq += 1;
      pipelineRunCalls.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(buildSeq).padStart(12, '0')}`, pipelineId: body.pipelineId, state: 'succeeded' }));
      return;
    }
    res.writeHead(404).end();
  });
  gatewayServer.listen(0, '127.0.0.1');
  await once(gatewayServer, 'listening');
  t.after(() => new Promise(r => gatewayServer.close(r)));
  const gatewayUrl = `http://127.0.0.1:${gatewayServer.address().port}`;

  const hybridFetcher = async (url, init) => {
    const s = String(url);
    if (s.startsWith(gatewayUrl) || s.startsWith(feishuOpenApiBase)) {
      return fetch(url, init);
    }
    if (s === 'https://www.mandonothing.com/sitemap.xml') {
      return new Response(`<urlset><url><loc>${pageHome}</loc></url><url><loc>${pageOnt}</loc></url></urlset>`);
    }
    if (s === pageHome) {
      return directHtml(s, `<html><head><title>MDN</title><link rel="canonical" href="${pageHome}"/><link rel="alternate" hreflang="en" href="${pageHome}"/></head></html>`);
    }
    if (s === pageOnt) {
      return directHtml(s, `<html><head><title>Ontology</title><link rel="canonical" href="${pageOnt}"/><link rel="alternate" hreflang="en" href="${pageOnt}"/></head></html>`);
    }
    if (s.includes('/searchAnalytics/query')) {
      const body = JSON.parse(init.body);
      if (Array.isArray(body.dimensions) && body.dimensions.includes('query')) {
        return Response.json({ rows: [{ keys: ['enterprise ontology platform', pageOnt], impressions: 20, clicks: 3, ctr: 3 / 20, position: 4.2 }] });
      }
      return Response.json({ rows: [{ keys: [pageOnt], impressions: 20, clicks: 3, position: 4.2 }] });
    }
    if (s.includes('/urlInspection/index:inspect')) {
      return Response.json({
        inspectionResult: {
          indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-12T08:00:00Z' },
        },
      });
    }
    throw new Error(`Unexpected external fetch: ${s}`);
  };

  const baseOpts = {
    outputDir: outDir,
    statusFile,
    gatewayUrl,
    token: gatewaySecret,
    seoCrmConfigPath: null,
    feishuConfigOverride: {
      appToken: 'appTestBase',
      tableId: 'tblr1YajEUwf6sRA',
      appId: 'cli_test_app',
      appSecret: feishuAppSecret,
      openApiBase: feishuOpenApiBase,
    },
    gscConfigOverride: { siteUrl: pageHome, gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'GSC_E2E_TOKEN', source: 'env' }),
    fetcher: hybridFetcher,
    env: {},
  };

  const t0 = new Date('2026-12-13T10:00:00Z');

  // Run 1: Initial extraction populates mdn_crm_funnel_link.csv with 2 Feishu rows + 1 Gateway opp row, resolves hypothesisId via follow_links, zero PII & zero secrets
  const r1 = await extractSeoGeoInputs({ ...baseOpts, now: t0 });
  assert.equal(r1.status, 'ok');
  assert.equal(r1.crmFunnel.feishuInquiries.status, 'measured');
  assert.equal(r1.crmFunnel.feishuInquiries.transport, 'openapi');
  assert.equal(feishuFieldsCalls.length, 1, 'OpenAPI MUST query GET /fields schema metadata first');
  assert.equal(feishuSearchCalls.length, 1, 'OpenAPI MUST query server-side projected POST /records/search');
  assert.equal(r1.crmFunnel.feishuInquiries.recordsFetched, 2);
  assert.equal(r1.crmFunnel.feishuInquiries.testRowsEmitted, 1);
  assert.equal(r1.crmFunnel.feishuInquiries.realUnmatchedRowsEmitted, 1);
  assert.equal(r1.crmFunnel.rowsEmitted, 3);
  assert.equal(followLinksCalls.length, 1);
  assert.deepEqual(r1.pipelineTrigger.triggered.map(x => x.name), [
    'pipe-mdn-site-crawl',
    'pipe-mdn-gsc-sync',
    'pipe-mdn-crm-funnel-link',
    'pipe-mdn-intent-cluster-refresh',
  ]);

  const funnelCsv1 = readFileSync(join(outDir, 'mdn_crm_funnel_link.csv'), 'utf8');
  const statusJson1 = readFileSync(statusFile, 'utf8');
  assert.ok(funnelCsv1.startsWith(CRM_FUNNEL_HEADERS.join(',') + '\n'));
  assert.ok(funnelCsv1.includes('ev-funnel-inq-8f3c1111-2222-4333-8444-555555555555'));
  assert.ok(funnelCsv1.includes('hyp-202612-ont-01'), 'Active GrowthHypothesis linked via follow_links MUST populate hypothesisId');
  for (const sensitive of ['test-pii@secret.example', 'Private Tester', '13900139000', 'buyer@client.example', feishuAppSecret, feishuTenantToken, gatewaySecret]) {
    assert.ok(!funnelCsv1.includes(sensitive), `Sensitive token/PII "${sensitive}" MUST NOT appear in mdn_crm_funnel_link.csv`);
    assert.ok(!statusJson1.includes(sensitive), `Sensitive token/PII "${sensitive}" MUST NOT appear in status receipt`);
  }

  // Run 2 (+60s advancing clock + unprojected edit bumping last_modified_time!):
  // identical attribution -> byte-identical CSV, changed=false, mtime preserved, 0 run_pipeline calls
  feishuRecords = [
    feishuRecords[0],
    {
      ...feishuRecords[1],
      last_modified_time: 1797129999000,
    },
  ];
  const pinned = new Date('2025-05-05T00:00:00.000Z');
  for (const f of ['mdn_site_crawl.csv', 'mdn_gsc_sync.csv', 'mdn_crm_funnel_link.csv', 'mdn_gsc_queries.csv']) {
    utimesSync(join(outDir, f), pinned, pinned);
  }
  pipelineRunCalls.length = 0;
  const r2 = await extractSeoGeoInputs({ ...baseOpts, now: new Date(t0.getTime() + 60_000) });
  assert.equal(r2.status, 'ok');
  assert.equal(r2.csvChanges.siteCrawl.changed, false);
  assert.equal(r2.csvChanges.gscSync.changed, false);
  assert.equal(r2.csvChanges.crmFunnelLink.changed, false);
  assert.equal(r2.csvChanges.gscQueries.changed, false);
  assert.equal(readFileSync(join(outDir, 'mdn_crm_funnel_link.csv'), 'utf8'), funnelCsv1);
  assert.equal(statSync(join(outDir, 'mdn_crm_funnel_link.csv')).mtimeMs, pinned.getTime());
  assert.equal(r2.pipelineTrigger.status, 'no_change');
  assert.equal(pipelineRunCalls.length, 0);

  // Run 3 (Real Feishu change: CRM links recFeishuOpp1 to the real inquiry!) -> ONLY mdn_crm_funnel_link.csv changes & immediately triggers pipe-mdn-crm-funnel-link
  feishuRecords = [
    feishuRecords[0],
    {
      ...feishuRecords[1],
      last_modified_time: 1797131111000,
      fields: {
        ...feishuRecords[1].fields,
        关联机会: { link_record_ids: ['recFeishuOpp1'] },
      },
    },
  ];
  pipelineRunCalls.length = 0;
  const r3 = await extractSeoGeoInputs({ ...baseOpts, now: new Date(t0.getTime() + 120_000) });
  assert.equal(r3.status, 'ok');
  assert.equal(r3.csvChanges.siteCrawl.changed, false);
  assert.equal(r3.csvChanges.gscSync.changed, false);
  assert.equal(r3.csvChanges.crmFunnelLink.changed, true);
  assert.equal(r3.crmFunnel.feishuInquiries.realMatchedRowsEmitted, 1);
  assert.equal(r3.crmFunnel.feishuInquiries.realUnmatchedRowsEmitted, 0);
  assert.deepEqual(r3.pipelineTrigger.triggered.map(x => x.name), ['pipe-mdn-crm-funnel-link']);
  assert.deepEqual(pipelineRunCalls.map(c => c.pipelineId), ['99999999-9999-4999-8999-999999999903']);
  const funnelCsv3 = readFileSync(join(outDir, 'mdn_crm_funnel_link.csv'), 'utf8');
  assert.ok(funnelCsv3.includes(',confirmed,') && funnelCsv3.includes(',opp-opp_recFeishuOpp1,'));

  // Run 4 (Feishu OpenAPI HTTP 500 failure) -> graceful non-fatal degradation without breaking site crawl, GSC, or Gateway funnel extraction,
  // AND preserves existing mdn_crm_funnel_link.csv on disk instead of clobbering it!
  feishuFail500 = true;
  pipelineRunCalls.length = 0;
  const r4 = await extractSeoGeoInputs({ ...baseOpts, now: new Date(t0.getTime() + 180_000) });
  assert.equal(r4.status, 'ok_with_warnings');
  assert.equal(r4.crmFunnel.feishuInquiries.status, 'unavailable');
  assert.equal(r4.csvChanges.crmFunnelLink.changed, false);
  assert.equal(r4.csvChanges.crmFunnelLink.preserved, true);
  assert.equal(readFileSync(join(outDir, 'mdn_crm_funnel_link.csv'), 'utf8'), funnelCsv3);
  assert.equal(pipelineRunCalls.length, 0);
  assert.equal(r4.siteCrawl.http200Count, 2, 'Site crawl MUST still succeed when Feishu fails');
  assert.equal(r4.gsc.status, 'measured', 'GSC sync MUST still succeed when Feishu fails');
  assert.equal(r4.crmFunnel.rowsEmitted, 1, 'Existing Gateway Opportunity funnel extraction MUST still succeed when Feishu fails');
  assert.ok(!JSON.stringify(r4).includes(feishuAppSecret), 'Feishu appSecret MUST NEVER leak on HTTP 500');
  assert.ok(!JSON.stringify(r4).includes(feishuTenantToken), 'Feishu tenant token MUST NEVER leak on HTTP 500');
  assert.ok(!readFileSync(statusFile, 'utf8').includes(feishuAppSecret));
});

test('Item #176 Hardening [P1+P2]: OpenAPI schema fail-closed & incomplete/stalled/50-page pagination fail-closed across BOTH OpenAPI and lark-cli without writing/overwriting mdn_crm_funnel_link.csv', async (t) => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'mdn-feishu-pagination-hardening-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  const safeSchema = [
    { field_id: 'fldlvMldZR', field_name: '咨询编号', type: 1 },
    { field_id: 'fld5reTCuW', field_name: '接收时间', type: 5 },
    { field_id: 'fldYd1Rrqb', field_name: '首次着陆页', type: 1 },
    { field_id: 'fldLcf3KIi', field_name: '关联机会', type: 18 },
    { field_id: 'fldKy6Nu4F', field_name: '测试记录', type: 7 },
  ];
  const openApiCfg = {
    appToken: 'appTestBaseToken',
    tableId: 'tblr1YajEUwf6sRA',
    accessToken: 't-tok-pagination-secret-001',
    openApiBase: 'https://open.feishu.test/open-apis',
  };

  // 1a. OpenAPI fails closed when GET /fields fails (HTTP 500) OR returns ONLY non-safe PII fields
  const fieldsHttp500 = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: null,
    feishuConfigOverride: openApiCfg,
    env: {},
    fetcher: async url => {
      assert.ok(String(url).includes('/fields'));
      return new Response(JSON.stringify({ code: 99999, msg: 'schema error' }), { status: 500 });
    },
  });
  assert.equal(fieldsHttp500.status, 'unavailable');
  assert.deepEqual(fieldsHttp500.records, []);
  assert.match(fieldsHttp500.warning, /fields metadata read failed/i);

  const missingSafeFields = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: null,
    feishuConfigOverride: openApiCfg,
    env: {},
    fetcher: async url => {
      assert.ok(String(url).includes('/fields'));
      return Response.json({
        code: 0,
        data: {
          has_more: false,
          items: [{ field_id: 'fld63oM2cg', field_name: '邮箱', type: 1 }],
        },
      });
    },
  });
  assert.equal(missingSafeFields.status, 'unavailable');
  assert.deepEqual(missingSafeFields.records, []);
  assert.match(missingSafeFields.warning, /missing required safe/i);

  // 1a-ii. OpenAPI multi-page GET /fields + multi-page POST /records/search with renamed columns succeeds cleanly
  const multiPageRes = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: null,
    feishuConfigOverride: openApiCfg,
    env: {},
    fetcher: async (url, init) => {
      const s = String(url);
      if (s.includes('/fields')) {
        if (!s.includes('page_token=f2')) {
          return Response.json({
            code: 0,
            data: {
              has_more: true,
              page_token: 'f2',
              items: [
                { field_id: 'fldlvMldZR', field_name: 'Renamed Code Col', type: 1 },
                { field_id: 'fld63oM2cg', field_name: '邮箱', type: 1 },
              ],
            },
          });
        }
        return Response.json({
          code: 0,
          data: {
            has_more: false,
            items: [{ field_id: 'fldYd1Rrqb', field_name: 'Renamed Landing Col', type: 1 }],
          },
        });
      }
      assert.equal(init.method, 'POST');
      const body = JSON.parse(init.body);
      assert.deepEqual(body.field_names, ['Renamed Code Col', 'Renamed Landing Col']);
      assert.equal(body.automatic_fields, true);
      if (!s.includes('page_token=r2')) {
        return Response.json({
          code: 0,
          data: {
            has_more: true,
            page_token: 'r2',
            items: [{ record_id: 'recMP1', created_time: 1797123600000, fields: { 'Renamed Code Col': 'inq_mp_1', 'Renamed Landing Col': '/ontology/' } }],
          },
        });
      }
      return Response.json({
        code: 0,
        data: {
          has_more: false,
          items: [{ record_id: 'recMP2', created_time: 1797123600000, fields: { 'Renamed Code Col': 'inq_mp_2', 'Renamed Landing Col': '/' } }],
        },
      });
    },
  });
  assert.equal(multiPageRes.status, 'measured');
  assert.equal(multiPageRes.incompletePagination, false);
  assert.equal(multiPageRes.stats.pagesFetched, 2);
  assert.equal(multiPageRes.records.length, 2);
  assert.equal(multiPageRes.records[0].fields.fldlvMldZR, 'inq_mp_1');
  assert.equal(multiPageRes.records[0].fields.fldYd1Rrqb, '/ontology/');
  assert.equal(multiPageRes.records[1].fields.fldlvMldZR, 'inq_mp_2');

  // 1b. OpenAPI has_more:true with empty page_token -> fails closed (incompletePagination=true)
  const emptyToken = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: null,
    feishuConfigOverride: openApiCfg,
    env: {},
    fetcher: async url => {
      if (String(url).includes('/fields')) {
        return Response.json({ code: 0, data: { has_more: false, items: safeSchema } });
      }
      return Response.json({
        code: 0,
        data: {
          has_more: true,
          page_token: '',
          items: [{ record_id: 'rec1', fields: { 咨询编号: 'inq_1', 首次着陆页: '/' } }],
        },
      });
    },
  });
  assert.equal(emptyToken.status, 'unavailable');
  assert.equal(emptyToken.incompletePagination, true);
  assert.deepEqual(emptyToken.records, []);
  assert.match(emptyToken.warning, /empty page_token/i);

  // 1c. OpenAPI has_more:true with repeated/stalled page_token -> fails closed
  const stalledToken = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: null,
    feishuConfigOverride: openApiCfg,
    env: {},
    fetcher: async url => {
      if (String(url).includes('/fields')) {
        return Response.json({ code: 0, data: { has_more: false, items: safeSchema } });
      }
      return Response.json({
        code: 0,
        data: {
          has_more: true,
          page_token: 'stuck-cursor-1',
          items: [{ record_id: 'rec1', fields: { 咨询编号: 'inq_1', 首次着陆页: '/' } }],
        },
      });
    },
  });
  assert.equal(stalledToken.status, 'unavailable');
  assert.equal(stalledToken.incompletePagination, true);
  assert.deepEqual(stalledToken.records, []);
  assert.match(stalledToken.warning, /repeated\/stalled page_token/i);

  // 1d. OpenAPI hits 50-page cap with has_more:true -> fails closed (NEVER returns truncated 50-page snapshot!)
  let openApiPages = 0;
  const openApiCap50 = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: null,
    feishuConfigOverride: openApiCfg,
    env: {},
    fetcher: async url => {
      if (String(url).includes('/fields')) {
        return Response.json({ code: 0, data: { has_more: false, items: safeSchema } });
      }
      openApiPages += 1;
      return Response.json({
        code: 0,
        data: {
          has_more: true,
          page_token: `tok-${openApiPages}`,
          items: [{ record_id: `rec${openApiPages}`, fields: { 咨询编号: `inq_${openApiPages}`, 首次着陆页: '/' } }],
        },
      });
    },
  });
  assert.equal(openApiPages, 50);
  assert.equal(openApiCap50.status, 'unavailable');
  assert.equal(openApiCap50.incompletePagination, true);
  assert.deepEqual(openApiCap50.records, []);
  assert.match(openApiCap50.warning, /50-page cap/i);

  // 2a. lark-cli hits 50-page cap with has_more:true -> fails closed
  const seoCrmPath = join(tmpDir, 'seo-crm.json');
  writeFileSync(seoCrmPath, JSON.stringify({
    version: 1,
    baseToken: 'appTestBaseToken',
    inquiries: { tableId: 'tblr1YajEUwf6sRA', fields: {} },
  }));
  let cliPages = 0;
  const cliCap50 = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: seoCrmPath,
    env: {},
    larkCliRunner: (args, cwd) => {
      cliPages += 1;
      const outName = args[args.indexOf('--output') + 1];
      const offset = Number(args[args.indexOf('--offset') + 1]);
      writeFileSync(join(cwd, outName), JSON.stringify({ record_id: `recCli${cliPages}`, 咨询编号: `inq_cli_${cliPages}` }) + '\n');
      writeFileSync(join(cwd, outName.replace(/\.ndjson$/, '.manifest.json')), JSON.stringify({
        base_token: 'appTestBaseToken',
        table_id: 'tblr1YajEUwf6sRA',
        rev: 10,
        records_count: 1,
        has_more: true,
        next_offset: offset + 1,
        columns: { 咨询编号: { field_id: 'fldlvMldZR', field_type: 'text' } },
      }));
      return { ok: true };
    },
  });
  assert.equal(cliPages, 50);
  assert.equal(cliCap50.status, 'unavailable');
  assert.equal(cliCap50.incompletePagination, true);
  assert.deepEqual(cliCap50.records, []);
  assert.match(cliCap50.warning, /50-page cap/i);

  // 2b. lark-cli stalled next_offset <= offset -> fails closed
  const cliStalled = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: seoCrmPath,
    env: {},
    larkCliRunner: (args, cwd) => {
      const outName = args[args.indexOf('--output') + 1];
      writeFileSync(join(cwd, outName), JSON.stringify({ record_id: 'recStall', 咨询编号: 'inq_stall' }) + '\n');
      writeFileSync(join(cwd, outName.replace(/\.ndjson$/, '.manifest.json')), JSON.stringify({
        base_token: 'appTestBaseToken',
        table_id: 'tblr1YajEUwf6sRA',
        rev: 10,
        records_count: 1,
        has_more: true,
        next_offset: 0,
        columns: { 咨询编号: { field_id: 'fldlvMldZR', field_type: 'text' } },
      }));
      return { ok: true };
    },
  });
  assert.equal(cliStalled.status, 'unavailable');
  assert.equal(cliStalled.incompletePagination, true);
  assert.deepEqual(cliStalled.records, []);
  assert.match(cliStalled.warning, /stalled or invalid next_offset/i);

  // 3. extractSeoGeoInputs MUST NOT emit OR overwrite mdn_crm_funnel_link.csv when Feishu pagination is incomplete!
  const freshOutDir = join(tmpDir, 'fresh-out');
  const freshReceipt = await extractSeoGeoInputs({
    outputDir: freshOutDir,
    statusFile: join(tmpDir, 'fresh-status.json'),
    skipGateway: true,
    skipCrawl: true,
    skipGsc: true,
    seoCrmConfigPath: null,
    feishuConfigOverride: openApiCfg,
    env: {},
    fetcher: async url => {
      if (String(url).includes('/fields')) {
        return Response.json({ code: 0, data: { has_more: false, items: safeSchema } });
      }
      return Response.json({
        code: 0,
        data: { has_more: true, page_token: '', items: [] },
      });
    },
  });
  assert.equal(freshReceipt.status, 'ok_with_warnings');
  assert.equal(freshReceipt.crmFunnel.feishuInquiries.status, 'unavailable');
  assert.equal(freshReceipt.crmFunnel.feishuInquiries.incompletePagination, true);
  assert.equal(freshReceipt.csvChanges.crmFunnelLink.skipped, true);
  assert.equal(freshReceipt.csvChanges.crmFunnelLink.reason, 'feishu_incomplete_pagination');
  assert.equal(existsSync(join(freshOutDir, 'mdn_crm_funnel_link.csv')), false, 'Truncated snapshot MUST NOT create mdn_crm_funnel_link.csv');

  // Existing valid CSV MUST be preserved untouched on incomplete pagination!
  const priorOutDir = join(tmpDir, 'prior-out');
  mkdirSync(priorOutDir, { recursive: true });
  const priorCsvPath = join(priorOutDir, 'mdn_crm_funnel_link.csv');
  const priorContent = CRM_FUNNEL_HEADERS.join(',') + '\nev-funnel-inq-prior,Prior,outreach_activity,/,feishu-website-inquiries:000000000000,2026-12-13T00:00:00.000Z,2026-12-13T00:00:00.000Z,website_inquiry,prior,provisional,{},,prior,,/,false,true\n';
  writeFileSync(priorCsvPath, priorContent, 'utf8');
  const pinned = new Date('2025-06-06T00:00:00.000Z');
  utimesSync(priorCsvPath, pinned, pinned);
  const priorReceipt = await extractSeoGeoInputs({
    outputDir: priorOutDir,
    statusFile: join(tmpDir, 'prior-status.json'),
    skipGateway: true,
    skipCrawl: true,
    skipGsc: true,
    forceTrigger: true,
    seoCrmConfigPath: null,
    feishuConfigOverride: openApiCfg,
    env: {},
    fetcher: async url => {
      if (String(url).includes('/fields')) {
        return Response.json({ code: 0, data: { has_more: false, items: safeSchema } });
      }
      return Response.json({
        code: 0,
        data: { has_more: true, page_token: '', items: [] },
      });
    },
  });
  assert.equal(priorReceipt.csvChanges.crmFunnelLink.preserved, true);
  assert.equal(priorReceipt.csvChanges.crmFunnelLink.changed, false);
  assert.equal(readFileSync(priorCsvPath, 'utf8'), priorContent);
  assert.equal(statSync(priorCsvPath).mtimeMs, pinned.getTime());
});

test('Item #176 Hardening [P2]: immutable recordedAt across last_modified_time edits and lark-cli vs OpenAPI parity', () => {
  const existingWebPages = [{ properties: { id: 'page-en-ontology', path: '/ontology/' } }];
  const baseFields = {
    fldlvMldZR: 'inq_20261213_parity',
    fld5reTCuW: '2026-12-13T10:00:00.000+08:00',
    fldYd1Rrqb: '/ontology/',
    fldLcf3KIi: [{ id: 'recOppParity' }],
    fldKy6Nu4F: false,
    fld2TR8dp3: 'google',
    fld0w9fahC: 'organic',
    fldU73dooH: 'parity-check',
    fldfexmWLy: '/contact/',
    fldK6mDciS: 'tab_first_touch',
    fldQHLtIYk: 'organic_search',
    fldIzE6Yr7: 'google',
    fldlkLryyX: 'google.com',
    fld1GEpyEl: 'en',
  };

  // lark-cli record (no created_time, no last_modified_time)
  const larkCliRes = extractCrmFunnelLinks({
    existingWebPages,
    feishuInquiryRecords: [{ record_id: 'recParity1', fields: baseFields }],
  });
  // OpenAPI record with same created_time instant as receivedAt AND later last_modified_time
  const openApiBeforeEdit = extractCrmFunnelLinks({
    existingWebPages,
    feishuInquiryRecords: [{
      record_id: 'recParity1',
      created_time: Date.parse('2026-12-13T02:00:00.000Z'),
      last_modified_time: Date.parse('2026-12-13T05:00:00.000Z'),
      fields: baseFields,
    }],
  });
  // OpenAPI record after unprojected internal sales note edit bumps last_modified_time again
  const openApiAfterEdit = extractCrmFunnelLinks({
    existingWebPages,
    feishuInquiryRecords: [{
      record_id: 'recParity1',
      created_time: Date.parse('2026-12-13T02:00:00.000Z'),
      last_modified_time: Date.parse('2026-12-14T18:30:00.000Z'),
      fields: baseFields,
    }],
  });

  assert.deepEqual(larkCliRes.rows, openApiBeforeEdit.rows);
  assert.deepEqual(openApiBeforeEdit.rows, openApiAfterEdit.rows);
  assert.equal(larkCliRes.rows[0].recordedAt, '2026-12-13T02:00:00.000Z');
  assert.equal(larkCliRes.rows[0].sourceVersion, openApiAfterEdit.rows[0].sourceVersion);
});

test('Item #176 Hardening [P2]: preserves existing Gateway Evidence.id on legacy ev-funnel-<digest> migration while emitting canonical ev-funnel-inq-<inquiryId> for new inquiries', () => {
  const existingWebPages = [{ properties: { id: 'page-en-ontology', path: '/ontology/' } }];
  const existingOpportunities = [
    { ref: { type: 'Opportunity', id: 'opp-opp_recOldOpp' }, properties: { id: 'opp-opp_recOldOpp', sourceId: 'opp_recOldOpp', stage: 'qualified' } },
    { ref: { type: 'Opportunity', id: 'opp-opp_recNewOpp' }, properties: { id: 'opp-opp_recNewOpp', sourceId: 'opp_recNewOpp', stage: 'proposal' } },
  ];
  const existingEvidences = [
    {
      ref: { type: 'Evidence', id: 'ev-funnel-legacy99aabb' },
      properties: {
        id: 'ev-funnel-legacy99aabb',
        name: '官网询盘归因 inq_20261209_legacy -> Old Opp',
        kind: 'outreach_activity',
        sourceRef: 'growth-funnel:organic:/ontology/',
        sourceVersion: 'crm:111111111111',
        occurredAt: '2026-12-09T08:00:00.000Z',
        recordedAt: '2026-12-09T08:00:00.000Z',
        sourceSystem: 'pipe-mdn-crm-funnel-link',
        sourceId: 'inq_20261209_legacy',
        confirmationState: 'confirmed',
        matchedOpportunityId: 'opp-opp_recOldOpp',
      },
    },
  ];

  const res = extractCrmFunnelLinks({
    existingWebPages,
    existingOpportunities,
    existingEvidences,
    feishuInquiryRecords: [
      {
        // Migrated inquiry: reassigns opportunity to opp-opp_recNewOpp -> MUST reuse ev-funnel-legacy99aabb in-place!
        record_id: 'recLegacyMig',
        fields: {
          fldlvMldZR: 'inq_20261209_legacy',
          fld5reTCuW: '2026-12-09T16:00:00+08:00',
          fldYd1Rrqb: '/ontology/',
          fldLcf3KIi: [{ id: 'recNewOpp' }],
          fldKy6Nu4F: false,
          fld2TR8dp3: 'google',
        },
      },
      {
        // Brand-new inquiry -> MUST emit canonical ev-funnel-inq-<inquiryId>
        record_id: 'recBrandNew',
        fields: {
          fldlvMldZR: 'inq_20261213_brandnew',
          fld5reTCuW: '2026-12-13T10:00:00+08:00',
          fldYd1Rrqb: '/ontology/',
          fldLcf3KIi: [{ id: 'recNewOpp' }],
          fldKy6Nu4F: false,
          fld2TR8dp3: 'bing',
        },
      },
    ],
  });

  assert.equal(res.rows.length, 2, 'MUST NOT emit duplicate Evidence rows for migrated inquiry');
  const byInq = new Map(res.rows.map(r => [r.inquiryId, r]));
  const migrated = byInq.get('inq_20261209_legacy');
  const brandNew = byInq.get('inq_20261213_brandnew');
  assert.equal(migrated.id, 'ev-funnel-legacy99aabb', 'Existing legacy Evidence.id MUST be preserved for in-place upsert');
  assert.equal(migrated.matchedOpportunityId, 'opp-opp_recNewOpp', 'Updated opportunity link MUST apply onto preserved Evidence.id');
  assert.equal(migrated.sourceSystem, 'website_inquiry');
  assert.equal(isSourceObject('Evidence', migrated.id, migrated), true);
  assert.equal(brandNew.id, 'ev-funnel-inq-inq_20261213_brandnew', 'New inquiry MUST emit canonical ev-funnel-inq-<inquiryId>');
});

test('Item #176 Hardening [Hygiene]: resolves ~/ and relative watchwords configFile against websiteRepoDir, scrubs Bearer/secrets unconditionally, and bounds escaped notes JSON <= 2000 chars', async (t) => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'mdn-feishu-hygiene-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  // 1. Relative businessReporting.configFile resolves against websiteRepoDir (NOT process.cwd()), and ~/ expands to homedir()
  const fakeRepo = join(tmpDir, 'fake-website-repo');
  mkdirSync(join(fakeRepo, 'data', 'seo'), { recursive: true });
  mkdirSync(join(fakeRepo, 'config'), { recursive: true });
  writeFileSync(join(fakeRepo, 'data', 'seo', 'watchwords.json'), JSON.stringify({
    businessReporting: { configFile: 'config/seo-crm.json' },
  }));
  writeFileSync(join(fakeRepo, 'config', 'seo-crm.json'), JSON.stringify({
    version: 1,
    baseToken: 'appRelativeBaseToken',
    inquiries: { tableId: 'tblr1YajEUwf6sRA', fields: {} },
  }));
  const relCfg = loadFeishuWebsiteInquiriesConfig({ websiteRepoDir: fakeRepo, env: {} });
  assert.equal(relCfg.configured, true);
  assert.equal(relCfg.appToken, 'appRelativeBaseToken');
  assert.equal(relCfg.configPath, join(fakeRepo, 'config', 'seo-crm.json'));

  const tildeCfg = loadFeishuWebsiteInquiriesConfig({
    seoCrmConfigPath: '~/nonexistent-seo-crm-hygiene-test.json',
    env: {},
  });
  assert.equal(tildeCfg.configPath, join(homedir(), 'nonexistent-seo-crm-hygiene-test.json'));

  // 2. Unconditional Bearer + appSecret + accessToken scrubbing in injected / OpenAPI / lark-cli catch blocks
  const bearerLeakRes = await fetchFeishuWebsiteInquiries({
    seoCrmConfigPath: null,
    feishuConfigOverride: {
      appToken: 'appTestBaseToken',
      appSecret: 'sec-hygiene-secret-xyz',
      accessToken: 'tok-hygiene-access-abc',
    },
    env: {},
    feishuInquiriesFetcher: async () => {
      throw new Error('Upstream error with Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.leaked.token, sec-hygiene-secret-xyz, and tok-hygiene-access-abc');
    },
  });
  assert.equal(bearerLeakRes.status, 'error');
  assert.ok(!bearerLeakRes.warning.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(!bearerLeakRes.warning.includes('sec-hygiene-secret-xyz'));
  assert.ok(!bearerLeakRes.warning.includes('tok-hygiene-access-abc'));
  assert.match(bearerLeakRes.warning, /Bearer \[REDACTED\]/);

  // 3. Heavily escaped UTM values (quotes + backslashes) still serialize to valid JSON <= 2000 chars with all 9 keys
  const quoteSpam = '"\\'.repeat(200);
  const boundedRes = extractCrmFunnelLinks({
    existingWebPages: [{ properties: { id: 'page-en-home', path: '/' } }],
    feishuInquiryRecords: [{
      record_id: 'recBounded1',
      fields: {
        fldlvMldZR: 'inq_20261213_bounded',
        fld5reTCuW: '2026-12-13T10:00:00+08:00',
        fldYd1Rrqb: '/',
        fldKy6Nu4F: false,
        fld2TR8dp3: quoteSpam,
        fld0w9fahC: quoteSpam,
        fldU73dooH: quoteSpam,
        fldfexmWLy: `/${quoteSpam}`,
        fldK6mDciS: quoteSpam,
        fldQHLtIYk: quoteSpam,
        fldIzE6Yr7: quoteSpam,
        fldlkLryyX: `${quoteSpam}.example.com`,
        fld1GEpyEl: quoteSpam,
      },
    }],
  });
  assert.equal(boundedRes.rows.length, 1);
  const notesStr = boundedRes.rows[0].notes;
  assert.ok(notesStr.length <= 2000, `Serialized notes JSON length ${notesStr.length} MUST be <= 2000`);
  const parsedNotes = JSON.parse(notesStr);
  assert.deepEqual(Object.keys(parsedNotes), [
    'utmSource', 'utmMedium', 'utmCampaign', 'submitPagePath',
    'attributionScope', 'channel', 'source', 'referrerDomain', 'locale',
  ]);
});
