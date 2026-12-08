import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkGrowthMachineryCompliance,
  evaluateGrowthReleaseDrift,
  resolveAttestedDeployReceipt,
  shaPrefixMatches,
} from './implementation.mjs';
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
  evaluateHreflangReciprocity,
  extractCrmFunnelLinks,
  extractGscSync,
  parseHtmlSeoSignals,
  parseSitemapUrls,
} from './sync/extract-seo-geo-inputs.mjs';

// ---------------------------------------------------------------------------
// Deliverable 2: Batched-Deploy Ancestor SHA Compliance Fix
// ---------------------------------------------------------------------------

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
        ref: { id: 'opp-web-001' },
        properties: {
          name: 'APAC Enterprise Pilot Inquiry',
          sourceId: 'inq_20261209_001',
          stage: 'qualified',
          notes: 'Landing page /guides/business-ontology-vs-rag/',
        },
      },
    ],
    existingEvidences: [],
  });
  assert.equal(matched.rows.length, 1);
  assert.equal(matched.rows[0].matchedOpportunityId, 'opp-web-001');
  assert.equal(matched.rows[0].inquiryId, 'inq_20261209_001');
  assert.equal(matched.rows[0].landingPageRegistered, true);
  assert.equal(matched.rows[0].isTest, false);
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
    ['ActiveGrowthHypotheses', 'UnindexedCoreWebPages', 'PendingDistributionAssets'],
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
