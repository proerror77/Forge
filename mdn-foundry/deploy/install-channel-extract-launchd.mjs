#!/usr/bin/env node
/**
 * Render and (optionally) install the `com.mandonothing.mdn-company.channel-extract`
 * LaunchAgent + runtime extractor scripts into `~/.mdn-company/runtime/` and
 * `~/Library/LaunchAgents/`.
 *
 * Defaults to `--dry-run` unless `--apply` is explicitly passed so CI / verification
 * never mutates live `~/Library/LaunchAgents/` or `~/.mdn-company/`.
 *
 * Restores all 4 channels by default (`wechat,feishu_im,feishu_mail,gmail`) so MDNCompany
 * consumes WeChat alongside Feishu IM, Feishu Mail, and Gmail via Foundry native D1 pipelines
 * and refreshes `unified-channel-cache.json` cleanly for PersonalLife.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CHANNEL_EXTRACT_LABEL = 'com.mandonothing.mdn-company.channel-extract';
export const DEFAULT_CHANNEL_EXTRACT_CHANNELS = Object.freeze([
  'wechat',
  'feishu_im',
  'feishu_mail',
  'gmail',
]);
export const DEFAULT_START_INTERVAL_SEC = 600;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = join(SCRIPT_DIR, `${CHANNEL_EXTRACT_LABEL}.plist.template`);
const RUNNER_SRC = join(SCRIPT_DIR, 'run-channel-extract.sh');
const SYNC_DIR = resolve(SCRIPT_DIR, '../sync');

const LIB_DIR = join(SCRIPT_DIR, 'lib');

const RUNTIME_LIB_FILES = Object.freeze([
  { name: 'atomic-store.mjs', mode: 0o600 },
  { name: 'contact-routing-vault.mjs', mode: 0o600 },
]);

const RUNTIME_SYNC_FILES = Object.freeze([
  { name: 'comm-archive-suppression.mjs', mode: 0o600 },
  { name: 'collector-receipt.mjs', mode: 0o600 },
  { name: 'foundry-pipeline-trigger.mjs', mode: 0o600 },
  { name: 'extract-pipeline-inputs.mjs', mode: 0o600 },
  { name: 'extract-aux-pipeline-inputs.mjs', mode: 0o600 },
  { name: 'extract-seo-geo-inputs.mjs', mode: 0o600 },
  { name: 'schedule-identity.mjs', mode: 0o644 },
  { name: 'verify-company-input.mjs', mode: 0o600 },
  { name: 'verify-aux-receipts.mjs', mode: 0o600 },
  { name: 'collect-comm-intake.mjs', mode: 0o700 },
  { name: 'crm-approval-watch.mjs', mode: 0o700 },
  { name: 'wechat-fts-fallback.mjs', mode: 0o644 },
  { name: 'wechat-backfill.mjs', mode: 0o700 },
  { name: 'unified-channel-bus.mjs', mode: 0o644 },
  { name: 'organization-names.mjs', mode: 0o644 },
  { name: 'pii-sanitizer.mjs', mode: 0o644 },
  { name: 'personal-intake-action.mjs', mode: 0o600 },
  { name: 'route-dual-intake.mjs', mode: 0o600 },
  { name: 'wechat-itinerary.mjs', mode: 0o600 },
  { name: 'wechat-itinerary-ocr.swift', mode: 0o600 },
]);

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function xmlUnescape(value) {
  return String(value)
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

export function parseChannelList(raw) {
  const list = Array.isArray(raw)
    ? raw.map(v => String(v ?? '').trim()).filter(Boolean)
    : String(raw ?? '')
        .split(',')
        .map(v => v.trim())
        .filter(Boolean);
  if (list.length === 0) {
    throw new Error('channels must list at least one valid channel');
  }
  const deduped = [];
  const seen = new Set();
  for (const ch of list) {
    if (!DEFAULT_CHANNEL_EXTRACT_CHANNELS.includes(ch)) {
      throw new Error(
        `Unknown channel '${ch}' (valid: ${DEFAULT_CHANNEL_EXTRACT_CHANNELS.join(', ')})`,
      );
    }
    if (!seen.has(ch)) {
      seen.add(ch);
      deduped.push(ch);
    }
  }
  return deduped;
}

const MANAGED_ENV_KEYS = Object.freeze(
  new Set([
    'FORGE_SALES_DIR',
    'HOME',
    'MDN_COMPANY_HOME',
    'MDN_FEISHU_HERMES_DM_CHAT_ID',
    'MDN_GATEWAY_URL',
    'MDN_OWN_FEISHU_CALENDAR_ID',
    'MDN_SELF_FEISHU_USER_ID',
    'PATH',
  ]),
);

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function readExistingPlistEnv(plistPath) {
  const found = {};
  if (!plistPath || !existsSync(plistPath)) return found;
  try {
    const rawBuf = readFileSync(plistPath);
    let xml;
    if (rawBuf.length >= 6 && rawBuf.subarray(0, 6).toString('ascii') === 'bplist') {
      xml = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', plistPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } else {
      xml = rawBuf.toString('utf8');
    }
    const envBlockMatch = xml.match(/<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/);
    if (!envBlockMatch) return found;
    const pairRe = /<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/g;
    let m;
    while ((m = pairRe.exec(envBlockMatch[1])) !== null) {
      found[xmlUnescape(m[1].trim())] = xmlUnescape(m[2].trim());
    }
  } catch {
    // Ignore unreadable existing plist
  }
  return found;
}

export function renderChannelExtractPlist({
  home = homedir(),
  mdnCompanyHome = join(home, '.mdn-company'),
  forgeSalesDir = join(home, 'Documents', 'Forge', 'sales'),
  gatewayUrl = 'http://127.0.0.1:4780',
  channels = DEFAULT_CHANNEL_EXTRACT_CHANNELS,
  startIntervalSec = DEFAULT_START_INTERVAL_SEC,
  runnerPath = join(mdnCompanyHome, 'runtime', 'run-channel-extract.sh'),
  logPath = join(mdnCompanyHome, 'logs', 'channel-extract.log'),
  feishuHermesDmChatId = '',
  ownFeishuCalendarId = '',
  selfFeishuUserId = '',
  extraEnv = {},
} = {}) {
  const validChannels = parseChannelList(channels);
  const interval = Number(startIntervalSec);
  if (!Number.isInteger(interval) || interval < 60) {
    throw new Error(`Invalid startIntervalSec: ${startIntervalSec} (expected integer >= 60)`);
  }

  const pathEnv = [
    join(home, '.hermes', 'node', 'bin'),
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ].join(':');

  const optionalManaged = [
    ['MDN_FEISHU_HERMES_DM_CHAT_ID', feishuHermesDmChatId],
    ['MDN_OWN_FEISHU_CALENDAR_ID', ownFeishuCalendarId],
    ['MDN_SELF_FEISHU_USER_ID', selfFeishuUserId],
  ];
  const extraEntries =
    extraEnv && typeof extraEnv === 'object'
      ? Object.entries(extraEnv)
          .filter(([key, val]) => !MANAGED_ENV_KEYS.has(key) && typeof val === 'string' && val.trim().length > 0)
          .sort((a, b) => compareAscii(a[0], b[0]))
      : [];

  const optionalEntries = [...optionalManaged, ...extraEntries]
    .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
    .sort((a, b) => compareAscii(a[0], b[0]))
    .map(
      ([key, val]) =>
        `\t\t<key>${xmlEscape(key)}</key>\n\t\t<string>${xmlEscape(val.trim())}</string>\n`,
    )
    .join('');

  const template = readFileSync(TEMPLATE_PATH, 'utf8');
  return template
    .replaceAll('__FORGE_SALES_DIR__', xmlEscape(forgeSalesDir))
    .replaceAll('__HOME__', xmlEscape(home))
    .replaceAll('__MDN_COMPANY_HOME__', xmlEscape(mdnCompanyHome))
    .replaceAll('__OPTIONAL_ENV_ENTRIES__', optionalEntries)
    .replaceAll('__MDN_GATEWAY_URL__', xmlEscape(gatewayUrl))
    .replaceAll('__PATH__', xmlEscape(pathEnv))
    .replaceAll('__RUNNER_PATH__', xmlEscape(runnerPath))
    .replaceAll('__CHANNELS__', xmlEscape(validChannels.join(',')))
    .replaceAll('__LOG_PATH__', xmlEscape(logPath))
    .replaceAll('__START_INTERVAL__', String(interval));
}

function validatePlistWithPlutil(filePath) {
  try {
    execFileSync('plutil', ['-lint', filePath], { stdio: 'pipe', encoding: 'utf8' });
    return { checked: true, ok: true };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { checked: false, ok: true };
    }
    const detail = String(err?.stderr || err?.stdout || err?.message || err).trim();
    throw new Error(`Rendered plist failed plutil -lint validation: ${detail}`);
  }
}

export function installChannelExtractLaunchd({
  apply = false,
  skipBootstrap = false,
  home = homedir(),
  mdnCompanyHome = process.env.MDN_COMPANY_HOME || join(home, '.mdn-company'),
  forgeSalesDir = process.env.FORGE_SALES_DIR || '',
  gatewayUrl = process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780',
  channels = DEFAULT_CHANNEL_EXTRACT_CHANNELS,
  startIntervalSec = DEFAULT_START_INTERVAL_SEC,
  plistPath = join(home, 'Library', 'LaunchAgents', `${CHANNEL_EXTRACT_LABEL}.plist`),
  feishuHermesDmChatId = process.env.MDN_FEISHU_HERMES_DM_CHAT_ID || '',
  ownFeishuCalendarId = process.env.MDN_OWN_FEISHU_CALENDAR_ID || '',
  selfFeishuUserId = process.env.MDN_SELF_FEISHU_USER_ID || '',
  extraEnv = {},
  preserveExistingEnv = true,
} = {}) {
  const existingEnv = preserveExistingEnv ? readExistingPlistEnv(plistPath) : {};
  const validChannels = parseChannelList(channels);
  const runtimeDir = join(mdnCompanyHome, 'runtime');
  const runtimeSyncDir = join(runtimeDir, 'sync');
  const logsDir = join(mdnCompanyHome, 'logs');
  const runnerDst = join(runtimeDir, 'run-channel-extract.sh');

  const resolvedSalesDir =
    forgeSalesDir || existingEnv.FORGE_SALES_DIR || join(home, 'Documents', 'Forge', 'sales');
  const resolvedHermesDm = feishuHermesDmChatId || existingEnv.MDN_FEISHU_HERMES_DM_CHAT_ID || '';
  const resolvedOwnCal = ownFeishuCalendarId || existingEnv.MDN_OWN_FEISHU_CALENDAR_ID || '';
  const resolvedSelfUser = selfFeishuUserId || existingEnv.MDN_SELF_FEISHU_USER_ID || '';

  const preservedExtraEnv = {};
  for (const [key, val] of Object.entries(existingEnv)) {
    if (!MANAGED_ENV_KEYS.has(key) && typeof val === 'string' && val.trim().length > 0) {
      preservedExtraEnv[key] = val;
    }
  }
  if (extraEnv && typeof extraEnv === 'object') {
    for (const [key, val] of Object.entries(extraEnv)) {
      if (!MANAGED_ENV_KEYS.has(key) && typeof val === 'string' && val.trim().length > 0) {
        preservedExtraEnv[key] = val;
      }
    }
  }

  const plistXml = renderChannelExtractPlist({
    home,
    mdnCompanyHome,
    forgeSalesDir: resolvedSalesDir,
    gatewayUrl,
    channels: validChannels,
    startIntervalSec,
    runnerPath: runnerDst,
    logPath: join(logsDir, 'channel-extract.log'),
    feishuHermesDmChatId: resolvedHermesDm,
    ownFeishuCalendarId: resolvedOwnCal,
    selfFeishuUserId: resolvedSelfUser,
    extraEnv: preservedExtraEnv,
  });

  if (plistXml.includes('/orca/workspaces/') || plistXml.includes('.worktrees')) {
    throw new Error('Refusing to install plist referencing ephemeral worktree path');
  }

  const copiedSyncFiles = RUNTIME_SYNC_FILES.map(f => join(runtimeSyncDir, f.name));

  if (!apply) {
    return {
      mode: 'dry-run',
      label: CHANNEL_EXTRACT_LABEL,
      channels: validChannels,
      runnerDst,
      copiedSyncFiles,
      plistPath,
      plistXml,
    };
  }

  const runtimeLibDir = join(mdnCompanyHome, 'runtime', 'lib');
  mkdirSync(runtimeLibDir, { recursive: true, mode: 0o700 });
  mkdirSync(runtimeSyncDir, { recursive: true, mode: 0o700 });
  mkdirSync(logsDir, { recursive: true });
  mkdirSync(dirname(plistPath), { recursive: true });

  let backupPath = null;
  if (existsSync(plistPath)) {
    const backupDir = join(mdnCompanyHome, 'backups', 'launchd');
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    chmodSync(backupDir, 0o700);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = join(backupDir, `${CHANNEL_EXTRACT_LABEL}.${stamp}.${process.pid}.plist.bak`);
    copyFileSync(plistPath, backupPath);
    chmodSync(backupPath, 0o600);
  }

  copyFileSync(RUNNER_SRC, runnerDst);
  chmodSync(runnerDst, 0o700);
  for (const f of RUNTIME_LIB_FILES) {
    const src = join(LIB_DIR, f.name);
    const dst = join(runtimeLibDir, f.name);
    if (existsSync(src)) {
      copyFileSync(src, dst);
      chmodSync(dst, f.mode);
    }
  }
  for (const f of RUNTIME_SYNC_FILES) {
    const src = join(SYNC_DIR, f.name);
    const dst = join(runtimeSyncDir, f.name);
    if (existsSync(src)) {
      copyFileSync(src, dst);
      chmodSync(dst, f.mode);
    }
  }

  const tmpPlistPath = `${plistPath}.tmp.${process.pid}.${Date.now()}`;
  try {
    writeFileSync(tmpPlistPath, plistXml, { encoding: 'utf8', mode: 0o600 });
    chmodSync(tmpPlistPath, 0o600);
    validatePlistWithPlutil(tmpPlistPath);
    renameSync(tmpPlistPath, plistPath);
    chmodSync(plistPath, 0o600);
  } catch (err) {
    try {
      if (existsSync(tmpPlistPath)) unlinkSync(tmpPlistPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }

  let bootstrapped = false;
  if (!skipBootstrap) {
    const uid = process.getuid();
    try {
      execFileSync('launchctl', ['bootout', `gui/${uid}/${CHANNEL_EXTRACT_LABEL}`], { stdio: 'ignore' });
    } catch {
      // Not previously loaded
    }
    execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'inherit' });
    bootstrapped = true;
  }

  return {
    mode: 'applied',
    label: CHANNEL_EXTRACT_LABEL,
    channels: validChannels,
    runnerDst,
    copiedSyncFiles,
    plistPath,
    backupPath,
    bootstrapped,
  };
}

export function parseCliArgs(argv) {
  let apply = false;
  let skipBootstrap = false;
  let channels = [...DEFAULT_CHANNEL_EXTRACT_CHANNELS];
  let startIntervalSec = DEFAULT_START_INTERVAL_SEC;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') apply = true;
    else if (arg === '--dry-run') apply = false;
    else if (arg === '--skip-bootstrap') skipBootstrap = true;
    else if (arg === '--channels') {
      channels = parseChannelList(argv[++i] ?? '');
    } else if (arg === '--interval') {
      startIntervalSec = Number(argv[++i]);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { apply, skipBootstrap, channels, startIntervalSec };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseCliArgs(process.argv.slice(2));
  const result = installChannelExtractLaunchd(args);
  if (!args.apply) {
    const { plistXml: _xml, ...meta } = result;
    console.log(JSON.stringify({ ...meta, plistBytes: result.plistXml.length }, null, 2));
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}
