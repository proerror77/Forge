import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { workbenchEnv } from './install.mjs';

const local = 'http://127.0.0.1:8787';
const operator = { owner: 'sample', clientId: 'local-operator', token: 'synthetic-local-operator' };
function resident(domain) {
  const homeDir = join(homedir(), domain === 'MDNCompany' ? '.mdn-company' : '.mdn-personal');
  return { homeDir, tokensFile: join(homeDir, 'tokens.json'), previous: operator, operator };
}
function fixture(t) {
  const site = mkdtempSync(join(tmpdir(), 'workbench-install-'));
  t.after(() => rmSync(site, { recursive: true, force: true }));
  mkdirSync(join(site, 'secrets'));
  mkdirSync(join(site, 'bin'));
  const env = {};
  for (const domain of ['MDNCompany', 'PersonalLife']) {
    const agent = randomUUID(),
      mcp = randomUUID();
    const binding = {
      owner: operator.owner,
      clientId: operator.clientId,
      agent,
      mcp,
      domain,
      subject: 'workbench-' + domain.toLowerCase() + '-operator',
      key: (domain === 'MDNCompany' ? '1' : '2').repeat(64),
    };
    writeFileSync(join(site, 'secrets', 'workbench-' + domain + '.json'), JSON.stringify(binding), {
      mode: 0o600,
    });
    env[domain] = {
      FOUNDRY_AIFDE_URL: local,
      FOUNDRY_AIFDE_DEFAULT_AGENT_ID: agent,
      FOUNDRY_AIFDE_DEFAULT_MCP_SERVER_ID: mcp,
      FOUNDRY_AIFDE_TOKEN: 'ordinary-' + domain,
    };
  }
  const gateway = join(site, 'bin/gateway.mjs');
  const helper = join(site, 'bin/workbench-sessions.mjs');
  // 保留入口前后的代码，以便验证仅加入会话分支。
  writeFileSync(
    gateway,
    `const companyPrincipal=bindCompanyEvolve(readBinding(site),same,
 [bearer,basic,ingress,diagnostic,reviewer,foundryBridge],
 auth=>mondayBudget.accepts(auth)||Boolean(matchWake(auth)));
const publicPaths=new Set(['/healthz','/api/deployment/version']);
const server=http.createServer(async(req,res)=>{
 if(!['127.0.0.1:8787','localhost:8787'].includes(req.headers.host)||!req.url.startsWith('/')||req.url.startsWith('//')) return json(res,403,{error:'Local host required'});
 if(mondayBudget.accepts(req.headers.authorization)){
   mondayBudget.handle(req).then(({status,body})=>json(res,status,body)).catch(()=>res.destroy());
 }
});
`,
    { mode: 0o600 },
  );
  return { site, env, gateway, helper };
}

test('双域重装仅补一次会话路由，保留原入口与密钥，不从另一域补齐配置', (t) => {
  const { site, env, gateway, helper } = fixture(t);
  const first = workbenchEnv(
    'MDNCompany',
    { ...env.MDNCompany, FOUNDRY_AIFDE_EVOLVE_TOKEN: 'company' },
    resident('MDNCompany'),
    site,
  );
  assert.ok(first.includes('FOUNDRY_AIFDE_EVOLVE_TOKEN=company'));
  const after = readFileSync(gateway, 'utf8');
  assert.equal(after.match(/const binding=sessionBinding/g)?.length, 1);
  assert.ok(after.includes('mondayBudget.handle'));
  assert.ok(!after.includes('1'.repeat(64)));
  const inode = statSync(helper).ino;
  const second = workbenchEnv(
    'PersonalLife',
    { ...env.PersonalLife, FOUNDRY_AIFDE_EVOLVE_TOKEN: 'company' },
    resident('PersonalLife'),
    site,
  );
  assert.deepEqual(
    second.sort(),
    Object.entries(env.PersonalLife)
      .map((row) => row.join('='))
      .sort(),
  );
  assert.equal(statSync(helper).ino, inode);
  assert.equal(readFileSync(gateway, 'utf8'), after);
  assert.equal(statSync(helper).mode & 0o077, 0);
});

test('身份、权限或入口版本不匹配时停止安装，不写入工作台模块', (t) => {
  const { site, env, gateway, helper } = fixture(t);
  const before = readFileSync(gateway);
  const run = (op = operator, overrides = {}) =>
    workbenchEnv(
      'PersonalLife',
      env.PersonalLife,
      { ...resident('PersonalLife'), operator: op, ...overrides },
      site,
    );
  assert.throws(() => run(operator, { homeDir: '/tmp/staging' }));
  assert.throws(() => run(operator, { tokensFile: '/tmp/staging/tokens.json' }));
  assert.throws(() => run(operator, { previous: undefined }));
  assert.throws(() => run(operator, { previous: { ...operator, owner: 'other' } }));
  assert.throws(() => run(operator, { previous: { ...operator, token: 'different' } }));
  assert.throws(() => run({ ...operator, clientId: 'automation' }));
  const secret = join(site, 'secrets/workbench-PersonalLife.json');
  chmodSync(secret, 0o644);
  assert.throws(() => run());
  assert.deepEqual(readFileSync(gateway), before);
  chmodSync(secret, 0o600);
  writeFileSync(gateway, 'unknown');
  assert.throws(() => run());
  assert.equal(readFileSync(gateway, 'utf8'), 'unknown');
  assert.throws(() => statSync(helper), { code: 'ENOENT' });
});

test('未配置或远端服务不访问本机网关', () => {
  assert.deepEqual(workbenchEnv('PersonalLife', {}, undefined, '/not-present'), []);
  const remote = 'https://agents.invalid';
  assert.deepEqual(workbenchEnv('MDNCompany', { FOUNDRY_AIFDE_URL: remote }, undefined, '/not-present'), [
    'FOUNDRY_AIFDE_URL=' + remote,
  ]);
});
