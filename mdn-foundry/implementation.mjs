const ref = (type, id) => ({ type, id });
const link = (graph, type, from, to) => graph.link({ type, from, to });

async function addEvidence(graph, id, name, kind, source) {
  const evidence = ref('Evidence', id);
  await graph.create(evidence, { id, name, kind, ...source, recordedAt: new Date().toISOString() });
  return evidence;
}

function registerProject(input, context) {
  const project = ref('Project', input.id);
  return context.edit(project, graph => graph.create(project, input));
}

function recordCommitment({ project, criterion, scopeEvidence, ...fields }, context) {
  const commitment = ref('Commitment', fields.id);
  const standard = ref('AcceptanceCriterion', fields.id);
  return context.edit(commitment, async graph => {
    await graph.create(commitment, { ...fields, state: 'open' });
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

export function register() {
  return { handlers: new Map([
    ['RegisterProject', registerProject],
    ['RecordCommitment', recordCommitment],
    ['SubmitDeliverable', submitDeliverable],
    ['RecordAcceptance', recordAcceptance],
    ['CanSubmitDeliverable', canSubmitDeliverable],
    ['CanRecordAcceptance', canRecordAcceptance],
  ]) };
}
