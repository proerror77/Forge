#!/usr/bin/env node
/**
 * Guarded Foundry engine publication & co-hosted extra-solution auto-rebind utility.
 *
 * Modes:
 *   status                                  - Inspect primary ontology + extra solutions alignment
 *   status-extras                           - Inspect all MDN_EXTRA_SOLUTION_IMPLEMENTATIONS entries
 *   upgrade-storage                         - Online PostgreSQL storage migration
 *   prepare                                 - Prepare primary ontology candidate release
 *   activate [expectedLive] [candidateRel]  - Activate primary ontology release online
 *   rollback <expectedLive> <priorRelease>  - Roll back primary ontology to prior release online
 *   rebind-extras                           - Idempotently rebind drifted co-hosted extra ontologies in-place
 *   rollback-extras <extrasBeforeJson>      - Restore co-hosted extra ontologies to pre-upgrade releases
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export function parseEnvFile(content) {
  const parsed = {};
  for (const rawLine of String(content ?? '').split(/\r?\n/)) {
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
    parsed[key] = value;
  }
  return parsed;
}

export function normalizeOrgId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.startsWith('org:') ? trimmed.slice(4) : trimmed;
}

export function parseExtraSolutionsSpec(env = process.env, primaryOntologyId = null) {
  const rawExtras = env?.MDN_EXTRA_SOLUTION_IMPLEMENTATIONS?.trim();
  if (!rawExtras) return [];
  let specs;
  try {
    specs = JSON.parse(rawExtras);
  } catch (error) {
    throw new Error(
      `Invalid MDN_EXTRA_SOLUTION_IMPLEMENTATIONS JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(specs)) {
    throw new Error('MDN_EXTRA_SOLUTION_IMPLEMENTATIONS must be a JSON array');
  }
  const seenNames = new Set(primaryOntologyId ? [primaryOntologyId] : []);
  const normalized = [];
  for (const spec of specs) {
    if (
      !spec ||
      typeof spec !== 'object' ||
      typeof spec.name !== 'string' ||
      !spec.name.trim() ||
      typeof spec.path !== 'string' ||
      !spec.path.trim() ||
      typeof spec.sha256 !== 'string' ||
      !SHA256_HEX_RE.test(spec.sha256)
    ) {
      throw new Error(
        'Each MDN_EXTRA_SOLUTION_IMPLEMENTATIONS entry requires non-empty name, path, and 64-char hex sha256',
      );
    }
    if (spec.manifest !== undefined && (typeof spec.manifest !== 'string' || !spec.manifest.trim())) {
      throw new Error(`Extra solution '${spec.name}' has invalid manifest path`);
    }
    if (seenNames.has(spec.name)) {
      throw new Error(`Duplicate extra solution name: '${spec.name}'`);
    }
    seenNames.add(spec.name);
    const org = normalizeOrgId(spec.organization ?? spec.org ?? null);
    const publisher =
      typeof spec.publisher === 'string' && spec.publisher.trim()
        ? spec.publisher.trim()
        : typeof spec.owner === 'string' && spec.owner.trim() && !spec.owner.trim().startsWith('org:')
          ? spec.owner.trim()
          : null;
    normalized.push({
      name: spec.name.trim(),
      path: resolve(spec.path),
      sha256: spec.sha256.toLowerCase(),
      manifest: spec.manifest ? resolve(spec.manifest) : resolve(dirname(resolve(spec.path)), 'manifest.json'),
      org,
      publisher,
    });
  }
  return normalized;
}

/**
 * Resolve the canonical expected runtimeId for an ontology on the active DB handle.
 * Matches MDN-Foundry PR #74's exact Database API (`db.runtimeIdForOntology(ontologyId)`
 * and `db.ontologyRuntimeIds` Record snapshot) while remaining backward-compatible with
 * legacy Foundry 0.17/0.18 engines that only expose host `db.runtimeId`.
 */
export function resolveTargetRuntimeId(db, ontologyId, resolveRuntimeIdFn = null) {
  if (typeof db?.runtimeIdForOntology === 'function') {
    const scoped = db.runtimeIdForOntology(ontologyId);
    if (typeof scoped === 'string' && scoped.length > 0) return scoped;
  }
  if (typeof resolveRuntimeIdFn === 'function') {
    const scoped = resolveRuntimeIdFn(db, ontologyId);
    if (typeof scoped === 'string' && scoped.length > 0) return scoped;
  }
  if (typeof db?.runtimeIdFor === 'function') {
    const scoped = db.runtimeIdFor(ontologyId);
    if (typeof scoped === 'string' && scoped.length > 0) return scoped;
  }
  if (db?.ontologyRuntimeIds instanceof Map && db.ontologyRuntimeIds.has(ontologyId)) {
    const scoped = db.ontologyRuntimeIds.get(ontologyId);
    if (typeof scoped === 'string' && scoped.length > 0) return scoped;
  }
  if (
    db?.ontologyRuntimeIds &&
    typeof db.ontologyRuntimeIds === 'object' &&
    !(db.ontologyRuntimeIds instanceof Map) &&
    typeof db.ontologyRuntimeIds[ontologyId] === 'string' &&
    db.ontologyRuntimeIds[ontologyId].length > 0
  ) {
    return db.ontologyRuntimeIds[ontologyId];
  }
  return db.runtimeId;
}

export function supportsPerOntologyRuntimeIds(db) {
  return typeof db?.runtimeIdForOntology === 'function' || typeof db?.runtimeIdFor === 'function';
}

function computeExtraRuntimeId(extraInstallation, spec, coreDigest, computeOntologyRuntimeId = null) {
  if (!coreDigest) return null;
  if (typeof extraInstallation?.runtimeId === 'function') {
    return extraInstallation.runtimeId(coreDigest);
  }
  if (typeof computeOntologyRuntimeId === 'function') {
    return computeOntologyRuntimeId(coreDigest, spec?.sha256 ?? null);
  }
  return null;
}

/**
 * Register per-ontology runtimeIds onto an existing MDN-Foundry PR #74 Database handle.
 * Strictly a no-op on legacy Foundry 0.17/0.18 engines that lack `db.runtimeIdForOntology`.
 */
export function registerPerOntologyRuntimeIds(
  db,
  primaryInstallation,
  loadedExtras,
  coreDigest,
  computeOntologyRuntimeId = null,
) {
  if (!db || !supportsPerOntologyRuntimeIds(db) || !coreDigest) return false;
  if (!Array.isArray(loadedExtras) || loadedExtras.length === 0) return false;

  const map = {};
  const primaryId = primaryInstallation?.model?.document?.id;
  if (primaryId && typeof primaryInstallation?.runtimeId === 'function') {
    map[primaryId] = primaryInstallation.runtimeId(coreDigest);
  }
  for (const item of loadedExtras) {
    const ontId = item?.spec?.name ?? item?.installation?.model?.document?.id;
    if (!ontId) continue;
    const rt = computeExtraRuntimeId(item.installation, item.spec, coreDigest, computeOntologyRuntimeId);
    if (rt) map[ontId] = rt;
  }
  if (Object.keys(map).length === 0) return false;

  if (typeof db.registerOntologyRuntimeIds === 'function') {
    db.registerOntologyRuntimeIds(map);
    return true;
  }
  let applied = false;
  for (const [ontId, rt] of Object.entries(map)) {
    if (typeof db.setOntologyRuntimeId === 'function') {
      db.setOntologyRuntimeId(ontId, rt);
      applied = true;
    } else if (typeof db.setOntologyImplementationDigest === 'function') {
      const matched = loadedExtras.find(e => (e?.spec?.name ?? e?.installation?.model?.document?.id) === ontId);
      if (matched) {
        db.setOntologyImplementationDigest(ontId, matched.spec?.sha256 ?? null, coreDigest);
        applied = true;
      }
    } else if (typeof db.registerOntologyRuntimeId === 'function') {
      db.registerOntologyRuntimeId(ontId, rt);
      applied = true;
    } else if (db.ontologyRuntimeIds instanceof Map) {
      db.ontologyRuntimeIds.set(ontId, rt);
      applied = true;
    }
  }
  return applied;
}

function ensureSingleExtraRuntimeIdRegistered(db, extraInstallation, spec, coreDigest, computeOntologyRuntimeId = null) {
  if (!db || !supportsPerOntologyRuntimeIds(db) || !coreDigest) return;
  const ontId = spec.name;
  const existingMap = db.ontologyRuntimeIds;
  const alreadyMapped =
    (existingMap instanceof Map && existingMap.has(ontId)) ||
    (existingMap && typeof existingMap === 'object' && !(existingMap instanceof Map) && typeof existingMap[ontId] === 'string');
  if (alreadyMapped) return;

  const rt = computeExtraRuntimeId(extraInstallation, spec, coreDigest, computeOntologyRuntimeId);
  if (!rt) return;

  if (typeof db.setOntologyRuntimeId === 'function') {
    db.setOntologyRuntimeId(ontId, rt);
  } else if (typeof db.registerOntologyRuntimeIds === 'function') {
    db.registerOntologyRuntimeIds({ [ontId]: rt });
  } else if (typeof db.setOntologyImplementationDigest === 'function') {
    db.setOntologyImplementationDigest(ontId, spec.sha256 ?? null, coreDigest);
  } else if (typeof db.registerOntologyRuntimeId === 'function') {
    db.registerOntologyRuntimeId(ontId, rt);
  } else if (db.ontologyRuntimeIds instanceof Map) {
    db.ontologyRuntimeIds.set(ontId, rt);
  }
}

export async function loadValidatedExtraSolution(spec, loadInstallation) {
  const implBytes = await readFile(spec.path);
  const actualSha = createHash('sha256').update(implBytes).digest('hex');
  if (actualSha !== spec.sha256) {
    throw new Error(
      `Extra solution '${spec.name}' implementation SHA-256 mismatch: expected ${spec.sha256}, got ${actualSha}`,
    );
  }
  if (existsSync(spec.manifest)) {
    let manifestDoc;
    try {
      manifestDoc = JSON.parse(await readFile(spec.manifest, 'utf8'));
    } catch (error) {
      throw new Error(
        `Extra solution '${spec.name}' manifest is invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!manifestDoc?.implementation?.file || !manifestDoc?.implementation?.sha256) {
      throw new Error(
        `Extra solution '${spec.name}' manifest must declare implementation.file and implementation.sha256`,
      );
    }
    const manifestImplPath = resolve(dirname(spec.manifest), manifestDoc.implementation.file);
    if (manifestImplPath !== spec.path) {
      throw new Error(
        `Extra solution '${spec.name}' manifest implementation path '${manifestImplPath}' does not match pinned '${spec.path}'`,
      );
    }
    if (String(manifestDoc.implementation.sha256).toLowerCase() !== spec.sha256) {
      throw new Error(
        `Extra solution '${spec.name}' manifest implementation SHA-256 does not match pinned '${spec.sha256}'`,
      );
    }
  }
  const installation = await loadInstallation(spec.manifest);
  if (installation.model?.document?.id !== spec.name) {
    throw new Error(
      `Extra solution manifest ontology '${installation.model?.document?.id}' does not match expected '${spec.name}'`,
    );
  }
  return {
    spec,
    actualSha,
    installation,
  };
}

function findOrgFromMatrix(matrix, ontologyId) {
  if (!matrix?.profiles || typeof matrix.profiles !== 'object') return null;
  for (const profile of Object.values(matrix.profiles)) {
    if (
      profile?.nativeRbacScope?.ontology === ontologyId &&
      typeof profile.nativeRbacScope.organization === 'string' &&
      profile.nativeRbacScope.organization.trim()
    ) {
      return normalizeOrgId(profile.nativeRbacScope.organization);
    }
  }
  return null;
}

async function safeQueryRows(db, sql, params = []) {
  try {
    const res = await db.query(sql, params);
    return Array.isArray(res?.rows) ? res.rows : [];
  } catch {
    return [];
  }
}

export async function resolveExtraSolutionScopeAndPublisher({
  db,
  ontologyId,
  spec,
  fallbackPublisher = 'deployment',
  matrix = null,
}) {
  const bundleRows = await safeQueryRows(
    db,
    `SELECT bundle_digest, owner, created_by, manifest
     FROM ${db.schema}.candidate_bundles
     WHERE ontology = $1 AND state <> 'superseded'
     ORDER BY sequence DESC
     LIMIT 1`,
    [ontologyId],
  );
  const priorBundle = bundleRows[0] ?? null;

  const grantRows = await safeQueryRows(
    db,
    `SELECT subject, array_agg(DISTINCT permission) AS perms
     FROM ${db.schema}.resource_grants
     WHERE resource = $1 AND permission IN ('manage_definition', 'edit_definition')
     GROUP BY subject
     ORDER BY subject`,
    [ontologyId],
  );
  const fullPublishers = grantRows
    .filter(r => Array.isArray(r.perms) && r.perms.includes('manage_definition') && r.perms.includes('edit_definition'))
    .map(r => String(r.subject));
  const managePublishers = grantRows
    .filter(r => Array.isArray(r.perms) && r.perms.includes('manage_definition'))
    .map(r => String(r.subject));

  let actorOwner = spec.publisher;
  if (!actorOwner) {
    if (priorBundle?.created_by && fullPublishers.includes(String(priorBundle.created_by))) {
      actorOwner = String(priorBundle.created_by);
    } else if (fullPublishers.length > 0) {
      actorOwner = fullPublishers[0];
    } else if (managePublishers.length > 0) {
      actorOwner = managePublishers[0];
    } else if (priorBundle?.created_by) {
      actorOwner = String(priorBundle.created_by);
    } else {
      actorOwner = fallbackPublisher;
    }
  }

  let org = spec.org ?? null;
  let scopeOwner = org ? `org:${org}` : null;
  if (!scopeOwner && typeof priorBundle?.owner === 'string' && priorBundle.owner.trim()) {
    scopeOwner = priorBundle.owner.trim();
    if (scopeOwner.startsWith('org:')) org = scopeOwner.slice(4);
  }
  if (!scopeOwner) {
    const matrixOrg = findOrgFromMatrix(matrix, ontologyId);
    if (matrixOrg) {
      org = matrixOrg;
      scopeOwner = `org:${matrixOrg}`;
    }
  }
  if (!scopeOwner) {
    const pipeOwners = await safeQueryRows(
      db,
      `SELECT DISTINCT owner FROM ${db.schema}.pipeline_definitions WHERE ontology = $1 ORDER BY owner LIMIT 1`,
      [ontologyId],
    );
    if (pipeOwners[0]?.owner) {
      scopeOwner = String(pipeOwners[0].owner);
      if (scopeOwner.startsWith('org:')) org = scopeOwner.slice(4);
    }
  }
  if (!scopeOwner) {
    scopeOwner = actorOwner;
  }

  return { actorOwner, scopeOwner, org, priorBundle };
}

async function loadScopedAccess({ db, Access, actorOwner, org }) {
  const baseAccess = await Access.load(db, {
    owner: actorOwner,
    scopes: ['ontology:read', 'ontology:write'],
  });
  if (org && typeof baseAccess.forOrganization === 'function') {
    return baseAccess.forOrganization(org);
  }
  return baseAccess;
}

async function collectPipelineRefsForBundle(db, scopeOwner, ontologyId) {
  const pipelines = await safeQueryRows(
    db,
    `SELECT id, name, version, definition_digest
     FROM ${db.schema}.pipeline_definitions
     WHERE owner = $1 AND ontology = $2
     ORDER BY name`,
    [scopeOwner, ontologyId],
  );
  const refs = {};
  for (const p of pipelines) {
    const buildRows = await safeQueryRows(
      db,
      `SELECT id
       FROM ${db.schema}.pipeline_builds
       WHERE pipeline_id = $1 AND owner = $2 AND ontology = $3 AND state = 'succeeded'
       ORDER BY created_at DESC
       LIMIT 1`,
      [p.id, scopeOwner, ontologyId],
    );
    const buildId = buildRows[0]?.id ? String(buildRows[0].id) : undefined;
    refs[String(p.name)] = {
      pipelineId: String(p.id),
      version: String(p.version),
      definitionDigest: String(p.definition_digest),
      ...(buildId ? { buildId } : {}),
    };
  }
  return refs;
}

function normalizeRequiredPolicies(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item === 'string' && !seen.has(item)) {
      seen.add(item);
      out.push({ policy: item, evaluatorKind: 'static_check' });
    } else if (item && typeof item === 'object' && typeof item.policy === 'string' && !seen.has(item.policy)) {
      seen.add(item.policy);
      out.push({
        policy: item.policy,
        evaluatorKind: item.evaluatorKind ?? 'static_check',
      });
    }
  }
  return out;
}

function isBindingsCompatible(metadata, model, capabilities, targetRuntimeId, allowCompatibleRuntime = false) {
  if (typeof metadata.isContractCompatible === 'function') {
    const contractOk = metadata.isContractCompatible(model, capabilities);
    if (!contractOk) return false;
    return allowCompatibleRuntime ? true : model.runtimeId === targetRuntimeId;
  }
  try {
    metadata.checkBindings(model, capabilities, allowCompatibleRuntime ? { allowCompatibleRuntime: true } : undefined);
    return allowCompatibleRuntime ? true : model.runtimeId === targetRuntimeId;
  } catch {
    return false;
  }
}

async function attestExtraCandidateBundle({
  db,
  CandidateBundles,
  scopedAccess,
  prepared,
  live,
  extra,
  spec,
  targetRuntimeId,
  priorBundle,
  engineDir,
  extraMetadata,
  extraCaps,
  reason,
}) {
  const policyRows = await safeQueryRows(
    db,
    `SELECT required_policies FROM ${db.schema}.bundle_evaluation_policy WHERE ontology = $1`,
    [spec.name],
  );
  const requiredPolicies = normalizeRequiredPolicies(policyRows[0]?.required_policies);
  if (requiredPolicies.length === 0) {
    return { bundleDigest: null, attestedPolicies: [] };
  }
  if (!CandidateBundles) {
    throw new Error(
      `Ontology '${spec.name}' requires bundle evaluation policies [${requiredPolicies.map(p => p.policy).join(', ')}] but CandidateBundles runtime is unavailable`,
    );
  }

  for (const req of requiredPolicies) {
    if (req.evaluatorKind && req.evaluatorKind !== 'static_check') {
      throw new Error(
        `Ontology '${spec.name}' requires non-static bundle policy '${req.policy}' (${req.evaluatorKind}) which cannot be auto-attested during rebind`,
      );
    }
  }

  const candidateBundles = new CandidateBundles(db);
  const scopeOwner = scopedAccess.principal?.owner ?? scopedAccess.actorOwner;
  const livePipelines = await collectPipelineRefsForBundle(db, scopeOwner, spec.name);
  const priorManifest = priorBundle?.manifest && typeof priorBundle.manifest === 'object' ? priorBundle.manifest : {};
  const engineLabel = engineDir ? basename(resolve(engineDir)).replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 32) : 'runtime';
  const bundleName = `${spec.name.toLowerCase()}-${prepared.document.version}-${engineLabel}-${prepared.release.slice(0, 8)}`.slice(
    0,
    120,
  );

  const createPayload = {
    name: bundleName,
    ...(priorBundle?.bundle_digest ? { baseBundleDigest: String(priorBundle.bundle_digest) } : {}),
    ontologyRelease: prepared.release,
    pipelines: livePipelines,
    ...(priorManifest.componentDigests && Object.keys(priorManifest.componentDigests).length > 0
      ? { componentDigests: priorManifest.componentDigests }
      : {}),
    ...(typeof priorManifest.agentConfigDigest === 'string'
      ? { agentConfigDigest: priorManifest.agentConfigDigest }
      : {}),
    ...(typeof priorManifest.solutionConfigDigest === 'string'
      ? { solutionConfigDigest: priorManifest.solutionConfigDigest }
      : {}),
    ...(priorManifest.externalArtifacts && Object.keys(priorManifest.externalArtifacts).length > 0
      ? { externalArtifacts: priorManifest.externalArtifacts }
      : {}),
  };

  const bundle = await candidateBundles.create(scopedAccess, prepared, createPayload);
  const bundleDigest = bundle.bundleDigest ?? bundle.digest;

  const checks = [
    {
      name: 'definition_digest_verified',
      passed: prepared.digest === extra.model.digest,
      detail: prepared.digest,
    },
    {
      name: 'projection_reused_in_place',
      passed: Boolean(live?.projection && prepared.projection === live.projection),
      detail: String(prepared.projection ?? ''),
    },
    {
      name: 'bindings_contract_compatible',
      passed: isBindingsCompatible(extraMetadata, prepared, extraCaps, targetRuntimeId, false),
      detail: `runtimeId=${targetRuntimeId}`,
    },
    {
      name: 'implementation_sha256_verified',
      passed: true,
      detail: spec.sha256,
    },
  ];
  assert(
    checks.every(c => c.passed === true),
    `Static checks failed for '${spec.name}' candidate release ${prepared.release}: ${JSON.stringify(checks)}`,
  );

  const attestedPolicies = [];
  for (const req of requiredPolicies) {
    await candidateBundles.recordEvaluation(scopedAccess, prepared, {
      bundleDigest,
      policy: req.policy,
      evaluatorKind: 'static_check',
      passed: true,
      checks,
      summary: {
        ontology: spec.name,
        reason,
        release: prepared.release,
        previousRelease: live.release,
        runtimeId: targetRuntimeId,
        engineDir: engineDir ? basename(resolve(engineDir)) : null,
        passedCount: checks.length,
        totalCount: checks.length,
      },
    });
    attestedPolicies.push(req.policy);
  }

  return { bundleDigest, attestedPolicies };
}

export async function inspectExtraSolutions({
  db,
  env = process.env,
  primaryOntologyId = null,
  loadInstallation,
  createMetadata,
  matrix = null,
  fallbackPublisher = 'deployment',
  coreDigest = null,
  computeOntologyRuntimeId = null,
  resolveRuntimeId = null,
}) {
  const specs = parseExtraSolutionsSpec(env, primaryOntologyId);
  const items = [];
  for (const spec of specs) {
    const { installation } = await loadValidatedExtraSolution(spec, loadInstallation);
    ensureSingleExtraRuntimeIdRegistered(db, installation, spec, coreDigest, computeOntologyRuntimeId);
    const extraMetadata = createMetadata(db, spec.name);
    const targetRuntimeId = resolveTargetRuntimeId(db, spec.name, resolveRuntimeId);
    const { actorOwner, org } = await resolveExtraSolutionScopeAndPublisher({
      db,
      ontologyId: spec.name,
      spec,
      fallbackPublisher,
      matrix,
    });
    let live = null;
    try {
      live = await extraMetadata.active();
    } catch {
      live = null;
    }
    if (!live) {
      items.push({
        ontology: spec.name,
        org,
        publisher: actorOwner,
        manifestPath: spec.manifest,
        implPath: spec.path,
        published: false,
        release: null,
        version: installation.model.document.version,
        definitionDigest: null,
        manifestDefinitionDigest: installation.model.digest,
        definitionMatchesManifest: false,
        runtimeId: null,
        targetRuntimeId,
        runtimeIdMatch: false,
        bindingsCompatible: false,
        actionReady: false,
        projection: null,
      });
      continue;
    }
    const extraCaps = installation.assemble(db);
    const runtimeIdMatch = live.runtimeId === targetRuntimeId;
    const definitionMatchesManifest = live.digest === installation.model.digest;
    const bindingsCompatible = isBindingsCompatible(extraMetadata, live, extraCaps, targetRuntimeId, true);
    const actionReady = Boolean(runtimeIdMatch && bindingsCompatible);
    items.push({
      ontology: spec.name,
      org,
      publisher: actorOwner,
      manifestPath: spec.manifest,
      implPath: spec.path,
      published: true,
      release: live.release,
      version: live.document?.version ?? installation.model.document.version,
      definitionDigest: live.digest,
      manifestDefinitionDigest: installation.model.digest,
      definitionMatchesManifest,
      runtimeId: live.runtimeId,
      targetRuntimeId,
      runtimeIdMatch,
      bindingsCompatible,
      actionReady,
      projection: live.projection ?? null,
    });
  }
  const allAligned = items.every(item => item.published && item.runtimeIdMatch && item.definitionMatchesManifest && item.actionReady);
  return {
    count: items.length,
    allAligned,
    items,
  };
}

function normalizeRollbackPlan(rollbackPlan) {
  if (!rollbackPlan) return null;
  const list = Array.isArray(rollbackPlan) ? rollbackPlan : Array.isArray(rollbackPlan.items) ? rollbackPlan.items : [];
  const byOntology = new Map();
  for (const entry of list) {
    if (entry && typeof entry.ontology === 'string' && entry.ontology.trim()) {
      byOntology.set(entry.ontology.trim(), entry);
    }
  }
  return byOntology;
}

/**
 * Idempotently rebind every configured MDN_EXTRA_SOLUTION_IMPLEMENTATIONS ontology
 * to the active DB's target runtimeId (or roll back to a pre-upgrade snapshot when
 * `rollbackPlan` is provided).
 *
 * Guarantees:
 * - True no-op (zero writes) when already bound to targetRuntimeId & matching manifest digest.
 * - Zero data loss: asserts prepared release reuses the existing live projection in-place.
 * - CandidateBundle attestation when `bundle_evaluation_policy` is configured.
 * - Live action readiness verification after activation.
 */
export async function rebindExtraSolutions({
  db,
  env = process.env,
  engineDir = null,
  primaryOntologyId = null,
  loadInstallation,
  createMetadata,
  Access,
  CandidateBundles = null,
  fallbackPublisher = 'deployment',
  matrix = null,
  rollbackPlan = null,
  coreDigest = null,
  computeOntologyRuntimeId = null,
  resolveRuntimeId = null,
}) {
  const specs = parseExtraSolutionsSpec(env, primaryOntologyId);
  const rollbackByOntology = normalizeRollbackPlan(rollbackPlan);
  const isRollback = rollbackByOntology !== null;
  const results = [];

  for (const spec of specs) {
    const { installation: extra } = await loadValidatedExtraSolution(spec, loadInstallation);
    ensureSingleExtraRuntimeIdRegistered(db, extra, spec, coreDigest, computeOntologyRuntimeId);
    const extraMetadata = createMetadata(db, spec.name);
    const targetRuntimeId = resolveTargetRuntimeId(db, spec.name, resolveRuntimeId);
    const { actorOwner, scopeOwner, org, priorBundle } = await resolveExtraSolutionScopeAndPublisher({
      db,
      ontologyId: spec.name,
      spec,
      fallbackPublisher,
      matrix,
    });

    let live = null;
    try {
      live = await extraMetadata.active();
    } catch {
      live = null;
    }

    if (!live) {
      results.push({
        ontology: spec.name,
        org,
        publisher: actorOwner,
        action: 'not_published',
        changed: false,
        previousRelease: null,
        release: null,
        runtimeId: null,
        targetRuntimeId,
        runtimeIdMatch: false,
        projection: null,
        projectionPreserved: true,
        actionReady: false,
      });
      continue;
    }

    const extraCaps = extra.assemble(db);

    if (isRollback) {
      const prior = rollbackByOntology.get(spec.name);
      if (!prior || !prior.release) {
        results.push({
          ontology: spec.name,
          org,
          publisher: actorOwner,
          action: 'skipped_no_prior',
          changed: false,
          previousRelease: live.release,
          release: live.release,
          runtimeId: live.runtimeId,
          targetRuntimeId,
          runtimeIdMatch: live.runtimeId === targetRuntimeId,
          projection: live.projection ?? null,
          projectionPreserved: true,
          actionReady: isBindingsCompatible(extraMetadata, live, extraCaps, targetRuntimeId, false),
        });
        continue;
      }

      const alreadyAligned =
        live.release === prior.release &&
        live.runtimeId === targetRuntimeId &&
        isBindingsCompatible(extraMetadata, live, extraCaps, targetRuntimeId, false);
      if (alreadyAligned) {
        results.push({
          ontology: spec.name,
          org,
          publisher: actorOwner,
          action: 'noop',
          changed: false,
          previousRelease: live.release,
          targetPriorRelease: prior.release,
          release: live.release,
          runtimeId: live.runtimeId,
          targetRuntimeId,
          runtimeIdMatch: true,
          projection: live.projection ?? null,
          projectionPreserved: true,
          actionReady: true,
        });
        continue;
      }

      const scopedAccess = await loadScopedAccess({ db, Access, actorOwner, org });
      scopedAccess.require(spec.name, 'manage_definition', spec.name);
      scopedAccess.require(spec.name, 'edit_definition', spec.name);

      let prepared;
      if (typeof extraMetadata.prepareRollback === 'function' && live.release !== prior.release) {
        prepared = await extraMetadata.prepareRollback(
          prior.release,
          extraCaps,
          scopedAccess,
          undefined,
          undefined,
          { online: true },
        );
      } else {
        const priorModel =
          typeof extraMetadata.get === 'function' ? await extraMetadata.get(prior.release).catch(() => null) : null;
        prepared = await extraMetadata.prepare(
          priorModel?.document ?? extra.model.document,
          extraCaps,
          scopedAccess,
          undefined,
          undefined,
          { stageCandidate: false },
        );
      }

      assert.equal(
        prepared.projection,
        live.projection,
        `Refusing rollback of '${spec.name}': projection changed from ${live.projection} to ${prepared.projection}`,
      );
      if (prior.projection) {
        assert.equal(
          prepared.projection,
          prior.projection,
          `Refusing rollback of '${spec.name}': projection ${prepared.projection} differs from pre-upgrade ${prior.projection}`,
        );
      }

      const { bundleDigest, attestedPolicies } = await attestExtraCandidateBundle({
        db,
        CandidateBundles,
        scopedAccess,
        prepared,
        live,
        extra,
        spec,
        targetRuntimeId,
        priorBundle,
        engineDir,
        extraMetadata,
        extraCaps,
        reason: 'rollback_extra_solution',
      });

      const activated = await extraMetadata.activate(prepared.release, extraCaps, scopedAccess, undefined, {
        online: true,
      });
      const after = await extraMetadata.active();
      assert.equal(after.release, activated.release, `Active release mismatch after rollback of '${spec.name}'`);
      assert.equal(
        after.runtimeId,
        targetRuntimeId,
        `Active runtimeId mismatch after rollback of '${spec.name}': expected ${targetRuntimeId}, got ${after.runtimeId}`,
      );
      assert.equal(after.projection, live.projection, `Projection changed after rollback of '${spec.name}'`);
      extraMetadata.checkBindings(after, extraCaps);

      results.push({
        ontology: spec.name,
        org,
        publisher: actorOwner,
        scopeOwner,
        action: 'rolled_back',
        changed: true,
        previousRelease: live.release,
        targetPriorRelease: prior.release,
        release: after.release,
        runtimeId: after.runtimeId,
        targetRuntimeId,
        runtimeIdMatch: true,
        projection: after.projection ?? null,
        projectionPreserved: true,
        bundleDigest,
        attestedPolicies,
        actionReady: true,
      });
      continue;
    }

    // Forward idempotent rebind
    const runtimeMatches = live.runtimeId === targetRuntimeId;
    const definitionMatches = live.digest === extra.model.digest;
    const bindingsCompatible = isBindingsCompatible(extraMetadata, live, extraCaps, targetRuntimeId, false);
    if (runtimeMatches && definitionMatches && bindingsCompatible) {
      results.push({
        ontology: spec.name,
        org,
        publisher: actorOwner,
        scopeOwner,
        action: 'noop',
        changed: false,
        previousRelease: live.release,
        release: live.release,
        runtimeId: live.runtimeId,
        targetRuntimeId,
        runtimeIdMatch: true,
        projection: live.projection ?? null,
        projectionPreserved: true,
        actionReady: true,
      });
      continue;
    }

    const scopedAccess = await loadScopedAccess({ db, Access, actorOwner, org });
    scopedAccess.require(spec.name, 'manage_definition', spec.name);
    scopedAccess.require(spec.name, 'edit_definition', spec.name);

    const prepared = await extraMetadata.prepare(
      extra.model.document,
      extraCaps,
      scopedAccess,
      undefined,
      undefined,
      { stageCandidate: false },
    );
    assert.equal(
      prepared.projection,
      live.projection,
      `Refusing rebind of '${spec.name}': expected in-place projection reuse (${live.projection}), got ${prepared.projection}`,
    );

    const { bundleDigest, attestedPolicies } = await attestExtraCandidateBundle({
      db,
      CandidateBundles,
      scopedAccess,
      prepared,
      live,
      extra,
      spec,
      targetRuntimeId,
      priorBundle,
      engineDir,
      extraMetadata,
      extraCaps,
      reason: 'rebind_extra_solution',
    });

    const activated = await extraMetadata.activate(prepared.release, extraCaps, scopedAccess, undefined, {
      online: true,
    });
    const after = await extraMetadata.active();
    assert.equal(after.release, activated.release, `Active release mismatch after rebind of '${spec.name}'`);
    assert.equal(
      after.runtimeId,
      targetRuntimeId,
      `Active runtimeId mismatch after rebind of '${spec.name}': expected ${targetRuntimeId}, got ${after.runtimeId}`,
    );
    assert.equal(after.projection, live.projection, `Projection changed after rebind of '${spec.name}'`);
    extraMetadata.checkBindings(after, extraCaps);

    results.push({
      ontology: spec.name,
      org,
      publisher: actorOwner,
      scopeOwner,
      action: 'rebound',
      changed: true,
      previousRelease: live.release,
      release: after.release,
      runtimeId: after.runtimeId,
      targetRuntimeId,
      runtimeIdMatch: true,
      projection: after.projection ?? null,
      projectionPreserved: true,
      bundleDigest,
      attestedPolicies,
      actionReady: true,
    });
  }

  const ok = results.every(r => r.action === 'not_published' || (r.runtimeIdMatch && r.actionReady));
  return {
    ok,
    mode: isRollback ? 'rollback' : 'rebind',
    count: results.length,
    changedCount: results.filter(r => r.changed).length,
    results,
  };
}

async function runCli(argv) {
  const [kind, engineDir, mode, manifest, arg5, arg6] = argv;
  const spec = {
    company: {
      home: process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'),
      ontology: 'MDNCompany',
      schema: 'eigos_v030',
      publisher: 'deployment',
    },
    personal: {
      home: process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal'),
      ontology: 'PersonalLife',
      schema: 'eigos_personal_v100',
      publisher: 'personal-deployment',
    },
  }[kind];

  const validModes = [
    'status',
    'status-extras',
    'upgrade-storage',
    'prepare',
    'activate',
    'rollback',
    'rebind-extras',
    'rollback-extras',
  ];
  if (!spec || !engineDir || !isAbsolute(engineDir) || !validModes.includes(mode) || !manifest) {
    throw new Error(
      `usage: engine-publish.mjs <company|personal> <engineDir> <${validModes.join('|')}> <manifest> [args...]`,
    );
  }

  const envFile =
    (kind === 'company' ? process.env.MDN_COMPANY_ENV_FILE : process.env.MDN_PERSONAL_ENV_FILE) ||
    join(spec.home, 'env');
  if (existsSync(envFile)) {
    const parsed = parseEnvFile(readFileSync(envFile, 'utf8'));
    for (const [k, v] of Object.entries(parsed)) {
      if (process.env[k] === undefined) {
        process.env[k] = v;
      }
    }
  }
  process.env.MDN_FOUNDRY_ENGINE_DIR = engineDir;
  const schema = process.env.FOUNDRY_PG_SCHEMA ?? process.env.MDN_FOUNDRY_PG_SCHEMA ?? process.env.EIGOS_PG_SCHEMA;
  if (schema !== spec.schema) {
    throw new Error(`Unexpected schema ${schema}`);
  }

  const from = p => import(pathToFileURL(join(engineDir, p)).href);
  const [
    { loadInstallation },
    { openInstallation },
    { Access },
    { Metadata },
    { CandidateBundles },
    { upgradePublicationStorage },
    { ensureColumnOnline, createIndexConcurrently },
    implModule,
    databaseModule,
    workflowRecordsModule,
  ] = await Promise.all([
    ...[
      'packages/runtime/installation.js',
      'packages/runtime/open-installation.js',
      'packages/runtime/access.js',
      'packages/runtime/metadata.js',
      'packages/runtime/candidate-bundles.js',
      'packages/runtime/upgrade.js',
      'packages/runtime/online-migration.js',
    ].map(from),
    from('packages/runtime/implementation.js').catch(() => ({})),
    from('packages/runtime/database.js').catch(() => ({})),
    from('packages/runtime/workflow-records.js').catch(() => ({})),
  ]);
  const computeOntologyRuntimeId =
    typeof databaseModule.computeOntologyRuntimeId === 'function' ? databaseModule.computeOntologyRuntimeId : null;
  const resolveRuntimeIdFn =
    typeof databaseModule.resolveRuntimeId === 'function' ? databaseModule.resolveRuntimeId : null;

  const policyFile = process.env.MDN_COMPANY_POLICY_FILE || join(spec.home, 'runtime', 'mcp-permissions-matrix.json');
  const matrix = existsSync(policyFile) ? JSON.parse(readFileSync(policyFile, 'utf8')) : null;
  const engineMeta = JSON.parse(readFileSync(join(engineDir, 'implementation.json'), 'utf8'));
  const engine = engineMeta.digest.slice(0, 12);
  const coreDigest =
    typeof implModule.implementationDigest === 'function' ? implModule.implementationDigest() : engineMeta.digest;
  const baseInst = await loadInstallation(manifest);
  if (baseInst.model.document.id !== spec.ontology) {
    throw new Error('Unexpected ontology');
  }
  const extraSpecs = parseExtraSolutionsSpec(process.env, spec.ontology);
  const loadedExtras = [];
  for (const extraSpec of extraSpecs) {
    loadedExtras.push(await loadValidatedExtraSolution(extraSpec, loadInstallation));
  }
  const inst =
    loadedExtras.length === 0
      ? baseInst
      : {
          ...baseInst,
          extraSolutions: loadedExtras.map(e => e.spec.name),
          ontologyRuntimeIds: core => ({
            [baseInst.model.document.id]: baseInst.runtimeId(core),
            ...Object.fromEntries(
              loadedExtras.map(e => [
                e.spec.name,
                computeExtraRuntimeId(e.installation, e.spec, core, computeOntologyRuntimeId) ??
                  baseInst.runtimeId(core),
              ]),
            ),
          }),
          runtimeIdFor: (ontologyId, core) => {
            const matched = loadedExtras.find(e => e.spec.name === ontologyId);
            return matched
              ? computeExtraRuntimeId(matched.installation, matched.spec, core, computeOntologyRuntimeId) ??
                  baseInst.runtimeId(core)
              : baseInst.runtimeId(core);
          },
        };
  const openOpts =
    loadedExtras.length > 0
      ? { extraInstallations: loadedExtras.map(e => e.installation) }
      : undefined;
  const { db, metadata } = openInstallation(inst, openOpts);
  registerPerOntologyRuntimeIds(db, baseInst, loadedExtras, coreDigest, computeOntologyRuntimeId);
  const createMetadata = (targetDb, ontologyId) => new Metadata(targetDb, ontologyId);

  try {
    if (mode === 'upgrade-storage') {
      const opts = { mode: 'online', lockTimeoutMs: 2000, maxLockAttempts: 10 };
      const r = await upgradePublicationStorage(db, opts);
      const taskCols = [
        { table: 'tasks', column: 'task_kind', definition: `text NOT NULL DEFAULT 'user'` },
        { table: 'tasks', column: 'first_claimed_at', definition: 'timestamptz' },
        { table: 'tasks', column: 'cooperative_refunds', definition: 'integer NOT NULL DEFAULT 0' },
        { table: 'workflow_runs', column: 'workflow_revision', definition: 'integer' },
        { table: 'workflow_runs', column: 'workflow_llm_digest', definition: 'text' },
        { table: 'workflow_runs', column: 'publication_generation', definition: 'bigint' },
      ];
      const addedTaskCols = [];
      for (const col of taskCols) {
        const res = await ensureColumnOnline(db, col, opts);
        if (res.added) addedTaskCols.push(col.column);
      }
      if (typeof workflowRecordsModule.initializeWorkflowRevisions === 'function') {
        await workflowRecordsModule.initializeWorkflowRevisions(db);
      }
      const linkIndexes = [
        { name: 'links_type_from', table: 'links', definition: '(projection,type,from_type,from_id,owner)' },
        { name: 'links_type_to', table: 'links', definition: '(projection,type,to_type,to_id,owner)' },
      ];
      const createdIndexes = [];
      for (const idx of linkIndexes) {
        const res = await createIndexConcurrently(db, idx, opts);
        if (res.created) createdIndexes.push(idx.name);
      }
      console.log(
        JSON.stringify({
          engine,
          mode: r.mode,
          applied: r.applied,
          addedTaskCols,
          createdIndexes,
          skipped: r.skipped.length,
          lockRetries: r.lockRetries,
        }),
      );
      return;
    }

    if (mode === 'status-extras') {
      const summary = await inspectExtraSolutions({
        db,
        env: process.env,
        primaryOntologyId: spec.ontology,
        loadInstallation,
        createMetadata,
        matrix,
        fallbackPublisher: spec.publisher,
        coreDigest,
        computeOntologyRuntimeId,
        resolveRuntimeId: resolveRuntimeIdFn,
      });
      console.log(JSON.stringify({ engine, runtimeId: db.runtimeId, ...summary }));
      return;
    }

    if (mode === 'rebind-extras') {
      const report = await rebindExtraSolutions({
        db,
        env: process.env,
        engineDir,
        primaryOntologyId: spec.ontology,
        loadInstallation,
        createMetadata,
        Access,
        CandidateBundles,
        fallbackPublisher: spec.publisher,
        matrix,
        coreDigest,
        computeOntologyRuntimeId,
        resolveRuntimeId: resolveRuntimeIdFn,
      });
      console.log(JSON.stringify({ engine, runtimeId: db.runtimeId, ...report }));
      if (!report.ok) {
        process.exitCode = 1;
      }
      return;
    }

    if (mode === 'rollback-extras') {
      const planPath = arg5;
      if (!planPath || !existsSync(planPath)) {
        throw new Error(`rollback-extras requires an existing pre-upgrade snapshot JSON path (got: ${planPath ?? '<none>'})`);
      }
      const rollbackPlan = JSON.parse(readFileSync(planPath, 'utf8'));
      const report = await rebindExtraSolutions({
        db,
        env: process.env,
        engineDir,
        primaryOntologyId: spec.ontology,
        loadInstallation,
        createMetadata,
        Access,
        CandidateBundles,
        fallbackPublisher: spec.publisher,
        matrix,
        rollbackPlan,
        coreDigest,
        computeOntologyRuntimeId,
        resolveRuntimeId: resolveRuntimeIdFn,
      });
      console.log(JSON.stringify({ engine, runtimeId: db.runtimeId, ...report }));
      if (!report.ok) {
        process.exitCode = 1;
      }
      return;
    }

    // Primary ontology modes: status, prepare, activate, rollback
    const live = await metadata.active();
    const effects = (
      await db.query(
        `SELECT state, count(*)::int AS count FROM ${db.schema}.action_effects WHERE state IN ('pending','working') GROUP BY state ORDER BY state`,
      )
    ).rows;
    const access = await Access.load(db, { owner: spec.publisher, scopes: [] });
    let mayPublish = true;
    try {
      for (const p of ['manage_definition', 'edit_definition']) access.require(spec.ontology, p, spec.ontology);
    } catch {
      mayPublish = false;
    }

    if (mode === 'status') {
      const extraSolutions = await inspectExtraSolutions({
        db,
        env: process.env,
        primaryOntologyId: spec.ontology,
        loadInstallation,
        createMetadata,
        matrix,
        fallbackPublisher: spec.publisher,
        coreDigest,
        computeOntologyRuntimeId,
        resolveRuntimeId: resolveRuntimeIdFn,
      });
      const primaryRuntimeId = resolveTargetRuntimeId(db, spec.ontology, resolveRuntimeIdFn);
      console.log(
        JSON.stringify({
          engine,
          release: live.release,
          version: live.document.version,
          definitionMatchesManifest: live.digest === inst.model.digest,
          currentRuntimeMatches: live.runtimeId === primaryRuntimeId,
          effects,
          mayPublish,
          extraSolutions,
        }),
      );
      return;
    }

    const expected = arg5;
    const candidateOrPrior = arg6;
    if (live.release !== expected || effects.length || !mayPublish) {
      throw new Error('Live publication or queue changed since preflight');
    }
    const caps = inst.assemble(db);
    const implementationFile = join(dirname(manifest), JSON.parse(readFileSync(manifest, 'utf8')).implementation.file);
    const impl = await import(pathToFileURL(implementationFile).href);
    if (typeof impl.evaluateMdnCompanyRelease === 'function') {
      const report = impl.evaluateMdnCompanyRelease(inst.model, caps);
      const failed = report.checks.filter(check => check.passed !== true).map(check => check.name);
      if (report.checks.length < 9 || failed.length) {
        throw new Error(`Release gate failed before prepare: ${failed.join(', ') || 'too few checks'}`);
      }
      caps.evaluateRelease = candidate => impl.evaluateMdnCompanyRelease(candidate, caps);
      console.error(`release gate ${report.policy}: ${report.checks.length} checks passed`);
    }

    if (mode === 'prepare') {
      const prepared = await metadata.prepare(inst.model.document, caps, access, undefined, undefined, {
        stageCandidate: false,
      });
      console.log(
        JSON.stringify({
          engine,
          release: prepared.release,
          previous: live.release,
          version: inst.model.document.version,
        }),
      );
    } else if (mode === 'rollback') {
      if (!candidateOrPrior) {
        throw new Error('rollback mode requires <priorRelease>');
      }
      const prepared =
        typeof metadata.prepareRollback === 'function'
          ? await metadata.prepareRollback(candidateOrPrior, caps, access, undefined, undefined, { online: true })
          : await metadata.prepare(inst.model.document, caps, access, undefined, undefined, { stageCandidate: false });
      const activated = await metadata.activate(prepared.release, caps, access, undefined, { online: true });
      metadata.checkBindings(await metadata.active(), caps);
      console.log(
        JSON.stringify({
          engine,
          release: activated.release,
          previous: live.release,
          restoredFrom: candidateOrPrior,
          version: activated.document.version,
        }),
      );
    } else {
      const targetRelease =
        candidateOrPrior ||
        (await metadata.prepare(inst.model.document, caps, access, undefined, undefined, { stageCandidate: false }))
          .release;
      const activated = await metadata.activate(targetRelease, caps, access, undefined, { online: true });
      metadata.checkBindings(await metadata.active(), caps);
      console.log(
        JSON.stringify({
          engine,
          release: activated.release,
          previous: live.release,
          version: inst.model.document.version,
        }),
      );
    }
  } finally {
    await db.close();
  }
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  runCli(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}
