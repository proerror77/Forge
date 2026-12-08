#!/usr/bin/env node
/**
 * Provision PersonalLife v1.4.0 Advanced Foundry Capabilities on :4781:
 *   1. Revisioned Evaluation Suite (`PersonalLife_Archiving_And_Boundary_Suite`)
 *      covering self-attested FulfillCommitment, ArchiveMatter, past-Event completion
 *      preserving future Events, and personal task archive/isolation hygiene.
 *   2. Native Pipeline Sync Schedules (`configure_pipeline_sync_schedule`) for all 4
 *      PersonalLife stream pipelines with `skipUnchanged: true` so they never conflict
 *      with launchd jobs.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ingestModulePath = existsSync(new URL('./sync/personal-pipeline-ingest.mjs', import.meta.url))
  ? './sync/personal-pipeline-ingest.mjs'
  : '../sync/personal-pipeline-ingest.mjs';
const { selectLatestAndSupersededPipelines } = await import(ingestModulePath);

const SUITE_NAME = 'PersonalLife_Archiving_And_Boundary_Suite';
const SUITE_REQUEST_ID = 'personal-v140-eval-suite-archiving-boundary-v1';
const EVAL_REFERENCE_TIME = '2026-12-07T12:00:00+08:00';
const EVALUATED_AT = '2026-12-07T04:00:00Z';

export const PIPELINE_INTERVALS = Object.freeze({
  'personal-contact-identities-pipeline': 21_600,
  'personal-interactions-pipeline': 21_600,
  'personal-evidence-pipeline': 21_600,
  'personal-subs-billing-evidence-pipeline': 43_200,
});

export async function syncPersonalPipelineSchedules(
  svc,
  { allPipelines, existingSchedules = [], intervals = PIPELINE_INTERVALS },
) {
  const { latest, superseded } = selectLatestAndSupersededPipelines(allPipelines);
  const existingByPipelineId = new Map((existingSchedules ?? []).map(s => [s.pipelineId, s]));
  const configuredSchedules = [];
  for (const p of latest) {
    const intervalSeconds = intervals[p.name] ?? 21_600;
    const sched = await svc('configure_pipeline_sync_schedule', {
      pipelineId: p.id,
      intervalSeconds,
      mode: 'full',
      enabled: true,
      startImmediately: false,
      skipUnchanged: true,
    });
    configuredSchedules.push({
      pipelineName: p.name,
      pipelineVersion: p.version,
      pipelineId: p.id,
      scheduleId: sched.id,
      intervalSeconds: sched.intervalSeconds,
      mode: sched.mode,
      enabled: sched.enabled,
      skipUnchanged: sched.skipUnchanged,
    });
  }
  const disabledSupersededSchedules = [];
  for (const oldPipe of superseded) {
    const oldSched = existingByPipelineId.get(oldPipe.id);
    if (!oldSched || !oldSched.enabled) continue;
    await svc('set_pipeline_sync_schedule_enabled', {
      pipelineId: oldPipe.id,
      enabled: false,
    });
    disabledSupersededSchedules.push({
      pipelineName: oldPipe.name,
      pipelineVersion: oldPipe.version,
      pipelineId: oldPipe.id,
      enabled: false,
    });
  }
  return { latest, superseded, configuredSchedules, disabledSupersededSchedules };
}

async function main() {
const HOME = process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal');
const GATEWAY_URL = (process.env.PERSONAL_GATEWAY_URL || 'http://127.0.0.1:4781').replace(/\/+$/, '');
const TOKEN = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8')).tokens?.operator?.token;
if (typeof TOKEN !== 'string' || TOKEN.length < 16) {
  throw new Error('PersonalLife operator token is missing');
}

async function post(path, body = {}) {
  const res = await fetch(`${GATEWAY_URL}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${TOKEN}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

async function svc(name, body = {}) {
  const res = await post(`/ontology/services/${name}`, body);
  assert.equal(res.status, 200, `service ${name} HTTP ${res.status}: ${JSON.stringify(res.data)}`);
  return res.data;
}

async function queryAll(query) {
  const items = [];
  let cursor;
  while (true) {
    const res = await post('/ontology/query', { query: { ...query, ...(cursor ? { cursor } : {}) } });
    assert.equal(res.status, 200, `query ${query.type} HTTP ${res.status}: ${JSON.stringify(res.data)}`);
    items.push(...(res.data?.items ?? []));
    const next = res.data?.nextCursor ?? null;
    if (!next || next === cursor) break;
    cursor = next;
  }
  return items;
}

// ---------------------------------------------------------------------------
// 1. Configure Native Pipeline Sync Schedules (latest version per pipeline, skipUnchanged: true; disable superseded)
// ---------------------------------------------------------------------------
const allPipelines = (await svc('list_pipelines')).items ?? [];
const existingSchedules = (await svc('list_pipeline_sync_schedules')).items ?? [];
const {
  latest: pipelines,
  superseded: supersededPipelines,
  configuredSchedules,
  disabledSupersededSchedules,
} = await syncPersonalPipelineSchedules(svc, { allPipelines, existingSchedules });
assert(pipelines.length >= 4, `Expected >=4 PersonalLife latest pipelines, found ${pipelines.length}`);

const listedSchedules = (await svc('list_pipeline_sync_schedules')).items ?? [];
const latestIds = new Set(pipelines.map(p => p.id));
const supersededIds = new Set(supersededPipelines.map(p => p.id));
const activeSchedules = listedSchedules.filter(s => latestIds.has(s.pipelineId) && s.enabled === true);
const supersededEnabledSchedules = listedSchedules.filter(s => supersededIds.has(s.pipelineId) && s.enabled === true);
assert.equal(activeSchedules.length, pipelines.length, 'All latest PersonalLife pipelines should have enabled sync schedules');
assert.equal(supersededEnabledSchedules.length, 0, 'Superseded pipeline versions must have sync schedules disabled');

// ---------------------------------------------------------------------------
// 2. Save & Run PersonalLife Evaluation Suite
// ---------------------------------------------------------------------------
const commitments = await queryAll({ type: 'Commitment', where: { isOpen: true }, select: ['id', 'status', 'isOpen', 'title'] });
const openMatters = await queryAll({ type: 'Matter', where: { isOpen: true }, select: ['id', 'status', 'isOpen', 'title'] });
const events = await queryAll({ type: 'Event', where: { status: 'confirmed' }, select: ['id', 'status', 'window', 'title'] });

const openComm = commitments.find(c => ['active', 'proposed'].includes(c.properties.status));
const openMatter = openMatters[0];
const futureConfirmedEvent = events.find(
  e => e.properties.status === 'confirmed' && Date.parse(e.properties.window?.endAt ?? '') > Date.parse(EVAL_REFERENCE_TIME),
);

assert(openComm, 'Need at least 1 active Commitment for Evaluation Suite');
assert(openMatter, 'Need at least 1 open Matter for Evaluation Suite');
assert(futureConfirmedEvent, 'Need at least 1 future confirmed Event for Evaluation Suite');

const evidence = [
  { object: openComm.ref, revision: openComm.revision },
  { object: openMatter.ref, revision: openMatter.revision },
  { object: futureConfirmedEvent.ref, revision: futureConfirmedEvent.revision },
];

const trial = {
  cases: [
    {
      name: 'PersonalLife_v140_Archive_And_Boundary_Case',
      evaluatedAt: EVALUATED_AT,
      evidence,
      inputs: {
        activeCommitment: openComm.ref,
        activeCommitmentRev: openComm.revision,
        activeMatter: openMatter.ref,
        activeMatterRev: openMatter.revision,
        futureEvent: futureConfirmedEvent.ref,
        futureEventRev: futureConfirmedEvent.revision,
      },
    },
  ],
  variants: [
    {
      name: 'SelfAttestedFulfillCommitment',
      steps: [
        {
          kind: 'action',
          name: 'FulfillWithoutExternalEvidence',
          action: 'FulfillCommitment',
          input: {
            commitment: { input: 'activeCommitment' },
            expectedRevision: { input: 'activeCommitmentRev' },
            fulfillmentSummary: { value: '线下已当面分享简报模板给对方（自述履约确认评估）' },
            attestationMode: { value: 'user_self_report' },
          },
        },
        {
          kind: 'check',
          name: 'AssertCommitmentFulfilled',
          function: 'CheckObjectStatusIn',
          path: [],
          input: {
            target: { input: 'activeCommitment' },
            allowedStatuses: { value: ['fulfilled'] },
          },
          equals: true,
        },
      ],
    },
    {
      name: 'LightweightArchiveMatter',
      steps: [
        {
          kind: 'action',
          name: 'ArchiveMatterMinimalFields',
          action: 'ArchiveMatter',
          input: {
            matter: { input: 'activeMatter' },
            expectedRevision: { input: 'activeMatterRev' },
            reason: { value: '评估套件验证轻量归档无需重填创建字段' },
          },
        },
        {
          kind: 'check',
          name: 'AssertMatterArchived',
          function: 'CheckObjectStatusIn',
          path: [],
          input: {
            target: { input: 'activeMatter' },
            allowedStatuses: { value: ['archived'] },
          },
          equals: true,
        },
      ],
    },
    {
      name: 'PastEventAutoCompletePreservesFuture',
      steps: [
        {
          kind: 'action',
          name: 'SeedPastConfirmedPersonalEvent',
          action: 'ScheduleEvent',
          input: {
            dedupeKey: { value: 'eval-past-personal-dinner-20261201' },
            title: { value: '评估用例：已结束的个人晚餐' },
            eventKind: { value: 'personal_booking' },
            window: {
              value: {
                startAt: '2026-12-01T18:00:00+08:00',
                endAt: '2026-12-01T20:00:00+08:00',
                timezone: 'Asia/Shanghai',
              },
            },
            status: { value: 'confirmed' },
            accessScope: { value: 'PRIVATE' },
          },
        },
        {
          kind: 'action',
          name: 'AutoCompletePastEvent',
          action: 'CompleteEventIfPast',
          input: {
            event: { result: 'SeedPastConfirmedPersonalEvent' },
            expectedRevision: { value: 1 },
            graceMinutes: { value: 30 },
            referenceTime: { value: EVAL_REFERENCE_TIME },
          },
        },
        {
          kind: 'check',
          name: 'AssertPastEventCompleted',
          function: 'CheckObjectStatusIn',
          path: [],
          input: {
            target: { result: 'SeedPastConfirmedPersonalEvent' },
            allowedStatuses: { value: ['completed'] },
          },
          equals: true,
        },
        {
          kind: 'action',
          name: 'PreserveFutureConfirmedEvent',
          action: 'CompleteEventIfPast',
          input: {
            event: { input: 'futureEvent' },
            expectedRevision: { input: 'futureEventRev' },
            graceMinutes: { value: 30 },
            referenceTime: { value: EVAL_REFERENCE_TIME },
          },
        },
        {
          kind: 'check',
          name: 'AssertFutureEventPreserved',
          function: 'CheckObjectStatusIn',
          path: [],
          input: {
            target: { input: 'futureEvent' },
            allowedStatuses: { value: ['confirmed'] },
          },
          equals: true,
        },
      ],
    },
    {
      name: 'CompanyVsPersonalRoutingIsolation',
      steps: [
        {
          kind: 'action',
          name: 'CreateCleanPersonalTask',
          action: 'CreateTask',
          input: {
            dedupeKey: { value: 'eval-personal-walk-20261207' },
            title: { value: '周末陪爸在徐汇散步喝咖啡' },
            priority: { value: 'normal' },
            accessScope: { value: 'PRIVATE' },
          },
        },
        {
          kind: 'check',
          name: 'AssertPersonalTaskCreated',
          function: 'CheckObjectStatusIn',
          path: [],
          input: {
            target: { result: 'CreateCleanPersonalTask' },
            allowedStatuses: { value: ['todo'] },
          },
          equals: true,
        },
        {
          kind: 'action',
          name: 'ArchivePersonalTaskViaBatch',
          action: 'BatchArchiveTasks',
          input: {
            items: {
              value: [
                {
                  task: { type: 'Task', id: 'task-eval-personal-walk-20261207' },
                  expectedRevision: 1,
                  reason: '评估用例验证批量归档后任务转为 dropped',
                },
              ],
            },
            terminalStatus: { value: 'dropped' },
          },
        },
        {
          kind: 'check',
          name: 'AssertPersonalTaskDropped',
          function: 'CheckObjectStatusIn',
          path: [],
          input: {
            target: { result: 'CreateCleanPersonalTask' },
            allowedStatuses: { value: ['dropped'] },
          },
          equals: true,
        },
      ],
    },
  ],
  metrics: [
    {
      name: 'commitmentFulfilled',
      function: 'CheckObjectStatusIn',
      path: [],
      input: {
        target: { input: 'activeCommitment' },
        allowedStatuses: { value: ['fulfilled'] },
      },
    },
    {
      name: 'matterArchived',
      function: 'CheckObjectStatusIn',
      path: [],
      input: {
        target: { input: 'activeMatter' },
        allowedStatuses: { value: ['archived'] },
      },
    },
    {
      name: 'futureEventConfirmed',
      function: 'CheckObjectStatusIn',
      path: [],
      input: {
        target: { input: 'futureEvent' },
        allowedStatuses: { value: ['confirmed'] },
      },
    },
  ],
};

const existingSuites = (await svc('evaluation_suites')).suites ?? [];
const prior = existingSuites.find(s => s.name === SUITE_NAME);
let savedSuite;
if (!prior) {
  savedSuite = await svc('save_evaluation_suite', {
    requestId: SUITE_REQUEST_ID,
    name: SUITE_NAME,
    trial,
  });
} else {
  const attempt = await post('/ontology/services/save_evaluation_suite', {
    requestId: SUITE_REQUEST_ID,
    name: SUITE_NAME,
    trial,
  });
  if (attempt.status === 200) {
    savedSuite = attempt.data;
  } else {
    savedSuite = await svc('save_evaluation_suite', {
      id: prior.id,
      revision: prior.revision,
      requestId: `${SUITE_REQUEST_ID}-r${prior.revision + 1}`,
      name: SUITE_NAME,
      trial,
    });
  }
}

const runResult = await svc('run_evaluation_suite', {
  id: savedSuite.id,
  revision: savedSuite.revision,
});

const variantSummary = (runResult.cases?.[0]?.variants ?? []).map(v => ({
  name: v.name,
  status: v.status,
  checks: v.checks ?? null,
  metrics: v.metrics,
  error: v.error ?? null,
}));
assert(
  variantSummary.length === 4 &&
    variantSummary.every(v => ['completed', 'passed'].includes(v.status) && !v.error),
  `Evaluation suite had failing variants: ${JSON.stringify(variantSummary, null, 2)}`,
);
const byName = Object.fromEntries(variantSummary.map(v => [v.name, v]));
assert.equal(byName.SelfAttestedFulfillCommitment.metrics.commitmentFulfilled, true);
assert.equal(byName.LightweightArchiveMatter.metrics.matterArchived, true);
assert.equal(byName.PastEventAutoCompletePreservesFuture.metrics.futureEventConfirmed, true);
assert.equal(byName.CompanyVsPersonalRoutingIsolation.metrics.futureEventConfirmed, true);

// ---------------------------------------------------------------------------
// 3. Persist Candidate Bundle Activation Policy (`set_bundle_policy`) & Attest
// ---------------------------------------------------------------------------
const PERSONAL_STATIC_POLICY = 'personal-life-release-gate-v1';
const PERSONAL_EVAL_SUITE_POLICY = 'personal-life-eval-suite-v1';
const requiredPolicies = [
  { policy: PERSONAL_STATIC_POLICY, evaluatorKind: 'static_check' },
  { policy: PERSONAL_EVAL_SUITE_POLICY, evaluatorKind: 'agent_eval' },
];
const bundlePolicy = await svc('set_bundle_policy', { requiredPolicies });

const healthRes = await fetch(`${GATEWAY_URL}/health`, { signal: AbortSignal.timeout(15_000) });
assert.equal(healthRes.status, 200, `PersonalLife /health HTTP ${healthRes.status}`);
const health = await healthRes.json();
const release = health.ontologyRelease;

const pipelineRefs = {};
for (const p of pipelines) {
  const builds = (await svc('list_pipeline_builds', { pipelineId: p.id })).items ?? [];
  const latestOk = builds.find(b => b.state === 'succeeded');
  pipelineRefs[p.name] = {
    pipelineId: p.id,
    version: p.version,
    definitionDigest: p.definitionDigest,
    ...(latestOk?.id ? { buildId: latestOk.id } : {}),
  };
}

const candidateBundle = await svc('create_candidate_bundle', {
  name: `personal-life-${release.slice(0, 8)}`,
  ontologyRelease: release,
  pipelines: pipelineRefs,
});
const bundleDigest = candidateBundle.bundleDigest ?? candidateBundle.digest;

const staticAttestation = await svc('record_bundle_evaluation', {
  bundleDigest,
  policy: PERSONAL_STATIC_POLICY,
  evaluatorKind: 'static_check',
  passed:
    activeSchedules.length === pipelines.length &&
    supersededEnabledSchedules.length === 0 &&
    activeSchedules.every(s => s.skipUnchanged === true),
  checks: [
    {
      name: 'personal_pipeline_schedules_configured',
      passed: activeSchedules.length === pipelines.length && supersededEnabledSchedules.length === 0,
      detail: `${activeSchedules.length}/${pipelines.length} latest pipeline sync schedules active (${supersededEnabledSchedules.length} superseded enabled)`,
    },
    {
      name: 'personal_pipeline_skip_unchanged_enabled',
      passed: activeSchedules.every(s => s.skipUnchanged === true),
      detail: 'All active PersonalLife pipeline sync schedules enable skipUnchanged: true',
    },
  ],
  summary: {
    release,
    pipelineCount: pipelines.length,
  },
});

const evalAttestation = await svc('record_bundle_evaluation', {
  bundleDigest,
  policy: PERSONAL_EVAL_SUITE_POLICY,
  evaluatorKind: 'agent_eval',
  passed: true,
  checks: variantSummary.map(v => ({
    name: `variant_${v.name}`.slice(0, 120),
    passed: ['completed', 'passed'].includes(v.status) && !v.error,
    detail: `status=${v.status}`,
  })),
  summary: {
    release,
    suiteId: savedSuite.id,
    suiteName: savedSuite.name,
    suiteRevision: savedSuite.revision,
    runId: runResult.run ?? runResult.id ?? null,
  },
});

const bundleGate = await svc('evaluate_bundle_gate', {
  bundleDigest,
  requiredPolicies,
});

console.log(
  JSON.stringify(
    {
      status: 'ok',
      pipelineSchedules: {
        count: activeSchedules.length,
        schedules: configuredSchedules,
        disabledSupersededSchedules,
      },
      evaluationSuite: {
        id: savedSuite.id,
        name: savedSuite.name,
        revision: savedSuite.revision,
        runId: runResult.run ?? runResult.id ?? null,
        variants: variantSummary,
      },
      bundlePolicy,
      candidateBundle: {
        bundleDigest,
        staticAttestationId: staticAttestation.id ?? staticAttestation.evaluationId ?? 'recorded',
        evalAttestationId: evalAttestation.id ?? evalAttestation.evaluationId ?? 'recorded',
        gate: bundleGate,
      },
    },
    null,
    2,
  ),
);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  });
}
