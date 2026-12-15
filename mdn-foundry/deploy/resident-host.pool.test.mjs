import assert from 'node:assert/strict';
import test from 'node:test';
import { configureResidentPrimaryPool } from './resident-host.mjs';

test('resident primary keeps bounded idle connections without changing SQL or replica budgets', () => {
  for (const [role, max, min] of [['gateway', 16, 4], ['gateway', 2, 2], ['worker', 16, 2], ['indexer', 16, 8], ['indexer', 3, 3], ['indexer-preflight', 16, 2]]) {
    const replica = { max: 8, connectionTimeoutMillis: 1000, options: '-c default_transaction_read_only=on' };
    const options = { min: 0, max, statement_timeout: 10000, lock_timeout: 5000, connectionTimeoutMillis: 5000 };
    const db = { pool: { options }, queryPool: { options: Object.freeze({...replica}) } };
    configureResidentPrimaryPool(db, role);
    assert.deepEqual(db.pool.options, {
      min, max, statement_timeout: 10000, lock_timeout: 5000, connectionTimeoutMillis: 20000,
      idleTimeoutMillis: role === 'indexer' ? 240000 : 90000, keepAlive: true, keepAliveInitialDelayMillis: 30000,
    });
    assert.deepEqual(db.queryPool.options, replica);
  }
});

test('reject missing or unbounded primary instead of silently losing pooling', () => {
  assert.throws(() => configureResidentPrimaryPool({}, 'gateway'), /bounded/);
  assert.throws(() => configureResidentPrimaryPool({ pool: {options: { max: 0 }} }, 'gateway'), /bounded/);
});
