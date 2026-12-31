#!/usr/bin/env node
// 仅在回环 PostgreSQL 的临时 schema 中运行，禁止外联。输入定义只读。
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { register } from './implementation.mjs';
import { outreachDecisionSandbox } from './ontology/outreach-decisions.mjs';

const { MDN_TEST_DATABASE_URL, MDN_FOUNDRY_ENGINE_DIR, MDN_COMPANY_DEFINITION } = process.env;
assert.ok(MDN_FOUNDRY_ENGINE_DIR && MDN_COMPANY_DEFINITION && MDN_TEST_DATABASE_URL);
const url = new URL(MDN_TEST_DATABASE_URL);
assert.equal(url.protocol, 'postgres:');
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.password, 'synthetic-only');
assert.equal(url.search, '');
const fromEngine = file => import(pathToFileURL(resolve(MDN_FOUNDRY_ENGINE_DIR, 'packages', file + '.js')).href);
const { Ontology } = await fromEngine('ontology/model');
const { Database } = await fromEngine('runtime/database');
const { Metadata } = await fromEngine('runtime/metadata');
const { Objects } = await fromEngine('runtime/objects');
const { Access, businessGrants, setGrants } = await fromEngine('runtime/access');
const { Scenarios } = await fromEngine('runtime/scenarios');
const { assembleRuntime } = await fromEngine('runtime/assembly');
const { DecisionLoopEngine } = await fromEngine('runtime/decision-loop');
const installed = JSON.parse(await readFile(MDN_COMPANY_DEFINITION, 'utf8'));
const base = new Ontology(installed.document);
assert.equal(base.document.id, 'MDNCompany');
assert.ok(['0.10.8', '0.10.9', '0.10.10'].includes(base.document.version));
assert.equal(base.digest, installed.digest);
// 各自从同一份合成场景出发，每次只更正一处，防止上个案例的失效掩盖下个案例。
const staleSources = ['CommunicationIntake', 'ExternalDispatch', 'CommercialDecisionObservation'];
const results = [];
for (const source of staleSources) {
  const db = new Database(MDN_TEST_DATABASE_URL, 'eigos_synthetic_' + randomUUID().replaceAll('-', ''),
    'synthetic-outreach-decisions', undefined, false, true);
  try {
    results.push(await verifyCorrection(db, source));
  } finally {
    try { await db.query('DROP SCHEMA IF EXISTS ' + db.schema + ' CASCADE'); } finally { await db.close(); }
  }
}
for (const result of results) assert.deepEqual(result, results[0]);
console.log(JSON.stringify({ ...results[0], staleSources }));

async function verifyCorrection(db, source) {
  await db.initialize();
  const { document, handlers } = outreachDecisionSandbox(base.document, db);
  const candidate = new Ontology(document);
  const registry = register();
  // 不启动 Worker，也不注册实际连接器。
  let effectCalls = 0;
  registry.effects = new Map([...registry.effects.keys()].map(name => [name, () => {
    effectCalls++;
    assert.fail('禁止外发');
  }]));
  const runtime = assembleRuntime(db, candidate.resolvedDocument.functionTypes,
    new Map([...registry.handlers, ...handlers]), undefined, registry);
  const metadata = new Metadata(db, document.id);
  const publisher = { owner: 'synthetic-publisher', scopes: [] };
  await setGrants(db, publisher.owner, [{ resource: document.id, permission: 'manage_definition' }]);
  const model = await metadata.publish(candidate.document, runtime, await Access.load(db, publisher));
  const actor = async owner => {
    await setGrants(db, owner, businessGrants(model));
    // 与本机安装的审批身份一致。隐藏派发载荷的身份不能审阅这项变更。
    await db.query(`INSERT INTO ${db.schema}.security_memberships(subject,kind,name)
      VALUES ($1,'marking','external_dispatch')`, [owner]);
    return Access.load(db, { owner, scopes: ['ontology:read', 'ontology:write'] });
  };
  const author = await actor('synthetic-author'), reviewer = await actor('synthetic-reviewer');
  const unrelated = await actor('synthetic-unrelated');
  const graph = new Objects(db, model, author);
  const scenarios = new Scenarios(db, runtime.scenarioDecisions);
  const loop = new DecisionLoopEngine(db, runtime.functions);
  const ref = (type, id) => ({ type, id });
  const owner = ref('Person', 'synthetic-owner');
  const identity = { channel: 'gmail', threadRef: 'synthetic-mail-thread', peerLabel: 'Synthetic',
    peerFingerprint: 'synthetic-peer', dataScope: 'company_internal' };
  await graph.create(owner, { id: owner.id, name: '合成责任人' });
  const apply = (view, action, input) => runtime.actions.apply(author, view, action, input, randomUUID());
  const sync = (direction, extra) => apply(model, 'UpsertOutreachThread', {
    ...identity, subject: 'Synthetic', ownerPerson: owner, direction, sourceSystem: 'synthetic', ...extra,
  });
  await sync('outbound', { sourceId: 'synthetic-start', occurredAt: new Date(Date.now() - 8 * 86400_000).toISOString() });
  const [initial] = await graph.queryAll({ type: 'OutreachThread', where: { threadRef: identity.threadRef } });
  const thread = initial.ref;
  await apply(model, 'CheckOutreachSilence', { thread });
  const inspect = id => scenarios.inspectReview(reviewer, model, id);
  async function propose(cadenceStage) {
    const { id } = await scenarios.create(author, model, { requestId: randomUUID(), name: '合成跟进提案' });
    const view = await scenarios.view(author, model, id);
    await apply(view, 'ProposeOutreachFollowUp', { thread, strategyAction: 'send_follow_up', cadenceStage,
      followUpStrategySummary: '隔离验收专用合成跟进策略，不会发给真实客户。',
      recipientAddressOrChatId: 'synthetic@example.invalid', draftSubject: 'Synthetic proposal',
      draftBody: 'Synthetic follow-up only. No message will be sent.' });
    const { revision } = await scenarios.inspect(author, model, id);
    await scenarios.inviteReviewers(author, model, id, revision, [reviewer.principal.owner]);
    return inspect(id);
  }
  const judgment = { reason: '验证同线程入站事实', alternative: '只看派发状态', rejectedBecause: '派发无法证明回复' };
  const approve = (r, extra = {}) => scenarios.approveReview(reviewer, model, r.id, r.revision, r.snapshot, { ...judgment, ...extra });
  const readDecision = async r => {
    const rows = await graph.queryAll({ type: 'CommercialDecisionRecord', where: { scenarioId: r.id } });
    assert.equal(rows.length, 1);
    return rows[0];
  };
  const first = await propose('d3_nudge');
  assert.deepEqual(first.decisionMemory.prior, []);
  await approve(first);
  await approve(first);
  const decision = await readDecision(first);
  assert.equal(decision.properties.state, 'pending_observation');
  await apply(model, 'MergeOutreachFollowUpProposal', { thread, scenarioId: first.id, revision: first.revision });
  const { dispatch } = first.decisionMemory.context;
  await apply(model, 'ApproveExternalDispatch', { dispatch, expectedRevision: (await graph.read(dispatch)).revision });
  // 合成排队状态和回执。绝不执行 ExecuteApprovedExternalDispatch 或真实外发。
  await graph.edit(dispatch, (await graph.read(dispatch)).revision, { status: 'queued' });
  await apply(model, 'RecordExternalDispatchReceipt', { dispatch, expectedRevision: (await graph.read(dispatch)).revision,
    status: 'dispatched', externalResourceId: 'synthetic-outbound' });
  const intake = ref('CommunicationIntake', 'synthetic-inbound');
  const sent = Date.parse((await graph.read(thread)).properties.lastOutboundAt);
  if (Date.now() <= sent) await delay(2);
  const observedAt = new Date().toISOString();
  assert.ok(Date.parse(observedAt) > sent);
  await graph.create(intake, { id: intake.id, name: '合成入站', ...identity, direction: 'inbound', occurredAt: observedAt,
    confirmationState: 'confirmed', sourceSystem: 'synthetic', sourceId: 'synthetic-message',
    triageState: 'ingested', relationshipClass: 'lead', sellerSide: true, actionableSales: false, confidence: 1,
    projectKey: 'synthetic', topicSummary: '合成数据', classifierMode: 'manual' });
  await sync('inbound', { latestIntake: intake, sourceId: 'synthetic-message', occurredAt: observedAt });
  assert.equal((await graph.read(thread)).properties.replyState, 'replied');
  const observation = ref('CommercialDecisionObservation', 'synthetic-observation');
  const metrics = { dispatchId: dispatch.id, dispatchRevision: (await graph.read(dispatch)).revision,
    intakeId: intake.id, intakeRevision: (await graph.read(intake)).revision, sourceId: 'synthetic-message' };
  await graph.create(observation, { id: observation.id, decisionId: decision.ref.id, observedAt, evidence: 'synthetic',
    metrics: { ...metrics, sourceId: 'synthetic-unrelated-message' } });
  const bound = { decision: decision.ref, observation };
  const ready = await loop.markReadyForReview(author, model, { ...bound, revision: decision.revision });
  assert.equal(ready.properties.state, 'ready_for_review');
  const confirmation = { ...bound, revision: ready.revision, assessment: 'supported',
    lesson: '仅确认同线程存在后续入站，不作因果推断', appliesWhen: '同一线程再次审阅' };
  // 审阅人仅能经原审批关系确认。该关系不开放作者域中的直接读取。
  await assert.rejects(new Objects(db, model, reviewer).read(decision.ref), error => error.code === 'NOT_FOUND');
  await assert.rejects(loop.confirmOutcome(reviewer, model, confirmation), /未能核实/);
  assert.equal((await graph.read(decision.ref)).properties.state, 'ready_for_review');
  // 即使观测与入站记录完全一致，复用外发消息标识也不能算独立回复。
  const setIntakeSource = async sourceId => {
    await graph.edit(intake, (await graph.read(intake)).revision, { sourceId });
    await graph.edit(observation, (await graph.read(observation)).revision, {
      metrics: { ...metrics, sourceId, intakeRevision: (await graph.read(intake)).revision },
    });
  };
  await setIntakeSource('synthetic-outbound');
  await assert.rejects(loop.confirmOutcome(reviewer, model, confirmation), /未能核实/);
  assert.equal((await graph.read(decision.ref)).properties.state, 'ready_for_review');
  await setIntakeSource(metrics.sourceId);
  for (const actor of [unrelated, author]) {
    await assert.rejects(loop.confirmOutcome(actor, model, confirmation),
      error => ['NOT_FOUND', 'FORBIDDEN'].includes(error.code));
    assert.deepEqual(await graph.read(decision.ref), ready);
    assert.deepEqual(await graph.follow(decision.ref, 'observation'), []);
  }
  const confirmed = await loop.confirmOutcome(reviewer, model, confirmation);
  const verified = await graph.read(decision.ref);
  assert.equal(verified.revision, confirmed.revision);
  assert.equal(verified.properties.reviewer, reviewer.principal.owner);
  assert.equal(verified.properties.outcome.reviewer, reviewer.principal.owner);
  assert.equal(verified.properties.state, 'verified');
  assert.deepEqual(verified.properties.outcome.actualMetrics.evidenceRefs, [
    { ref: dispatch, revision: (await graph.read(dispatch)).revision },
    { ref: intake, revision: (await graph.read(intake)).revision },
  ]);
  const [linked] = await graph.follow(decision.ref, 'observation');
  assert.deepEqual(linked.ref, observation);
  // 新一轮合成外发后才进入新的沉默检查，不跟进已经回复的上一轮。
  await sync('outbound', { sourceId: 'synthetic-next' });
  await apply(model, 'CheckOutreachSilence', { thread, asOfIso: (await graph.read(thread)).properties.nextFollowUpAt });
  const second = await propose('d7_value_add');
  assert.equal(second.decisionMemory.prior.length, 1);
  const [prior] = second.decisionMemory.prior;
  assert.equal(prior.lesson, confirmation.lesson);
  const adoptedLesson = { decision: prior.decision, version: prior.version };
  await approve(second, { adoptedLesson });
  const next = await readDecision(second);
  const [parent] = await graph.follow(next.ref, 'adoptedFrom');
  assert.deepEqual(parent.ref, decision.ref);
  const [target, patch] = {
    CommunicationIntake: [intake, { sourceId: 'synthetic-corrected-inbound' }],
    ExternalDispatch: [dispatch, { externalResourceId: 'synthetic-corrected-outbound' }],
    CommercialDecisionObservation: [observation, { metrics: {} }],
  }[source];
  const previous = await graph.read(target);
  await graph.edit(target, previous.revision, patch);
  assert.ok((await graph.read(target)).revision > previous.revision);
  if (target !== observation) assert.deepEqual(await graph.read(observation), linked);
  assert.deepEqual((await inspect(second.id)).decisionMemory.prior, []);
  await assert.rejects(approve(second, { adoptedLesson }), /no longer applicable or verified/);
  await assert.rejects(apply(model, 'MergeOutreachFollowUpProposal', {
    thread, scenarioId: second.id, revision: second.revision,
  }), /requires approval/i);
  assert.equal(effectCalls, 0);
  return { synthetic: true, definition: base.digest, policy: first.decisionMemory.policy,
    approvedBy: verified.properties.reviewer, confirmedBy: verified.properties.outcome.reviewer,
    verified: verified.properties.state, recalled: second.decisionMemory.prior.length,
    adopted: parent.ref.id === decision.ref.id, staleBlocked: true, effectCalls };
}
