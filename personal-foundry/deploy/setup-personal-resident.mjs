import { workbenchEnv } from '../../mdn-foundry/deploy/workbench/install.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareEventClock } from './event-clock-migration.mjs';
import {
  PERSONAL_SECURITY_MARKINGS,
  applyPersonalEditPolicies,
  configurePersonalNativeSecurity,
  defaultPersonalMemberships,
  personalPropertySecurityGrants,
} from './personal-security.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const personalFoundryDir = resolve(scriptDir, '..');

const DEFAULT_ENGINE_DIR = '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine';
const DEFAULT_HOME_DIR = resolve(process.env.MDN_PERSONAL_HOME ?? join(homedir(), '.mdn-personal'));
const COMPANY_HOME_DIR = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));

const PERSONAL_PG_SCHEMA = 'eigos_personal_v100';
const GATEWAY_HOST = '127.0.0.1';
const GATEWAY_PORT = 4781;
const PUBLIC_URL = `http://${GATEWAY_HOST}:${GATEWAY_PORT}`;
const PERSONAL_OWNER = 'sonic-personal';
const PERSONAL_REVIEWER_OWNER = 'sonic-personal-reviewer';
export { PERSONAL_SECURITY_MARKINGS };

const LAUNCHD_LABELS = {
  gateway: 'com.mandonothing.personal-life.gateway',
  worker: 'com.mandonothing.personal-life.worker',
  indexer: 'com.mandonothing.personal-life.indexer',
};

export const RETIRED_PERSONAL_SCHEDULED_LABELS = Object.freeze([
  'com.mandonothing.personal-life.media-fullrun',
  'com.mandonothing.personal-life.media-hunt',
  'com.mandonothing.personal-life.media-nightly',
  'com.mandonothing.personal-life.pansou-audit',
]);

export async function retirePersonalScheduledJobs({
  launchAgentsDir,
  uid,
  labels = RETIRED_PERSONAL_SCHEDULED_LABELS,
  runLaunchctl = execFileSync,
}) {
  const removedPlists = [];
  for (const label of labels) {
    try {
      runLaunchctl('launchctl', ['bootout', `gui/${uid}/${label}`], { stdio: 'ignore' });
    } catch {
      // ignore not-loaded retired LaunchAgent
    }
    const plistPath = join(launchAgentsDir, `${label}.plist`);
    if (existsSync(plistPath)) {
      await rm(plistPath, { force: true });
      removedPlists.push(plistPath);
    }
  }
  return { retiredLabels: [...labels], removedPlists };
}

export const PERSONAL_SCHEDULED_JOBS = [
  {
    key: 'lifeSync',
    label: 'com.mandonothing.personal-life.life-sync',
    runner: 'life-sync',
    args: ['--apply', '--days', '3'],
    intervals: [{ hour: 13, minute: 30 }, { hour: 21, minute: 30 }],
    logFile: 'life-sync.log',
  },
  {
    key: 'lifeOpsSync',
    label: 'com.mandonothing.personal-life.life-ops-sync',
    runner: 'life-automation',
    args: ['--job', 'sync-life-ops', '--apply'],
    intervals: [{ hour: 7, minute: 50 }, { hour: 22, minute: 50 }],
    logFile: 'life-ops-sync.log',
  },
  {
    key: 'processAlerts',
    label: 'com.mandonothing.personal-life.process-alerts',
    runner: 'life-automation',
    args: ['--job', 'process-alerts', '--apply'],
    startIntervalSeconds: 1800,
    logFile: 'process-alerts.log',
  },
  {
    key: 'morningBrief',
    label: 'com.mandonothing.personal-life.morning-brief',
    runner: 'life-automation',
    args: ['--job', 'morning-brief', '--apply'],
    intervals: [{ hour: 8, minute: 0 }],
    logFile: 'morning-brief.log',
  },
  {
    key: 'meetingReminder',
    label: 'com.mandonothing.personal-life.meeting-reminder',
    runner: 'life-automation',
    args: ['--job', 'meeting-reminder', '--apply'],
    startIntervalSeconds: 900,
    logFile: 'meeting-reminder.log',
  },
  {
    key: 'subsAlert',
    label: 'com.mandonothing.personal-life.subs-alert',
    runner: 'life-automation',
    args: ['--job', 'subs-alert', '--apply'],
    intervals: [{ hour: 9, minute: 30 }],
    logFile: 'subs-alert.log',
  },
];

function parseArgs(argv) {
  const opts = {
    engineDir: DEFAULT_ENGINE_DIR,
    homeDir: DEFAULT_HOME_DIR,
    schema: PERSONAL_PG_SCHEMA,
    databaseUrl: process.env.PERSONAL_DATABASE_URL || null,
    skipLaunchd: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--engine') opts.engineDir = resolve(argv[++i] ?? '');
    else if (a === '--home') opts.homeDir = resolve(argv[++i] ?? '');
    else if (a === '--schema') opts.schema = String(argv[++i] ?? PERSONAL_PG_SCHEMA).trim();
    else if (a === '--database-url') opts.databaseUrl = String(argv[++i] ?? '').trim();
    else if (a === '--skip-launchd' || a === '--no-launchd') opts.skipLaunchd = true;
    else throw new Error(`未知参数: ${a}`);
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
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    parsed[k] = v;
  }
  return parsed;
}

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

async function writePrivateFile(filePath, content, mode = 0o600) {
  await writeFile(filePath, content, { encoding: 'utf8', mode });
  await chmod(filePath, mode);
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
    <string>${xmlEscape(home)}</string>
    <key>MDN_PERSONAL_HOME</key>
    <string>${xmlEscape(homeDir)}</string>
    <key>PATH</key>
    <string>${xmlEscape(pathEnv)}</string>
  </dict>
</dict>
</plist>
`;
}

function buildPersonalRunnerScript({ nodeBin, homeDir, publicUrl, scriptRelPath, defaultArgs = [] }) {
  const nodeDir = dirname(nodeBin);
  const home = homedir();
  const defLine = defaultArgs.map(a => JSON.stringify(a)).join(' ');
  return `#!/usr/bin/env bash
set -euo pipefail

export HOME="\${HOME:-${home}}"
export MDN_PERSONAL_HOME="\${MDN_PERSONAL_HOME:-${homeDir}}"
export PERSONAL_GATEWAY_URL="\${PERSONAL_GATEWAY_URL:-${publicUrl}}"
export MDN_COMPANY_HOME="\${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
${scriptRelPath === 'sync/sync-personal-life.mjs' ? 'export MDN_WECHAT_SHARED_ONLY=1\n' : ''}export MDN_GATEWAY_URL="\${MDN_GATEWAY_URL:-http://127.0.0.1:4780}"
export GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND=file
export LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1
export LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1

EXTRA_PATHS=(
  "${nodeDir}"
  "$HOME/.local/bin"
  "$HOME/.nvm/versions/node/v24.11.1/bin"
  "/opt/homebrew/bin"
  "/usr/local/bin"
  "$HOME/.hermes/node/bin"
)
for p in "\${EXTRA_PATHS[@]}"; do
  if [[ -d "$p" && ":\${PATH:-}:" != *":$p:"* ]]; then
    PATH="$p:\${PATH:-}"
  fi
done
export PATH

NODE_BIN="${nodeBin}"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

if [[ $# -eq 0 ]]; then
  exec "$NODE_BIN" "$MDN_PERSONAL_HOME/runtime/${scriptRelPath}" ${defLine}
else
  exec "$NODE_BIN" "$MDN_PERSONAL_HOME/runtime/${scriptRelPath}" "$@"
fi
`;
}

export function buildScheduledLaunchdPlist({ label, runnerPath, args, intervals, startIntervalSeconds, homeDir, logsDir, logFile, nodeBin }) {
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
  const progArgsXml = [runnerPath, ...args]
    .map(a => `    <string>${xmlEscape(a)}</string>`)
    .join('\n');
  let scheduleXml = '';
  if (typeof startIntervalSeconds === 'number') {
    scheduleXml = `  <key>StartInterval</key>\n  <integer>${startIntervalSeconds}</integer>`;
  } else if (Array.isArray(intervals) && intervals.length > 0) {
    const dicts = intervals.map(slot => {
      const parts = [];
      if (slot.weekday !== undefined) parts.push(`      <key>Weekday</key>\n      <integer>${slot.weekday}</integer>`);
      parts.push(`      <key>Hour</key>\n      <integer>${slot.hour}</integer>`);
      parts.push(`      <key>Minute</key>\n      <integer>${slot.minute}</integer>`);
      return `    <dict>\n${parts.join('\n')}\n    </dict>`;
    }).join('\n');
    scheduleXml = `  <key>StartCalendarInterval</key>\n  <array>\n${dicts}\n  </array>`;
  }
  const logPath = join(logsDir, logFile);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
${progArgsXml}
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(homeDir)}</string>
  <key>RunAtLoad</key>
  <false/>
  <key>KeepAlive</key>
  <false/>
${scheduleXml}
  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xmlEscape(home)}</string>
    <key>MDN_PERSONAL_HOME</key>
    <string>${xmlEscape(homeDir)}</string>
    <key>PERSONAL_GATEWAY_URL</key>
    <string>${xmlEscape(PUBLIC_URL)}</string>
    <key>PATH</key>
    <string>${xmlEscape(pathEnv)}</string>
  </dict>
</dict>
</plist>
`;
}

async function waitForHealth(url, expectedDigest) {
  const deadline = Date.now() + 60_000;
  let lastErr = 'not reachable';
  for (;;) {
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) });
      if (res.status === 200) {
        const data = await res.json();
        if (data.status === 'ok' && data.definitionDigest === expectedDigest) return data;
        lastErr = JSON.stringify(data);
      } else {
        lastErr = `HTTP ${res.status}`;
      }
    } catch (e) {
      lastErr = e.message;
    }
    if (Date.now() >= deadline) throw new Error(`等待 PersonalLife Gateway (${url}/health) 就绪超时: ${lastErr}`);
    await delay(300);
  }
}

async function provisionPersonalAutomate(publicUrl, operatorToken) {
  const call = async (path, body) => {
    const res = await fetch(publicUrl + path, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${operatorToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    assert.equal(res.status, 200, `${path} failed (${res.status}): ${text}`);
    return data;
  };

  // 日程绑定冲突必须中止安装。其他自动化保留已有的告警交接。
  const eventClock = await prepareEventClock(call);
  try {
    return { eventClock, ...await provisionOtherAutomate(call) };
  } catch (error) {
    return { eventClock, warning: error instanceof Error ? error.message : String(error) };
  }
}

async function provisionOtherAutomate(call) {
  const ensureWorkflow = async ({ name, description, targetType, steps }) => {
    const existingWfs = await call('/ontology/services/workflows', {});
    let wf = (existingWfs.items ?? []).find(w => w.name === name);
    if (!wf) {
      wf = await call('/ontology/services/save_workflow', {
        revision: 0,
        name,
        description,
        steps,
      });
    }
    const pubList = await call('/ontology/services/published_workflows', {});
    let published = (pubList.items ?? []).find(
      w => w.id === wf.id && w.revision === wf.revision && w.targetType === targetType,
    );
    if (!published) {
      await call('/ontology/services/publish_workflow', {
        id: wf.id,
        revision: wf.revision,
        targetType,
      });
      published = { id: wf.id, revision: wf.revision, targetType };
    }
    return published;
  };

  const ensureRule = async ({ name, spec }) => {
    const rulesRes = await call('/ontology/services/rules', {});
    let rule = (rulesRes.items ?? []).find(r => r.name === name);
    if (!rule) {
      rule = await call('/ontology/services/save_rule', {
        revision: 0,
        name,
        enabled: true,
        ...spec,
      });
    }
    return rule;
  };

  // Rule 1: ExternalSyncRecord entering 'approved' -> ExecuteApprovedExternalSyncWorkflow
  const syncWf = await ensureWorkflow({
    name: 'ExecuteApprovedExternalSyncWorkflow',
    description: '当个人 Tier 2 外部动作单获批（approved）时自动调用 ExecuteApprovedExternalSync 入盒执行 Effect',
    targetType: 'ExternalSyncRecord',
    steps: [
      {
        name: 'ExecuteApprovedExternalSyncStep',
        action: 'ExecuteApprovedExternalSync',
        input: {
          syncRecord: { object: true },
          expectedRevision: { property: '$revision' },
        },
      },
    ],
  });
  const approvedSyncRule = await ensureRule({
    name: 'ApprovedExternalSyncRule',
    spec: {
      process: {
        type: 'ExternalSyncRecordStatusLog',
        to: 'approved',
      },
      workflow: syncWf.id,
    },
  });

  // Rule 2: Retracted Evidence -> ReportRetractedEvidenceImpactWorkflow (alerts on active dependent records)
  const retractWf = await ensureWorkflow({
    name: 'ReportRetractedEvidenceImpactWorkflow',
    description: '当 Evidence 被撤回（retracted）时自动检查并提醒受影响的活跃关系/偏好/决定/承诺/活动',
    targetType: 'Evidence',
    steps: [
      {
        name: 'ReportRetractedEvidenceImpactStep',
        action: 'ReportRetractedEvidenceImpact',
        input: {
          evidence: { object: true },
        },
      },
    ],
  });
  const retractedEvidenceRule = await ensureRule({
    name: 'RetractedEvidenceImpactRule',
    spec: {
      query: {
        type: 'Evidence',
        where: { status: 'retracted' },
      },
      workflow: retractWf.id,
    },
  });

  // Rule 3: Commitment active dwell (48h) -> native Machinery notification
  const commitmentDwellRule = await ensureRule({
    name: 'CommitmentActiveDwellNotifyRule',
    spec: {
      process: {
        type: 'CommitmentStatusLog',
        to: 'active',
        dwellSeconds: 172800,
      },
      notify: {
        message: '存在持续超过 48 小时仍处于 active 状态的双向承诺，请核查履约进度或跟进对方',
      },
    },
  });

  // Rule 4: Tier 2 ExternalSyncRecord pending_approval dwell (1h) -> native Machinery notification
  const approvalDwellRule = await ensureRule({
    name: 'PendingApprovalDwellNotifyRule',
    spec: {
      process: {
        type: 'ExternalSyncRecordStatusLog',
        to: 'pending_approval',
        dwellSeconds: 3600,
      },
      notify: {
        message: '有 Tier 2 涉他外部动作单待审批超过 1 小时，请前往审批或驳回',
      },
    },
  });

  // Rule 5: Proposed Event dwell (24h) -> native Machinery notification
  const proposedEventDwellRule = await ensureRule({
    name: 'ProposedEventDwellNotifyRule',
    spec: {
      process: {
        type: 'EventStatusLog',
        to: 'proposed',
        dwellSeconds: 86400,
      },
      notify: {
        message: '有待确认（proposed）的活动安排停留超过 24 小时，请确认时间与地点',
      },
    },
  });

  // Rule 6: Subscription payment_failed dwell (24h) -> native Machinery notification
  const subPayFailDwellRule = await ensureRule({
    name: 'SubscriptionPaymentFailedDwellRule',
    spec: {
      process: {
        type: 'SubscriptionStatusLog',
        to: 'payment_failed',
        dwellSeconds: 86400,
      },
      notify: {
        message: '存在扣费失败（payment_failed）超过 24 小时的个人订阅，请检查支付卡或手动续费',
      },
    },
  });

  // Rule 7: Subscription cancel_pending dwell (72h) -> native Machinery notification
  const subCancelDwellRule = await ensureRule({
    name: 'SubscriptionCancelPendingDwellRule',
    spec: {
      process: {
        type: 'SubscriptionStatusLog',
        to: 'cancel_pending',
        dwellSeconds: 259200,
      },
      notify: {
        message: '有待取消（cancel_pending）订阅停留超过 72 小时，请及时完成退订避免下期扣费',
      },
    },
  });

  // Rule 9: Stale todo Task dwell (14d) -> native Machinery backlog decay notification
  const staleTaskReviewRule = await ensureRule({
    name: 'TaskTodoStaleReviewNotifyRule',
    spec: {
      process: {
        type: 'TaskStatusLog',
        to: 'todo',
        dwellSeconds: 1209600,
      },
      notify: {
        message: '存在停留在 todo 超过 14 天的待办任务，请复核是继续推进、设定期限，还是使用 DropTask / BatchArchiveTasks 归档清理',
      },
    },
  });

  // Disable leftover one-off test rule if present
  const allRules = (await call('/ontology/services/rules', {})).items ?? [];
  const legacyTestRule = allRules.find(r => r.name === 'PersonalFeishuCompletionAcceptance20261204');
  if (legacyTestRule && legacyTestRule.enabled) {
    await call('/ontology/services/save_rule', {
      id: legacyTestRule.id,
      revision: legacyTestRule.revision,
      name: legacyTestRule.name,
      workflow: legacyTestRule.workflow,
      query: legacyTestRule.query,
      enabled: false,
    });
  }

  return {
    workflowId: syncWf.id,
    ruleId: approvedSyncRule.id,
    ruleName: approvedSyncRule.name,
    rules: [
      { name: approvedSyncRule.name, id: approvedSyncRule.id, workflowId: syncWf.id },
      { name: retractedEvidenceRule.name, id: retractedEvidenceRule.id, workflowId: retractWf.id },
      { name: commitmentDwellRule.name, id: commitmentDwellRule.id, mode: 'notify' },
      { name: approvalDwellRule.name, id: approvalDwellRule.id, mode: 'notify' },
      { name: proposedEventDwellRule.name, id: proposedEventDwellRule.id, mode: 'notify' },
      { name: subPayFailDwellRule.name, id: subPayFailDwellRule.id, mode: 'notify' },
      { name: subCancelDwellRule.name, id: subCancelDwellRule.id, mode: 'notify' },
      { name: staleTaskReviewRule.name, id: staleTaskReviewRule.id, mode: 'notify' },
    ],
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const installDir = join(opts.homeDir, 'installation');
  const runtimeDir = join(opts.homeDir, 'runtime');
  const logsDir = join(opts.homeDir, 'logs');
  const stateDir = join(opts.homeDir, 'state');
  const mcpClientsDir = join(opts.homeDir, 'mcp-clients');

  for (const dir of [opts.homeDir, installDir, runtimeDir, logsDir, stateDir, mcpClientsDir]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
  }

  const envFile = join(opts.homeDir, 'env');
  const tokensFile = join(opts.homeDir, 'tokens.json');
  const existingEnv = existsSync(envFile) ? parseEnvFile(readFileSync(envFile, 'utf8')) : {};
  const companyEnv = existsSync(join(COMPANY_HOME_DIR, 'env'))
    ? parseEnvFile(readFileSync(join(COMPANY_HOME_DIR, 'env'), 'utf8'))
    : {};

  const databaseUrl = opts.databaseUrl || existingEnv.DATABASE_URL || companyEnv.DATABASE_URL;
  assert(databaseUrl, '缺少 DATABASE_URL（请先部署 ~/.mdn-company 或通过 --database-url 指定 PostgreSQL 17 连接串）');

  const existingTokensDoc = existsSync(tokensFile)
    ? JSON.parse(readFileSync(tokensFile, 'utf8'))
    : { tokens: {} };
  const prevTokens = existingTokensDoc.tokens ?? {};

  const roleSpecs = {
    operator: {
      owner: PERSONAL_OWNER,
      clientId: 'personal-operator',
      scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'],
    },
    'operator-reviewer': {
      owner: PERSONAL_REVIEWER_OWNER,
      clientId: 'personal-reviewer',
      scopes: ['ontology:read', 'ontology:write'],
    },
    'schedule-sync': {
      owner: PERSONAL_OWNER,
      clientId: 'personal-schedule-sync',
      scopes: ['ontology:read', 'ontology:write'],
    },
  };

  const tokens = {};
  for (const [alias, spec] of Object.entries(roleSpecs)) {
    const prev = prevTokens[alias];
    const tokenValue =
      typeof prev?.token === 'string' && prev.token.length >= 32
        ? prev.token
        : `pers_${alias.replaceAll('-', '_')}_${randomBytes(32).toString('hex')}`;
    tokens[alias] = {
      token: tokenValue,
      owner: spec.owner,
      clientId: spec.clientId,
      scopes: spec.scopes,
    };
  }

  const sessionEnv = workbenchEnv('PersonalLife', existingEnv, {
    homeDir: opts.homeDir, envFile, tokensFile, previous: prevTokens.operator, operator: tokens.operator,
  });
  await writePrivateFile(
    tokensFile,
    JSON.stringify(
      {
        schemaVersion: '1.0.0',
        ontology: 'PersonalLife',
        gatewayUrl: PUBLIC_URL,
        mcpUrl: `${PUBLIC_URL}/mcp`,
        owner: PERSONAL_OWNER,
        reviewerOwner: PERSONAL_REVIEWER_OWNER,
        tokens,
      },
      null,
      2,
    ) + '\n',
    0o600,
  );

  for (const [alias, rec] of Object.entries(tokens)) {
    await writePrivateFile(
      join(mcpClientsDir, `${alias}.json`),
      JSON.stringify(
        {
          mcpServers: {
            'personal-life': {
              transport: 'streamable-http',
              url: `${PUBLIC_URL}/mcp`,
              headers: { Authorization: `Bearer ${rec.token}` },
            },
          },
        },
        null,
        2,
      ) + '\n',
      0o600,
    );
  }

  const manifestPath = join(installDir, 'installation.json');
  const envContent = [
    '# PersonalLife 0.1.0 physically isolated personal Foundry runtime (chmod 600)',
    `MDN_PERSONAL_HOME=${opts.homeDir}`,
    `MDN_FOUNDRY_ENGINE_DIR=${opts.engineDir}`,
    `EIGOS_SOLUTION_MANIFEST=${manifestPath}`,
    `MDN_PERSONAL_TOKENS_FILE=${tokensFile}`,
    `DATABASE_URL=${databaseUrl}`,
    `EIGOS_PG_SCHEMA=${opts.schema}`,
    `HOST=${GATEWAY_HOST}`,
    `PORT=${GATEWAY_PORT}`,
    `PUBLIC_URL=${PUBLIC_URL}`,
    `PERSONAL_PUBLIC_URL=${PUBLIC_URL}`,
    `EIGOS_AUTH_MODE=development`,
    `EIGOS_DEV_TOKEN=${tokens.operator.token}`,
    ...sessionEnv,
    '',
  ].join('\n');
  await writePrivateFile(envFile, envContent, 0o600);

  // Package PersonalLife 0.1.0
  const packaged = execFileSync(
    process.execPath,
    [join(personalFoundryDir, 'package-installation.mjs'), opts.engineDir, installDir],
    { encoding: 'utf8' },
  ).trim();
  assert.equal(resolve(packaged), resolve(manifestPath));

  const runtimeHostDst = join(runtimeDir, 'resident-host.mjs');
  await copyFile(join(scriptDir, 'resident-host.mjs'), runtimeHostDst);
  await chmod(runtimeHostDst, 0o644);
  for (const helper of [
    'process-diagnostics.mjs',
    'activate-personal-pipelines.mjs',
    'activate-semantic-indexes.mjs',
    'provision-personal-capabilities.mjs',
    'personal-security.mjs',
    'apply-personal-security.mjs',
  ]) {
    const src = join(scriptDir, helper);
    if (existsSync(src)) {
      const dst = join(runtimeDir, helper);
      await copyFile(src, dst);
      await chmod(dst, helper === 'process-diagnostics.mjs' || helper === 'personal-security.mjs' ? 0o644 : 0o755);
    }
  }

  const runtimeSyncDir = join(runtimeDir, 'sync');
  await mkdir(runtimeSyncDir, { recursive: true, mode: 0o700 });
  await copyFile(join(personalFoundryDir, 'sync', 'boundary-filter.mjs'), join(runtimeSyncDir, 'boundary-filter.mjs'));
  await copyFile(join(personalFoundryDir, 'sync', 'personal-pipeline-ingest.mjs'), join(runtimeSyncDir, 'personal-pipeline-ingest.mjs'));
  await copyFile(join(personalFoundryDir, 'sync', 'wechat-fts-fallback.mjs'), join(runtimeSyncDir, 'wechat-fts-fallback.mjs'));
  for (const name of ['wechat-window.mjs', 'wechat-action-review.mjs']) {
    await copyFile(join(personalFoundryDir, 'sync', name), join(runtimeSyncDir, name));
    await chmod(join(runtimeSyncDir, name), 0o644);
  }
  await copyFile(join(personalFoundryDir, 'sync', 'sync-personal-life.mjs'), join(runtimeSyncDir, 'sync-personal-life.mjs'));
  await copyFile(join(personalFoundryDir, 'sync', 'event-clock.mjs'), join(runtimeSyncDir, 'event-clock.mjs'));
  await copyFile(join(personalFoundryDir, 'sync', 'event-source-identity.mjs'), join(runtimeSyncDir, 'event-source-identity.mjs'));
  await copyFile(join(personalFoundryDir, 'sync', 'variflight-client.mjs'), join(runtimeSyncDir, 'variflight-client.mjs'));
  await copyFile(join(personalFoundryDir, 'sync', 'verify-flight-arrivals.mjs'), join(runtimeSyncDir, 'verify-flight-arrivals.mjs'));
  await copyFile(join(personalFoundryDir, 'sync', 'run-life-automation.mjs'), join(runtimeSyncDir, 'run-life-automation.mjs'));
  await copyFile(join(personalFoundryDir, 'sync', 'collector-receipt.mjs'), join(runtimeSyncDir, 'collector-receipt.mjs'));
  await copyFile(join(personalFoundryDir, 'sync', 'verify-billing-input.mjs'), join(runtimeSyncDir, 'verify-billing-input.mjs'));
  await chmod(join(runtimeSyncDir, 'collector-receipt.mjs'), 0o600);
  await chmod(join(runtimeSyncDir, 'boundary-filter.mjs'), 0o644);
  await chmod(join(runtimeSyncDir, 'personal-pipeline-ingest.mjs'), 0o644);
  await chmod(join(runtimeSyncDir, 'wechat-fts-fallback.mjs'), 0o644);
  await chmod(join(runtimeSyncDir, 'event-clock.mjs'), 0o644);
  await chmod(join(runtimeSyncDir, 'event-source-identity.mjs'), 0o644);
  await chmod(join(runtimeSyncDir, 'variflight-client.mjs'), 0o644);
  await chmod(join(runtimeSyncDir, 'verify-flight-arrivals.mjs'), 0o644);
  await chmod(join(runtimeSyncDir, 'verify-billing-input.mjs'), 0o644);
  await chmod(join(runtimeSyncDir, 'sync-personal-life.mjs'), 0o755);
  await chmod(join(runtimeSyncDir, 'run-life-automation.mjs'), 0o755);

  const lifeSyncRunnerPath = join(runtimeDir, 'run-personal-life-sync.sh');
  const lifeAutoRunnerPath = join(runtimeDir, 'run-life-automation.sh');
  await writePrivateFile(
    lifeSyncRunnerPath,
    buildPersonalRunnerScript({
      nodeBin: process.execPath,
      homeDir: opts.homeDir,
      publicUrl: PUBLIC_URL,
      scriptRelPath: 'sync/sync-personal-life.mjs',
      defaultArgs: ['--apply', '--days', '7'],
    }),
    0o700,
  );
  await writePrivateFile(
    lifeAutoRunnerPath,
    buildPersonalRunnerScript({
      nodeBin: process.execPath,
      homeDir: opts.homeDir,
      publicUrl: PUBLIC_URL,
      scriptRelPath: 'sync/run-life-automation.mjs',
      defaultArgs: [],
    }),
    0o700,
  );

  // Initialize isolated PG schema personal_v010 & publish PersonalLife 0.1.0
  process.env.DATABASE_URL = databaseUrl;
  process.env.EIGOS_PG_SCHEMA = opts.schema;
  const fromEngine = rel => import(pathToFileURL(resolve(opts.engineDir, rel)).href);
  const [
    { loadInstallation },
    { openInstallation },
    { Access, businessGrants, resource, setGrants },
    { setConflictPolicy },
  ] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/open-installation.js'),
    fromEngine('packages/runtime/access.js'),
    fromEngine('packages/runtime/edit-history.js'),
  ]);

  const installation = await loadInstallation(manifestPath);
  const { model } = installation;
  const ontologyId = model.document.id;
  assert.equal(ontologyId, 'PersonalLife');

  const { db, metadata } = openInstallation(installation);
  let activeRelease;
  let publishStatus = 'published_new';
  try {
    await db.initialize();
    const publisher = { owner: 'personal-deployment', scopes: [] };
    await setGrants(db, publisher.owner, [{ resource: ontologyId, permission: 'manage_definition' }]);
    const capabilities = installation.assemble(db);

    let existingActive = null;
    try { existingActive = await metadata.active(); } catch { existingActive = null; }
    if (existingActive && existingActive.digest === model.digest && existingActive.runtimeId === db.runtimeId) {
      metadata.checkBindings(existingActive, capabilities);
      activeRelease = existingActive.release;
      publishStatus = 'reused_active';
    } else {
      const published = await metadata.publish(model.document, capabilities, await Access.load(db, publisher));
      activeRelease = published.release;
      if (existingActive) publishStatus = 'upgraded_release';
    }

    await setGrants(db, PERSONAL_OWNER, [
      ...businessGrants(model),
      ...personalPropertySecurityGrants(ontologyId),
      ...model.resolvedDocument.dataSources.map(ds => ({
        resource: resource(ontologyId, 'datasource', ds.apiName),
        permission: 'ingest_source',
      })),
      { resource: ontologyId, permission: 'edit_definition' },
      { resource: ontologyId, permission: 'manage_definition' },
    ]);

    await setGrants(db, PERSONAL_REVIEWER_OWNER, [
      { resource: ontologyId, permission: 'view_definition' },
      ...model.resolvedDocument.objectTypes.map(t => ({
        resource: resource(ontologyId, 'object', t.apiName),
        permission: 'view_objects',
      })),
      ...personalPropertySecurityGrants(ontologyId),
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
        'ApproveExternalSync',
        'RejectExternalSync',
      ]
        .filter(name => model.actions.has(name))
        .map(name => ({
          resource: resource(ontologyId, 'action', name),
          permission: 'apply_action',
        })),
    ]);

    await configurePersonalNativeSecurity(db, ontologyId, {
      memberships: defaultPersonalMemberships({
        owner: PERSONAL_OWNER,
        reviewerOwner: PERSONAL_REVIEWER_OWNER,
      }),
    });
    const activeModel = await metadata.active();
    await applyPersonalEditPolicies(db, await Access.load(db, publisher), activeModel, setConflictPolicy);
  } finally {
    await db.close();
  }

  // Install & load 3 PersonalLife LaunchAgents (gateway, worker, indexer)
  const plistPaths = {};
  let health = null;
  let automate = null;
  if (!opts.skipLaunchd) {
    const launchAgentsDir = join(homedir(), 'Library', 'LaunchAgents');
    await mkdir(launchAgentsDir, { recursive: true });
    const uid = process.getuid();

    for (const [role, label] of Object.entries(LAUNCHD_LABELS)) {
      const plistPath = join(launchAgentsDir, `${label}.plist`);
      const xml = buildLaunchdPlist({
        label,
        nodeBin: process.execPath,
        hostScript: runtimeHostDst,
        role,
        homeDir: opts.homeDir,
        logsDir,
      });
      await writePrivateFile(plistPath, xml, 0o600);
      plistPaths[role] = plistPath;
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}/${label}`], { stdio: 'ignore' });
      } catch {
        // ignore
      }
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        try {
          execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'inherit' });
          break;
        } catch (err) {
          if (attempt === 5) throw err;
          await delay(400 * attempt);
        }
      }
    }

    health = await waitForHealth(PUBLIC_URL, model.digest);
    automate = await provisionPersonalAutomate(PUBLIC_URL, tokens.operator.token);

    // 影音任务由 Hermes 独立调度，重装 PersonalLife 时先退役旧影音 LaunchAgent，再只注册生活任务。
    await retirePersonalScheduledJobs({ launchAgentsDir, uid });
    for (const job of PERSONAL_SCHEDULED_JOBS) {
      const plistPath = join(launchAgentsDir, `${job.label}.plist`);
      const runnerPath = job.runner === 'life-sync' ? lifeSyncRunnerPath : lifeAutoRunnerPath;
      const xml = buildScheduledLaunchdPlist({
        label: job.label,
        runnerPath,
        args: job.args,
        intervals: job.intervals,
        startIntervalSeconds: job.startIntervalSeconds,
        homeDir: opts.homeDir,
        logsDir,
        logFile: job.logFile,
        nodeBin: process.execPath,
      });
      await writePrivateFile(plistPath, xml, 0o600);
      plistPaths[job.key] = plistPath;
      try {
        execFileSync('launchctl', ['bootout', `gui/${uid}/${job.label}`], { stdio: 'ignore' });
      } catch {
        // ignore
      }
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        try {
          execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'inherit' });
          break;
        } catch (err) {
          if (attempt === 5) throw err;
          await delay(400 * attempt);
        }
      }
    }
  }

  const receipt = {
    status: 'ok',
    installedAt: new Date().toISOString(),
    ontology: {
      id: ontologyId,
      version: model.document.version,
      definitionDigest: model.digest,
      activeRelease,
      publishStatus,
    },
    isolation: {
      pgSchema: opts.schema,
      port: GATEWAY_PORT,
      homeDir: opts.homeDir,
      owner: PERSONAL_OWNER,
      reviewerOwner: PERSONAL_REVIEWER_OWNER,
      physicallyIsolatedFromMdnCompany: true,
    },
    gateway: { url: PUBLIC_URL, health },
    automate,
    plists: plistPaths,
  };
  await writePrivateFile(join(stateDir, 'setup-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', 0o600);
  console.log(JSON.stringify(receipt, null, 2));
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  });
}
