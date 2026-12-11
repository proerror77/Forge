import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [engine, previousEngine, companyManifest, mondayManifest] = process.argv.slice(2);
const databaseUrl = new URL(process.env.MDN_TEST_DATABASE_URL);
assert.equal(databaseUrl.hostname, '127.0.0.1');
assert.equal(databaseUrl.password, 'synthetic-only');
assert.notEqual(databaseUrl.port, '5439');
const load = (root, file) => import(pathToFileURL(join(root, 'packages/runtime', file + '.js')));
const [{ Database }, { Access, businessGrants, setGrants }, { Objects }, { Automation }, { Organizations },
  { Metadata }, { loadInstallation }, { implementationDigest }, previousImplementation] = await Promise.all([
  ...['database', 'access', 'objects', 'automation', 'organizations', 'metadata', 'installation', 'implementation'].map(file => load(engine, file)),
  load(previousEngine, 'implementation'),
]);
process.env.FOUNDRY_RULE_WORKFLOW_RESOLUTION = 'legacy';
process.env.FOUNDRY_RULE_PUBLISHED_WORKFLOW_ONTOLOGIES = 'MDNCompany';
const [company, monday] = await Promise.all([loadInstallation(companyManifest), loadInstallation(mondayManifest)]);
const schema = 'eigos_process_' + randomUUID().replaceAll('-', '');
const core = implementationDigest();
const db = new Database(databaseUrl.href, schema, company.runtimeId(core));
const companyOid = company.model.document.id;
const mondayOid = monday.model.document.id;
assert.equal(companyOid, 'MDNCompany');
assert.equal(mondayOid, 'MondayV2');
const expected = { [companyOid]: company.runtimeId(core), [mondayOid]: monday.runtimeId(core) };
const home = await mkdtemp(join(tmpdir(), 'mdn-process-bindings-'));
const children = [];
const token = 'synthetic-process-company-operator';
const principal = { owner: 'synthetic-company', scopes: ['ontology:read', 'ontology:write'] };
const mondayPrincipal = { owner: 'synthetic-monday', scopes: ['ontology:read', 'ontology:write'] };
const resident = fileURLToPath(new URL('../deploy/resident-host.mjs', import.meta.url));
const policy = fileURLToPath(new URL('../pa/mcp-permissions-matrix.json', import.meta.url));
const ref = artifactRef => ({ type: 'SoftwareArtifact', id: artifactRef });
const artifact = id => ({ artifactRef: id, title: id, artifactKind: 'code', version: 'fixture', digest: 'a'.repeat(64) });
const companyMetadata = new Metadata(db, companyOid);
const mondayMetadata = new Metadata(db, mondayOid);

function start(role, env) {
  const child = spawn(process.execPath, [resident, role, '--strict-extra-parity'], {
    env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    let pending = '';
    let errors = '';
    const timer = setTimeout(() => reject(new Error(role + ' readiness timeout: ' + errors)), 12_000);
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-1000); });
    child.stdout.on('data', chunk => {
      pending += chunk;
      let newline;
      while ((newline = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        try {
          const event = JSON.parse(line);
          if (event.event === (role === 'gateway' ? 'resident_start' : 'resident_runtime_bindings')) {
            clearTimeout(timer);
            resolve(event);
          }
        } catch { /* Not a JSON readiness event. */ }
      }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(role + ' exited: ' + code + ' ' + errors)); });
  });
}

try {
  await db.initialize();
  db.setOntologyRuntimeId(mondayOid, monday.runtimeId(previousImplementation.implementationDigest()));
  for (const [actor, model] of [[principal, company.model], [mondayPrincipal, monday.model]]) {
    await setGrants(db, actor.owner, [
      ...businessGrants(model), ...['edit_definition', 'manage_definition'].map(permission => ({ resource: model.document.id, permission })),
    ]);
  }
  const companyAccess = await Access.load(db, principal);
  await new Organizations(db).create(companyAccess, {
    id: 'monday', displayName: 'Synthetic Monday', members: [{ memberOwner: mondayPrincipal.owner, role: 'admin' }],
  });
  const mondayActor = await Access.load(db, mondayPrincipal);
  const mondayAccess = await mondayActor.forOrganization('monday');
  const companyModel = await companyMetadata.publish(company.model.document, company.assemble(db), companyAccess);
  const caps = monday.assemble(db);
  const previous = await mondayMetadata.publish(monday.model.document, caps, mondayAccess);
  const autom = new Automation(db, mondayMetadata, caps.actions);
  const emitted = artifact('legacy-output');
  const workflow = await autom.workflow(mondayAccess, previous, { name: 'legacy fixture',
    steps: [{ name: 'register', action: 'RegisterSoftwareArtifact',
      input: Object.fromEntries(Object.entries(emitted).map(([field, value]) => [field, { literal: value }])) }],
  });
  const rule = await autom.rule(mondayAccess, previous, {
    name: 'legacy fixture rule', enabled: true, workflow: workflow.id,
    query: { type: 'SoftwareArtifact', where: { artifactRef: 'legacy-trigger' } },
  });
  db.setOntologyRuntimeId(mondayOid, expected[mondayOid]);
  const current = await mondayMetadata.publish(monday.model.document, caps, mondayAccess);
  assert.notEqual(previous.release, current.release);
  assert.equal(previous.projection, current.projection);
  const manifest = JSON.parse(await readFile(mondayManifest, 'utf8'));
  const tokens = join(home, 'tokens.json');
  await writeFile(tokens, JSON.stringify({owner: principal.owner, tokens: {operator: {...principal, token, clientId:'sonic-operator'}}}), {mode:0o600});
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const env = { PATH: process.env.PATH, HOME: home, DATABASE_URL: databaseUrl.href, HOST: '127.0.0.1',
    PORT: String(port), PUBLIC_URL: origin, MDN_COMPANY_HOME: home, MDN_COMPANY_TOKENS_FILE: tokens,
    MDN_COMPANY_POLICY_FILE: policy, FOUNDRY_PG_SCHEMA: schema, MDN_FOUNDRY_ENGINE_DIR: engine,
    FOUNDRY_SOLUTION_MANIFEST: companyManifest, FOUNDRY_AUTH_MODE: 'development', FOUNDRY_DEV_TOKEN: token,
    FOUNDRY_RULE_WORKFLOW_RESOLUTION: 'legacy', FOUNDRY_RULE_PUBLISHED_WORKFLOW_ONTOLOGIES: companyOid,
    MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([{ name:mondayOid, manifest:mondayManifest,
      path:join(dirname(mondayManifest),manifest.implementation.file), sha256:manifest.implementation.sha256,org:'monday'}]),
  };
  await start('gateway', env);
  const gateway = await fetch(origin + '/health?strict=1').then(r => r.json());
  assert.equal(gateway.ontologyRelease, companyModel.release);
  assert.equal(gateway.extraSolutionsParity.ok, true);
  assert.deepEqual(gateway.ontologyRuntimeIds, expected);
  for (const role of ['worker', 'indexer']) assert.deepEqual((await start(role, env)).ontologyRuntimeIds, expected);
  const unauthorized = await fetch(origin + '/ontology/services/workbench_access', {
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({_ontology:mondayOid,_organization:'monday'}),
  });
  assert.equal(unauthorized.status,403);
  const graph = new Objects(db, current, mondayAccess);
  await graph.create(ref('legacy-trigger'), artifact('legacy-trigger'));
  let receipt;
  for (let deadline = Date.now() + 12_000; Date.now() < deadline;) {
    receipt = (await autom.list(mondayAccess, current, 'workflow_runs')).items.find(row => row.name === 'legacy fixture');
    if (receipt?.state === 'completed' || receipt?.state === 'failed') break;
    await delay(100);
  }
  assert.equal(receipt?.state, 'completed', JSON.stringify(receipt));
  assert.equal(receipt.workflowRevision, undefined);
  assert.equal((await graph.read(ref(emitted.artifactRef))).properties.title, emitted.title);
  const saved = (await autom.list(mondayAccess, current, 'object_rules')).items.find(row => row.id === rule.id);
  assert.equal(saved.workflow, workflow.id);
  await assert.rejects(caps.actions.apply(mondayAccess, previous, 'RegisterSoftwareArtifact',
    artifact('historical-must-fail'), randomUUID()), /Historical Actions are read-only/);
  console.log(JSON.stringify({ bindings: expected, roles: ['gateway', 'worker', 'indexer'], legacyRun: receipt.id, historicalActionRejected: true }));
} finally {
  await Promise.all(children.filter(child => child.exitCode === null && child.signalCode === null).map(async child => {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  }));
  try { await db.query(`DROP SCHEMA IF EXISTS ${db.schema} CASCADE`); }
  finally { await db.close(); await rm(home,{recursive:true,force:true}); }
}
