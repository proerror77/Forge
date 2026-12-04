import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Shared State Machine Transition Tables (Single Source of Truth for Machinery & Guards)
// ---------------------------------------------------------------------------

export const OPPORTUNITY_ACTIVE_STAGES = Object.freeze([
  'research',
  'lead',
  'qualified',
  'proposal',
  'negotiation',
]);

export const OPPORTUNITY_TERMINAL_STAGES = new Set(['won', 'lost']);

export const OPPORTUNITY_LEGAL_TRANSITIONS = new Map([
  ...OPPORTUNITY_ACTIVE_STAGES.map((stage, index) => {
    const allowed = new Set([
      ...OPPORTUNITY_ACTIVE_STAGES.slice(index + 1),
      'won',
      'lost',
      ...(index > 0 ? [OPPORTUNITY_ACTIVE_STAGES[index - 1]] : []),
    ]);
    return [stage, allowed];
  }),
  ['won', new Set()],
  ['lost', new Set()],
]);

export const MILESTONE_TERMINAL_STATUSES = new Set(['paid', 'waived']);

export const MILESTONE_LEGAL_TRANSITIONS = new Map([
  ['scheduled', new Set(['trigger_met', 'disputed', 'waived'])],
  ['trigger_met', new Set(['invoiced', 'disputed', 'waived'])],
  ['invoiced', new Set(['paid', 'disputed', 'waived'])],
  ['disputed', new Set(['trigger_met', 'invoiced', 'waived'])],
  ['paid', new Set()],
  ['waived', new Set()],
]);

export const SCHEDULE_EVENT_TERMINAL_STATUSES = new Set(['completed', 'cancelled']);

export const SCHEDULE_EVENT_LEGAL_TRANSITIONS = new Map([
  ['tentative', new Set(['confirmed', 'synced', 'completed', 'cancelled'])],
  ['confirmed', new Set(['synced', 'completed', 'cancelled'])],
  ['synced', new Set(['completed', 'cancelled'])],
  ['completed', new Set()],
  ['cancelled', new Set()],
]);

export const EXTERNAL_DISPATCH_TERMINAL_STATUSES = new Set([
  'dispatched',
  'failed',
  'rejected',
  'cancelled',
]);

const CRM_RESERVED_ID_PREFIXES = Object.freeze(['org-acc_', 'org-par_', 'person-con_']);

function hasReservedCrmPrefix(id) {
  return CRM_RESERVED_ID_PREFIXES.some(prefix => id.startsWith(prefix));
}

// ---------------------------------------------------------------------------
// Shared Graph & Utility Helpers
// ---------------------------------------------------------------------------

const ref = (type, id) => ({ type, id });
const link = (graph, type, from, to) => graph.link({ type, from, to });
const linkBatch = (graph, edges) => {
  const valid = edges.filter(Boolean);
  if (!valid.length) return Promise.resolve();
  if (typeof graph.linkBatch === 'function') return graph.linkBatch(valid);
  return valid.reduce((chain, edge) => chain.then(() => graph.link(edge)), Promise.resolve());
};
const createBatch = (graph, items) => {
  const valid = items.filter(Boolean);
  if (!valid.length) return Promise.resolve();
  if (typeof graph.createBatch === 'function') return graph.createBatch(valid);
  return valid.reduce((chain, item) => chain.then(() => graph.create(item.ref, item.properties)), Promise.resolve());
};
const actorId = context => context.principal.clientId ?? context.principal.owner;
const SCENARIO_EVAL_TIMESTAMP = '2026-01-01T00:00:00.000Z';
const scenarioEvalClock = new AsyncLocalStorage();
const nowIso = context =>
  context?.scenarioEvaluation || scenarioEvalClock.getStore()
    ? SCENARIO_EVAL_TIMESTAMP
    : new Date().toISOString();

async function allOrSerial(tasks) {
  if (scenarioEvalClock.getStore()) {
    const out = [];
    for (const task of tasks) out.push(await task());
    return out;
  }
  return Promise.all(tasks.map(task => task()));
}

function withScenarioEvaluation(fn) {
  const wrapped = (input, context) => {
    const inEval = Boolean(context?.scenarioEvaluation);
    const nextContext =
      inEval && typeof context?.edit === 'function'
        ? {
            ...context,
            edit: (result, write) =>
              context.edit(result, graph => scenarioEvalClock.run(true, () => write(graph))),
          }
        : context;
    return scenarioEvalClock.run(inEval, () => fn(input, nextContext));
  };
  wrapped.scenarioEvaluation = true;
  return wrapped;
}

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
  const edges = [];
  for (const target of deduped) {
    await graph.read(target);
    if (!existingKeys.has(`${target.type}:${target.id}`)) {
      edges.push({ type: linkType, from: fromRef, to: target });
    }
  }
  await linkBatch(graph, edges);
}

async function replaceManyLinks(graph, linkType, navName, fromRef, targetRefs) {
  const desired = dedupeRefs(targetRefs);
  const desiredKeys = new Set(desired.map(item => `${item.type}:${item.id}`));
  for (const target of desired) {
    await graph.read(target);
  }
  const existing = await graph.follow(fromRef, navName);
  const existingKeys = new Set(existing.map(item => `${item.ref.type}:${item.ref.id}`));
  for (const prev of existing) {
    const key = `${prev.ref.type}:${prev.ref.id}`;
    if (!desiredKeys.has(key)) {
      await graph.unlink({ type: linkType, from: fromRef, to: prev.ref });
    }
  }
  const edges = [];
  for (const target of desired) {
    const key = `${target.type}:${target.id}`;
    if (!existingKeys.has(key)) {
      edges.push({ type: linkType, from: fromRef, to: target });
    }
  }
  await linkBatch(graph, edges);
}

function buildEvidenceItem(id, name, kind, source) {
  const evidence = ref('Evidence', id);
  const ts = nowIso();
  return {
    ref: evidence,
    properties: compact({
      id,
      name,
      kind,
      ...source,
      recordedAt: ts,
      updatedAt: ts,
    }),
  };
}

async function addEvidence(graph, id, name, kind, source) {
  const item = buildEvidenceItem(id, name, kind, source);
  await graph.create(item.ref, item.properties);
  return item.ref;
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
  const followed = await allOrSerial(unique.map(r => () => objects.follow(r, linkName)));
  for (let i = 0; i < unique.length; i += 1) {
    result.set(unique[i].id, followed[i] ?? []);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Core Delivery Actions & Guards
// ---------------------------------------------------------------------------

function registerProject(input, context) {
  const {
    clientOrganization,
    originOpportunity,
    businessOwnerOrg,
    primaryOwnerPerson,
    commissionerOrg,
    executorOrg,
    ...fields
  } = input;
  const project = ref('Project', fields.id);
  const properties = withCreateTimestamps({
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
    await graph.read(businessOwnerOrg);
    await graph.read(primaryOwnerPerson);
    if (clientOrganization) await graph.read(clientOrganization);
    if (originOpportunity) await graph.read(originOpportunity);
    if (commissionerOrg) await graph.read(commissionerOrg);
    if (executorOrg) await graph.read(executorOrg);
    await graph.create(project, properties);
    await linkBatch(graph, [
      { type: 'ProjectBusinessOwnerOrg', from: project, to: businessOwnerOrg },
      { type: 'ProjectPrimaryOwnerPerson', from: project, to: primaryOwnerPerson },
      clientOrganization && { type: 'ProjectOrganization', from: project, to: clientOrganization },
      originOpportunity && { type: 'ProjectOpportunity', from: project, to: originOpportunity },
      commissionerOrg && { type: 'ProjectCommissionerOrg', from: project, to: commissionerOrg },
      executorOrg && { type: 'ProjectExecutorOrg', from: project, to: executorOrg },
    ]);
  });
}

function updateProjectDimensions({
  project,
  expectedRevision,
  clientOrganization,
  originOpportunity,
  businessOwnerOrg,
  primaryOwnerPerson,
  commissionerOrg,
  executorOrg,
  ...updates
}, context) {
  const patch = compact(updates);
  return context.edit(project, async graph => {
    await graph.edit(project, expectedRevision, withUpdatedAt(patch));
    await replaceSingleLink(graph, 'ProjectOrganization', 'clientOrganization', project, clientOrganization);
    await replaceSingleLink(graph, 'ProjectOpportunity', 'originOpportunity', project, originOpportunity);
    await replaceSingleLink(graph, 'ProjectBusinessOwnerOrg', 'businessOwnerOrg', project, businessOwnerOrg);
    await replaceSingleLink(graph, 'ProjectPrimaryOwnerPerson', 'primaryOwnerPerson', project, primaryOwnerPerson);
    await replaceSingleLink(graph, 'ProjectCommissionerOrg', 'commissionerOrg', project, commissionerOrg);
    await replaceSingleLink(graph, 'ProjectExecutorOrg', 'executorOrg', project, executorOrg);
  });
}

function recordCommitment({ project, criterion, scopeEvidence, ownerPerson, recipientOrg, ...fields }, context) {
  const commitment = ref('Commitment', fields.id);
  const standard = ref('AcceptanceCriterion', fields.id);
  return context.edit(commitment, async graph => {
    await graph.read(ownerPerson);
    await graph.read(recipientOrg);
    const sourceItem = buildEvidenceItem('scope:' + fields.id, '范围确认来源', 'confirmed_scope', scopeEvidence);
    await createBatch(graph, [
      { ref: commitment, properties: withCreateTimestamps({ ...fields, state: 'open' }) },
      { ref: standard, properties: { id: standard.id, name: '约定验收标准', requirement: criterion } },
      sourceItem,
    ]);
    await linkBatch(graph, [
      { type: 'CommitmentProject', from: commitment, to: project },
      { type: 'CriterionCommitment', from: standard, to: commitment },
      { type: 'CommitmentScopeEvidence', from: commitment, to: sourceItem.ref },
      { type: 'CommitmentOwnerPerson', from: commitment, to: ownerPerson },
      { type: 'CommitmentRecipientOrg', from: commitment, to: recipientOrg },
    ]);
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

function updateCommitmentMetadata({ commitment, expectedRevision, ownerPerson, recipientOrg, ...updates }, context) {
  const patch = compact(updates);
  return context.edit(commitment, async graph => {
    await graph.edit(commitment, expectedRevision, withUpdatedAt(patch));
    await replaceSingleLink(graph, 'CommitmentOwnerPerson', 'ownerPerson', commitment, ownerPerson);
    await replaceSingleLink(graph, 'CommitmentRecipientOrg', 'recipientOrg', commitment, recipientOrg);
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
    const sourceItem = buildEvidenceItem('verification:' + delivery.id, '版本内部验证', 'internal_verification', verification);
    await createBatch(graph, [
      { ref: delivery, properties: { id: delivery.id, name, artifactRef, version, submittedAgainstRevision: expectedRevision } },
      sourceItem,
    ]);
    await linkBatch(graph, [
      { type: 'DeliveryCommitment', from: delivery, to: commitment },
      { type: 'DeliveryVerification', from: delivery, to: sourceItem.ref },
    ]);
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
  authorityBasis,
  decisionEvidence,
  criterion,
  reviewerPerson,
}, context) {
  const review = ref('AcceptanceReview', delivery.id);
  return context.edit(review, async graph => {
    await graph.read(reviewerPerson);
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
    const sourceItem = buildEvidenceItem('decision:' + delivery.id, '验收记录来源', 'acceptance_decision', decisionEvidence);
    await createBatch(graph, [
      {
        ref: review,
        properties: {
          id: review.id,
          name: '交付验收结论',
          result,
          authorityBasis,
          recordedBy: actorId(context),
        },
      },
      sourceItem,
    ]);
    await linkBatch(graph, [
      { type: 'ReviewDelivery', from: review, to: delivery },
      { type: 'ReviewCriterion', from: review, to: targetCriterionRef },
      { type: 'ReviewEvidence', from: review, to: sourceItem.ref },
      { type: 'ReviewReviewerPerson', from: review, to: reviewerPerson },
    ]);
  });
}

// ---------------------------------------------------------------------------
// CRM Master Entities: Manual Registration, Profile Editing, Link-Only Sync & Merge
// ---------------------------------------------------------------------------

async function canRegisterOrganization({ id }) {
  return !hasReservedCrmPrefix(id);
}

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

async function canRegisterPerson({ id }) {
  return !hasReservedCrmPrefix(id);
}

function registerPerson({ organization, organizations, ...fields }, context) {
  const person = ref('Person', fields.id);
  const orgRefs = dedupeRefs([organization, ...(organizations ?? [])]);
  return context.edit(person, async graph => {
    for (const orgRef of orgRefs) await graph.read(orgRef);
    await graph.create(person, withCreateTimestamps(fields));
    await linkBatch(
      graph,
      orgRefs.map(orgRef => ({ type: 'PersonOrganization', from: person, to: orgRef })),
    );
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

async function canLinkCrmRelationships({
  person,
  organizations,
  opportunity,
  organization,
  primaryContact,
}, { objects }) {
  const hasPersonOp = person !== undefined || organizations !== undefined;
  if (hasPersonOp && (person === undefined || organizations === undefined)) return false;

  const hasOppOp = opportunity !== undefined || organization !== undefined || primaryContact !== undefined;
  if (hasOppOp && (opportunity === undefined || (organization === undefined && primaryContact === undefined))) {
    return false;
  }

  if (!hasPersonOp && !hasOppOp) return false;

  const refsToCheck = dedupeRefs([
    person,
    ...(organizations ?? []),
    opportunity,
    organization,
    primaryContact,
  ]);
  for (const r of refsToCheck) {
    if (!(await readIfExists(objects, r))) return false;
  }
  return true;
}

function linkCrmRelationships({
  person,
  organizations,
  opportunity,
  organization,
  primaryContact,
}, context) {
  const anchor = person ?? opportunity;
  return context.edit(anchor, async graph => {
    if (person && organizations !== undefined) {
      await graph.read(person);
      await replaceManyLinks(graph, 'PersonOrganization', 'organizations', person, organizations);
    }
    if (opportunity) {
      await graph.read(opportunity);
      await replaceSingleLink(graph, 'OpportunityOrganization', 'organization', opportunity, organization);
      await replaceSingleLink(graph, 'OpportunityPrimaryContact', 'primaryContact', opportunity, primaryContact);
    }
  });
}

async function createOpportunity(graph, opportunity, fields, { organization, primaryContact, ownerPerson }) {
  await graph.read(ownerPerson);
  if (organization) await graph.read(organization);
  if (primaryContact) await graph.read(primaryContact);
  await graph.create(opportunity, withCreateTimestamps(fields));
  await linkBatch(graph, [
    { type: 'OpportunityOwnerPerson', from: opportunity, to: ownerPerson },
    organization && { type: 'OpportunityOrganization', from: opportunity, to: organization },
    primaryContact && { type: 'OpportunityPrimaryContact', from: opportunity, to: primaryContact },
  ]);
}

function recordOpportunity({ organization, primaryContact, ownerPerson, ...fields }, context) {
  const opportunity = ref('Opportunity', fields.id);
  return context.edit(opportunity, graph =>
    createOpportunity(graph, opportunity, fields, { organization, primaryContact, ownerPerson }));
}

async function canAdvanceOpportunityStage({ opportunity, stage }, { objects }) {
  const { properties } = await objects.read(opportunity);
  return Boolean(OPPORTUNITY_LEGAL_TRANSITIONS.get(properties.stage)?.has(stage));
}

function advanceOpportunityStage({ opportunity, expectedRevision, ...updates }, context) {
  return context.edit(opportunity, async graph => {
    await graph.edit(opportunity, expectedRevision, withUpdatedAt(updates));
  });
}

async function canUpdateOpportunityDetails({ opportunity }, { objects }) {
  const { properties } = await objects.read(opportunity);
  return !OPPORTUNITY_TERMINAL_STAGES.has(properties.stage);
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

// Identity is stable across retries and across channels for the same qualified project.
function salesKey(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

async function submitCrmSalesSignal(input, context) {
  const { sourceSystem, sourceId, occurredAt, name, projectKey, organization, ownerPerson, opportunity } = input;
  const digest = salesKey([sourceSystem, sourceId, organization.id, projectKey]);
  const evidence = ref('Evidence', 'ev-sales-' + digest);
  const { nextAction, expectedRevision } = input;
  if (Boolean(expectedRevision) !== Boolean(opportunity && nextAction)) {
    throw new Error('更新已有商机下一步需要匹配时的修订号');
  }
  const version = salesKey([name, occurredAt, ownerPerson.id, opportunity?.id, nextAction, expectedRevision]);
  return context.edit(evidence, async graph => {
    const [prior] = await graph.queryAll({ type: 'Evidence', where: { id: evidence.id } });
    if (prior) {
      if (prior.properties.sourceVersion !== version) throw new Error('商务信号重放内容不一致');
      return;
    }
    const company = await graph.read(organization);
    if (!['client', 'prospect', 'mixed'].includes(company.properties.orgRole)) throw new Error('该组织没有客户或潜客身份');
    if (opportunity) {
      const companies = await graph.follow(opportunity, 'organization');
      if (!companies.some(item => item.ref.id === organization.id)) throw new Error('商机与信号归户不一致');
    }
    await graph.create(evidence, withCreateTimestamps({
      id: evidence.id, name, kind: 'outreach_activity', sourceSystem, sourceId,
      occurredAt, sourceVersion: version, sourceRef: sourceSystem + ':' + sourceId,
      salesProjectKey: projectKey, leadProcessing: 'pending', salesFollowUp: nextAction, salesTargetRevision: expectedRevision,
    }));
    await linkBatch(graph, [
      { type: 'EvidenceOrganization', from: evidence, to: organization },
      { type: 'EvidenceSalesOwner', from: evidence, to: ownerPerson },
      opportunity && { type: 'EvidenceOpportunity', from: evidence, to: opportunity },
    ]);
  });
}

function applyCrmSalesSignal({ evidence }, context) {
  return context.edit(evidence, async graph => {
    const row = await graph.read(evidence);
    const signal = row.properties;
    if (signal.leadProcessing === 'applied') return;
    if (signal.leadProcessing !== 'pending') throw new Error('此证据不是待处理商务信号');
    const [organization] = await graph.follow(evidence, 'organization');
    const [owner] = await graph.follow(evidence, 'salesOwner');
    const [matched] = await graph.follow(evidence, 'opportunity');
    let followUpApplied = false;
    if (!matched) {
      const id = 'opp-sales-' + salesKey([organization.ref.id, signal.salesProjectKey]);
      const opportunity = ref('Opportunity', id);
      const [existing] = await graph.queryAll({ type: 'Opportunity', where: { id } });
      if (!existing) {
        await createOpportunity(graph, opportunity, {
          id, name: signal.name, stage: 'lead', opportunityType: 'sales',
          sourceSystem: 'crm_sales_signal', sourceId: evidence.id, occurredAt: signal.occurredAt, nextAction: signal.salesFollowUp,
          salesFollowUpOwned: signal.salesFollowUp ? true : undefined,
        }, { organization: organization.ref, ownerPerson: owner.ref });
        followUpApplied = Boolean(signal.salesFollowUp);
      }
      await link(graph, 'EvidenceOpportunity', evidence, opportunity);
    } else if (signal.salesFollowUp && matched.revision === signal.salesTargetRevision &&
               !OPPORTUNITY_TERMINAL_STAGES.has(matched.properties.stage)) {
      await graph.edit(matched.ref, matched.revision, withUpdatedAt({ nextAction: signal.salesFollowUp, salesFollowUpOwned: true }));
      followUpApplied = true;
    }
    await graph.edit(evidence, row.revision, withUpdatedAt({
      leadProcessing: 'applied', salesFollowUpApplied: followUpApplied,
    }));
  });
}

async function ingestCommunicationIntake(input, context) {
  const {
    channel,
    sourceId,
    occurredAt,
    name,
    projectKey,
    peerLabel,
    peerFingerprint,
    topicSummary,
    relationshipClass,
    sellerSide,
    actionableSales,
    confidence,
    classifierMode,
    ownerPerson,
    matchedOrganization,
    matchedOpportunity,
    proposedNextAction,
    targetOpportunityRevision,
    triageReason,
  } = input;

  if (Boolean(targetOpportunityRevision) !== Boolean(matchedOpportunity && proposedNextAction)) {
    throw new Error('更新已有商机下一步需要同时提供 matchedOpportunity、proposedNextAction 与 targetOpportunityRevision');
  }

  const id = 'comm-in-' + salesKey([channel, sourceId, projectKey]);
  const intake = ref('CommunicationIntake', id);
  const version = salesKey([
    name,
    occurredAt,
    peerLabel,
    peerFingerprint,
    topicSummary,
    relationshipClass,
    sellerSide,
    actionableSales,
    confidence,
    classifierMode,
    ownerPerson.id,
    matchedOrganization?.id,
    matchedOpportunity?.id,
    proposedNextAction,
    targetOpportunityRevision,
    triageReason,
  ]);

  return context.edit(intake, async graph => {
    const [prior] = await graph.queryAll({ type: 'CommunicationIntake', where: { id: intake.id } });
    if (prior) {
      if (prior.properties.sourceVersion !== version) throw new Error('沟通摄入单重放内容不一致');
      return;
    }

    await graph.read(ownerPerson);
    if (matchedOrganization) await graph.read(matchedOrganization);
    if (matchedOpportunity) {
      if (!matchedOrganization) {
        throw new Error('指定 matchedOpportunity 时必须同时提供所属 matchedOrganization');
      }
      await graph.read(matchedOpportunity);
      const companies = await graph.follow(matchedOpportunity, 'organization');
      if (!companies.some(item => item.ref.id === matchedOrganization.id)) {
        throw new Error('沟通摄入单匹配的商机与组织归属不一致');
      }
    }

    await graph.create(intake, withCreateTimestamps({
      id: intake.id,
      name,
      channel,
      triageState: 'ingested',
      relationshipClass,
      sellerSide,
      actionableSales,
      confidence,
      projectKey,
      peerLabel,
      peerFingerprint,
      topicSummary,
      classifierMode,
      dataScope: 'company_internal',
      proposedNextAction,
      targetOpportunityRevision,
      triageReason,
      sourceSystem: channel,
      sourceId,
      sourceVersion: version,
      occurredAt,
      confirmationState: 'provisional',
    }));
    await linkBatch(graph, [
      { type: 'CommunicationIntakeOwner', from: intake, to: ownerPerson },
      matchedOrganization && { type: 'CommunicationIntakeOrganization', from: intake, to: matchedOrganization },
      matchedOpportunity && { type: 'CommunicationIntakeOpportunity', from: intake, to: matchedOpportunity },
    ]);
  });
}

function triageCommunicationIntake({ intake }, context) {
  return context.edit(intake, async graph => {
    const row = await graph.read(intake);
    const p = row.properties;
    if (p.triageState !== 'ingested') return;

    const [matchedOrg] = await graph.follow(intake, 'matchedOrganization');
    const [matchedOpp] = await graph.follow(intake, 'matchedOpportunity');
    const [ownerPerson] = await graph.follow(intake, 'ownerPerson');

    // Case A: archived_noise
    const isNoise =
      ['ads', 'personal', 'service', 'internal'].includes(p.relationshipClass) ||
      (!p.sellerSide && p.relationshipClass !== 'delivery_issue') ||
      (matchedOrg?.properties.customerStatus === 'churned' && !p.actionableSales);
    if (isNoise) {
      await graph.edit(intake, row.revision, withUpdatedAt({
        triageState: 'archived_noise',
        triageOutcome: '自动归档非商务/非卖方/已流失噪音信号',
      }));
      return;
    }

    if (!ownerPerson) throw new Error('沟通摄入单缺少责任人 ownerPerson');

    // Case B: signal_submitted
    const isQualifiedSalesSignal =
      p.sellerSide === true &&
      p.actionableSales === true &&
      Number(p.confidence) >= 70 &&
      ['existing_client', 'lead'].includes(p.relationshipClass) &&
      Boolean(matchedOrg) &&
      ['client', 'prospect', 'mixed'].includes(matchedOrg.properties.orgRole) &&
      (!matchedOpp || !OPPORTUNITY_TERMINAL_STAGES.has(matchedOpp.properties.stage));

    if (isQualifiedSalesSignal) {
      const evId = 'ev-sales-' + salesKey([p.channel, p.sourceId, matchedOrg.ref.id, p.projectKey]);
      const evidence = ref('Evidence', evId);
      const [existingEv] = await graph.queryAll({ type: 'Evidence', where: { id: evId } });
      if (!existingEv) {
        const evVersion = salesKey([
          p.name,
          p.occurredAt,
          ownerPerson.ref.id,
          matchedOpp?.ref.id,
          p.proposedNextAction,
          p.targetOpportunityRevision,
        ]);
        await graph.create(evidence, withCreateTimestamps({
          id: evId,
          name: p.name,
          kind: 'outreach_activity',
          sourceSystem: p.channel,
          sourceId: p.sourceId,
          occurredAt: p.occurredAt,
          sourceVersion: evVersion,
          sourceRef: p.channel + ':' + p.sourceId,
          salesProjectKey: p.projectKey,
          leadProcessing: 'pending',
          salesFollowUp: p.proposedNextAction,
          salesTargetRevision: p.targetOpportunityRevision,
          confirmationState: p.confirmationState ?? 'provisional',
          notes: p.topicSummary,
        }));
        await linkBatch(graph, [
          { type: 'EvidenceOrganization', from: evidence, to: matchedOrg.ref },
          { type: 'EvidenceSalesOwner', from: evidence, to: ownerPerson.ref },
          matchedOpp && { type: 'EvidenceOpportunity', from: evidence, to: matchedOpp.ref },
        ]);
      }
      const existingLinkedEv = await graph.follow(intake, 'emittedEvidence');
      if (!existingLinkedEv.some(item => item.ref.id === evId)) {
        await link(graph, 'CommunicationIntakeEvidence', intake, evidence);
      }
      await graph.edit(intake, row.revision, withUpdatedAt({
        triageState: 'signal_submitted',
        triageOutcome: '已自动生成待处理商务信号并移交 ProcessCrmSalesSignal 推进商机',
      }));
      return;
    }

    // Case C: decision_escalated
    const decId = 'dec-intake-' + salesKey([intake.id]).slice(0, 20);
    const decision = ref('Decision', decId);
    const [existingDec] = await graph.queryAll({ type: 'Decision', where: { id: decId } });
    if (!existingDec) {
      const decName = ('[沟通会诊] ' + p.name).slice(0, 2000);
      const decQuestion = (p.topicSummary + (p.triageReason ? '（' + p.triageReason + '）' : '')).slice(0, 2000);
      const decScope = ('跨渠道沟通线索归户与商务会诊（' + p.channel + ' / ' + p.peerLabel + '）').slice(0, 2000);
      await graph.create(decision, withCreateTimestamps({
        id: decId,
        name: decName,
        question: decQuestion,
        status: 'pending',
        affectedScope: decScope,
        optionsSummary: '方案1：确认客户归属后提交 SubmitCrmSalesSignal 建/推商机；方案2：标记为非商务/供应商/闭环并归档',
        sourceSystem: p.channel,
        sourceId: p.sourceId,
        sourceVersion: p.sourceVersion,
        occurredAt: p.occurredAt,
        confirmationState: 'provisional',
      }));
      await link(graph, 'DecisionDeciderPerson', decision, ownerPerson.ref);
    }
    const existingLinkedDec = await graph.follow(intake, 'escalatedDecision');
    if (!existingLinkedDec.some(item => item.ref.id === decId)) {
      await link(graph, 'CommunicationIntakeDecision', intake, decision);
    }
    await graph.edit(intake, row.revision, withUpdatedAt({
      triageState: 'decision_escalated',
      triageOutcome: '需人工会诊确认，已自动升级为待决事项（Decision）',
      aipConsultationStatus: 'pending',
    }));
  });
}

const AIP_DISPOSITIONS = new Set([
  'archive_noise',
  'submit_sales_signal',
  'keep_decision_pending',
  'escalate_delivery_issue',
]);

function hasSensitivePiiLeak(text) {
  if (typeof text !== 'string' || !text) return false;
  return (
    /(?:^|[^\d])1[3-9]\d{9}(?:[^\d]|$)/.test(text) ||
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(text) ||
    /\b(?:sk-[A-Za-z0-9_-]{16,}|mdn_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,})\b/.test(text) ||
    /(?:^|[^\d])\d{17}[\dXx](?:[^\d]|$)/.test(text)
  );
}

function readKeyFromEnvFile(filePath, keys) {
  try {
    if (!existsSync(filePath)) return null;
    const content = readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!keys.includes(key)) continue;
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (val) return val;
    }
  } catch {
    // Ignore unreadable fallback env file
  }
  return null;
}

function resolveAipDriverConfig() {
  const provider = (process.env.MDN_AIP_PROVIDER || 'deepseek').trim() || 'deepseek';
  const model =
    (process.env.MDN_AIP_MODEL || process.env.MDN_DEEPSEEK_MODEL || 'deepseek-flash').trim() ||
    'deepseek-flash';
  const baseUrl = (
    process.env.MDN_AIP_BASE_URL ||
    process.env.MDN_DEEPSEEK_BASE_URL ||
    'https://api.deepseek.com/v1'
  )
    .trim()
    .replace(/\/+$/, '');
  const apiKey =
    (
      process.env.MDN_AIP_API_KEY ||
      process.env.MDN_DEEPSEEK_API_KEY ||
      process.env.DEEPSEEK_API_KEY ||
      ''
    ).trim() ||
    readKeyFromEnvFile(join(homedir(), '.mdn-company', 'env'), [
      'MDN_AIP_API_KEY',
      'MDN_DEEPSEEK_API_KEY',
      'DEEPSEEK_API_KEY',
    ]) ||
    readKeyFromEnvFile(join(homedir(), '.hermes', '.env'), ['DEEPSEEK_API_KEY']) ||
    '';
  return { provider, model, baseUrl, apiKey };
}

function proposeCommunicationIntakeConsultation({
  intake,
  recommendedDisposition,
  consultationSummary,
  aipConfidence,
  matchedOrganization,
  matchedOpportunity,
  proposedNextAction,
}, context) {
  return context.edit(intake, async graph => {
    const row = await graph.read(intake);
    const p = row.properties;
    if (p.triageState !== 'decision_escalated') {
      throw new Error('仅处于 decision_escalated 状态的沟通线索单可执行 AIP 会诊提案');
    }
    if (!AIP_DISPOSITIONS.has(recommendedDisposition)) {
      throw new Error(`不支持的 AIP 会诊处置建议: ${recommendedDisposition}`);
    }
    const cleanSummary = String(consultationSummary ?? '').trim();
    if (cleanSummary.length < 12) {
      throw new Error('AIP 会诊结论摘要过短（至少 12 个字符）');
    }
    if (hasSensitivePiiLeak(cleanSummary) || hasSensitivePiiLeak(proposedNextAction ?? '')) {
      throw new Error('AIP 会诊内容包含未脱敏敏感信息（手机号/邮箱/证件号/密钥），已拒绝写入');
    }
    if (typeof aipConfidence !== 'number' || !Number.isFinite(aipConfidence) || aipConfidence < 0 || aipConfidence > 100) {
      throw new Error('AIP 会诊置信度必须在 0-100 范围内');
    }

    let effectiveOrg = null;
    if (matchedOrganization) {
      effectiveOrg = await graph.read(matchedOrganization);
      await replaceSingleLink(graph, 'CommunicationIntakeOrganization', 'matchedOrganization', intake, effectiveOrg.ref);
    } else {
      const [existingOrg] = await graph.follow(intake, 'matchedOrganization');
      effectiveOrg = existingOrg ?? null;
    }

    let effectiveOpp = null;
    if (matchedOpportunity) {
      effectiveOpp = await graph.read(matchedOpportunity);
      await replaceSingleLink(graph, 'CommunicationIntakeOpportunity', 'matchedOpportunity', intake, effectiveOpp.ref);
    } else {
      const [existingOpp] = await graph.follow(intake, 'matchedOpportunity');
      effectiveOpp = existingOpp ?? null;
    }

    const [ownerPerson] = await graph.follow(intake, 'ownerPerson');
    const aipConfig = resolveAipDriverConfig();
    const effectiveNextAction = proposedNextAction?.trim() || p.proposedNextAction;

    if (recommendedDisposition === 'submit_sales_signal') {
      if (!effectiveOrg) {
        throw new Error('submit_sales_signal 建议必须关联有效的客户/潜在客户 Organization');
      }
      if (!['client', 'prospect', 'mixed'].includes(effectiveOrg.properties.orgRole)) {
        throw new Error(`submit_sales_signal 关联组织角色不可为 ${effectiveOrg.properties.orgRole}`);
      }
      if (effectiveOpp && OPPORTUNITY_TERMINAL_STAGES.has(effectiveOpp.properties.stage)) {
        throw new Error(`submit_sales_signal 关联商机已处于终态 ${effectiveOpp.properties.stage}`);
      }
      if (!ownerPerson) {
        throw new Error('沟通摄入单缺少责任人 ownerPerson');
      }

      const evId = 'ev-sales-' + salesKey([p.channel, p.sourceId, effectiveOrg.ref.id, p.projectKey]);
      const evidence = ref('Evidence', evId);
      const effectiveTargetRev =
        effectiveOpp && effectiveNextAction ? effectiveOpp.revision : p.targetOpportunityRevision;
      const [existingEv] = await graph.queryAll({ type: 'Evidence', where: { id: evId } });
      if (!existingEv) {
        const evVersion = salesKey([
          p.name,
          p.occurredAt,
          ownerPerson.ref.id,
          effectiveOpp?.ref.id,
          effectiveNextAction,
          effectiveTargetRev,
          'aip',
        ]);
        await graph.create(evidence, withCreateTimestamps({
          id: evId,
          name: p.name,
          kind: 'outreach_activity',
          sourceSystem: p.channel,
          sourceId: p.sourceId,
          occurredAt: p.occurredAt,
          sourceVersion: evVersion,
          sourceRef: p.channel + ':' + p.sourceId,
          salesProjectKey: p.projectKey,
          leadProcessing: 'pending',
          salesFollowUp: effectiveNextAction,
          salesTargetRevision: effectiveTargetRev,
          confirmationState: p.confirmationState ?? 'provisional',
          notes: ('[AIP 会诊核准] ' + cleanSummary).slice(0, 2000),
        }));
        await linkBatch(graph, [
          { type: 'EvidenceOrganization', from: evidence, to: effectiveOrg.ref },
          { type: 'EvidenceSalesOwner', from: evidence, to: ownerPerson.ref },
          effectiveOpp && { type: 'EvidenceOpportunity', from: evidence, to: effectiveOpp.ref },
        ]);
      }
      const existingLinkedEv = await graph.follow(intake, 'emittedEvidence');
      if (!existingLinkedEv.some(item => item.ref.id === evId)) {
        await link(graph, 'CommunicationIntakeEvidence', intake, evidence);
      }
    }

    // Annotate linked pending Decision with the structured AIP consultation brief (keeping DecisionStatusLog intact)
    const [escalatedDec] = await graph.follow(intake, 'escalatedDecision');
    if (escalatedDec && escalatedDec.properties.status === 'pending') {
      const aipNote = `[AIP ${aipConfig.model} 会诊=${recommendedDisposition}, 置信度=${Math.round(aipConfidence)}%] ${cleanSummary}`;
      const existingOpts = escalatedDec.properties.optionsSummary ?? '';
      const mergedOpts = existingOpts.includes('[AIP ')
        ? existingOpts.replace(/\[AIP [^\n]+$/, aipNote)
        : (existingOpts ? existingOpts + '\n' + aipNote : aipNote);
      await graph.edit(escalatedDec.ref, escalatedDec.revision, withUpdatedAt({
        optionsSummary: mergedOpts.slice(0, 2000),
      }));
    }

    await graph.edit(intake, row.revision, withUpdatedAt({
      aipConsultationStatus: 'approved',
      aipRecommendedDisposition: recommendedDisposition,
      aipConsultationSummary: cleanSummary.slice(0, 4000),
      aipConfidence: Math.round(aipConfidence * 10) / 10,
      aipModel: aipConfig.model,
      proposedNextAction: effectiveNextAction,
      triageOutcome: ('[AIP 会诊提案] ' + recommendedDisposition + '：' + cleanSummary).slice(0, 2000),
    }));
  });
}

function recordEvidence({ organization, opportunity, ...fields }, context) {
  const ev = ref('Evidence', fields.id);
  return context.edit(ev, async graph => {
    if (organization) await graph.read(organization);
    if (opportunity) await graph.read(opportunity);
    await graph.create(ev, withCreateTimestamps(fields));
    await linkBatch(graph, [
      organization && { type: 'EvidenceOrganization', from: ev, to: organization },
      opportunity && { type: 'EvidenceOpportunity', from: ev, to: opportunity },
    ]);
  });
}

// ---------------------------------------------------------------------------
// Execution, Blockable Dependency & Decision Actions
// ---------------------------------------------------------------------------

function recordWorkItem({ project, commitment, ownerPerson, status = 'todo', ...fields }, context) {
  const workItem = ref('WorkItem', fields.id);
  return context.edit(workItem, async graph => {
    await graph.read(ownerPerson);
    if (commitment) await graph.read(commitment);
    await graph.create(workItem, withCreateTimestamps({ ...fields, status }));
    await linkBatch(graph, [
      { type: 'WorkItemProject', from: workItem, to: project },
      { type: 'WorkItemOwnerPerson', from: workItem, to: ownerPerson },
      commitment && { type: 'WorkItemCommitment', from: workItem, to: commitment },
    ]);
  });
}

const FEISHU_TASK_GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const OPEN_WORK_ITEM_STATUSES = new Set(['todo', 'in_progress', 'blocked']);

function approvedFeishuTaskGuid(workItemId) {
  try {
    const bindings = JSON.parse(process.env.MDN_FEISHU_TASK_WRITEBACK_BINDINGS ?? '{}');
    if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return;
    const guid = Object.hasOwn(bindings, workItemId) ? bindings[workItemId] : undefined;
    if (typeof guid === 'string' && FEISHU_TASK_GUID.test(guid) &&
        Object.values(bindings).filter(value => value === guid).length === 1) return guid;
  } catch {
    // Invalid operator configuration never grants permission to write.
  }
}

function updateWorkItemStatus({ workItem, expectedRevision, ownerPerson, ...updates }, context) {
  return context.edit(workItem, async graph => {
    const guid = updates.status === 'done' && !context.scenarioEvaluation && typeof context.deferEffect === 'function'
      ? approvedFeishuTaskGuid(workItem.id)
      : undefined;
    const previous = guid ? (await graph.read(workItem)).properties : undefined;
    await graph.edit(workItem, expectedRevision, withUpdatedAt(updates));
    await replaceSingleLink(graph, 'WorkItemOwnerPerson', 'ownerPerson', workItem, ownerPerson);
    if (previous?.sourceSystem === 'feishu_task' && previous.sourceId === guid &&
        OPEN_WORK_ITEM_STATUSES.has(previous.status)) {
      context.deferEffect({
        name: 'complete_bound_feishu_task',
        handler: 'CompleteBoundFeishuWorkItem',
        payload: { workItem, guid },
      });
    }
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
  blockerOwnerPerson,
}, { objects }) {
  if (!BLOCKABLE_LINK_BY_TYPE[blockedTarget.type]) return false;
  const optionalRefs = [project, blockerOwnerPerson].filter(Boolean);
  for (const r of optionalRefs) {
    if (!(await readIfExists(objects, r))) return false;
  }
  return true;
}

function recordDependency({
  blockedTarget,
  project,
  blockerOwnerPerson,
  ...fields
}, context) {
  const dependency = ref('Dependency', fields.id);
  const concreteLinkType = BLOCKABLE_LINK_BY_TYPE[blockedTarget.type];
  return context.edit(dependency, async graph => {
    await graph.read(blockedTarget);
    if (project) await graph.read(project);
    if (blockerOwnerPerson) await graph.read(blockerOwnerPerson);
    await graph.create(dependency, withCreateTimestamps({ ...fields, status: 'active' }));
    await linkBatch(graph, [
      { type: concreteLinkType, from: dependency, to: blockedTarget },
      project && { type: 'DependencyProject', from: dependency, to: project },
      blockerOwnerPerson && { type: 'DependencyBlockerOwnerPerson', from: dependency, to: blockerOwnerPerson },
    ]);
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
    await graph.read(deciderPerson);
    if (project) await graph.read(project);
    await graph.create(decision, withCreateTimestamps({ ...fields, status: 'pending' }));
    await linkBatch(graph, [
      { type: 'DecisionDeciderPerson', from: decision, to: deciderPerson },
      project && { type: 'DecisionProject', from: decision, to: project },
    ]);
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
        decidedBy: actorId(context),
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
      supersededByActor: actorId(context),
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
    await graph.read(ownerOrg);
    await graph.read(maintainerPerson);
    if (project) await graph.read(project);
    await graph.create(asset, withCreateTimestamps(fields));
    await linkBatch(graph, [
      { type: 'AssetOwnerOrg', from: asset, to: ownerOrg },
      { type: 'AssetMaintainerPerson', from: asset, to: maintainerPerson },
      project && { type: 'AssetProject', from: asset, to: project },
    ]);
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

function summaryContentMatches(existing, existingProjectId, existingEvidence, input) {
  const p = existing.properties;
  const ev = existingEvidence?.properties;
  return Boolean(
    existingProjectId === input.project.id &&
    p.name === input.name &&
    (p.summaryKind ?? null) === (input.summaryKind ?? null) &&
    (p.summaryText ?? null) === (input.summaryText ?? null) &&
    p.occurredAt === input.occurredAt &&
    (p.expiresAt ?? null) === (input.expiresAt ?? null) &&
    p.disclosureLevel === input.disclosureLevel &&
    ev &&
    ev.sourceRef === input.evidence.sourceRef &&
    ev.sourceVersion === input.evidence.sourceVersion &&
    ev.occurredAt === input.evidence.occurredAt &&
    (ev.notes ?? null) === (input.evidence.notes ?? null)
  );
}

async function canPublishProjectSummary(input, { objects }) {
  if (input.expiresAt && !(Date.parse(input.expiresAt) > Date.parse(input.occurredAt))) {
    return false;
  }
  if (input.supersedes && !(await readIfExists(objects, input.supersedes))) {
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
  const [[existingProj], [existingEvidence]] = await allOrSerial([
    () => objects.follow(existing[0].ref, 'project'),
    () => objects.follow(existing[0].ref, 'evidence'),
  ]);
  return summaryContentMatches(existing[0], existingProj?.ref.id ?? null, existingEvidence ?? null, input);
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
    // Same 4-tuple + identical content & linked evidence (verified by CanPublishProjectSummary) -> idempotent return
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
    const createdEvidence = buildEvidenceItem(
      'summary-source:' + summaryId,
      '项目摘要来源证据',
      'project_summary_source',
      {
        ...evidence,
        sourceSystem: evidence.sourceSystem ?? fields.sourceInstallation,
        sourceId: evidence.sourceId ?? fields.sourceObjectId,
        confirmationState: evidence.confirmationState ?? confirmationState ?? 'confirmed',
      },
    );
    await createBatch(graph, [
      {
        ref: summary,
        properties: compact({
          id: summaryId,
          ...fields,
          status: 'active',
          recordedAt: ts,
          updatedAt: ts,
          confirmationState: confirmationState ?? 'confirmed',
        }),
      },
      createdEvidence,
    ]);
    await linkBatch(graph, [
      { type: 'ProjectSummaryProject', from: summary, to: project },
      supersedes && { type: 'SummarySupersedes', from: summary, to: supersedes },
      { type: 'ProjectSummaryEvidence', from: summary, to: createdEvidence.ref },
    ]);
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
    await linkBatch(graph, [
      { type: 'CommercialMilestoneProject', from: milestone, to: project },
      commitment && { type: 'CommercialMilestoneCommitment', from: milestone, to: commitment },
    ]);
  });
}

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
// Backing Data Source Readers & Projections (CRM Ingestion Only, Edit-Only Fields Excluded)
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
// Read-Only Executive Dashboard Query Functions (batch-traversal, canonical links)
// ---------------------------------------------------------------------------

async function listPendingDecisions({ projectId } = {}, { objects }) {
  const decisions = await objects.queryAll({ type: 'Decision', where: { status: 'pending' } });
  const [projectsByDec, decidersByDec] = await allOrSerial([
    () => batchFollow(objects, decisions, 'project'),
    () => batchFollow(objects, decisions, 'deciderPerson'),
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
      deciderName: deciderPerson?.properties.name ?? null,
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
  const [commitments, activeDeps] = await allOrSerial([
    () => objects.queryAll({ type: 'Commitment' }),
    () => objects.queryAll({ type: 'Dependency', where: { status: 'active' } }),
  ]);
  const openCommitments = commitments.filter(c => c.properties.state !== 'fulfilled');

  const [blockedCommitmentsByDep, depOwnersByDep, projectsByComm, ownersByComm, recipientsByComm] = await allOrSerial([
    () => batchFollow(objects, activeDeps, 'blockedCommitment'),
    () => batchFollow(objects, activeDeps, 'blockerOwnerPerson'),
    () => batchFollow(objects, openCommitments, 'project'),
    () => batchFollow(objects, openCommitments, 'ownerPerson'),
    () => batchFollow(objects, openCommitments, 'recipientOrg'),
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
      blockerOwnerName: blockerOwnerPerson?.properties.name ?? null,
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
    const recipientOrg = recipientsByComm.get(commitment.ref.id)?.[0] ?? null;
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
      recipientName: recipientOrg?.properties.name ?? null,
      recipientOrgRef: recipientOrg?.ref ?? null,
      primaryOwnerName: ownerPerson?.properties.name ?? null,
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

async function listActiveOpportunities({ ownerPersonId, ownerName, stage } = {}, { objects }) {
  const allOpps = await objects.queryAll({ type: 'Opportunity', ...(stage ? { where: { stage } } : {}) });
  const stageFiltered = allOpps.filter(opp => stage || !OPPORTUNITY_TERMINAL_STAGES.has(opp.properties.stage));

  const [orgsByOpp, ownersByOpp, contactsByOpp] = await allOrSerial([
    () => batchFollow(objects, stageFiltered, 'organization'),
    () => batchFollow(objects, stageFiltered, 'ownerPerson'),
    () => batchFollow(objects, stageFiltered, 'primaryContact'),
  ]);

  const currencyTotals = new Map();
  const items = [];
  for (const opp of stageFiltered) {
    const org = orgsByOpp.get(opp.ref.id)?.[0] ?? null;
    const ownerPerson = ownersByOpp.get(opp.ref.id)?.[0] ?? null;
    const primaryContact = contactsByOpp.get(opp.ref.id)?.[0] ?? null;
    if (ownerPersonId && ownerPerson?.ref.id !== ownerPersonId) continue;
    if (ownerName && ownerPerson?.properties.name !== ownerName) continue;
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
      primaryOwnerName: ownerPerson?.properties.name ?? null,
      ownerPersonRef: ownerPerson?.ref ?? null,
      organizationId: org?.ref.id ?? null,
      organizationRef: org?.ref ?? null,
      organizationName: org?.properties.name ?? null,
      primaryContactRef: primaryContact?.ref ?? null,
      primaryContactName: primaryContact?.properties.name ?? null,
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
  const [projectsByComm, deliveriesByComm, ownersByComm, recipientsByComm] = await allOrSerial([
    () => batchFollow(objects, commitments, 'project'),
    () => batchFollow(objects, commitments, 'currentDelivery'),
    () => batchFollow(objects, commitments, 'ownerPerson'),
    () => batchFollow(objects, commitments, 'recipientOrg'),
  ]);

  const candidates = [];
  const deliveries = [];
  for (const commitment of commitments) {
    const project = projectsByComm.get(commitment.ref.id)?.[0] ?? null;
    const linkedProjectId = project?.ref.id ?? null;
    if (projectId && linkedProjectId !== projectId) continue;
    const delivery = deliveriesByComm.get(commitment.ref.id)?.[0] ?? null;
    if (!delivery) continue;
    const ownerPerson = ownersByComm.get(commitment.ref.id)?.[0] ?? null;
    const recipientOrg = recipientsByComm.get(commitment.ref.id)?.[0] ?? null;
    candidates.push({ commitment, project, delivery, ownerPerson, recipientOrg });
    deliveries.push(delivery);
  }

  const [reviewsByDelivery, verificationsByDelivery] = await allOrSerial([
    () => batchFollow(objects, deliveries, 'review'),
    () => batchFollow(objects, deliveries, 'verification'),
  ]);

  const items = [];
  for (const { commitment, project, delivery, ownerPerson, recipientOrg } of candidates) {
    const review = reviewsByDelivery.get(delivery.ref.id)?.[0] ?? null;
    if (review) continue;
    const verification = verificationsByDelivery.get(delivery.ref.id)?.[0] ?? null;
    items.push({
      commitmentId: commitment.ref.id,
      commitmentRef: commitment.ref,
      commitmentName: commitment.properties.name,
      projectId: project?.ref.id ?? null,
      projectRef: project?.ref ?? null,
      recipientName: recipientOrg?.properties.name ?? null,
      recipientOrgRef: recipientOrg?.ref ?? null,
      primaryOwnerName: ownerPerson?.properties.name ?? null,
      ownerPersonRef: ownerPerson?.ref ?? null,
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
  const [projects, allAssets] = await allOrSerial([
    () => objects.queryAll({ type: 'Project', where: { kind: 'owned_product' } }),
    () => objects.queryAll({ type: 'Asset' }),
  ]);

  const [
    projectsByAsset,
    ownerOrgsByAsset,
    maintainersByAsset,
    ownerOrgsByProject,
    ownerPersonsByProject,
    commissionersByProject,
    executorsByProject,
  ] = await allOrSerial([
    () => batchFollow(objects, allAssets, 'project'),
    () => batchFollow(objects, allAssets, 'ownerOrg'),
    () => batchFollow(objects, allAssets, 'maintainerPerson'),
    () => batchFollow(objects, projects, 'businessOwnerOrg'),
    () => batchFollow(objects, projects, 'primaryOwnerPerson'),
    () => batchFollow(objects, projects, 'commissionerOrg'),
    () => batchFollow(objects, projects, 'executorOrg'),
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
      ownerName: ownerOrg?.properties.name ?? null,
      ownerOrgRef: ownerOrg?.ref ?? null,
      maintainerName: maintainerPerson?.properties.name ?? null,
      maintainerPersonRef: maintainerPerson?.ref ?? null,
      reuseScope: asset.properties.reuseScope,
      status: asset.properties.status,
      canonicalRef: asset.properties.canonicalRef ?? null,
      projectId: linkedProjectId,
      projectRef: project?.ref ?? null,
    });
  }

  const ownedProducts = projects.map(project => {
    const businessOwnerOrg = ownerOrgsByProject.get(project.ref.id)?.[0] ?? null;
    const primaryOwnerPerson = ownerPersonsByProject.get(project.ref.id)?.[0] ?? null;
    const commissionerOrg = commissionersByProject.get(project.ref.id)?.[0] ?? null;
    const executorOrg = executorsByProject.get(project.ref.id)?.[0] ?? null;
    return {
      id: project.ref.id,
      ref: project.ref,
      name: project.properties.name,
      objective: project.properties.objective,
      businessOwnerName: businessOwnerOrg?.properties.name ?? null,
      businessOwnerOrgRef: businessOwnerOrg?.ref ?? null,
      primaryOwnerName: primaryOwnerPerson?.properties.name ?? null,
      primaryOwnerPersonRef: primaryOwnerPerson?.ref ?? null,
      commissionerName: commissionerOrg?.properties.name ?? null,
      commissionerOrgRef: commissionerOrg?.ref ?? null,
      executorName: executorOrg?.properties.name ?? null,
      executorOrgRef: executorOrg?.ref ?? null,
      deliveryStage: project.properties.deliveryStage ?? null,
      deploymentStage: project.properties.deploymentStage ?? null,
      assetCount: assetCountByProject.get(project.ref.id) ?? 0,
    };
  }).sort((a, b) => a.id.localeCompare(b.id));

  assets.sort((a, b) => a.id.localeCompare(b.id));
  return { ownedProducts, assets };
}

async function buildExecutiveOverview({ referenceTime, withinDays = 14 } = {}, context, includeRestricted) {
  const { objects } = context;
  const [
    allProjects,
    pendingDecisionsRaw,
    attentionCommitmentsRaw,
    activeOpportunities,
    pendingAcceptancesRaw,
    ownedProductsAndAssetsRaw,
    activeSummaries,
    milestones,
  ] = await allOrSerial([
    () => objects.queryAll({ type: 'Project' }),
    () => listPendingDecisions({}, context),
    () => listAttentionCommitments({ referenceTime, withinDays }, context),
    () => listActiveOpportunities({}, context),
    () => listPendingAcceptances({}, context),
    () => listOwnedProductsAndAssets({}, context),
    () => objects.queryAll({ type: 'ProjectSummary', where: { status: 'active' } }),
    () => objects.queryAll({ type: 'CommercialMilestone' }),
  ]);

  const restrictedProjectIds = includeRestricted
    ? new Set()
    : new Set(allProjects.filter(p => p.properties.dataScope === 'client_confidential').map(p => p.ref.id));

  const [projectsBySummary, projectsByMilestone] = restrictedProjectIds.size > 0
    ? await allOrSerial([
        () => batchFollow(objects, activeSummaries, 'project'),
        () => batchFollow(objects, milestones, 'project'),
      ])
    : [new Map(), new Map()];

  const pendingDecisionsItems = restrictedProjectIds.size > 0
    ? pendingDecisionsRaw.items.filter(item => !item.projectId || !restrictedProjectIds.has(item.projectId))
    : pendingDecisionsRaw.items;
  const pendingDecisions = { count: pendingDecisionsItems.length, items: pendingDecisionsItems };

  const attentionCommitmentsItems = restrictedProjectIds.size > 0
    ? attentionCommitmentsRaw.items.filter(item => !item.projectId || !restrictedProjectIds.has(item.projectId))
    : attentionCommitmentsRaw.items;
  const attentionCommitments = {
    count: attentionCommitmentsItems.length,
    blockedCount: attentionCommitmentsItems.filter(item => item.isBlocked).length,
    dueSoonCount: attentionCommitmentsItems.filter(item => item.isDueSoon).length,
    items: attentionCommitmentsItems,
  };

  const pendingAcceptancesItems = restrictedProjectIds.size > 0
    ? pendingAcceptancesRaw.items.filter(item => !item.projectId || !restrictedProjectIds.has(item.projectId))
    : pendingAcceptancesRaw.items;
  const pendingAcceptances = { count: pendingAcceptancesItems.length, items: pendingAcceptancesItems };

  const ownedProductsAndAssets = restrictedProjectIds.size > 0
    ? {
        ownedProducts: ownedProductsAndAssetsRaw.ownedProducts.filter(item => !restrictedProjectIds.has(item.id)),
        assets: ownedProductsAndAssetsRaw.assets.filter(item => !item.projectId || !restrictedProjectIds.has(item.projectId)),
      }
    : ownedProductsAndAssetsRaw;

  const effectiveReferenceTime = referenceTime ?? nowIso();
  const refMs = Date.parse(effectiveReferenceTime);
  const activeProjectSummariesCount = activeSummaries.filter(item => {
    if (!includeRestricted && item.properties.disclosureLevel === 'executive_only') return false;
    if (restrictedProjectIds.size > 0) {
      const linkedProjId = projectsBySummary.get(item.ref.id)?.[0]?.ref.id ?? null;
      if (linkedProjId && restrictedProjectIds.has(linkedProjId)) return false;
    }
    return !item.properties.expiresAt || Date.parse(item.properties.expiresAt) > refMs;
  }).length;

  const pendingCommercialMilestonesCount = milestones.filter(item => {
    if (MILESTONE_TERMINAL_STATUSES.has(item.properties.status)) return false;
    if (restrictedProjectIds.size > 0) {
      const linkedProjId = projectsByMilestone.get(item.ref.id)?.[0]?.ref.id ?? null;
      if (linkedProjId && restrictedProjectIds.has(linkedProjId)) return false;
    }
    return true;
  }).length;

  return {
    generatedAt: effectiveReferenceTime,
    disclosureContext: includeRestricted ? 'restricted_included' : 'standard',
    pendingDecisions,
    attentionCommitments,
    activeOpportunities,
    pendingAcceptances,
    ownedProductsAndAssets,
    activeProjectSummariesCount,
    pendingCommercialMilestonesCount,
  };
}

async function getExecutiveOverview(input = {}, context) {
  return buildExecutiveOverview(input, context, false);
}

async function getExecutiveOverviewIncludingRestricted(input = {}, context) {
  return buildExecutiveOverview(input, context, true);
}

async function listPendingCommunicationIntakes({ triageState, channel } = {}, { objects }) {
  const where = compact({ triageState, channel });
  const intakes = await objects.queryAll({
    type: 'CommunicationIntake',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });

  const [orgsByIntake, oppsByIntake, evidenceByIntake, decisionsByIntake] = await allOrSerial([
    () => batchFollow(objects, intakes, 'matchedOrganization'),
    () => batchFollow(objects, intakes, 'matchedOpportunity'),
    () => batchFollow(objects, intakes, 'emittedEvidence'),
    () => batchFollow(objects, intakes, 'escalatedDecision'),
  ]);

  let ingestedCount = 0;
  let signalSubmittedCount = 0;
  let decisionEscalatedCount = 0;
  let archivedNoiseCount = 0;

  const items = intakes.map(intake => {
    const p = intake.properties;
    if (p.triageState === 'ingested') ingestedCount += 1;
    else if (p.triageState === 'signal_submitted') signalSubmittedCount += 1;
    else if (p.triageState === 'decision_escalated') decisionEscalatedCount += 1;
    else if (p.triageState === 'archived_noise') archivedNoiseCount += 1;

    const org = orgsByIntake.get(intake.ref.id)?.[0] ?? null;
    const opp = oppsByIntake.get(intake.ref.id)?.[0] ?? null;
    const ev = evidenceByIntake.get(intake.ref.id)?.[0] ?? null;
    const dec = decisionsByIntake.get(intake.ref.id)?.[0] ?? null;

    return {
      id: intake.ref.id,
      ref: intake.ref,
      name: p.name,
      channel: p.channel,
      triageState: p.triageState,
      relationshipClass: p.relationshipClass,
      sellerSide: p.sellerSide,
      actionableSales: p.actionableSales,
      confidence: p.confidence,
      projectKey: p.projectKey,
      peerLabel: p.peerLabel,
      peerFingerprint: p.peerFingerprint,
      topicSummary: p.topicSummary,
      classifierMode: p.classifierMode,
      occurredAt: p.occurredAt ?? null,
      proposedNextAction: p.proposedNextAction ?? null,
      triageReason: p.triageReason ?? null,
      triageOutcome: p.triageOutcome ?? null,
      aipConsultationStatus: p.aipConsultationStatus ?? null,
      aipRecommendedDisposition: p.aipRecommendedDisposition ?? null,
      aipConsultationSummary: p.aipConsultationSummary ?? null,
      aipConfidence: p.aipConfidence ?? null,
      aipModel: p.aipModel ?? null,
      matchedOrganizationId: org?.ref.id ?? null,
      matchedOrganizationRef: org?.ref ?? null,
      matchedOrganizationName: org?.properties.name ?? null,
      matchedOpportunityId: opp?.ref.id ?? null,
      matchedOpportunityRef: opp?.ref ?? null,
      matchedOpportunityName: opp?.properties.name ?? null,
      emittedEvidenceId: ev?.ref.id ?? null,
      emittedEvidenceRef: ev?.ref ?? null,
      escalatedDecisionId: dec?.ref.id ?? null,
      escalatedDecisionRef: dec?.ref ?? null,
      revision: intake.revision,
    };
  });

  items.sort((a, b) =>
    (b.occurredAt ?? '').localeCompare(a.occurredAt ?? '') || a.id.localeCompare(b.id),
  );

  return {
    totalCount: items.length,
    ingestedCount,
    signalSubmittedCount,
    decisionEscalatedCount,
    archivedNoiseCount,
    items,
  };
}

async function getCommunicationIntakeContext({ intake }, { objects }) {
  const row = await objects.read(intake);
  const p = row.properties;
  const [[org], [opp], [ev], [dec], allOrgs, allOpps] = await allOrSerial([
    () => objects.follow(intake, 'matchedOrganization'),
    () => objects.follow(intake, 'matchedOpportunity'),
    () => objects.follow(intake, 'emittedEvidence'),
    () => objects.follow(intake, 'escalatedDecision'),
    () => objects.queryAll({ type: 'Organization' }),
    () => objects.queryAll({ type: 'Opportunity' }),
  ]);

  const activeOpps = allOpps.filter(item => !OPPORTUNITY_TERMINAL_STAGES.has(item.properties.stage));
  const orgsByOpp = await batchFollow(objects, activeOpps, 'organization');

  const organizations = allOrgs
    .filter(item => item.properties.orgRole !== 'internal')
    .map(item => ({
      id: item.ref.id,
      ref: item.ref,
      name: item.properties.name,
      orgRole: item.properties.orgRole,
      customerStatus: item.properties.customerStatus ?? null,
      aliases: Array.isArray(item.properties.aliases) ? item.properties.aliases.slice(0, 8) : [],
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  const activeOpportunities = activeOpps
    .map(item => {
      const oppOrg = orgsByOpp.get(item.ref.id)?.[0] ?? null;
      return {
        id: item.ref.id,
        ref: item.ref,
        name: item.properties.name,
        stage: item.properties.stage,
        organizationId: oppOrg?.ref.id ?? null,
        organizationName: oppOrg?.properties.name ?? null,
        nextAction: item.properties.nextAction ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  return {
    intake: {
      id: row.ref.id,
      ref: row.ref,
      name: p.name,
      channel: p.channel,
      triageState: p.triageState,
      relationshipClass: p.relationshipClass,
      sellerSide: p.sellerSide,
      actionableSales: p.actionableSales,
      confidence: p.confidence,
      projectKey: p.projectKey,
      peerLabel: p.peerLabel,
      peerFingerprint: p.peerFingerprint,
      topicSummary: p.topicSummary,
      classifierMode: p.classifierMode,
      occurredAt: p.occurredAt ?? null,
      proposedNextAction: p.proposedNextAction ?? null,
      triageReason: p.triageReason ?? null,
      triageOutcome: p.triageOutcome ?? null,
      aipConsultationStatus: p.aipConsultationStatus ?? null,
      aipRecommendedDisposition: p.aipRecommendedDisposition ?? null,
      aipConsultationSummary: p.aipConsultationSummary ?? null,
      aipConfidence: p.aipConfidence ?? null,
      aipModel: p.aipModel ?? null,
      matchedOrganizationId: org?.ref.id ?? null,
      matchedOrganizationRef: org?.ref ?? null,
      matchedOrganizationName: org?.properties.name ?? null,
      matchedOpportunityId: opp?.ref.id ?? null,
      matchedOpportunityRef: opp?.ref ?? null,
      matchedOpportunityName: opp?.properties.name ?? null,
      emittedEvidenceId: ev?.ref.id ?? null,
      emittedEvidenceRef: ev?.ref ?? null,
      escalatedDecisionId: dec?.ref.id ?? null,
      escalatedDecisionRef: dec?.ref ?? null,
      revision: row.revision,
    },
    escalatedDecision: dec
      ? {
          id: dec.ref.id,
          ref: dec.ref,
          name: dec.properties.name,
          status: dec.properties.status,
          question: dec.properties.question,
          optionsSummary: dec.properties.optionsSummary ?? null,
        }
      : null,
    organizations,
    activeOpportunities,
  };
}

async function validateCommunicationIntakeConsultation({ intake }, { objects }) {
  const row = await objects.read(intake);
  const p = row.properties;
  const [[org], [ev]] = await allOrSerial([
    () => objects.follow(intake, 'matchedOrganization'),
    () => objects.follow(intake, 'emittedEvidence'),
  ]);

  const base = {
    intakeId: row.ref.id,
    recommendedDisposition: p.aipRecommendedDisposition ?? null,
    aipConfidence: p.aipConfidence ?? null,
    hasMatchedOrganization: Boolean(org),
    hasEmittedEvidence: Boolean(ev && ev.ref.id.startsWith('ev-sales-')),
  };

  if (p.aipConsultationStatus !== 'approved') {
    return { ...base, valid: false, reason: '未在 Scenario 中提交有效的 AIP 会诊状态（aipConsultationStatus 须为 approved）' };
  }
  if (!AIP_DISPOSITIONS.has(p.aipRecommendedDisposition)) {
    return { ...base, valid: false, reason: '缺少合法的 aipRecommendedDisposition 处置建议' };
  }
  if (typeof p.aipConsultationSummary !== 'string' || p.aipConsultationSummary.trim().length < 12) {
    return { ...base, valid: false, reason: 'aipConsultationSummary 摘要为空或过短（至少 12 字）' };
  }
  if (hasSensitivePiiLeak(p.aipConsultationSummary) || hasSensitivePiiLeak(p.proposedNextAction ?? '')) {
    return { ...base, valid: false, reason: 'AIP 会诊摘要或下一步动作包含未脱敏敏感信息' };
  }
  if (typeof p.aipConfidence !== 'number' || !Number.isFinite(p.aipConfidence) || p.aipConfidence < 0 || p.aipConfidence > 100) {
    return { ...base, valid: false, reason: 'aipConfidence 必须为 0-100 数值' };
  }
  if (p.aipRecommendedDisposition === 'submit_sales_signal') {
    if (!org || !['client', 'prospect', 'mixed'].includes(org.properties.orgRole)) {
      return { ...base, valid: false, reason: 'submit_sales_signal 建议必须关联有效的 client/prospect/mixed 组织' };
    }
    if (!ev || !ev.ref.id.startsWith('ev-sales-')) {
      return { ...base, valid: false, reason: 'submit_sales_signal 建议必须已生成 ev-sales-* 待处理商务信号证据' };
    }
  }
  return { ...base, valid: true, reason: null };
}

// ---------------------------------------------------------------------------
// Company ScheduleEvent Actions & Read-Only Query (Company Schedules Only)
// ---------------------------------------------------------------------------

const PERSONAL_SCHEDULE_FORBIDDEN_RE = /^\[(?:私人|个人|private)\]/i;

function makeScheduleEventId(dedupeKey) {
  const cleaned = String(dedupeKey ?? '').trim();
  if (!cleaned || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(cleaned)) {
    throw new Error('dedupeKey 格式不合法');
  }
  const candidate = cleaned.startsWith('evt-') ? cleaned : `evt-${cleaned}`;
  return candidate.slice(0, 80);
}

function assertValidCompanyScheduleFields({ name, startAt, endAt, location, agendaSummary }) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new Error('公司行程名称不能为空');
  if (PERSONAL_SCHEDULE_FORBIDDEN_RE.test(cleanName)) {
    throw new Error('MDNCompany 仅允许登记公司业务行程，私人行程必须物理隔离在本体之外');
  }
  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new Error('公司行程结束时间必须晚于开始时间');
  }
  for (const fieldValue of [cleanName, location, agendaSummary]) {
    if (fieldValue && hasSensitivePiiLeak(String(fieldValue))) {
      throw new Error('公司行程字段包含未脱敏敏感信息（手机号/邮箱/证件号/密钥），已拒绝入账');
    }
  }
}

function recordCompanyScheduleEvent({
  dedupeKey,
  name,
  eventKind,
  startAt,
  endAt,
  sourceChannel,
  ownerPerson,
  status,
  location,
  agendaSummary,
  dataScope,
  organization,
  opportunity,
  project,
  commitment,
  sourceIntake,
  ...provenance
}, context) {
  assertValidCompanyScheduleFields({ name, startAt, endAt, location, agendaSummary });
  const eventId = makeScheduleEventId(dedupeKey);
  const scheduleEvent = ref('ScheduleEvent', eventId);

  return context.edit(scheduleEvent, async graph => {
    await graph.read(ownerPerson);
    if (organization) await graph.read(organization);
    if (opportunity) {
      await graph.read(opportunity);
      if (organization) {
        const oppOrgs = await graph.follow(opportunity, 'organization');
        if (oppOrgs.length > 0 && !oppOrgs.some(item => item.ref.id === organization.id)) {
          throw new Error('公司行程关联的商机与组织归属不一致');
        }
      }
    }
    if (project) await graph.read(project);
    if (commitment) await graph.read(commitment);
    if (sourceIntake) await graph.read(sourceIntake);

    const [prior] = await graph.queryAll({ type: 'ScheduleEvent', where: { id: eventId } });
    if (prior) {
      // Idempotent enrichment & non-terminal reschedule: update schedule time/location/agenda & missing links without violating Machinery
      const patch = {};
      if (!SCHEDULE_EVENT_TERMINAL_STATUSES.has(prior.properties.status)) {
        if (startAt && Date.parse(startAt) !== Date.parse(prior.properties.startAt)) patch.startAt = startAt;
        if (endAt && Date.parse(endAt) !== Date.parse(prior.properties.endAt)) patch.endAt = endAt;
        if (location && location !== prior.properties.location) patch.location = location;
        if (agendaSummary && agendaSummary !== prior.properties.agendaSummary) patch.agendaSummary = agendaSummary;
      }
      if (Object.keys(patch).length > 0) {
        await graph.edit(scheduleEvent, prior.revision, withUpdatedAt(patch));
      }
      const ensureLink = async (linkType, linkName, targetRef) => {
        if (!targetRef) return;
        const existing = await graph.follow(scheduleEvent, linkName);
        if (!existing.some(item => item.ref.id === targetRef.id)) {
          await replaceSingleLink(graph, linkType, linkName, scheduleEvent, targetRef);
        }
      };
      await ensureLink('ScheduleEventOrganization', 'organization', organization);
      await ensureLink('ScheduleEventOpportunity', 'opportunity', opportunity);
      await ensureLink('ScheduleEventProject', 'project', project);
      await ensureLink('ScheduleEventCommitment', 'commitment', commitment);
      await ensureLink('ScheduleEventIntake', 'sourceIntake', sourceIntake);
      return;
    }

    const effectiveStatus = status ?? 'confirmed';
    await graph.create(scheduleEvent, withCreateTimestamps({
      id: eventId,
      name: name.trim(),
      eventKind,
      status: effectiveStatus,
      startAt,
      endAt,
      location,
      agendaSummary,
      sourceChannel,
      calendarSyncState: 'pending',
      dataScope: dataScope ?? 'company_internal',
      dedupeKey,
      sourceSystem: provenance.sourceSystem ?? sourceChannel,
      sourceId: provenance.sourceId ?? dedupeKey,
      sourceVersion: provenance.sourceVersion,
      occurredAt: provenance.occurredAt ?? startAt,
      confirmationState: provenance.confirmationState ?? 'provisional',
    }));

    await linkBatch(graph, [
      { type: 'ScheduleEventOwner', from: scheduleEvent, to: ownerPerson },
      organization && { type: 'ScheduleEventOrganization', from: scheduleEvent, to: organization },
      opportunity && { type: 'ScheduleEventOpportunity', from: scheduleEvent, to: opportunity },
      project && { type: 'ScheduleEventProject', from: scheduleEvent, to: project },
      commitment && { type: 'ScheduleEventCommitment', from: scheduleEvent, to: commitment },
      sourceIntake && { type: 'ScheduleEventIntake', from: scheduleEvent, to: sourceIntake },
    ]);
  });
}

function markScheduleEventSynced({
  scheduleEvent,
  expectedRevision,
  externalCalendarProvider,
  externalCalendarEventId,
  calendarSyncState = 'synced',
}, context) {
  return context.edit(scheduleEvent, async graph => {
    const row = await graph.read(scheduleEvent);
    if (calendarSyncState === 'synced' && !String(externalCalendarEventId ?? '').trim()) {
      throw new Error('标记为 synced 时必须提供外部日历事件 ID（externalCalendarEventId）');
    }
    const currentStatus = row.properties.status;
    const nextStatus =
      calendarSyncState === 'synced' && (currentStatus === 'tentative' || currentStatus === 'confirmed')
        ? 'synced'
        : undefined;
    await graph.edit(scheduleEvent, expectedRevision, withUpdatedAt({
      externalCalendarProvider,
      externalCalendarEventId: externalCalendarEventId?.trim() || undefined,
      calendarSyncState,
      ...(nextStatus ? { status: nextStatus } : {}),
    }));
  });
}

async function canUpdateScheduleEventStatus({ scheduleEvent, status, startAt, endAt }, { objects }) {
  const row = await objects.read(scheduleEvent);
  const current = row.properties.status;
  if (SCHEDULE_EVENT_TERMINAL_STATUSES.has(current)) return false;
  const effectiveStart = startAt ?? row.properties.startAt;
  const effectiveEnd = endAt ?? row.properties.endAt;
  if (!(Date.parse(effectiveEnd) > Date.parse(effectiveStart))) return false;
  if (status === current) {
    return Boolean(startAt || endAt);
  }
  return Boolean(SCHEDULE_EVENT_LEGAL_TRANSITIONS.get(current)?.has(status));
}

function updateScheduleEventStatus({
  scheduleEvent,
  expectedRevision,
  status,
  startAt,
  endAt,
  location,
  agendaSummary,
}, context) {
  return context.edit(scheduleEvent, async graph => {
    const row = await graph.read(scheduleEvent);
    const effectiveStart = startAt ?? row.properties.startAt;
    const effectiveEnd = endAt ?? row.properties.endAt;
    assertValidCompanyScheduleFields({
      name: row.properties.name,
      startAt: effectiveStart,
      endAt: effectiveEnd,
      location: location ?? row.properties.location,
      agendaSummary: agendaSummary ?? row.properties.agendaSummary,
    });
    const statusChanged = status !== row.properties.status;
    await graph.edit(scheduleEvent, expectedRevision, withUpdatedAt({
      ...(statusChanged ? { status } : {}),
      startAt,
      endAt,
      location,
      agendaSummary,
    }));
  });
}

async function listUpcomingCompanySchedules({
  status,
  calendarSyncState,
  fromTime,
  toTime,
  organizationId,
  projectId,
  includeCancelled = false,
} = {}, { objects }) {
  const where = compact({ status, calendarSyncState });
  const events = await objects.queryAll({
    type: 'ScheduleEvent',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });

  const [
    ownersByEvent,
    orgsByEvent,
    oppsByEvent,
    projectsByEvent,
    commitmentsByEvent,
    intakesByEvent,
  ] = await allOrSerial([
    () => batchFollow(objects, events, 'ownerPerson'),
    () => batchFollow(objects, events, 'organization'),
    () => batchFollow(objects, events, 'opportunity'),
    () => batchFollow(objects, events, 'project'),
    () => batchFollow(objects, events, 'commitment'),
    () => batchFollow(objects, events, 'sourceIntake'),
  ]);

  const fromMs = fromTime ? Date.parse(fromTime) : null;
  const toMs = toTime ? Date.parse(toTime) : null;

  let pendingSyncCount = 0;
  let syncedCount = 0;
  const items = [];

  for (const ev of events) {
    const p = ev.properties;
    if (!includeCancelled && !status && p.status === 'cancelled') continue;
    const startMs = Date.parse(p.startAt);
    if (fromMs !== null && Number.isFinite(fromMs) && startMs < fromMs) continue;
    if (toMs !== null && Number.isFinite(toMs) && startMs > toMs) continue;

    const owner = ownersByEvent.get(ev.ref.id)?.[0] ?? null;
    const org = orgsByEvent.get(ev.ref.id)?.[0] ?? null;
    const opp = oppsByEvent.get(ev.ref.id)?.[0] ?? null;
    const proj = projectsByEvent.get(ev.ref.id)?.[0] ?? null;
    const comm = commitmentsByEvent.get(ev.ref.id)?.[0] ?? null;
    const intake = intakesByEvent.get(ev.ref.id)?.[0] ?? null;

    if (organizationId && org?.ref.id !== organizationId) continue;
    if (projectId && proj?.ref.id !== projectId) continue;

    if (p.calendarSyncState === 'pending') pendingSyncCount += 1;
    else if (p.calendarSyncState === 'synced') syncedCount += 1;

    items.push({
      id: ev.ref.id,
      ref: ev.ref,
      name: p.name,
      eventKind: p.eventKind,
      status: p.status,
      startAt: p.startAt,
      endAt: p.endAt,
      location: p.location ?? null,
      agendaSummary: p.agendaSummary ?? null,
      sourceChannel: p.sourceChannel,
      externalCalendarProvider: p.externalCalendarProvider ?? null,
      externalCalendarEventId: p.externalCalendarEventId ?? null,
      calendarSyncState: p.calendarSyncState,
      dataScope: p.dataScope,
      dedupeKey: p.dedupeKey,
      ownerPersonId: owner?.ref.id ?? null,
      ownerPersonRef: owner?.ref ?? null,
      ownerPersonName: owner?.properties.name ?? null,
      organizationId: org?.ref.id ?? null,
      organizationRef: org?.ref ?? null,
      organizationName: org?.properties.name ?? null,
      opportunityId: opp?.ref.id ?? null,
      opportunityRef: opp?.ref ?? null,
      opportunityName: opp?.properties.name ?? null,
      projectId: proj?.ref.id ?? null,
      projectRef: proj?.ref ?? null,
      projectName: proj?.properties.name ?? null,
      commitmentId: comm?.ref.id ?? null,
      commitmentRef: comm?.ref ?? null,
      commitmentName: comm?.properties.name ?? null,
      sourceIntakeId: intake?.ref.id ?? null,
      sourceIntakeRef: intake?.ref ?? null,
      revision: ev.revision,
    });
  }

  items.sort((a, b) => a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id));
  return {
    count: items.length,
    pendingSyncCount,
    syncedCount,
    items,
  };
}

// ---------------------------------------------------------------------------
// Governed External Actions (Feishu + Google Workspace) & Native Foundry Effects
// ---------------------------------------------------------------------------

const TIER1_SELF_OPERATIONS = new Set([
  'calendar_create',
  'calendar_update',
  'calendar_delete',
  'task_create',
  'task_complete',
  'task_reopen',
  'mail_draft',
  'doc_create',
  'drive_create_folder',
]);

const TIER2_HITL_OPERATIONS = new Set([
  'calendar_invite',
  'mail_send',
  'im_send',
  'drive_share',
]);

const CONNECTOR_ALLOWED_OPS = new Map([
  ['feishu_calendar', new Set(['calendar_create', 'calendar_update', 'calendar_delete', 'calendar_invite'])],
  ['feishu_task', new Set(['task_create', 'task_complete', 'task_reopen'])],
  ['feishu_mail', new Set(['mail_draft', 'mail_send'])],
  ['feishu_im', new Set(['im_send'])],
  ['feishu_docs', new Set(['doc_create'])],
  ['feishu_drive', new Set(['drive_create_folder', 'drive_share'])],
  ['gws_calendar', new Set(['calendar_create', 'calendar_update', 'calendar_delete', 'calendar_invite'])],
  ['gws_gmail', new Set(['mail_draft', 'mail_send'])],
  ['gws_drive', new Set(['drive_create_folder', 'drive_share'])],
]);

function makeExternalDispatchId(dedupeKey) {
  const cleaned = String(dedupeKey ?? '').trim();
  if (!cleaned || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(cleaned)) {
    throw new Error('外部动作 dedupeKey 格式不合法');
  }
  const candidate = cleaned.startsWith('ext-') ? cleaned : `ext-${cleaned}`;
  return candidate.slice(0, 80);
}

function resolveEffectHandlerName(connector) {
  return String(connector).startsWith('gws_') ? 'GwsConnectorEffect' : 'FeishuConnectorEffect';
}

function parseAndValidateExternalPayload(connector, operation, payloadJson, expectedTier) {
  const allowedOps = CONNECTOR_ALLOWED_OPS.get(connector);
  if (!allowedOps || !allowedOps.has(operation)) {
    throw new Error(`连接器 ${connector} 不支持操作 ${operation}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(String(payloadJson ?? ''));
  } catch {
    throw new Error('payloadJson 必须是合法的 JSON 对象字符串');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('payloadJson 必须解析为 JSON 对象');
  }
  const hasExternalAttendees =
    (Array.isArray(parsed.attendeeIds) && parsed.attendeeIds.length > 0) ||
    (Array.isArray(parsed.attendees) && parsed.attendees.length > 0);
  if (expectedTier === 'tier1_auto') {
    if (!TIER1_SELF_OPERATIONS.has(operation)) {
      throw new Error(`操作 ${operation} 属于 Tier 2 高风险对外动作，禁止通过 RequestSelfExternalAction 直接执行，必须先走 StageExternalDispatch 审批`);
    }
    if ((operation === 'calendar_create' || operation === 'calendar_update') && hasExternalAttendees) {
      throw new Error('包含外部参会人的日历邀请属于 Tier 2 高风险动作，请改用 StageExternalDispatch(operation="calendar_invite")');
    }
  } else if (expectedTier === 'tier2_hitl') {
    if (!TIER2_HITL_OPERATIONS.has(operation) && !TIER1_SELF_OPERATIONS.has(operation)) {
      throw new Error(`未知外部操作 ${operation}`);
    }
  }
  return parsed;
}

function buildEffectCallbackMeta(dispatchId, scheduleEventId = null, connector = '') {
  const homeDir = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
  const gatewayUrl = (process.env.PUBLIC_URL || process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
  return {
    homeDir,
    gatewayUrl,
    dispatchId,
    scheduleEventId,
    connector,
    receiptAction: 'RecordExternalDispatchReceipt',
  };
}

function requestSelfExternalAction({
  dedupeKey,
  name,
  connector,
  operation,
  targetSummary,
  payloadJson,
  ownerPerson,
  dataScope,
  organization,
  opportunity,
  project,
  scheduleEvent,
  ...provenance
}, context) {
  const parsedPayload = parseAndValidateExternalPayload(connector, operation, payloadJson, 'tier1_auto');
  const cleanName = String(name ?? '').trim();
  if (!cleanName || /^\[(?:私人|个人|private)\]/i.test(cleanName)) {
    throw new Error('MDNCompany 外部动作单仅允许公司业务动作，私人事务须走独立个人本体 PersonalLife');
  }
  const dispatchId = makeExternalDispatchId(dedupeKey);
  const dispatchRef = ref('ExternalDispatch', dispatchId);
  const effectHandler = resolveEffectHandlerName(connector);

  return context.edit(dispatchRef, async graph => {
    await graph.read(ownerPerson);
    if (organization) await graph.read(organization);
    if (opportunity) await graph.read(opportunity);
    if (project) await graph.read(project);
    if (scheduleEvent) await graph.read(scheduleEvent);

    const [prior] = await graph.queryAll({ type: 'ExternalDispatch', where: { id: dispatchId } });
    if (prior) {
      return;
    }

    await graph.create(dispatchRef, withCreateTimestamps({
      id: dispatchId,
      name: cleanName,
      connector,
      operation,
      governanceTier: 'tier1_auto',
      status: 'queued',
      targetSummary: String(targetSummary).trim(),
      payloadJson: JSON.stringify(parsedPayload),
      dataScope: dataScope ?? 'company_internal',
      dedupeKey,
      sourceSystem: provenance.sourceSystem ?? connector,
      sourceId: provenance.sourceId ?? dedupeKey,
      sourceVersion: provenance.sourceVersion,
      occurredAt: provenance.occurredAt,
      confirmationState: provenance.confirmationState ?? 'confirmed',
    }));

    await linkBatch(graph, [
      { type: 'ExternalDispatchOwner', from: dispatchRef, to: ownerPerson },
      organization && { type: 'ExternalDispatchOrganization', from: dispatchRef, to: organization },
      opportunity && { type: 'ExternalDispatchOpportunity', from: dispatchRef, to: opportunity },
      project && { type: 'ExternalDispatchProject', from: dispatchRef, to: project },
      scheduleEvent && { type: 'ExternalDispatchScheduleEvent', from: dispatchRef, to: scheduleEvent },
    ]);

    if (typeof context.deferEffect === 'function' && !context.scenarioEvaluation) {
      context.deferEffect({
        name: `dispatch_${dispatchId}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64),
        handler: effectHandler,
        payload: {
          dispatchId,
          connector,
          operation,
          governanceTier: 'tier1_auto',
          args: parsedPayload,
          callback: buildEffectCallbackMeta(dispatchId, scheduleEvent?.id ?? null, connector),
        },
      });
    }
  });
}

function stageExternalDispatch({
  dedupeKey,
  name,
  connector,
  operation,
  targetSummary,
  payloadJson,
  ownerPerson,
  dataScope,
  organization,
  opportunity,
  project,
  scheduleEvent,
  ...provenance
}, context) {
  const parsedPayload = parseAndValidateExternalPayload(connector, operation, payloadJson, 'tier2_hitl');
  const cleanName = String(name ?? '').trim();
  if (!cleanName || /^\[(?:私人|个人|private)\]/i.test(cleanName)) {
    throw new Error('MDNCompany 外部动作单仅允许公司业务动作，私人事务须走独立个人本体 PersonalLife');
  }
  const dispatchId = makeExternalDispatchId(dedupeKey);
  const dispatchRef = ref('ExternalDispatch', dispatchId);

  return context.edit(dispatchRef, async graph => {
    await graph.read(ownerPerson);
    if (organization) await graph.read(organization);
    if (opportunity) await graph.read(opportunity);
    if (project) await graph.read(project);
    if (scheduleEvent) await graph.read(scheduleEvent);

    const [prior] = await graph.queryAll({ type: 'ExternalDispatch', where: { id: dispatchId } });
    if (prior) return;

    // ZERO deferEffect here — Tier 2 MUST be explicitly approved before any external side effect is enqueued!
    await graph.create(dispatchRef, withCreateTimestamps({
      id: dispatchId,
      name: cleanName,
      connector,
      operation,
      governanceTier: 'tier2_hitl',
      status: 'pending_approval',
      targetSummary: String(targetSummary).trim(),
      payloadJson: JSON.stringify(parsedPayload),
      dataScope: dataScope ?? 'company_internal',
      dedupeKey,
      sourceSystem: provenance.sourceSystem ?? connector,
      sourceId: provenance.sourceId ?? dedupeKey,
      sourceVersion: provenance.sourceVersion,
      occurredAt: provenance.occurredAt,
      confirmationState: provenance.confirmationState ?? 'provisional',
    }));

    await linkBatch(graph, [
      { type: 'ExternalDispatchOwner', from: dispatchRef, to: ownerPerson },
      organization && { type: 'ExternalDispatchOrganization', from: dispatchRef, to: organization },
      opportunity && { type: 'ExternalDispatchOpportunity', from: dispatchRef, to: opportunity },
      project && { type: 'ExternalDispatchProject', from: dispatchRef, to: project },
      scheduleEvent && { type: 'ExternalDispatchScheduleEvent', from: dispatchRef, to: scheduleEvent },
    ]);
  });
}

async function canApproveExternalDispatch({ dispatch }, { objects }) {
  const row = await objects.read(dispatch);
  return row.properties.status === 'pending_approval';
}

function approveExternalDispatch({ dispatch, expectedRevision, approvalNote }, context) {
  return context.edit(dispatch, async graph => {
    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status: 'approved',
      approvalNote: approvalNote ?? `Approved by ${actorId(context)}`,
      confirmationState: 'confirmed',
    }));
  });
}

async function canRejectExternalDispatch({ dispatch }, { objects }) {
  const row = await objects.read(dispatch);
  return row.properties.status === 'pending_approval' || row.properties.status === 'draft';
}

function rejectExternalDispatch({ dispatch, expectedRevision, approvalNote }, context) {
  return context.edit(dispatch, async graph => {
    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status: 'rejected',
      approvalNote,
      confirmationState: 'revoked',
    }));
  });
}

async function canExecuteApprovedExternalDispatch({ dispatch }, { objects }) {
  const row = await objects.read(dispatch);
  return row.properties.status === 'approved';
}

function executeApprovedExternalDispatch({ dispatch, expectedRevision }, context) {
  return context.edit(dispatch, async graph => {
    const row = await graph.read(dispatch);
    if (row.properties.status !== 'approved') {
      throw new Error('外部动作单尚未处于 approved 状态，拒绝执行');
    }
    const [linkedSchedule] = await graph.follow(dispatch, 'scheduleEvent');
    const parsedPayload = JSON.parse(row.properties.payloadJson);
    const effectHandler = resolveEffectHandlerName(row.properties.connector);

    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status: 'queued',
    }));

    if (typeof context.deferEffect === 'function' && !context.scenarioEvaluation) {
      context.deferEffect({
        name: `dispatch_${row.ref.id}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64),
        handler: effectHandler,
        payload: {
          dispatchId: row.ref.id,
          connector: row.properties.connector,
          operation: row.properties.operation,
          governanceTier: row.properties.governanceTier,
          args: parsedPayload,
          callback: buildEffectCallbackMeta(row.ref.id, linkedSchedule?.ref.id ?? null, row.properties.connector),
        },
      });
    }
  });
}

function recordExternalDispatchReceipt({
  dispatch,
  expectedRevision,
  status,
  externalResourceId,
  dispatchReceipt,
}, context) {
  return context.edit(dispatch, async graph => {
    const row = await graph.read(dispatch);
    if (row.properties.status !== 'queued') {
      return;
    }
    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status,
      externalResourceId,
      dispatchReceipt,
    }));

    // Auto-reconcile linked ScheduleEvent when a calendar create/delete effect completes!
    const [linkedSchedule] = await graph.follow(dispatch, 'scheduleEvent');
    if (linkedSchedule && status === 'dispatched') {
      const op = row.properties.operation;
      const provider = row.properties.connector === 'gws_calendar' ? 'google_primary' : 'feishu_primary';
      if ((op === 'calendar_create' || op === 'calendar_invite') && externalResourceId) {
        const curStatus = linkedSchedule.properties.status;
        const nextStatus = curStatus === 'tentative' || curStatus === 'confirmed' ? 'synced' : undefined;
        await graph.edit(linkedSchedule.ref, linkedSchedule.revision, withUpdatedAt({
          externalCalendarProvider: provider,
          externalCalendarEventId: externalResourceId,
          calendarSyncState: 'synced',
          ...(nextStatus ? { status: nextStatus } : {}),
        }));
      } else if (op === 'calendar_delete' && linkedSchedule.properties.status !== 'cancelled' && linkedSchedule.properties.status !== 'completed') {
        await graph.edit(linkedSchedule.ref, linkedSchedule.revision, withUpdatedAt({
          status: 'cancelled',
          calendarSyncState: 'skipped',
        }));
      }
    }
  });
}

async function listExternalDispatches({ connector, governanceTier, status } = {}, { objects }) {
  const where = compact({ connector, governanceTier, status });
  const rows = await objects.queryAll({
    type: 'ExternalDispatch',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  const [ownersByRow, orgsByRow, oppsByRow, projsByRow, schedsByRow] = await allOrSerial([
    () => batchFollow(objects, rows, 'ownerPerson'),
    () => batchFollow(objects, rows, 'organization'),
    () => batchFollow(objects, rows, 'opportunity'),
    () => batchFollow(objects, rows, 'project'),
    () => batchFollow(objects, rows, 'scheduleEvent'),
  ]);

  let pendingApprovalCount = 0;
  let queuedCount = 0;
  let dispatchedCount = 0;
  const items = rows.map(row => {
    const p = row.properties;
    if (p.status === 'pending_approval') pendingApprovalCount += 1;
    else if (p.status === 'queued') queuedCount += 1;
    else if (p.status === 'dispatched') dispatchedCount += 1;
    const owner = ownersByRow.get(row.ref.id)?.[0] ?? null;
    const org = orgsByRow.get(row.ref.id)?.[0] ?? null;
    const opp = oppsByRow.get(row.ref.id)?.[0] ?? null;
    const proj = projsByRow.get(row.ref.id)?.[0] ?? null;
    const sched = schedsByRow.get(row.ref.id)?.[0] ?? null;
    return {
      id: row.ref.id,
      ref: row.ref,
      name: p.name,
      connector: p.connector,
      operation: p.operation,
      governanceTier: p.governanceTier,
      status: p.status,
      targetSummary: p.targetSummary,
      payloadJson: p.payloadJson,
      externalResourceId: p.externalResourceId ?? null,
      approvalNote: p.approvalNote ?? null,
      dispatchReceipt: p.dispatchReceipt ?? null,
      dataScope: p.dataScope,
      dedupeKey: p.dedupeKey,
      ownerPersonId: owner?.ref.id ?? null,
      ownerPersonRef: owner?.ref ?? null,
      organizationId: org?.ref.id ?? null,
      organizationRef: org?.ref ?? null,
      opportunityId: opp?.ref.id ?? null,
      opportunityRef: opp?.ref ?? null,
      projectId: proj?.ref.id ?? null,
      projectRef: proj?.ref ?? null,
      scheduleEventId: sched?.ref.id ?? null,
      scheduleEventRef: sched?.ref ?? null,
      recordedAt: p.recordedAt ?? null,
      updatedAt: p.updatedAt ?? null,
      revision: row.revision,
    };
  });
  items.sort((a, b) => (b.recordedAt ?? '').localeCompare(a.recordedAt ?? '') || a.id.localeCompare(b.id));
  return { count: items.length, pendingApprovalCount, queuedCount, dispatchedCount, items };
}

// ---------------------------------------------------------------------------
// Native Transactional Effect Dispatchers (Executed by Foundry indexer ONLY!)
// ---------------------------------------------------------------------------

function buildConnectorExecEnv() {
  const home = homedir();
  const extraPaths = [
    join(home, '.local', 'bin'),
    join(home, '.nvm', 'versions', 'node', 'v24.11.1', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.hermes', 'node', 'bin'),
  ];
  const current = process.env.PATH ?? '';
  const merged = [...new Set([...current.split(':').filter(Boolean), ...extraPaths])].join(':');
  return {
    ...process.env,
    HOME: process.env.HOME || home,
    PATH: merged,
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
  };
}

function parseJsonBestEffort(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return {};
  try {
    return JSON.parse(s);
  } catch {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try { return JSON.parse(s.slice(a, b + 1)); } catch { return {}; }
    }
    return {};
  }
}

function resolveCallbackOperatorToken(homeDir) {
  if (process.env.MDN_EFFECT_CALLBACK_TOKEN?.trim()) return process.env.MDN_EFFECT_CALLBACK_TOKEN.trim();
  try {
    const tokensPath = join(homeDir, 'tokens.json');
    if (existsSync(tokensPath)) {
      const doc = JSON.parse(readFileSync(tokensPath, 'utf8'));
      const tok = doc?.tokens?.operator?.token ?? null;
      if (typeof tok === 'string' && tok.length >= 16) return tok;
    }
  } catch {
    // ignore
  }
  return null;
}

async function reportDispatchReceipt(callbackMeta, { status, externalResourceId, dispatchReceipt }, signal) {
  if (!callbackMeta || process.env.MDN_EFFECT_CALLBACK_SKIP === '1') return;
  const gatewayUrl = (process.env.MDN_EFFECT_CALLBACK_URL || callbackMeta.gatewayUrl || '').replace(/\/+$/, '');
  const token = resolveCallbackOperatorToken(callbackMeta.homeDir);
  if (!gatewayUrl || !token) return;
  try {
    const queryRes = await fetch(`${gatewayUrl}/ontology/query`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: { type: 'ExternalDispatch', where: { id: callbackMeta.dispatchId } },
      }),
      signal,
    });
    if (!queryRes.ok) return;
    const queryBody = await queryRes.json();
    const row = queryBody?.items?.[0];
    if (!row?.revision) return;
    await fetch(`${gatewayUrl}/ontology/actions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: callbackMeta.receiptAction || 'RecordExternalDispatchReceipt',
        requestId: `eff-rcpt-${callbackMeta.dispatchId}-${row.revision}`,
        input: compact({
          dispatch: { type: 'ExternalDispatch', id: callbackMeta.dispatchId },
          expectedRevision: row.revision,
          status,
          externalResourceId: externalResourceId ? String(externalResourceId).slice(0, 180) : undefined,
          dispatchReceipt: dispatchReceipt ? String(dispatchReceipt).slice(0, 1800) : undefined,
        }),
      }),
      signal,
    });
  } catch {
    // Non-fatal callback error; action_effects table still holds authoritative completion state
  }
}

async function executeBoundFeishuWorkItemCompletion({ workItem, guid }, { signal }) {
  if (workItem?.type !== 'WorkItem' || typeof guid !== 'string' ||
      guid !== approvedFeishuTaskGuid(workItem.id)) return 'canceled';

  const gateway = new URL(process.env.MDN_EFFECT_CALLBACK_URL || 'http://127.0.0.1:4780');
  if (gateway.protocol !== 'http:' || gateway.hostname !== '127.0.0.1' ||
      gateway.username || gateway.password) throw new Error('飞书回写只允许核验本机 Foundry');
  const token = resolveCallbackOperatorToken(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  if (!token) throw new Error('飞书回写缺少工作项回读凭证');
  const isCurrentBinding = async () => {
    const response = await fetch(new URL('/ontology/query', gateway), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: { type: 'WorkItem', where: { sourceSystem: 'feishu_task', sourceId: guid }, limit: 2 } }),
      redirect: 'error',
      signal,
    });
    if (!response.ok) throw new Error('飞书回写无法核验工作项');
    const { items } = await response.json();
    if (!Array.isArray(items)) throw new Error('工作项回读格式无效');
    return items.length === 1 && items[0].ref?.type === workItem.type && items[0].ref?.id === workItem.id &&
      items[0].properties?.sourceSystem === 'feishu_task' && items[0].properties?.sourceId === guid &&
      items[0].properties?.status === 'done';
  };

  const runFeishu = async args => parseJsonBestEffort((await execFileAsync('lark-cli', [
    'task', ...args, '--as', 'user', '--format', 'json',
  ], { env: buildConnectorExecEnv(), timeout: 9000, signal })).stdout);
  const readCompletion = async () => {
    const result = await runFeishu(['tasks', 'get', '--params', JSON.stringify({ task_guid: guid })]);
    const task = result?.data?.task;
    const completion = String(task?.completed_at ?? '');
    if (result?.ok !== true || task?.guid?.toLowerCase() !== guid || !/^(0|[1-9][0-9]*)$/.test(completion)) {
      throw new Error('飞书未返回原任务的有效完成状态');
    }
    return completion !== '0';
  };

  if (!await isCurrentBinding()) return 'canceled';
  if (await readCompletion()) return;
  if (guid !== approvedFeishuTaskGuid(workItem.id) || !await isCurrentBinding()) return 'canceled';
  // Confirm through the original task even if the command lost its response.
  try {
    await runFeishu(['+complete', '--task-id', guid]);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (await readCompletion()) return;
    throw error;
  }
  if (!await readCompletion()) throw new Error('飞书原任务未确认完成');
}

async function executeFeishuConnectorEffect(payload, { idempotencyKey, signal }) {
  const { operation, args = {}, callback } = payload ?? {};
  const env = buildConnectorExecEnv();
  const calId = args.calendarId || 'primary';
  let cliArgs;

  switch (operation) {
    case 'calendar_create':
    case 'calendar_invite': {
      cliArgs = [
        'calendar', '+create', '--as', 'user', '--calendar-id', calId,
        '--summary', String(args.summary ?? ''),
        '--start', String(args.startAt ?? args.start ?? ''),
        '--end', String(args.endAt ?? args.end ?? ''),
      ];
      if (args.description) cliArgs.push('--description', String(args.description));
      if (operation === 'calendar_invite' && Array.isArray(args.attendeeIds) && args.attendeeIds.length > 0) {
        cliArgs.push('--attendee-ids', args.attendeeIds.join(','));
      }
      cliArgs.push('--format', 'json');
      break;
    }
    case 'calendar_update': {
      cliArgs = ['calendar', '+update', '--as', 'user', '--calendar-id', calId, '--event-id', String(args.eventId ?? '')];
      if (args.summary) cliArgs.push('--summary', String(args.summary));
      if (args.startAt && args.endAt) cliArgs.push('--start', String(args.startAt), '--end', String(args.endAt));
      if (args.description) cliArgs.push('--description', String(args.description));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'calendar_delete': {
      cliArgs = [
        'calendar', '+delete', '--as', 'user', '--calendar-id', calId,
        '--event-id', String(args.eventId ?? ''), '--yes', '--format', 'json',
      ];
      break;
    }
    case 'task_create': {
      cliArgs = [
        'task', '+create', '--as', 'user',
        '--summary', String(args.summary ?? ''),
        '--idempotency-key', String(idempotencyKey ?? '').slice(0, 48),
      ];
      if (args.description) cliArgs.push('--description', String(args.description));
      if (args.dueAt || args.due) cliArgs.push('--due', String(args.dueAt ?? args.due));
      if (args.tasklistId) cliArgs.push('--tasklist-id', String(args.tasklistId));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'task_complete': {
      cliArgs = ['task', '+complete', '--as', 'user', '--task-id', String(args.taskId ?? ''), '--format', 'json'];
      break;
    }
    case 'task_reopen': {
      cliArgs = ['task', '+reopen', '--as', 'user', '--task-id', String(args.taskId ?? ''), '--format', 'json'];
      break;
    }
    case 'mail_draft':
    case 'mail_send': {
      cliArgs = [
        'mail', operation === 'mail_send' ? '+send' : '+draft-create', '--as', 'user',
        '--subject', String(args.subject ?? ''),
        '--body', String(args.body ?? ''),
      ];
      const toList = Array.isArray(args.to) ? args.to : (args.to ? [args.to] : []);
      for (const addr of toList) cliArgs.push('--to', String(addr));
      const ccList = Array.isArray(args.cc) ? args.cc : (args.cc ? [args.cc] : []);
      for (const addr of ccList) cliArgs.push('--cc', String(addr));
      if (operation === 'mail_send') cliArgs.push('--confirm-send');
      cliArgs.push('--format', 'json');
      break;
    }
    case 'im_send': {
      cliArgs = ['im', '+messages-send', '--as', 'user'];
      if (args.chatId) cliArgs.push('--chat-id', String(args.chatId));
      else if (args.userId) cliArgs.push('--user-id', String(args.userId));
      else throw new Error('im_send 缺少 chatId 或 userId');
      if (args.markdown) cliArgs.push('--markdown', String(args.markdown));
      else cliArgs.push('--text', String(args.text ?? ''));
      cliArgs.push('--idempotency-key', String(idempotencyKey ?? '').slice(0, 48), '--format', 'json');
      break;
    }
    case 'doc_create': {
      cliArgs = ['docs', '+create', '--as', 'user', '--title', String(args.title ?? '')];
      if (args.content) cliArgs.push('--content', String(args.content));
      if (args.parentToken) cliArgs.push('--parent-token', String(args.parentToken));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'drive_create_folder': {
      cliArgs = ['drive', '+create-folder', '--as', 'user', '--name', String(args.name ?? '')];
      if (args.parentToken) cliArgs.push('--parent-token', String(args.parentToken));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'drive_share': {
      cliArgs = [
        'drive', '+member-add', '--as', 'user',
        '--token', String(args.token ?? ''),
        '--member-id', String(args.memberId ?? ''),
        '--perm', String(args.perm ?? 'view'),
        '--format', 'json',
      ];
      break;
    }
    default:
      throw new Error(`FeishuConnectorEffect 不支持的操作: ${operation}`);
  }

  try {
    const { stdout } = await execFileAsync('lark-cli', cliArgs, { env, timeout: 40_000, signal, maxBuffer: 8 * 1024 * 1024 });
    const parsed = parseJsonBestEffort(stdout);
    const resourceId =
      parsed?.data?.event?.event_id ??
      parsed?.data?.event_id ??
      parsed?.data?.task?.guid ??
      parsed?.data?.guid ??
      parsed?.data?.draft_id ??
      parsed?.data?.message_id ??
      parsed?.data?.document?.document_id ??
      parsed?.data?.document_id ??
      parsed?.data?.token ??
      parsed?.data?.file_token ??
      args.eventId ??
      args.taskId ??
      args.token ??
      `feishu:${operation}:${String(idempotencyKey ?? '').slice(0, 16)}`;
    await reportDispatchReceipt(callback, {
      status: 'dispatched',
      externalResourceId: String(resourceId),
      dispatchReceipt: `Feishu ${operation} succeeded (${String(resourceId)})`,
    }, signal);
    return 'completed';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await reportDispatchReceipt(callback, {
      status: 'failed',
      dispatchReceipt: `Feishu ${operation} failed: ${msg.slice(0, 300)}`,
    }, signal);
    throw err;
  }
}

function buildRawRfc2822Email({ to, cc, subject, body }) {
  const toLine = Array.isArray(to) ? to.join(', ') : String(to ?? '');
  const ccLine = Array.isArray(cc) && cc.length > 0 ? cc.join(', ') : (typeof cc === 'string' && cc ? cc : '');
  const encodedSubj = `=?UTF-8?B?${Buffer.from(String(subject ?? ''), 'utf8').toString('base64')}?=`;
  const headers = [
    `To: ${toLine}`,
    ...(ccLine ? [`Cc: ${ccLine}`] : []),
    `Subject: ${encodedSubj}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
  ];
  const raw = `${headers.join('\r\n')}\r\n\r\n${String(body ?? '')}`;
  return Buffer.from(raw, 'utf8').toString('base64url');
}

async function executeGwsConnectorEffect(payload, { idempotencyKey, signal }) {
  const { operation, args = {}, callback } = payload ?? {};
  const env = buildConnectorExecEnv();
  const bridgePath =
    process.env.MDN_GWS_BRIDGE_PATH ||
    join(homedir(), '.hermes', 'skills', 'productivity', 'google-workspace', 'scripts', 'gws_bridge.py');
  let cliArgs;

  switch (operation) {
    case 'calendar_create':
    case 'calendar_invite': {
      const eventBody = {
        summary: String(args.summary ?? ''),
        description: String(args.description ?? ''),
        start: { dateTime: String(args.startAt ?? args.start ?? ''), timeZone: 'Asia/Shanghai' },
        end: { dateTime: String(args.endAt ?? args.end ?? ''), timeZone: 'Asia/Shanghai' },
        ...(args.location ? { location: String(args.location) } : {}),
        ...(operation === 'calendar_invite' && Array.isArray(args.attendees) && args.attendees.length > 0
          ? { attendees: args.attendees.map(email => (typeof email === 'string' ? { email } : email)) }
          : {}),
      };
      cliArgs = [
        bridgePath, 'calendar', 'events', 'insert',
        '--params', JSON.stringify({ calendarId: args.calendarId || 'primary' }),
        '--json', JSON.stringify(eventBody),
      ];
      break;
    }
    case 'calendar_update': {
      const patchBody = compact({
        summary: args.summary,
        description: args.description,
        location: args.location,
        ...(args.startAt ? { start: { dateTime: String(args.startAt), timeZone: 'Asia/Shanghai' } } : {}),
        ...(args.endAt ? { end: { dateTime: String(args.endAt), timeZone: 'Asia/Shanghai' } } : {}),
      });
      cliArgs = [
        bridgePath, 'calendar', 'events', 'patch',
        '--params', JSON.stringify({ calendarId: args.calendarId || 'primary', eventId: String(args.eventId ?? '') }),
        '--json', JSON.stringify(patchBody),
      ];
      break;
    }
    case 'calendar_delete': {
      cliArgs = [
        bridgePath, 'calendar', 'events', 'delete',
        '--params', JSON.stringify({ calendarId: args.calendarId || 'primary', eventId: String(args.eventId ?? '') }),
      ];
      break;
    }
    case 'mail_draft': {
      const raw = buildRawRfc2822Email(args);
      cliArgs = [
        bridgePath, 'gmail', 'users', 'drafts', 'create',
        '--params', JSON.stringify({ userId: 'me' }),
        '--json', JSON.stringify({ message: { raw } }),
      ];
      break;
    }
    case 'mail_send': {
      const raw = buildRawRfc2822Email(args);
      cliArgs = [
        bridgePath, 'gmail', 'users', 'messages', 'send',
        '--params', JSON.stringify({ userId: 'me' }),
        '--json', JSON.stringify({ raw }),
      ];
      break;
    }
    case 'drive_create_folder': {
      const meta = {
        name: String(args.name ?? ''),
        mimeType: 'application/vnd.google-apps.folder',
        ...(args.parentId ? { parents: [String(args.parentId)] } : {}),
      };
      cliArgs = [bridgePath, 'drive', 'files', 'create', '--json', JSON.stringify(meta)];
      break;
    }
    case 'drive_share': {
      cliArgs = [
        bridgePath, 'drive', 'permissions', 'create',
        '--params', JSON.stringify({ fileId: String(args.fileId ?? '') }),
        '--json', JSON.stringify({
          type: String(args.type ?? 'user'),
          role: String(args.role ?? 'reader'),
          ...(args.emailAddress ? { emailAddress: String(args.emailAddress) } : {}),
        }),
      ];
      break;
    }
    default:
      throw new Error(`GwsConnectorEffect 不支持的操作: ${operation}`);
  }

  try {
    const { stdout } = await execFileAsync('python3', cliArgs, { env, timeout: 40_000, signal, maxBuffer: 8 * 1024 * 1024 });
    const parsed = parseJsonBestEffort(stdout);
    const resourceId =
      parsed?.id ??
      parsed?.message?.id ??
      parsed?.eventId ??
      args.eventId ??
      args.fileId ??
      `gws:${operation}:${String(idempotencyKey ?? '').slice(0, 16)}`;
    await reportDispatchReceipt(callback, {
      status: 'dispatched',
      externalResourceId: String(resourceId),
      dispatchReceipt: `GWS ${operation} succeeded (${String(resourceId)})`,
    }, signal);
    return 'completed';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await reportDispatchReceipt(callback, {
      status: 'failed',
      dispatchReceipt: `GWS ${operation} failed: ${msg.slice(0, 300)}`,
    }, signal);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Foundry 0.10.0 Native AIP AgentDriver (OpenAI-Compatible / DeepSeek 4.1 Flash)
// ---------------------------------------------------------------------------

const COGNITIVE_TOOL_JSON_SCHEMAS = Object.freeze({
  evaluate_function: {
    type: 'object',
    properties: {
      function: { type: 'string', description: 'Published read-only Ontology Function apiName' },
      scenarioId: { type: 'string', description: 'Assigned Scenario UUID' },
      input: { type: 'object', description: 'Function input parameters object', additionalProperties: true },
    },
    required: ['function', 'input'],
    additionalProperties: false,
  },
  apply_action: {
    type: 'object',
    properties: {
      action: { type: 'string', description: 'Published Ontology Action apiName' },
      scenarioId: { type: 'string', description: 'Assigned Scenario UUID' },
      input: { type: 'object', description: 'Action input parameters object', additionalProperties: true },
    },
    required: ['action', 'input'],
    additionalProperties: false,
  },
  submit_workflow_proposal: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
});

const AIP_CONSULTATION_SYSTEM_PROMPT = [
  '你是 ManDoNothing（Operation Front）企业本体 MDNCompany 的受控 AIP 认知会诊助手，运行在 Foundry 隔离 Scenario 沙箱内。',
  '你的职责是对已通过前置滤网、但存在歧义或需结合企业上下文判断的跨渠道沟通线索单（CommunicationIntake）完成严谨的中文商业会诊，并将提案提交独立审阅人把关。',
  '严格遵守以下执行顺序与约束：',
  '1. 所有 evaluate_function 和 apply_action 调用都必须携带用户载荷中提供的 scenarioId。',
  '2. 第一步：先调用 evaluate_function，function="GetCommunicationIntakeContext"，input={"intake": <用户载荷中的 object>}，读取该沟通线索单及其关联对象、当前所有 CRM 客户组织与活跃商机。',
  '3. 第二步：结合 ManDoNothing 的真实客户与活跃商机列表做审慎判断：',
  '   - archive_noise：确认是公开技术/开发者交流群、社区互助、广告推销、非我方卖方商务互动，或虽为既有/过往客户组织人员但正文明显仅为日常闲聊、寒暄、口语碎片（无明确业务诉求、无方案/报价/交付故障指向且 opp/delivery 评分极低）时，应果断建议归档噪音，不要仅因对方是老客户人员就机械保留待决制造无效待办；',
  '   - submit_sales_signal：当能明确匹配 organizations 中的真实 client/prospect/mixed 客户组织，且存在可推进的真实商务或售前动作时选用——不仅包括报价、方案、试点、SOW、签约，也包括客户要求在公司简介/官网（ManDoNothing Page）补充行业定制化介绍、专项方案材料（PDF / HTML）、行业案例或实施方法论说明等明确售前物料跟进诉求；选用时必须传入正确的 matchedOrganization（以及对应的 matchedOpportunity 和具体可执行的 proposedNextAction，例如产出某行业专项 PDF/HTML 介绍并同步更新 ManDoNothing 官网内容）；',
  '   - escalate_delivery_issue：仅当已建档客户明确报告我方交付系统的故障/报错/验收阻塞时选用；',
  '   - keep_decision_pending：仅当消息存在明确的潜在业务/合作议题或待拍板事项、但上下文尚不足以推进商机阶段、确需负责人人工介入确认时选用；纯日常聊天碎片不选此项。',
  '4. 第三步：调用一次 apply_action，action="ProposeCommunicationIntakeConsultation"，在 input 中传入 intake、recommendedDisposition、consultationSummary（中文简洁结论与依据，至少 20 字，严禁包含手机号/邮箱/身份证/密钥）、aipConfidence（0-100 整数）以及可选的 matchedOrganization / matchedOpportunity / proposedNextAction。',
  '5. 第四步：apply_action 成功后，立即调用 submit_workflow_proposal（参数 {}）完成提案提交。不要在提交后继续额外调用工具。',
].join('\n');

function createDeepSeekAgentDriver() {
  const cfg = resolveAipDriverConfig();
  return {
    provider: cfg.provider,
    model: cfg.model,
    async run(prompt, tools, signal) {
      const liveCfg = resolveAipDriverConfig();
      if (!liveCfg.apiKey) {
        throw new Error(
          'Missing DeepSeek API key for MDNCompany AIP AgentDriver (set MDN_AIP_API_KEY / DEEPSEEK_API_KEY in ~/.mdn-company/env or ~/.hermes/.env)',
        );
      }

      const openAiTools = [...tools.entries()].map(([toolName, toolDef]) => ({
        type: 'function',
        function: {
          name: toolName,
          description: toolDef.description,
          parameters: COGNITIVE_TOOL_JSON_SCHEMAS[toolName] ?? {
            type: 'object',
            additionalProperties: true,
          },
        },
      }));

      const messages = [
        { role: 'system', content: AIP_CONSULTATION_SYSTEM_PROMPT },
        { role: 'user', content: prompt },
      ];

      const maxTurns = Math.max(4, Math.min(20, Number(process.env.MDN_AIP_MAX_TURNS ?? 10) || 10));
      for (let turn = 0; turn < maxTurns; turn += 1) {
        signal.throwIfAborted();
        const res = await fetch(`${liveCfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${liveCfg.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: liveCfg.model,
            messages,
            tools: openAiTools,
            tool_choice: 'auto',
            temperature: 0.1,
          }),
          signal,
        });
        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          throw new Error(`DeepSeek AIP API HTTP ${res.status}: ${errBody.slice(0, 300)}`);
        }
        const payload = await res.json();
        const message = payload?.choices?.[0]?.message;
        if (!message) {
          throw new Error('DeepSeek AIP API returned empty completion message');
        }

        const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
        messages.push({
          role: 'assistant',
          content: message.content ?? null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        });

        if (toolCalls.length === 0) {
          if (turn < maxTurns - 1) {
            messages.push({
              role: 'user',
              content:
                '请使用工具完成操作：先调 evaluate_function(GetCommunicationIntakeContext)，再调 apply_action(ProposeCommunicationIntakeConsultation)，最后调 submit_workflow_proposal({})。',
            });
            continue;
          }
          return;
        }

        // Cognitive tools MUST execute sequentially (Foundry rejects concurrent cognitive tool calls)
        for (const call of toolCalls) {
          signal.throwIfAborted();
          const toolName = call?.function?.name;
          const tool = tools.get(toolName);
          let parsedArgs = {};
          let toolResult;
          if (!tool) {
            toolResult = { error: `Unknown tool: ${toolName}` };
          } else {
            try {
              const rawArgs = call?.function?.arguments;
              parsedArgs = typeof rawArgs === 'string' && rawArgs.trim() ? JSON.parse(rawArgs) : {};
              toolResult = await tool.invoke(parsedArgs);
            } catch (err) {
              toolResult = { error: err instanceof Error ? err.message : String(err) };
            }
          }
          if (toolResult && typeof toolResult === 'object' && toolResult.completed === true) {
            return;
          }
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify(toolResult ?? null),
          });
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Module Registration
// ---------------------------------------------------------------------------

export function register() {
  const evalEntries = [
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

    // CRM master data: manual registration, profile editing, link-only sync & org merge
    ['RegisterOrganization', registerOrganization],
    ['CanRegisterOrganization', canRegisterOrganization],
    ['UpdateOrganizationProfile', updateOrganizationProfile],
    ['CanUpdateOrganizationProfile', canUpdateOrganizationProfile],
    ['MergeOrganizations', mergeOrganizations],
    ['CanMergeOrganizations', canMergeOrganizations],
    ['RegisterPerson', registerPerson],
    ['CanRegisterPerson', canRegisterPerson],
    ['UpdatePersonProfile', updatePersonProfile],
    ['CanUpdatePersonProfile', canUpdatePersonProfile],
    ['LinkCrmRelationships', linkCrmRelationships],
    ['CanLinkCrmRelationships', canLinkCrmRelationships],
    ['RecordOpportunity', recordOpportunity],
    ['AdvanceOpportunityStage', advanceOpportunityStage],
    ['CanAdvanceOpportunityStage', canAdvanceOpportunityStage],
    ['UpdateOpportunityDetails', updateOpportunityDetails],
    ['CanUpdateOpportunityDetails', canUpdateOpportunityDetails],
    ['RecordEvidence', recordEvidence],
    ['SubmitCrmSalesSignal', submitCrmSalesSignal],
    ['ApplyCrmSalesSignal', applyCrmSalesSignal],
    ['IngestCommunicationIntake', ingestCommunicationIntake],
    ['TriageCommunicationIntake', triageCommunicationIntake],
    ['ProposeCommunicationIntakeConsultation', proposeCommunicationIntakeConsultation],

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

    // Executive read-only query functions
    ['ListPendingDecisions', listPendingDecisions],
    ['ListAttentionCommitments', listAttentionCommitments],
    ['ListActiveOpportunities', listActiveOpportunities],
    ['ListPendingAcceptances', listPendingAcceptances],
    ['ListOwnedProductsAndAssets', listOwnedProductsAndAssets],
    ['GetExecutiveOverview', getExecutiveOverview],
    ['GetExecutiveOverviewIncludingRestricted', getExecutiveOverviewIncludingRestricted],
    ['ListPendingCommunicationIntakes', listPendingCommunicationIntakes],
    ['GetCommunicationIntakeContext', getCommunicationIntakeContext],
    ['ValidateCommunicationIntakeConsultation', validateCommunicationIntakeConsultation],

    // Company ScheduleEvent actions, guard & read-only query
    ['RecordCompanyScheduleEvent', recordCompanyScheduleEvent],
    ['MarkScheduleEventSynced', markScheduleEventSynced],
    ['UpdateScheduleEventStatus', updateScheduleEventStatus],
    ['CanUpdateScheduleEventStatus', canUpdateScheduleEventStatus],
    ['ListUpcomingCompanySchedules', listUpcomingCompanySchedules],

    // Governed External Actions (Feishu + Google Workspace via Foundry action_effects)
    ['RequestSelfExternalAction', requestSelfExternalAction],
    ['StageExternalDispatch', stageExternalDispatch],
    ['ApproveExternalDispatch', approveExternalDispatch],
    ['CanApproveExternalDispatch', canApproveExternalDispatch],
    ['RejectExternalDispatch', rejectExternalDispatch],
    ['CanRejectExternalDispatch', canRejectExternalDispatch],
    ['ExecuteApprovedExternalDispatch', executeApprovedExternalDispatch],
    ['CanExecuteApprovedExternalDispatch', canExecuteApprovedExternalDispatch],
    ['RecordExternalDispatchReceipt', recordExternalDispatchReceipt],
    ['ListExternalDispatches', listExternalDispatches],
  ].map(([name, fn]) => [name, withScenarioEvaluation(fn)]);

  return {
    driver: () => createDeepSeekAgentDriver(),
    effects: new Map([
      ['FeishuConnectorEffect', executeFeishuConnectorEffect],
      ['CompleteBoundFeishuWorkItem', executeBoundFeishuWorkItemCompletion],
      ['GwsConnectorEffect', executeGwsConnectorEffect],
    ]),
    handlers: new Map([
      ...evalEntries,
      // Backing Data Source readers (CRM Organization & Person only — NOT marked scenarioEvaluation)
      ['ReadCrmOrganizationSnapshot', makeCrmSnapshotReader()],
      ['ReadCrmPersonSnapshot', makeCrmSnapshotReader()],
    ]),
    sources: new Map([
      ['CrmOrganizationSource', makeCrmSourceProjection('Organization', [
        'id', 'name', 'orgRole', 'aliases', 'partnerType', 'customerStatus', 'partnerStatus',
        'industry', 'sourceChannel', 'customerType', 'cooperationMode', 'notes',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
      ])],
      ['CrmPersonSource', makeCrmSourceProjection('Person', [
        'id', 'name', 'roleTitle', 'contactValidity', 'channelRef',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
      ])],
    ]),
  };
}
