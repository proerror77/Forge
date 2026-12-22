import assert from 'node:assert/strict';
import test from 'node:test';
import { withResidentPrimaryPool } from './resident-host.mjs';

test('个人常驻进程在组装前保留主池热连接，保持容量、SQL 限制和副本配置', () => {
  for (const [role, max, prior, min] of [
    ['gateway', 8, 0, 4], ['gateway', 1, 0, 1],
    ['worker', 8, 0, 2], ['indexer', 8, 0, 2], ['worker', 8, 5, 5],
  ]) {
    const replica = Object.freeze({ max: 8, connectionTimeoutMillis: 1000 });
    const options = { min: prior, max, statement_timeout: 10000, lock_timeout: 2000, connectionTimeoutMillis: 5000 };
    const db = { pool: { options }, queryPool: { options: replica } };
    const capabilities = {};
    let calls = 0;
    const installation = {
      runtimeId: () => 'personal',
      assemble(actual) {
        calls++;
        assert.equal(actual, db);
        assert.equal(actual.queryPool.options, replica);
        assert.deepEqual(actual.pool.options, {
          min, max, statement_timeout: 10000, lock_timeout: 2000, connectionTimeoutMillis: 20000,
          idleTimeoutMillis: 90000, keepAlive: true, keepAliveInitialDelayMillis: 30000,
        });
        return capabilities;
      },
    };
    const configured = withResidentPrimaryPool(installation, role);
    assert.equal(configured.runtimeId, installation.runtimeId);
    assert.equal(configured.assemble(db), capabilities);
    assert.equal(calls, 1);
  }
});

test('缺少主池或容量无效时拒绝启动', () => {
  const configured = withResidentPrimaryPool({ assemble: () => assert.fail() }, 'gateway');
  for (const db of [{}, { pool: { options: { max: 0 } } }, { pool: { options: {} } }]) {
    assert.throws(() => configured.assemble(db), /bounded/);
  }
});
