import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { cutoverSteps, recoveryGuard, backupFile, installFile, personalProjection, planFile, probeTasks, requireUnusedId, scriptFiles, validateEngineDir, validateUpgrade,
  amendedGrants, blockers, checkResidentConnections, inspectService, makeTarget,
  inspectRecoveringService, lockPublication, ownsPublication, recoverBaseline, recoverPublication, restoreFiles, validatePlan, withApplyLock } from './upgrade-personal-links.mjs';

const personal = 'PersonalLife';
const workflows = ['AutoCompletePastConfirmedEventWorkflow', 'ReportRetractedEvidenceImpactWorkflow', 'ExecuteApprovedExternalSyncWorkflow']
  .map((name, i) => ({ workflowId: String(i), name, ontology: personal, publishedRevision: 1,
    publishedRelease: 'old', generation: '9' }));
const heads = workflows.map(w => ({ name: w.name, id: w.workflowId, same_body: true, revision: 1,
  published_revision: 1, published_release: 'old', publication_generation: '9' }));
const current = { baselineDigest: 'current', solutions: [
  { ontology: 'MDNCompany', ontologyRelease: 'stable' },
  { ontology: personal, version: '1.5.0', ontologyRelease: 'old' },
], workflows: [{ ontology: 'MDNCompany', publishedRelease: 'stable' }, ...workflows], schedules: [{ id: 'unchanged' }] };
const next = { version: '1.6.0', ontologyRelease: '1234567890abcdef' };
test('only PersonalLife and its published heads advance', () => {
  const target = makeTarget(current, next, heads, 'sync-sha', 'window-sha', 'personal-reconcile-sha', 'review-sha');
  assert.match(target.notes, /sync-sha.*window-sha.*review-sha.*personal-reconcile-sha/);
  assert.equal(target.baselineDigest, undefined);
  assert.deepEqual(target.schedules, current.schedules);
  assert.deepEqual(target.solutions[0], current.solutions[0]);
  assert.deepEqual(target.workflows[0], current.workflows[0]);
  for (const w of target.workflows.slice(1)) {
    assert.equal(w.publishedRelease, next.ontologyRelease);
    assert.equal(w.generation, '10');
  }
  assert.equal(current.workflows[1].generation, '9');
  assert.equal(current.solutions[1].version, '1.5.0');
});
test('1.5 to 1.6 installs the imported modules first and binds all four script hashes', () => {
  const scripts = scriptFiles(validateUpgrade(current.solutions[1], next));
  assert.deepEqual(scripts.map(s => s.name), ['wechat-window.mjs', 'wechat-action-review.mjs', 'sync-personal-life.mjs', 'wechat-reconcile.mjs']);
  assert(scripts.slice(0, 2).every(s => s.allowNew && existsSync(s.from)));
  assert.equal(scripts[0].to, join(homedir(), '.mdn-personal/runtime/sync/wechat-window.mjs'));
  assert.throws(() => makeTarget(current, next, heads, 'sync', null, 'writer', 'review'), /digest/);
  assert.throws(() => makeTarget(current, next, heads, 'sync', 'window', null, 'review'), /digest/);
  assert.throws(() => makeTarget(current, next, heads, 'sync', 'window', 'writer'), /digest/);
});

test('unpublished changes, partial workflow sets, stale pins and managed archives block publication', () => {
  for (const drift of [{ revision: 2 }, { same_body: false }, { published_release: 'other' },
    { publication_generation: '42' }, { id: 'unknown' }]) {
    assert.throws(() => makeTarget(current, next, [{ ...heads[0], ...drift }, ...heads.slice(1)], 'sync', 'window', 'writer', 'review'));
  }
  assert.throws(() => makeTarget(current, next, heads.slice(1), 'sync', 'window', 'writer', 'review'));
  const managed = structuredClone(current);
  managed.solutions[1].installationId = 'managed';
  assert.throws(() => makeTarget(managed, next, heads, 'sync', 'window', 'writer', 'review'));
});
test('Apollo plan must be ready, digest-bound, and contain exactly the scoped phases', () => {
  const target = { ...makeTarget(current, next, heads, 'sync', 'window', 'writer', 'review'), baselineDigest: 'new' };
  const phases = ['P0_PREFLIGHT_AND_BACKUP', 'P3_SOLUTIONS_AND_ALIGNMENTS', 'P4_WORKFLOW_REPIN',
    'P6_SCHEDULES_AND_ACCEPTANCE'].map(id => ({ id }));
  phases[1].actions = ['align_and_activate:PersonalLife@1.6.0:release=1234567890ab'];
  const plan = { currentBaselineDigest: 'current', targetBaselineDigest: 'new', readyToExecute: true, phases };
  validatePlan(plan, current, target);
  for (const drift of [{ readyToExecute: false }, { targetBaselineDigest: 'stale' }, { currentBaselineDigest: 'stale' },
    { phases: [...phases, { id: 'P5_AGENTS_AND_DEPENDENCIES' }] }]) {
    assert.throws(() => validatePlan({ ...plan, ...drift }, current, target));
  }
  phases[1].actions.push('align_and_activate:MDNCompany');
  assert.throws(() => validatePlan(plan, current, target));
});
test('grant change is additive and rollback removes only the delta', () => {
  const existing = [{ resource: 'PersonalLife', permission: 'manage_definition' },
    { resource: 'PersonalLife/action/BindExecutionContext', permission: 'apply_action' }];
  const issued = amendedGrants(existing);
  assert.equal(issued.length, existing.length + 1);
  assert.deepEqual(amendedGrants(issued), issued);
  const concurrent = { resource: 'PersonalLife/object/Task', permission: 'view_objects' };
  assert.deepEqual(amendedGrants([...issued, concurrent], issued.slice(existing.length)), [...existing, concurrent]);
  assert.throws(() => amendedGrants(issued, [existing[0]]));
});

test('only a confirmed publication can be rolled back, even if the other process used the same plan', () => {
  assert.equal(ownsPublication(null, 'base', 'base', 'target'), false);
  assert.throws(() => ownsPublication(null, 'target', 'base', 'target'), /Unconfirmed/);
  assert.throws(() => ownsPublication('target', 'other', 'base', 'target'), /Concurrent/);
  assert.equal(ownsPublication('target', 'target', 'base', 'target'), true);
});

test('concurrent apply is excluded until all compensation completes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'apollo-personal-lock-'));
  const path = join(dir, 'apply.lock');
  try {
    await assert.rejects(withApplyLock(path, async () => {
      await assert.rejects(withApplyLock(path, assert.fail), { code: 'EEXIST' });
      try { throw new Error('simulated failure'); }
      finally { await assert.rejects(withApplyLock(path, assert.fail), { code: 'EEXIST' }); }
    }), /simulated failure/);
    assert.equal(await withApplyLock(path, () => 1), 1);
  } finally { rmdirSync(dir); }
});

test('a loaded KeepAlive job in crash backoff can be observed without signaling another role', () => {
  const host = join(homedir(), '.mdn-personal/runtime/resident-host.mjs');
  const label = 'gui/' + process.getuid() + '/com.mandonothing.personal-life.worker';
  const status = label + ' = {\nstate = waiting\narguments = {\n/node\n' + host + '\nworker\n}\n}';
  const wait = inspectService('worker', cmd => { assert.equal(cmd, 'launchctl'); return status; });
  assert.deepEqual(wait, { label, pid: null });
  assert.throws(() => inspectService('indexer', () => status), /Unexpected launchd job/);
  assert.throws(() => inspectService('worker', () => status.replace(host, '/another/resident-host.mjs')));
  const running = status.replace('waiting', 'running\npid = 123');
  assert.deepEqual(inspectService('worker', cmd => cmd === 'ps' ? '/node ' + host + ' worker' : running),
    { label, pid: '123' });
});

test('a start log cannot mask a restarted resident or an indexer without PostgreSQL', () => {
  const pids = { worker: ['1','4'], gateway: ['2','5'], indexer: ['3','6'] };
  const live = role => ({ pid: pids[role][1] });
  const connected = () => '->127.0.0.1:5439 (ESTABLISHED)';
  checkResidentConnections(pids, live, connected);
  assert.throws(() => checkResidentConnections(pids, role => role === 'worker' ? { pid: '7' } : live(role), connected),
    /Resident restarted/);
  assert.throws(() => checkResidentConnections(pids, live, (_, args) => args.includes('6') ? '' : connected()),
    /PostgreSQL unavailable: indexer/);
});

test('activation and rollback freeze dispatch before snapshot, then pin cursors before publication', async () => {
  for (const source of ['old', 'new']) {
    const tx = {};
    const calls = [];
    const db = { schema: '"test"', lockKey: (...parts) => parts.join('/'), async query(sql, args, client) {
      assert.equal(client, tx);
      calls.push([sql, args]);
      return { rows: [{ acquired: true }] };
    } };
    const catalog = { async lockSolutionPublication(client) {
      assert.equal(client, tx);
      assert.equal(calls.length, 5);
      return { release: source };
    } };
    assert.deepEqual(await lockPublication(db, catalog, tx, source), { release: source });
    assert.match(calls[0][0], /^SET TRANSACTION ISOLATION LEVEL SERIALIZABLE$/);
    assert.match(calls[1][0], /^SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='45s'$/);
    assert.match(calls[2][0], /LOCK TABLE "test"\.action_effects IN EXCLUSIVE MODE NOWAIT;/);
    assert.match(calls[2][0], /WHERE ontology = 'PersonalLife' AND state IN \('pending', 'working'\)/);
    assert.match(calls[3][0], /^SELECT 1 FROM "test"\.semantic_index_cursors\s+WHERE ontology=\$1 AND release=\$2 ORDER BY owner, name FOR UPDATE NOWAIT$/);
    assert.deepEqual(calls[3][1], [personal, source]);
    assert.match(calls[4][0], /^SELECT pg_try_advisory_xact_lock/);
    assert.deepEqual(calls[4][1], ['publication/PersonalLife']);
  }
});

test('a busy cursor or competing publisher aborts before catalog mutation', async () => {
  for (const busyCursor of [true, false]) {
    const db = { schema: '"test"', lockKey: () => 'key', async query(sql) {
      if (busyCursor && sql.includes('semantic_index_cursors')) throw new Error('cursor busy');
      return { rows: [{ acquired: false }] };
    } };
    const catalog = { lockSolutionPublication() { assert.fail('unexpected catalog lock'); } };
    await assert.rejects(lockPublication(db, catalog, {}, 'old'), busyCursor ? /cursor busy/ : /Concurrent PersonalLife/);
  }
});

test('pending and leased external effects block publication, including in the existing transaction', async () => {
  const tx = {};
  const db = { schema: '"test"', async query(sql, args, client) {
    assert.equal(client, tx);
    assert.deepEqual(args, ['PersonalLife']);
    assert.match(sql, /action_effects WHERE ontology=\$1 AND state IN \('pending','working'\)/);
    return { rows: [{ n: '1' }] };
  } };
  await assert.rejects(blockers(db, tx), /Active work/);
});

test('recovery preserves concurrent Apollo publications before restore and before registration', async () => {
  const initial = { baselineId: 'original', baselineDigest: 'one' };
  const other = { baselineId: 'other', baselineDigest: 'two' };
  const recovered = { baselineId: 'recovery', baselineDigest: 'three' };
  for (const [reads, expected] of [
    [[other], []], [[initial, other], ['restore']],
    [[initial, initial, other], ['restore', 'register']],
  ]) {
    const events = [];
    await assert.rejects(recoverBaseline(initial, () => reads.shift(),
      () => { events.push('restore'); return recovered; },
      () => { events.push('register'); return recovered; }), /operator reconciliation/);
    assert.deepEqual(events, expected);
  }
  const reads = [initial, initial, recovered];
  await recoverBaseline(initial, () => reads.shift(), () => recovered, r => r);
  assert.equal(reads.length, 0);
  await assert.rejects(recoverBaseline(initial, () => initial, () => recovered, () => other),
    /operator reconciliation/);
});

test('rollback retries a vanished PID but revalidates job identity and never relaxes forward checks', async () => {
  const host = join(homedir(), '.mdn-personal/runtime/resident-host.mjs');
  const label = 'gui/' + process.getuid() + '/com.mandonothing.personal-life.worker';
  const waiting = label + ' = {\nstate = waiting\narguments = {\n/node\n' + host + '\nworker\n}\n}';
  const running = waiting.replace('waiting', 'running\npid = 123');
  const race = replacement => {
    const statuses = [running, replacement];
    return cmd => {
      if (cmd === 'launchctl') return statuses.shift();
      throw Object.assign(new Error('vanished'), { status: 1 });
    };
  };
  assert.throws(() => inspectService('worker', race(waiting)), /vanished/);
  assert.deepEqual(await inspectRecoveringService('worker', race(waiting)), { label, pid: null });
  await assert.rejects(inspectRecoveringService('worker', race(waiting.replace(host, '/wrong/job'))),
    /Unexpected launchd job/);
  await assert.rejects(inspectRecoveringService('worker', () => {
    throw Object.assign(new Error('invalid label'), { status: 1 });
  }), /invalid label/);
});

test('aborted P4 restores only its own file swaps even if the Hub is unavailable', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'apollo-personal-aborted-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const sha = value => createHash('sha256').update(value).digest('hex');
  const to = join(dir, 'installed');
  const backup = join(dir, 'prior');
  const changes = [{ name: 'prior', to, before: sha('old'), after: sha('new') }];
  const files = () => restoreFiles(dir, changes);
  const offline = () => { throw new Error('Hub unavailable'); };
  const recover = (committed, live) => recoverPublication(committed, live, 'base', 'release', files, offline);
  writeFileSync(backup, 'old');
  writeFileSync(to, 'new');
  await assert.rejects(recover(null, 'release'), /Unconfirmed/);
  await assert.rejects(recover('release', 'release'), /Hub unavailable/);
  assert.equal(readFileSync(to, 'utf8'), 'new');
  await recover(null, 'base');
  assert.equal(readFileSync(to, 'utf8'), 'old');
  writeFileSync(to, 'another operation');
  await assert.rejects(recover(null, 'base'), /Concurrent edit/);
  assert.equal(readFileSync(to, 'utf8'), 'another operation');
  writeFileSync(to, 'new');
  writeFileSync(backup, 'tampered');
  await assert.rejects(recover(null, 'base'), /Backup changed/);
  assert.equal(readFileSync(to, 'utf8'), 'new');
});

test('patch release preserves its contract and scopes the Apollo plan to the three personal workflows', () => {
  const previous = { id: personal, version: '1.6.0', links: ['TaskSupportedByEvidence'] };
  const candidate = { ...previous, version: '1.6.1' };
  const upgrade = validateUpgrade(previous, candidate);
  assert.equal(upgrade.tag, '161');
  assert.throws(() => validateUpgrade(previous, { ...candidate, links: [] }), /schema/);
  assert.throws(() => validateUpgrade(previous, previous), /Unsupported/);
  assert.throws(() => validateUpgrade(candidate, previous), /Unsupported/);
  const scripts = scriptFiles(upgrade);
  assert.deepEqual(scripts.map(s => s.name), ['wechat-window.mjs', 'wechat-action-review.mjs', 'sync-personal-life.mjs']);
  assert(scripts.every(s => s.to === join(homedir(), '.mdn-personal/runtime/sync', s.name)));
  assert(scripts.slice(0, 2).every(s => s.allowNew && existsSync(s.from)));

  const source = structuredClone(current);
  source.solutions[1].version = previous.version;
  source.solutions.push({ ontology: 'retired' });
  source.agents = { installationId: 'untouched' };
  source.schedules = [{ ontology: personal, id: 'personal-schedule' }, { ontology: 'MDNCompany', id: 'other' }];
  const control = { version: 'new-hub' };
  const scoped = { ...personalProjection(source, control), baselineDigest: 'scoped' };
  assert.equal(scoped.agents, null);
  assert.deepEqual(scoped.apollo, control);
  assert.equal(scoped.solutions.length, 1);
  assert.equal(scoped.workflows.length, 3);
  assert.deepEqual(scoped.schedules, [source.schedules[0]]);
  assert.throws(() => makeTarget(scoped, { ...next, version: candidate.version }, heads, 'sync', 'window'), /digest/);
  const target = { ...makeTarget(scoped, { ...next, version: candidate.version }, heads, 'sync', 'window', undefined, 'review'),
    baselineDigest: 'target' };
  assert.match(target.notes, /sync.*window.*review/);
  assert.match(target.baselineId, /^mdn-prod-personal-161-/);
  assert.equal(target.workflows.filter(w => w.publishedRelease === next.ontologyRelease).length, 3);
  assert.equal(source.workflows[1].publishedRelease, 'old');
  const phases = ['P0_PREFLIGHT_AND_BACKUP', 'P3_SOLUTIONS_AND_ALIGNMENTS', 'P4_WORKFLOW_REPIN',
    'P6_SCHEDULES_AND_ACCEPTANCE'].map(id => ({ id }));
  phases[1].actions = ['align_and_activate:PersonalLife@1.6.1:release=1234567890ab'];
  const plan = { readyToExecute: true, currentBaselineDigest: 'scoped', targetBaselineDigest: 'target', phases };
  validatePlan(plan, scoped, target);
  assert.throws(() => validatePlan(plan, source, target));
  assert.throws(() => requireUnusedId([target], target.baselineId), /already registered/);
  assert.throws(() => requireUnusedId(Array(200).fill(source), target.baselineId), /incomplete/);
  source.schedules[0].pinnedRelease = 'old';
  assert.throws(() => personalProjection(source, control), /explicit migration/);

  const prev161 = { id: personal, version: '1.6.1', links: ['TaskSupportedByEvidence'] };
  const cand162 = { ...prev161, version: '1.6.2' };
  const upg162 = validateUpgrade(prev161, cand162);
  assert.equal(upg162.patch, true);
  assert.equal(upg162.tag, '162');
  const src161 = structuredClone(current);
  src161.solutions[1].version = '1.6.1';
  src161.schedules = [{ ontology: personal, id: 'personal-schedule' }];
  const scoped161 = { ...personalProjection(src161, control), baselineDigest: 'scoped161' };
  assert.match(scoped161.baselineId, /^mdn-prod-personal-161-source-/);
  const target162 = { ...makeTarget(scoped161, { ...next, version: '1.6.2' }, heads, 'sync', 'window', undefined, 'review'),
    baselineDigest: 'target162' };
  assert.match(target162.baselineId, /^mdn-prod-personal-162-/);
  assert.match(target162.name, /1\.6\.2/);
  const phases162 = ['P0_PREFLIGHT_AND_BACKUP', 'P3_SOLUTIONS_AND_ALIGNMENTS', 'P4_WORKFLOW_REPIN',
    'P6_SCHEDULES_AND_ACCEPTANCE'].map(id => ({ id }));
  phases162[1].actions = ['align_and_activate:PersonalLife@1.6.2:release=1234567890ab'];
  validatePlan({ readyToExecute: true, currentBaselineDigest: 'scoped161', targetBaselineDigest: 'target162', phases: phases162 }, scoped161, target162);

  const prev162 = { id: personal, version: '1.6.2', links: ['TaskSupportedByEvidence'] };
  const cand163 = { ...prev162, version: '1.6.3' };
  const upg163 = validateUpgrade(prev162, cand163);
  assert.equal(upg163.patch, true);
  assert.equal(upg163.tag, '163');
  const scripts163 = scriptFiles(upg163);
  assert.deepEqual(scripts163.map(s => s.name), [
    'wechat-window.mjs', 'wechat-action-review.mjs', 'sync-personal-life.mjs',
    'event-clock.mjs', 'run-life-automation.mjs', 'verify-billing-input.mjs',
  ]);
  assert(scripts163.every(s => existsSync(s.from)));
  const src162 = structuredClone(current);
  src162.solutions[1].version = '1.6.2';
  src162.schedules = [{ ontology: personal, id: 'personal-schedule' }];
  const scoped162 = { ...personalProjection(src162, control), baselineDigest: 'scoped162' };
  assert.match(scoped162.baselineId, /^mdn-prod-personal-162-source-/);
  assert.throws(() => makeTarget(scoped162, { ...next, version: '1.6.3' }, heads, 'sync', 'window', undefined, 'review'), /digest/);
  assert.throws(() => makeTarget(scoped162, { ...next, version: '1.6.3' }, heads, 'sync', 'window', undefined, 'review',
    { eventClock: 'clk', lifeAutomation: 'auto' }), /digest/);
  const target163 = {
    ...makeTarget(scoped162, { ...next, version: '1.6.3' }, heads, 'sync', 'window', undefined, 'review',
      { eventClock: 'clk', lifeAutomation: 'auto', verifyBilling: 'bill' }),
    baselineDigest: 'target163',
  };
  assert.match(target163.baselineId, /^mdn-prod-personal-163-/);
  assert.match(target163.name, /1\.6\.3/);
  assert.match(target163.notes, /sync.*window.*review.*clk.*auto.*bill/);
  const phases163 = ['P0_PREFLIGHT_AND_BACKUP', 'P3_SOLUTIONS_AND_ALIGNMENTS', 'P4_WORKFLOW_REPIN',
    'P6_SCHEDULES_AND_ACCEPTANCE'].map(id => ({ id }));
  phases163[1].actions = ['align_and_activate:PersonalLife@1.6.3:release=1234567890ab'];
  validatePlan({ readyToExecute: true, currentBaselineDigest: 'scoped162', targetBaselineDigest: 'target163', phases: phases163 }, scoped162, target163);

  const prev163 = { id: personal, version: '1.6.3', links: ['TaskSupportedByEvidence'] };
  const cand170 = { ...prev163, version: '1.7.0', machineryUpdated: true };
  const upg170 = validateUpgrade(prev163, cand170);
  assert.equal(upg170.patch, false);
  assert.equal(upg170.scoped, true);
  assert.equal(upg170.tag, '170');
  const scripts170 = scriptFiles(upg170);
  assert.deepEqual(scripts170.map(s => s.name), [
    'wechat-window.mjs', 'wechat-action-review.mjs', 'sync-personal-life.mjs',
    'event-clock.mjs', 'run-life-automation.mjs', 'verify-billing-input.mjs',
  ]);
  const src163 = structuredClone(current);
  src163.solutions[1].version = '1.6.3';
  src163.schedules = [{ ontology: personal, id: 'personal-schedule' }];
  const scoped163 = { ...personalProjection(src163, control), baselineDigest: 'scoped163' };
  const target170 = {
    ...makeTarget(scoped163, { ...next, version: '1.7.0' }, heads, 'sync', 'window', undefined, 'review',
      { eventClock: 'clk', lifeAutomation: 'auto', verifyBilling: 'bill' }),
    baselineDigest: 'target170',
  };
  assert.match(target170.baselineId, /^mdn-prod-personal-170-/);
  assert.match(target170.name, /1\.7\.0/);
  const phases170 = ['P0_PREFLIGHT_AND_BACKUP', 'P3_SOLUTIONS_AND_ALIGNMENTS', 'P4_WORKFLOW_REPIN',
    'P6_SCHEDULES_AND_ACCEPTANCE'].map(id => ({ id }));
  phases170[1].actions = ['align_and_activate:PersonalLife@1.7.0:release=1234567890ab'];
  validatePlan({ readyToExecute: true, currentBaselineDigest: 'scoped163', targetBaselineDigest: 'target170', phases: phases170 }, scoped163, target170);
});

test('validateEngineDir enforces packaged engine layout, digest prefix, and Apollo baseline parity', t => {
  const enginesRoot = mkdtempSync(join(tmpdir(), 'apollo-engines-'));
  t.after(() => rmSync(enginesRoot, { recursive: true }));
  const digest = '98f92df550b0e6133cb0fb666b19b1aaba8838870adf1c841be4301dcf26298b';
  const engineName = 'foundry-0.20.2-049c10b-98f92df5';
  const engineDir = join(enginesRoot, engineName, 'dist/engine');
  mkdirSync(engineDir, { recursive: true });
  writeFileSync(join(engineDir, 'implementation.json'), JSON.stringify({ digest }));

  assert.deepEqual(validateEngineDir(engineDir, null, enginesRoot), { engineName, engineDigest: digest });
  assert.deepEqual(validateEngineDir(engineDir, { engineName, engineDigest: digest }, enginesRoot),
    { engineName, engineDigest: digest });
  assert.throws(() => validateEngineDir('/tmp/dev-worktree/dist/engine', null, enginesRoot), /must live under/);
  assert.throws(() => validateEngineDir(join(enginesRoot, engineName, 'dist'), null, enginesRoot), /Unexpected engine layout/);
  assert.throws(() => validateEngineDir(engineDir, { engineName: 'foundry-0.20.2-6d3fcd7-0f464f4a', engineDigest: digest }, enginesRoot),
    /engine name diverges/);
  assert.throws(() => validateEngineDir(engineDir, { engineName, engineDigest: '0'.repeat(64) }, enginesRoot),
    /engine digest diverges/);

  const badName = 'foundry-0.20.2-049c10b-deadbeef';
  const badDir = join(enginesRoot, badName, 'dist/engine');
  mkdirSync(badDir, { recursive: true });
  writeFileSync(join(badDir, 'implementation.json'), JSON.stringify({ digest }));
  assert.throws(() => validateEngineDir(badDir, null, enginesRoot), /digest prefix mismatch/);
});

test('the patch stages both checked dependencies and restores the previous importer on rollback', t => {
  const dir = mkdtempSync(join(tmpdir(), 'apollo-personal-bundle-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const files = scriptFiles({ patch: true }).map(file => ({ ...file, to: join(dir, 'dest-' + file.name) }));
  writeFileSync(files[0].to, 'prior-window');
  writeFileSync(files[2].to, 'prior-sync');
  const changes = [];
  for (const file of files) {
    const plan = planFile(file);
    backupFile(dir, plan);
    installFile(plan, changes);
    assert.equal(createHash('sha256').update(readFileSync(file.to)).digest('hex'), plan.after);
  }
  restoreFiles(dir, changes);
  assert.equal(readFileSync(files[0].to, 'utf8'), 'prior-window');
  assert.equal(existsSync(files[1].to), false);
  assert.equal(readFileSync(files[2].to, 'utf8'), 'prior-sync');
});

test('1.6.3 stages event-clock and billing dependencies in order and cleans them on rollback', t => {
  const dir = mkdtempSync(join(tmpdir(), 'apollo-personal-163-bundle-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const files = scriptFiles({ patch: true, version: '1.6.3' }).map(file => ({ ...file, to: join(dir, 'dest-' + file.name) }));
  writeFileSync(files[0].to, 'prior-window');
  writeFileSync(files[1].to, 'prior-review');
  writeFileSync(files[2].to, 'prior-sync');
  writeFileSync(files[4].to, 'prior-auto');
  const changes = [];
  for (const file of files) {
    const plan = planFile(file);
    backupFile(dir, plan);
    installFile(plan, changes);
    assert.equal(createHash('sha256').update(readFileSync(file.to)).digest('hex'), plan.after);
  }
  assert.equal(existsSync(files[3].to), true);
  assert.equal(existsSync(files[5].to), true);
  restoreFiles(dir, changes);
  assert.equal(readFileSync(files[0].to, 'utf8'), 'prior-window');
  assert.equal(readFileSync(files[1].to, 'utf8'), 'prior-review');
  assert.equal(readFileSync(files[2].to, 'utf8'), 'prior-sync');
  assert.equal(existsSync(files[3].to), false);
  assert.equal(readFileSync(files[4].to, 'utf8'), 'prior-auto');
  assert.equal(existsSync(files[5].to), false);
});

test('first installation and replacement of the WeChat dependency roll back without touching other files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'apollo-personal-scripts-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = { name: 'backup', from: join(dir, 'source'), to: join(dir, 'dest'), allowNew: true };
  writeFileSync(file.from, 'new');
  assert.throws(() => planFile({ ...file, allowNew: false }), { code: 'ENOENT' });
  const create = planFile(file);
  backupFile(dir, create);
  const changes = [];
  installFile(create, changes);
  assert.equal(readFileSync(file.to, 'utf8'), 'new');
  assert.throws(() => installFile(create, changes), { code: 'EEXIST' });
  assert.throws(() => backupFile(dir, create), /Concurrent creation/);
  writeFileSync(file.to, 'concurrent');
  assert.throws(() => restoreFiles(dir, changes), /Concurrent edit/);
  writeFileSync(file.to, 'new');
  restoreFiles(dir, changes);
  assert.throws(() => readFileSync(file.to), { code: 'ENOENT' });
  writeFileSync(file.to, 'prior');
  const update = planFile(file);
  backupFile(dir, update);
  const updated = [];
  installFile(update, updated);
  assert.equal(readFileSync(file.to, 'utf8'), 'new');
  restoreFiles(dir, updated);
  assert.equal(readFileSync(file.to, 'utf8'), 'prior');
});

test('full ListTasks probe verifies every task against authorized paged queries', async () => {
  const items = Array.from({ length: 132 }, (_, n) => ({ id: String(n) }));
  const query = (replacement, repeat = false) => async (path, body) => {
    if (path === 'functions') {
      assert.deepEqual(body, { function: 'ListTasks', input: { includeClosed: true } });
      return { count: replacement.length, items: replacement };
    }
    assert.equal(path, 'query');
    const rows = body.query.cursor ? items.slice(100) : items.slice(0, 100);
    return { items: rows.map(t => ({ ref: { type: 'Task', id: t.id } })),
      cursor: !body.query.cursor || repeat ? 'more' : null };
  };
  assert.equal((await probeTasks(query(items), true)).count, 132);
  const stalledClock = [1, 30_002];
  await assert.rejects(probeTasks(query(items), true, () => stalledClock.shift()), /gateway budget/);
  await assert.rejects(probeTasks(query(items.slice(0, 100)), true), /missed/);
  await assert.rejects(probeTasks(query([...items, items[0]]), true), /duplicate/);
  await assert.rejects(probeTasks(query(items, true), true), /stalled/);
  await assert.rejects(probeTasks(query([...items, { id: 'other' }]), true), /unexpected/);
});

const executorPath = join(homedir(), '.local/share/mdn-apollo-local/release/hub-eac207b-2adef970/platform-baseline.mjs');
test('installed Apollo executor verifies all callbacks and compensates once even after registration',
  { skip: !existsSync(executorPath) && 'Local Apollo installation unavailable' }, async () => {
    const { executePlatformHotCutover } = await import(executorPath);
    const ids = ['P0_PREFLIGHT_AND_BACKUP', 'P3_SOLUTIONS_AND_ALIGNMENTS', 'P4_WORKFLOW_REPIN',
      'P6_SCHEDULES_AND_ACCEPTANCE'];
    const plan = { readyToExecute: true, phases: ids.map(id => ({ id })) };
    for (const fault of ['none', 'backup', 'prewarm', 'repin', 'register', 'post', 'receipt', 'drift']) {
      const head = { baselineId: 'source', baselineDigest: 'source-hash' };
      const target = { baselineId: 'target', baselineDigest: 'target-hash' };
      const recovered = { baselineId: 'restored', baselineDigest: 'recovered-hash' };
      let live = head, registrations = 0, restores = 0, attempted = false;
      const seen = [];
      const phase = key => ({
        apply() {
          if (key === 'register') {
            attempted = true;
            live = target;
          }
          if (fault === key) throw Error('apply failed');
          return { key };
        },
        verify(stage, result) {
          seen.push(stage.id);
          assert.equal(result.key, key);
          if (key === 'register' && fault === 'post') throw Error('readback failed');
          return { ok: true };
        },
      });
      const steps = cutoverSteps({
        backup: phase('backup'), prewarm: phase('prewarm'), repin: phase('repin'), register: phase('register'),
        verifyOriginal() { assert.equal(live, head); return { restored: true }; },
        async restore() {
          restores++;
          const guard = recoveryGuard(live, head, target, attempted);
          await recoverBaseline(guard, () => live, () => recovered, item => {
            registrations++;
            live = item;
            return item;
          });
          return { restored: true, release: 'reverted' };
        },
      });
      const result = await executePlatformHotCutover({ plan, steps, onPhase(receipt) {
        if (receipt.phaseId !== ids[3]) return;
        if (fault === 'drift') live = { baselineId: 'someone-else', baselineDigest: 'other' };
        if (fault === 'receipt' || fault === 'drift') throw Error('receipt failed');
      } });
      if (fault === 'none') {
        assert.equal(result.status, 'converged');
        assert.deepEqual(seen, ids);
        assert.equal(restores, 0);
      } else if (fault === 'drift') {
        assert.equal(result.status, 'rollback_incomplete');
        assert.equal(restores, 1);
        assert.equal(registrations, 0);
        assert.equal(live.baselineId, 'someone-else');
      } else {
        assert.equal(result.status, 'rolled_back');
        assert(result.rollbackReceipts.every(r => r.result.restored === true));
        const count = ['backup', 'prewarm'].includes(fault) ? 0 : 1;
        assert.equal(restores, count);
        assert.equal(registrations, count);
        assert.equal(live, count ? recovered : head);
      }
    }
  });

test('neither direction can enter publication without the dispatch fence and an empty queue', async () => {
  for (const source of ['old', 'new']) {
    for (const reason of ['claim in progress', 'pending retry', 'expired lease']) {
      const db = { schema: '"test"', async query(sql) {
        if (sql.startsWith('SET ')) return;
        assert.match(sql, /LOCK TABLE "test"\.action_effects IN EXCLUSIVE MODE NOWAIT/);
        throw new Error(reason);
      } };
      const catalog = { lockSolutionPublication() { assert.fail('unexpected catalog lock'); } };
      await assert.rejects(lockPublication(db, catalog, {}, source), { message: reason });
    }
  }
});
