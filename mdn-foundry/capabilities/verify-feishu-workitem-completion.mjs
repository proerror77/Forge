import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [engineDirectory, manifestOverride] = process.argv.slice(2);
assert(engineDirectory, 'Pass a Foundry engine directory');
const databaseUrl = new URL(process.env.MDN_TEST_DATABASE_URL);
assert.equal(databaseUrl.hostname, '127.0.0.1');
assert.equal(databaseUrl.password, 'synthetic-only');

const fromEngine = rel => import(pathToFileURL(resolve(engineDirectory, rel)).href);
const [{loadInstallation}, {Database}, {Metadata}, {Access, businessGrants, setGrants}, {createHostApp}, {readConfig}] =
  await Promise.all([
    'packages/runtime/installation.js', 'packages/runtime/database.js', 'packages/runtime/metadata.js',
    'packages/runtime/access.js', 'apps/gateway/host.js', 'packages/core/config.js',
  ].map(fromEngine));

const directory = await mkdtemp(join(tmpdir(), 'mdn-feishu-writeback-'));
const guid = '01234567-aaaa-bbbb-cccc-abcdef012345';
const workItemId = 'wi-test-feishu';
const historicalGuid = '01234567-1111-2222-3333-abcdef012345';
const providerState = join(directory, 'feishu.json');
let db;
let server;
try {
  const packageScript = fileURLToPath(new URL('../package-installation.mjs', import.meta.url));
  if (!manifestOverride) execFileSync(process.execPath, [packageScript, engineDirectory, directory]);
  const installation = await loadInstallation(manifestOverride ?? join(directory, 'installation.json'));
  db = new Database(databaseUrl.href, 'eigos_test_feishu_' + randomUUID().replaceAll('-', ''), installation.runtimeId('test-feishu'));
  await db.initialize();

  const token = 'synthetic-only-workitem-test-token';
  const principal = { owner: 'sonic', clientId: 'operator', scopes: ['ontology:read', 'ontology:write'] };
  const { model } = installation;
  const cap = installation.assemble(db);
  const metadata = new Metadata(db, model.document.id);
  await setGrants(db, principal.owner, [
    ...businessGrants(model), { resource: model.document.id, permission: 'manage_definition' },
  ]);
  await metadata.publish(model.document, cap, await Access.load(db, principal));
  const config = readConfig({
    DATABASE_URL: databaseUrl.href, EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: token, PUBLIC_URL: 'http://127.0.0.1',
  });
  const { app } = createHostApp(config, db, cap, model.document.id, async key => key === token ? principal : undefined);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  process.env.MDN_EFFECT_CALLBACK_URL = url;
  process.env.MDN_EFFECT_CALLBACK_TOKEN = token;
  const approvedBindings = JSON.stringify({ [workItemId]: guid, 'wi-historical': historicalGuid });
  process.env.MDN_FEISHU_TASK_WRITEBACK_BINDINGS = approvedBindings;

  const bin = join(directory, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'lark-cli'), `#!/usr/bin/env node
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = ${JSON.stringify(providerState)};
const guid = ${JSON.stringify(guid)};
const argv = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(path));
assert.equal(argv[0], 'task');
assert.equal(argv[argv.indexOf('--as') + 1], 'user');
if (argv[1] === 'tasks' && argv[2] === 'get') {
  assert.equal(JSON.parse(argv[argv.indexOf('--params') + 1]).task_guid, guid);
} else {
  assert.equal(argv[1], '+complete');
  assert.equal(argv[argv.indexOf('--task-id') + 1], guid);
  state.completed_at = '1770000000000';
  state.writes++;
  fs.writeFileSync(path, JSON.stringify(state));
  if (state.loseResponse) process.exit(1);
}
console.log(JSON.stringify({ok: true, data: {task: {guid, completed_at: state.completed_at}}}));
`, { mode: 0o700 });
  process.env.PATH = bin + ':' + process.env.PATH;
  const setProvider = state => writeFile(providerState, JSON.stringify(state));
  const provider = async () => JSON.parse(await readFile(providerState));
  await setProvider({ completed_at: '0', writes: 0, loseResponse: true });

  const post = async (path, input) => {
    const response = await fetch(url + path, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(input), signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  const action = (name, input, requestId = 'test-' + randomUUID()) =>
    post('/ontology/actions', { action: name, input, requestId });
  const read = object => post('/ontology/services/read_object', { object });
  const organization = await action('RegisterOrganization', { id: 'org-fixture', name: 'Fixture', orgRole: 'internal' });
  const ownerPerson = await action('RegisterPerson', { id: 'person-fixture', name: 'Fixture', organization });
  const project = await action('RegisterProject', {
    id: 'proj-fixture', name: 'Fixture', kind: 'internal_initiative', objective: 'Fixture',
    businessOwnerOrg: organization, primaryOwnerPerson: ownerPerson,
  });
  const create = (id, status, binding = {}) => action('RecordWorkItem', {
    id, name: id, project, ownerPerson, status, ...binding,
  });
  const update = async (workItem, status) => {
    const input = { workItem, status, expectedRevision: (await read(workItem)).revision };
    const requestId = 'test-' + randomUUID();
    await action('UpdateWorkItemStatus', input, requestId);
    return { input, requestId };
  };
  const binding = { sourceSystem: 'feishu_task', sourceId: guid };
  const workItem = await create(workItemId, 'todo', binding);
  const historical = await create('wi-historical', 'done', { ...binding, sourceId: historicalGuid });
  const unbound = await create('wi-unbound', 'todo');
  await update(historical, 'done');
  await update(unbound, 'done');
  await update(workItem, 'in_progress');
  assert.equal(await cap.effects.runOne(), false, 'only an approved open → done transition queues an effect');

  const completion = await update(workItem, 'done');
  assert.equal((await read(workItem)).properties.status, 'done');
  assert.equal((await provider()).writes, 0, 'external write is deferred until commit');
  assert.equal(await cap.effects.runOne(), true);
  assert.deepEqual(await provider(), { completed_at: '1770000000000', writes: 1, loseResponse: true });
  assert.deepEqual((await db.query(`SELECT state FROM ${db.schema}.action_effects`)).rows, [{ state: 'completed' }]);
  await action('UpdateWorkItemStatus', completion.input, completion.requestId);
  await update(workItem, 'done');
  assert.equal(await cap.effects.runOne(), false, 'replay and edits to an already completed item queue nothing');

  await update(workItem, 'todo');
  await update(workItem, 'done');
  await update(workItem, 'todo');
  assert.equal(await cap.effects.runOne(), true);
  assert.deepEqual((await db.query(`SELECT state FROM ${db.schema}.action_effects ORDER BY state`)).rows,
    [{ state: 'canceled' }, { state: 'completed' }], 'a stale effect is canceled');

  await update(workItem, 'done');
  delete process.env.MDN_FEISHU_TASK_WRITEBACK_BINDINGS;
  assert.equal(await cap.effects.runOne(), true);
  assert.deepEqual((await db.query(`SELECT state FROM ${db.schema}.action_effects ORDER BY state`)).rows,
    [{ state: 'canceled' }, { state: 'canceled' }, { state: 'completed' }], 'revoked binding is canceled');
  process.env.MDN_FEISHU_TASK_WRITEBACK_BINDINGS = approvedBindings;

  await update(workItem, 'todo');
  await create('wi-ambiguous', 'todo', binding);
  await update(workItem, 'done');
  assert.equal(await cap.effects.runOne(), true);
  assert.deepEqual((await db.query(`SELECT state FROM ${db.schema}.action_effects ORDER BY state`)).rows,
    [{ state: 'canceled' }, { state: 'canceled' }, { state: 'canceled' }, { state: 'completed' }],
    'duplicate provider binding is canceled');
  assert.equal((await provider()).writes, 1);
  console.log('Feishu WorkItem completion passed against Foundry, PostgreSQL and a simulated Feishu CLI');
} finally {
  if (server) await new Promise(done => server.close(done));
  await db?.close();
  await rm(directory, { recursive: true, force: true });
}
