// 仅在新建的一次性数据库里运行。使用实际 Company 包、原生工作流和两名隔离测试主体。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [enginePath, sourcePath, output] = process.argv.slice(2);
assert(enginePath && sourcePath && output, '用法：node rehearse-company-p0.mjs <Foundry dist/engine> <mdn-foundry> <新输出文件>');
const engine = resolve(enginePath);
const source = resolve(sourcePath);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const load = path => import(pathToFileURL(path).href);
const runtime = name => load(join(engine, 'packages/runtime', name + '.js'));
const { Database } = await runtime('database');
const { Metadata } = await runtime('metadata');
const { Access, setGrants, businessGrants } = await runtime('access');
const { loadInstallation } = await runtime('installation');
const { Automation, configuredWorkflowSchema } = await runtime('automation');
const { Organizations } = await runtime('organizations');
const { Objects } = await runtime('objects');
const { ontologyServices } = await runtime('services');
const { PermissionDenied } = await load(join(engine, 'packages/core/identity.js'));
const { SEO_GEO_WORKFLOWS } = await load(join(source, 'deploy/activate-v080-seo-geo.mjs'));
const ontology = 'MDNCompany';
const name = 'SeoIndexRegressionWorkflow';
const publisher = { owner: 'company-e2e', clientId: 'test', scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'] };
const reviewer = { ...publisher, owner: 'independent-reviewer' };
const org = 'company-verification';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function rehearse(db, installation) {
  await db.initialize();
  const caps = installation.assemble(db);
  const metadata = new Metadata(db, ontology);
  const manage = { resource: ontology, permission: 'manage_definition' };
  await setGrants(db, publisher.owner, [manage]);
  const model = await metadata.publish(installation.model.document, caps, await Access.load(db, publisher));
  const grants = [...businessGrants(model), manage, { resource: ontology, permission: 'view_definition' },
    { resource: ontology, permission: 'edit_definition' }];
  for (const actor of [publisher, reviewer]) await setGrants(db, actor.owner, grants);
  await new Organizations(db).create(await Access.load(db, publisher), {
    id: org, displayName: 'Company QA', members: [{ memberOwner: reviewer.owner, role: 'admin' }],
  });
  const access = (await Access.load(db, publisher)).forOrganization(org);
  const graph = new Objects(db, model, access);
  const reviewGraph = new Objects(db, model, (await Access.load(db, reviewer)).forOrganization(org));
  const automation = new Automation(db, metadata, caps.actions);
  const spec = SEO_GEO_WORKFLOWS.find(item => item.name === name);
  const body = configuredWorkflowSchema.parse({ name, steps: spec.steps });
  const { id: workflowId } = await automation.workflow(access, model, body);
  await automation.publishWorkflow(access, model, { id: workflowId, revision: 1, targetType: 'WebPage' });
  const workflow = { name, ontology, workflowId, publishedRevision: 1, publishedRelease: model.release, generation: '1' };
  const services = ontologyServices(db, metadata, caps, caps.functions, caps.effects, caps.actions, ontology);
  const call = (service, payload, actor = publisher) => services.get(service).invoke(actor, payload, org);

  async function inspect(runId, page) {
    const evidence = await call('inspect_workflow_evidence', { workflowId, runLimit: 50 });
    assert.equal(evidence.release, workflow.publishedRelease);
    assert.equal(evidence.workflows.length, 1);
    const item = evidence.workflows[0];
    assert.equal(item.workflowId, workflowId);
    assert.equal(item.baseRevision, workflow.publishedRevision);
    assert.equal(item.expectedGeneration, workflow.generation);
    assert.equal(item.attribution.status, 'verified');
    assert.deepEqual(item.body.steps, body.steps);
    const run = item.runs.find(row => row.runId === runId);
    assert.equal(run.state, 'completed');
    assert.equal(run.stepsRedacted, false);
    assert.equal(run.workflowRevision, workflow.publishedRevision);
    assert.equal(run.publicationGeneration, workflow.generation);
    assert.deepEqual(run.object, page);
    return run;
  }

  async function execute(page, status, noOp = false) {
    const { id: runId } = await automation.runPublishedWorkflow(access, model, {
      workflow: workflowId, revision: workflow.publishedRevision, requestId: randomUUID(), object: page,
    });
    assert.equal(await automation.runOne(), true);
    const before = await inspect(runId, page);
    assert.equal(before.accepted, null);
    assert.deepEqual(before.executionEvidence, { effect: noOp ? 'no_op' : 'verified', consumption: 'unproven' });
    const dependency = { type: 'Dependency', id: 'dep-seo-index-' + page.id };
    const result = await reviewGraph.read(dependency);
    assert.equal(result.properties.status, status);
    assert.equal(result.properties.sourceId, page.id);
    const links = await reviewGraph.follow(dependency, 'blockedWebPage');
    assert.deepEqual(links.map(row => row.ref), [page]);
    const request = { workflowId, baseRevision: workflow.publishedRevision, expectedGeneration: workflow.generation, runId, accepted: true };
    await assert.rejects(call('adjudicate_published_workflow_run', request), PermissionDenied);
    await call('adjudicate_published_workflow_run', request, reviewer);
    const after = await inspect(runId, page);
    assert.equal(after.accepted, true);
    assert.equal(after.reviewer, reviewer.owner);
    if (noOp) {
      assert.deepEqual(after.executionEvidence, { effect: 'no_op', consumption: 'unproven' });
      return;
    }
    assert.deepEqual(after.executionEvidence, { effect: 'verified', consumption: 'independent_review' });
    const proof = { workflow, runId, page, dependency, status, revision: result.revision,
      reviewer: after.reviewer, adjudicatedAt: after.adjudicatedAt, executionEvidence: after.executionEvidence };
    return { ...workflow, runId, status, latencyMs: after.latencyMs, consumerReceiptDigest: digest(proof), proof };
  }

  async function pair(id) {
    const page = { type: 'WebPage', id };
    await graph.create(page, { id, name: '演练', url: 'https://example.invalid/' + id, path: '/' + id, locale: 'en',
      pageRole: 'p1_commercial', contentIdentity: 'self_used_prod', indexStatus: 'crawled_not_indexed', dataScope: 'public_safe' });
    const active = await execute(page, 'active');
    // 只在合成数据中模拟上游索引恢复，不调用真实采集或对外派发。
    await graph.edit(page, 1, { indexStatus: 'indexed' });
    const resolved = await execute(page, 'resolved');
    assert(resolved.proof.revision > active.proof.revision);
    return [active, resolved];
  }

  const control = await pair('page-control');
  const runs = await pair('page-candidate');
  await execute(runs[1].proof.page, 'resolved', true);
  return { scope: 'isolated_company', synthetic: true, customerGrade: false, ontology, version: model.document.version,
    release: model.release, workflow, control, controlLatenciesMs: control.map(run => run.latencyMs),
    runs, verifiedAt: new Date().toISOString() };
}

const temp = mkdtempSync(join(tmpdir(), 'company-p0-'));
let container;
try {
  execFileSync(process.execPath, [join(source, 'package-installation.mjs'), engine, temp]);
  const path = join(temp, 'installation.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  const installation = await loadInstallation(path);
  assert.equal(installation.model.document.id, ontology);
  const engineDigest = JSON.parse(readFileSync(join(engine, 'implementation.json'), 'utf8')).digest;
  const runtimeId = installation.runtimeId(engineDigest);
  container = docker('run', '--rm', '-d', '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD=synthetic-only', 'postgres:17');
  assert.match(container, /^[0-9a-f]{64}$/);
  const addr = docker('port', container, '5432/tcp');
  assert.match(addr, /^127\.0\.0\.1:\d+$/);
  for (let attempt = 1; ; attempt++) {
    try { docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'); break; }
    catch (error) { if (attempt >= 60) throw error; await delay(500); }
  }
  const db = new Database('postgres://postgres:synthetic-only@' + addr + '/postgres', 'foundry_company_p0', runtimeId);
  try {
    const report = await rehearse(db, installation);
    const receipt = { ...report, engineDigest, runtimeId, definitionDigest: manifest.definitionDigest,
      implementationDigest: manifest.implementation.sha256 };
    writeFileSync(output, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  } finally { await db.close(); }
} finally {
  try { if (container) docker('stop', container); }
  finally { rmSync(temp, { recursive: true, force: true }); }
}
