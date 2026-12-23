#!/usr/bin/env node
// Idempotent operator CLI to enforce MDNCompany native property_security, object_policies,
// security_memberships, and additive view_property grants on an existing installation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALL_SECURITY_GROUPS,
  ALL_SECURITY_MARKINGS,
  DEFAULT_OBJECT_POLICIES,
  DEFAULT_SENSITIVE_PROPERTIES,
  configureNativeFoundrySecurity,
  datasourceIngestGrants,
} from './resident-host.mjs';

async function main() {
  const home = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const cfg = parseEnv(readFileSync(join(home, 'env'), 'utf8'));
  const schema = cfg.FOUNDRY_PG_SCHEMA || cfg.EIGOS_PG_SCHEMA || 'eigos_v030';
  const engineDir = resolve(cfg.MDN_FOUNDRY_ENGINE_DIR);
  const manifestPath = resolve(cfg.FOUNDRY_SOLUTION_MANIFEST || cfg.EIGOS_SOLUTION_MANIFEST);
  Object.assign(process.env, cfg, { FOUNDRY_PG_SCHEMA: schema });

  const fromEngine = rel => import(pathToFileURL(resolve(engineDir, 'packages', rel + '.js')).href);
  const [{ loadInstallation }, { openInstallation }, { businessGrants, resource }] = await Promise.all([
    fromEngine('runtime/installation'),
    fromEngine('runtime/open-installation'),
    fromEngine('runtime/access'),
  ]);

  const installation = await loadInstallation(manifestPath);
  const { db, metadata } = openInstallation(installation);
  const ontologyId = installation.model.document.id;
  assert.equal(ontologyId, 'MDNCompany');

  try {
    const active = await metadata.active();
    const companyOwner = cfg.MDN_COMPANY_OWNER || 'sonic';
    const reviewerOwner = cfg.MDN_COMPANY_REVIEWER_OWNER || 'sonic-reviewer';

    const companyAdditiveGrants = [
      ...businessGrants(active),
      ...datasourceIngestGrants(ontologyId, active),
    ];
    const reviewerAdditiveGrants = [
      { resource: ontologyId, permission: 'view_definition' },
      ...(active.resolvedDocument?.objectTypes ?? active.document?.objectTypes ?? []).map(t => ({
        resource: resource(ontologyId, 'object', t.apiName),
        permission: 'view_objects',
      })),
      ...(active.resolvedDocument?.functionTypes ?? active.document?.functionTypes ?? [])
        .filter(fn => !fn.edits)
        .map(fn => ({
          resource: resource(ontologyId, 'function', fn.apiName),
          permission: 'execute_function',
        })),
    ];

    await configureNativeFoundrySecurity(db, ontologyId, {
      sensitiveProperties: DEFAULT_SENSITIVE_PROPERTIES,
      objectPolicies: DEFAULT_OBJECT_POLICIES,
      grantSubjects: [companyOwner, reviewerOwner],
      additiveGrants: [
        { subject: companyOwner, grants: companyAdditiveGrants },
        { subject: reviewerOwner, grants: reviewerAdditiveGrants },
      ],
      memberships: [
        { subject: companyOwner, groups: [...ALL_SECURITY_GROUPS], markings: [...ALL_SECURITY_MARKINGS] },
        { subject: reviewerOwner, groups: [...ALL_SECURITY_GROUPS], markings: [...ALL_SECURITY_MARKINGS] },
      ],
    });

    console.log(JSON.stringify({
      status: 'ok',
      ontology: ontologyId,
      release: active.release,
      sensitivePropertiesCount: DEFAULT_SENSITIVE_PROPERTIES.length,
      objectPoliciesCount: DEFAULT_OBJECT_POLICIES.length,
      companyAdditiveGrantsCount: companyAdditiveGrants.length,
      reviewerAdditiveGrantsCount: reviewerAdditiveGrants.length,
      subjects: [companyOwner, reviewerOwner],
    }, null, 2));
  } finally {
    await db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exitCode = 1;
  });
}
