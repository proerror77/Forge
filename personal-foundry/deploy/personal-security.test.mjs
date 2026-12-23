import test from 'node:test';
import assert from 'node:assert/strict';
import { ontology } from '../ontology.mjs';
import {
  PERSONAL_ACCESS_SCOPE_TYPES,
  PERSONAL_EDIT_POLICIES,
  PERSONAL_OBJECT_POLICIES,
  PERSONAL_OWNER,
  PERSONAL_REVIEWER_OWNER,
  PERSONAL_SECURITY_GROUPS,
  PERSONAL_SECURITY_MARKINGS,
  PERSONAL_SENSITIVE_PROPERTIES,
  applyPersonalEditPolicies,
  configurePersonalNativeSecurity,
  defaultPersonalMemberships,
  personalPropertySecurityGrants,
} from './personal-security.mjs';

test('PERSONAL_SENSITIVE_PROPERTIES covers every CONFIDENTIAL property declared in PersonalLife ontology', () => {
  const schemaConfidential = [];
  for (const obj of ontology.objectTypes) {
    for (const [propName, def] of Object.entries(obj.properties ?? {})) {
      const cls = def?.classification;
      if (cls && (cls.sensitivity === 'CONFIDENTIAL' || (cls.compartments?.length ?? 0) > 0)) {
        schemaConfidential.push(`${obj.apiName}.${propName}`);
      }
    }
  }
  const configured = PERSONAL_SENSITIVE_PROPERTIES.map(p => `${p.type}.${p.property}`);
  assert.deepEqual(configured.sort(), schemaConfidential.sort());
  const grants = personalPropertySecurityGrants('PersonalLife');
  const propGrants = grants.filter(g => g.permission === 'view_property');
  assert.equal(propGrants.length, schemaConfidential.length);
  assert(propGrants.every(g => g.resource.startsWith('PersonalLife/property/')));
  assert(grants.some(g => g.permission === 'execute_function' && g.resource === 'PersonalLife/function/embedTextLocal'));
});

test('PERSONAL_OBJECT_POLICIES enforces accessScope on every business objectType carrying accessScope', () => {
  const schemaAccessScope = ontology.objectTypes
    .filter(obj => Boolean(obj.properties?.accessScope))
    .map(obj => obj.apiName)
    .sort();
  assert.deepEqual([...PERSONAL_ACCESS_SCOPE_TYPES].sort(), schemaAccessScope);
  assert.deepEqual(PERSONAL_OBJECT_POLICIES.map(p => p.type).sort(), schemaAccessScope);
  for (const entry of PERSONAL_OBJECT_POLICIES) {
    assert.deepEqual(entry.policy.read.any, [
      { op: 'equals', property: 'accessScope', value: null },
      { op: 'member', property: 'accessScope' },
    ]);
  }
});

test('configurePersonalNativeSecurity provisions property_security, object_policies, groups and markings idempotently', async () => {
  const calls = [];
  const tx = { tag: 'tx' };
  const db = {
    schema: 'eigos_personal_v100',
    async transaction(fn) { return fn(tx); },
    async query(sql, params, client) {
      assert.equal(client, tx);
      calls.push({ sql: sql.trim(), params });
      return { rows: [] };
    },
  };
  await configurePersonalNativeSecurity(db, 'PersonalLife', {
    memberships: defaultPersonalMemberships(),
    grantSubjects: [PERSONAL_OWNER, PERSONAL_REVIEWER_OWNER],
  });
  const grantCalls = calls.filter(c => c.sql.includes('resource_grants'));
  const propCalls = calls.filter(c => c.sql.includes('property_security'));
  const polCalls = calls.filter(c => c.sql.includes('object_policies'));
  const groupCalls = calls.filter(c => c.sql.includes("'group'"));
  const markingCalls = calls.filter(c => c.sql.includes("'marking'"));
  assert.equal(grantCalls.length, 2 * (PERSONAL_SENSITIVE_PROPERTIES.length + 1));
  assert.equal(propCalls.length, PERSONAL_SENSITIVE_PROPERTIES.length);
  assert.equal(polCalls.length, PERSONAL_OBJECT_POLICIES.length);
  assert.equal(groupCalls.length, 2 * PERSONAL_SECURITY_GROUPS.length);
  assert.equal(markingCalls.length, 2 * PERSONAL_SECURITY_MARKINGS.length);
  const lastGrantOrMemberIdx = calls.findLastIndex(
    c => c.sql.includes('resource_grants') || c.sql.includes('security_memberships'),
  );
  const firstPolicyIdx = calls.findIndex(
    c => c.sql.includes('property_security') || c.sql.includes('object_policies'),
  );
  assert(lastGrantOrMemberIdx < firstPolicyIdx, 'grants and memberships must precede property_security and object_policies');
  assert(groupCalls.some(c => c.params[0] === PERSONAL_OWNER && c.params[1] === 'PRIVATE'));
  assert(markingCalls.some(c => c.params[0] === PERSONAL_REVIEWER_OWNER && c.params[1] === 'PERSONAL_PII'));
});

test('applyPersonalEditPolicies protects human-curated ContactIdentity and Evidence fields with user_wins', async () => {
  for (const spec of PERSONAL_EDIT_POLICIES) {
    const obj = ontology.objectTypes.find(t => t.apiName === spec.type);
    assert.ok(obj, `Missing objectType ${spec.type} in PersonalLife ontology`);
    for (const propName of Object.keys(spec.options?.propertyPolicies ?? {})) {
      assert.ok(obj.properties?.[propName], `Unknown property ${spec.type}.${propName} in PERSONAL_EDIT_POLICIES`);
    }
  }
  const recorded = [];
  const fakeSetConflictPolicy = async (db, access, model, type, defaultPolicy, options) => {
    recorded.push({ type, defaultPolicy, options });
  };
  const applied = await applyPersonalEditPolicies({}, {}, {}, fakeSetConflictPolicy);
  assert.equal(applied.length, PERSONAL_EDIT_POLICIES.length);
  assert.deepEqual(recorded, [
    {
      type: 'ContactIdentity',
      defaultPolicy: 'latest_value',
      options: { propertyPolicies: { resolutionStatus: 'user_wins' } },
    },
    {
      type: 'Evidence',
      defaultPolicy: 'latest_value',
      options: { propertyPolicies: { status: 'user_wins', retractionReason: 'user_wins', retractedAt: 'user_wins' } },
    },
  ]);
});
