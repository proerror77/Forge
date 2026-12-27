import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGatewayHostAppOptions } from './resident-host.mjs';

const local = 'http://127.0.0.1:8787';
const expected = { timeoutMs: 45_000, statusTimeoutMs: 12_000 };

test('公司本机 AI FDE 仅延长代理请求和状态探测的时限', () => {
  for (const port of [1, 80, 8787, 65535]) {
    for (const suffix of ['', '/']) {
      const env = {
        FOUNDRY_AIFDE_URL: `http://127.0.0.1:${port}${suffix}`,
        FOUNDRY_AIFDE_TOKEN: 'fixture',
        FOUNDRY_AIFDE_DEFAULT_MCP_SERVER_ID: 'fixture',
      };
      assert.deepEqual(buildGatewayHostAppOptions({ ontologyId: 'MDNCompany', env }), { aiFde: expected });
    }
  }
});

test('其他本体、未配置、别名和非标准地址保留原时限', () => {
  for (const ontologyId of [null, 'PersonalLife', 'MondayV3', 'mdncompany']) {
    assert.equal(buildGatewayHostAppOptions({ ontologyId, env: { FOUNDRY_AIFDE_URL: local } }), undefined);
  }
  const company = env => buildGatewayHostAppOptions({ ontologyId: 'MDNCompany', env });
  for (const env of [null, {}, { EIGOS_AIFDE_URL: local }, { FOUNDRY_AIFDE_URL: '', EIGOS_AIFDE_URL: local }]) {
    assert.equal(company(env), undefined);
  }
  for (const url of [
    null, false, [local], 'disabled', 'http://127.0.0.1', 'http://127.0.0.1:0',
    'http://127.0.0.1:65536', 'http://127.0.0.1:08787', 'http://localhost:8787',
    'http://127.1:8787', 'http://[::1]:8787', 'https://127.0.0.1:8787',
    'http://127.0.0.1.example.org:8787', 'http://example.org:8787', 'http://user@127.0.0.1:8787',
    `${local}/path`, `${local}//`, `${local}?q=1`, `${local}#fragment`, ` ${local}`, `${local}\n`,
  ]) {
    assert.equal(company({ FOUNDRY_AIFDE_URL: url }), undefined, String(url));
  }
});

test('本机桥接保留工作流驱动、本体映射与数据连接的独立配置', () => {
  const options = {
    ontologyId: 'MDNCompany',
    hostOntologyRuntimeIds: new Map([['MDNCompany', 'fixture']]),
    db: { runtimeIdForOntology() {} },
    workflowLlmDriver: () => {},
    config: { EIGOS_PIPELINE_SNAPSHOT_DIR: '/snapshots' },
    configuredDataConnectionOptions: () => ({ snapshotStorageRoot: '/snapshots' }),
  };
  for (const env of [{}, { MDN_COMPUTE_ALLOW_LOCAL_HTTP: '1' }]) {
    const base = buildGatewayHostAppOptions({ ...options, env });
    const actual = buildGatewayHostAppOptions({ ...options, env: { ...env, FOUNDRY_AIFDE_URL: local } });
    assert.deepEqual(actual, { ...base, aiFde: expected });
    assert.equal(actual.dataConnections.allowLocalHttp, env.MDN_COMPUTE_ALLOW_LOCAL_HTTP === '1');
  }
});
