import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { buildGatewayHostAppOptions, runResidentWorker } from './resident-host.mjs';

const base = Object.freeze({
  snapshotStorageRoot: '/snapshots',
  allowedInputRoots: ['/input'],
  secrets: { get() {} },
});

test('company gateway budgets the transform step without enabling HTTP or another pipeline', () => {
  const opts = {
    ontologyId: 'MDNCompany', env: {},
    config: { EIGOS_PIPELINE_SNAPSHOT_DIR: '/snapshots' },
    configuredDataConnectionOptions: () => base,
  };
  const result = buildGatewayHostAppOptions(opts);
  assert.deepEqual(result.dataConnections, { ...base, wasmRowTransformTimeoutMs: 180000, allowLocalHttp: false });
  assert.equal(result.dataConnections.secrets, base.secrets);
  const enabled = buildGatewayHostAppOptions({ ...opts, env: { MDN_COMPUTE_ALLOW_LOCAL_HTTP: '1' } });
  assert.deepEqual(enabled.dataConnections, { ...result.dataConnections, allowLocalHttp: true });
  for (const override of [{ ontologyId: 'PersonalLife' }, { config: {} }, { configuredDataConnectionOptions: () => undefined }]) {
    assert.equal(buildGatewayHostAppOptions({ ...opts, ...override }), undefined);
  }
});

function fixture() {
  const calls = [];
  const signals = new EventEmitter();
  const db = { async close() { calls.push('close'); } };
  const installation = {
    model: { document: { id: 'MDNCompany' } },
    assemble(handle) { assert.equal(handle, db); calls.push('assemble'); return 'capabilities'; },
    driver: () => 'driver',
  };
  const options = {
    env: {}, signals,
    startWorker: async inst => { assert.equal(inst, installation); calls.push('default'); },
    configuredDataConnectionOptions: () => base,
    openInstallation: () => ({ db, metadata: 'metadata' }),
    assertOwnerIsolation: async handle => { assert.equal(handle, db); calls.push('isolation'); },
    checkInstallation: async (inst, meta, caps) => {
      assert.equal(inst, installation);
      assert.deepEqual([meta, caps], ['metadata', 'capabilities']);
      calls.push('check');
    },
    createWorker(handle, meta, caps, driver, env, opts) {
      assert.equal(handle, db);
      assert.equal(env, options.env);
      assert.deepEqual([meta, caps, driver], ['metadata', 'capabilities', 'driver']);
      assert.equal(opts.configuredWorkflows, true);
      const expectedAllowLocalHttp = String(env.MDN_COMPUTE_ALLOW_LOCAL_HTTP ?? '').trim().toLowerCase() === '1'
        || String(env.MDN_COMPUTE_ALLOW_LOCAL_HTTP ?? '').trim().toLowerCase() === 'true';
      assert.deepEqual(opts.dataConnections, {
        ...base,
        wasmRowTransformTimeoutMs: 180000,
        allowLocalHttp: expectedAllowLocalHttp,
      });
      assert.equal(opts.dataConnections.secrets, base.secrets);
      return {
        async run() { calls.push('run'); signals.emit('SIGTERM'); },
        async stop() { calls.push('stop'); },
      };
    },
  };
  return { installation, options, calls };
}

test('worker checks owner and installation before scheduling and closes on stop or failure', async () => {
  const { installation, options, calls } = fixture();
  await runResidentWorker(installation, options);
  assert.deepEqual(calls, ['isolation', 'assemble', 'check', 'run', 'stop', 'close']);
  assert.deepEqual(options.signals.eventNames(), []);
  calls.length = 0;
  options.env = { MDN_COMPUTE_ALLOW_LOCAL_HTTP: '1' };
  await runResidentWorker(installation, options);
  assert.deepEqual(calls, ['isolation', 'assemble', 'check', 'run', 'stop', 'close']);
  calls.length = 0;
  options.assertOwnerIsolation = async () => { throw new Error('blocked'); };
  await assert.rejects(runResidentWorker(installation, options), /blocked/);
  assert.deepEqual(calls, ['close']);
});

test('worker retains engine defaults for missing pipelines, legacy engines and other ontologies', async () => {
  const { installation, options, calls } = fixture();
  await runResidentWorker(installation, { ...options, configuredDataConnectionOptions: () => undefined });
  await runResidentWorker(installation, { ...options, createWorker: undefined });
  installation.model.document.id = 'PersonalLife';
  await runResidentWorker(installation, options);
  assert.deepEqual(calls, ['default', 'default', 'default']);
});
