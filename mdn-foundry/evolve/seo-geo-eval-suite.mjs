/**
 * Standalone zero-dependency SEO & GEO EvaluationSuite builder and governed refresh helper.
 *
 * Extracted into evolve/ so both Forge source scripts (`deploy/activate-v080-seo-geo.mjs`)
 * and flattened host runtime schedules (`~/.mdn-company/runtime/evolve/run-scheduled-aip-eval.mjs`)
 * can build and refresh `MDN_SEO_GEO_Evaluation_Suite` without pulling in `workshop/` or `capabilities/`.
 */

export const SEO_GEO_EVALUATION_SUITE_SPEC = Object.freeze({
  name: 'MDN_SEO_GEO_Evaluation_Suite',
  requestId: 'mdn-seo-geo-eval-suite-v081',
  caseName: 'SeoGeoInvariants_v081',
  variants: Object.freeze({
    guardsAndSecurity: 'GeoGuardAndDynamicSecurity',
    batchedDeployPositive: 'BatchedDeployCompliancePositive',
    batchedDeployNegative: 'BatchedDeployDriftDetectionNegative',
  }),
});

export function buildSeoGeoEvaluationTrial({
  mdnOrg,
  sonicPerson,
  growthProject,
  sampleCluster,
  sampleWebPage,
  setCases = [],
  evaluatedAt = '2026-12-08T22:25:00Z',
}) {
  const evidenceMap = new Map();
  const addEvidence = obj => {
    if (!obj?.ref || !obj?.revision) return;
    evidenceMap.set(`${obj.ref.type}:${obj.ref.id}`, { object: obj.ref, revision: obj.revision });
  };
  for (const obj of [mdnOrg, sonicPerson, growthProject, sampleCluster, sampleWebPage]) {
    addEvidence(obj);
  }
  for (const item of setCases ?? []) {
    for (const ev of item.evidence ?? []) {
      if (evidenceMap.size >= 20) break;
      if (ev?.object && ev?.revision) {
        evidenceMap.set(`${ev.object.type}:${ev.object.id}`, { object: ev.object, revision: ev.revision });
      }
    }
  }

  const inputs = {
    mdnOrg: mdnOrg.ref,
    sonicPerson: sonicPerson.ref,
    growthProject: growthProject.ref,
    sampleCluster: sampleCluster.ref,
    sampleWebPage: sampleWebPage.ref,
  };

  // Variant 1: Unmeasured GEO protection + 28d Observation Window guard + Dynamic Security isolation
  const variant1Steps = [
    {
      kind: 'check',
      name: 'RejectFakeFalseOnUnmeasuredGeo',
      function: 'CanRecordGeoCitationRun',
      path: [],
      input: {
        measurementStatus: { value: 'unmeasured_auth_blocked' },
        brandMentioned: { value: false },
        citedUrls: { value: [] },
      },
      equals: false,
    },
    {
      kind: 'action',
      name: 'RecordValidUnmeasuredGeoRun',
      action: 'RecordGeoCitationRun',
      input: {
        id: { value: 'georun-20261208-chatgpt_search-eval-01' },
        name: { value: 'Eval Suite Unmeasured GEO Run' },
        platform: { value: 'chatgpt_search' },
        questionSetVersion: { value: 'eval-v081' },
        runKind: { value: 'baseline_fixed' },
        promptText: { value: 'enterprise business ontology vs RAG' },
        locale: { value: 'en' },
        region: { value: 'SG' },
        webSearchEnabled: { value: true },
        measurementStatus: { value: 'unmeasured_auth_blocked' },
        citedUrls: { value: [] },
        rawAnswerRef: { value: 'eval://geo/unmeasured-v081.txt' },
        dedupeKey: { value: 'eval-suite-unmeasured-v081' },
        cluster: { input: 'sampleCluster' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'RegisterObservationProtectedPage',
      action: 'RegisterWebPage',
      input: {
        id: { value: 'page-en-eval-obs-guard' },
        name: { value: 'Eval Observation Protected Page' },
        url: { value: 'https://www.mandonothing.com/eval-obs-guard/' },
        path: { value: '/eval-obs-guard/' },
        locale: { value: 'en' },
        pageRole: { value: 'decision_guide' },
        contentIdentity: { value: 'architecture_guide' },
        indexStatus: { value: 'indexed' },
        observationWindowEnd: { value: '2099-01-01T00:00:00Z' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'check',
      name: 'BlockHypothesisInObservationWindow',
      function: 'CanProposeGrowthHypothesis',
      path: [],
      input: {
        targetPage: { result: 'RegisterObservationProtectedPage' },
        cluster: { input: 'sampleCluster' },
      },
      equals: false,
    },
    {
      kind: 'check',
      name: 'AllowOverrideInObservationWindow',
      function: 'CanProposeGrowthHypothesis',
      path: [],
      input: {
        targetPage: { result: 'RegisterObservationProtectedPage' },
        cluster: { input: 'sampleCluster' },
        overrideReason: { value: 'Emergency compliance copy correction' },
      },
      equals: true,
    },
    {
      kind: 'action',
      name: 'CreateConfidentialProject',
      action: 'RegisterProject',
      input: {
        id: { value: 'proj-eval-confidential-guard' },
        name: { value: 'Eval Confidential Client Project' },
        kind: { value: 'client_delivery' },
        objective: { value: 'Verify client_confidential Dynamic Security isolation' },
        dataScope: { value: 'client_confidential' },
        businessOwnerOrg: { input: 'mdnOrg' },
        primaryOwnerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'check',
      name: 'BlockConfidentialExternalDistribution',
      function: 'CanProposeExternalDistribution',
      path: [],
      input: {
        contentIdentity: { value: 'architecture_guide' },
        dataScope: { value: 'company_internal' },
        targetPage: { input: 'sampleWebPage' },
        cluster: { input: 'sampleCluster' },
        sourceObjects: { value: [{ type: 'Project', id: 'proj-eval-confidential-guard' }] },
        name: { value: 'Eval Confidential Provenance Attempt' },
      },
      equals: false,
    },
    {
      kind: 'check',
      name: 'BlockExecutiveOnlyExternalDistribution',
      function: 'CanProposeExternalDistribution',
      path: [],
      input: {
        contentIdentity: { value: 'architecture_guide' },
        dataScope: { value: 'executive_only' },
        targetPage: { input: 'sampleWebPage' },
        cluster: { input: 'sampleCluster' },
        name: { value: 'Eval Executive Only Attempt' },
      },
      equals: false,
    },
    {
      kind: 'check',
      name: 'AssertCompliantAfterGuardTests',
      function: 'CheckGrowthMachineryCompliance',
      path: ['compliant'],
      input: {},
      equals: true,
    },
  ];

  // Variant 2: Positive batched descendant deploy compliance (PR #36 + PR #38 deployed together @ 8d72c3dd)
  const variant2Steps = [
    {
      kind: 'action',
      name: 'RegisterBatchedTargetPage',
      action: 'RegisterWebPage',
      input: {
        id: { value: 'page-en-eval-batch-target' },
        name: { value: 'Eval Batched Deploy Target Page' },
        url: { value: 'https://www.mandonothing.com/eval-batch-target/' },
        path: { value: '/eval-batch-target/' },
        locale: { value: 'en' },
        pageRole: { value: 'decision_guide' },
        contentIdentity: { value: 'architecture_guide' },
        indexStatus: { value: 'indexed' },
        deployedSha: { value: '1111111aaaaaaa' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'ProposeAncestorPr36',
      action: 'ProposeGrowthHypothesis',
      input: {
        id: { value: 'hyp-202612-eval-pr36' },
        name: { value: 'Eval Batched PR36 Ancestor' },
        hypothesis: { value: 'Verify batched deploy clears ancestor SHA drift' },
        requiredEvidenceSummary: { value: 'Eval suite synthetic PR36 baseline' },
        stage: { value: 'pr_opened' },
        project: { input: 'growthProject' },
        targetPage: { result: 'RegisterBatchedTargetPage' },
        cluster: { input: 'sampleCluster' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'ProposeAncestorPr38',
      action: 'ProposeGrowthHypothesis',
      input: {
        id: { value: 'hyp-202612-eval-pr38' },
        name: { value: 'Eval Batched PR38 Ancestor' },
        hypothesis: { value: 'Verify batched deploy clears second ancestor SHA drift' },
        requiredEvidenceSummary: { value: 'Eval suite synthetic PR38 baseline' },
        stage: { value: 'pr_opened' },
        project: { input: 'growthProject' },
        targetPage: { result: 'RegisterBatchedTargetPage' },
        cluster: { input: 'sampleCluster' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'MergeAncestorPr36',
      action: 'RecordGrowthPrMerged',
      input: {
        hypothesis: { result: 'ProposeAncestorPr36' },
        expectedRevision: { value: 1 },
        prUrl: { value: 'https://github.com/proerror77/man-do-nothing/pull/36' },
        mergeSha: { value: 'aa43c3a2937c1ff90973c431dd861a088d8167a6' },
        occurredAt: { value: '2026-12-08T16:08:14Z' },
      },
    },
    {
      kind: 'action',
      name: 'MergeAncestorPr38',
      action: 'RecordGrowthPrMerged',
      input: {
        hypothesis: { result: 'ProposeAncestorPr38' },
        expectedRevision: { value: 1 },
        prUrl: { value: 'https://github.com/proerror77/man-do-nothing/pull/38' },
        mergeSha: { value: '995089779c870e3b73c63c41e9202d26fd085275' },
        occurredAt: { value: '2026-12-08T20:27:44Z' },
      },
    },
    {
      kind: 'action',
      name: 'ConfirmBatchDeployPr36',
      action: 'ConfirmWebPageDeployment',
      input: {
        hypothesis: { result: 'ProposeAncestorPr36' },
        expectedRevision: { value: 2 },
        deploymentEvidenceRef: { value: 'cf-pages:090ce040-7805-4f4d-beaa-33fe5d710fb5' },
        deployedSha: { value: '8d72c3ddaa5817634bc9bfdf0816655e750c2890' },
        deployedAt: { value: '2026-12-08T22:20:37Z' },
      },
    },
    {
      kind: 'action',
      name: 'ConfirmBatchDeployPr38',
      action: 'ConfirmWebPageDeployment',
      input: {
        hypothesis: { result: 'ProposeAncestorPr38' },
        expectedRevision: { value: 2 },
        deploymentEvidenceRef: { value: 'cf-pages:090ce040-7805-4f4d-beaa-33fe5d710fb5' },
        deployedSha: { value: '8d72c3ddaa5817634bc9bfdf0816655e750c2890' },
        deployedAt: { value: '2026-12-08T22:20:37Z' },
      },
    },
    {
      kind: 'check',
      name: 'AssertZeroReleaseDrifts',
      function: 'CheckGrowthMachineryCompliance',
      path: ['totalDrifts'],
      input: {},
      equals: 0,
    },
    {
      kind: 'check',
      name: 'AssertBatchedDeployCompliant',
      function: 'CheckGrowthMachineryCompliance',
      path: ['compliant'],
      input: {},
      equals: true,
    },
  ];

  // Variant 3: Negative drift detection (un-deployed pr_merged AND rolled-back page.deployedSha mismatch)
  const variant3Steps = [
    {
      kind: 'action',
      name: 'RegisterDriftTargetPage',
      action: 'RegisterWebPage',
      input: {
        id: { value: 'page-en-eval-drift-target' },
        name: { value: 'Eval Drift Target Page' },
        url: { value: 'https://www.mandonothing.com/eval-drift-target/' },
        path: { value: '/eval-drift-target/' },
        locale: { value: 'en' },
        pageRole: { value: 'decision_guide' },
        contentIdentity: { value: 'architecture_guide' },
        indexStatus: { value: 'indexed' },
        deployedSha: { value: '1111111aaaaaaa' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'ProposePrimaryHyp',
      action: 'ProposeGrowthHypothesis',
      input: {
        id: { value: 'hyp-202612-eval-drift-a' },
        name: { value: 'Eval Drift Detection Primary Hypothesis' },
        hypothesis: { value: 'Verify un-deployed pr_merged and rollback drift are caught' },
        requiredEvidenceSummary: { value: 'Eval suite negative drift test' },
        stage: { value: 'pr_opened' },
        project: { input: 'growthProject' },
        targetPage: { result: 'RegisterDriftTargetPage' },
        cluster: { input: 'sampleCluster' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'MergePrimaryHyp',
      action: 'RecordGrowthPrMerged',
      input: {
        hypothesis: { result: 'ProposePrimaryHyp' },
        expectedRevision: { value: 1 },
        prUrl: { value: 'https://github.com/proerror77/man-do-nothing/pull/36' },
        mergeSha: { value: 'aa43c3a2937c1ff90973c431dd861a088d8167a6' },
        occurredAt: { value: '2026-12-08T16:08:14Z' },
      },
    },
    {
      kind: 'check',
      name: 'CatchUndeployedPrMergedDrift',
      function: 'CheckGrowthMachineryCompliance',
      path: ['compliant'],
      input: {},
      equals: false,
    },
    {
      kind: 'action',
      name: 'ConfirmPrimaryBatchDeploy',
      action: 'ConfirmWebPageDeployment',
      input: {
        hypothesis: { result: 'ProposePrimaryHyp' },
        expectedRevision: { value: 2 },
        deploymentEvidenceRef: { value: 'cf-pages:090ce040-7805-4f4d-beaa-33fe5d710fb5' },
        deployedSha: { value: '8d72c3ddaa5817634bc9bfdf0816655e750c2890' },
        deployedAt: { value: '2026-12-08T22:20:37Z' },
      },
    },
    {
      kind: 'check',
      name: 'VerifyCompliantBeforeRollback',
      function: 'CheckGrowthMachineryCompliance',
      path: ['compliant'],
      input: {},
      equals: true,
    },
    {
      kind: 'action',
      name: 'ProposeRollbackHyp',
      action: 'ProposeGrowthHypothesis',
      input: {
        id: { value: 'hyp-202612-eval-drift-rb' },
        name: { value: 'Eval Rollback Overwrite Simulation' },
        hypothesis: { value: 'Simulate page deployedSha rollback mismatch' },
        requiredEvidenceSummary: { value: 'Eval suite rollback test' },
        stage: { value: 'pr_opened' },
        project: { input: 'growthProject' },
        targetPage: { result: 'RegisterDriftTargetPage' },
        cluster: { input: 'sampleCluster' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'MergeRollbackHyp',
      action: 'RecordGrowthPrMerged',
      input: {
        hypothesis: { result: 'ProposeRollbackHyp' },
        expectedRevision: { value: 1 },
        prUrl: { value: 'https://github.com/proerror77/man-do-nothing/pull/999' },
        mergeSha: { value: '0000000deadbeef' },
        occurredAt: { value: '2026-12-08T22:21:00Z' },
      },
    },
    {
      kind: 'action',
      name: 'OverwritePageWithRollbackSha',
      action: 'ConfirmWebPageDeployment',
      input: {
        hypothesis: { result: 'ProposeRollbackHyp' },
        expectedRevision: { value: 2 },
        deploymentEvidenceRef: { value: 'cf-pages:rollback-sim' },
        deployedSha: { value: '0000000deadbeef' },
        deployedAt: { value: '2026-12-08T22:22:00Z' },
      },
    },
    {
      kind: 'check',
      name: 'CatchRolledBackPageShaDrift',
      function: 'CheckGrowthMachineryCompliance',
      path: ['compliant'],
      input: {},
      equals: false,
    },
  ];

  const metrics = [
    {
      name: 'complianceTotalDrifts',
      function: 'CheckGrowthMachineryCompliance',
      path: ['totalDrifts'],
      input: {},
    },
    {
      name: 'totalWebPages',
      function: 'GetSeoGeoOpsOverview',
      path: ['kpis', 'totalWebPages'],
      input: {},
    },
    {
      name: 'activeGrowthHypotheses',
      function: 'GetSeoGeoOpsOverview',
      path: ['kpis', 'activeGrowthHypotheses'],
      input: {},
    },
  ];

  return {
    cases: [
      {
        name: SEO_GEO_EVALUATION_SUITE_SPEC.caseName,
        inputs,
        evaluatedAt,
        evidence: [...evidenceMap.values()],
      },
    ],
    variants: [
      { name: SEO_GEO_EVALUATION_SUITE_SPEC.variants.guardsAndSecurity, steps: variant1Steps },
      { name: SEO_GEO_EVALUATION_SUITE_SPEC.variants.batchedDeployPositive, steps: variant2Steps },
      { name: SEO_GEO_EVALUATION_SUITE_SPEC.variants.batchedDeployNegative, steps: variant3Steps },
    ],
    metrics,
  };
}

export async function ensureSeoGeoEvaluationSuite({
  svc,
  queryAll,
  activeGrowthHypothesesSetId,
  runSuite = true,
  requireSetCases = false,
  existingSuite = null,
}) {
  const [orgs, persons, projects, clusters, pages] = await Promise.all([
    queryAll({ type: 'Organization', limit: 200 }),
    queryAll({ type: 'Person', limit: 200 }),
    queryAll({ type: 'Project', limit: 200 }),
    queryAll({ type: 'BuyerIntentCluster', limit: 200 }),
    queryAll({ type: 'WebPage', limit: 200 }),
  ]);

  const mdnOrg = orgs.find(o => o.ref.id === 'org-mandonothing') ?? orgs[0];
  const sonicPerson = persons.find(p => p.ref.id === 'person-sonic') ?? persons[0];
  const growthProject =
    projects.find(p => p.ref.id === 'proj-mdn-website-growth') ??
    projects.find(p => p.properties?.dataScope !== 'client_confidential') ??
    projects[0];
  const sampleCluster = clusters.find(c => c.ref.id === 'intent-A01') ?? clusters[0];
  const sampleWebPage = pages.find(p => p.ref.id === 'page-en-home') ?? pages[0];

  if (!mdnOrg || !sonicPerson || !growthProject || !sampleCluster || !sampleWebPage) {
    throw new Error(
      'Missing prerequisite seed objects (Organization, Person, Project, BuyerIntentCluster, WebPage) to build MDN_SEO_GEO_Evaluation_Suite',
    );
  }

  let setCases = [];
  if (activeGrowthHypothesesSetId) {
    try {
      const fromSet = await svc('evaluation_cases_from_set', {
        set: activeGrowthHypothesesSetId,
        parameter: 'focalHypothesis',
        limit: 4,
      });
      setCases = fromSet?.cases ?? [];
    } catch (err) {
      if (requireSetCases) throw err;
      setCases = [];
    }
    if (requireSetCases && setCases.length === 0) {
      throw new Error(
        `Machinery Object Set ${activeGrowthHypothesesSetId} returned 0 evaluation cases for ${SEO_GEO_EVALUATION_SUITE_SPEC.name}`,
      );
    }
  }

  const trial = buildSeoGeoEvaluationTrial({
    mdnOrg,
    sonicPerson,
    growthProject,
    sampleCluster,
    sampleWebPage,
    setCases,
  });

  const existing =
    existingSuite ??
    ((await svc('evaluation_suites', {}))?.suites ?? []).find(
      s => s.name === SEO_GEO_EVALUATION_SUITE_SPEC.name,
    );

  let savedSuite;
  let action;
  if (!existing) {
    savedSuite = await svc('save_evaluation_suite', {
      requestId: SEO_GEO_EVALUATION_SUITE_SPEC.requestId,
      name: SEO_GEO_EVALUATION_SUITE_SPEC.name,
      ...(activeGrowthHypothesesSetId ? { machinerySet: activeGrowthHypothesesSetId } : {}),
      trial,
    });
    action = 'created';
  } else {
    savedSuite = await svc('save_evaluation_suite', {
      id: existing.id,
      revision: existing.revision,
      requestId: `${SEO_GEO_EVALUATION_SUITE_SPEC.requestId}-r${existing.revision + 1}`,
      name: SEO_GEO_EVALUATION_SUITE_SPEC.name,
      ...(activeGrowthHypothesesSetId ? { machinerySet: activeGrowthHypothesesSetId } : {}),
      trial,
    });
    action = 'updated';
  }

  let runResult = null;
  if (runSuite) {
    runResult = await svc('run_evaluation_suite', {
      id: savedSuite.id,
      revision: savedSuite.revision,
    });
  }

  const variants = (runResult?.cases ?? []).flatMap(c => c.variants ?? []);
  const passed = runSuite
    ? variants.length > 0 && variants.every(v => ['completed', 'passed'].includes(v.status) && !v.error)
    : null;

  return {
    id: savedSuite.id,
    name: SEO_GEO_EVALUATION_SUITE_SPEC.name,
    revision: savedSuite.revision,
    action,
    machinerySet: activeGrowthHypothesesSetId ?? null,
    passed,
    runId: runResult?.run ?? null,
    variants: variants.map(v => ({
      name: v.name,
      status: v.status,
      metrics: v.metrics ?? null,
      error: v.error ?? null,
    })),
  };
}
