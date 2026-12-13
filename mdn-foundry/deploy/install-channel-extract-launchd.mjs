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
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

const RUNTIME_SYNC_FILES = Object.freeze([
  { name: 'extract-pipeline-inputs.mjs', mode: 0o600 },
  { name: 'collect-comm-intake.mjs', mode: 0o700 },
  { name: 'wechat-fts-fallback.mjs', mode: 0o644 },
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

function readExistingPlistEnv(plistPath) {
  const found = {};
  if (!plistPath || !existsSync(plistPath)) return found;
  try {
    const xml = readFileSync(plistPath, 'utf8');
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

  const optionalEntries = [
    ['MDN_FEISHU_HERMES_DM_CHAT_ID', feishuHermesDmChatId],
    ['MDN_OWN_FEISHU_CALENDAR_ID', ownFeishuCalendarId],
    ['MDN_SELF_FEISHU_USER_ID', selfFeishuUserId],
  ]
    .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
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

  mkdirSync(runtimeSyncDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });
  mkdirSync(dirname(plistPath), { recursive: true });
  copyFileSync(RUNNER_SRC, runnerDst);
  chmodSync(runnerDst, 0o700);
  for (const f of RUNTIME_SYNC_FILES) {
    const src = join(SYNC_DIR, f.name);
    const dst = join(runtimeSyncDir, f.name);
    if (existsSync(src)) {
      copyFileSync(src, dst);
      chmodSync(dst, f.mode);
    }
  }
  writeFileSync(plistPath, plistXml, { encoding: 'utf8', mode: 0o644 });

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
