#!/usr/bin/env node
// 演练专用。每个目标与版本使用独立的数据库 schema，恢复时重新选择原 schema。
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [operation, target, digest, archive] = process.argv.slice(2);
const home = process.env.HOME;
const engine = process.env.ENGINE;
const port = process.env.SYNTHETIC_PORT;
assert.match(port, /^\d{1,5}$/);
assert.match(target, /^company-(ecs|ack|gce|gke)$/);
assert(['apply', 'verify'].includes(operation));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const active = join(home, target + '.active');
const already = existsSync(active) && readFileSync(active, 'utf8') === digest;
if (operation === 'verify') assert(already, '非当前版本');
const slot = join(home, target + '-' + digest);
const fresh = !existsSync(slot);
const files = ['installation.json', 'ontology.json', 'implementation.mjs'];
if (fresh) {
  assert.equal(operation, 'apply');
  const contents = JSON.parse(readFileSync(archive));
  mkdirSync(slot, { mode: 0o700 });
  for (const file of files) writeFileSync(join(slot, file), contents[file], { flag: 'wx' });
}
const installed = Object.fromEntries(files.map(file => [file, readFileSync(join(slot, file), 'utf8')]));
assert.equal(sha(JSON.stringify(installed)), digest);
const load = path => import(join(engine, path + '.js'));
const [{ loadInstallation }, { Database }, { Access, setGrants, businessGrants }, { Metadata }, { readConfig }, { createHostApp }] =
  await Promise.all(['packages/runtime/installation', 'packages/runtime/database', 'packages/runtime/access',
    'packages/runtime/metadata', 'packages/core/config', 'apps/gateway/host'].map(load));
const installation = await loadInstallation(join(slot, 'installation.json'));
const model = installation.model;
assert.equal(model.document.id, 'MDNCompany');
const url = 'postgres://postgres:synthetic-only@127.0.0.1:' + port + '/postgres';
const schema = 'foundry_isolated_' + sha(target + digest).slice(0, 24);
const runtime = installation.runtimeId(JSON.parse(readFileSync(join(engine, 'implementation.json'))).digest);
const db = new Database(url, schema, runtime);
const principal = { owner: 'cloud-demo', scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'] };
const reader = { ...principal, scopes: ['ontology:read'], clientId: 'synthetic-agent-reader' };
const id = 'org-' + target;
const orgName = 'Synthetic ' + target + ' ' + digest.slice(0, 12);
let server;
try {
  if (fresh) await db.initialize();
  const metadata = new Metadata(db, model.document.id);
  const capabilities = installation.assemble(db);
  if (fresh) {
    await setGrants(db, principal.owner, [...businessGrants(model),
      { resource: model.document.id, permission: 'manage_definition' }]);
    await metadata.publish(model.document, capabilities, await Access.load(db, principal));
  }
  const published = await metadata.active();
  assert.equal(published.document.version, model.document.version);
  const config = readConfig({ DATABASE_URL: url, EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: randomUUID(), PUBLIC_URL: 'http://127.0.0.1' });
  const tokens = new Map([[randomUUID(), principal], [randomUUID(), reader]]);
  const [operator, consumer] = tokens.keys();
  const { app } = createHostApp(config, db, capabilities, model.document.id, async token => {
    assert(tokens.has(token));
    return tokens.get(token);
  });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function post(path, token, body) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + path, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json',
        accept: 'application/json, text/event-stream' }, body: JSON.stringify(body), signal: AbortSignal.timeout(90000),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  }
  if (fresh) await post('/ontology/actions', operator, { action: 'RegisterOrganization', requestId: id,
    input: { id, name: orgName, orgRole: 'internal' } });
  const read = await post('/mcp', consumer, { id: 1, jsonrpc: '2.0', method: 'tools/call',
    params: { name: 'query_ontology', arguments: { query: { type: 'Organization', where: { id } } } } });
  assert.equal(read.result?.isError ?? false, false, JSON.stringify(read));
  const { items } = JSON.parse(read.result.content[0].text);
  assert.equal(items.length, 1);
  assert.equal(items[0].ref.id, id);
  assert.equal(items[0].properties.name, orgName);
  const receipt = {
    target, digest, synthetic: true, version: model.document.version,
    installation: { instance: target, storage: schema, release: published.release, projection: published.projection,
      bindings: sha(installed['implementation.mjs']), runtime },
    readback: { tool: 'query_ontology', id, name: items[0].properties.name, revision: items[0].revision },
  };
  if (operation === 'apply') {
    writeFileSync(active + '.next', digest);
    renameSync(active + '.next', active);
  }
  appendFileSync(join(home, 'operations.jsonl'), JSON.stringify({ operation, fresh, receipt }) + '\n');
  if (operation === 'apply' && process.env.LOSE_RESPONSE === digest) throw new Error('simulated response loss');
  console.log(JSON.stringify(receipt));
} finally {
  server?.close();
  await db.close();
}
