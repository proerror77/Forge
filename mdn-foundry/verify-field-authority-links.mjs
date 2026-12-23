#!/usr/bin/env node
// Foundry v0.20.2 + PostgreSQL 隔离验收。只允许带隔离密码的回环测试库。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGatewayServer } from '../mdn-mcp/gateway.mjs';
import { applyFieldAuthority, createGatewayClient, inspectExistingLinks, saveFieldAuthorityAutomation } from './deploy/apply-field-authority.mjs';
import { LEGACY_SOURCE_LINK_WORKFLOW } from './deploy/field-authority-automation.mjs';
import { MDN_COMPANY_ONTOLOGY_VERSION } from './ontology/foundation.mjs';

const [engineDir] = process.argv.slice(2);
const databaseUrl = process.env.MDN_TEST_DATABASE_URL;
assert.ok(engineDir && databaseUrl, '用法：MDN_TEST_DATABASE_URL=postgres://… node mdn-foundry/verify-field-authority-links.mjs <Foundry dist/engine>');
const url = new URL(databaseUrl);
assert.equal(url.protocol, 'postgres:');
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.password, 'synthetic-only');
process.env.FOUNDRY_RULE_WORKFLOW_RESOLUTION = 'legacy';
process.env.FOUNDRY_RULE_PUBLISHED_WORKFLOW_ONTOLOGIES = 'MDNCompany';

const fromEngine = rel => import(pathToFileURL(resolve(engineDir, rel)).href);
const [
  { loadInstallation }, { Database }, { Metadata }, { Indexing }, { Automation },
  { Access, businessGrants, setGrants }, { createHostApp }, { readConfig }, { setConflictPolicy }, { Objects },
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'), fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'), fromEngine('packages/runtime/indexing.js'),
  fromEngine('packages/runtime/automation.js'), fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'), fromEngine('packages/core/config.js'),
  fromEngine('packages/runtime/edit-history.js'), fromEngine('packages/runtime/objects.js'),
]);

async function verifyUpgrade({ baselinePath, installation }) {
  const baseline = await loadInstallation(baselinePath);
  assert.equal(baseline.model.document.version, '0.8.2');
  const schema = 'eigos_mdn_upgrade_' + randomUUID().replaceAll('-', '');
  const db = new Database(databaseUrl, schema, installation.runtimeId('link-upgrade'));
  try {
    await db.initialize();
    const model = installation.model;
    const metadata = new Metadata(db, model.document.id);
    const publisher = { owner: 'fixture-publisher', scopes: [] };
    const operator = { owner: 'fixture-operator', scopes: ['ontology:read', 'ontology:write'] };
    await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
    await setGrants(db, operator.owner, businessGrants(model));
    const publisherAccess = await Access.load(db, publisher);
    const access = await Access.load(db, operator);
    const old = await metadata.publish(baseline.model.document, baseline.assemble(db), publisherAccess);
    const previous = new Objects(db, old, access);
    const org = { type: 'Organization', id: 'org-legacy-manual' };
    const ev = { type: 'Evidence', id: 'ev-min-legacy-manual' };
    await previous.create(org, { id: org.id, name: '合成组织', orgRole: 'prospect' });
    await previous.ingestBatch([{ ref: ev, properties: {
      id: ev.id, name: '合成历史证据', kind: 'meeting_minutes', sourceRef: 'fixture:legacy',
      recordedAt: '2026-11-28T00:00:00.000Z', occurredAt: '2026-11-28T00:00:00.000Z',
      sourceVersion: 'legacy', confirmationState: 'confirmed',
    } }], 'MeetingMinutesSource');
    await previous.link({ type: 'EvidenceOrganization', from: ev, to: org });
    assert.deepEqual((await previous.follow(ev, 'organization')).map(item => item.ref), [org]);
    const capabilities = installation.assemble(db);
    const candidate = await metadata.publish(model.document, capabilities, publisherAccess);
    const current = new Objects(db, candidate, access);
    const [retained] = await current.readLinks(ev, 'organization');
    assert.deepEqual(retained.target.ref, org);
    assert.deepEqual(retained.properties, {});
    assert.equal(candidate.document.version, MDN_COMPANY_ONTOLOGY_VERSION);
    return { from: old.digest, to: candidate.digest, retainedManualLink: { from: ev, to: org } };
  } finally {
    try { await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await db.close(); }
  }
}

const fixture = await mkdtemp(join(tmpdir(), 'mdn-field-links-'));
const schema = 'eigos_pr44_links_' + randomUUID().replaceAll('-', '');
let db, server, omcp;
try {
  const pack = (path, destination) => execFileSync(process.execPath, [
    fileURLToPath(new URL(path, import.meta.url)), resolve(engineDir), destination,
  ], { encoding: 'utf8' }).trim();
  const manifest = pack('./package-installation.mjs', fixture);
  const personalDir = join(fixture, 'personal');
  pack('../personal-foundry/package-installation.mjs', personalDir);
  const installation = await loadInstallation(manifest);
  const baselinePath = process.env.MDN_BASELINE_MANIFEST;
  const upgrade = baselinePath ? await verifyUpgrade({ baselinePath, installation }) : undefined;
  db = new Database(databaseUrl, schema, installation.runtimeId('field-authority-links'));
  await db.initialize();
  const { model } = installation;
  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, model.document.id);
  const scopes = ['ontology:read', 'ontology:write'];
  const principal = { owner: 'synthetic-operator', clientId: 'sonic-operator', scopes };
  const publisher = { owner: 'synthetic-publisher', scopes };
  await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
  const publisherAccess = await Access.load(db, publisher);
  const active = await metadata.publish(model.document, capabilities, publisherAccess);
  await setGrants(db, principal.owner, [
    ...businessGrants(model),
    ...['manage_definition', 'edit_definition', 'ingest_source'].map(permission => ({ resource: model.document.id, permission })),
    ...model.resolvedDocument.dataSources.map(ds => ({
      resource: `${model.document.id}/datasource/${ds.apiName}`, permission: 'ingest_source',
    })),
  ]);

  const upstreamToken = 'synthetic-foundry-operator-token';
  const config = readConfig({
    DATABASE_URL: databaseUrl, EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'fixture-token-for-config-only'.repeat(2), PUBLIC_URL: 'http://127.0.0.1',
  });
  const { app } = createHostApp(config, db, capabilities, model.document.id, async token => token === upstreamToken ? principal : undefined);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const gateway = createGatewayClient({
    gatewayUrl: base, token: upstreamToken,
    fetchImpl: (url, options) => fetch(url, { ...options, headers: { ...options.headers, connection: 'close' } }),
  });
  const { svc } = gateway;
  const indexing = new Indexing(db, metadata);
  const automation = new Automation(db, metadata, capabilities.actions);
  async function settleRules() {
    for (let cycle = 0; cycle < 250; cycle += 1) {
      const scanned = await automation.scanObjectRules(true);
      const ran = await automation.runOne();
      if (!scanned && !ran) return;
    }
    throw new Error('隔离规则未收敛');
  }

  const at = '2026-12-11T00:00:00.000Z';
  const provenance = (sourceId, sourceSystem) => ({ sourceId, sourceSystem, sourceVersion: 'v1', occurredAt: at });
  const ref = (type, id) => ({ type, id });
  const offsets = new Map();
  async function ingest(source, row) {
    const offset = (offsets.get(source) ?? 0) + 1;
    offsets.set(source, offset);
    const tx = await svc('submit_index', {
      source, stream: 'synthetic-links', offset, mode: 'batch',
      observedAt: new Date(Date.parse(at) + offset * 1000).toISOString(), rows: [row], deleted: [],
    });
    assert.equal(await indexing.runOne(), true);
    const status = await svc('index_status', { id: tx.id });
    assert.equal(status.state, 'applied', JSON.stringify(status));
  }
  const scheduleRow = (id, ownerPersonId, matchedOrganizationId, matchedOpportunityId) => ({
    id, name: id, eventKind: 'internal_meeting', status: 'confirmed', startAt: '2026-12-20T02:00:00Z',
    endAt: '2026-12-20T03:00:00Z', sourceChannel: 'feishu_im', calendarSyncState: 'synced',
    dataScope: 'company_internal', dedupeKey: id, ownerPersonId, matchedOrganizationId, matchedOpportunityId,
    ...provenance(id, 'feishu_calendar'),
  });
  const evidenceRow = (id, matchedOrganizationId, matchedOpportunityId) => ({
    id, name: id, kind: 'meeting_minutes', sourceRef: `fixture:${id}`,
    recordedAt: at, confirmationState: 'provisional', matchedOrganizationId, matchedOpportunityId,
    ...provenance(id, 'fixture'),
  });
  const crmPerson = id => ingest('CrmPersonSource', { id, name: id, ...provenance(id, 'operation_forge_crm') });
  const crmOrg = id => ingest('CrmOrganizationSource', { id, name: id, orgRole: 'client', ...provenance(id, 'operation_forge_crm') });
  const opportunity = (id, ownerPerson, organization) => gateway.action('RecordOpportunity', id, {
    id, name: id, stage: 'lead', ownerPerson, organization,
  });
  const read = (type, id) => svc('read_object', { object: ref(type, id) });
  const linked = async (object, end) => (await svc('follow_links', { object, link: end })).map(row => row.ref.id);

  const latePerson = 'person-con_late';
  const lateOrg = 'org-acc_late';
  const lateOpp = 'opp-late';
  const earlyPerson = 'person-con_early';
  const earlyOrg = 'org-acc_early';
  const earlyOpp = 'opp-early';
  const oldOrg = 'org-acc_old';
  await crmPerson(earlyPerson);
  await crmOrg(earlyOrg);
  await opportunity(earlyOpp, ref('Person', earlyPerson), ref('Organization', earlyOrg));
  const backfill = scheduleRow('sched-backfill', earlyPerson, earlyOrg, earlyOpp);
  await ingest('ScheduleEventSource', backfill);
  assert.deepEqual(await linked(ref('ScheduleEvent', backfill.id), 'ownerPerson'), []);

  // 在已发布模式下，旧安装器的首次绑定会被引擎拒绝。
  const oldWorkflow = await svc('save_workflow', LEGACY_SOURCE_LINK_WORKFLOW);
  await assert.rejects(svc('save_rule', {
    name: 'old-install', enabled: true, workflow: oldWorkflow.id, query: { type: 'ScheduleEvent' },
  }), /HTTP 409/);
  const first = await applyFieldAuthority({
    db, model: active, access: publisherAccess, setConflictPolicy, gateway,
  });
  assert.deepEqual(first.reconciled, { ScheduleEvent: 1, Evidence: 0, failed: [] });
  assert.deepEqual(await linked(ref('ScheduleEvent', backfill.id), 'ownerPerson'), [earlyPerson]);
  assert.deepEqual(await linked(ref('ScheduleEvent', backfill.id), 'organization'), [earlyOrg]);
  assert.deepEqual(await linked(ref('ScheduleEvent', backfill.id), 'opportunity'), [earlyOpp]);
  assert.equal(first.automation.workflows.length, 5);
  assert.equal(first.automation.rules.length, 5);
  assert.deepEqual(await saveFieldAuthorityAutomation(svc), first.automation);
  await settleRules();

  const sched = ref('ScheduleEvent', 'sched-source-first');
  const evidence = ref('Evidence', 'ev-min-source-first');
  const manual = ref('Evidence', 'ev-registered');
  await gateway.action('RecordEvidence', manual.id, {
    id: manual.id, name: manual.id, kind: 'outreach_activity', sourceRef: 'fixture:manual', sourceVersion: 'v1', occurredAt: at,
    organization: ref('Organization', earlyOrg), opportunity: ref('Opportunity', earlyOpp),
  });
  await ingest('ScheduleEventSource', scheduleRow(sched.id, latePerson, oldOrg, lateOpp));
  await ingest('MeetingMinutesSource', evidenceRow(evidence.id, `  ${lateOrg}  `, ` ${lateOpp} `));
  // 合成历史记录：人工证据有相同建议 ID；来源证据同时有一条不受对账管理的边。
  const operatorAccess = await Access.load(db, principal);
  const manualBefore = await read(manual.type, manual.id);
  const graph = new Objects(db, active, operatorAccess);
  await graph.edit(manual, manualBefore.revision, { matchedOrganizationId: lateOrg, matchedOpportunityId: lateOpp });
  await graph.link({ type: 'EvidenceSalesOwner', from: evidence, to: ref('Person', earlyPerson) });
  await settleRules();
  for (const [source, ends] of [[sched, ['ownerPerson', 'organization', 'opportunity']], [evidence, ['organization', 'opportunity']]]) {
    for (const end of ends) assert.deepEqual(await linked(source, end), []);
  }

  // 改掉尚未到达的旧目标；随后旧组织到达时不得重建旧边。
  await ingest('ScheduleEventSource', scheduleRow(sched.id, latePerson, lateOrg, lateOpp));
  await settleRules();
  const before = await Promise.all([read(sched.type, sched.id), read(evidence.type, evidence.id)]);
  await crmOrg(oldOrg);
  await settleRules();
  assert.deepEqual(await linked(sched, 'organization'), []);
  await crmPerson(latePerson);
  await crmOrg(lateOrg);
  await opportunity(lateOpp, ref('Person', latePerson), ref('Organization', lateOrg));
  await settleRules();
  const expected = [
    [sched, 'ownerPerson', latePerson], [sched, 'organization', lateOrg], [sched, 'opportunity', lateOpp],
    [evidence, 'organization', lateOrg], [evidence, 'opportunity', lateOpp],
    [manual, 'organization', earlyOrg], [manual, 'opportunity', earlyOpp],
    [evidence, 'salesOwner', earlyPerson],
    [ref('Opportunity', lateOpp), 'organization', lateOrg],
  ];
  for (const [object, end, id] of expected) assert.deepEqual(await linked(object, end), [id]);
  assert.deepEqual(await Promise.all([read(sched.type, sched.id), read(evidence.type, evidence.id)]), before);
  const runs = (await svc('workflow_runs')).items;
  const lateRuns = [latePerson, lateOrg, lateOpp].map(id => {
    const run = runs.find(item => item.object?.id === id);
    assert.equal(run?.state, 'completed', JSON.stringify(runs));
    const wf = first.automation.workflows.find(item => item.targetType === run.object.type);
    assert.equal(run.workflowRevision, wf.revision);
    return run.id;
  });

  await crmPerson(latePerson);
  await crmOrg(lateOrg);
  await settleRules();
  await gateway.action('ReconcileTargetLinks', 'repeat-target', { object: ref('Organization', lateOrg) });
  for (const [object, end, id] of expected) assert.deepEqual(await linked(object, end), [id]);
  assert.equal((await svc('workflow_runs')).items.filter(item => lateRuns.includes(item.id)).length, 3);
  assert.equal((await svc('workflow_runs')).items.length, runs.length);

  const normal = ref('Evidence', 'ev-min-target-first');
  await ingest('MeetingMinutesSource', evidenceRow(normal.id, earlyOrg, earlyOpp));
  await settleRules();
  assert.deepEqual(await linked(normal, 'organization'), [earlyOrg]);
  assert.deepEqual(await linked(normal, 'opportunity'), [earlyOpp]);
  const reapplied = await applyFieldAuthority({
    db, model: active, access: publisherAccess, setConflictPolicy, gateway,
  });
  assert.deepEqual(reapplied.automation, first.automation);
  assert.deepEqual(reapplied.reconciled, { ScheduleEvent: 2, Evidence: 2, failed: [] });

  // 客户端调用实际 OMCP HTTP 网关，后端为同一隔离 Foundry 的 MCP 路由。
  const omcpToken = 'synthetic-omcp-operator-token-00000000';
  const gatewayTokens = join(fixture, 'gateway-tokens.json');
  const companyTokens = join(fixture, 'company-tokens.json');
  await writeFile(gatewayTokens, JSON.stringify({ tokens: { operator: { token: omcpToken, role: 'operator', ontologies: ['company'] } } }));
  await writeFile(companyTokens, JSON.stringify({ tokens: { operator: { token: upstreamToken } } }));
  omcp = createGatewayServer({
    env: {}, port: 0, homeDir: fixture, tokensFile: gatewayTokens, companyTokensFile: companyTokens,
    companyOntologyFile: join(fixture, 'ontology.json'), personalOntologyFile: join(personalDir, 'ontology.json'),
    companyMcpUrl: `${base}/mcp`, companyHealthUrl: `${base}/health`, auditLogger: () => {},
  });
  const listening = await omcp.listen();
  async function mcp(name, args) {
    const res = await fetch(`http://127.0.0.1:${listening.port}/mcp`, {
      method: 'POST', headers: { authorization: `Bearer ${omcpToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(res.status, 200);
    const { result, error } = await res.json();
    assert.ok(!error && !result.isError, JSON.stringify({ result, error }));
    return result.structuredContent;
  }
  const overview = await mcp('mdn_ontology_overview', { ontology: 'company' });
  const links = overview.ontologies.company.objectTypes.find(item => item.apiName === 'Opportunity').outgoingLinks;
  assert.ok(links.includes('OpportunityOrganization'));
  const readLinks = (object, followLinks) => mcp('company_get_object', { objectType: object.type, id: object.id, followLinks });
  const oppResult = await readLinks(ref('Opportunity', lateOpp), ['OpportunityOrganization', 'organization']);
  assert.deepEqual(oppResult.links.OpportunityOrganization.map(item => item.ref.id), [lateOrg]);
  assert.deepEqual(oppResult.links.organization, oppResult.links.OpportunityOrganization);
  const evidenceResult = await readLinks(evidence, ['EvidenceOrganization', 'EvidenceOpportunity', 'unknown']);
  assert.deepEqual(evidenceResult.links.EvidenceOrganization.map(item => item.ref.id), [lateOrg]);
  assert.deepEqual(evidenceResult.links.EvidenceOpportunity.map(item => item.ref.id), [lateOpp]);
  assert.equal(evidenceResult.links.unknown.error.status, 400);
  for (const [object, end, targetId, type, linkType, reverse] of [
    [sched, 'ownerPerson', latePerson, 'Person', 'ScheduleEventOwner', 'scheduleEvents'],
    [sched, 'organization', lateOrg, 'Organization', 'ScheduleEventOrganization', 'scheduleEvents'],
    [sched, 'opportunity', lateOpp, 'Opportunity', 'ScheduleEventOpportunity', 'scheduleEvents'],
    [evidence, 'organization', lateOrg, 'Organization', 'EvidenceOrganization', 'evidences'],
    [evidence, 'opportunity', lateOpp, 'Opportunity', 'EvidenceOpportunity', 'evidences'],
  ]) {
    const source = await readLinks(object, [end, linkType]);
    assert.deepEqual(source.links[end].map(item => item.ref.id), [targetId]);
    assert.deepEqual(source.links[linkType], source.links[end]);
    const target = await readLinks(ref(type, targetId), [reverse, linkType]);
    assert.ok(target.links[reverse].some(item => item.ref.id === object.id));
    assert.deepEqual(target.links[linkType], target.links[reverse]);
  }

  const pairs = [
    ['ScheduleEvent', 'ScheduleEventOwner', 'ownerPerson', 'Person', earlyPerson, latePerson],
    ['ScheduleEvent', 'ScheduleEventOrganization', 'organization', 'Organization', earlyOrg, lateOrg],
    ['ScheduleEvent', 'ScheduleEventOpportunity', 'opportunity', 'Opportunity', earlyOpp, lateOpp],
    ['Evidence', 'EvidenceOrganization', 'organization', 'Organization', earlyOrg, lateOrg],
    ['Evidence', 'EvidenceOpportunity', 'opportunity', 'Opportunity', earlyOpp, lateOpp],
  ];
  const legacySchedule = ref('ScheduleEvent', 'sched-historical-manual');
  const legacyEvidence = ref('Evidence', 'ev-min-historical-manual');
  await ingest('ScheduleEventSource', scheduleRow(legacySchedule.id));
  await ingest('MeetingMinutesSource', evidenceRow(legacyEvidence.id, 'missing-owner-target'));
  for (const [type, linkType, , targetType, id] of pairs) {
    await graph.link({ type: linkType, from: type === 'Evidence' ? legacyEvidence : legacySchedule, to: ref(targetType, id) });
  }
  await settleRules();
  await ingest('ScheduleEventSource', scheduleRow(legacySchedule.id, latePerson, lateOrg, lateOpp));
  await ingest('MeetingMinutesSource', evidenceRow(legacyEvidence.id, lateOrg, lateOpp));
  await settleRules();
  for (const [type, linkType, end, , id] of pairs) {
    const source = type === 'Evidence' ? legacyEvidence : legacySchedule;
    const result = await gateway.evaluate('InspectSourceLinks', { object: source });
    const line = result.differences.find(item => item.linkType === linkType);
    assert.deepEqual(await linked(source, end), [id]);
    assert.equal(line.issue, 'existing_edge_authority_unknown');
    assert.equal(line.current[0].authority, 'unknown');
    assert.deepEqual(line.remove, []);
  }

  // 重新装载 Gateway 与执行器，归属必须仍可从引擎读取。
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const restarted = createHostApp(config, db, installation.assemble(db), model.document.id,
    async token => token === upstreamToken ? principal : undefined);
  server = restarted.app.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const authorityAfterRestart = await gateway.evaluate('InspectSourceLinks', { object: sched });
  assert.ok(authorityAfterRestart.differences.every(item => item.current[0].authority === 'source'));

  // 并行索引和旧目标对账。来源和目标共用检查，最终只保留新选目标。
  await Promise.all([
    ingest('ScheduleEventSource', scheduleRow(sched.id, earlyPerson, earlyOrg, earlyOpp)),
    gateway.action('ReconcileTargetLinks', 'concurrent-old-target', { object: ref('Organization', lateOrg) }),
  ]);
  await ingest('MeetingMinutesSource', evidenceRow(evidence.id, earlyOrg, earlyOpp));
  await settleRules();
  for (const [type, , end, , id] of pairs) assert.deepEqual(await linked(type === 'Evidence' ? evidence : sched, end), [id]);
  await ingest('ScheduleEventSource', scheduleRow(sched.id, 'person-invisible', 'org-absent', 'opp-absent'));
  await settleRules();
  const unresolvedSource = await gateway.evaluate('InspectSourceLinks', { object: sched });
  assert.ok(unresolvedSource.differences.every(item => item.issue === 'target_missing_or_unreadable' && item.current.length === 1));

  await ingest('ScheduleEventSource', scheduleRow(sched.id));
  await ingest('MeetingMinutesSource', evidenceRow(evidence.id));
  await settleRules();
  for (const [type, , end] of pairs) assert.deepEqual(await linked(type === 'Evidence' ? evidence : sched, end), []);
  const readOnlyDiff = await inspectExistingLinks(gateway);
  assert.equal(readOnlyDiff.flatMap(row => row.differences).filter(item => item.issue === 'existing_edge_authority_unknown').length, 5);
  const finalBackfill = await applyFieldAuthority({ db, model: active, access: publisherAccess, setConflictPolicy, gateway });
  assert.deepEqual(finalBackfill.reconciled.failed, []);
  for (const [type, , end, , id] of pairs) {
    assert.deepEqual(await linked(type === 'Evidence' ? legacyEvidence : legacySchedule, end), [id]);
  }

  // 真正的归并 Action 使用已定案 Decision。老证据保持旧 ID，活动日程随归并变化。
  const old = ref('Organization', 'org-merge-legacy');
  const current = ref('Organization', 'org-merge-current');
  for (const org of [old, current]) {
    await gateway.action('RegisterOrganization', org.id, { id: org.id, name: org.id, orgRole: 'prospect' });
  }
  const mergeSchedule = ref('ScheduleEvent', 'sched-merge-current');
  const mergeEvidence = ref('Evidence', 'ev-min-merge-history');
  await ingest('ScheduleEventSource', scheduleRow(mergeSchedule.id, earlyPerson, old.id, earlyOpp));
  await ingest('MeetingMinutesSource', evidenceRow(mergeEvidence.id, old.id, earlyOpp));
  await settleRules();
  assert.deepEqual(await linked(mergeSchedule, 'organization'), [old.id]);
  const decision = await gateway.action('RecordDecision', 'record-merge-fixture', {
    id: 'dec-merge-fixture', name: '合并测试组织', question: '是否合并两个测试组织',
    deciderPerson: ref('Person', earlyPerson), affectedScope: '合成测试',
  });
  await gateway.action('ResolveDecision', 'resolve-merge-fixture', {
    decision, expectedRevision: (await read(decision.type, decision.id)).revision, status: 'decided', decisionOutcome: '合并', rationale: '两条测试记录指同一组织',
  });
  await gateway.action('MergeOrganizations', 'merge-fixture', {
    sourceOrganization: old, sourceExpectedRevision: (await read(old.type, old.id)).revision,
    targetOrganization: current, targetExpectedRevision: (await read(current.type, current.id)).revision, decision,
  });
  await settleRules();
  assert.deepEqual(await linked(mergeSchedule, 'organization'), [current.id]);
  assert.deepEqual(await linked(mergeEvidence, 'organization'), [old.id]);
  assert.equal((await read(mergeSchedule.type, mergeSchedule.id)).properties.matchedOrganizationId, old.id);
  const noDecision = ref('Organization', 'org-unresolved-merge');
  await gateway.action('RegisterOrganization', noDecision.id, { id: noDecision.id, name: noDecision.id, orgRole: 'prospect' });
  const undecided = await read(noDecision.type, noDecision.id);
  await graph.edit(noDecision, undecided.revision, { confirmationState: 'superseded' });
  await graph.link({ type: 'OrganizationMergedInto', from: noDecision, to: current });
  await ingest('ScheduleEventSource', scheduleRow(mergeSchedule.id, earlyPerson, noDecision.id, earlyOpp));
  await settleRules();
  const unresolvedMerge = await gateway.evaluate('InspectSourceLinks', { object: mergeSchedule });
  assert.equal(unresolvedMerge.differences.find(item => item.field === 'matchedOrganizationId').issue, 'merge_unresolved');
  assert.deepEqual(await linked(mergeSchedule, 'organization'), [current.id]);

  console.log(JSON.stringify({
    passed: true, upgrade, ontologyRelease: active.release, definitionDigest: active.digest,
    publishedWorkflows: first.automation.workflows, bindings: first.automation.rules,
    lateRuns, lateEdges: expected.slice(0, 5), omcpTraversal: ['OpportunityOrganization', 'organization', 'EvidenceOrganization', 'EvidenceOpportunity'],
    preservedHistoricalEdges: 5, ownershipAfterRestart: 'source', concurrentTarget: 'current source wins',
    merge: { currentScheduleOrganization: current.id, historicalEvidenceOrganization: old.id, unresolved: true },
    backfill: first.reconciled, repeatedBackfill: reapplied.reconciled, repeatedInstall: 'same workflow and rule revisions',
  }, null, 2));
} finally {
  if (omcp) await omcp.close();
  if (server) await new Promise(resolve => server.close(resolve));
  if (db) {
    try { await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await db.close(); }
  }
  await rm(fixture, { recursive: true, force: true });
}
