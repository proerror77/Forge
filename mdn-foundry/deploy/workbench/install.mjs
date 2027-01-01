import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertResident, bindSessionIngress, loadBinding, sessionHost } from './workbench-sessions.mjs';

// 只从当前域的私有 env 还原。个人域不能继承公司域或启动进程的凭证。
const keys = [
  'URL',
  'TOKEN',
  'DEFAULT_AGENT_ID',
  'DEFAULT_MCP_SERVER_ID',
  'REVIEWER_TOKEN',
  'EVOLVE_TOKEN',
  'EVOLVE_CLIENT_ID',
  'EVOLVE_MCP_SERVER_ID',
].map((name) => 'FOUNDRY_AIFDE_' + name);

export function workbenchEnv(domain, env, resident, site = join(homedir(), '.local/share/mdn-agents-local')) {
  const lines = [];
  for (const key of keys) {
    if (!env[key] || (domain === 'PersonalLife' && key.startsWith('FOUNDRY_AIFDE_EVOLVE_'))) continue;
    if (/[\r\n\0]/.test(env[key])) throw Error('工作台配置必须是单行值');
    lines.push(key + '=' + env[key]);
  }
  if (env.FOUNDRY_AIFDE_URL?.replace(/\/$/, '') === 'http://127.0.0.1:8787') {
    assertResident(domain, resident);
    const { operator, previous } = resident;
    if (
      !previous ||
      !operator ||
      previous.token !== operator.token ||
      previous.owner !== operator.owner ||
      previous.clientId !== operator.clientId
    ) {
      throw Error('工作台原始 operator 缺失或身份有变，请先核验该域的登录配置');
    }
    const bindings = ['MDNCompany', 'PersonalLife'].map((name) => loadBinding(name, { site }));
    sessionHost(
      bindings.find((b) => b.domain === domain),
      operator,
      env,
    );
    bindSessionIngress(
      bindings,
      (a, b) => a === b,
      (key) => keys.some((k) => env[k] === key),
    );
    if (installGateway(site)) {
      console.warn('会话路由已写入磁盘。请在空闲时重载本机 Agents 网关和双域工作台，再以各域身份核验会话列表。');
    }
  }
  return lines;
}

// 入口程序由站点管理。只给兼容版本加上会话路由，其他请求和凭证仍交给原网关。
function installGateway(site) {
  const bin = join(site, 'bin');
  const gateway = join(bin, 'gateway.mjs');
  const helper = join(bin, 'workbench-sessions.mjs');
  const patch = fileURLToPath(new URL('./gateway.patch', import.meta.url));
  const code = readFileSync(new URL('./workbench-sessions.mjs', import.meta.url));
  const privateSource = (file) => {
    const info = lstatSync(file);
    if (!info.isFile() || info.uid !== process.getuid() || info.mode & 0o022)
      throw Error('网关文件归属或权限异常');
    return readFileSync(file);
  };
  const before = privateSource(gateway);
  const old = existsSync(helper) && privateSource(helper);
  // 仅兼容最初在本机部署的同一模块。未知版本必须先审阅差异。
  if (
    old &&
    !old.equals(code) &&
    createHash('sha256').update(old).digest('hex') !==
      'f27a52815f5f80ddd1ee8fca812e58d05fcfb690adc173bde6eb3f4ebdc52aa2'
  ) {
    throw Error('检测到未识别的工作台身份模块，未覆盖');
  }
  const dir = mkdtempSync(join(bin, '.workbench-'));
  try {
    const staged = join(dir, 'gateway.mjs');
    writeFileSync(staged, before, { mode: 0o600 });
    const apply = (...args) => execFileSync('git', ['apply', ...args, patch], { cwd: dir, stdio: 'pipe' });
    try {
      apply('--reverse', '--check');
    } catch {
      if (before.includes('workbench-sessions.mjs')) throw Error('现有工作台路由与安装版本不符');
      apply();
      execFileSync(process.execPath, ['--check', staged], { stdio: 'pipe' });
    }
    if (!privateSource(gateway).equals(before) || (old ? !privateSource(helper).equals(old) : existsSync(helper)))
      throw Error('安装期间网关已变更');
    if (!old || !old.equals(code)) {
      const next = join(dir, 'workbench-sessions.mjs');
      writeFileSync(next, code, { mode: 0o600 });
      renameSync(next, helper);
    }
    const changed = !readFileSync(staged).equals(before);
    if (changed) renameSync(staged, gateway);
    return changed || !old || !old.equals(code);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
