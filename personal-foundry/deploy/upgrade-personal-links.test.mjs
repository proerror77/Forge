import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { amendedGrants, blockers, checkResidentConnections, inspectService, makeTarget,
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
  const target = makeTarget(current, next, heads, 'sync-sha', 'personal-reconcile-sha');
  assert.match(target.notes, /sync-sha.*personal-reconcile-sha/);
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
test('unpublished changes, partial workflow sets, stale pins and managed archives block publication', () => {
  for (const drift of [{ revision: 2 }, { same_body: false }, { published_release: 'other' },
    { publication_generation: '42' }, { id: 'unknown' }]) {
    assert.throws(() => makeTarget(current, next, [{ ...heads[0], ...drift }, ...heads.slice(1)], 'sync'));
  }
  assert.throws(() => makeTarget(current, next, heads.slice(1), 'sync'));
  const managed = structuredClone(current);
  managed.solutions[1].installationId = 'managed';
  assert.throws(() => makeTarget(managed, next, heads, 'sync'));
});
test('Apollo plan must be ready, digest-bound, and contain exactly the scoped phases', () => {
  const target = { ...makeTarget(current, next, heads, 'sync'), baselineDigest: 'new' };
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

test('activation and rollback pin source cursors at the first snapshot before taking publication locks', async () => {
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
      assert.equal(calls.length, 4);
      return { release: source };
    } };
    assert.deepEqual(await lockPublication(db, catalog, tx, source), { release: source });
    assert.match(calls[0][0], /^SET TRANSACTION ISOLATION LEVEL SERIALIZABLE$/);
    assert.match(calls[1][0], /^SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='45s'$/);
    assert.match(calls[2][0], /^SELECT 1 FROM "test"\.semantic_index_cursors\s+WHERE ontology=\$1 AND release=\$2 ORDER BY owner, name FOR UPDATE NOWAIT$/);
    assert.deepEqual(calls[2][1], [personal, source]);
    assert.match(calls[3][0], /^SELECT pg_try_advisory_xact_lock/);
    assert.deepEqual(calls[3][1], ['publication/PersonalLife']);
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
