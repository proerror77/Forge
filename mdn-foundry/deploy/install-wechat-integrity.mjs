#!/usr/bin/env node
// 默认预演。--apply --stage-only 安装文件，--apply 同时启用独立定时任务。
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const label = 'com.mandonothing.mdn-company.wechat-integrity';
const modules = ['backfill', 'archive', 'health-receipt', 'integrity-evidence', 'integrity-audit', 'reconcile', 'integrity']
  .map(name => 'wechat-' + name + '.mjs');
const dependencies = ['foundry-pipeline-trigger', 'sync-crm-state', 'collect-comm-intake'];
const xml = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function replaceFile(path, data, mode) {
  const tmp = path + '.' + randomUUID();
  try {
    writeFileSync(tmp, data, { flag: 'wx', mode });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function installIntegrity({
  args = [], home = homedir(), source = resolve(dirname(fileURLToPath(import.meta.url)), '../sync'),
  owner = process.env.MDN_SELF_FEISHU_USER_ID?.trim(), execute = execFileSync,
} = {}) {
  const { values } = parseArgs({ args, options: {
    apply: { type: 'boolean' }, 'stage-only': { type: 'boolean' }, 'dry-run': { type: 'boolean' },
  } });
  if (values.apply && values['dry-run']) throw new Error('--apply 与 --dry-run 不可同时使用');
  const base = join(home, '.mdn-company');
  const runtime = join(base, 'runtime/sync');
  const plist = join(home, 'Library/LaunchAgents', label + '.plist');
  const log = join(base, 'logs/wechat-integrity.log');
  const plan = { label, plist, runtime, modules, mode: !values.apply ? 'preview' :
    values['stage-only'] ? 'stage' : 'activate' };
  if (!values.apply) return plan;

  if (!owner || !/^ou_[a-zA-Z0-9_-]+$/.test(owner)) throw new Error('本人飞书 ID 格式错误');
  const env = {
    HOME: home, MDN_COMPANY_HOME: base,
    PATH: [join(home, '.local/bin'), join(home, '.hermes/node/bin'),
      '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    ...(owner ? { MDN_SELF_FEISHU_USER_ID: owner } : {}),
  };
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>${xml(process.execPath)}</string>
    <string>${xml(join(runtime, 'wechat-integrity.mjs'))}</string>
    <string>--apply</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    ${Object.entries(env).map(([k, v]) => '<key>' + k + '</key><string>' + xml(v) + '</string>').join('\n    ')}
  </dict>
  <key>WorkingDirectory</key><string>${xml(base)}</string>
  <key>ProcessType</key><string>Background</string>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>600</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>\n`;
  // 在改写任何文件前，先确认运行环境和本次交付完整。
  for (const name of dependencies) {
    if (!lstatSync(join(runtime, name + '.mjs')).isFile()) throw new Error('缺少运行依赖 ' + name);
  }
  const files = modules.map(name => [name, readFileSync(join(source, name))]);
  execute('/usr/bin/plutil', ['-lint', '-'], { input: body, stdio: 'pipe' });
  for (const sub of ['state/wechat-integrity', 'backfill-input', 'logs']) {
    const path = join(base, sub);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    if (!lstatSync(path).isDirectory()) throw new Error('目录类型不符 ' + sub);
    if (sub !== 'logs') chmodSync(path, 0o700);
  }
  mkdirSync(dirname(plist), { recursive: true, mode: 0o700 });
  for (const [name, data] of files) replaceFile(join(runtime, name), data, 0o700);
  replaceFile(plist, body, 0o600);
  if (values['stage-only']) return plan;

  const domain = 'gui/' + process.getuid();
  const service = domain + '/' + label;
  const launch = (...argv) => execute('/bin/launchctl', argv, { stdio: 'pipe', encoding: 'utf8' });
  let status;
  try {
    status = launch('print', service);
  } catch (error) {
    if (error.status !== 113 && !String(error.stderr).includes('Could not find service')) throw error;
  }
  if (status !== undefined) {
    if (/\bstate = running\b/.test(status)) throw new Error('当前检查仍在运行，请结束后再加载');
    launch('bootout', service);
  }
  launch('bootstrap', domain, plist);
  launch('print', service);
  return plan;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(installIntegrity({ args: process.argv.slice(2) })));
}
