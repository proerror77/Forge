import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { sessionHost, bindSessionIngress, routeSession } from './workbench-sessions.mjs';
const binding = {
  owner: 'local',
  clientId: 'named',
  subject: 'workbench-mdncompany-operator',
  domain: 'MDNCompany',
  mcp: randomUUID(),
  agent: randomUUID(),
  key: '1'.repeat(64),
};
const other = {
  ...binding,
  subject: 'workbench-personallife-operator',
  domain: 'PersonalLife',
  mcp: randomUUID(),
  key: '2'.repeat(64),
};
const env = {
  FOUNDRY_AIFDE_URL: 'http://127.0.0.1:8787',
  FOUNDRY_AIFDE_TOKEN: 'ordinary',
  FOUNDRY_AIFDE_DEFAULT_AGENT_ID: binding.agent,
  FOUNDRY_AIFDE_DEFAULT_MCP_SERVER_ID: binding.mcp,
};
const account = { owner: binding.owner, clientId: 'named', token: 'local-test-operator' };
const host = sessionHost(binding, account, env);
const routes = {};
host.install({
  use(path, fn) {
    routes[path] = fn;
  },
});
const verify = host.verify(async () => ({ owner: binding.owner, clientId: binding.clientId }));
const getToken = () => host.env.FOUNDRY_AIFDE_TOKEN;
const list = '/api/sessions';
const data = {
  id: randomUUID(),
  agent_id: binding.agent,
  created_by: binding.subject,
  mcp_server_id: binding.mcp,
  target_ontology: binding.domain,
};
const base = list + '/' + data.id;
function request(url, method = 'GET', body = {}) {
  const r = Readable.from([Buffer.from(JSON.stringify(body))]);
  r.method = method;
  r.url = url;
  r.headers = {
    'content-type': 'application/json',
    authorization: 'Bearer ' + binding.key,
    'x-foundry-actor': binding.owner,
    'x-mdn-agents-subject': binding.subject,
  };
  r.headersDistinct = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, [v]]));
  return r;
}
const OK = { ok: true, status: 200, data };
test('并发的登录、会话与普通请求各自使用指定身份', async () => {
  await Promise.all(
    Array.from({ length: 12 }, async () =>
      Promise.all([
        routes['/workbench/aifde/sessions']({}, {}, async () => {
          await new Promise((r) => setImmediate(r));
          assert.equal(getToken(), binding.key);
          assert.equal((await verify(account.token)).subject, binding.subject);
          assert.equal((await verify('not-operator')).subject, undefined);
        }),
        routes['/workbench/auth/token']({}, {}, async () => {
          assert.equal((await verify(account.token)).subject, binding.subject);
          assert.equal(getToken(), 'ordinary');
        }),
        (async () => {
          assert.equal((await verify(account.token)).subject, undefined);
          assert.equal(getToken(), 'ordinary');
        })(),
      ]),
    ),
  );
});
test('拒绝跨域复用凭证或错误网关', () => {
  const bind = bindSessionIngress(
    [binding, other],
    (x, y) => x === y,
    () => false,
  );
  assert.equal(bind('Bearer ' + other.key), other);
  assert.equal(bind('Bearer ordinary'), undefined);
  assert.throws(() =>
    bindSessionIngress(
      [binding, other],
      () => false,
      () => true,
    ),
  );
  assert.throws(() => sessionHost(binding, account, { ...env, FOUNDRY_AIFDE_URL: 'http://localhost:9' }));
});
test('拒绝冒用主体、重复请求头和附加角色', async () => {
  for (const update of [
    (r) => r.headersDistinct['x-foundry-actor'].push('a'),
    (r) => {
      r.headers['x-mdn-agents-subject'] = 'local-developer';
      r.headersDistinct['x-mdn-agents-subject'] = ['local-developer'];
    },
    (r) => (r.headers['x-mdn-agents-roles'] = 'admin'),
    (r) => (r.headers['x-mdn-agents-tenant-id'] = 'other'),
  ]) {
    const r = request(list);
    update(r);
    await assert.rejects(
      routeSession(r, binding, () => assert.fail()),
      /scope mismatch/,
    );
  }
});
test('创建会话时归一化别名且不采信客户端创建人', async () => {
  const req = request(list, 'POST', { ...data, ontology: 'MDNCompany', created_by: 'not-an-identity' });
  assert.deepEqual(
    await routeSession(req, binding, async (path, item) => {
      assert.equal(path, list);
      assert.equal(item.ontology, undefined);
      assert.equal(item.created_by, undefined);
      assert.equal(item.target_ontology, 'MDNCompany');
      return OK;
    }),
    OK,
  );
});
test('创建前验证本体、Agent 和 MCP', async () => {
  for (const change of [
    { ontology: 'PersonalLife' },
    { target_ontology: 'PersonalLife' },
    { agent_id: randomUUID() },
    { mcp_server_id: other.mcp },
  ]) {
    await assert.rejects(
      routeSession(request(list, 'POST', { ...data, ...change }), binding, () => assert.fail()),
      /scope mismatch/,
    );
  }
});
test('列表只返回本人在本域创建的会话', async () => {
  await routeSession(request(list), binding, async (path) => {
    const params = new URL(path, 'http://localhost').searchParams;
    assert.equal(params.get('created_by'), binding.subject);
    assert.equal(params.get('mcp_server_id'), binding.mcp);
    return { ...OK, data: [data] };
  });
  await assert.rejects(
    routeSession(request(list + '?created_by=other'), binding, () => assert.fail()),
    /scope mismatch/,
  );
  await assert.rejects(
    routeSession(request(list), binding, async () => ({ ...OK, data: [{ ...data, created_by: null }] })),
    /scope mismatch/,
  );
});
test('旧会话、他人会话和跨域会话均不能读取事件或发送消息', async () => {
  for (const change of [
    { created_by: null },
    { created_by: undefined },
    { created_by: other.subject },
    { mcp_server_id: other.mcp },
    { target_ontology: 'PersonalLife' },
  ]) {
    for (const [suffix, method] of [
      ['', 'GET'],
      ['/events', 'GET'],
      ['/messages', 'POST'],
    ]) {
      let reads = 0;
      await assert.rejects(
        routeSession(request(base + suffix, method), binding, async (path, item) => {
          reads++;
          assert.equal(item, undefined);
          assert.equal(path, base);
          return { ...OK, data: { ...data, ...change } };
        }),
        /scope mismatch/,
      );
      assert.equal(reads, 1);
    }
  }
});
test('本人可读取事件或发送消息，其他路径不开放', async () => {
  for (const [suffix, method] of [
    ['/events', 'GET'],
    ['/messages', 'POST'],
  ]) {
    const calls = [];
    await routeSession(request(base + suffix, method, { message: 'offline' }), binding, async (path, item) => {
      calls.push([path, item]);
      return OK;
    });
    assert.deepEqual(calls, [
      [base, undefined],
      [base + suffix, method === 'POST' ? { message: 'offline' } : undefined],
    ]);
  }
  await assert.rejects(
    routeSession(request('/api/agents'), binding, () => assert.fail()),
    /scope mismatch/,
  );
});
