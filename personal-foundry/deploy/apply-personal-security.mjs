#!/usr/bin/env node
// Idempotent operator CLI to apply PersonalLife native property_security, object_policies,
// security_memberships, view_property grants, and stream edit_policy on an existing installation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PERSONAL_OBJECT_POLICIES,
  PERSONAL_OWNER,
  PERSONAL_REVIEWER_OWNER,
  PERSONAL_SENSITIVE_PROPERTIES,
  applyPersonalEditPolicies,
  configurePersonalNativeSecurity,
  defaultPersonalMemberships,
} from './personal-security.mjs';

async function main() {
  const home = resolve(process.env.MDN_PERSONAL_HOME ?? join(homedir(), '.mdn-personal'));
  const cfg = parseEnv(readFileSync(join(home, 'env'), 'utf8'));
  const schema = cfg.EIGOS_PG_SCHEMA || 'eigos_personal_v100';
  const engineDir = resolve(cfg.MDN_FOUNDRY_ENGINE_DIR);
  const manifestPath = resolve(cfg.EIGOS_SOLUTION_MANIFEST);
  Object.assign(process.env, cfg, { FOUNDRY_PG_SCHEMA: schema });

  const fromEngine = rel => import(pathToFileURL(resolve(engineDir, 'packages', rel + '.js')).href);
  const [
    { loadInstallation },
    { openInstallation },
    { Access, businessGrants },
    { setConflictPolicy },
  ] = await Promise.all([
    fromEngine('runtime/installation'),
    fromEngine('runtime/open-installation'),
    fromEngine('runtime/access'),
    fromEngine('runtime/edit-history'),
  ]);

  const installation = await loadInstallation(manifestPath);
  const { db, metadata } = openInstallation(installation);
  const ontologyId = installation.model.document.id;
  assert.equal(ontologyId, 'PersonalLife');

  try {
    const active = await metadata.active();
    const tokensDoc = JSON.parse(readFileSync(join(home, 'tokens.json'), 'utf8'));
    const operator = tokensDoc.tokens?.operator;
    assert(operator && typeof operator === 'object' && operator.owner, 'Missing operator entry in tokens.json');
    const principal = {
      owner: operator.owner,
      clientId: operator.clientId ?? 'personal-operator',
      scopes: Array.isArray(operator.scopes) ? operator.scopes : [],
    };

    // Atomically insert additive view_property grants, group/marking memberships,
    // property_security rows, and accessScope object_policies in one transaction.
    await configurePersonalNativeSecurity(db, ontologyId, {
      sensitiveProperties: PERSONAL_SENSITIVE_PROPERTIES,
      objectPolicies: PERSONAL_OBJECT_POLICIES,
      memberships: defaultPersonalMemberships(),
      grantSubjects: [PERSONAL_OWNER, PERSONAL_REVIEWER_OWNER],
    });
    await db.transaction(async client => {
      for (const grant of businessGrants(active)) {
        await db.query(
          `INSERT INTO ${db.schema}.resource_grants(subject, resource, permission)
           VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [PERSONAL_OWNER, grant.resource, grant.permission],
          client,
        );
      }
    });

    const access = await Access.load(db, principal);
    const editPolicies = await applyPersonalEditPolicies(db, access, active, setConflictPolicy);

    console.log(JSON.stringify({
      status: 'ok',
      ontology: ontologyId,
      release: active.release,
      sensitivePropertiesCount: PERSONAL_SENSITIVE_PROPERTIES.length,
      objectPoliciesCount: PERSONAL_OBJECT_POLICIES.length,
      editPolicies,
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
