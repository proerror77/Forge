// Native Foundry security & stream edit-authority policy definitions for PersonalLife.
// Enforces schema-declared CONFIDENTIAL properties (`property_security`), `accessScope`
// row-level policies (`object_policies`), Wave-1 compartment markings & access groups
// (`security_memberships`), and user-wins stream ingestion conflict protection (`edit_policy`).

export const PERSONAL_OWNER = 'sonic-personal';
export const PERSONAL_REVIEWER_OWNER = 'sonic-personal-reviewer';

export const PERSONAL_SECURITY_GROUPS = Object.freeze([
  'PRIVATE',
  'WORK',
  'SHARED',
]);

export const PERSONAL_SECURITY_MARKINGS = Object.freeze([
  'PERSONAL_PRIVATE',
  'PERSONAL_PII',
]);

export const PERSONAL_SENSITIVE_PROPERTIES = Object.freeze([
  { type: 'Person', property: 'summary' },
  { type: 'ContactIdentity', property: 'externalId' },
  { type: 'Relationship', property: 'notes' },
  { type: 'Relationship', property: 'reviewNotes' },
  { type: 'Preference', property: 'statement' },
  { type: 'Interaction', property: 'summary' },
  { type: 'Evidence', property: 'excerpt' },
  { type: 'Evidence', property: 'retractionReason' },
  { type: 'Task', property: 'description' },
  { type: 'Event', property: 'notes' },
  { type: 'ExternalSyncRecord', property: 'payloadJson' },
  { type: 'Subscription', property: 'why' },
  { type: 'MediaWatchItem', property: 'notes' },
]);

export const PERSONAL_ACCESS_SCOPE_TYPES = Object.freeze([
  'Person',
  'ContactIdentity',
  'Relationship',
  'Preference',
  'Matter',
  'Interaction',
  'Evidence',
  'Decision',
  'Commitment',
  'Task',
  'Event',
  'ExternalSyncRecord',
  'Subscription',
  'MediaWatchItem',
]);

export const PERSONAL_OBJECT_POLICIES = Object.freeze(
  PERSONAL_ACCESS_SCOPE_TYPES.map(type => ({
    type,
    policy: {
      read: {
        all: [],
        any: [
          { op: 'equals', property: 'accessScope', value: null },
          { op: 'member', property: 'accessScope' },
        ],
      },
      properties: {},
    },
  })),
);

// Protect human-curated resolution and retraction states from silent stream re-ingestion clobbering.
export const PERSONAL_EDIT_POLICIES = Object.freeze([
  {
    type: 'ContactIdentity',
    defaultPolicy: 'latest_value',
    options: {
      propertyPolicies: {
        resolutionStatus: 'user_wins',
      },
    },
  },
  {
    type: 'Evidence',
    defaultPolicy: 'latest_value',
    options: {
      propertyPolicies: {
        status: 'user_wins',
        retractionReason: 'user_wins',
        retractedAt: 'user_wins',
      },
    },
  },
]);

export function personalPropertySecurityGrants(
  ontologyId = 'PersonalLife',
  sensitiveProperties = PERSONAL_SENSITIVE_PROPERTIES,
) {
  return [
    ...sensitiveProperties.map(({ type, property }) => ({
      resource: `${ontologyId}/property/${type}/${property}`,
      permission: 'view_property',
    })),
    { resource: `${ontologyId}/function/embedTextLocal`, permission: 'execute_function' },
  ];
}

export function defaultPersonalMemberships({
  owner = PERSONAL_OWNER,
  reviewerOwner = PERSONAL_REVIEWER_OWNER,
} = {}) {
  return [
    {
      subject: owner,
      groups: [...PERSONAL_SECURITY_GROUPS],
      markings: [...PERSONAL_SECURITY_MARKINGS],
    },
    {
      subject: reviewerOwner,
      groups: [...PERSONAL_SECURITY_GROUPS],
      markings: [...PERSONAL_SECURITY_MARKINGS],
    },
  ];
}

export async function configurePersonalNativeSecurity(db, ontologyId = 'PersonalLife', options = {}) {
  const {
    sensitiveProperties = PERSONAL_SENSITIVE_PROPERTIES,
    objectPolicies = PERSONAL_OBJECT_POLICIES,
    memberships = defaultPersonalMemberships(),
    grantSubjects = [],
  } = options;

  await db.transaction(async client => {
    for (const subject of [...new Set(grantSubjects.filter(Boolean))]) {
      for (const { type, property } of sensitiveProperties) {
        await db.query(
          `INSERT INTO ${db.schema}.resource_grants(subject, resource, permission)
           VALUES ($1, $2, 'view_property')
           ON CONFLICT DO NOTHING`,
          [subject, `${ontologyId}/property/${type}/${property}`],
          client,
        );
      }
      await db.query(
        `INSERT INTO ${db.schema}.resource_grants(subject, resource, permission)
         VALUES ($1, $2, 'execute_function')
         ON CONFLICT DO NOTHING`,
        [subject, `${ontologyId}/function/embedTextLocal`],
        client,
      );
    }

    for (const entry of memberships) {
      const subject = entry?.subject;
      if (!subject) continue;
      for (const name of [...new Set(entry.groups ?? [])]) {
        await db.query(
          `INSERT INTO ${db.schema}.security_memberships(subject, kind, name)
           VALUES ($1, 'group', $2)
           ON CONFLICT DO NOTHING`,
          [subject, name],
          client,
        );
      }
      for (const name of [...new Set(entry.markings ?? [])]) {
        await db.query(
          `INSERT INTO ${db.schema}.security_memberships(subject, kind, name)
           VALUES ($1, 'marking', $2)
           ON CONFLICT DO NOTHING`,
          [subject, name],
          client,
        );
      }
    }

    for (const { type, property } of sensitiveProperties) {
      await db.query(
        `INSERT INTO ${db.schema}.property_security(ontology, type, property)
         VALUES ($1, $2, $3)
         ON CONFLICT (ontology, type, property) DO NOTHING`,
        [ontologyId, type, property],
        client,
      );
    }

    for (const { type, policy } of objectPolicies) {
      await db.query(
        `INSERT INTO ${db.schema}.object_policies(ontology, type, policy)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (ontology, type) DO UPDATE SET policy = EXCLUDED.policy`,
        [ontologyId, type, JSON.stringify(policy)],
        client,
      );
    }
  });
}

export async function applyPersonalEditPolicies(db, access, model, setConflictPolicy) {
  const applied = [];
  for (const spec of PERSONAL_EDIT_POLICIES) {
    await setConflictPolicy(db, access, model, spec.type, spec.defaultPolicy, spec.options);
    applied.push({ type: spec.type, defaultPolicy: spec.defaultPolicy, ...spec.options });
  }
  return applied;
}
