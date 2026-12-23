// PersonalLife 1.5 → 1.6 → 1.6.1 → 1.6.2 → 1.6.3 → 1.7.0 → 1.8.0 → 1.8.1 → 1.8.2 → 1.8.3. Only the Apollo executor may enter the mutation hooks.
// Usage: node upgrade-personal-links.mjs <packaged directory> [--apply <preview digest>]
import assert from 'node:assert/strict';
import { evaluateCandidate, supportedUpgrade } from './evaluate-personal-candidate.mjs';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, readFileSync, writeFileSync, statSync, renameSync, mkdirSync, mkdtempSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const home = join(homedir(), '.mdn-personal');
const root = join(homedir(), '.local/share/mdn-apollo-local');
const patchHub = join(root, 'release/hub-eac207b-2adef970');
const patchCommit = 'eac207bf0575d4da97b4e4e4539347d65f624789';
const installed = join(home, 'installation');
const syncFile = join(home, 'runtime/sync/sync-personal-life.mjs');
const syncSource = fileURLToPath(new URL('../sync/sync-personal-life.mjs', import.meta.url));
const reconcileSource = fileURLToPath(new URL('../../mdn-foundry/sync/wechat-reconcile.mjs', import.meta.url));
const reconcileFile = join(homedir(), '.mdn-company/runtime/sync/wechat-reconcile.mjs');
const ontology = 'PersonalLife';
const owner = 'sonic-personal';
const schema = 'eigos_personal_v100';
const manifest = 'installation.json';
const files = ['ontology.json', 'implementation.mjs', manifest];
const roles = ['gateway', 'worker', 'indexer'];
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const hash = data => createHash('sha256').update(data).digest('hex');
const checksum = path => hash(readFileSync(path));
const exec = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
const save = (path, doc) => writeFileSync(path, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
const flowNames = new Set(['AutoCompletePastConfirmedEventWorkflow', 'ReportRetractedEvidenceImpactWorkflow', 'ExecuteApprovedExternalSyncWorkflow']);

async function hub(path = '', body) {
  const token = readFileSync(join(root, 'secrets/operator-token'), 'utf8').trim();
  const response = await fetch('http://127.0.0.1:8090/api/v1/platform/baselines' + path, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
    // Synchronous backups and resident restarts may outlive idle HTTP connections.
    headers: { connection: 'close', authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert(response.ok, 'Apollo Hub ' + path + ' HTTP ' + response.status);
  return response.json();
}

function patchControlPlane() {
  for (const role of ['hub', 'spoke']) {
    const label = 'gui/' + process.getuid() + '/com.mandonothing.mdn-apollo-local.' + role;
    const status = exec('launchctl', ['print', label]);
    assert(/^\s*state = running\s*$/m.test(status) &&
      status.split('\n').some(line => line.trim() === join(patchHub, role + '.mjs')),
    'Apollo control plane changed: ' + role);
  }
  const { version } = readJson(join(patchHub, 'package.json'));
  assert.equal(version, '0.10.0');
  return { version: version + '+git.' + patchCommit.slice(0, 7), commitSha: patchCommit,
    hubDigest: checksum(join(patchHub, 'hub.mjs')), spokeDigest: checksum(join(patchHub, 'spoke.mjs')) };
}

// The production registry head remains the concurrency guard. Only the scoped
// projection participates in planning and registration, including on rollback.
export function personalProjection(source, controlPlane) {
  const solutions = source.solutions.filter(s => s.ontology === ontology);
  const workflows = source.workflows.filter(w => w.ontology === ontology);
  const schedules = source.schedules.filter(s => s.ontology === ontology);
  assert.equal(solutions.length, 1);
  assert.equal(workflows.length, 3);
  assert.deepEqual(new Set(workflows.map(w => w.name)), flowNames);
  assert.equal(new Set(workflows.map(w => w.workflowId)).size, 3);
  assert(!schedules.some(s => s.pinnedRelease), 'Pinned personal schedules need explicit migration');
  const sourceVersion = solutions[0].version || '1.6.0';
  const sourceTag = sourceVersion.replaceAll('.', '');
  return structuredClone({
    format: source.format, stage: source.stage, channel: source.channel,
    baselineId: 'mdn-prod-personal-' + sourceTag + '-source-' + solutions[0].ontologyRelease.slice(0, 16),
    name: 'PersonalLife ' + sourceVersion + ' · scoped source', apollo: controlPlane, foundry: source.foundry,
    solutions, workflows, schedules, agents: null,
  });
}

export function requireUnusedId(entries, id) {
  assert(entries.length < 200, 'Apollo baseline listing is incomplete');
  assert(!entries.some(b => b.baselineId === id), 'Target baseline already registered');
}

export async function probeTasks(post, includeClosed, clock = () => performance.now()) {
  const started = clock();
  const result = await post('functions', { function: 'ListTasks', input: { includeClosed } });
  const elapsedMs = Math.ceil(clock() - started);
  assert(elapsedMs <= 30_000, 'ListTasks exceeded the gateway budget');
  assert(Array.isArray(result.items) && result.count === result.items.length, 'ListTasks readback failed');
  if (includeClosed) {
    const ids = new Set(result.items.map(t => t.id));
    assert(ids.size === result.count, 'ListTasks duplicate task');
    const seen = new Set();
    let cursor;
    do {
      const page = await post('query', { query: { type: 'Task', limit: 100, ...(cursor ? { cursor } : {}) } });
      assert(Array.isArray(page.items), 'Task query unavailable');
      for (const row of page.items) {
        assert(row.ref.type === 'Task' && row.ref.id && ids.delete(row.ref.id), 'ListTasks missed a Task');
      }
      cursor = page.cursor ?? page.nextCursor;
      if (cursor) {
        assert(page.items.length && !seen.has(cursor), 'Task pagination stalled');
        seen.add(cursor);
      }
    } while (cursor);
    assert(!ids.size, 'ListTasks returned unexpected tasks');
  }
  return { includeClosed, count: result.count, elapsedMs };
}

export function validateUpgrade(previous, candidate) {
  const upgrade = supportedUpgrade(previous.version, candidate.version);
  if (upgrade.patch) {
    assert.deepEqual({ ...candidate, version: previous.version }, previous,
      'PersonalLife patch must preserve the full ontology schema');
  }
  return upgrade;
}

const ENGINE_NAME_RE = /^foundry-0\.20\.\d+-[0-9a-f]{7,40}-([0-9a-f]{8})$/;

export function validateEngineDir(engineDir, foundryBaseline = null, enginesRoot = join(homedir(), '.mdn-engines')) {
  assert.equal(typeof engineDir, 'string', 'Missing MDN_FOUNDRY_ENGINE_DIR');
  const normalized = resolve(engineDir);
  const rootDir = resolve(enginesRoot);
  const prefix = rootDir.endsWith('/') ? rootDir : rootDir + '/';
  assert(normalized.startsWith(prefix), 'Engine directory must live under ' + rootDir);
  const parts = normalized.slice(prefix.length).split('/');
  assert(parts.length === 3 && parts[1] === 'dist' && parts[2] === 'engine',
    'Unexpected engine layout: ' + normalized);
  const [engineName] = parts;
  const match = ENGINE_NAME_RE.exec(engineName);
  assert(match, 'Unsupported Foundry engine name: ' + engineName);
  const { digest } = readJson(join(normalized, 'implementation.json'));
  assert.match(digest, /^[a-f0-9]{64}$/, 'Invalid engine implementation digest');
  assert.equal(digest.slice(0, 8), match[1], 'Engine directory digest prefix mismatch');
  if (foundryBaseline) {
    assert.equal(foundryBaseline.engineName, engineName, 'Host engine name diverges from Apollo baseline');
    assert.equal(foundryBaseline.engineDigest, digest, 'Host engine digest diverges from Apollo baseline');
  }
  return { engineName, engineDigest: digest };
}

export function scriptFiles(upgrade) {
  const isScoped = upgrade.scoped ?? upgrade.patch;
  const dependencies = ['wechat-window.mjs', 'wechat-action-review.mjs'];
  const scripts = [
    ...dependencies.map(name => ({
      name, from: fileURLToPath(new URL('../sync/' + name, import.meta.url)),
      to: join(home, 'runtime/sync', name), allowNew: true,
    })),
    { name: 'sync-personal-life.mjs', from: syncSource, to: syncFile },
  ];
  if (upgrade.version === '1.6.3' || upgrade.version === '1.7.0' || upgrade.version === '1.8.0' || upgrade.version === '1.8.1' || upgrade.version === '1.8.2' || upgrade.version === '1.8.3') {
    scripts.push(
      { name: 'event-clock.mjs', from: fileURLToPath(new URL('../sync/event-clock.mjs', import.meta.url)),
        to: join(home, 'runtime/sync/event-clock.mjs'), allowNew: true },
      { name: 'run-life-automation.mjs', from: fileURLToPath(new URL('../sync/run-life-automation.mjs', import.meta.url)),
        to: join(home, 'runtime/sync/run-life-automation.mjs') },
      { name: 'verify-billing-input.mjs', from: fileURLToPath(new URL('../sync/verify-billing-input.mjs', import.meta.url)),
        to: join(home, 'runtime/sync/verify-billing-input.mjs'), allowNew: true },
    );
  }
  if (upgrade.version === '1.8.1' || upgrade.version === '1.8.2' || upgrade.version === '1.8.3') {
    scripts.push(
      { name: 'event-source-identity.mjs', from: fileURLToPath(new URL('../sync/event-source-identity.mjs', import.meta.url)),
        to: join(home, 'runtime/sync/event-source-identity.mjs'), allowNew: true },
      { name: 'variflight-client.mjs', from: fileURLToPath(new URL('../sync/variflight-client.mjs', import.meta.url)),
        to: join(home, 'runtime/sync/variflight-client.mjs'), allowNew: true },
      { name: 'verify-flight-arrivals.mjs', from: fileURLToPath(new URL('../sync/verify-flight-arrivals.mjs', import.meta.url)),
        to: join(home, 'runtime/sync/verify-flight-arrivals.mjs'), allowNew: true },
    );
  }
  if (!isScoped) scripts.push({ name: 'wechat-reconcile.mjs', from: reconcileSource, to: reconcileFile });
  return scripts;
}

export function makeTarget(current, next, heads, syncHash, windowHash, reconcileHash, reviewHash, extra = {}) {
  const out = structuredClone(current);
  const sol = out.solutions.find(s => s.ontology === ontology);
  const upgrade = supportedUpgrade(sol.version, next.version);
  const isScoped = upgrade.scoped ?? upgrade.patch;
  assert(!sol.installationId && !sol.apolloInstallationId && !sol.archiveDigest, 'Managed archive requires its own adapter');
  assert.equal(heads.length, 3);
  const flows = out.workflows.filter(w => w.ontology === ontology);
  assert.equal(flows.length, 3);
  for (const w of flows) {
    const h = heads.find(row => row.id === w.workflowId);
    assert(h?.same_body && h.name === w.name && flowNames.has(w.name), 'Workflow body or identity drift');
    assert.equal(h.revision, h.published_revision);
    assert.equal(h.published_revision, w.publishedRevision);
    assert.equal(h.published_release, sol.ontologyRelease);
    assert.equal(w.publishedRelease, sol.ontologyRelease);
    assert.equal(String(h.publication_generation), w.generation);
    w.publishedRelease = next.ontologyRelease;
    w.generation = String(BigInt(w.generation) + 1n);
  }
  Object.assign(sol, next);
  out.baselineId = 'mdn-prod-personal-' + upgrade.tag + '-' + next.ontologyRelease.slice(0, 16);
  out.name = upgrade.version === '1.8.3'
    ? 'PersonalLife 1.8.3 · allow governed Outbox calendar_update writeback for completed flight events'
    : upgrade.version === '1.8.2'
      ? 'PersonalLife 1.8.2 · observational Machinery transitions for terminal CorrectEventFlight'
      : upgrade.version === '1.8.1'
        ? 'PersonalLife 1.8.1 · source-ID replay guard, flight arrival verification and terminal flight rebind'
        : upgrade.version === '1.8.0'
          ? 'PersonalLife 1.8.0 · local private semantic search, EvidencedRecord graph and typed objectParameters'
          : upgrade.version === '1.7.0'
            ? 'PersonalLife 1.7.0 · Machinery conformance, terminal guards and native security'
            : upgrade.version === '1.6.3'
              ? 'PersonalLife 1.6.3 · native event clock and external effect receipts'
              : upgrade.version === '1.6.2'
                ? 'PersonalLife 1.6.2 · structural WeChat review and Person activation'
                : upgrade.patch
                  ? 'PersonalLife 1.6.1 · task queries and WeChat coverage'
                  : 'PersonalLife 1.6 · execution evidence and participants';
  const requiresExtra = upgrade.version === '1.6.3' || upgrade.version === '1.7.0' || upgrade.version === '1.8.0' || upgrade.version === '1.8.1' || upgrade.version === '1.8.2' || upgrade.version === '1.8.3';
  const requires181 = upgrade.version === '1.8.1' || upgrade.version === '1.8.2' || upgrade.version === '1.8.3';
  const hasExtra = !requiresExtra ||
    Boolean(extra?.eventClock && extra?.lifeAutomation && extra?.verifyBilling);
  const has181 = !requires181 ||
    Boolean(extra?.eventSourceIdentity && extra?.variflightClient && extra?.verifyFlightArrivals);
  assert(syncHash && windowHash && reviewHash && hasExtra && has181 && (isScoped || reconcileHash), 'Missing sync script digest');
  out.notes = 'PersonalLife only. Sync SHA256 ' + syncHash + '. WeChat window SHA256 ' + windowHash +
    '. WeChat action review SHA256 ' + reviewHash +
    (requiresExtra
      ? '. Event clock SHA256 ' + extra.eventClock + '. Life automation SHA256 ' + extra.lifeAutomation +
        '. Billing verifier SHA256 ' + extra.verifyBilling
      : '') +
    (requires181
      ? '. Event source identity SHA256 ' + extra.eventSourceIdentity +
        '. VariFlight client SHA256 ' + extra.variflightClient +
        '. Flight arrival verifier SHA256 ' + extra.verifyFlightArrivals
      : '') +
    (isScoped ? '' : '. WeChat personal writer SHA256 ' + reconcileHash) +
    '. Business acceptance recorded separately.';
  delete out.baselineDigest;
  return out;
}

export function validatePlan(plan, current, target) {
  assert.equal(plan.readyToExecute, true, 'Hub plan blocked');
  assert.equal(plan.currentBaselineDigest, current.baselineDigest);
  assert.equal(plan.targetBaselineDigest, target.baselineDigest);
  assert.deepEqual(plan.phases.map(p => p.id), [
    'P0_PREFLIGHT_AND_BACKUP', 'P3_SOLUTIONS_AND_ALIGNMENTS', 'P4_WORKFLOW_REPIN', 'P6_SCHEDULES_AND_ACCEPTANCE',
  ]);
  const sol = target.solutions.find(s => s.ontology === ontology);
  supportedUpgrade(current.solutions.find(s => s.ontology === ontology).version, sol.version);
  assert.deepEqual(plan.phases[1].actions, ['align_and_activate:PersonalLife@' + sol.version +
    ':release=' + sol.ontologyRelease.slice(0, 12)]);
}

const grantDelta = [
  { resource: 'PersonalLife/action/BindExecutionContext', permission: 'apply_action' },
  { resource: 'PersonalLife/function/BindExecutionContextImpl', permission: 'execute_function' },
];
const localEmbeddingGrantDelta = [
  { resource: 'PersonalLife/function/embedTextLocal', permission: 'execute_function' },
];
const flightClosedLoopGrantDelta = [
  { resource: 'PersonalLife/action/VerifyFlightArrival', permission: 'apply_action' },
  { resource: 'PersonalLife/function/VerifyFlightArrivalImpl', permission: 'execute_function' },
  { resource: 'PersonalLife/action/CorrectEventFlight', permission: 'apply_action' },
  { resource: 'PersonalLife/function/CorrectEventFlightImpl', permission: 'execute_function' },
];
export function grantDeltaForUpgrade(upgrade) {
  if (upgrade?.version === '1.8.1') return flightClosedLoopGrantDelta;
  if (upgrade?.version === '1.8.0') return localEmbeddingGrantDelta;
  if (!(upgrade?.scoped ?? upgrade?.patch)) return grantDelta;
  return [];
}
export function grantSubjectsForUpgrade(upgrade) {
  if (upgrade?.version === '1.8.1') return [owner];
  if (upgrade?.version === '1.8.0') return [owner, 'sonic-personal-reviewer'];
  if (!(upgrade?.scoped ?? upgrade?.patch)) return [owner];
  return [];
}
export function amendedGrants(prior, remove = [], delta = grantDelta) {
  const matches = (a, b) => a.resource === b.resource && a.permission === b.permission;
  if (remove.length) {
    assert(remove.every(item => delta.some(g => matches(g, item))));
    return prior.filter(g => !remove.some(item => matches(g, item)));
  }
  return [...prior, ...delta.filter(item => !prior.some(g => matches(g, item)))];
}

export function planFile(item) {
  let before;
  try { before = checksum(item.to); }
  catch (e) {
    if (!item.allowNew || e.code !== 'ENOENT') throw e;
    before = null;
  }
  return { ...item, before, after: checksum(item.from) };
}

export function backupFile(dir, c) {
  if (c.before === null) {
    assert.equal(planFile(c).before, null, 'Concurrent creation of ' + c.to);
    return;
  }
  const bytes = readFileSync(c.to);
  assert.equal(hash(bytes), c.before);
  writeFileSync(join(dir, c.name), bytes, { mode: 0o600 });
}

export function installFile(c, changed) {
  const bytes = readFileSync(c.from);
  assert.equal(hash(bytes), c.after);
  if (c.before === null) {
    // A first installation must never replace a file created since the preview.
    const tmp = c.to + '.' + randomUUID();
    writeFileSync(tmp, bytes, { mode: 0o600, flag: 'wx' });
    try {
      linkSync(tmp, c.to);
      changed.push(c);
    } finally { unlinkSync(tmp); }
  } else if (c.before !== c.after) {
    replace(c.to, bytes, c.before);
    changed.push(c);
  } else {
    assert.equal(checksum(c.to), c.before, 'Concurrent edit of ' + c.to);
  }
}

function replace(path, bytes, expected) {
  const tmp = path + '.' + randomUUID();
  writeFileSync(tmp, bytes, { mode: statSync(path).mode & 0o777, flag: 'wx' });
  try {
    assert.equal(checksum(path), expected, 'Concurrent edit of ' + path);
    renameSync(tmp, path);
  } catch (e) { unlinkSync(tmp); throw e; }
}

export function inspectService(role, read = exec) {
  assert(roles.includes(role));
  const label = 'gui/' + process.getuid() + '/com.mandonothing.personal-life.' + role;
  const status = read('launchctl', ['print', label]);
  const host = join(home, 'runtime/resident-host.mjs');
  const args = status.match(/arguments = \{([^}]*)\}/)?.[1]?.trim().split(/\s+/);
  assert(status.startsWith(label + ' = {') && args?.length === 3 &&
    args[1] === host && args[2] === role, 'Unexpected launchd job: ' + role);
  const pid = status.match(/^\s*pid = (\d+)/m)?.[1];
  // KeepAlive can be in crash backoff, with a loaded job and no process.
  if (!pid || !/^\s*state = running\s*$/m.test(status)) return { label, pid: null };
  assert.equal(read('ps', ['-p', pid, '-o', 'command=']).trim(), args.join(' '));
  return { label, pid };
}

// Only recovery tolerates the narrow launchctl-print / ps race. Every retry
// validates the complete job label and arguments again before trusting a PID.
export async function inspectRecoveringService(role, read = exec) {
  for (let attempt = 0; ; attempt++) {
    let vanished = false;
    try {
      return inspectService(role, (cmd, args) => {
        try { return read(cmd, args); }
        catch (error) {
          vanished = cmd === 'ps' && error.status === 1;
          throw error;
        }
      });
    } catch (error) {
      if (!vanished || attempt >= 8) throw error;
      await delay(150);
    }
  }
}

function service(role) {
  const rec = inspectService(role);
  assert(rec.pid, 'Resident not running: ' + role);
  return rec;
}

export function checkResidentConnections(pids, lookup = service, read = exec) {
  for (const role of roles) {
    const pid = pids[role][1];
    assert.equal(lookup(role).pid, pid, 'Resident restarted: ' + role);
    if (role === 'gateway') continue;
    const sockets = read('/usr/sbin/lsof', ['-nP', '-a', '-p', pid, '-iTCP:5439', '-sTCP:ESTABLISHED']);
    assert(sockets.includes('->127.0.0.1:5439 (ESTABLISHED)'), 'Resident PostgreSQL unavailable: ' + role);
  }
}

async function settleResidents(sol, pids) {
  // personal_resident_start is logged before checkInstallation and the queue loops.
  // Observe stable identities and actual DB connections across two idle ticks.
  checkResidentConnections(pids);
  await delay(2500);
  await health(sol);
  checkResidentConnections(pids);
}

async function health(sol) {
  const response = await fetch('http://127.0.0.1:4781/health', { signal: AbortSignal.timeout(3500), redirect: 'error' });
  assert(response.ok);
  const h = await response.json();
  assert.equal(h.status, 'ok');
  assert.equal(h.ontologyRelease, sol.ontologyRelease);
  assert.equal(h.definitionDigest, sol.definitionDigest);
  assert.equal(h.implementationDigest, sol.runtimeId);
}

async function roll(sol, db, recovering = false) {
  const pids = {};
  for (const role of roles) {
    const log = join(home, 'logs', role + '.out.log');
    const offset = statSync(log).size;
    if (role === 'indexer') await blockers(db);
    const { label, pid } = recovering ? await inspectRecoveringService(role) : service(role);
    if (pid) {
      try { exec('launchctl', ['kill', 'SIGTERM', label]); }
      catch (error) {
        // A crashing process can exit between print and kill. Never signal a replacement.
        if (!recovering || (await inspectRecoveringService(role)).pid === pid) throw error;
      }
    }
    // A registered KeepAlive job without a PID will start again under its own
    // throttle policy. Wait for its fresh digest and identity without unloading it.
    const deadline = Date.now() + 45000;
    while (true) {
      await delay(350);
      try {
        const next = service(role);
        assert.notEqual(next.pid, pid);
        const entries = readFileSync(log).subarray(offset).toString().split('\n');
        assert(entries.some(line => {
          try {
            const e = JSON.parse(line);
            return e.event === 'personal_resident_start' && e.role === role && e.definitionDigest === sol.definitionDigest;
          } catch { return false; }
        }));
        await health(sol);
        await delay(400);
        assert.equal(service(role).pid, next.pid);
        pids[role] = [pid, next.pid];
        break;
      } catch (e) {
        if (Date.now() > deadline) throw new Error('Resident did not converge: ' + role, { cause: e });
      }
    }
  }
  await settleResidents(sol, pids);
  return pids;
}

function backup(dir) {
  assert(exec('docker', ['port', 'mdn-company-pg17', '5432/tcp']).includes('127.0.0.1:5439'));
  const dump = join(dir, 'personal.dump');
  const fd = openSync(dump, 'wx', 0o600);
  try {
    exec('docker', ['exec', 'mdn-company-pg17', 'sh', '-c',
      'exec pg_dump -U "$POSTGRES_USER" -d mdn_company -n eigos_personal_v100 -Fc'], {
      stdio: ['ignore', fd, 'pipe'], timeout: 120000,
    });
  } finally { closeSync(fd); }
  const input = openSync(dump, 'r');
  try {
    const toc = exec('docker', ['exec', '-i', 'mdn-company-pg17', 'pg_restore', '-l'], { stdio: [input, 'pipe', 'pipe'] });
    assert(toc.includes('TABLE DATA eigos_personal_v100 objects') && toc.includes('TABLE DATA eigos_personal_v100 links'));
  } finally { closeSync(input); }
  const sqlite = join(dir, 'fleet.sqlite');
  assert(!sqlite.includes("'"));
  exec('sqlite3', ['-readonly', join(root, 'state/fleet.sqlite'), ".backup '" + sqlite + "'"]);
  // SQLite's completed .backup is standalone. A read-only WAL open would
  // otherwise require sidecars that do not exist on a fresh snapshot.
  assert.equal(exec('sqlite3', ['-readonly', 'file:' + sqlite + '?immutable=1', 'PRAGMA quick_check']).trim(), 'ok');
  return { schema, dump: checksum(dump), fleet: checksum(sqlite) };
}

async function heads(db, tx) {
  return (await db.query(`SELECT id::text, name, revision, published_revision, published_target,
    published_release, publication_generation::text, body=published_body AS same_body
    FROM ${db.schema}.workflows WHERE owner=$1 AND ontology=$2 AND published_revision IS NOT NULL ORDER BY id`,
    [owner, ontology], tx)).rows;
}

export async function lockPublication(db, catalog, tx, expectedRelease) {
  const query = (sql, values = []) => db.query(sql, values, tx);
  await query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
  await query("SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='45s'");
  // Fence both forward and reverse publications before taking a queue snapshot.
  // The EXCLUSIVE table lock blocks claims (FOR UPDATE), enqueues and retries.
  const gate = readFileSync(new URL('./effect-dispatch-preflight.sql', import.meta.url), 'utf8');
  await query(gate.replaceAll('eigos_personal_v100.', db.schema + '.'));
  // Pin the exact cursors activation will move in the same serializable snapshot.
  // New indexer claims use SKIP LOCKED. Never wait here for another publisher
  // that already holds the advisory lock and may itself need these cursors.
  await query(`SELECT 1 FROM ${db.schema}.semantic_index_cursors
    WHERE ontology=$1 AND release=$2 ORDER BY owner, name FOR UPDATE NOWAIT`, [ontology, expectedRelease]);
  const lock = await query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',
    [db.lockKey('publication', ontology)]);
  assert.equal(lock.rows[0]?.acquired, true, 'Concurrent PersonalLife publication');
  const live = await catalog.lockSolutionPublication(tx);
  assert.equal(live.release, expectedRelease);
  return live;
}

export async function blockers(db, tx) {
  const result = await db.query(`SELECT
    (SELECT count(*) FROM ${db.schema}.workflow_runs WHERE ontology=$1 AND state IN ('pending','working','failed','waiting-proposal')) +
    (SELECT count(*) FROM ${db.schema}.action_effects WHERE ontology=$1 AND state IN ('pending','working')) +
    (SELECT count(*) FROM ${db.schema}.tasks WHERE ontology=$1 AND state IN ('submitted','working')) +
    (SELECT count(*) FROM ${db.schema}.index_transactions WHERE ontology=$1 AND state IN ('pending','failed')) AS n`, [ontology], tx);
  assert.equal(Number(result.rows[0].n), 0, 'Active work or queue blockers');
}

// Exclusive across preview revalidation, every Apollo hook and all compensation.
// A process crash leaves an inspectable lock. Never steal it on a timeout.
export async function withApplyLock(path, fn) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, String(process.pid));
    return await fn();
  } finally {
    closeSync(fd);
    unlinkSync(path);
  }
}

export function ownsPublication(committedRelease, liveRelease, original, target) {
  if (!committedRelease) {
    assert.equal(liveRelease, original, 'Unconfirmed publication. Do not revert another execution');
    return false;
  }
  assert.equal(committedRelease, target);
  assert.equal(liveRelease, committedRelease, 'Concurrent publication. Recovery paused');
  return true;
}

// An aborted transaction may already have swapped a subset of files. Check
// ownership against PostgreSQL before touching them, independently of the Hub.
export function restoreFiles(dir, changed) {
  const backups = changed.map(c => {
    assert.equal(checksum(c.to), c.after, 'Concurrent edit of ' + c.to);
    if (c.before === null) return null;
    const bytes = readFileSync(join(dir, c.name));
    assert.equal(hash(bytes), c.before, 'Backup changed: ' + c.name);
    return bytes;
  });
  // Restore the importing script before removing a newly installed dependency.
  for (let i = changed.length - 1; i >= 0; i--) {
    const c = changed[i];
    if (c.before === null) {
      assert.equal(checksum(c.to), c.after, 'Concurrent edit of ' + c.to);
      unlinkSync(c.to);
    } else replace(c.to, backups[i], c.after);
  }
}

export async function recoverPublication(committedRelease, liveRelease, original, target, files, recover) {
  if (!ownsPublication(committedRelease, liveRelease, original, target)) {
    files();
    return;
  }
  await recover();
}

function requireBaseline(observed, expected) {
  assert(observed?.baselineId === expected.baselineId && observed?.baselineDigest === expected.baselineDigest,
    'Apollo production baseline changed. Preserve latest registration for operator reconciliation');
}

// The local apply lock does not serialize unrelated Apollo clients. Re-read
// immediately before each compensating mutation and verify the final Hub head.
export async function recoverBaseline(current, read, restore, register) {
  requireBaseline(await read(), current);
  const recovered = await restore();
  if (!recovered) return;
  requireBaseline(await read(), current);
  const receipt = await register(recovered);
  requireBaseline(receipt, recovered);
  requireBaseline(await read(), recovered);
}

// Apollo compensates every attempted phase in reverse order, including an
// apply that threw before returning a receipt. P4 and P6 share one publication:
// never attempt a second reversal after a partial or ambiguous compensation.
export function cutoverSteps({ backup, prewarm, repin, register, restore, verifyOriginal }) {
  let recovery;
  const compensate = async () => {
    recovery ??= Promise.resolve().then(restore);
    return await recovery;
  };
  const readOnlyRollback = async () => recovery ? await recovery : verifyOriginal();
  return {
    P0_PREFLIGHT_AND_BACKUP: { ...backup, rollback: readOnlyRollback },
    P3_SOLUTIONS_AND_ALIGNMENTS: { ...prewarm, rollback: readOnlyRollback },
    P4_WORKFLOW_REPIN: { ...repin, rollback: compensate },
    P6_SCHEDULES_AND_ACCEPTANCE: { ...register, rollback: compensate },
  };
}

export function recoveryGuard(observed, head, target, registrationAttempted) {
  if (registrationAttempted && observed.baselineId === target.baselineId) {
    requireBaseline(observed, target);
    return target;
  }
  requireBaseline(observed, head);
  return head;
}

async function main() {
  const args = process.argv.slice(2);
  assert(args.length === 1 || (args.length === 3 && args[1] === '--apply'), 'Expected candidate directory [--apply previewDigest]');
  if (args.length === 1) return run(args);
  return withApplyLock(join(home, 'state/apollo-personal-upgrade.lock'), () => run(args));
}

async function run(args) {
  const candidate = resolve(args[0]);
  const cfg = parseEnv(readFileSync(join(home, 'env'), 'utf8'));
  const uri = new URL(cfg.DATABASE_URL);
  assert.equal(uri.host, '127.0.0.1:5439');
  assert.equal(uri.pathname, '/mdn_company');
  assert.equal(cfg.EIGOS_PG_SCHEMA, schema);
  assert.equal(cfg.EIGOS_SOLUTION_MANIFEST, join(installed, manifest));
  validateEngineDir(cfg.MDN_FOUNDRY_ENGINE_DIR);
  Object.assign(process.env, cfg, { FOUNDRY_PG_SCHEMA: schema });
  const engine = path => import(join(cfg.MDN_FOUNDRY_ENGINE_DIR, 'packages', path + '.js'));

  const { loadInstallation } = await engine('runtime/installation');
  const { openInstallation } = await engine('runtime/open-installation');
  const { canReuseProjectionInPlace } = await engine('runtime/metadata');
  const { digest } = await engine('core/identity');
  const { Access, setGrants } = await engine('runtime/access');
  const { Automation } = await engine('runtime/automation');
  const old = await loadInstallation(join(installed, manifest));
  const next = await loadInstallation(join(candidate, manifest));
  const upgrade = validateUpgrade(old.model.document, next.model.document);
  const isScoped = upgrade.scoped ?? upgrade.patch;
  const apolloDir = isScoped ? patchHub : join(root, 'release/hub-c2f178a-5c9ccc53');
  const controlPlane = isScoped ? patchControlPlane() : null;
  const apollo = await import(join(apolloDir, 'platform-baseline.mjs'));
  const baseline = async () => {
    if (isScoped) assert.deepEqual(patchControlPlane(), controlPlane);
    return (await hub('?stage=production'))[0].manifest;
  };
  const head = await baseline();
  const current = isScoped ? apollo.validatePlatformBaseline(personalProjection(head, controlPlane)) : head;
  validateEngineDir(cfg.MDN_FOUNDRY_ENGINE_DIR, current.foundry);
  const unused = async id => requireUnusedId(await hub('?limit=200'), id);
  const original = current.solutions.find(s => s.ontology === ontology);
  const { owner: subject, scopes, clientId } = readJson(join(home, 'tokens.json')).tokens.operator;
  assert.equal(subject, owner);
  assert(scopes.includes('ontology:write'));
  const principal = { owner, scopes, clientId };
  const prior = openInstallation(old);
  const updated = openInstallation(next);
  const { db, metadata } = updated;
  try {
    assert.equal(db.rawSchema, schema);
    assert.equal(original.version, upgrade.previous);
    for (const [dir, pkg] of [[installed, old], [candidate, next]]) {
      const doc = readJson(join(dir, manifest));
      assert.equal(doc.definition, files[0]);
      assert.equal(doc.implementation.file, files[1]);
      assert.equal(pkg.model.document.id, ontology);
    }
    const active = await prior.metadata.active();
    prior.metadata.checkBindings(active, old.assemble(prior.db));
    assert.equal(active.release, original.ontologyRelease);
    assert.equal(active.digest, original.definitionDigest);
    assert.equal(active.digest, old.model.digest);
    assert.equal(active.runtimeId, original.runtimeId);
    assert.equal(checksum(join(installed, files[1])), original.implementationSha256);
    await health(original);
    roles.forEach(service);
    const operator = await Access.load(db, principal);
    operator.require(ontology, 'manage_definition', ontology);
    operator.action(active, 'BindInteractionContext');
    const caps = next.assemble(db);
    assert(canReuseProjectionInPlace(active, next.model), 'Non-additive change requires a different upgrade');
    assert.equal(next.model.actions.get('BindExecutionContext')?.function, 'BindExecutionContextImpl');
    assert(next.model.links.has('TaskSupportedByEvidence'));
    const bindings = caps.describe(next.model);
    await caps.checkRelease?.(next.model);
    const release = digest({ definition: next.model.digest, runtime: db.runtimeId, manifest: bindings,
      projection: active.projection, preparedFrom: active.release });
    const nextSol = {
      version: upgrade.version, ontologyRelease: release, runtimeId: db.runtimeId, definitionDigest: next.model.digest,
      implementationSha256: checksum(join(candidate, files[1])),
    };
    const changes = [...files.map(name => ({ name, from: join(candidate, name), to: join(installed, name) })),
      ...scriptFiles(upgrade)].map(planFile);
    const scripts = changes.slice(files.length);
    const sync = scripts.find(c => c.to === syncFile).after;
    const wechatWindow = scripts.find(c => c.name === 'wechat-window.mjs').after;
    const wechatActionReview = scripts.find(c => c.name === 'wechat-action-review.mjs').after;
    const hashes = { sync, wechatWindow, wechatActionReview };
    if (upgrade.version === '1.6.3' || upgrade.version === '1.7.0' || upgrade.version === '1.8.0' || upgrade.version === '1.8.1' || upgrade.version === '1.8.2' || upgrade.version === '1.8.3') {
      hashes.eventClock = scripts.find(c => c.name === 'event-clock.mjs').after;
      hashes.lifeAutomation = scripts.find(c => c.name === 'run-life-automation.mjs').after;
      hashes.verifyBilling = scripts.find(c => c.name === 'verify-billing-input.mjs').after;
    }
    if (upgrade.version === '1.8.1' || upgrade.version === '1.8.2' || upgrade.version === '1.8.3') {
      hashes.eventSourceIdentity = scripts.find(c => c.name === 'event-source-identity.mjs').after;
      hashes.variflightClient = scripts.find(c => c.name === 'variflight-client.mjs').after;
      hashes.verifyFlightArrivals = scripts.find(c => c.name === 'verify-flight-arrivals.mjs').after;
    }
    if (!isScoped) hashes.reconcile = scripts.find(c => c.to === reconcileFile).after;
    for (const c of scripts) exec(process.execPath, ['--check', c.from]);
    const flows = await heads(db);
    await blockers(db);
    const target = apollo.validatePlatformBaseline(
      makeTarget(current, nextSol, flows, sync, wechatWindow, hashes.reconcile, wechatActionReview, hashes),
    );
    const check = await hub('/check', { baseline: target });
    assert(check.ok, 'Hub check: ' + check.findings.map(f => f.code).join(','));
    const plan = await hub('/plan', { currentBaseline: current, targetBaseline: target });
    validatePlan(plan, current, target);
    await unused(target.baselineId);
    const previewDigest = hash(JSON.stringify([head.baselineDigest, plan.planDigest, changes.map(c => [c.name, c.before, c.after])]));
    console.log(JSON.stringify({ previewDigest, planDigest: plan.planDigest, previous: active.release,
      target: release, workflowCount: flows.length, ...hashes, baselineId: target.baselineId }));
    if (args.length === 1) return;
    assert.equal(args[2], previewDigest, 'Preview changed. Check deployment inputs again.');
    const backupRoot = join(home, 'backups');
    mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
    const dir = mkdtempSync(join(backupRoot, 'apollo-' + upgrade.tag + '-'));
    console.log(JSON.stringify({ backup: dir }));
    const grantsAdded = [];
    const changed = [];
    let committedRelease = null;
    let pids;
    let registrationAttempted = false;
    const install = c => installFile(c, changed);

    async function publish(reverse = false) {
      const conn = reverse ? prior : updated;
      const { db: pool, metadata: catalog } = conn;
      const capabilities = reverse ? old.assemble(pool) : caps;
      return pool.withOwner(owner, () => pool.transaction(async tx => {
        const query = (sql, values = []) => pool.query(sql, values, tx);
        const live = await lockPublication(pool, catalog, tx, reverse ? release : active.release);
        await blockers(pool, tx);
        const access = await Access.load(pool, principal, tx);
        access.require(ontology, 'manage_definition', ontology);
        const before = await heads(pool, tx);
        if (!reverse) assert.deepEqual(before, flows);
        else assert.deepEqual(before, flows.map(h => ({ ...h, published_release: release,
          publication_generation: String(BigInt(h.publication_generation) + 1n) })));
        await query(`SELECT id FROM ${pool.schema}.workflows WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE NOWAIT`,
          [flows.map(h => h.id)]);
        const prepared = reverse
          ? await catalog.prepareRollback(active.release, capabilities, access, undefined, undefined, { client: tx })
          : await catalog.prepare(next.model.document, capabilities, access, undefined, undefined, { client: tx });
        if (reverse) await catalog.requireLosslessRollback(live, prepared, tx);
        else {
          assert.equal(prepared.release, release);
          assert.equal(prepared.projection, active.projection);
        }
        const expectedBundleDigest = await evaluateCandidate({ pool, tx, access, prepared, capabilities, reverse, engine, upgrade });
        assert.match(expectedBundleDigest, /^[a-f0-9]{64}$/);
        const published = await catalog.activate(prepared.release, capabilities, access, tx, { expectedBundleDigest });
        const upgradeDelta = grantDeltaForUpgrade(upgrade);
        const grantSubjects = grantSubjectsForUpgrade(upgrade);
        if (upgradeDelta.length && (!reverse || grantsAdded.length)) {
          await query(`LOCK TABLE ${pool.schema}.resource_grants IN SHARE ROW EXCLUSIVE MODE`);
          for (const subject of grantSubjects) {
            const grants = (await query(`SELECT resource,permission FROM ${pool.schema}.resource_grants WHERE subject=$1`, [subject])).rows;
            const removeForSubject = reverse
              ? grantsAdded.filter(g => (g.subject ?? owner) === subject).map(({ resource, permission }) => ({ resource, permission }))
              : [];
            if (reverse && !removeForSubject.length) continue;
            const amended = amendedGrants(grants, removeForSubject, upgradeDelta);
            if (!reverse) {
              for (const added of amended.slice(grants.length)) {
                grantsAdded.push({ subject, ...added });
              }
            }
            if (amended.length !== grants.length) await setGrants(pool, subject, amended, tx);
          }
        }
        await access.refresh(tx);
        if (!reverse) {
          access.action(published, 'BindExecutionContext');
          access.function(published, 'BindExecutionContextImpl');
          if (upgrade.version === '1.8.0') {
            access.function(published, 'embedTextLocal');
          }
          if (upgrade.version === '1.8.1') {
            access.action(published, 'VerifyFlightArrival');
            access.function(published, 'VerifyFlightArrivalImpl');
            access.action(published, 'CorrectEventFlight');
            access.function(published, 'CorrectEventFlightImpl');
          }
        }
        const scoped = { schema: pool.schema, transaction: fn => fn(tx),
          query: (sql, params, client) => { assert.equal(client, tx); return query(sql, params); } };
        const automation = new Automation(scoped, catalog, undefined);
        for (const h of before) {
          const receipt = await automation.publishWorkflow(access, published,
            { id: h.id, revision: h.published_revision, targetType: h.published_target });
          assert.equal(receipt.release, published.release);
        }
        const after = await heads(pool, tx);
        assert.deepEqual(after, before.map(h => ({ ...h, published_release: published.release,
          publication_generation: String(BigInt(h.publication_generation) + 1n) })));
        if (!reverse) {
          changes.slice(0, 3).forEach(install);
          assert.equal((await loadInstallation(join(installed, manifest))).model.digest, next.model.digest);
        }
        return published.release;
      }));
    }

    async function verifyRelease(sol, conn, generation, expectedFiles) {
      const observed = await conn.metadata.active();
      assert.equal(observed.release, sol.ontologyRelease);
      assert.equal(observed.digest, sol.definitionDigest);
      assert.equal(observed.runtimeId, sol.runtimeId);
      assert.deepEqual(await heads(conn.db), flows.map(h => ({ ...h, published_release: sol.ontologyRelease,
        publication_generation: String(BigInt(h.publication_generation) + generation) })));
      for (const c of expectedFiles) {
        const expected = generation === 1n ? c.after : c.before;
        if (expected === null) assert(!existsSync(c.to), 'Unexpected script remains: ' + c.name);
        else assert.equal(checksum(c.to), expected, 'Installed file drift: ' + c.name);
      }
      await health(sol);
      roles.forEach(service);
    }

    async function verifyOriginal() {
      await verifyRelease(original, prior, 0n, changes);
      requireBaseline(await baseline(), head);
      return { restored: true, release: original.ontologyRelease };
    }

    async function rollback() {
      const live = await metadata.active();
      const restore = { ...original };
      const files = () => restoreFiles(dir, changed);
      const recover = async () => {
        const guard = recoveryGuard(await baseline(), head, target, registrationAttempted);
        await recoverBaseline(guard, baseline, async () => {
          restore.ontologyRelease = await publish(true);
          files();
          await roll(restore, prior.db, true);
          await verifyRelease(restore, prior, 2n, changes);
          const reverted = structuredClone(current);
          reverted.baselineId += '-recovered-' + restore.ontologyRelease.slice(0, 10);
          Object.assign(reverted.solutions.find(s => s.ontology === ontology), restore);
          for (const w of reverted.workflows.filter(w => w.ontology === ontology)) {
            w.publishedRelease = restore.ontologyRelease;
            w.generation = String(BigInt(w.generation) + 2n);
          }
          const recovery = apollo.validatePlatformBaseline(reverted);
          assert((await hub('/check', { baseline: recovery })).ok);
          return recovery;
        }, async recovery => {
          await unused(recovery.baselineId);
          requireBaseline(await baseline(), guard);
          return hub('', recovery);
        });
      };
      await recoverPublication(committedRelease, live.release, active.release, release, files, recover);
      if (!committedRelease) return verifyOriginal();
      return { restored: true, release: restore.ontologyRelease };
    }

    // P3 prewarms the candidate without exposing an unpinned release. P4
    // commits activation, authorization and workflows under one publication lock.
    // P6 is operational readback only. Do not submit a business acceptance receipt.
    const steps = cutoverSteps({
      restore: rollback,
      verifyOriginal,
      backup: { apply: async () => {
        requireBaseline(await baseline(), head);
        await blockers(db);
        for (const c of changes) backupFile(dir, c);
        save(join(dir, 'plan.json'), { headDigest: head.baselineDigest, current, target, plan, changes });
        return backup(dir);
      }, verify: async (_, receipt) => {
        assert.equal(checksum(join(dir, 'personal.dump')), receipt.dump);
        assert.equal(checksum(join(dir, 'fleet.sqlite')), receipt.fleet);
        assert.equal(readJson(join(dir, 'plan.json')).plan.planDigest, plan.planDigest);
        for (const c of changes) if (c.before !== null) assert.equal(checksum(join(dir, c.name)), c.before);
        requireBaseline(await baseline(), head);
        return { ok: true, backups: changes.filter(c => c.before !== null).length };
      } },
      prewarm: { apply: async () => {
        requireBaseline(await baseline(), head);
        assert.equal((await metadata.active()).release, active.release);
        roles.forEach(service);
        const warm = await loadInstallation(join(candidate, manifest));
        const runtime = warm.assemble(db);
        assert.equal(warm.model.digest, next.model.digest);
        for (const c of changes) assert.equal(checksum(c.from), c.after);
        assert.deepEqual(runtime.describe(warm.model), bindings);
        await runtime.checkRelease?.(warm.model);
        await health(original);
        return { prewarmed: warm.model.digest, projection: active.projection };
      }, verify: async (_, receipt) => {
        assert.equal(receipt.prewarmed, next.model.digest);
        assert.equal(receipt.projection, active.projection);
        for (const c of changes) assert.equal(checksum(c.from), c.after);
        await verifyOriginal();
        return { ok: true, previousRelease: active.release };
      } },
      repin: {
        apply: async () => {
          requireBaseline(await baseline(), head);
          committedRelease = await publish();
          pids = await roll(nextSol, db);
          return { release, workflows: 3, pids, grantsAdded };
        },
        verify: async (_, receipt) => {
          assert.equal(receipt.release, release);
          await verifyRelease(nextSol, updated, 1n, changes.slice(0, files.length));
          checkResidentConnections(receipt.pids);
          requireBaseline(await baseline(), head);
          return { ok: true, release };
        },
      },
      register: { apply: async () => {
        await health(nextSol);
        metadata.checkBindings(await metadata.active(), caps);
        assert.equal((await heads(db)).filter(h => h.published_release === release).length, 3);
        const token = readJson(join(home, 'tokens.json')).tokens.operator.token;
        const describe = await fetch('http://127.0.0.1:4781/ontology', {
          headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000), redirect: 'error',
        });
        assert(describe.ok, 'Operator metadata unavailable');
        const visible = await describe.json();
        assert.equal(visible.version, nextSol.version);
        assert(visible.actionTypes.some(t => t.apiName === 'BindExecutionContext'));
        assert(visible.linkTypes.some(t => t.apiName === 'TaskSupportedByEvidence'));
        const tasks = await probeTasks(async (path, body) => {
          const response = await fetch('http://127.0.0.1:4781/ontology/' + path, { method: 'POST', redirect: 'error',
            headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
          assert(response.ok, 'Task readback failed: ' + response.status);
          return response.json();
        }, isScoped);
        await settleResidents(nextSol, pids);
        for (const c of scripts) {
          install(c);
          assert.equal(checksum(c.to), c.after);
        }
        await unused(target.baselineId);
        requireBaseline(await baseline(), head);
        registrationAttempted = true;
        try {
          requireBaseline(await hub('', target), target);
        } catch (e) {
          // A lost POST response can only be resolved by the exact target at the Hub.
          requireBaseline(await baseline(), target);
        }
        return { baselineId: target.baselineId, ...hashes, tasks, businessAcceptance: 'pending' };
      }, verify: async (_, receipt) => {
        assert.equal(receipt.baselineId, target.baselineId);
        await verifyRelease(nextSol, updated, 1n, changes);
        requireBaseline(await baseline(), target);
        return { ok: true, baselineDigest: target.baselineDigest };
      } },
    });
    const result = await apollo.executePlatformHotCutover({ plan, steps,
      onPhase: rec => { console.log(JSON.stringify(rec)); } });
    save(join(dir, 'result.json'), result);
    if (!result.ok) throw new Error(JSON.stringify({ status: result.status, phase: result.failedPhaseId,
      reason: result.error, rollback: result.rollbackReceipts }));
    console.log(JSON.stringify({ status: result.status, release, backup: dir }));
  } finally {
    await Promise.all([db.close(), prior.db.close()]);
  }
}

if (resolve(process.argv[1] ?? '.') === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(String(error.message).replace(/postgres(?:ql)?:\/\/[^\s]+/g, '[connection]').slice(0, 1000));
    process.exitCode = 1;
  });
}
