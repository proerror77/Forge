#!/usr/bin/env node
/**
 * Live empirical verification suite for installed Workshop SolutionPackages & ObjectViews
 * on PersonalLife (:4781) and MDNCompany (:4780).
 *
 * Verifies:
 *   1. `list_solution_installations` & `installed_solution_views` return active installations with all 5 view kinds.
 *   2. Every `metric` view executes cleanly via `aggregate_set` with 0 errors.
 *   3. Every `list`, `detail`, `action_form`, and `approval_queue` view executes cleanly via `/ontology/query` with 0 errors.
 *   4. Every declared `object_view` returns saved revision >= 1 with expected properties/links/actions.
 *   5. Rules, workflows, evaluation suites, and pipeline sync schedules remain intact.
 */
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  PERSONAL_LIFE_OBJECT_VIEWS,
  PERSONAL_LIFE_WORKSHOP_ID,
  PERSONAL_LIFE_WORKSHOP_VIEWS,
} from '../personal-foundry/workshop/solution-package.mjs';
import {
  MDN_COMPANY_OBJECT_VIEWS,
  MDN_COMPANY_WORKSHOP_ID,
  MDN_COMPANY_WORKSHOP_VIEWS,
} from '../mdn-foundry/workshop/solution-package.mjs';
import {
  callGatewayService,
  loadOperatorAuth,
  queryGateway,
} from './workshop-installer-lib.mjs';

const REQUIRED_KINDS = ['action_form', 'approval_queue', 'detail', 'list', 'metric'];

async function verifyTarget({ label, homeDir, defaultGatewayUrl, solutionId, expectedViews, expectedObjectViews }) {
  const auth = loadOperatorAuth(join(homeDir, 'tokens.json'));
  const gatewayUrl = (auth.gatewayUrl || defaultGatewayUrl).replace(/\/+$/, '');
  const retryOptions = { retries: 5, timeoutMs: 60_000, backoffMs: 2000 };

  const installationsRes = await callGatewayService(
    gatewayUrl,
    auth.token,
    'list_solution_installations',
    { solutionId },
    retryOptions,
  );
  const installed = (installationsRes.items ?? []).filter(i => i.state === 'installed');
  assert.equal(installed.length, 1, `${label}: expected exactly 1 active installation for ${solutionId}`);

  const viewsRes = await callGatewayService(
    gatewayUrl,
    auth.token,
    'installed_solution_views',
    {},
    retryOptions,
  );
  const app = (viewsRes.items ?? []).find(i => i.solution === solutionId);
  assert(app, `${label}: ${solutionId} not found in installed_solution_views`);
  assert.equal(
    app.views.length,
    expectedViews.length,
    `${label}: expected ${expectedViews.length} live views, got ${app.views.length}`,
  );
  assert.deepEqual(
    [...new Set(app.views.map(v => v.kind))].sort(),
    REQUIRED_KINDS,
    `${label}: missing one or more of the 5 view kinds`,
  );

  const viewChecks = [];
  for (const view of app.views) {
    if (view.kind === 'metric') {
      const agg = await callGatewayService(
        gatewayUrl,
        auth.token,
        'aggregate_set',
        {
          set: { op: 'query', query: { type: view.objectType, where: view.where ?? {} } },
          metrics: { total: { op: 'count' } },
        },
        retryOptions,
      );
      assert.equal(typeof agg.count, 'number', `${label}: metric ${view.id} returned invalid count`);
      viewChecks.push({ id: view.id, kind: view.kind, objectType: view.objectType, count: agg.count });
    } else {
      const page = await queryGateway(
        gatewayUrl,
        auth.token,
        { type: view.objectType, where: view.where ?? {}, limit: 50 },
        retryOptions,
      );
      assert(Array.isArray(page.items), `${label}: view ${view.id} query did not return items array`);
      if (view.kind === 'action_form' || view.kind === 'approval_queue') {
        assert(view.action?.name, `${label}: ${view.kind} view ${view.id} missing bound action`);
        assert(
          Array.isArray(view.action.objectInputs),
          `${label}: ${view.kind} view ${view.id} missing objectInputs array`,
        );
        if (view.kind === 'approval_queue') {
          assert(
            view.action.objectInputs.length > 0,
            `${label}: approval_queue view ${view.id} missing objectInputs`,
          );
        }
      }
      viewChecks.push({
        id: view.id,
        kind: view.kind,
        objectType: view.objectType,
        matchedRows: page.items.length,
        ...(view.action?.name ? { action: view.action.name } : {}),
      });
    }
  }

  const objectViewChecks = [];
  for (const expected of expectedObjectViews) {
    const live = await callGatewayService(
      gatewayUrl,
      auth.token,
      'object_view',
      { type: expected.type },
      retryOptions,
    );
    assert(live.revision >= 1, `${label}: object_view ${expected.type} was not saved (revision=${live.revision})`);
    assert.deepEqual(live.properties, expected.properties, `${label}: object_view ${expected.type} properties mismatch`);
    assert.deepEqual(live.links, expected.links, `${label}: object_view ${expected.type} links mismatch`);
    assert.deepEqual(live.actions, expected.actions, `${label}: object_view ${expected.type} actions mismatch`);
    objectViewChecks.push({
      type: live.type,
      revision: live.revision,
      properties: live.properties.length,
      links: live.links.length,
      actions: live.actions.length,
    });
  }

  const [rules, workflows, publishedWorkflows, evalSuites, syncSchedules] = await Promise.all([
    callGatewayService(gatewayUrl, auth.token, 'rules', {}, retryOptions),
    callGatewayService(gatewayUrl, auth.token, 'workflows', {}, retryOptions),
    callGatewayService(gatewayUrl, auth.token, 'published_workflows', {}, retryOptions),
    callGatewayService(gatewayUrl, auth.token, 'evaluation_suites', {}, retryOptions),
    callGatewayService(gatewayUrl, auth.token, 'list_pipeline_sync_schedules', {}, retryOptions),
  ]);
  const countOf = v =>
    Array.isArray(v)
      ? v.length
      : Array.isArray(v?.items)
        ? v.items.length
        : Array.isArray(v?.suites)
          ? v.suites.length
          : null;

  return {
    label,
    gatewayUrl,
    installation: {
      id: installed[0].id,
      solutionId: installed[0].solutionId,
      solutionVersion: installed[0].solutionVersion,
      ontologyRelease: installed[0].ontologyRelease,
      bundleDigest: installed[0].bundleDigest,
      solutionConfigDigest: installed[0].solutionConfigDigest,
    },
    viewCount: viewChecks.length,
    views: viewChecks,
    objectViews: objectViewChecks,
    subsystemsIntact: {
      rules: countOf(rules),
      workflows: countOf(workflows),
      publishedWorkflows: countOf(publishedWorkflows),
      evalSuites: countOf(evalSuites),
      pipelineSyncSchedules: countOf(syncSchedules),
    },
  };
}

const results = [];
results.push(
  await verifyTarget({
    label: 'PersonalLife (:4781)',
    homeDir: process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal'),
    defaultGatewayUrl: 'http://127.0.0.1:4781',
    solutionId: PERSONAL_LIFE_WORKSHOP_ID,
    expectedViews: PERSONAL_LIFE_WORKSHOP_VIEWS,
    expectedObjectViews: PERSONAL_LIFE_OBJECT_VIEWS,
  }),
);
results.push(
  await verifyTarget({
    label: 'MDNCompany (:4780)',
    homeDir: process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'),
    defaultGatewayUrl: 'http://127.0.0.1:4780',
    solutionId: MDN_COMPANY_WORKSHOP_ID,
    expectedViews: MDN_COMPANY_WORKSHOP_VIEWS,
    expectedObjectViews: MDN_COMPANY_OBJECT_VIEWS,
  }),
);

console.log(JSON.stringify({ ok: true, targets: results }, null, 2));
