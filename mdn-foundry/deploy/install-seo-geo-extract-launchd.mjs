#!/usr/bin/env node
/**
 * Render and (optionally) install the `com.mandonothing.mdn-company.seo-geo-extract`
 * LaunchAgent + runtime extractor scripts into `~/.mdn-company/runtime/` and
 * `~/Library/LaunchAgents/`.
 *
 * Defaults to `--dry-run` unless `--apply` is explicitly passed so Stage 1 / CI never
 * mutates live `~/Library/LaunchAgents/` or `~/.mdn-company/`.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SEO_GEO_EXTRACT_LABEL = 'com.mandonothing.mdn-company.seo-geo-extract';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = join(SCRIPT_DIR, `${SEO_GEO_EXTRACT_LABEL}.plist.template`);
const RUNNER_SRC = join(SCRIPT_DIR, 'run-seo-geo-extract.sh');
const EXTRACTOR_SRC = resolve(SCRIPT_DIR, '../sync/extract-seo-geo-inputs.mjs');
const TRIGGER_HELPER_SRC = resolve(SCRIPT_DIR, '../sync/foundry-pipeline-trigger.mjs');

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function renderSeoGeoExtractPlist({
  home = homedir(),
  mdnCompanyHome = join(home, '.mdn-company'),
  pipelineInputsDir = join(mdnCompanyHome, 'pipeline-inputs'),
  gatewayUrl = 'http://127.0.0.1:4780',
  siteUrl = 'https://www.mandonothing.com/',
  websiteRepoDir = join(home, 'Documents', 'mandonothingpage'),
  runnerPath = join(mdnCompanyHome, 'runtime', 'run-seo-geo-extract.sh'),
  logPath = join(mdnCompanyHome, 'logs', 'seo-geo-extract.log'),
} = {}) {
  const pathEnv = [
    join(home, '.hermes', 'node', 'bin'),
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    join(home, 'google-cloud-sdk', 'bin'),
    '/opt/homebrew/share/google-cloud-sdk/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ].join(':');
  const template = readFileSync(TEMPLATE_PATH, 'utf8');
  return template
    .replaceAll('__HOME__', xmlEscape(home))
    .replaceAll('__MDN_COMPANY_HOME__', xmlEscape(mdnCompanyHome))
    .replaceAll('__MDN_COMPANY_PIPELINE_INPUTS_DIR__', xmlEscape(pipelineInputsDir))
    .replaceAll('__MDN_GATEWAY_URL__', xmlEscape(gatewayUrl))
    .replaceAll('__MDN_SITE_URL__', xmlEscape(siteUrl))
    .replaceAll('__MDN_WEBSITE_REPO_DIR__', xmlEscape(websiteRepoDir))
    .replaceAll('__RUNNER_PATH__', xmlEscape(runnerPath))
    .replaceAll('__LOG_PATH__', xmlEscape(logPath))
    .replaceAll('__PATH__', xmlEscape(pathEnv));
}

export function installSeoGeoExtractLaunchd({
  apply = false,
  skipBootstrap = false,
  home = homedir(),
  mdnCompanyHome = process.env.MDN_COMPANY_HOME || join(home, '.mdn-company'),
  gatewayUrl = process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780',
  siteUrl = process.env.MDN_SITE_URL || 'https://www.mandonothing.com/',
  websiteRepoDir = process.env.MDN_WEBSITE_REPO_DIR || join(home, 'Documents', 'mandonothingpage'),
  plistPath = join(home, 'Library', 'LaunchAgents', `${SEO_GEO_EXTRACT_LABEL}.plist`),
} = {}) {
  const runtimeDir = join(mdnCompanyHome, 'runtime');
  const runtimeSyncDir = join(runtimeDir, 'sync');
  const logsDir = join(mdnCompanyHome, 'logs');
  const runnerDst = join(runtimeDir, 'run-seo-geo-extract.sh');
  const extractorDst = join(runtimeSyncDir, 'extract-seo-geo-inputs.mjs');
  const triggerHelperDst = join(runtimeSyncDir, 'foundry-pipeline-trigger.mjs');
  const plistXml = renderSeoGeoExtractPlist({
    home,
    mdnCompanyHome,
    gatewayUrl,
    siteUrl,
    websiteRepoDir,
    runnerPath: runnerDst,
    logPath: join(logsDir, 'seo-geo-extract.log'),
  });

  if (plistXml.includes('/orca/workspaces/') || plistXml.includes('.worktrees')) {
    throw new Error('Refusing to install plist referencing ephemeral worktree path');
  }

  if (!apply) {
    return {
      mode: 'dry-run',
      label: SEO_GEO_EXTRACT_LABEL,
      runnerDst,
      extractorDst,
      triggerHelperDst,
      plistPath,
      plistXml,
    };
  }

  mkdirSync(runtimeSyncDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });
  mkdirSync(dirname(plistPath), { recursive: true });
  copyFileSync(RUNNER_SRC, runnerDst);
  chmodSync(runnerDst, 0o700);
  copyFileSync(EXTRACTOR_SRC, extractorDst);
  chmodSync(extractorDst, 0o600);
  copyFileSync(TRIGGER_HELPER_SRC, triggerHelperDst);
  chmodSync(triggerHelperDst, 0o600);
  writeFileSync(plistPath, plistXml, { encoding: 'utf8', mode: 0o644 });

  let bootstrapped = false;
  if (!skipBootstrap) {
    const uid = process.getuid();
    try {
      execFileSync('launchctl', ['bootout', `gui/${uid}/${SEO_GEO_EXTRACT_LABEL}`], { stdio: 'ignore' });
    } catch {
      // Not previously loaded
    }
    execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'inherit' });
    bootstrapped = true;
  }

  return {
    mode: 'applied',
    label: SEO_GEO_EXTRACT_LABEL,
    runnerDst,
    extractorDst,
    triggerHelperDst,
    plistPath,
    bootstrapped,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const skipBootstrap = argv.includes('--skip-bootstrap');
  const result = installSeoGeoExtractLaunchd({ apply, skipBootstrap });
  if (!apply) {
    const { plistXml: _xml, ...meta } = result;
    console.log(JSON.stringify({ ...meta, plistBytes: result.plistXml.length }, null, 2));
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}
