import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function parseEnvFile(envPath) {
  const out = {};
  if (!existsSync(envPath)) return out;
  for (const rawLine of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function loadEnvIntoProcess(envPath) {
  const vars = parseEnvFile(envPath);
  for (const [k, v] of Object.entries(vars)) {
    if (process.env[k] === undefined) {
      process.env[k] = v;
    }
  }
  return vars;
}

function isRetryableStatus(status) {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export async function fetchJsonWithRetry(url, init = {}, options = {}) {
  const retries = options.retries ?? 4;
  const timeoutMs = options.timeoutMs ?? 45_000;
  const backoffMs = options.backoffMs ?? 1500;
  let lastError;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      let data;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} from ${url}: ${JSON.stringify(data).slice(0, 500)}`);
        err.status = res.status;
        err.body = data;
        if (attempt < retries && isRetryableStatus(res.status)) {
          lastError = err;
          await new Promise(r => setTimeout(r, backoffMs * attempt));
          continue;
        }
        throw err;
      }
      return data;
    } catch (err) {
      lastError = err;
      const retryable =
        err?.name === 'TimeoutError' ||
        err?.name === 'AbortError' ||
        err?.code === 'ECONNRESET' ||
        err?.code === 'UND_ERR_HEADERS_TIMEOUT' ||
        err?.code === 'UND_ERR_BODY_TIMEOUT' ||
        (typeof err?.status === 'number' && isRetryableStatus(err.status));
      if (attempt < retries && retryable) {
        await new Promise(r => setTimeout(r, backoffMs * attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

export async function callGatewayService(gatewayUrl, token, serviceName, body = {}, retryOptions = {}) {
  const base = gatewayUrl.replace(/\/+$/, '');
  return fetchJsonWithRetry(
    `${base}/ontology/services/${serviceName}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    retryOptions,
  );
}

export async function queryGateway(gatewayUrl, token, query, retryOptions = {}) {
  const base = gatewayUrl.replace(/\/+$/, '');
  return fetchJsonWithRetry(
    `${base}/ontology/query`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query }),
    },
    retryOptions,
  );
}

function sameArray(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

export async function syncObjectViews({ gatewayUrl, token, objectViews, retryOptions = {} }) {
  const results = [];
  for (const desired of objectViews) {
    const current = await callGatewayService(
      gatewayUrl,
      token,
      'object_view',
      { type: desired.type },
      retryOptions,
    );
    const matches =
      current.revision > 0 &&
      current.title === desired.title &&
      sameArray(current.properties, desired.properties) &&
      sameArray(current.links, desired.links) &&
      sameArray(current.actions, desired.actions);

    if (matches) {
      results.push({
        type: desired.type,
        status: 'unchanged',
        revision: current.revision,
        properties: current.properties.length,
        links: current.links.length,
        actions: current.actions.length,
      });
      continue;
    }

    const saved = await callGatewayService(
      gatewayUrl,
      token,
      'save_object_view',
      {
        type: desired.type,
        title: desired.title,
        properties: desired.properties,
        links: desired.links,
        actions: desired.actions,
        revision: current.revision ?? 0,
      },
      retryOptions,
    );
    results.push({
      type: desired.type,
      status: (current.revision ?? 0) > 0 ? 'updated' : 'created',
      revision: saved.revision,
      properties: saved.properties.length,
      links: saved.links.length,
      actions: saved.actions.length,
    });
  }
  return results;
}

export function loadOperatorAuth(tokensPath) {
  const doc = JSON.parse(readFileSync(tokensPath, 'utf8'));
  const op = doc.tokens?.operator;
  if (!op || typeof op.token !== 'string' || op.token.length < 16) {
    throw new Error(`Operator token missing in ${tokensPath}`);
  }
  return {
    token: op.token,
    owner: op.owner ?? doc.owner,
    scopes: op.scopes ?? ['ontology:read', 'ontology:write'],
    gatewayUrl: doc.gatewayUrl,
  };
}

export function validateWorkshopViewsAgainstModel(model, views = []) {
  const seenIds = new Set();
  for (const view of views) {
    if (seenIds.has(view.id)) {
      throw new Error(`Duplicate workshop view id "${view.id}"`);
    }
    seenIds.add(view.id);
    const ot = model.objects.get(view.objectType);
    if (!ot) {
      throw new Error(`Workshop view "${view.id}" references unknown ObjectType "${view.objectType}"`);
    }
    for (const col of view.columns ?? []) {
      if (!ot.properties[col]) {
        throw new Error(`Workshop view "${view.id}" references unknown column "${view.objectType}.${col}"`);
      }
    }
    for (const [propName, expectedVal] of Object.entries(view.where ?? {})) {
      const propDef = ot.properties[propName];
      if (!propDef) {
        throw new Error(`Workshop view "${view.id}" references unknown where property "${view.objectType}.${propName}"`);
      }
      const schema = propDef.schema ?? {};
      if (Array.isArray(schema.enum) && !schema.enum.includes(expectedVal)) {
        throw new Error(
          `Workshop view "${view.id}" where.${propName}="${expectedVal}" not in enum ${JSON.stringify(schema.enum)}`,
        );
      }
    }
    if ((view.kind === 'action_form' || view.kind === 'approval_queue') && !view.action) {
      throw new Error(`Workshop view "${view.id}" (${view.kind}) requires an action`);
    }
    if (view.action) {
      const actionDef = model.actions.get(view.action);
      if (!actionDef) {
        throw new Error(`Workshop view "${view.id}" references unknown action "${view.action}"`);
      }
      const objectParams = Object.entries(actionDef.objectParameters ?? {});
      const matchingInputs = objectParams.filter(([, targetType]) =>
        model.implements(view.objectType, targetType),
      );
      if (view.kind === 'approval_queue' && matchingInputs.length < 1) {
        throw new Error(
          `Workshop approval_queue "${view.id}" action "${view.action}" must accept an object input implementing "${view.objectType}"`,
        );
      }
      if (objectParams.length > 0 && matchingInputs.length < 1) {
        throw new Error(
          `Workshop view "${view.id}" action "${view.action}" has objectParameters incompatible with "${view.objectType}"`,
        );
      }
    }
  }
  return [
    {
      name: 'workshop_views_schema_valid',
      passed: true,
      detail: `Validated ${views.length} declarative views against ${model.document.id}@${model.document.version}`,
    },
  ];
}

export async function attestPreparedWorkshopUpgrade({
  bundles,
  actor,
  preparedModel,
  bundleDigest,
  resolved,
  gatewayUrl,
  token,
  retryOptions = {},
  callService = callGatewayService,
}) {
  const requiredPolicies = await bundles.candidatePolicies(actor, preparedModel, bundleDigest);
  if (!requiredPolicies.length) {
    return { attestedPolicies: [], requiredPolicies: [] };
  }
  const initialGate = await bundles.evaluateGate(actor, preparedModel, bundleDigest, requiredPolicies);
  const statusByPolicy = new Map((initialGate.policies ?? []).map(p => [p.policy, p.status]));
  const missingPolicies = requiredPolicies.filter(req => statusByPolicy.get(req.policy) !== 'passed');
  if (!missingPolicies.length) {
    return { attestedPolicies: [], requiredPolicies };
  }

  const attestedPolicies = [];
  let cachedSuiteEval = null;

  for (const req of missingPolicies) {
    const kind = req.evaluatorKind ?? 'static_check';
    if (kind === 'static_check') {
      const checks = validateWorkshopViewsAgainstModel(preparedModel, resolved.views);
      await bundles.recordEvaluation(actor, preparedModel, {
        bundleDigest,
        policy: req.policy,
        evaluatorKind: 'static_check',
        passed: true,
        checks,
        summary: {
          solutionId: resolved.solutionId,
          solutionVersion: resolved.solutionVersion,
          solutionConfigDigest: resolved.solutionConfigDigest,
          ontologyRelease: preparedModel.release,
          viewCount: resolved.views.length,
        },
      });
      attestedPolicies.push({ policy: req.policy, evaluatorKind: 'static_check' });
      continue;
    }

    if (kind === 'agent_eval') {
      if (!gatewayUrl || !token) {
        throw new Error(
          `Cannot attest required agent_eval policy "${req.policy}" for bundle ${bundleDigest}: gatewayUrl/token missing`,
        );
      }
      if (!cachedSuiteEval) {
        const suitesRes = await callService(gatewayUrl, token, 'evaluation_suites', {}, retryOptions);
        const suites = Array.isArray(suitesRes?.suites) ? suitesRes.suites : [];
        if (suites.length === 0) {
          throw new Error(
            `Cannot attest required agent_eval policy "${req.policy}": no saved evaluation suites found on active release`,
          );
        }
        const checks = [];
        const suiteSummaries = [];
        for (const suite of suites) {
          const run = await callService(
            gatewayUrl,
            token,
            'run_evaluation_suite',
            { id: suite.id, revision: suite.revision },
            retryOptions,
          );
          const variants = (run.cases ?? []).flatMap(c => c.variants ?? []);
          const passed =
            variants.length > 0
              ? variants.every(v => ['completed', 'passed'].includes(v.status) && !v.error)
              : Boolean(run.passed ?? false);
          checks.push({
            name: `eval_suite_${suite.name || suite.id}`.slice(0, 120),
            passed,
            detail: `revision=${suite.revision} variants=${variants.length} status=${run.status ?? (passed ? 'passed' : 'failed')}`,
          });
          suiteSummaries.push({
            id: suite.id,
            name: suite.name,
            revision: suite.revision,
            passed,
            variantCount: variants.length,
          });
        }
        cachedSuiteEval = {
          passed: checks.every(c => c.passed === true),
          checks,
          suiteSummaries,
        };
      }

      if (!cachedSuiteEval.passed) {
        await bundles.recordEvaluation(actor, preparedModel, {
          bundleDigest,
          policy: req.policy,
          evaluatorKind: 'agent_eval',
          passed: false,
          checks: cachedSuiteEval.checks,
          summary: {
            solutionId: resolved.solutionId,
            solutionVersion: resolved.solutionVersion,
            ontologyRelease: preparedModel.release,
            suites: cachedSuiteEval.suiteSummaries,
          },
        });
        throw new Error(
          `Evaluation suite gate failed for policy "${req.policy}" on bundle ${bundleDigest}: ${JSON.stringify(cachedSuiteEval.checks)}`,
        );
      }

      await bundles.recordEvaluation(actor, preparedModel, {
        bundleDigest,
        policy: req.policy,
        evaluatorKind: 'agent_eval',
        passed: true,
        checks: cachedSuiteEval.checks,
        summary: {
          solutionId: resolved.solutionId,
          solutionVersion: resolved.solutionVersion,
          solutionConfigDigest: resolved.solutionConfigDigest,
          ontologyRelease: preparedModel.release,
          suites: cachedSuiteEval.suiteSummaries,
        },
      });
      attestedPolicies.push({ policy: req.policy, evaluatorKind: 'agent_eval' });
      continue;
    }

    throw new Error(
      `Bundle ${bundleDigest} requires "${req.policy}" (${kind}) before workshop upgrade activation; complete that attestation explicitly`,
    );
  }

  return { attestedPolicies, requiredPolicies };
}

export async function installOrUpgradeWorkshopSolution({
  engineDir,
  manifestPath,
  owner,
  publisherSubject = process.env.EIGOS_PUBLISHER_SUBJECT ?? 'deployment',
  gatewayUrl,
  token,
  pkg,
  overlay,
  objectViews = [],
  outputDir,
  dryRun = false,
  retryOptions = {},
}) {
  const fromEngine = rel => import(pathToFileURL(resolve(engineDir, rel)).href);
  const [
    { loadInstallation },
    { openInstallation },
    { Access },
    { Metadata },
    { Database },
    { configuredDataConnectionOptions },
    { SolutionInstaller, resolveSolutionForCustomer },
  ] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/open-installation.js'),
    fromEngine('packages/runtime/access.js'),
    fromEngine('packages/runtime/metadata.js'),
    fromEngine('packages/runtime/database.js'),
    fromEngine('packages/runtime/data-connections.js'),
    fromEngine('packages/runtime/solution-packages.js'),
  ]);

  const resolved = resolveSolutionForCustomer(pkg, overlay);

  let packageFile = null;
  let overlayFile = null;
  if (outputDir && !dryRun) {
    mkdirSync(outputDir, { recursive: true, mode: 0o700 });
    packageFile = join(outputDir, `${pkg.solutionId}-${pkg.version}.package.json`);
    overlayFile = join(outputDir, `${pkg.solutionId}-${overlay.customerId}.overlay.json`);
    writeFileSync(packageFile, JSON.stringify(pkg, null, 2) + '\n', { mode: 0o600 });
    writeFileSync(overlayFile, JSON.stringify(overlay, null, 2) + '\n', { mode: 0o600 });
  }

  if (dryRun) {
    return {
      dryRun: true,
      solutionId: pkg.solutionId,
      solutionVersion: pkg.version,
      packageDigest: pkg.packageDigest,
      overlayDigest: resolved.overlayDigest,
      solutionConfigDigest: resolved.solutionConfigDigest,
      resolvedOntologyId: resolved.resolvedDocument.id,
      resolvedOntologyVersion: resolved.resolvedDocument.version,
      resolvedOntologyDigest: resolved.resolvedOntologyDigest,
      viewCount: resolved.views.length,
      objectViewCount: objectViews.length,
    };
  }

  const dataConnectionOptions = configuredDataConnectionOptions();
  if (!dataConnectionOptions) {
    throw new Error('Pipeline snapshot/input directories must be configured in env');
  }

  const installation = await loadInstallation(manifestPath);
  const opened = openInstallation(installation);
  const { db } = opened;
  const adminUrl = process.env.ADMIN_DATABASE_URL ?? process.env.EIGOS_ADMIN_DATABASE_URL;
  const schema = process.env.FOUNDRY_PG_SCHEMA ?? process.env.EIGOS_PG_SCHEMA;
  const catalogDb =
    adminUrl && adminUrl !== process.env.DATABASE_URL
      ? new Database(adminUrl, schema, db.runtimeId, undefined, false)
      : undefined;
  const metadata = catalogDb ? new Metadata(db, installation.model.document.id, catalogDb) : opened.metadata;
  const adminOrPrimary = catalogDb ?? db;
  const publisher = { owner: publisherSubject, scopes: [] };

  let installReport;
  try {
    const bindings = installation.assemble(db);
    const installer = new SolutionInstaller(db, { dataConnections: dataConnectionOptions });

    installReport = await db.withOwner(owner, async () => {
      const principal = await Access.load(db, {
        owner,
        scopes: ['ontology:read', 'ontology:write'],
      });
      const actor = resolved.organizationId
        ? principal.forOrganization(resolved.organizationId)
        : principal;
      const publisherAccess = await Access.load(adminOrPrimary, publisher);

      const activeRow = (
        await db.query(`SELECT release FROM ${db.schema}.ontology WHERE id=$1`, [metadata.ontologyId])
      ).rows[0];
      if (!activeRow?.release) {
        throw new Error(`Ontology "${metadata.ontologyId}" has no active release in schema ${db.schema}`);
      }
      const activeRelease = String(activeRow.release);

      const existingList = await installer.listInstallations(actor, {
        customerId: resolved.customerId,
        solutionId: resolved.solutionId,
      });
      const currentInstalled = existingList.find(
        row => row.ontology === metadata.ontologyId && row.state === 'installed',
      );

      if (!currentInstalled) {
        const res = await installer.reconcileLegacyInstall(
          actor,
          metadata,
          bindings,
          publisherAccess,
          pkg,
          overlay,
          activeRelease,
        );
        return {
          mode: 'legacy_adopted',
          installationId: res.installation.id,
          solutionId: res.installation.solutionId,
          solutionVersion: res.installation.solutionVersion,
          ontologyRelease: res.model.release,
          bundleDigest: res.bundle.bundleDigest,
          solutionConfigDigest: res.installation.solutionConfigDigest,
          packageDigest: res.installation.packageDigest,
          overlayDigest: res.installation.overlayDigest,
          viewCount: res.installation.details?.views?.length ?? 0,
        };
      }

      if (
        currentInstalled.solutionConfigDigest === resolved.solutionConfigDigest &&
        currentInstalled.ontologyRelease === activeRelease
      ) {
        const res = await installer.reconcileLegacyInstall(
          actor,
          metadata,
          bindings,
          publisherAccess,
          pkg,
          overlay,
          activeRelease,
        );
        return {
          mode: 'idempotent_existing',
          installationId: res.installation.id,
          solutionId: res.installation.solutionId,
          solutionVersion: res.installation.solutionVersion,
          ontologyRelease: res.model.release,
          bundleDigest: res.bundle.bundleDigest,
          solutionConfigDigest: res.installation.solutionConfigDigest,
          packageDigest: res.installation.packageDigest,
          overlayDigest: res.installation.overlayDigest,
          viewCount: res.installation.details?.views?.length ?? 0,
        };
      }

      const prepared = await installer.prepareUpgrade(
        actor,
        metadata,
        bindings,
        publisherAccess,
        pkg,
        overlay,
      );
      const attestation = await attestPreparedWorkshopUpgrade({
        bundles: installer.bundles,
        actor,
        preparedModel: prepared.preparedModel,
        bundleDigest: prepared.bundle.bundleDigest,
        resolved,
        gatewayUrl,
        token,
        retryOptions,
      });
      const activated = await installer.activateUpgrade(
        actor,
        metadata,
        bindings,
        publisherAccess,
        prepared.installation.id,
      );
      return {
        mode: 'upgraded',
        previousInstallationId: currentInstalled.id,
        installationId: activated.installation.id,
        solutionId: activated.installation.solutionId,
        solutionVersion: activated.installation.solutionVersion,
        ontologyRelease: activated.model.release,
        bundleDigest: activated.installation.bundleDigest,
        solutionConfigDigest: activated.installation.solutionConfigDigest,
        packageDigest: activated.installation.packageDigest,
        overlayDigest: activated.installation.overlayDigest,
        viewCount: activated.installation.details?.views?.length ?? 0,
        attestedPolicies: attestation.attestedPolicies,
      };
    });
  } finally {
    await catalogDb?.close();
    await db.close();
  }

  const objectViewResults = objectViews.length
    ? await syncObjectViews({ gatewayUrl, token, objectViews, retryOptions })
    : [];

  const liveInstallations = await callGatewayService(
    gatewayUrl,
    token,
    'list_solution_installations',
    { customerId: overlay.customerId, solutionId: pkg.solutionId },
    retryOptions,
  );
  const liveViews = await callGatewayService(
    gatewayUrl,
    token,
    'installed_solution_views',
    {},
    retryOptions,
  );
  const installedEntry = (liveViews.items ?? []).find(
    item => item.solution === pkg.solutionId && item.id === installReport.installationId,
  );

  return {
    ...installReport,
    artifacts: { packageFile, overlayFile },
    objectViews: objectViewResults,
    liveVerification: {
      installationsCount: (liveInstallations.items ?? []).length,
      installedAppVisible: Boolean(installedEntry),
      liveViewCount: installedEntry?.views?.length ?? 0,
      liveViewKinds: [...new Set((installedEntry?.views ?? []).map(v => v.kind))].sort(),
    },
  };
}
