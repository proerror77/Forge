// 可选集成测试。只连接本测试创建的临时 PG17，不复用用户的数据库地址。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareEventClock, previewEventFreeze, freezeEventRule,
  previewNativeEventClock, previewNativeEventClockStop, setNativeEventClock } from './event-clock-migration.mjs';
import { PERSONAL_SECURITY_MARKINGS } from './setup-personal-resident.mjs';

const engine = process.env.PERSONAL_CLOCK_TEST_ENGINE;
test('PG17 PersonalLife 原流程冻结、原生到期、改期取消、重装和降级', { skip: !engine }, async t => {
  const home = await mkdtemp(resolve(tmpdir(), 'personal-clock-'));
  let db, host, container;
  t.after(async () => {
    try { await db?.close(); } finally {
      host?.kill();
      if (container) docker('stop', '-t', '1', container);
      await rm(home, { recursive: true, force: true });
    }
  });
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  container = docker('run', '--rm', '-d', '--cpus=1', '--memory=700m', '-p', '127.0.0.1::5432',
    '-e', 'POSTGRES_PASSWORD=synthetic-only', 'postgres:17-alpine');
  const port = docker('port', container, '5432/tcp').match(/^127\.0\.0\.1:(\d+)$/)[1];
  for (let i = 0; i < 40; i++) {
    try { docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'); break; }
    catch (error) { if (i === 39) throw error; await delay(250); }
  }
  const pack = fileURLToPath(new URL('../package-installation.mjs', import.meta.url));
  host = spawn(process.env.PERSONAL_CLOCK_TEST_HOST, [], {
    env: { HOME: home, EIGOS_FUNCTION_HOST_SLOTS: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const [listening] = await once(host.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  const ready = JSON.parse(listening);
  assert.equal(ready.event, 'function_host_listening');
  process.env.EIGOS_FUNCTION_HOST_URL = process.env.FOUNDRY_FUNCTION_HOST_URL = 'http://127.0.0.1:' + ready.port;
  const manifest = execFileSync(process.execPath, [pack, engine, home], { encoding: 'utf8' }).trim();
  const load = name => import(pathToFileURL(resolve(engine, 'packages/runtime/' + name + '.js')).href);
  const { loadInstallation } = await load('installation');
  const { Database } = await load('database');
  const { Metadata } = await load('metadata');
  const { Access, businessGrants, setGrants } = await load('access');
  const { Automation } = await load('automation');
  const { Objects } = await load('objects');
  const { implementationDigest } = await load('implementation');
  const { workflowEvidence } = await load('workflow-evidence');
  const installation = await loadInstallation(manifest);
  db = new Database('postgres://postgres:synthetic-only@127.0.0.1:' + port + '/postgres',
    'eigos_personal_v100', installation.runtimeId(implementationDigest()));
  await db.initialize();
  const { ComponentFunctions } = await load('component-functions');
  await new ComponentFunctions(db).upload(await readFile(process.env.PERSONAL_CLOCK_TEST_WASM), { owner: 'publisher' });
  const metadata = new Metadata(db, 'PersonalLife');
  const runtime = installation.assemble(db);
  const manage = { resource: 'PersonalLife', permission: 'manage_definition' };
  const principal = { owner: 'sonic-personal', clientId: 'personal-operator', scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'] };
  await setGrants(db, 'publisher', [manage]);
  const model = await metadata.publish(installation.model.document, runtime, await Access.load(db, { owner: 'publisher', scopes: [] }));
  await setGrants(db, principal.owner, [...businessGrants(model), manage]);
  for (const marking of PERSONAL_SECURITY_MARKINGS) {
    await db.query(
      `INSERT INTO ${db.schema}.security_memberships(subject, kind, name) VALUES ($1, 'marking', $2) ON CONFLICT DO NOTHING`,
      [principal.owner, marking],
    );
  }
  const access = await Access.load(db, principal);
  const automation = new Automation(db, metadata, runtime.actions);
  const graph = new Objects(db, model, access);
  const call = (path, body) => {
    const service = path.split('/').pop();
    if (service === 'save_workflow') return automation.workflow(access, model, body);
    if (service === 'publish_workflow') return automation.publishWorkflow(access, model, body);
    if (service === 'published_workflows') return automation.listPublishedWorkflows(access, model);
    return automation.list(access, model, service === 'rules' ? 'object_rules' : service);
  };
  const fresh = await prepareEventClock(call);
  const legacy = await automation.rule(access, model, { name: 'ConfirmedEventAutoCompleteRule',
    enabled: true, workflow: fresh.workflowId, process: { type: 'EventStatusLog', to: 'confirmed', dwellSeconds: 3600 } });
  const binding = await prepareEventClock(call);
  assert.equal(binding.legacyId, legacy.id);
  const context = { binding, db, metadata, Access, Objects, principal, release: model.release, automation,
    requireDrain: async () => ({ maintenanceLocked: true, compensationStopped: true,
      indexersStopped: true, inFlight: 0, dueAtSupported: true }) };
  const audit = [];
  const archive = async (kind, value) => audit.push({ kind, value });
  await assert.rejects(previewNativeEventClock(context), /尚未冻结/);
  const frozen = await freezeEventRule(context, await previewEventFreeze(context), archive);
  const window = year => ({ startAt: year + '-01-01T00:00:00Z', endAt: year + '-01-01T01:00:00Z', timezone: 'UTC' });
  async function create(year, times = window(year)) {
    const id = randomUUID(), ref = { type: 'Event', id };
    const now = new Date().toISOString();
    await graph.create(ref, { id, title: 'synthetic', dedupeKey: id, eventKind: 'personal_activity', window: times,
      status: 'confirmed', timeStatus: 'confirmed', locationStatus: 'tbd', calendarSyncState: 'skipped',
      rescheduleCount: 0, accessScope: 'PRIVATE', recordedAt: now, updatedAt: now });
    return ref;
  }
  const due = await create(2020), shifted = await create(2021), canceled = await create(2022), future = await create(2100);
  const dbNow = (await db.query('SELECT clock_timestamp() AS now')).rows[0].now.getTime();
  const skew = await create(2023, { startAt: new Date(dbNow - 3600000).toISOString(),
    endAt: new Date(dbNow - 1801000).toISOString(), timezone: 'UTC' });
  const plan = await previewNativeEventClock(context);
  assert.equal(plan.confirmed, 5);
  const installed = await setNativeEventClock(context, plan, true, archive);
  assert.deepEqual(installed.frozen, frozen);
  context.binding = await prepareEventClock(call);
  assert.equal(context.binding.nativeId, installed.current.id);
  assert.deepEqual(await setNativeEventClock(context, installed, true, archive), installed);
  await automation.scanObjectRules(true);
  await assert.rejects(previewNativeEventClock(context), /排空|在途/);
  await graph.edit(shifted, 1, { window: window(2100) });
  await graph.edit(canceled, 1, { status: 'cancelled' });
  // 数据库已过宽限 1 秒，主机时钟则仍差 3 秒。执行后同一版本不得再排队。
  t.mock.timers.enable({ apis: ['Date'], now: dbNow - 4000 });
  try {
    for (let i = 0; i < 4; i++) assert.equal(await automation.runOne(), true);
  } finally { t.mock.timers.reset(); }
  const completed = await graph.read(skew);
  assert.equal(completed.properties.status, 'completed');
  assert.equal(completed.revision, 2);
  assert(Date.parse(completed.properties.updatedAt) >= dbNow);

  const states = (await db.query('SELECT state FROM ' + db.schema + '.workflow_runs ORDER BY state')).rows.map(r => r.state);
  assert.deepEqual(states, ['canceled', 'canceled', 'completed', 'completed']);
  for (const [ref, status] of [[due, 'completed'], [shifted, 'confirmed'], [canceled, 'cancelled'], [future, 'confirmed']]) {
    assert.equal((await graph.read(ref)).properties.status, status);
  }
  const evidence = await db.transaction(tx => workflowEvidence(db, tx, access, model, automation, { workflowId: fresh.workflowId }));
  assert.equal(evidence.workflows[0].runs.filter(run => run.executionEvidence?.effect === 'verified').length, 2);
  await automation.scanObjectRules(true);
  assert.equal(await automation.runOne(), false);
  assert.equal((await graph.read(skew)).revision, 2);
  const healthy = await previewNativeEventClock(context);
  assert(healthy.current.enabled);
  // 合成故障保留原游标，原生扫描器在连续失败不足五次时仍启用规则。
  const fault = error => db.withOwner(principal.owner, () => db.query(
    'UPDATE ' + db.schema + '.object_rules SET error=$1,consecutive_failures=1 WHERE id=$2',
    [error, installed.current.id]));
  assert.equal((await fault('synthetic-1')).rowCount, 1);
  await assert.rejects(previewNativeEventClock(context));
  await assert.rejects(setNativeEventClock(context, healthy, true, archive));
  const stale = await previewNativeEventClockStop(context);
  assert.equal(stale.current.error, 'synthetic-1');
  await fault('synthetic-2');
  await assert.rejects(setNativeEventClock(context, stale, false, archive), /预检后/);
  const before = await previewNativeEventClockStop(context);
  assert.equal(before.current.error, 'synthetic-2');
  assert.equal(before.current.matchDigest, healthy.current.matchDigest);
  await assert.rejects(setNativeEventClock(context, before, true, archive), /停用预检/);
  const rollback = await setNativeEventClock(context, before, false, archive);
  assert.deepEqual(rollback, { ...before, current: { ...before.current, enabled: false } });
  assert.deepEqual(rollback.frozen, frozen);
  assert.deepEqual(await previewNativeEventClockStop(context), rollback);
  await assert.rejects(prepareEventClock(call), /绑定冲突/);
  await assert.rejects(setNativeEventClock(context, rollback, true, archive), /停用预检/);
  await fault(null);
  assert.equal((await prepareEventClock(call)).mode, 'preview');
  await assert.rejects(setNativeEventClock(context, await previewNativeEventClock(context), true, archive), /禁止自动重置/);
  assert.deepEqual(audit.map(row => row.kind), ['intent', 'confirmed', 'intent', 'confirmed', 'intent', 'confirmed']);
});
