import { workbenchEnv } from './workbench/install.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALL_SECURITY_GROUPS,
  ALL_SECURITY_MARKINGS,
  applyPerOntologyRuntimeIds,
  buildOpenInstallationOptions,
  configureNativeFoundrySecurity,
  datasourceIngestGrants,
  loadInstallationWithExtras,
  preserveMultiSolutionEnvLines,
  propertySecurityGrants,
} from './resident-host.mjs';
import { applyEditPolicies } from './edit-policies.mjs';
import { rebindExtraSolutions } from './engine-publish.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mdnFoundryDir = resolve(scriptDir, '..');

const DEFAULT_ENGINE_DIR = '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine';
const DEFAULT_HOME_DIR = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
const DEFAULT_SEED_PATH = join(mdnFoundryDir, 'data', 'initial-ledger-seed.json');

const PG_CONTAINER = 'mdn-company-pg17';
const PG_VOLUME = 'mdn_company_pg17_data';
const PG_HOST = '127.0.0.1';
const PG_PORT = 5439;
const PG_USER = 'mdn_company';
const PG_DB = 'mdn_company';
const PG_SCHEMA = 'eigos';

const GATEWAY_HOST = '127.0.0.1';
const GATEWAY_PORT = 4780;
const PUBLIC_URL = `http://${GATEWAY_HOST}:${GATEWAY_PORT}`;
const COMPANY_OWNER = 'sonic';
const REVIEWER_OWNER = 'sonic-reviewer';

const LAUNCHD_LABELS = {
  gateway: 'com.mandonothing.mdn-company.gateway',
  worker: 'com.mandonothing.mdn-company.worker',
  indexer: 'com.mandonothing.mdn-company.indexer',
};

const COMM_INTAKE_LAUNCHD_LABEL = 'com.mandonothing.mdn-company.comm-intake';
const SCHEDULE_SYNC_LAUNCHD_LABEL = 'com.mandonothing.mdn-company.schedule-sync';

const FORBIDDEN_PATH_FRAGMENTS = [
  '.gemini/antigravity-cli/worktrees',
  'swarm-local-resident',
  'swarm-security-pa',
];

const VALID_CUSTOMER_STATUSES = new Set([
  'target', 'contacted', 'proposal_sent', 'negotiation', 'signed', 'paused', 'churned',
]);
const VALID_PARTNER_STATUSES = new Set([
  'discussing', 'onboarding', 'active', 'paused', 'terminated',
]);
const VALID_PARTNER_TYPES = new Set([
  'channel', 'delivery', 'tech', 'referral', 'supplier', 'other',
]);
const VALID_CURRENCIES = new Set([
  'USD', 'CNY', 'HKD', 'SGD', 'EUR', 'GBP', 'JPY', 'ZAR', 'AUD', 'CAD', 'CHF', 'INR', 'KRW', 'TWD',
]);
const VALID_OPP_TYPES = new Set([
  'sales', 'recruiting', 'financing', 'channel', 'research',
]);
const VALID_SUMMARY_KINDS = new Set([
  'milestone', 'blocker', 'risk', 'release', 'status_snapshot',
]);

const PG_SCHEMA_RE = /^eigos(?:_[a-z0-9]+)*$/;

function parseArgs(argv) {
  const opts = {
    engineDir: DEFAULT_ENGINE_DIR,
    homeDir: DEFAULT_HOME_DIR,
    seedPath: DEFAULT_SEED_PATH,
    schema: null,
    skipSeed: false,
    skipLaunchd: false,
    enableScheduleSync: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--engine') opts.engineDir = resolve(argv[++i] ?? '');
    else if (arg === '--home') opts.homeDir = resolve(argv[++i] ?? '');
    else if (arg === '--seed') opts.seedPath = resolve(argv[++i] ?? '');
    else if (arg === '--schema') opts.schema = String(argv[++i] ?? '').trim();
    else if (arg === '--skip-seed') opts.skipSeed = true;
    else if (arg === '--enable-schedule-sync') opts.enableScheduleSync = true;
    else if (arg === '--skip-launchd' || arg === '--no-launchd') opts.skipLaunchd = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  if (opts.schema !== null && !PG_SCHEMA_RE.test(opts.schema)) {
    throw new Error(`非法 --schema '${opts.schema}'，必须匹配 ${PG_SCHEMA_RE}`);
  }
  return opts;
}

function parseEnvFile(content) {
  const parsed = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

function generateSecret(prefix) {
  return `${prefix}_${randomBytes(32).toString('hex')}`;
}

async function writePrivateFile(filePath, content, mode = 0o600) {
  await writeFile(filePath, content, { encoding: 'utf8', mode });
  await chmod(filePath, mode);
}

function assertNoTempWorktreeRef(label, text) {
  for (const fragment of FORBIDDEN_PATH_FRAGMENTS) {
    if (text.includes(fragment)) {
      throw new Error(`安全校验失败：${label} 引用了临时 worktree 路径片段 '${fragment}'`);
    }
  }
}

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildLaunchdPlist({ label, nodeBin, hostScript, role, homeDir, logsDir }) {
  const home = homedir();
  const pathEnv = [
    dirname(nodeBin),
    join(home, '.local', 'bin'),
    join(home, '.nvm', 'versions', 'node', 'v24.11.1', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.hermes', 'node', 'bin'),
    '/usr/bin',
    '/bin',
  ].join(':');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodeBin)}</string>
    <string>${xmlEscape(hostScript)}</string>
    <string>${xmlEscape(role)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(homeDir)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${xmlEscape(join(logsDir, `${role}.out.log`))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(join(logsDir, `${role}.err.log`))}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xmlEscape(homedir())}</string>
    <key>MDN_COMPANY_HOME</key>
    <string>${xmlEscape(homeDir)}</string>
    <key>PATH</key>
    <string>${xmlEscape(pathEnv)}</string>
  </dict>
</dict>
</plist>
`;
}

function buildCommIntakeRunnerScript({ nodeBin, homeDir, publicUrl }) {
  const nodeDir = dirname(nodeBin);
  const home = homedir();
  return `#!/usr/bin/env bash
set -euo pipefail

export HOME="\${HOME:-${home}}"
export MDN_COMPANY_HOME="\${MDN_COMPANY_HOME:-${homeDir}}"
export MDN_GATEWAY_URL="\${MDN_GATEWAY_URL:-${publicUrl}}"
export LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1
export LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1
export LARK_CLI_NO_PROXY_WARN=1

EXTRA_PATHS=(
  "${nodeDir}"
  "$HOME/.local/bin"
  "/opt/homebrew/bin"
  "/usr/local/bin"
  "$HOME/.hermes/node/bin"
  "$HOME/.bun/bin"
  "$HOME/.volta/bin"
)
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  for d in "$HOME"/.nvm/versions/node/*/bin; do
    if [[ -d "$d" ]]; then
      EXTRA_PATHS+=("$d")
    fi
  done
fi
NEW_PATH=""
for p in "\${EXTRA_PATHS[@]}"; do
  if [[ -d "$p" && ":\${NEW_PATH}:" != *":$p:"* ]]; then
    NEW_PATH="\${NEW_PATH:+\${NEW_PATH}:}$p"
  fi
done
IFS=':' read -r -a EXISTING_PATHS <<< "\${PATH:-}"
for p in "\${EXISTING_PATHS[@]}"; do
  if [[ -n "$p" && ":\${NEW_PATH}:" != *":$p:"* ]]; then
    NEW_PATH="\${NEW_PATH:+\${NEW_PATH}:}$p"
  fi
done
PATH="$NEW_PATH"
export PATH

NODE_BIN="${nodeBin}"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

exec "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/collect-comm-intake.mjs" \\
  --apply \\
  --checkpoint "$MDN_COMPANY_HOME/state/comm-intake-checkpoint.json" \\
  "$@"
`;
}

function buildCommIntakeLaunchdPlist({ label, runnerPath, homeDir, logsDir, publicUrl, nodeBin }) {
  const home = homedir();
  const pathEnv = [
    dirname(nodeBin),
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.hermes', 'node', 'bin'),
    '/usr/bin',
    '/bin',
  ].join(':');
  const calendarIntervals = [];
  for (const weekday of [1, 2, 3, 4, 5]) {
    for (const hour of [9, 12, 15, 18]) {
      calendarIntervals.push({ weekday, hour, minute: 0 });
    }
  }
  for (const weekday of [0, 6]) {
    for (const hour of [0, 8, 16]) {
      calendarIntervals.push({ weekday, hour, minute: 0 });
    }
  }
  const intervalsXml = calendarIntervals
    .map(
      slot => `    <dict>
      <key>Weekday</key>
      <integer>${slot.weekday}</integer>
      <key>Hour</key>
      <integer>${slot.hour}</integer>
      <key>Minute</key>
      <integer>${slot.minute}</integer>
    </dict>`,
    )
    .join('\n');

  const logPath = join(logsDir, 'comm-intake.log');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(runnerPath)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(homeDir)}</string>
  <key>RunAtLoad</key>
  <false/>
  <key>KeepAlive</key>
  <false/>
  <key>StartCalendarInterval</key>
  <array>
${intervalsXml}
  </array>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xmlEscape(home)}</string>
    <key>MDN_COMPANY_HOME</key>
    <string>${xmlEscape(homeDir)}</string>
    <key>MDN_GATEWAY_URL</key>
    <string>${xmlEscape(publicUrl)}</string>
    <key>PATH</key>
    <string>${xmlEscape(pathEnv)}</string>
  </dict>
</dict>
</plist>
`;
}

function buildScheduleSyncRunnerScript({ nodeBin, homeDir, publicUrl }) {
  const nodeDir = dirname(nodeBin);
  const home = homedir();
  return `#!/usr/bin/env bash
set -euo pipefail

export HOME="\${HOME:-${home}}"
export MDN_COMPANY_HOME="\${MDN_COMPANY_HOME:-${homeDir}}"
export MDN_GATEWAY_URL="\${MDN_GATEWAY_URL:-${publicUrl}}"
export MDN_PERSONAL_HOME="\${MDN_PERSONAL_HOME:-$HOME/.mdn-personal}"
export PERSONAL_GATEWAY_URL="\${PERSONAL_GATEWAY_URL:-http://127.0.0.1:4781}"
export LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1
export LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1
export LARK_CLI_NO_PROXY_WARN=1

EXTRA_PATHS=(
  "${nodeDir}"
  "$HOME/Library/Android/sdk/platform-tools"
  "$HOME/.local/bin"
  "/opt/homebrew/bin"
  "/usr/local/bin"
  "$HOME/.hermes/node/bin"
  "$HOME/.bun/bin"
  "$HOME/.volta/bin"
)
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  for d in "$HOME"/.nvm/versions/node/*/bin; do
    if [[ -d "$d" ]]; then
      EXTRA_PATHS+=("$d")
    fi
  done
fi
NEW_PATH=""
for p in "\${EXTRA_PATHS[@]}"; do
  if [[ -d "$p" && ":\${NEW_PATH}:" != *":$p:"* ]]; then
    NEW_PATH="\${NEW_PATH:+\${NEW_PATH}:}$p"
  fi
done
IFS=':' read -r -a EXISTING_PATHS <<< "\${PATH:-}"
for p in "\${EXISTING_PATHS[@]}"; do
  if [[ -n "$p" && ":\${NEW_PATH}:" != *":$p:"* ]]; then
    NEW_PATH="\${NEW_PATH:+\${NEW_PATH}:}$p"
  fi
done
PATH="$NEW_PATH"
export PATH

NODE_BIN="${nodeBin}"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

if [[ $# -eq 0 ]]; then
  exec "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/sync-schedules.mjs" \\
    --apply \\
    --home "$MDN_COMPANY_HOME" \\
    --gateway-url "$MDN_GATEWAY_URL" \\
    --personal-home "$MDN_PERSONAL_HOME" \\
    --personal-gateway-url "$PERSONAL_GATEWAY_URL"
else
  exec "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/sync-schedules.mjs" \\
    --home "$MDN_COMPANY_HOME" \\
    --gateway-url "$MDN_GATEWAY_URL" \\
    --personal-home "$MDN_PERSONAL_HOME" \\
    --personal-gateway-url "$PERSONAL_GATEWAY_URL" \\
    "$@"
fi
`;
}

function buildScheduleSyncLaunchdPlist({ label, runnerPath, homeDir, logsDir, publicUrl, nodeBin }) {
  const home = homedir();
  const pathEnv = [
    dirname(nodeBin),
    join(home, 'Library', 'Android', 'sdk', 'platform-tools'),
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.hermes', 'node', 'bin'),
    '/usr/bin',
    '/bin',
  ].join(':');
  // Daily at 09:00, 14:00, 20:00 (exact replacement for Hermes 行程三巡 0 9,14,20 * * *)
  const intervalsXml = [9, 14, 20]
    .map(
      hour => `    <dict>
      <key>Hour</key>
      <integer>${hour}</integer>
      <key>Minute</key>
      <integer>0</integer>
    </dict>`,
    )
    .join('\n');

  const logPath = join(logsDir, 'schedule-sync.log');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(runnerPath)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(homeDir)}</string>
  <key>RunAtLoad</key>
  <false/>
  <key>KeepAlive</key>
  <false/>
  <key>StartCalendarInterval</key>
  <array>
${intervalsXml}
  </array>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xmlEscape(home)}</string>
    <key>MDN_COMPANY_HOME</key>
    <string>${xmlEscape(homeDir)}</string>
    <key>MDN_GATEWAY_URL</key>
    <string>${xmlEscape(publicUrl)}</string>
    <key>PATH</key>
    <string>${xmlEscape(pathEnv)}</string>
  </dict>
</dict>
</plist>
`;
}

function dockerInspectContainer(name) {
  try {
    const out = execFileSync('docker', ['inspect', '--format', '{{.State.Running}}', name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return { exists: true, running: out === 'true' };
  } catch {
    return { exists: false, running: false };
  }
}

async function ensurePersistentPostgres(pgClientCtor, pgPassword, databaseUrl, pgContainer = PG_CONTAINER, pgVolume = PG_VOLUME) {
  const state = dockerInspectContainer(pgContainer);
  let containerAction = 'reused_running';

  if (!state.exists) {
    if (pgContainer !== PG_CONTAINER) {
      throw new Error(`找不到已配置的 PostgreSQL 容器 '${pgContainer}'`);
    }
    execFileSync('docker', ['volume', 'create', pgVolume], { stdio: 'ignore' });
    execFileSync(
      'docker',
      [
        'run',
        '--detach',
        '--name', pgContainer,
        '--restart', 'unless-stopped',
        '--publish', `${PG_HOST}:${PG_PORT}:5432`,
        '--volume', `${pgVolume}:/var/lib/postgresql/data`,
        '--env', `POSTGRES_DB=${PG_DB}`,
        '--env', `POSTGRES_USER=${PG_USER}`,
        '--env', `POSTGRES_PASSWORD=${pgPassword}`,
        'postgres:17',
      ],
      { stdio: 'ignore' },
    );
    containerAction = 'created_and_started';
  } else if (!state.running) {
    execFileSync('docker', ['start', pgContainer], { stdio: 'ignore' });
    containerAction = 'started_existing';
  }

  const deadline = Date.now() + 60_000;
  for (;;) {
    const probe = new pgClientCtor({ connectionString: databaseUrl, connectionTimeoutMillis: 1500 });
    probe.on('error', () => {});
    try {
      await probe.connect();
      await probe.query('SELECT 1');
      await probe.end();
      break;
    } catch (error) {
      await probe.end().catch(() => {});
      if (Date.now() >= deadline) {
        throw new Error(`等待持久化 PostgreSQL 17 (${pgContainer}) 就绪超时: ${error.message}`);
      }
      await delay(300);
    }
  }
  return containerAction;
}

function compact(fields) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => {
      if (value === undefined || value === null) return false;
      if (typeof value === 'string' && value.trim().length === 0) return false;
      return true;
    }),
  );
}

function isIsoDateTime(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value);
}

function extractProvenance(provenance) {
  if (!provenance || typeof provenance !== 'object') return {};
  return compact({
    sourceSystem: provenance.sourceSystem,
    sourceId: provenance.sourceId,
    sourceVersion: provenance.sourceVersion,
    occurredAt: isIsoDateTime(provenance.occurredAt) ? provenance.occurredAt : undefined,
    confirmationState: provenance.confirmationState,
  });
}

function sanitizeEvidence(ev) {
  assert(ev && typeof ev === 'object', '缺少证据对象');
  return compact({
    sourceRef: ev.sourceRef,
    sourceVersion: ev.sourceVersion,
    occurredAt: ev.occurredAt,
    sourceSystem: ev.sourceSystem,
    sourceId: ev.sourceId,
    confirmationState: ev.confirmationState,
    notes: ev.notes,
  });
}

const CLOSED_QUESTION_STATUSES = new Set([
  'resolved',
  'closed',
  'decided',
  'superseded',
  'confirmed',
  'done',
  'closed_by_operator',
  'operator_confirmed',
]);

function isOpenQuestionPending(oq) {
  if (!oq || typeof oq !== 'object') return false;
  if (oq.resolved === true || oq.closed === true) return false;
  if (typeof oq.status === 'string' && CLOSED_QUESTION_STATUSES.has(oq.status.toLowerCase())) return false;
  return true;
}

function toDecisionId(rawId) {
  const cleaned = String(rawId).toLowerCase().replace(/[^a-z0-9._-]/g, '-');
  return `dec-${cleaned}`.slice(0, 80);
}

export async function waitForGatewayHealth(publicUrl, expectedDigest) {
  const deadline = Date.now() + 90_000;
  let lastError = 'gateway not reachable';
  for (;;) {
    try {
      const res = await fetch(`${publicUrl}/health`, { signal: AbortSignal.timeout(3000) });
      if (res.status === 200) {
        const data = await res.json();
        const extrasHealthy =
          !data.extraSolutionsParity || data.extraSolutionsParity.ok === true;
        if (data.status === 'ok' && data.definitionDigest === expectedDigest && extrasHealthy) {
          return data;
        }
        lastError = !extrasHealthy
          ? `extraSolutions runtimeId parity drift: ${JSON.stringify(data.extraSolutionsParity)}`
          : `unexpected health payload: ${JSON.stringify(data)}`;
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (error) {
      lastError = error.message;
    }
    if (Date.now() >= deadline) {
      throw new Error(`等待常驻 Gateway (${publicUrl}/health) 就绪超时: ${lastError}`);
    }
    await delay(300);
  }
}

const CRM_ORG_PREFIX_RE = /^org-(?:acc_|par_)/;
const CRM_PERSON_PREFIX_RE = /^person-con_/;

async function seedLedgerViaGateway(seedPath, operatorToken, crmSyncToken = operatorToken, publicUrl = PUBLIC_URL) {
  const seed = JSON.parse(await readFile(seedPath, 'utf8'));
  assert.equal(seed.targetOntology, 'MDNCompany');
  assert.equal(seed.targetOntologyVersion, '0.3.0', `Unsupported seed targetOntologyVersion: ${seed.targetOntologyVersion}`);

  async function call(path, body, token = operatorToken) {
    const res = await fetch(publicUrl + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }

  async function ok(path, body, label, token = operatorToken) {
    const { status, data } = await call(path, body, token);
    assert.equal(status, 200, `${label} expected 200, got ${status}: ${JSON.stringify(data)}`);
    return data;
  }

  const runAction = (action, requestId, input, token = operatorToken) =>
    ok('/ontology/actions', { action, requestId, input }, `${action}(${requestId})`, token);
  const query = q => ok('/ontology/query', { query: q }, `query(${q.type})`).then(r => r.items);
  const follow = (object, link, type) => query({ type, from: { object, link } });
  const readOne = async (type, id) => {
    const [item] = await query({ type, where: { id } });
    assert(item, `Missing ${type}:${id}`);
    return item;
  };
  const evalFn = (name, input = {}) =>
    ok('/ontology/functions', { function: name, input }, `fn(${name})`);

  async function submitAndAwaitIndex(source, stream, offset, observedAt, rows) {
    if (!rows.length) return null;
    const submitted = await ok(
      '/ontology/services/submit_index',
      { source, stream, offset, mode: 'batch', observedAt, rows, deleted: [] },
      `submit_index(${source}:${stream}#${offset})`,
      crmSyncToken,
    );
    const deadline = Date.now() + 60_000;
    for (;;) {
      const status = await ok(
        '/ontology/services/index_status',
        { id: submitted.id },
        `index_status(${submitted.id})`,
        crmSyncToken,
      );
      if (status.state === 'applied') return status;
      if (status.state === 'failed' || status.state === 'canceled') {
        throw new Error(`Datasource index ${source}#${offset} ended in state='${status.state}': ${status.error ?? ''}`);
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for datasource index ${source}#${offset} (${submitted.id}) to apply`);
      }
      await delay(200);
    }
  }

  let actionCalls = 0;
  let indexTransactions = 0;
  const seedObservedAt = isIsoDateTime(seed.generatedAt) ? seed.generatedAt : '2026-11-29T00:00:00Z';

  // Step 1: Organizations (CRM-origin via submit_index CrmOrganizationSource; manual via RegisterOrganization)
  const orgRefs = new Map();
  const crmOrgRows = [];
  const postIngestOrgConfirmations = [];

  for (const org of seed.organizations ?? []) {
    const aliases = Array.isArray(org.aliases)
      ? org.aliases.filter(a => typeof a === 'string' && a.trim().length > 0)
      : undefined;
    const mergedSources = Array.isArray(org.additionalProvenance) && org.additionalProvenance.length > 0
      ? `归并来源: ${org.additionalProvenance.map(p => p.sourceId).filter(Boolean).join(', ')}`
      : undefined;
    const notes = org.notes ?? mergedSources;
    const legalName =
      typeof org.legalName === 'string' && !/^待确认/.test(org.legalName.trim())
        ? org.legalName.trim()
        : undefined;
    const prov = extractProvenance(org.provenance);

    if (CRM_ORG_PREFIX_RE.test(org.id)) {
      crmOrgRows.push(compact({
        id: org.id,
        name: org.name,
        orgRole: org.orgRole,
        aliases: aliases?.length ? aliases : undefined,
        partnerType: VALID_PARTNER_TYPES.has(org.partnerType) ? org.partnerType : undefined,
        customerStatus: VALID_CUSTOMER_STATUSES.has(org.customerStatus) ? org.customerStatus : undefined,
        partnerStatus: VALID_PARTNER_STATUSES.has(org.partnerStatus) ? org.partnerStatus : undefined,
        industry: org.industry,
        sourceChannel: org.sourceChannel,
        customerType: org.customerType,
        cooperationMode: org.cooperationMode,
        notes,
        sourceSystem: prov.sourceSystem,
        sourceId: prov.sourceId,
        sourceVersion: prov.sourceVersion,
        occurredAt: prov.occurredAt,
      }));
      orgRefs.set(org.id, { type: 'Organization', id: org.id });
      if (legalName || prov.confirmationState === 'confirmed') {
        postIngestOrgConfirmations.push({
          id: org.id,
          legalName,
          confirmationState: prov.confirmationState,
        });
      }
    } else {
      const ref = await runAction(
        'RegisterOrganization',
        `seed:org:${org.id}`,
        compact({
          id: org.id,
          name: org.name,
          orgRole: org.orgRole,
          legalName,
          aliases: aliases?.length ? aliases : undefined,
          partnerType: VALID_PARTNER_TYPES.has(org.partnerType) ? org.partnerType : undefined,
          customerStatus: VALID_CUSTOMER_STATUSES.has(org.customerStatus) ? org.customerStatus : undefined,
          partnerStatus: VALID_PARTNER_STATUSES.has(org.partnerStatus) ? org.partnerStatus : undefined,
          industry: org.industry,
          sourceChannel: org.sourceChannel,
          customerType: org.customerType,
          cooperationMode: org.cooperationMode,
          notes,
          ...prov,
        }),
      );
      actionCalls += 1;
      orgRefs.set(org.id, ref);
    }
  }

  if (crmOrgRows.length > 0) {
    await submitAndAwaitIndex('CrmOrganizationSource', 'seed-initial-ledger', 1, seedObservedAt, crmOrgRows);
    indexTransactions += 1;
  }

  for (const confirmSpec of postIngestOrgConfirmations) {
    const current = await readOne('Organization', confirmSpec.id);
    const needsLegal = confirmSpec.legalName && current.properties.legalName !== confirmSpec.legalName;
    const needsState = confirmSpec.confirmationState && current.properties.confirmationState !== confirmSpec.confirmationState;
    if (needsLegal || needsState) {
      await runAction(
        'UpdateOrganizationProfile',
        `seed:org-confirm:${confirmSpec.id}`,
        compact({
          organization: current.ref,
          expectedRevision: current.revision,
          legalName: confirmSpec.legalName,
          confirmationState: confirmSpec.confirmationState,
        }),
      );
      actionCalls += 1;
    }
  }

  // Step 1.5: Persons (CRM-origin via submit_index CrmPersonSource; manual via RegisterPerson)
  const personRefs = new Map();
  const crmPersonRows = [];
  const crmPersonOrgLinks = [];

  for (const person of seed.persons ?? seed.people ?? []) {
    const orgIds = Array.isArray(person.organizationIds)
      ? person.organizationIds
      : (person.organizationId ? [person.organizationId] : []);
    const organizations = orgIds.map(oid => orgRefs.get(oid)).filter(Boolean);
    const prov = extractProvenance(person.provenance);

    if (CRM_PERSON_PREFIX_RE.test(person.id)) {
      crmPersonRows.push(compact({
        id: person.id,
        name: person.name,
        roleTitle: person.roleTitle,
        contactValidity: person.contactValidity,
        sourceSystem: prov.sourceSystem,
        sourceId: prov.sourceId,
        sourceVersion: prov.sourceVersion,
        occurredAt: prov.occurredAt,
      }));
      personRefs.set(person.id, { type: 'Person', id: person.id });
      if (organizations.length > 0) {
        crmPersonOrgLinks.push({ person: { type: 'Person', id: person.id }, organizations });
      }
    } else {
      const ref = await runAction(
        'RegisterPerson',
        `seed:person:${person.id}`,
        compact({
          id: person.id,
          name: person.name,
          organizations: organizations.length > 0 ? organizations : undefined,
          roleTitle: person.roleTitle,
          contactValidity: person.contactValidity,
          channelRef: person.channelRef,
          ...prov,
        }),
      );
      actionCalls += 1;
      personRefs.set(person.id, ref);
    }
  }

  if (crmPersonRows.length > 0) {
    await submitAndAwaitIndex('CrmPersonSource', 'seed-initial-ledger', 1, seedObservedAt, crmPersonRows);
    indexTransactions += 1;
  }
  for (const rel of crmPersonOrgLinks) {
    await runAction(
      'LinkCrmRelationships',
      `seed:link-person-orgs:${rel.person.id}`,
      { person: rel.person, organizations: rel.organizations },
      crmSyncToken,
    );
    actionCalls += 1;
  }

  const defaultOwnerPersonRef = personRefs.get('person-sonic');
  const defaultInternalOrgRef = orgRefs.get('org-mandonothing');

  // Step 2: Opportunities
  const oppRefs = new Map();
  for (const opp of seed.opportunities ?? []) {
    const organization = opp.organizationId ? orgRefs.get(opp.organizationId) : undefined;
    assert(!opp.organizationId || organization, `商机 ${opp.id} 引用了不存在的组织 ${opp.organizationId}`);
    const ownerPerson = (opp.ownerPersonId ? personRefs.get(opp.ownerPersonId) : null) ?? defaultOwnerPersonRef;
    assert(ownerPerson, `商机 ${opp.id} 缺少 canonical ownerPerson`);
    const primaryContact = opp.primaryContactId ? personRefs.get(opp.primaryContactId) : undefined;
    const rawAmount = typeof opp.amount === 'number' ? opp.amount : opp.amountUsd;
    const rawCurrency = typeof opp.currency === 'string' ? opp.currency.toUpperCase() : undefined;
    const ref = await runAction(
      'RecordOpportunity',
      `seed:opp:${opp.id}`,
      compact({
        id: opp.id,
        name: opp.name,
        stage: opp.stage,
        organization,
        primaryContact,
        ownerPerson,
        opportunityType: VALID_OPP_TYPES.has(opp.opportunityType) ? opp.opportunityType : undefined,
        amount: typeof rawAmount === 'number' && rawAmount >= 0 ? rawAmount : undefined,
        currency: VALID_CURRENCIES.has(rawCurrency) ? rawCurrency : undefined,
        pricingStatus: opp.pricingStatus,
        winRate: typeof opp.winRate === 'number' && opp.winRate >= 0 && opp.winRate <= 100 ? opp.winRate : undefined,
        nextAction: opp.nextAction ?? opp.nextActionSummary,
        nextActionDue: opp.nextActionDue,
        ...extractProvenance(opp.provenance),
      }),
    );
    actionCalls += 1;
    oppRefs.set(opp.id, ref);
  }

  // Step 3: Projects
  const projectRefs = new Map();
  const projectNames = new Map();
  for (const proj of seed.projects ?? []) {
    const clientOrgId = proj.clientOrganizationId ?? proj.commissionerOrgId;
    const clientOrganization = clientOrgId && orgRefs.has(clientOrgId) ? orgRefs.get(clientOrgId) : undefined;
    const businessOwnerOrg = (proj.businessOwnerOrgId && orgRefs.get(proj.businessOwnerOrgId)) ?? defaultInternalOrgRef;
    const commissionerOrg = proj.commissionerOrgId && orgRefs.has(proj.commissionerOrgId)
      ? orgRefs.get(proj.commissionerOrgId)
      : undefined;
    const executorOrg = proj.executorOrgId && orgRefs.has(proj.executorOrgId)
      ? orgRefs.get(proj.executorOrgId)
      : defaultInternalOrgRef;
    const primaryOwnerPerson = (proj.primaryOwnerPersonId && personRefs.get(proj.primaryOwnerPersonId)) ?? defaultOwnerPersonRef;
    assert(businessOwnerOrg, `项目 ${proj.id} 缺少 canonical businessOwnerOrg`);
    assert(primaryOwnerPerson, `项目 ${proj.id} 缺少 canonical primaryOwnerPerson`);
    const rawOppId = proj.originOpportunityId ?? proj.provenance?.linkedOpportunityId;
    let originOpportunity;
    if (rawOppId) {
      if (oppRefs.has(rawOppId)) originOpportunity = oppRefs.get(rawOppId);
      else if (oppRefs.has(`opp-${rawOppId}`)) originOpportunity = oppRefs.get(`opp-${rawOppId}`);
    }
    const ref = await runAction(
      'RegisterProject',
      `seed:proj:${proj.id}`,
      compact({
        id: proj.id,
        name: proj.name,
        kind: proj.kind,
        objective: proj.objective,
        dataScope: proj.dataScope,
        ipReusePolicy: proj.ipReusePolicy,
        commercialStage: proj.commercialStage,
        deliveryStage: proj.deliveryStage,
        deploymentStage: proj.deploymentStage,
        acceptanceStage: proj.acceptanceStage,
        billingStage: proj.billingStage,
        clientOrganization,
        originOpportunity,
        businessOwnerOrg,
        commissionerOrg,
        executorOrg,
        primaryOwnerPerson,
        ...extractProvenance(proj.provenance),
      }),
    );
    actionCalls += 1;
    projectRefs.set(proj.id, ref);
    projectNames.set(proj.id, proj.name);
  }

  // Step 4: Commitments -> DeliverableVersion -> AcceptanceReview (idempotent on re-run)
  for (const c of seed.commitments ?? []) {
    const project = projectRefs.get(c.projectId);
    assert(project, `承诺 ${c.id} 引用了不存在的项目 ${c.projectId}`);
    const ownerPerson = (c.ownerPersonId ? personRefs.get(c.ownerPersonId) : null) ?? defaultOwnerPersonRef;
    const recipientOrg = c.recipientOrgId ? orgRefs.get(c.recipientOrgId) : defaultInternalOrgRef;
    assert(ownerPerson, `承诺 ${c.id} 缺少 canonical ownerPerson`);
    assert(recipientOrg, `承诺 ${c.id} 缺少 canonical recipientOrg`);
    const commitmentRef = await runAction(
      'RecordCommitment',
      `seed:commit:${c.id}`,
      compact({
        project,
        id: c.id,
        name: c.name,
        ownerPerson,
        recipientOrg,
        dueCondition: c.dueCondition,
        criterion: c.criterion,
        scopeEvidence: sanitizeEvidence(c.scopeEvidence),
        dueAt: isIsoDateTime(c.dueAt) ? c.dueAt : undefined,
        ...extractProvenance(c.provenance),
      }),
    );
    actionCalls += 1;

    let deliveryRef = null;
    if (c.deliverableVersion) {
      const dv = c.deliverableVersion;
      const existingDeliveries = await follow(commitmentRef, 'deliveryVersions', 'DeliverableVersion');
      const foundDelivery = existingDeliveries.find(item => item.properties.version === dv.version);
      if (foundDelivery) {
        deliveryRef = foundDelivery.ref;
      } else {
        const current = await readOne('Commitment', c.id);
        deliveryRef = await runAction(
          'SubmitDeliverable',
          `seed:deliver:${c.id}:${dv.version}`,
          compact({
            commitment: commitmentRef,
            expectedRevision: current.revision,
            version: dv.version,
            name: dv.name ?? `${c.name} (${dv.version})`,
            artifactRef: dv.artifactRef,
            verification: sanitizeEvidence(dv.verificationEvidence),
          }),
        );
        actionCalls += 1;
      }
    }

    if (c.acceptanceReview) {
      assert(deliveryRef, `承诺 ${c.id} 有验收记录但缺少 deliverableVersion`);
      const existingReviews = await follow(deliveryRef, 'review', 'AcceptanceReview');
      if (existingReviews.length === 0) {
        const ar = c.acceptanceReview;
        const current = await readOne('Commitment', c.id);
        const reviewerPerson = (ar.reviewerPersonId ? personRefs.get(ar.reviewerPersonId) : null) ?? defaultOwnerPersonRef;
        assert(reviewerPerson, `验收记录 ${c.id} 缺少 canonical reviewerPerson`);
        await runAction(
          'RecordAcceptance',
          `seed:accept:${c.id}:${c.deliverableVersion.version}`,
          compact({
            commitment: commitmentRef,
            expectedRevision: current.revision,
            delivery: deliveryRef,
            result: ar.result,
            reviewerPerson,
            authorityBasis: ar.authorityBasis,
            decisionEvidence: sanitizeEvidence(ar.decisionEvidence),
          }),
        );
        actionCalls += 1;
      }
    }
  }

  // Step 5: Assets
  for (const asset of seed.assets ?? []) {
    const linkedProjectId = asset.projectId ?? asset.linkedProjectId;
    const project = linkedProjectId && projectRefs.has(linkedProjectId) ? projectRefs.get(linkedProjectId) : undefined;
    const ownerOrg = (asset.ownerOrgId ? orgRefs.get(asset.ownerOrgId) : null) ?? defaultInternalOrgRef;
    const maintainerPerson = (asset.maintainerPersonId ? personRefs.get(asset.maintainerPersonId) : null) ?? defaultOwnerPersonRef;
    assert(ownerOrg, `资产 ${asset.id} 缺少 canonical ownerOrg`);
    assert(maintainerPerson, `资产 ${asset.id} 缺少 canonical maintainerPerson`);
    await runAction(
      'RegisterAsset',
      `seed:asset:${asset.id}`,
      compact({
        id: asset.id,
        name: asset.name,
        assetKind: asset.assetKind,
        version: asset.version,
        ownerOrg,
        maintainerPerson,
        reuseScope: asset.reuseScope,
        status: asset.status,
        project,
        canonicalRef: asset.canonicalRef,
        description: asset.description,
        ...extractProvenance(asset.provenance),
      }),
    );
    actionCalls += 1;
  }

  // Step 6: ProjectSummaries
  const summaryRefs = new Map();
  for (const summary of seed.projectSummaries ?? []) {
    const project = summary.projectId ? projectRefs.get(summary.projectId) : undefined;
    assert(project, `ProjectSummary ${summary.id} 必须关联一个已登记的项目 (${summary.projectId})`);
    const supersedes = summary.supersedesId && summaryRefs.has(summary.supersedesId)
      ? summaryRefs.get(summary.supersedesId)
      : undefined;
    assert(summary.evidence && typeof summary.evidence === 'object', `ProjectSummary ${summary.id} 缺少结构化 evidence`);
    const ref = await runAction(
      'PublishProjectSummary',
      `seed:summary:${summary.id}`,
      compact({
        id: summary.id,
        project,
        sourceInstallation: summary.sourceInstallation,
        sourceOntology: summary.sourceOntology,
        sourceObjectId: summary.sourceObjectId,
        summaryVersion: summary.summaryVersion,
        name: summary.name ?? `${projectNames.get(summary.projectId) ?? summary.projectId} — ${summary.summaryKind ?? summary.summaryVersion}`,
        occurredAt: summary.occurredAt,
        disclosureLevel: summary.disclosureLevel,
        evidence: sanitizeEvidence(summary.evidence),
        summaryKind: VALID_SUMMARY_KINDS.has(summary.summaryKind) ? summary.summaryKind : 'status_snapshot',
        summaryText: summary.summaryText,
        expiresAt: isIsoDateTime(summary.expiresAt) ? summary.expiresAt : undefined,
        supersedes,
      }),
    );
    actionCalls += 1;
    summaryRefs.set(summary.id, ref);
  }

  // Step 7: Pending Decisions
  const referenceTime = isIsoDateTime(seed.generatedAt) ? seed.generatedAt : new Date().toISOString();
  const pendingQuestions = (seed.openQuestions ?? []).filter(isOpenQuestionPending);
  for (const oq of pendingQuestions) {
    const decisionId = toDecisionId(oq.id);
    const matchedProjectId = (oq.relatedEntityIds ?? []).find(entityId => projectRefs.has(entityId));
    const project = matchedProjectId ? projectRefs.get(matchedProjectId) : undefined;
    const deciderPerson = (oq.deciderPersonId ? personRefs.get(oq.deciderPersonId) : null) ?? defaultOwnerPersonRef;
    assert(deciderPerson, `待决事项 ${oq.id} 缺少 canonical deciderPerson`);
    const affectedScope = oq.affectedScope
      ?? (Array.isArray(oq.relatedEntityIds) && oq.relatedEntityIds.length > 0
        ? oq.relatedEntityIds.join(', ')
        : (oq.category ?? 'MDNCompany'));
    const titleSuffix = oq.title ?? oq.category ?? 'pending_decision';
    await runAction(
      'RecordDecision',
      `seed:decision:${oq.id}`,
      compact({
        id: decisionId,
        name: `[${oq.id}/${oq.severity ?? 'P1'}] ${titleSuffix}`,
        question: oq.summary,
        deciderPerson,
        affectedScope,
        project,
        optionsSummary: oq.recommendedResolution,
        dueAt: isIsoDateTime(oq.dueAt) ? oq.dueAt : undefined,
        sourceSystem: 'initial_ledger_audit',
        sourceId: oq.id,
        sourceVersion: seed.generatedAt ?? '2026-11-29',
        occurredAt: referenceTime,
        confirmationState: 'provisional',
      }),
    );
    actionCalls += 1;
  }

  const [orgs, people, opps, projects, commitments, assets, summaries, decisions, overview] = await Promise.all([
    query({ type: 'Organization' }),
    query({ type: 'Person' }),
    query({ type: 'Opportunity' }),
    query({ type: 'Project' }),
    query({ type: 'Commitment' }),
    query({ type: 'Asset' }),
    query({ type: 'ProjectSummary' }),
    query({ type: 'Decision' }),
    evalFn('GetExecutiveOverviewIncludingRestricted', { referenceTime, withinDays: 14 }),
  ]);

  return {
    actionCalls,
    indexTransactions,
    counts: {
      Organization: orgs.length,
      Person: people.length,
      Opportunity: opps.length,
      Project: projects.length,
      Commitment: commitments.length,
      Asset: assets.length,
      ProjectSummary: summaries.length,
      Decision: decisions.length,
    },
    executiveOverview: {
      disclosureContext: overview.disclosureContext ?? null,
      pendingDecisionsCount: overview.pendingDecisions?.count ?? null,
      attentionCommitmentsCount: overview.attentionCommitments?.count ?? null,
      activeOpportunitiesCount: overview.activeOpportunities?.count ?? null,
      activeOpportunitiesTotalsByCurrency: overview.activeOpportunities?.totalsByCurrency ?? null,
      pendingAcceptancesCount: overview.pendingAcceptances?.count ?? null,
      ownedProductsCount: overview.ownedProductsAndAssets?.ownedProducts?.length ?? null,
      assetsCount: overview.ownedProductsAndAssets?.assets?.length ?? null,
      activeProjectSummariesCount: overview.activeProjectSummariesCount ?? null,
    },
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  assert(existsSync(opts.engineDir), `找不到 Foundry 引擎目录: ${opts.engineDir}`);
  assertNoTempWorktreeRef('engineDir', opts.engineDir);
  assertNoTempWorktreeRef('homeDir', opts.homeDir);

  const installDir = join(opts.homeDir, 'installation');
  const runtimeDir = join(opts.homeDir, 'runtime');
  const logsDir = join(opts.homeDir, 'logs');
  const stateDir = join(opts.homeDir, 'state');
  const mcpClientsDir = join(opts.homeDir, 'mcp-clients');
  const envFile = join(opts.homeDir, 'env');
  const tokensFile = join(opts.homeDir, 'tokens.json');

  // 1. Create ~/.mdn-company/ with strict 0700 permissions
  for (const dir of [opts.homeDir, installDir, runtimeDir, logsDir, stateDir, mcpClientsDir]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
  }

  // 2. Load or generate strong random DB password & scoped Bearer tokens (idempotent, never overwrite existing!)
  const existingEnv = existsSync(envFile) ? parseEnvFile(readFileSync(envFile, 'utf8')) : {};
  let pgPassword = existingEnv.MDN_PG_PASSWORD;
  if (!pgPassword && existingEnv.DATABASE_URL) {
    try {
      pgPassword = decodeURIComponent(new URL(existingEnv.DATABASE_URL).password);
    } catch {
      pgPassword = undefined;
    }
  }
  if (!pgPassword) {
    pgPassword = randomBytes(24).toString('hex');
  }
  const databaseUrl = existingEnv.DATABASE_URL || `postgres://${PG_USER}:${pgPassword}@${PG_HOST}:${PG_PORT}/${PG_DB}`;
  const parsedDbUrl = new URL(databaseUrl);
  const pgContainer = existingEnv.MDN_PG_CONTAINER || PG_CONTAINER;
  const pgVolume = existingEnv.MDN_PG_VOLUME || PG_VOLUME;
  const pgHost = parsedDbUrl.hostname || PG_HOST;
  const pgPort = Number(existingEnv.MDN_PG_PORT || parsedDbUrl.port || PG_PORT);
  const pgSchema = opts.schema || existingEnv.EIGOS_PG_SCHEMA || PG_SCHEMA;
  assert(PG_SCHEMA_RE.test(pgSchema), `非法 PostgreSQL schema '${pgSchema}'，必须匹配 ${PG_SCHEMA_RE}`);

  const gatewayHost = existingEnv.HOST || GATEWAY_HOST;
  const gatewayPort = Number(existingEnv.PORT || GATEWAY_PORT);
  const publicUrl = (existingEnv.PUBLIC_URL || `http://${gatewayHost}:${gatewayPort}`).replace(/\/+$/, '');
  const companyOwner = existingEnv.MDN_COMPANY_OWNER || COMPANY_OWNER;
  const reviewerOwner = existingEnv.MDN_COMPANY_REVIEWER_OWNER || REVIEWER_OWNER;
  const authMode = existingEnv.EIGOS_AUTH_MODE || 'development';
  const ownerIsolationEnabled =
    existingEnv.EIGOS_OWNER_ISOLATION === 'true' || process.env.EIGOS_OWNER_ISOLATION === 'true';

  const aipProvider = (existingEnv.MDN_AIP_PROVIDER || process.env.MDN_AIP_PROVIDER || 'deepseek').trim() || 'deepseek';
  const aipModel =
    (existingEnv.MDN_AIP_MODEL || process.env.MDN_AIP_MODEL || 'deepseek-flash').trim() || 'deepseek-flash';
  const aipBaseUrl = (
    existingEnv.MDN_AIP_BASE_URL ||
    process.env.MDN_AIP_BASE_URL ||
    'https://api.deepseek.com/v1'
  )
    .trim()
    .replace(/\/+$/, '');
  let aipApiKey = (
    existingEnv.MDN_AIP_API_KEY ||
    existingEnv.DEEPSEEK_API_KEY ||
    process.env.MDN_AIP_API_KEY ||
    process.env.DEEPSEEK_API_KEY ||
    ''
  ).trim();
  if (!aipApiKey && !opts.skipLaunchd) {
    const hermesEnvPath = join(homedir(), '.hermes', '.env');
    if (existsSync(hermesEnvPath)) {
      const hermesVars = parseEnvFile(readFileSync(hermesEnvPath, 'utf8'));
      aipApiKey = (hermesVars.DEEPSEEK_API_KEY || '').trim();
    }
  }

  const existingTokensDoc = existsSync(tokensFile)
    ? JSON.parse(readFileSync(tokensFile, 'utf8'))
    : { tokens: {} };
  const existingTokens = existingTokensDoc.tokens ?? {};

  const roleSpecs = {
    operator: {
      owner: companyOwner,
      clientId: 'sonic-operator',
      profile: 'operator',
      scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'],
    },
    'operator-reviewer': {
      owner: reviewerOwner,
      clientId: 'sonic-operator-reviewer',
      profile: 'operator_reviewer',
      scopes: ['ontology:read', 'ontology:write'],
    },
    'dots-readonly': {
      owner: companyOwner,
      clientId: 'pa-dots-readonly',
      profile: 'pa_readonly',
      scopes: ['ontology:read'],
    },
    'grok-readonly': {
      owner: companyOwner,
      clientId: 'pa-grok-readonly',
      profile: 'pa_readonly',
      scopes: ['ontology:read'],
    },
    'hermes-readonly': {
      owner: companyOwner,
      clientId: 'pa-hermes-readonly',
      profile: 'pa_readonly',
      scopes: ['ontology:read'],
    },
    'sales-readonly': {
      owner: companyOwner,
      clientId: 'pa-sales-readonly',
      profile: 'pa_sales_readonly',
      scopes: ['ontology:read'],
    },
    'delivery-readonly': {
      owner: companyOwner,
      clientId: 'pa-delivery-readonly',
      profile: 'pa_delivery_readonly',
      scopes: ['ontology:read'],
    },
    'executive-readonly': {
      owner: companyOwner,
      clientId: 'pa-executive-readonly',
      profile: 'pa_executive_readonly',
      scopes: ['ontology:read'],
    },
    'pa-curator': {
      owner: companyOwner,
      clientId: 'pa-curator-internal',
      profile: 'pa_curator',
      scopes: ['ontology:read', 'ontology:write'],
    },
    'crm-sync': {
      owner: companyOwner,
      clientId: 'crm-sync-ingest',
      profile: 'crm_sync',
      scopes: ['ontology:read', 'ontology:write'],
    },
    'geo-bot': {
      owner: companyOwner,
      clientId: 'geo-bot',
      profile: 'pa_geo_agent',
      scopes: ['ontology:read', 'ontology:write'],
    },
  };

  const tokens = {};
  for (const [alias, record] of Object.entries(existingTokens)) {
    if (!Object.hasOwn(roleSpecs, alias) && record && typeof record.token === 'string') {
      tokens[alias] = { ...record };
    }
  }
  for (const [alias, spec] of Object.entries(roleSpecs)) {
    const prev = existingTokens[alias];
    const tokenValue =
      typeof prev?.token === 'string' && prev.token.length >= 32
        ? prev.token
        : generateSecret(`mdn_${alias.replaceAll('-', '_')}`);
    tokens[alias] = {
      token: tokenValue,
      owner: spec.owner,
      clientId: spec.clientId,
      profile: spec.profile,
      scopes: spec.scopes,
    };
  }

  const tokensDoc = {
    schemaVersion: '2.0.0',
    gatewayUrl: publicUrl,
    mcpUrl: `${publicUrl}/mcp`,
    owner: companyOwner,
    reviewerOwner,
    tokens,
  };
  const sessionEnv = workbenchEnv('MDNCompany', existingEnv, {
    homeDir: opts.homeDir, envFile, tokensFile, previous: existingTokens.operator, operator: tokens.operator,
  });
  await writePrivateFile(tokensFile, JSON.stringify(tokensDoc, null, 2) + '\n', 0o600);

  const manifestPath = join(installDir, 'installation.json');
  const runtimePolicyPath = join(runtimeDir, 'mcp-permissions-matrix.json');
  const envContent = [
    '# MDNCompany 0.3.0 (Foundry 0.10.0) local resident runtime environment (chmod 600, never commit to git)',
    `MDN_COMPANY_HOME=${opts.homeDir}`,
    `MDN_FOUNDRY_ENGINE_DIR=${opts.engineDir}`,
    `EIGOS_SOLUTION_MANIFEST=${manifestPath}`,
    `MDN_COMPANY_TOKENS_FILE=${tokensFile}`,
    `MDN_COMPANY_POLICY_FILE=${runtimePolicyPath}`,
    `MDN_COMPANY_OWNER=${companyOwner}`,
    `MDN_COMPANY_REVIEWER_OWNER=${reviewerOwner}`,
    `MDN_PG_CONTAINER=${pgContainer}`,
    `MDN_PG_VOLUME=${pgVolume}`,
    `MDN_PG_PORT=${pgPort}`,
    `MDN_PG_PASSWORD=${pgPassword}`,
    `DATABASE_URL=${databaseUrl}`,
    `EIGOS_PG_SCHEMA=${pgSchema}`,
    ...(ownerIsolationEnabled ? ['EIGOS_OWNER_ISOLATION=true'] : []),
    `HOST=${gatewayHost}`,
    `PORT=${gatewayPort}`,
    `PUBLIC_URL=${publicUrl}`,
    `EIGOS_AUTH_MODE=${authMode}`,
    `EIGOS_DEV_TOKEN=${tokens.operator.token}`,
    ...sessionEnv,
    `MDN_CRM_SYNC_TOKEN=${tokens['crm-sync'].token}`,
    `MDN_AIP_PROVIDER=${aipProvider}`,
    `MDN_AIP_MODEL=${aipModel}`,
    `MDN_AIP_BASE_URL=${aipBaseUrl}`,
    ...(aipApiKey ? [`MDN_AIP_API_KEY=${aipApiKey}`] : []),
    ...preserveMultiSolutionEnvLines(existingEnv, process.env),
    '',
  ].join('\n');
  assertNoTempWorktreeRef('~/.mdn-company/env', envContent);
  await writePrivateFile(envFile, envContent, 0o600);

  // 3. Write local MCP client config files (chmod 600)
  const mcpClientFiles = {};
  for (const [alias, record] of Object.entries(tokens)) {
    const clientFile = join(mcpClientsDir, `${alias}.json`);
    const configPayload = {
      mcpServers: {
        'mdn-company': {
          transport: 'streamable-http',
          url: `${publicUrl}/mcp`,
          headers: {
            Authorization: `Bearer ${record.token}`,
          },
        },
      },
    };
    await writePrivateFile(clientFile, JSON.stringify(configPayload, null, 2) + '\n', 0o600);
    mcpClientFiles[alias] = clientFile;
  }

  // 4. Package MDNCompany 0.3.0 (Foundry 0.10.0) into ~/.mdn-company/installation/ and copy runtime files into ~/.mdn-company/runtime/
  const packagedManifest = execFileSync(
    process.execPath,
    [join(mdnFoundryDir, 'package-installation.mjs'), opts.engineDir, installDir],
    { encoding: 'utf8' },
  ).trim();
  assert.equal(resolve(packagedManifest), resolve(manifestPath));

  const runtimeSyncDir = join(runtimeDir, 'sync');
  const privateScheduleDir = join(opts.homeDir, 'private-schedule');
  await mkdir(runtimeSyncDir, { recursive: true, mode: 0o700 });
  await chmod(runtimeSyncDir, 0o700);
  await mkdir(privateScheduleDir, { recursive: true, mode: 0o700 });
  await chmod(privateScheduleDir, 0o700);

  const runtimeHostDst = join(runtimeDir, 'resident-host.mjs');
  const runtimeEnginePublishDst = join(runtimeDir, 'engine-publish.mjs');
  const runtimeUpgradeEngineDst = join(runtimeDir, 'upgrade-engine.sh');
  const runtimeCtlDst = join(runtimeDir, 'mdn-company-ctl.sh');
  const runtimeOsdkDst = join(runtimeDir, 'scoped-osdk.mjs');
  const runtimeSyncDst = join(runtimeSyncDir, 'sync-crm-state.mjs');
  const runtimeSubmitSalesSignalDst = join(runtimeSyncDir, 'submit-sales-signal.mjs');
  const runtimeSalesLookupDst = join(runtimeSyncDir, 'sales-lookup.mjs');
  const runtimeCommIntakeDst = join(runtimeSyncDir, 'collect-comm-intake.mjs');
  const runtimeUnifiedBusDst = join(runtimeSyncDir, 'unified-channel-bus.mjs');
  const runtimeWechatFtsDst = join(runtimeSyncDir, 'wechat-fts-fallback.mjs');
  const runtimeWechatBackfillDst = join(runtimeSyncDir, 'wechat-backfill.mjs');
  const runtimeScheduleSyncDst = join(runtimeSyncDir, 'sync-schedules.mjs');
  const runtimeOrganizationNamesDst = join(runtimeSyncDir, 'organization-names.mjs');
  const runtimeCommIntakeRunnerDst = join(runtimeDir, 'run-comm-intake.sh');
  const runtimeScheduleSyncRunnerDst = join(runtimeDir, 'run-schedule-sync.sh');
  const runtimeImplLink = join(runtimeDir, 'implementation.mjs');

  const nodeBin = process.execPath;
  assertNoTempWorktreeRef('nodeBin', nodeBin);

  const runtimeLibDir = join(runtimeDir, 'lib');
  await mkdir(runtimeLibDir, { recursive: true, mode: 0o700 });
  await copyFile(join(scriptDir, 'lib', 'atomic-store.mjs'), join(runtimeLibDir, 'atomic-store.mjs'));
  await copyFile(join(scriptDir, 'lib', 'contact-routing-vault.mjs'), join(runtimeLibDir, 'contact-routing-vault.mjs'));
  await chmod(join(runtimeLibDir, 'atomic-store.mjs'), 0o600);
  await chmod(join(runtimeLibDir, 'contact-routing-vault.mjs'), 0o600);

  await copyFile(join(scriptDir, 'resident-host.mjs'), runtimeHostDst);
  await copyFile(join(scriptDir, 'crm-console-api.mjs'), join(runtimeDir, 'crm-console-api.mjs'));
  await copyFile(join(scriptDir, 'crm-console-auth.mjs'), join(runtimeDir, 'crm-console-auth.mjs'));
  await copyFile(join(scriptDir, 'crm-console.html'), join(runtimeDir, 'crm-console.html'));
  await copyFile(join(scriptDir, 'engine-publish.mjs'), runtimeEnginePublishDst);
  await copyFile(join(scriptDir, 'upgrade-engine.sh'), runtimeUpgradeEngineDst);
  await copyFile(join(mdnFoundryDir, 'pa', 'mcp-permissions-matrix.json'), runtimePolicyPath);
  await copyFile(join(mdnFoundryDir, 'pa', 'scoped-osdk.mjs'), runtimeOsdkDst);
  await copyFile(join(scriptDir, 'mdn-company-ctl.sh'), runtimeCtlDst);
  await copyFile(join(mdnFoundryDir, 'sync', 'sync-crm-state.mjs'), runtimeSyncDst);
  await copyFile(join(mdnFoundryDir, 'sync', 'submit-sales-signal.mjs'), runtimeSubmitSalesSignalDst);
  await copyFile(join(mdnFoundryDir, 'sync', 'sales-lookup.mjs'), runtimeSalesLookupDst);
  await copyFile(join(mdnFoundryDir, 'sync', 'comm-archive-suppression.mjs'), join(runtimeSyncDir, 'comm-archive-suppression.mjs'));
  await chmod(join(runtimeSyncDir, 'comm-archive-suppression.mjs'), 0o600);
  await copyFile(join(mdnFoundryDir, 'sync', 'collector-receipt.mjs'), join(runtimeSyncDir, 'collector-receipt.mjs'));
  await chmod(join(runtimeSyncDir, 'collector-receipt.mjs'), 0o600);
  await copyFile(join(mdnFoundryDir, 'sync', 'collect-comm-intake.mjs'), runtimeCommIntakeDst);
  await copyFile(join(mdnFoundryDir, 'sync', 'unified-channel-bus.mjs'), runtimeUnifiedBusDst);
  await copyFile(join(mdnFoundryDir, 'sync', 'wechat-fts-fallback.mjs'), runtimeWechatFtsDst);
  await copyFile(join(mdnFoundryDir, 'sync', 'wechat-backfill.mjs'), runtimeWechatBackfillDst);
  await copyFile(join(mdnFoundryDir, 'sync', 'sync-schedules.mjs'), runtimeScheduleSyncDst);
  await copyFile(join(mdnFoundryDir, 'sync', 'organization-names.mjs'), runtimeOrganizationNamesDst);
  await copyFile(join(mdnFoundryDir, 'sync', 'schedule-identity.mjs'), join(runtimeSyncDir, 'schedule-identity.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'foundry-pipeline-trigger.mjs'), join(runtimeSyncDir, 'foundry-pipeline-trigger.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'extract-pipeline-inputs.mjs'), join(runtimeSyncDir, 'extract-pipeline-inputs.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'extract-aux-pipeline-inputs.mjs'), join(runtimeSyncDir, 'extract-aux-pipeline-inputs.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'extract-seo-geo-inputs.mjs'), join(runtimeSyncDir, 'extract-seo-geo-inputs.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'verify-company-input.mjs'), join(runtimeSyncDir, 'verify-company-input.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'verify-aux-receipts.mjs'), join(runtimeSyncDir, 'verify-aux-receipts.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'pii-sanitizer.mjs'), join(runtimeSyncDir, 'pii-sanitizer.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'personal-intake-action.mjs'), join(runtimeSyncDir, 'personal-intake-action.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'route-dual-intake.mjs'), join(runtimeSyncDir, 'route-dual-intake.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'wechat-itinerary.mjs'), join(runtimeSyncDir, 'wechat-itinerary.mjs'));
  await copyFile(join(mdnFoundryDir, 'sync', 'wechat-itinerary-ocr.swift'), join(runtimeSyncDir, 'wechat-itinerary-ocr.swift'));
  await chmod(join(runtimeSyncDir, 'wechat-itinerary-ocr.swift'), 0o600);
  await chmod(runtimeHostDst, 0o644);
  await chmod(runtimeEnginePublishDst, 0o755);
  await chmod(runtimeUpgradeEngineDst, 0o755);
  await chmod(runtimePolicyPath, 0o644);
  await chmod(runtimeOsdkDst, 0o644);
  await chmod(runtimeCtlDst, 0o755);
  await chmod(runtimeSyncDst, 0o755);
  await chmod(runtimeSubmitSalesSignalDst, 0o700);
  await chmod(runtimeSalesLookupDst, 0o700);
  await chmod(runtimeCommIntakeDst, 0o700);
  await chmod(runtimeUnifiedBusDst, 0o644);
  await chmod(runtimeWechatFtsDst, 0o644);
  await chmod(runtimeWechatBackfillDst, 0o700);
  await chmod(runtimeScheduleSyncDst, 0o700);
  await chmod(runtimeOrganizationNamesDst, 0o644);

  const commIntakeRunnerContent = buildCommIntakeRunnerScript({
    nodeBin,
    homeDir: opts.homeDir,
    publicUrl,
  });
  assertNoTempWorktreeRef('runtime/run-comm-intake.sh', commIntakeRunnerContent);
  await writePrivateFile(runtimeCommIntakeRunnerDst, commIntakeRunnerContent, 0o700);

  const scheduleSyncRunnerContent = buildScheduleSyncRunnerScript({
    nodeBin,
    homeDir: opts.homeDir,
    publicUrl,
  });
  assertNoTempWorktreeRef('runtime/run-schedule-sync.sh', scheduleSyncRunnerContent);
  await writePrivateFile(runtimeScheduleSyncRunnerDst, scheduleSyncRunnerContent, 0o700);

  try {
    await lstat(runtimeImplLink);
    await unlink(runtimeImplLink);
  } catch {
    // Does not exist yet
  }
  await symlink('../installation/implementation.mjs', runtimeImplLink);

  assertNoTempWorktreeRef('installation.json', await readFile(manifestPath, 'utf8'));
  assertNoTempWorktreeRef('runtime/resident-host.mjs', await readFile(runtimeHostDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/engine-publish.mjs', await readFile(runtimeEnginePublishDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/upgrade-engine.sh', await readFile(runtimeUpgradeEngineDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/mcp-permissions-matrix.json', await readFile(runtimePolicyPath, 'utf8'));
  assertNoTempWorktreeRef('runtime/scoped-osdk.mjs', await readFile(runtimeOsdkDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/sync/sync-crm-state.mjs', await readFile(runtimeSyncDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/sync/submit-sales-signal.mjs', await readFile(runtimeSubmitSalesSignalDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/sync/sales-lookup.mjs', await readFile(runtimeSalesLookupDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/sync/collect-comm-intake.mjs', await readFile(runtimeCommIntakeDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/sync/unified-channel-bus.mjs', await readFile(runtimeUnifiedBusDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/sync/wechat-fts-fallback.mjs', await readFile(runtimeWechatFtsDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/sync/wechat-backfill.mjs', await readFile(runtimeWechatBackfillDst, 'utf8'));
  assertNoTempWorktreeRef('runtime/sync/sync-schedules.mjs', await readFile(runtimeScheduleSyncDst, 'utf8'));

  // 5. Load Foundry 0.10.0 engine helpers and start/reuse persistent PostgreSQL 17 container
  const fromEngine = rel => import(pathToFileURL(resolve(opts.engineDir, rel)).href);
  const engineRequire = createRequire(resolve(opts.engineDir, 'apps/gateway/host.js'));
  const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

  const [
    { loadInstallation },
    { openInstallation },
    { installOwnerIsolation },
    { Access, businessGrants, resource, setGrants },
    { Metadata },
    { CandidateBundles },
    { setConflictPolicy },
    { setModelClearance },
    implModule,
    databaseModule,
    pgModule,
  ] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/open-installation.js'),
    fromEngine('packages/runtime/owner-isolation.js'),
    fromEngine('packages/runtime/access.js'),
    fromEngine('packages/runtime/metadata.js'),
    fromEngine('packages/runtime/candidate-bundles.js').catch(() => ({ CandidateBundles: null })),
    fromEngine('packages/runtime/edit-history.js'),
    fromEngine('packages/runtime/model-egress.js'),
    fromEngine('packages/runtime/implementation.js').catch(() => ({})),
    fromEngine('packages/runtime/database.js').catch(() => ({})),
    importEngineDep('pg'),
  ]);
  const pg = pgModule.default;
  const coreDigest =
    typeof implModule.implementationDigest === 'function' ? implModule.implementationDigest() : null;
  const computeOntologyRuntimeId =
    typeof databaseModule.computeOntologyRuntimeId === 'function' ? databaseModule.computeOntologyRuntimeId : null;
  const resolveRuntimeIdFn =
    typeof databaseModule.resolveRuntimeId === 'function' ? databaseModule.resolveRuntimeId : null;

  const pgAction = await ensurePersistentPostgres(pg.Client, pgPassword, databaseUrl, pgContainer, pgVolume);

  // 6. Initialize/upgrade DB schema (0.3.0/0.8.1 -> 0.10.0 idempotent), publish MDNCompany 0.3.0, configure grants + native security
  process.env.DATABASE_URL = databaseUrl;
  process.env.EIGOS_PG_SCHEMA = pgSchema;
  const effectiveEnv = { ...process.env, ...existingEnv };
  const installation = await loadInstallationWithExtras(manifestPath, loadInstallation, effectiveEnv);
  const { model } = installation;
  const ontologyId = model.document.id;
  assert.equal(ontologyId, 'MDNCompany');
  assert.equal(model.document.version, '0.3.0');

  const openOpts = buildOpenInstallationOptions(installation, coreDigest, computeOntologyRuntimeId);
  const { db, metadata } = openInstallation(installation, openOpts);
  applyPerOntologyRuntimeIds(db, installation, coreDigest, computeOntologyRuntimeId);
  const runtimeMatrix = existsSync(runtimePolicyPath)
    ? JSON.parse(await readFile(runtimePolicyPath, 'utf8'))
    : null;
  let publishStatus = 'published_new';
  let activeRelease;
  let extraSolutionsRebind = { ok: true, mode: 'rebind', count: 0, changedCount: 0, results: [] };
  try {
    await db.initialize();
    if (ownerIsolationEnabled) {
      await installOwnerIsolation(db);
    }
    const publisher = { owner: 'deployment', scopes: [] };
    await setGrants(db, publisher.owner, [{ resource: ontologyId, permission: 'manage_definition' }]);
    const capabilities = installation.assemble(db);

    let existingActive = null;
    try {
      existingActive = await metadata.active();
    } catch {
      existingActive = null;
    }

    if (
      existingActive &&
      existingActive.digest === model.digest &&
      existingActive.runtimeId === db.runtimeId
    ) {
      metadata.checkBindings(existingActive, capabilities);
      activeRelease = existingActive.release;
      publishStatus = 'reused_active';
    } else {
      const published = await metadata.publish(
        model.document,
        capabilities,
        await Access.load(db, publisher),
      );
      activeRelease = published.release;
      if (existingActive) {
        publishStatus = 'upgraded_release';
      }
    }

    // Idempotently rebind any co-hosted MDN_EXTRA_SOLUTION_IMPLEMENTATIONS ontologies in-place (zero data loss)
    if (effectiveEnv.MDN_EXTRA_SOLUTION_IMPLEMENTATIONS?.trim()) {
      extraSolutionsRebind = await rebindExtraSolutions({
        db,
        env: effectiveEnv,
        engineDir: opts.engineDir,
        primaryOntologyId: ontologyId,
        loadInstallation,
        createMetadata: (targetDb, extraOntId) => new Metadata(targetDb, extraOntId),
        Access,
        CandidateBundles,
        fallbackPublisher: publisher.owner,
        matrix: runtimeMatrix,
        coreDigest,
        computeOntologyRuntimeId,
        resolveRuntimeId: resolveRuntimeIdFn,
      });
      assert(
        extraSolutionsRebind.ok,
        `Co-hosted extraSolutions rebind failed: ${JSON.stringify(extraSolutionsRebind)}`,
      );
    }

    // Grant full business + view_property + datasource ingest + definition permissions to companyOwner
    await setGrants(db, companyOwner, [
      ...businessGrants(model),
      ...propertySecurityGrants(ontologyId),
      ...datasourceIngestGrants(ontologyId, model),
      { resource: ontologyId, permission: 'edit_definition' },
      { resource: ontologyId, permission: 'manage_definition' },
    ]);

    // Configure user_wins conflict policy for CRM-ingested master entities (Organization & Person).
    // 字段权威策略由 deploy/apply-field-authority.mjs 单独切换；这里沿用原策略，但每次都传完整映射。
    const activeModel = await metadata.active();
    const publisherAccess = await Access.load(db, publisher);
    await applyEditPolicies(db, publisherAccess, activeModel, setConflictPolicy, { fieldAuthority: false });

    // Grant distinct HITL reviewer identity (reviewerOwner) read + view_property + scenario approval actions ONLY
    const reviewerGrants = [
      { resource: ontologyId, permission: 'view_definition' },
      ...model.resolvedDocument.objectTypes.map(t => ({
        resource: resource(ontologyId, 'object', t.apiName),
        permission: 'view_objects',
      })),
      ...propertySecurityGrants(ontologyId),
      ...model.resolvedDocument.functionTypes
        .filter(fn => !fn.edits)
        .map(fn => ({
          resource: resource(ontologyId, 'function', fn.apiName),
          permission: 'execute_function',
        })),
      ...[
        'ApproveScenarioReview',
        'ApproveAndMergeScenarioReview',
        'RejectScenarioReview',
        'ApproveExternalDispatch',
        'RejectExternalDispatch',
      ]
        .filter(name => model.actions.has(name))
        .map(name => ({
          resource: resource(ontologyId, 'action', name),
          permission: 'apply_action',
        })),
    ];
    await setGrants(db, reviewerOwner, reviewerGrants);

    // Provision native Foundry v0.10.0 row-level (`object_policies`), property-level (`property_security`),
    // and security group memberships (`security_memberships`)
    await configureNativeFoundrySecurity(db, ontologyId, {
      memberships: [
        { subject: companyOwner, groups: [...ALL_SECURITY_GROUPS], markings: [...ALL_SECURITY_MARKINGS] },
        { subject: reviewerOwner, groups: [...ALL_SECURITY_GROUPS], markings: [...ALL_SECURITY_MARKINGS] },
      ],
    });

    // Provision native Foundry v0.10.0 ModelEgress clearance for the configured AIP provider/model (INTERNAL only)
    await setModelClearance(db, {
      owner: companyOwner,
      provider: aipProvider,
      model: aipModel,
      clearance: { sensitivity: 'INTERNAL', compartments: [] },
      active: true,
    });
  } finally {
    await db.close();
  }

  // 7. Generate and load macOS launchd plists (gateway, worker, indexer + scheduled comm-intake)
  const launchAgentsDir = join(homedir(), 'Library', 'LaunchAgents');
  const plistPaths = {};
  if (!opts.skipLaunchd) {
    await mkdir(launchAgentsDir, { recursive: true });
    const uid = process.getuid();

    const loadLaunchdPlist = async (label, plistPath) => {
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}/${label}`], { stdio: 'ignore' });
      } catch {
        // Not loaded yet; safe to ignore
      }
      let bootstrapped = false;
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        try {
          execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'inherit' });
          bootstrapped = true;
          break;
        } catch (err) {
          if (attempt === 5) throw err;
          await delay(400 * attempt);
        }
      }
      assert(bootstrapped, `无法加载 launchd 服务 ${label}`);
    };

    for (const [role, label] of Object.entries(LAUNCHD_LABELS)) {
      const plistPath = join(launchAgentsDir, `${label}.plist`);
      const plistXml = buildLaunchdPlist({
        label,
        nodeBin,
        hostScript: runtimeHostDst,
        role,
        homeDir: opts.homeDir,
        logsDir,
      });
      assertNoTempWorktreeRef(label, plistXml);
      await writePrivateFile(plistPath, plistXml, 0o600);
      plistPaths[role] = plistPath;
      await loadLaunchdPlist(label, plistPath);
    }

    const commIntakePlistPath = join(launchAgentsDir, `${COMM_INTAKE_LAUNCHD_LABEL}.plist`);
    const commIntakePlistXml = buildCommIntakeLaunchdPlist({
      label: COMM_INTAKE_LAUNCHD_LABEL,
      runnerPath: runtimeCommIntakeRunnerDst,
      homeDir: opts.homeDir,
      logsDir,
      publicUrl,
      nodeBin,
    });
    assertNoTempWorktreeRef(COMM_INTAKE_LAUNCHD_LABEL, commIntakePlistXml);
    await writePrivateFile(commIntakePlistPath, commIntakePlistXml, 0o600);
    plistPaths.commIntake = commIntakePlistPath;
    await loadLaunchdPlist(COMM_INTAKE_LAUNCHD_LABEL, commIntakePlistPath);

    const scheduleSyncPlistPath = join(launchAgentsDir, `${SCHEDULE_SYNC_LAUNCHD_LABEL}.plist`);
    // 旧调度在当前 resident 上为可选入口，升级不自动启用未安装的定时任务。
    if (opts.enableScheduleSync || existsSync(scheduleSyncPlistPath)) {
      const scheduleSyncPlistXml = buildScheduleSyncLaunchdPlist({
        label: SCHEDULE_SYNC_LAUNCHD_LABEL,
        runnerPath: runtimeScheduleSyncRunnerDst,
        homeDir: opts.homeDir,
        logsDir,
        publicUrl,
        nodeBin,
      });
      assertNoTempWorktreeRef(SCHEDULE_SYNC_LAUNCHD_LABEL, scheduleSyncPlistXml);
      await writePrivateFile(scheduleSyncPlistPath, scheduleSyncPlistXml, 0o600);
      plistPaths.scheduleSync = scheduleSyncPlistPath;
      await loadLaunchdPlist(SCHEDULE_SYNC_LAUNCHD_LABEL, scheduleSyncPlistPath);
    }
  }

  // 8. Wait for Gateway /health and verify /workbench/ returns 200 when launchd or seeding is active
  let health = null;
  let workbenchStatus = null;
  if (!opts.skipLaunchd || !opts.skipSeed) {
    health = await waitForGatewayHealth(publicUrl, model.digest);
    const workbenchRes = await fetch(`${publicUrl}/workbench/`, { signal: AbortSignal.timeout(5000) });
    assert.equal(workbenchRes.status, 200, `GET /workbench/ expected 200, got ${workbenchRes.status}`);
    workbenchStatus = workbenchRes.status;
  }

  // 9. Idempotently import initial-ledger-seed.json via real Gateway HTTP
  let seedResult = null;
  if (!opts.skipSeed) {
    seedResult = await seedLedgerViaGateway(opts.seedPath, tokens.operator.token, tokens['crm-sync'].token, publicUrl);
  }

  const receipt = {
    status: 'ok',
    installedAt: new Date().toISOString(),
    ontology: {
      id: ontologyId,
      version: model.document.version,
      definitionDigest: model.digest,
      runtimeId: db.runtimeId,
      activeRelease,
      publishStatus,
      extraSolutionsRebind,
    },
    security: {
      failClosedGatewayPolicy: true,
      defaultDenyNonOperatorAllowlists: true,
      nativePropertySecurityForDistinctOwners: true,
      nativeObjectPoliciesForDistinctOwners: true,
      conflictPolicies: { Organization: 'user_wins', Person: 'user_wins' },
      datasourceIngestGrants: ['CrmOrganizationSource', 'CrmPersonSource'],
      reviewerOwner,
      profilesProvisioned: Object.keys(tokens),
    },
    aip: {
      provider: aipProvider,
      model: aipModel,
      baseUrl: aipBaseUrl,
      apiKeyConfigured: Boolean(aipApiKey),
      modelClearanceSensitivity: 'INTERNAL',
    },
    postgres: {
      container: pgContainer,
      volume: pgVolume,
      host: pgHost,
      port: pgPort,
      schema: pgSchema,
      action: pgAction,
    },
    gateway: {
      url: publicUrl,
      health,
      workbenchStatus,
    },
    paths: {
      homeDir: opts.homeDir,
      envFile,
      tokensFile,
      manifestPath,
      runtimeDir,
      runtimeEnginePublishPath: runtimeEnginePublishDst,
      runtimeUpgradeEnginePath: runtimeUpgradeEngineDst,
      runtimeSyncPath: runtimeSyncDst,
      runtimeSubmitSalesSignalPath: runtimeSubmitSalesSignalDst,
      runtimeSalesLookupPath: runtimeSalesLookupDst,
      runtimeCommIntakePath: runtimeCommIntakeDst,
      runtimeCommIntakeRunnerPath: runtimeCommIntakeRunnerDst,
      runtimeScheduleSyncPath: runtimeScheduleSyncDst,
      runtimeScheduleSyncRunnerPath: runtimeScheduleSyncRunnerDst,
      privateScheduleDir,
      runtimeImplementationLink: runtimeImplLink,
      logsDir,
      stateDir,
      mcpClientFiles,
      plists: plistPaths,
    },
    seed: seedResult,
  };

  await writePrivateFile(
    join(stateDir, 'setup-receipt.json'),
    JSON.stringify(receipt, null, 2) + '\n',
    0o600,
  );
  console.log(JSON.stringify(receipt, null, 2));
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main().catch(error => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}
