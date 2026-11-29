import { createHash } from 'node:crypto';

const ref = (type, id) => ({ type, id });
const link = (graph, type, from, to) => graph.link({ type, from, to });
const nowIso = () => new Date().toISOString();

function compact(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function withCreateTimestamps(fields) {
  const ts = nowIso();
  return compact({
    ...fields,
    recordedAt: fields.recordedAt ?? ts,
    updatedAt: fields.updatedAt ?? ts,
  });
}

function withUpdatedAt(fields) {
  return compact({ ...fields, updatedAt: nowIso() });
}

function dedupeStrings(values = []) {
  return [...new Set(values.filter(v => typeof v === 'string' && v.length > 0))].sort();
}

function dedupeRefs(refs = []) {
  const seen = new Set();
  const out = [];
  for (const r of refs) {
    if (!r) continue;
    const key = `${r.type}:${r.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

function summaryKey({ sourceInstallation, sourceOntology, sourceObjectId, summaryVersion }) {
  return `${sourceInstallation}::${sourceOntology}::${sourceObjectId}::${summaryVersion}`;
}

function deterministicSummaryId(keyStr) {
  return 'ps-' + createHash('sha256').update(keyStr).digest('hex').slice(0, 24);
}

async function readIfExists(objects, targetRef) {
  try {
    return await objects.read(targetRef);
  } catch (error) {
    if (error?.name === 'NotFound' || error?.status === 404 || /unavailable/i.test(String(error?.message))) {
      return null;
    }
    throw error;
  }
}

async function replaceSingleLink(graph, linkType, navName, fromRef, nextTargetRef) {
  if (!nextTargetRef) return;
  await graph.read(nextTargetRef);
  const existing = await graph.follow(fromRef, navName);
  for (const prev of existing) {
    if (prev.ref.type === nextTargetRef.type && prev.ref.id === nextTargetRef.id) return;
    await graph.unlink({ type: linkType, from: fromRef, to: prev.ref });
  }
  await link(graph, linkType, fromRef, nextTargetRef);
}

async function ensureManyLinks(graph, linkType, navName, fromRef, targetRefs) {
  const deduped = dedupeRefs(targetRefs);
  if (!deduped.length) return;
  const existing = await graph.follow(fromRef, navName);
  const existingKeys = new Set(existing.map(item => `${item.ref.type}:${item.ref.id}`));
  for (const target of deduped) {
    await graph.read(target);
    if (!existingKeys.has(`${target.type}:${target.id}`)) {
      await link(graph, linkType, fromRef, target);
    }
  }
}

async function addEvidence(graph, id, name, kind, source) {
  const evidence = ref('Evidence', id);
  const ts = nowIso();
  await graph.create(evidence, compact({
    id,
    name,
    kind,
    ...source,
    recordedAt: ts,
    updatedAt: ts,
  }));
  return evidence;
}

async function batchFollow(objects, items, linkName) {
  const result = new Map();
  if (!items.length) return result;
  const unique = dedupeRefs(items.map(item => item.ref ?? item));
  if (typeof objects.linkedTargets === 'function') {
    const map = await objects.linkedTargets(unique, linkName);
    if (map) {
      const values = [...map.values()];
      for (let i = 0; i < unique.length; i += 1) {
        result.set(unique[i].id, values[i] ?? []);
      }
      return result;
    }
  }
  const followed = await Promise.all(unique.map(r => objects.follow(r, linkName)));
  for (let i = 0; i < unique.length; i += 1) {
    result.set(unique[i].id, followed[i] ?? []);
  }
  return result;
}

function isAuthorizedForExecutiveOnly(principal) {
  const scopes = principal?.scopes ?? [];
  const clientId = String(principal?.clientId ?? '');
  if (!scopes.includes('ontology:write')) return false;
  if (/^pa-/i.test(clientId)) return false;
  return true;
}

function shallowChanged(existingProps, patch) {
  return Object.entries(patch).some(([k, v]) => JSON.stringify(existingProps[k]) !== JSON.stringify(v));
}

// ---------------------------------------------------------------------------
// Core Delivery Actions & Guards (0.1.0 backward-compatible + 0.3.0 upgrades)
// ---------------------------------------------------------------------------

function registerProject(input, context) {
  const { clientOrganization, originOpportunity, businessOwnerOrg, primaryOwnerPerson, ...fields } = input;
  const project = ref('Project', fields.id);
  const properties = withCreateTimestamps({
    commissioner: fields.businessOwner,
    executor: 'ManDoNothing',
    dataScope: 'company_internal',
    ipReusePolicy: 'undetermined',
    commercialStage: 'uncontracted',
    deliveryStage: 'in_progress',
    deploymentStage: 'not_applicable',
    acceptanceStage: 'not_started',
    billingStage: 'not_applicable',
    ...fields,
  });
  return context.edit(project, async graph => {
    if (clientOrganization) await graph.read(clientOrganization);
    if (originOpportunity) await graph.read(originOpportunity);
    if (businessOwnerOrg) await graph.read(businessOwnerOrg);
    if (primaryOwnerPerson) await graph.read(primaryOwnerPerson);
    await graph.create(project, properties);
    if (clientOrganization) await link(graph, 'ProjectOrganization', project, clientOrganization);
    if (originOpportunity) await link(graph, 'ProjectOpportunity', project, originOpportunity);
    if (businessOwnerOrg) await link(graph, 'ProjectBusinessOwnerOrg', project, businessOwnerOrg);
    if (primaryOwnerPerson) await link(graph, 'ProjectPrimaryOwnerPerson', project, primaryOwnerPerson);
  });
}

function updateProjectDimensions({
  project,
  expectedRevision,
  clientOrganization,
  originOpportunity,
  businessOwnerOrg,
  primaryOwnerPerson,
  ...updates
}, context) {
  const patch = compact(updates);
  return context.edit(project, async graph => {
    await graph.edit(project, expectedRevision, withUpdatedAt(patch));
    await replaceSingleLink(graph, 'ProjectOrganization', 'clientOrganization', project, clientOrganization);
    await replaceSingleLink(graph, 'ProjectOpportunity', 'originOpportunity', project, originOpportunity);
    await replaceSingleLink(graph, 'ProjectBusinessOwnerOrg', 'businessOwnerOrg', project, businessOwnerOrg);
    await replaceSingleLink(graph, 'ProjectPrimaryOwnerPerson', 'primaryOwnerPerson', project, primaryOwnerPerson);
  });
}

function recordCommitment({ project, criterion, scopeEvidence, ownerPerson, ...fields }, context) {
  const commitment = ref('Commitment', fields.id);
  const standard = ref('AcceptanceCriterion', fields.id);
  return context.edit(commitment, async graph => {
    if (ownerPerson) await graph.read(ownerPerson);
    await graph.create(commitment, withCreateTimestamps({ ...fields, state: 'open' }));
    await graph.create(standard, { id: standard.id, name: '约定验收标准', requirement: criterion });
    const source = await addEvidence(graph, 'scope:' + fields.id, '范围确认来源', 'confirmed_scope', scopeEvidence);
    await link(graph, 'CommitmentProject', commitment, project);
    await link(graph, 'CriterionCommitment', standard, commitment);
    await link(graph, 'CommitmentScopeEvidence', commitment, source);
    if (ownerPerson) await link(graph, 'CommitmentOwnerPerson', commitment, ownerPerson);
  });
}

async function canAddAcceptanceCriterion({ commitment }, { objects }) {
  const { properties } = await objects.read(commitment);
  return properties.state !== 'fulfilled';
}

function addAcceptanceCriterion({ commitment, id, name, requirement }, context) {
  const criterion = ref('AcceptanceCriterion', id);
  return context.edit(criterion, async graph => {
    await graph.create(criterion, { id, name, requirement });
    await link(graph, 'CriterionCommitment', criterion, commitment);
  });
}

async function canUpdateCommitmentMetadata({ commitment }, { objects }) {
  const { properties } = await objects.read(commitment);
  return properties.state !== 'fulfilled';
}

function updateCommitmentMetadata({ commitment, expectedRevision, ownerPerson, ...updates }, context) {
  const patch = compact(updates);
  return context.edit(commitment, async graph => {
    await graph.edit(commitment, expectedRevision, withUpdatedAt(patch));
    await replaceSingleLink(graph, 'CommitmentOwnerPerson', 'ownerPerson', commitment, ownerPerson);
  });
}

const deliveryId = (commitment, version) => commitment.id + ':' + version;

async function canSubmitDeliverable({ commitment }, { objects }) {
  const { properties } = await objects.read(commitment);
  return ['open', 'needs_changes'].includes(properties.state);
}

function submitDeliverable({ commitment, expectedRevision, version, name, artifactRef, verification }, context) {
  const delivery = ref('DeliverableVersion', deliveryId(commitment, version));
  return context.edit(delivery, async graph => {
    await graph.edit(commitment, expectedRevision, withUpdatedAt({ state: 'in_review' }));
    await graph.create(delivery, { id: delivery.id, name, artifactRef, version, submittedAgainstRevision: expectedRevision });
    const source = await addEvidence(graph, 'verification:' + delivery.id, '版本内部验证', 'internal_verification', verification);
    await link(graph, 'DeliveryCommitment', delivery, commitment);
    await link(graph, 'DeliveryVerification', delivery, source);
    await replaceSingleLink(graph, 'CommitmentCurrentDelivery', 'currentDelivery', commitment, delivery);
  });
}

async function canRecordAcceptance({ commitment, delivery, decisionEvidence, criterion }, { objects }) {
  const { properties } = await objects.read(commitment);
  if (properties.state !== 'in_review') return false;
  const [currentDelivery] = await objects.follow(commitment, 'currentDelivery');
  if (!currentDelivery || currentDelivery.ref.id !== delivery.id) return false;
  if (criterion) {
    const criterionObj = await readIfExists(objects, criterion);
    if (!criterionObj) return false;
    const [linkedCommitment] = await objects.follow(criterion, 'commitment');
    if (!linkedCommitment || linkedCommitment.ref.id !== commitment.id) return false;
  }
  const [verification] = await objects.follow(delivery, 'verification');
  return Boolean(verification && (
    decisionEvidence.sourceRef !== verification.properties.sourceRef ||
    decisionEvidence.sourceVersion !== verification.properties.sourceVersion
  ));
}

function recordAcceptance({
  commitment,
  expectedRevision,
  delivery,
  result,
  reviewer,
  authorityBasis,
  decisionEvidence,
  criterion,
  reviewerPerson,
}, context) {
  const review = ref('AcceptanceReview', delivery.id);
  return context.edit(review, async graph => {
    if (reviewerPerson) await graph.read(reviewerPerson);
    let targetCriterionRef = criterion;
    if (!targetCriterionRef) {
      const criteria = await graph.follow(commitment, 'criteria');
      if (!criteria.length) throw new Error('找不到承诺的验收标准');
      targetCriterionRef = criteria[0].ref;
    } else {
      await graph.read(targetCriterionRef);
    }
    await graph.edit(commitment, expectedRevision, withUpdatedAt({
      state: result === 'accepted' ? 'fulfilled' : 'needs_changes',
    }));
    await graph.create(review, {
      id: review.id,
      name: '交付验收结论',
      result,
      reviewer,
      authorityBasis,
      recordedBy: context.principal.owner,
    });
    const source = await addEvidence(graph, 'decision:' + delivery.id, '验收记录来源', 'acceptance_decision', decisionEvidence);
    await link(graph, 'ReviewDelivery', review, delivery);
    await link(graph, 'ReviewCriterion', review, targetCriterionRef);
    await link(graph, 'ReviewEvidence', review, source);
    if (reviewerPerson) await link(graph, 'ReviewReviewerPerson', review, reviewerPerson);
  });
}

// ---------------------------------------------------------------------------
// CRM Master Entities: Human-Owned Actions vs Sync-Safe Pipeline Actions
// ---------------------------------------------------------------------------

function registerOrganization(input, context) {
  const organization = ref('Organization', input.id);
  const aliases = input.aliases ? dedupeStrings(input.aliases) : undefined;
  return context.edit(organization, graph =>
    graph.create(organization, withCreateTimestamps({ ...input, ...(aliases ? { aliases } : {}) })),
  );
}

async function canUpdateOrganizationProfile({ organization }, { objects }) {
  const { properties } = await objects.read(organization);
  return !['superseded', 'revoked'].includes(properties.confirmationState);
}

function updateOrganizationProfile({ organization, expectedRevision, aliases, ...updates }, context) {
  const patch = compact({
    ...updates,
    ...(aliases ? { aliases: dedupeStrings(aliases) } : {}),
  });
  return context.edit(organization, async graph => {
    await graph.edit(organization, expectedRevision, withUpdatedAt(patch));
  });
}

async function canSyncOrganizationFromSource({ id }, { objects }) {
  const existing = await readIfExists(objects, ref('Organization', id));
  if (!existing) return true;
  return !['superseded', 'revoked'].includes(existing.properties.confirmationState);
}

function syncOrganizationFromSource({
  id,
  expectedRevision,
  aliases,
  confirmationState,
  ...fields
}, context) {
  const organization = ref('Organization', id);
  return context.edit(organization, async graph => {
    const existing = await readIfExists(graph, organization);
    if (!existing) {
      await graph.create(organization, withCreateTimestamps({
        id,
        ...fields,
        ...(aliases ? { aliases: dedupeStrings(aliases) } : {}),
        confirmationState: confirmationState ?? 'provisional',
      }));
      return;
    }
    // Strictly preserve human-owned legalName, immutable recordedAt, and confirmed confirmationState
    const mergedAliases = aliases
      ? dedupeStrings([...(existing.properties.aliases ?? []), ...aliases])
      : undefined;
    let nextConfirmationState;
    if (existing.properties.confirmationState === 'confirmed') {
      nextConfirmationState = undefined;
    } else if (confirmationState && !(existing.properties.confirmationState === 'provisional' && confirmationState === 'unconfirmed')) {
      nextConfirmationState = confirmationState;
    }
    const patch = compact({
      ...fields,
      ...(mergedAliases ? { aliases: mergedAliases } : {}),
      ...(nextConfirmationState ? { confirmationState: nextConfirmationState } : {}),
    });
    if (expectedRevision === undefined && !shallowChanged(existing.properties, patch)) return;
    await graph.edit(organization, expectedRevision ?? existing.revision, withUpdatedAt(patch));
  });
}

async function canMergeOrganizations({ sourceOrganization, targetOrganization, decision }, { objects }) {
  if (sourceOrganization.id === targetOrganization.id) return false;
  const src = await objects.read(sourceOrganization);
  const dst = await objects.read(targetOrganization);
  const dec = await objects.read(decision);
  if (['superseded', 'revoked'].includes(src.properties.confirmationState)) return false;
  if (['superseded', 'revoked'].includes(dst.properties.confirmationState)) return false;
  return dec.properties.status === 'decided';
}

function mergeOrganizations({
  sourceOrganization,
  sourceExpectedRevision,
  targetOrganization,
  targetExpectedRevision,
  decision,
  targetOrgRole,
  notes,
}, context) {
  return context.edit(targetOrganization, async graph => {
    const src = await graph.read(sourceOrganization);
    const dst = await graph.read(targetOrganization);
    const combinedAliases = dedupeStrings([
      ...(dst.properties.aliases ?? []),
      ...(src.properties.aliases ?? []),
      ...(src.properties.name !== dst.properties.name ? [src.properties.name] : []),
    ]);
    let resolvedRole = targetOrgRole;
    if (!resolvedRole && src.properties.orgRole !== dst.properties.orgRole) {
      const roles = new Set([src.properties.orgRole, dst.properties.orgRole]);
      if ((roles.has('partner') || roles.has('vendor')) && (roles.has('client') || roles.has('prospect'))) {
        resolvedRole = 'mixed';
      }
    }
    const targetPatch = compact({
      aliases: combinedAliases,
      orgRole: resolvedRole,
      partnerType: dst.properties.partnerType ?? src.properties.partnerType,
      partnerStatus: dst.properties.partnerStatus ?? src.properties.partnerStatus,
      cooperationMode: dst.properties.cooperationMode ?? src.properties.cooperationMode,
      notes: notes ?? dst.properties.notes,
    });
    await graph.edit(sourceOrganization, sourceExpectedRevision, withUpdatedAt({
      confirmationState: 'superseded',
    }));
    await graph.edit(targetOrganization, targetExpectedRevision, withUpdatedAt(targetPatch));
    await replaceSingleLink(graph, 'OrganizationMergedInto', 'mergedInto', sourceOrganization, targetOrganization);
    await replaceSingleLink(graph, 'OrganizationMergeDecision', 'mergeDecision', sourceOrganization, decision);
  });
}

function registerPerson({ organization, organizations, ...fields }, context) {
  const person = ref('Person', fields.id);
  const orgRefs = dedupeRefs([organization, ...(organizations ?? [])]);
  return context.edit(person, async graph => {
    for (const orgRef of orgRefs) await graph.read(orgRef);
    await graph.create(person, withCreateTimestamps(fields));
    for (const orgRef of orgRefs) await link(graph, 'PersonOrganization', person, orgRef);
  });
}

async function canUpdatePersonProfile({ person }, { objects }) {
  const { properties } = await objects.read(person);
  return !['superseded', 'revoked'].includes(properties.confirmationState);
}

function updatePersonProfile({
  person,
  expectedRevision,
  addOrganizations,
  removeOrganizations,
  ...updates
}, context) {
  const patch = compact(updates);
  return context.edit(person, async graph => {
    await graph.edit(person, expectedRevision, withUpdatedAt(patch));
    if (addOrganizations?.length) {
      await ensureManyLinks(graph, 'PersonOrganization', 'organizations', person, addOrganizations);
    }
    if (removeOrganizations?.length) {
      for (const orgRef of dedupeRefs(removeOrganizations)) {
        await graph.unlink({ type: 'PersonOrganization', from: person, to: orgRef });
      }
    }
  });
}

async function canSyncPersonFromSource({ id, organization, organizations }, { objects }) {
  const existing = await readIfExists(objects, ref('Person', id));
  if (existing && ['superseded', 'revoked'].includes(existing.properties.confirmationState)) return false;
  const orgRefs = dedupeRefs([organization, ...(organizations ?? [])]);
  for (const orgRef of orgRefs) {
    if (!(await readIfExists(objects, orgRef))) return false;
  }
  return true;
}

function syncPersonFromSource({
  id,
  expectedRevision,
  organization,
  organizations,
  confirmationState,
  ...fields
}, context) {
  const person = ref('Person', id);
  const orgRefs = dedupeRefs([organization, ...(organizations ?? [])]);
  return context.edit(person, async graph => {
    const existing = await readIfExists(graph, person);
    if (!existing) {
      for (const orgRef of orgRefs) await graph.read(orgRef);
      await graph.create(person, withCreateTimestamps({
        id,
        ...fields,
        confirmationState: confirmationState ?? 'provisional',
      }));
      for (const orgRef of orgRefs) await link(graph, 'PersonOrganization', person, orgRef);
      return;
    }
    let nextConfirmationState;
    if (existing.properties.confirmationState === 'confirmed') {
      nextConfirmationState = undefined;
    } else if (confirmationState && !(existing.properties.confirmationState === 'provisional' && confirmationState === 'unconfirmed')) {
      nextConfirmationState = confirmationState;
    }
    const patch = compact({
      ...fields,
      ...(nextConfirmationState ? { confirmationState: nextConfirmationState } : {}),
    });
    if (expectedRevision !== undefined || shallowChanged(existing.properties, patch)) {
      await graph.edit(person, expectedRevision ?? existing.revision, withUpdatedAt(patch));
    }
    if (orgRefs.length) {
      await ensureManyLinks(graph, 'PersonOrganization', 'organizations', person, orgRefs);
    }
  });
}

function recordOpportunity({ organization, primaryContact, ownerPerson, ...fields }, context) {
  const opportunity = ref('Opportunity', fields.id);
  return context.edit(opportunity, async graph => {
    if (organization) await graph.read(organization);
    if (primaryContact) await graph.read(primaryContact);
    if (ownerPerson) await graph.read(ownerPerson);
    await graph.create(opportunity, withCreateTimestamps(fields));
    if (organization) await link(graph, 'OpportunityOrganization', opportunity, organization);
    if (primaryContact) await link(graph, 'OpportunityPrimaryContact', opportunity, primaryContact);
    if (ownerPerson) await link(graph, 'OpportunityOwnerPerson', opportunity, ownerPerson);
  });
}

async function canAdvanceOpportunityStage({ opportunity, stage }, { objects }) {
  const { properties } = await objects.read(opportunity);
  if (['won', 'lost'].includes(properties.stage)) return false;
  return properties.stage !== stage;
}

function advanceOpportunityStage({ opportunity, expectedRevision, ...updates }, context) {
  return context.edit(opportunity, async graph => {
    await graph.edit(opportunity, expectedRevision, withUpdatedAt(updates));
  });
}

async function canUpdateOpportunityDetails({ opportunity }, { objects }) {
  const { properties } = await objects.read(opportunity);
  return !['won', 'lost'].includes(properties.stage);
}

function updateOpportunityDetails({
  opportunity,
  expectedRevision,
  organization,
  primaryContact,
  ownerPerson,
  ...updates
}, context) {
  return context.edit(opportunity, async graph => {
    await graph.edit(opportunity, expectedRevision, withUpdatedAt(updates));
    await replaceSingleLink(graph, 'OpportunityOrganization', 'organization', opportunity, organization);
    await replaceSingleLink(graph, 'OpportunityPrimaryContact', 'primaryContact', opportunity, primaryContact);
    await replaceSingleLink(graph, 'OpportunityOwnerPerson', 'ownerPerson', opportunity, ownerPerson);
  });
}

async function canSyncOpportunityFromSource({ id, stage }, { objects }) {
  const existing = await readIfExists(objects, ref('Opportunity', id));
  if (!existing) return true;
  if (['superseded', 'revoked'].includes(existing.properties.confirmationState)) return false;
  if (['won', 'lost'].includes(existing.properties.stage) && existing.properties.stage !== stage) return false;
  return true;
}

function syncOpportunityFromSource({
  id,
  expectedRevision,
  organization,
  primaryContact,
  ownerPerson,
  confirmationState,
  ...fields
}, context) {
  const opportunity = ref('Opportunity', id);
  return context.edit(opportunity, async graph => {
    const existing = await readIfExists(graph, opportunity);
    if (!existing) {
      if (organization) await graph.read(organization);
      if (primaryContact) await graph.read(primaryContact);
      if (ownerPerson) await graph.read(ownerPerson);
      await graph.create(opportunity, withCreateTimestamps({
        id,
        ...fields,
        confirmationState: confirmationState ?? 'provisional',
      }));
      if (organization) await link(graph, 'OpportunityOrganization', opportunity, organization);
      if (primaryContact) await link(graph, 'OpportunityPrimaryContact', opportunity, primaryContact);
      if (ownerPerson) await link(graph, 'OpportunityOwnerPerson', opportunity, ownerPerson);
      return;
    }
    let nextConfirmationState;
    if (existing.properties.confirmationState === 'confirmed') {
      nextConfirmationState = undefined;
    } else if (confirmationState && !(existing.properties.confirmationState === 'provisional' && confirmationState === 'unconfirmed')) {
      nextConfirmationState = confirmationState;
    }
    const patch = compact({
      ...fields,
      ...(nextConfirmationState ? { confirmationState: nextConfirmationState } : {}),
    });
    if (expectedRevision !== undefined || shallowChanged(existing.properties, patch)) {
      await graph.edit(opportunity, expectedRevision ?? existing.revision, withUpdatedAt(patch));
    }
    await replaceSingleLink(graph, 'OpportunityOrganization', 'organization', opportunity, organization);
    await replaceSingleLink(graph, 'OpportunityPrimaryContact', 'primaryContact', opportunity, primaryContact);
    await replaceSingleLink(graph, 'OpportunityOwnerPerson', 'ownerPerson', opportunity, ownerPerson);
  });
}

function recordEvidence({ organization, opportunity, ...fields }, context) {
  const ev = ref('Evidence', fields.id);
  return context.edit(ev, async graph => {
    if (organization) await graph.read(organization);
    if (opportunity) await graph.read(opportunity);
    await graph.create(ev, withCreateTimestamps(fields));
    if (organization) await link(graph, 'EvidenceOrganization', ev, organization);
    if (opportunity) await link(graph, 'EvidenceOpportunity', ev, opportunity);
  });
}

// ---------------------------------------------------------------------------
// Execution, Blockable Dependency & Decision Actions
// ---------------------------------------------------------------------------

function recordWorkItem({ project, commitment, ownerPerson, status = 'todo', ...fields }, context) {
  const workItem = ref('WorkItem', fields.id);
  return context.edit(workItem, async graph => {
    if (commitment) await graph.read(commitment);
    if (ownerPerson) await graph.read(ownerPerson);
    await graph.create(workItem, withCreateTimestamps({ ...fields, status }));
    await link(graph, 'WorkItemProject', workItem, project);
    if (commitment) await link(graph, 'WorkItemCommitment', workItem, commitment);
    if (ownerPerson) await link(graph, 'WorkItemOwnerPerson', workItem, ownerPerson);
  });
}

function updateWorkItemStatus({ workItem, expectedRevision, ownerPerson, ...updates }, context) {
  return context.edit(workItem, async graph => {
    await graph.edit(workItem, expectedRevision, withUpdatedAt(updates));
    await replaceSingleLink(graph, 'WorkItemOwnerPerson', 'ownerPerson', workItem, ownerPerson);
  });
}

const BLOCKABLE_LINK_BY_TYPE = {
  Commitment: 'DependencyBlockedCommitment',
  WorkItem: 'DependencyBlockedWorkItem',
  Project: 'DependencyBlockedProject',
  CommercialMilestone: 'DependencyBlockedMilestone',
};

async function canRecordDependency({
  blockedTarget,
  project,
  blockedCommitment,
  blockedWorkItem,
  blockedProject,
  blockedMilestone,
  blockerOwnerPerson,
}, { objects }) {
  if (!BLOCKABLE_LINK_BY_TYPE[blockedTarget.type]) return false;
  if (blockedTarget.type === 'Commitment' && blockedCommitment && blockedCommitment.id !== blockedTarget.id) return false;
  if (blockedTarget.type === 'WorkItem' && blockedWorkItem && blockedWorkItem.id !== blockedTarget.id) return false;
  if (blockedTarget.type === 'Project' && blockedProject && blockedProject.id !== blockedTarget.id) return false;
  if (blockedTarget.type === 'CommercialMilestone' && blockedMilestone && blockedMilestone.id !== blockedTarget.id) return false;
  const optionalRefs = [project, blockedCommitment, blockedWorkItem, blockedProject, blockedMilestone, blockerOwnerPerson].filter(Boolean);
  for (const r of optionalRefs) {
    if (!(await readIfExists(objects, r))) return false;
  }
  return true;
}

function recordDependency({
  blockedTarget,
  project,
  blockedCommitment,
  blockedWorkItem,
  blockedProject,
  blockedMilestone,
  blockerOwnerPerson,
  ...fields
}, context) {
  const dependency = ref('Dependency', fields.id);
  const targetsByType = new Map([[blockedTarget.type, blockedTarget]]);
  if (blockedCommitment) targetsByType.set('Commitment', blockedCommitment);
  if (blockedWorkItem) targetsByType.set('WorkItem', blockedWorkItem);
  if (blockedProject) targetsByType.set('Project', blockedProject);
  if (blockedMilestone) targetsByType.set('CommercialMilestone', blockedMilestone);

  return context.edit(dependency, async graph => {
    if (project) await graph.read(project);
    if (blockerOwnerPerson) await graph.read(blockerOwnerPerson);
    for (const target of targetsByType.values()) await graph.read(target);
    await graph.create(dependency, withCreateTimestamps({ ...fields, status: 'active' }));
    if (project) await link(graph, 'DependencyProject', dependency, project);
    if (blockerOwnerPerson) await link(graph, 'DependencyBlockerOwnerPerson', dependency, blockerOwnerPerson);
    for (const [targetType, targetRef] of targetsByType.entries()) {
      await link(graph, BLOCKABLE_LINK_BY_TYPE[targetType], dependency, targetRef);
    }
  });
}

async function canResolveDependency({ dependency }, { objects }) {
  const { properties } = await objects.read(dependency);
  return properties.status === 'active';
}

function resolveDependency({ dependency, expectedRevision, status, resolutionNote }, context) {
  return context.edit(dependency, async graph => {
    await graph.edit(dependency, expectedRevision, withUpdatedAt({
      status,
      resolvedAt: nowIso(),
      resolutionNote,
    }));
  });
}

function recordDecision({ project, deciderPerson, ...fields }, context) {
  const decision = ref('Decision', fields.id);
  return context.edit(decision, async graph => {
    if (project) await graph.read(project);
    if (deciderPerson) await graph.read(deciderPerson);
    await graph.create(decision, withCreateTimestamps({ ...fields, status: 'pending' }));
    if (project) await link(graph, 'DecisionProject', decision, project);
    if (deciderPerson) await link(graph, 'DecisionDeciderPerson', decision, deciderPerson);
  });
}

async function canResolveDecision({
  decision,
  status,
  decisionOutcome,
  rationale,
  supersededBy,
  supersededReason,
}, { objects }) {
  const { properties } = await objects.read(decision);
  if (status === 'decided') {
    return properties.status === 'pending' && Boolean(decisionOutcome && rationale);
  }
  if (status === 'superseded') {
    if (properties.status !== 'pending' && properties.status !== 'decided') return false;
    if (!supersededBy || supersededBy.type !== 'Decision' || supersededBy.id === decision.id) return false;
    if (!(supersededReason || rationale)) return false;
    const replacement = await readIfExists(objects, supersededBy);
    return Boolean(replacement);
  }
  return false;
}

function resolveDecision({
  decision,
  expectedRevision,
  status,
  decisionOutcome,
  rationale,
  supersededBy,
  supersededReason,
  basisEvidence,
}, context) {
  return context.edit(decision, async graph => {
    const ts = nowIso();
    if (status === 'decided') {
      await graph.edit(decision, expectedRevision, compact({
        status: 'decided',
        decisionOutcome,
        rationale,
        decidedAt: ts,
        decidedBy: context.principal.owner,
        updatedAt: ts,
      }));
      if (basisEvidence) {
        const evidenceId = 'decision-basis:' + decision.id + ':' + expectedRevision;
        const source = await addEvidence(graph, evidenceId, '决定依据来源', 'confirmed_scope', basisEvidence);
        await replaceSingleLink(graph, 'DecisionEvidence', 'basisEvidence', decision, source);
      }
      return;
    }

    // status === 'superseded': NEVER overwrite original decisionOutcome / rationale / decidedAt / decidedBy!
    await graph.edit(decision, expectedRevision, compact({
      status: 'superseded',
      supersededAt: ts,
      supersededByActor: context.principal.owner,
      supersededReason: supersededReason ?? rationale,
      updatedAt: ts,
    }));
    await replaceSingleLink(graph, 'DecisionSupersedes', 'supersededBy', decision, supersededBy);
    if (basisEvidence) {
      const [existingEvidence] = await graph.follow(decision, 'basisEvidence');
      if (!existingEvidence) {
        const evidenceId = 'decision-basis:' + decision.id + ':' + expectedRevision;
        const source = await addEvidence(graph, evidenceId, '决定依据来源', 'confirmed_scope', basisEvidence);
        await link(graph, 'DecisionEvidence', decision, source);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Assets, Federated Project Summaries & Commercial Milestones
// ---------------------------------------------------------------------------

function registerAsset({ project, ownerOrg, maintainerPerson, ...fields }, context) {
  const asset = ref('Asset', fields.id);
  return context.edit(asset, async graph => {
    if (project) await graph.read(project);
    if (ownerOrg) await graph.read(ownerOrg);
    if (maintainerPerson) await graph.read(maintainerPerson);
    await graph.create(asset, withCreateTimestamps(fields));
    if (project) await link(graph, 'AssetProject', asset, project);
    if (ownerOrg) await link(graph, 'AssetOwnerOrg', asset, ownerOrg);
    if (maintainerPerson) await link(graph, 'AssetMaintainerPerson', asset, maintainerPerson);
  });
}

function updateAsset({ asset, expectedRevision, project, ownerOrg, maintainerPerson, ...updates }, context) {
  return context.edit(asset, async graph => {
    await graph.edit(asset, expectedRevision, withUpdatedAt(updates));
    await replaceSingleLink(graph, 'AssetProject', 'project', asset, project);
    await replaceSingleLink(graph, 'AssetOwnerOrg', 'ownerOrg', asset, ownerOrg);
    await replaceSingleLink(graph, 'AssetMaintainerPerson', 'maintainerPerson', asset, maintainerPerson);
  });
}

function summaryContentMatches(existing, existingProjectId, input) {
  const p = existing.properties;
  return (
    existingProjectId === input.project.id &&
    p.name === input.name &&
    (p.summaryKind ?? null) === (input.summaryKind ?? null) &&
    (p.summaryText ?? null) === (input.summaryText ?? null) &&
    p.occurredAt === input.occurredAt &&
    (p.expiresAt ?? null) === (input.expiresAt ?? null) &&
    p.disclosureLevel === input.disclosureLevel &&
    p.evidenceRef === input.evidenceRef
  );
}

async function canPublishProjectSummary(input, { objects }) {
  if (input.expiresAt && !(Date.parse(input.expiresAt) > Date.parse(input.occurredAt))) {
    return false;
  }
  if (input.supersedes && !(await readIfExists(objects, input.supersedes))) {
    return false;
  }
  if (input.evidence && !(await readIfExists(objects, input.evidence))) {
    return false;
  }
  const existing = await objects.queryAll({
    type: 'ProjectSummary',
    where: {
      sourceInstallation: input.sourceInstallation,
      sourceOntology: input.sourceOntology,
      sourceObjectId: input.sourceObjectId,
      summaryVersion: input.summaryVersion,
    },
  });
  if (existing.length === 0) return true;
  const [existingProj] = await objects.follow(existing[0].ref, 'project');
  return summaryContentMatches(existing[0], existingProj?.ref.id ?? null, input);
}

async function publishProjectSummary(input, context) {
  const { id, project, supersedes, evidence, confirmationState, ...fields } = input;
  const existingList = await context.objects.queryAll({
    type: 'ProjectSummary',
    where: {
      sourceInstallation: fields.sourceInstallation,
      sourceOntology: fields.sourceOntology,
      sourceObjectId: fields.sourceObjectId,
      summaryVersion: fields.summaryVersion,
    },
  });
  if (existingList.length > 0) {
    // Same 4-tuple + identical content (verified by CanPublishProjectSummary) -> idempotent return
    return context.edit(existingList[0].ref, async () => {});
  }

  const keyStr = summaryKey(fields);
  const summaryId = id ?? deterministicSummaryId(keyStr);
  const summary = ref('ProjectSummary', summaryId);
  return context.edit(summary, async graph => {
    await graph.read(project);
    if (supersedes) {
      const prior = await graph.read(supersedes);
      if (prior.properties.status === 'active') {
        await graph.edit(prior.ref, prior.revision, withUpdatedAt({ status: 'stale' }));
      }
    }
    const ts = nowIso();
    await graph.create(summary, compact({
      id: summaryId,
      ...fields,
      status: 'active',
      recordedAt: ts,
      updatedAt: ts,
      confirmationState: confirmationState ?? 'confirmed',
    }));
    await link(graph, 'ProjectSummaryProject', summary, project);
    if (supersedes) await link(graph, 'SummarySupersedes', summary, supersedes);
    if (evidence) {
      await graph.read(evidence);
      await link(graph, 'ProjectSummaryEvidence', summary, evidence);
    } else {
      const autoEv = await addEvidence(graph, 'summary-source:' + summaryId, '项目摘要来源证据', 'project_summary_source', {
        sourceRef: fields.evidenceRef,
        sourceVersion: fields.summaryVersion,
        occurredAt: fields.occurredAt,
        sourceSystem: fields.sourceInstallation,
        sourceId: fields.sourceObjectId,
        confirmationState: confirmationState ?? 'confirmed',
      });
      await link(graph, 'ProjectSummaryEvidence', summary, autoEv);
    }
  });
}

async function canMarkProjectSummaryStale({ summary }, { objects }) {
  const { properties } = await objects.read(summary);
  return properties.status === 'active';
}

function markProjectSummaryStale({ summary, expectedRevision }, context) {
  return context.edit(summary, async graph => {
    await graph.edit(summary, expectedRevision, withUpdatedAt({ status: 'stale' }));
  });
}

async function canRevokeProjectSummary({ summary }, { objects }) {
  const { properties } = await objects.read(summary);
  return properties.status !== 'revoked';
}

function revokeProjectSummary({ summary, expectedRevision, revocationReason }, context) {
  return context.edit(summary, async graph => {
    await graph.edit(summary, expectedRevision, withUpdatedAt({
      status: 'revoked',
      revocationReason,
    }));
  });
}

function recordCommercialMilestone({ project, commitment, requiresAcceptedCommitment, ...fields }, context) {
  const milestone = ref('CommercialMilestone', fields.id);
  const needsAcceptance = requiresAcceptedCommitment ?? Boolean(commitment);
  return context.edit(milestone, async graph => {
    if (commitment) await graph.read(commitment);
    await graph.create(milestone, withCreateTimestamps({
      ...fields,
      status: 'scheduled',
      requiresAcceptedCommitment: needsAcceptance,
    }));
    await link(graph, 'CommercialMilestoneProject', milestone, project);
    if (commitment) await link(graph, 'CommercialMilestoneCommitment', milestone, commitment);
  });
}

const MILESTONE_LEGAL_TRANSITIONS = new Map([
  ['scheduled', new Set(['trigger_met', 'disputed', 'waived'])],
  ['trigger_met', new Set(['invoiced', 'disputed', 'waived'])],
  ['invoiced', new Set(['paid', 'disputed', 'waived'])],
  ['disputed', new Set(['trigger_met', 'invoiced', 'paid', 'waived'])],
  ['paid', new Set()],
  ['waived', new Set()],
]);

async function canAdvanceCommercialMilestone({
  milestone,
  status,
  invoiceRef,
  paymentEvidenceRef,
  paymentReceipt,
}, { objects }) {
  const { properties } = await objects.read(milestone);
  if (!MILESTONE_LEGAL_TRANSITIONS.get(properties.status)?.has(status)) return false;
  if (status === 'invoiced' && !invoiceRef && !properties.invoiceRef) return false;
  if (status === 'paid' && !paymentReceipt && !paymentEvidenceRef && !properties.paymentEvidenceRef) return false;
  if (['trigger_met', 'invoiced', 'paid'].includes(status) && properties.requiresAcceptedCommitment) {
    const [commitment] = await objects.follow(milestone, 'commitment');
    if (!commitment || commitment.properties.state !== 'fulfilled') return false;
    const [delivery] = await objects.follow(commitment.ref, 'currentDelivery');
    if (!delivery) return false;
    const [review] = await objects.follow(delivery.ref, 'review');
    if (!review || review.properties.result !== 'accepted') return false;
  }
  return true;
}

function advanceCommercialMilestone({
  milestone,
  expectedRevision,
  status,
  invoiceRef,
  paymentEvidenceRef,
  paymentReceipt,
}, context) {
  return context.edit(milestone, async graph => {
    await graph.edit(milestone, expectedRevision, withUpdatedAt({
      status,
      invoiceRef,
      paymentEvidenceRef: paymentEvidenceRef ?? paymentReceipt?.sourceRef,
    }));
    if (paymentReceipt) {
      const receipt = await addEvidence(
        graph,
        'billing-receipt:' + milestone.id + ':' + expectedRevision,
        '商业节点收款凭证',
        'billing_receipt',
        paymentReceipt,
      );
      await replaceSingleLink(graph, 'CommercialMilestoneReceipt', 'paymentReceipt', milestone, receipt);
    }
  });
}

// ---------------------------------------------------------------------------
// Backing Data Source Readers & Projections
// ---------------------------------------------------------------------------

function makeCrmSnapshotReader() {
  return async ({ items = [] } = {}) => ({
    sourceSystem: 'operation_forge_crm',
    items,
  });
}

function makeCrmSourceProjection(objectType, allowedFields) {
  const allowed = new Set(allowedFields);
  return {
    async assertCurrent() {},
    async apply(graph, name, _input, result) {
      const rows = Array.isArray(result?.items) ? result.items : [];
      const batch = [];
      for (const row of rows) {
        if (!row || typeof row !== 'object' || typeof row.id !== 'string') continue;
        const filtered = Object.fromEntries(
          Object.entries(row).filter(([k, v]) => allowed.has(k) && v !== undefined),
        );
        batch.push({ ref: ref(objectType, row.id), properties: filtered });
      }
      if (batch.length) {
        await graph.ingestBatch(batch, name);
      }
      return {
        receipt: batch[0]?.ref ?? ref('Evidence', 'source-sync:' + name),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Read-Only Executive Dashboard Query Functions (batch-optimized, disclosure-aware)
// ---------------------------------------------------------------------------

async function listPendingDecisions({ projectId } = {}, { objects }) {
  const decisions = await objects.queryAll({ type: 'Decision', where: { status: 'pending' } });
  const [projectsByDec, decidersByDec] = await Promise.all([
    batchFollow(objects, decisions, 'project'),
    batchFollow(objects, decisions, 'deciderPerson'),
  ]);
  const items = [];
  for (const decision of decisions) {
    const project = projectsByDec.get(decision.ref.id)?.[0] ?? null;
    const deciderPerson = decidersByDec.get(decision.ref.id)?.[0] ?? null;
    const linkedProjectId = project?.ref.id ?? null;
    if (projectId && linkedProjectId !== projectId) continue;
    items.push({
      id: decision.ref.id,
      ref: decision.ref,
      name: decision.properties.name,
      question: decision.properties.question,
      decider: decision.properties.decider,
      deciderPersonRef: deciderPerson?.ref ?? null,
      affectedScope: decision.properties.affectedScope,
      status: decision.properties.status,
      dueAt: decision.properties.dueAt ?? null,
      projectId: linkedProjectId,
      projectRef: project?.ref ?? null,
      revision: decision.revision,
    });
  }
  items.sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.id.localeCompare(b.id));
  return { count: items.length, items };
}

async function listAttentionCommitments({ projectId, withinDays = 14, referenceTime } = {}, { objects }) {
  const refMs = Date.parse(referenceTime ?? nowIso());
  const horizonMs = refMs + withinDays * 24 * 60 * 60 * 1000;
  const [commitments, activeDeps] = await Promise.all([
    objects.queryAll({ type: 'Commitment' }),
    objects.queryAll({ type: 'Dependency', where: { status: 'active' } }),
  ]);
  const openCommitments = commitments.filter(c => c.properties.state !== 'fulfilled');

  const [blockedCommitmentsByDep, depOwnersByDep, projectsByComm, ownersByComm] = await Promise.all([
    batchFollow(objects, activeDeps, 'blockedCommitment'),
    batchFollow(objects, activeDeps, 'blockerOwnerPerson'),
    batchFollow(objects, openCommitments, 'project'),
    batchFollow(objects, openCommitments, 'ownerPerson'),
  ]);

  const blockersByCommitment = new Map();
  for (const dep of activeDeps) {
    const blockerOwnerPerson = depOwnersByDep.get(dep.ref.id)?.[0] ?? null;
    const summary = {
      id: dep.ref.id,
      ref: dep.ref,
      name: dep.properties.name,
      kind: dep.properties.kind,
      reason: dep.properties.reason,
      blockerOwner: dep.properties.blockerOwner ?? null,
      blockerOwnerPersonRef: blockerOwnerPerson?.ref ?? null,
    };
    const linkedCommitments = blockedCommitmentsByDep.get(dep.ref.id) ?? [];
    for (const target of linkedCommitments) {
      const list = blockersByCommitment.get(target.ref.id) ?? [];
      list.push(summary);
      blockersByCommitment.set(target.ref.id, list);
    }
  }

  const items = [];
  for (const commitment of openCommitments) {
    const project = projectsByComm.get(commitment.ref.id)?.[0] ?? null;
    const ownerPerson = ownersByComm.get(commitment.ref.id)?.[0] ?? null;
    const linkedProjectId = project?.ref.id ?? null;
    if (projectId && linkedProjectId !== projectId) continue;
    const activeBlockers = blockersByCommitment.get(commitment.ref.id) ?? [];
    const dueAt = commitment.properties.dueAt ?? null;
    const isBlocked = activeBlockers.length > 0;
    const isDueSoon = Boolean(dueAt && Date.parse(dueAt) <= horizonMs);
    items.push({
      id: commitment.ref.id,
      ref: commitment.ref,
      name: commitment.properties.name,
      projectId: linkedProjectId,
      projectRef: project?.ref ?? null,
      recipient: commitment.properties.recipient,
      primaryOwner: commitment.properties.primaryOwner,
      ownerPersonRef: ownerPerson?.ref ?? null,
      state: commitment.properties.state,
      dueCondition: commitment.properties.dueCondition,
      dueAt,
      isBlocked,
      isDueSoon,
      activeBlockers,
    });
  }

  items.sort((a, b) =>
    Number(b.isBlocked) - Number(a.isBlocked) ||
    Number(b.isDueSoon) - Number(a.isDueSoon) ||
    (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') ||
    a.id.localeCompare(b.id)
  );
  return {
    count: items.length,
    blockedCount: items.filter(item => item.isBlocked).length,
    dueSoonCount: items.filter(item => item.isDueSoon).length,
    items,
  };
}

async function listActiveOpportunities({ owner, stage } = {}, { objects }) {
  const allOpps = await objects.queryAll({ type: 'Opportunity', ...(stage ? { where: { stage } } : {}) });
  const filtered = allOpps.filter(opp => {
    if (!stage && ['won', 'lost'].includes(opp.properties.stage)) return false;
    if (owner && opp.properties.primaryOwner !== owner) return false;
    return true;
  });

  const [orgsByOpp, ownersByOpp, contactsByOpp] = await Promise.all([
    batchFollow(objects, filtered, 'organization'),
    batchFollow(objects, filtered, 'ownerPerson'),
    batchFollow(objects, filtered, 'primaryContact'),
  ]);

  const currencyTotals = new Map();
  const items = [];
  for (const opp of filtered) {
    const org = orgsByOpp.get(opp.ref.id)?.[0] ?? null;
    const ownerPerson = ownersByOpp.get(opp.ref.id)?.[0] ?? null;
    const primaryContact = contactsByOpp.get(opp.ref.id)?.[0] ?? null;
    const amount = opp.properties.amount ?? null;
    const currency = opp.properties.currency ?? null;
    if (typeof amount === 'number') {
      const bucket = currency ?? 'UNSPECIFIED';
      currencyTotals.set(bucket, (currencyTotals.get(bucket) ?? 0) + amount);
    }
    items.push({
      id: opp.ref.id,
      ref: opp.ref,
      name: opp.properties.name,
      stage: opp.properties.stage,
      primaryOwner: opp.properties.primaryOwner,
      ownerPersonRef: ownerPerson?.ref ?? null,
      organizationId: org?.ref.id ?? null,
      organizationRef: org?.ref ?? null,
      organizationName: org?.properties.name ?? null,
      primaryContactRef: primaryContact?.ref ?? null,
      opportunityType: opp.properties.opportunityType ?? null,
      amount,
      currency,
      pricingStatus: opp.properties.pricingStatus ?? null,
      winRate: opp.properties.winRate ?? null,
      nextAction: opp.properties.nextAction ?? null,
      nextActionDue: opp.properties.nextActionDue ?? null,
      sourceSystem: opp.properties.sourceSystem ?? null,
      sourceId: opp.properties.sourceId ?? null,
    });
  }
  items.sort((a, b) => (b.amount ?? -1) - (a.amount ?? -1) || a.id.localeCompare(b.id));
  const totalsByCurrency = [...currencyTotals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, totalAmount]) => ({ currency, totalAmount }));
  return { count: items.length, totalsByCurrency, items };
}

async function listPendingAcceptances({ projectId } = {}, { objects }) {
  const commitments = await objects.queryAll({ type: 'Commitment', where: { state: 'in_review' } });
  const [projectsByComm, deliveriesByComm] = await Promise.all([
    batchFollow(objects, commitments, 'project'),
    batchFollow(objects, commitments, 'currentDelivery'),
  ]);

  const candidates = [];
  const deliveries = [];
  for (const commitment of commitments) {
    const project = projectsByComm.get(commitment.ref.id)?.[0] ?? null;
    const linkedProjectId = project?.ref.id ?? null;
    if (projectId && linkedProjectId !== projectId) continue;
    const delivery = deliveriesByComm.get(commitment.ref.id)?.[0] ?? null;
    if (!delivery) continue;
    candidates.push({ commitment, project, delivery });
    deliveries.push(delivery);
  }

  const [reviewsByDelivery, verificationsByDelivery] = await Promise.all([
    batchFollow(objects, deliveries, 'review'),
    batchFollow(objects, deliveries, 'verification'),
  ]);

  const items = [];
  for (const { commitment, project, delivery } of candidates) {
    const review = reviewsByDelivery.get(delivery.ref.id)?.[0] ?? null;
    if (review) continue;
    const verification = verificationsByDelivery.get(delivery.ref.id)?.[0] ?? null;
    items.push({
      commitmentId: commitment.ref.id,
      commitmentRef: commitment.ref,
      commitmentName: commitment.properties.name,
      projectId: project?.ref.id ?? null,
      projectRef: project?.ref ?? null,
      recipient: commitment.properties.recipient,
      primaryOwner: commitment.properties.primaryOwner,
      deliveryId: delivery.ref.id,
      deliveryRef: delivery.ref,
      deliveryName: delivery.properties.name,
      version: delivery.properties.version,
      artifactRef: delivery.properties.artifactRef,
      verificationSourceRef: verification?.properties.sourceRef ?? null,
      verificationOccurredAt: verification?.properties.occurredAt ?? null,
    });
  }
  items.sort((a, b) => a.commitmentId.localeCompare(b.commitmentId));
  return { count: items.length, items };
}

async function listOwnedProductsAndAssets({ assetKind, reuseScope } = {}, { objects }) {
  const [projects, allAssets] = await Promise.all([
    objects.queryAll({ type: 'Project', where: { kind: 'owned_product' } }),
    objects.queryAll({ type: 'Asset' }),
  ]);

  const [
    projectsByAsset,
    ownerOrgsByAsset,
    maintainersByAsset,
    ownerOrgsByProject,
    ownerPersonsByProject,
  ] = await Promise.all([
    batchFollow(objects, allAssets, 'project'),
    batchFollow(objects, allAssets, 'ownerOrg'),
    batchFollow(objects, allAssets, 'maintainerPerson'),
    batchFollow(objects, projects, 'businessOwnerOrg'),
    batchFollow(objects, projects, 'primaryOwnerPerson'),
  ]);

  const assetCountByProject = new Map();
  const assets = [];
  for (const asset of allAssets) {
    const project = projectsByAsset.get(asset.ref.id)?.[0] ?? null;
    const ownerOrg = ownerOrgsByAsset.get(asset.ref.id)?.[0] ?? null;
    const maintainerPerson = maintainersByAsset.get(asset.ref.id)?.[0] ?? null;
    const linkedProjectId = project?.ref.id ?? null;
    if (linkedProjectId) {
      assetCountByProject.set(linkedProjectId, (assetCountByProject.get(linkedProjectId) ?? 0) + 1);
    }
    if (assetKind && asset.properties.assetKind !== assetKind) continue;
    if (reuseScope && asset.properties.reuseScope !== reuseScope) continue;
    assets.push({
      id: asset.ref.id,
      ref: asset.ref,
      name: asset.properties.name,
      assetKind: asset.properties.assetKind,
      version: asset.properties.version,
      owner: asset.properties.owner,
      ownerOrgRef: ownerOrg?.ref ?? null,
      maintainer: asset.properties.maintainer,
      maintainerPersonRef: maintainerPerson?.ref ?? null,
      reuseScope: asset.properties.reuseScope,
      status: asset.properties.status,
      canonicalRef: asset.properties.canonicalRef ?? null,
      projectId: linkedProjectId,
      projectRef: project?.ref ?? null,
    });
  }

  const ownedProducts = projects.map(project => ({
    id: project.ref.id,
    ref: project.ref,
    name: project.properties.name,
    objective: project.properties.objective,
    businessOwner: project.properties.businessOwner,
    businessOwnerOrgRef: ownerOrgsByProject.get(project.ref.id)?.[0]?.ref ?? null,
    primaryOwner: project.properties.primaryOwner,
    primaryOwnerPersonRef: ownerPersonsByProject.get(project.ref.id)?.[0]?.ref ?? null,
    deliveryStage: project.properties.deliveryStage ?? null,
    deploymentStage: project.properties.deploymentStage ?? null,
    assetCount: assetCountByProject.get(project.ref.id) ?? 0,
  })).sort((a, b) => a.id.localeCompare(b.id));

  assets.sort((a, b) => a.id.localeCompare(b.id));
  return { ownedProducts, assets };
}

async function getExecutiveOverview({ referenceTime, withinDays = 14, includeExecutiveOnly = false } = {}, context) {
  const { objects, principal } = context;
  const allowExecutiveOnly = Boolean(includeExecutiveOnly) && isAuthorizedForExecutiveOnly(principal);
  const [
    pendingDecisions,
    attentionCommitments,
    activeOpportunities,
    pendingAcceptances,
    ownedProductsAndAssets,
    activeSummaries,
    milestones,
  ] = await Promise.all([
    listPendingDecisions({}, context),
    listAttentionCommitments({ referenceTime, withinDays }, context),
    listActiveOpportunities({}, context),
    listPendingAcceptances({}, context),
    listOwnedProductsAndAssets({}, context),
    objects.queryAll({ type: 'ProjectSummary', where: { status: 'active' } }),
    objects.queryAll({ type: 'CommercialMilestone' }),
  ]);

  const effectiveReferenceTime = referenceTime ?? nowIso();
  const refMs = Date.parse(effectiveReferenceTime);
  const activeProjectSummariesCount = activeSummaries.filter(item => {
    if (!allowExecutiveOnly && item.properties.disclosureLevel === 'executive_only') return false;
    return !item.properties.expiresAt || Date.parse(item.properties.expiresAt) > refMs;
  }).length;
  const pendingCommercialMilestonesCount = milestones.filter(
    item => !['paid', 'waived'].includes(item.properties.status),
  ).length;

  return {
    generatedAt: effectiveReferenceTime,
    disclosureContext: allowExecutiveOnly ? 'executive_only_included' : 'standard',
    pendingDecisions,
    attentionCommitments,
    activeOpportunities,
    pendingAcceptances,
    ownedProductsAndAssets,
    activeProjectSummariesCount,
    pendingCommercialMilestonesCount,
  };
}

// ---------------------------------------------------------------------------
// Module Registration
// ---------------------------------------------------------------------------

export function register() {
  return {
    handlers: new Map([
      // Core delivery actions & guards
      ['RegisterProject', registerProject],
      ['UpdateProjectDimensions', updateProjectDimensions],
      ['RecordCommitment', recordCommitment],
      ['AddAcceptanceCriterion', addAcceptanceCriterion],
      ['CanAddAcceptanceCriterion', canAddAcceptanceCriterion],
      ['UpdateCommitmentMetadata', updateCommitmentMetadata],
      ['CanUpdateCommitmentMetadata', canUpdateCommitmentMetadata],
      ['SubmitDeliverable', submitDeliverable],
      ['CanSubmitDeliverable', canSubmitDeliverable],
      ['RecordAcceptance', recordAcceptance],
      ['CanRecordAcceptance', canRecordAcceptance],

      // CRM master data: human actions & pipeline sync actions
      ['RegisterOrganization', registerOrganization],
      ['UpdateOrganizationProfile', updateOrganizationProfile],
      ['CanUpdateOrganizationProfile', canUpdateOrganizationProfile],
      ['SyncOrganizationFromSource', syncOrganizationFromSource],
      ['CanSyncOrganizationFromSource', canSyncOrganizationFromSource],
      ['MergeOrganizations', mergeOrganizations],
      ['CanMergeOrganizations', canMergeOrganizations],
      ['RegisterPerson', registerPerson],
      ['UpdatePersonProfile', updatePersonProfile],
      ['CanUpdatePersonProfile', canUpdatePersonProfile],
      ['SyncPersonFromSource', syncPersonFromSource],
      ['CanSyncPersonFromSource', canSyncPersonFromSource],
      ['RecordOpportunity', recordOpportunity],
      ['AdvanceOpportunityStage', advanceOpportunityStage],
      ['CanAdvanceOpportunityStage', canAdvanceOpportunityStage],
      ['UpdateOpportunityDetails', updateOpportunityDetails],
      ['CanUpdateOpportunityDetails', canUpdateOpportunityDetails],
      ['SyncOpportunityFromSource', syncOpportunityFromSource],
      ['CanSyncOpportunityFromSource', canSyncOpportunityFromSource],
      ['RecordEvidence', recordEvidence],

      // Execution, Blockable Dependency & Decision
      ['RecordWorkItem', recordWorkItem],
      ['UpdateWorkItemStatus', updateWorkItemStatus],
      ['RecordDependency', recordDependency],
      ['CanRecordDependency', canRecordDependency],
      ['ResolveDependency', resolveDependency],
      ['CanResolveDependency', canResolveDependency],
      ['RecordDecision', recordDecision],
      ['ResolveDecision', resolveDecision],
      ['CanResolveDecision', canResolveDecision],

      // Assets, Federated Summaries & Commercial Milestones
      ['RegisterAsset', registerAsset],
      ['UpdateAsset', updateAsset],
      ['PublishProjectSummary', publishProjectSummary],
      ['CanPublishProjectSummary', canPublishProjectSummary],
      ['MarkProjectSummaryStale', markProjectSummaryStale],
      ['CanMarkProjectSummaryStale', canMarkProjectSummaryStale],
      ['RevokeProjectSummary', revokeProjectSummary],
      ['CanRevokeProjectSummary', canRevokeProjectSummary],
      ['RecordCommercialMilestone', recordCommercialMilestone],
      ['AdvanceCommercialMilestone', advanceCommercialMilestone],
      ['CanAdvanceCommercialMilestone', canAdvanceCommercialMilestone],

      // Backing Data Source readers
      ['ReadCrmOrganizationSnapshot', makeCrmSnapshotReader()],
      ['ReadCrmPersonSnapshot', makeCrmSnapshotReader()],
      ['ReadCrmOpportunitySnapshot', makeCrmSnapshotReader()],
      ['ReadCrmActivityEvidenceSnapshot', makeCrmSnapshotReader()],

      // Executive read-only query functions
      ['ListPendingDecisions', listPendingDecisions],
      ['ListAttentionCommitments', listAttentionCommitments],
      ['ListActiveOpportunities', listActiveOpportunities],
      ['ListPendingAcceptances', listPendingAcceptances],
      ['ListOwnedProductsAndAssets', listOwnedProductsAndAssets],
      ['GetExecutiveOverview', getExecutiveOverview],
    ]),
    sources: new Map([
      ['CrmOrganizationSource', makeCrmSourceProjection('Organization', [
        'id', 'name', 'orgRole', 'aliases', 'partnerType', 'customerStatus', 'partnerStatus',
        'industry', 'sourceChannel', 'customerType', 'cooperationMode', 'notes',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
      ])],
      ['CrmPersonSource', makeCrmSourceProjection('Person', [
        'id', 'name', 'roleTitle', 'contactValidity', 'channelRef',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
      ])],
      ['CrmOpportunitySource', makeCrmSourceProjection('Opportunity', [
        'id', 'name', 'stage', 'primaryOwner', 'opportunityType', 'amount', 'currency',
        'pricingStatus', 'winRate', 'nextAction', 'nextActionDue',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
      ])],
      ['CrmActivityEvidenceSource', makeCrmSourceProjection('Evidence', [
        'id', 'name', 'kind', 'sourceRef', 'sourceVersion', 'occurredAt', 'recordedAt',
        'sourceSystem', 'sourceId', 'confirmationState', 'notes',
      ])],
    ]),
  };
}
