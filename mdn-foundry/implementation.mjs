import { createHash } from 'node:crypto';

const ref = (type, id) => ({ type, id });
const link = (graph, type, from, to) => graph.link({ type, from, to });
const nowIso = () => new Date().toISOString();

function compact(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function withRecordedAt(fields) {
  return compact({ ...fields, recordedAt: fields.recordedAt ?? nowIso() });
}

function summaryDedupeKey({ sourceInstallation, sourceOntology, sourceObjectId, summaryVersion }) {
  return `${sourceInstallation}::${sourceOntology}::${sourceObjectId}::${summaryVersion}`;
}

function deterministicSummaryId(dedupeKey) {
  return 'ps-' + createHash('sha256').update(dedupeKey).digest('hex').slice(0, 24);
}

async function addEvidence(graph, id, name, kind, source) {
  const evidence = ref('Evidence', id);
  await graph.create(evidence, compact({ id, name, kind, ...source, recordedAt: nowIso() }));
  return evidence;
}

// ---------------------------------------------------------------------------
// 0.1.0 preserved core delivery actions & guards
// ---------------------------------------------------------------------------

function registerProject(input, context) {
  const { clientOrganization, originOpportunity, ...fields } = input;
  const project = ref('Project', fields.id);
  const properties = withRecordedAt({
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
    await graph.create(project, properties);
    if (clientOrganization) await link(graph, 'ProjectOrganization', project, clientOrganization);
    if (originOpportunity) await link(graph, 'ProjectOpportunity', project, originOpportunity);
  });
}

function recordCommitment({ project, criterion, scopeEvidence, ...fields }, context) {
  const commitment = ref('Commitment', fields.id);
  const standard = ref('AcceptanceCriterion', fields.id);
  return context.edit(commitment, async graph => {
    await graph.create(commitment, withRecordedAt({ ...fields, state: 'open' }));
    await graph.create(standard, { id: standard.id, name: '约定验收标准', requirement: criterion });
    const source = await addEvidence(graph, 'scope:' + fields.id, '范围确认来源', 'confirmed_scope', scopeEvidence);
    await link(graph, 'CommitmentProject', commitment, project);
    await link(graph, 'CriterionCommitment', standard, commitment);
    await link(graph, 'CommitmentScopeEvidence', commitment, source);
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
    await graph.edit(commitment, expectedRevision, { state: 'in_review', currentDeliveryId: delivery.id });
    await graph.create(delivery, { id: delivery.id, name, artifactRef, version, submittedAgainstRevision: expectedRevision });
    const source = await addEvidence(graph, 'verification:' + delivery.id, '版本内部验证', 'internal_verification', verification);
    await link(graph, 'DeliveryCommitment', delivery, commitment);
    await link(graph, 'DeliveryVerification', delivery, source);
  });
}

async function canRecordAcceptance({ commitment, delivery, decisionEvidence }, { objects }) {
  const { properties } = await objects.read(commitment);
  if (properties.state !== 'in_review' || properties.currentDeliveryId !== delivery.id) return false;
  const [verification] = await objects.follow(delivery, 'verification');
  return Boolean(verification && (
    decisionEvidence.sourceRef !== verification.properties.sourceRef ||
    decisionEvidence.sourceVersion !== verification.properties.sourceVersion
  ));
}

function recordAcceptance({ commitment, expectedRevision, delivery, result, reviewer, authorityBasis, decisionEvidence }, context) {
  const review = ref('AcceptanceReview', delivery.id);
  return context.edit(review, async graph => {
    const [criterion] = await graph.follow(commitment, 'criterion');
    if (!criterion) throw new Error('找不到承诺的验收标准');
    await graph.edit(commitment, expectedRevision, { state: result === 'accepted' ? 'fulfilled' : 'needs_changes' });
    await graph.create(review, { id: review.id, name: '交付验收结论', result, reviewer, authorityBasis, recordedBy: context.principal.owner });
    const source = await addEvidence(graph, 'decision:' + delivery.id, '验收记录来源', 'acceptance_decision', decisionEvidence);
    await link(graph, 'ReviewDelivery', review, delivery);
    await link(graph, 'ReviewCriterion', review, criterion.ref);
    await link(graph, 'ReviewEvidence', review, source);
  });
}

// ---------------------------------------------------------------------------
// 0.2.0 project dimensions & CRM actions
// ---------------------------------------------------------------------------

function updateProjectDimensions({ project, expectedRevision, ...updates }, context) {
  const patch = compact(updates);
  return context.edit(project, async graph => {
    await graph.edit(project, expectedRevision, { ...patch, recordedAt: nowIso() });
  });
}

function registerOrganization(input, context) {
  const organization = ref('Organization', input.id);
  return context.edit(organization, graph => graph.create(organization, withRecordedAt(input)));
}

function registerPerson({ organization, ...fields }, context) {
  const person = ref('Person', fields.id);
  return context.edit(person, async graph => {
    if (organization) await graph.read(organization);
    await graph.create(person, withRecordedAt(fields));
    if (organization) await link(graph, 'PersonOrganization', person, organization);
  });
}

function recordOpportunity({ organization, primaryContact, ...fields }, context) {
  const opportunity = ref('Opportunity', fields.id);
  return context.edit(opportunity, async graph => {
    if (organization) await graph.read(organization);
    if (primaryContact) await graph.read(primaryContact);
    await graph.create(opportunity, withRecordedAt(fields));
    if (organization) await link(graph, 'OpportunityOrganization', opportunity, organization);
    if (primaryContact) await link(graph, 'OpportunityPrimaryContact', opportunity, primaryContact);
  });
}

async function canAdvanceOpportunityStage({ opportunity, stage }, { objects }) {
  const { properties } = await objects.read(opportunity);
  if (['won', 'lost'].includes(properties.stage)) return false;
  return properties.stage !== stage;
}

function advanceOpportunityStage({ opportunity, expectedRevision, ...updates }, context) {
  return context.edit(opportunity, async graph => {
    await graph.edit(opportunity, expectedRevision, compact({ ...updates, recordedAt: nowIso() }));
  });
}

// ---------------------------------------------------------------------------
// 0.2.0 execution, dependency & decision actions
// ---------------------------------------------------------------------------

function recordWorkItem({ project, commitment, status = 'todo', ...fields }, context) {
  const workItem = ref('WorkItem', fields.id);
  return context.edit(workItem, async graph => {
    if (commitment) await graph.read(commitment);
    await graph.create(workItem, withRecordedAt({ ...fields, status }));
    await link(graph, 'WorkItemProject', workItem, project);
    if (commitment) await link(graph, 'WorkItemCommitment', workItem, commitment);
  });
}

function updateWorkItemStatus({ workItem, expectedRevision, ...updates }, context) {
  return context.edit(workItem, async graph => {
    await graph.edit(workItem, expectedRevision, compact({ ...updates, recordedAt: nowIso() }));
  });
}

function recordDependency({ project, blockedCommitment, blockedWorkItem, ...fields }, context) {
  const dependency = ref('Dependency', fields.id);
  return context.edit(dependency, async graph => {
    if (project) await graph.read(project);
    if (blockedCommitment) await graph.read(blockedCommitment);
    if (blockedWorkItem) await graph.read(blockedWorkItem);
    await graph.create(dependency, withRecordedAt({ ...fields, status: 'active' }));
    if (project) await link(graph, 'DependencyProject', dependency, project);
    if (blockedCommitment) await link(graph, 'DependencyBlockedCommitment', dependency, blockedCommitment);
    if (blockedWorkItem) await link(graph, 'DependencyBlockedWorkItem', dependency, blockedWorkItem);
  });
}

async function canResolveDependency({ dependency }, { objects }) {
  const { properties } = await objects.read(dependency);
  return properties.status === 'active';
}

function resolveDependency({ dependency, expectedRevision, status, resolutionNote }, context) {
  return context.edit(dependency, async graph => {
    await graph.edit(dependency, expectedRevision, compact({
      status,
      resolvedAt: nowIso(),
      resolutionNote,
      recordedAt: nowIso(),
    }));
  });
}

function recordDecision({ project, ...fields }, context) {
  const decision = ref('Decision', fields.id);
  return context.edit(decision, async graph => {
    await graph.create(decision, withRecordedAt({ ...fields, status: 'pending' }));
    if (project) {
      await graph.read(project);
      await link(graph, 'DecisionProject', decision, project);
    }
  });
}

async function canResolveDecision({ decision, status }, { objects }) {
  const { properties } = await objects.read(decision);
  if (status === 'decided') return properties.status === 'pending';
  if (status === 'superseded') return properties.status === 'pending' || properties.status === 'decided';
  return false;
}

function resolveDecision({ decision, expectedRevision, status, decisionOutcome, rationale, supersededById, basisEvidence }, context) {
  return context.edit(decision, async graph => {
    await graph.edit(decision, expectedRevision, compact({
      status,
      decisionOutcome,
      rationale,
      supersededById,
      decidedAt: nowIso(),
      decidedBy: context.principal.owner,
      recordedAt: nowIso(),
    }));
    if (basisEvidence) {
      const [previousEvidence] = await graph.follow(decision, 'basisEvidence');
      if (previousEvidence) {
        await graph.unlink({ type: 'DecisionEvidence', from: decision, to: previousEvidence.ref });
      }
      const evidenceId = 'decision-basis:' + decision.id + ':' + expectedRevision;
      const source = await addEvidence(graph, evidenceId, '决定依据来源', 'confirmed_scope', basisEvidence);
      await link(graph, 'DecisionEvidence', decision, source);
    }
  });
}

// ---------------------------------------------------------------------------
// 0.2.0 assets, federated project summaries & commercial milestones
// ---------------------------------------------------------------------------

function registerAsset({ project, ...fields }, context) {
  const asset = ref('Asset', fields.id);
  return context.edit(asset, async graph => {
    if (project) await graph.read(project);
    await graph.create(asset, withRecordedAt(fields));
    if (project) await link(graph, 'AssetProject', asset, project);
  });
}

async function canPublishProjectSummary(input, { objects }) {
  const dedupeKey = summaryDedupeKey(input);
  const existing = await objects.queryAll({ type: 'ProjectSummary', where: { dedupeKey } });
  return existing.length === 0;
}

function publishProjectSummary({ id, project, supersedesId, ...fields }, context) {
  const dedupeKey = summaryDedupeKey(fields);
  const summaryId = id ?? deterministicSummaryId(dedupeKey);
  const summary = ref('ProjectSummary', summaryId);
  return context.edit(summary, async graph => {
    if (project) await graph.read(project);
    if (supersedesId) {
      const prior = await graph.read(ref('ProjectSummary', supersedesId));
      if (prior.properties.status === 'active') {
        await graph.edit(prior.ref, prior.revision, { status: 'stale', recordedAt: nowIso() });
      }
    }
    await graph.create(summary, compact({
      id: summaryId,
      ...fields,
      dedupeKey,
      supersedesId,
      status: 'active',
      recordedAt: nowIso(),
    }));
    if (project) await link(graph, 'ProjectSummaryProject', summary, project);
  });
}

async function canMarkProjectSummaryStale({ summary }, { objects }) {
  const { properties } = await objects.read(summary);
  return properties.status === 'active';
}

function markProjectSummaryStale({ summary, expectedRevision }, context) {
  return context.edit(summary, async graph => {
    await graph.edit(summary, expectedRevision, { status: 'stale', recordedAt: nowIso() });
  });
}

async function canRevokeProjectSummary({ summary }, { objects }) {
  const { properties } = await objects.read(summary);
  return properties.status !== 'revoked';
}

function revokeProjectSummary({ summary, expectedRevision, revocationReason }, context) {
  return context.edit(summary, async graph => {
    await graph.edit(summary, expectedRevision, {
      status: 'revoked',
      revocationReason,
      recordedAt: nowIso(),
    });
  });
}

function recordCommercialMilestone({ project, commitment, requiresAcceptedCommitment, ...fields }, context) {
  const milestone = ref('CommercialMilestone', fields.id);
  const needsAcceptance = requiresAcceptedCommitment ?? Boolean(commitment);
  return context.edit(milestone, async graph => {
    if (commitment) await graph.read(commitment);
    await graph.create(milestone, withRecordedAt({
      ...fields,
      status: 'scheduled',
      requiresAcceptedCommitment: needsAcceptance,
    }));
    await link(graph, 'CommercialMilestoneProject', milestone, project);
    if (commitment) await link(graph, 'CommercialMilestoneCommitment', milestone, commitment);
  });
}

async function canAdvanceCommercialMilestone({ milestone, status }, { objects }) {
  const { properties } = await objects.read(milestone);
  if (['paid', 'waived'].includes(properties.status)) return false;
  if (properties.status === status) return false;
  if (['trigger_met', 'invoiced', 'paid'].includes(status) && properties.requiresAcceptedCommitment) {
    const [commitment] = await objects.follow(milestone, 'commitment');
    if (!commitment || commitment.properties.state !== 'fulfilled' || !commitment.properties.currentDeliveryId) {
      return false;
    }
    const delivery = ref('DeliverableVersion', commitment.properties.currentDeliveryId);
    const [review] = await objects.follow(delivery, 'review');
    if (!review || review.properties.result !== 'accepted') return false;
  }
  return true;
}

function advanceCommercialMilestone({ milestone, expectedRevision, status, invoiceRef, paymentEvidenceRef, paymentReceipt }, context) {
  return context.edit(milestone, async graph => {
    if (status === 'paid' && !paymentReceipt && !paymentEvidenceRef) {
      throw new Error('标记已收款需要提供收款凭证引用或收款证据');
    }
    await graph.edit(milestone, expectedRevision, compact({
      status,
      invoiceRef,
      paymentEvidenceRef: paymentEvidenceRef ?? paymentReceipt?.sourceRef,
      recordedAt: nowIso(),
    }));
    if (paymentReceipt) {
      const receipt = await addEvidence(
        graph,
        'billing-receipt:' + milestone.id + ':' + expectedRevision,
        '商业节点收款凭证',
        'billing_receipt',
        paymentReceipt,
      );
      await link(graph, 'CommercialMilestoneReceipt', milestone, receipt);
    }
  });
}

// ---------------------------------------------------------------------------
// 0.2.0 read-only executive dashboard query Functions (5 core questions + overview)
// ---------------------------------------------------------------------------

async function listPendingDecisions({ projectId } = {}, { objects }) {
  const decisions = await objects.queryAll({ type: 'Decision', where: { status: 'pending' } });
  const items = [];
  for (const decision of decisions) {
    const [project] = await objects.follow(decision.ref, 'project');
    const linkedProjectId = project?.ref.id ?? null;
    if (projectId && linkedProjectId !== projectId) continue;
    items.push({
      id: decision.ref.id,
      name: decision.properties.name,
      question: decision.properties.question,
      decider: decision.properties.decider,
      affectedScope: decision.properties.affectedScope,
      status: decision.properties.status,
      dueAt: decision.properties.dueAt ?? null,
      projectId: linkedProjectId,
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

  const blockersByCommitment = new Map();
  for (const dep of activeDeps) {
    const summary = {
      id: dep.ref.id,
      name: dep.properties.name,
      kind: dep.properties.kind,
      reason: dep.properties.reason,
      blockerOwner: dep.properties.blockerOwner ?? null,
    };
    const targets = new Set();
    if (dep.properties.blockingTargetType === 'Commitment') targets.add(dep.properties.blockingTargetId);
    const [linkedCommitment] = await objects.follow(dep.ref, 'blockedCommitment');
    if (linkedCommitment) targets.add(linkedCommitment.ref.id);
    for (const targetId of targets) {
      const list = blockersByCommitment.get(targetId) ?? [];
      list.push(summary);
      blockersByCommitment.set(targetId, list);
    }
  }

  const items = [];
  for (const commitment of commitments) {
    if (commitment.properties.state === 'fulfilled') continue;
    const [project] = await objects.follow(commitment.ref, 'project');
    const linkedProjectId = project?.ref.id ?? null;
    if (projectId && linkedProjectId !== projectId) continue;
    const activeBlockers = blockersByCommitment.get(commitment.ref.id) ?? [];
    const dueAt = commitment.properties.dueAt ?? null;
    const isBlocked = activeBlockers.length > 0;
    const isDueSoon = Boolean(dueAt && Date.parse(dueAt) <= horizonMs);
    items.push({
      id: commitment.ref.id,
      name: commitment.properties.name,
      projectId: linkedProjectId,
      recipient: commitment.properties.recipient,
      primaryOwner: commitment.properties.primaryOwner,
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
  const opportunities = await objects.queryAll({ type: 'Opportunity', ...(stage ? { where: { stage } } : {}) });
  const items = [];
  let totalAmountUsd = 0;
  for (const opp of opportunities) {
    if (!stage && ['won', 'lost'].includes(opp.properties.stage)) continue;
    if (owner && opp.properties.primaryOwner !== owner) continue;
    const [org] = await objects.follow(opp.ref, 'organization');
    const amountUsd = opp.properties.amountUsd ?? null;
    if (typeof amountUsd === 'number') totalAmountUsd += amountUsd;
    items.push({
      id: opp.ref.id,
      name: opp.properties.name,
      stage: opp.properties.stage,
      primaryOwner: opp.properties.primaryOwner,
      organizationId: org?.ref.id ?? null,
      organizationName: org?.properties.name ?? null,
      amountUsd,
      currency: opp.properties.currency ?? null,
      pricingStatus: opp.properties.pricingStatus ?? null,
      winRate: opp.properties.winRate ?? null,
      nextAction: opp.properties.nextAction ?? null,
      nextActionDue: opp.properties.nextActionDue ?? null,
      sourceSystem: opp.properties.sourceSystem ?? null,
      sourceId: opp.properties.sourceId ?? null,
    });
  }
  items.sort((a, b) => (b.amountUsd ?? -1) - (a.amountUsd ?? -1) || a.id.localeCompare(b.id));
  return { count: items.length, totalAmountUsd, items };
}

async function listPendingAcceptances({ projectId } = {}, { objects }) {
  const commitments = await objects.queryAll({ type: 'Commitment', where: { state: 'in_review' } });
  const items = [];
  for (const commitment of commitments) {
    const [project] = await objects.follow(commitment.ref, 'project');
    const linkedProjectId = project?.ref.id ?? null;
    if (projectId && linkedProjectId !== projectId) continue;
    const currentDeliveryId = commitment.properties.currentDeliveryId;
    if (!currentDeliveryId) continue;
    const delivery = await objects.read(ref('DeliverableVersion', currentDeliveryId));
    const [review] = await objects.follow(delivery.ref, 'review');
    if (review) continue;
    const [verification] = await objects.follow(delivery.ref, 'verification');
    items.push({
      commitmentId: commitment.ref.id,
      commitmentName: commitment.properties.name,
      projectId: linkedProjectId,
      recipient: commitment.properties.recipient,
      primaryOwner: commitment.properties.primaryOwner,
      deliveryId: delivery.ref.id,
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

  const assetCountByProject = new Map();
  const assets = [];
  for (const asset of allAssets) {
    const [project] = await objects.follow(asset.ref, 'project');
    const linkedProjectId = project?.ref.id ?? null;
    if (linkedProjectId) {
      assetCountByProject.set(linkedProjectId, (assetCountByProject.get(linkedProjectId) ?? 0) + 1);
    }
    if (assetKind && asset.properties.assetKind !== assetKind) continue;
    if (reuseScope && asset.properties.reuseScope !== reuseScope) continue;
    assets.push({
      id: asset.ref.id,
      name: asset.properties.name,
      assetKind: asset.properties.assetKind,
      version: asset.properties.version,
      owner: asset.properties.owner,
      maintainer: asset.properties.maintainer,
      reuseScope: asset.properties.reuseScope,
      status: asset.properties.status,
      canonicalRef: asset.properties.canonicalRef ?? null,
      projectId: linkedProjectId,
    });
  }

  const ownedProducts = projects.map(project => ({
    id: project.ref.id,
    name: project.properties.name,
    objective: project.properties.objective,
    businessOwner: project.properties.businessOwner,
    primaryOwner: project.properties.primaryOwner,
    deliveryStage: project.properties.deliveryStage ?? null,
    deploymentStage: project.properties.deploymentStage ?? null,
    assetCount: assetCountByProject.get(project.ref.id) ?? 0,
  })).sort((a, b) => a.id.localeCompare(b.id));

  assets.sort((a, b) => a.id.localeCompare(b.id));
  return { ownedProducts, assets };
}

async function getExecutiveOverview({ referenceTime, withinDays = 14 } = {}, context) {
  const { objects } = context;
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
  const activeProjectSummariesCount = activeSummaries.filter(
    item => !item.properties.expiresAt || Date.parse(item.properties.expiresAt) > refMs,
  ).length;
  const pendingCommercialMilestonesCount = milestones.filter(
    item => !['paid', 'waived'].includes(item.properties.status),
  ).length;

  return {
    generatedAt: effectiveReferenceTime,
    pendingDecisions,
    attentionCommitments,
    activeOpportunities,
    pendingAcceptances,
    ownedProductsAndAssets,
    activeProjectSummariesCount,
    pendingCommercialMilestonesCount,
  };
}

export function register() {
  return {
    handlers: new Map([
      // 0.1.0 core delivery actions & guards
      ['RegisterProject', registerProject],
      ['RecordCommitment', recordCommitment],
      ['SubmitDeliverable', submitDeliverable],
      ['RecordAcceptance', recordAcceptance],
      ['CanSubmitDeliverable', canSubmitDeliverable],
      ['CanRecordAcceptance', canRecordAcceptance],
      // 0.2.0 dimensions & CRM
      ['UpdateProjectDimensions', updateProjectDimensions],
      ['RegisterOrganization', registerOrganization],
      ['RegisterPerson', registerPerson],
      ['RecordOpportunity', recordOpportunity],
      ['AdvanceOpportunityStage', advanceOpportunityStage],
      ['CanAdvanceOpportunityStage', canAdvanceOpportunityStage],
      // 0.2.0 execution, dependency & decision
      ['RecordWorkItem', recordWorkItem],
      ['UpdateWorkItemStatus', updateWorkItemStatus],
      ['RecordDependency', recordDependency],
      ['ResolveDependency', resolveDependency],
      ['CanResolveDependency', canResolveDependency],
      ['RecordDecision', recordDecision],
      ['ResolveDecision', resolveDecision],
      ['CanResolveDecision', canResolveDecision],
      // 0.2.0 assets, federated summaries & commercial milestones
      ['RegisterAsset', registerAsset],
      ['PublishProjectSummary', publishProjectSummary],
      ['CanPublishProjectSummary', canPublishProjectSummary],
      ['MarkProjectSummaryStale', markProjectSummaryStale],
      ['CanMarkProjectSummaryStale', canMarkProjectSummaryStale],
      ['RevokeProjectSummary', revokeProjectSummary],
      ['CanRevokeProjectSummary', canRevokeProjectSummary],
      ['RecordCommercialMilestone', recordCommercialMilestone],
      ['AdvanceCommercialMilestone', advanceCommercialMilestone],
      ['CanAdvanceCommercialMilestone', canAdvanceCommercialMilestone],
      // 0.2.0 executive read-only query functions
      ['ListPendingDecisions', listPendingDecisions],
      ['ListAttentionCommitments', listAttentionCommitments],
      ['ListActiveOpportunities', listActiveOpportunities],
      ['ListPendingAcceptances', listPendingAcceptances],
      ['ListOwnedProductsAndAssets', listOwnedProductsAndAssets],
      ['GetExecutiveOverview', getExecutiveOverview],
    ]),
  };
}
