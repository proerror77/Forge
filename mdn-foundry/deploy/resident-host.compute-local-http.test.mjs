import assert from 'node:assert/strict';
import test from 'node:test';

import { attachLocalHttpComputeRuntime, buildGatewayHostAppOptions } from './resident-host.mjs';

function makePerOntologyDb() {
  return {
    runtimeId: 'rt-host-primary',
    runtimeIdForOntology(ontology) {
      return `rt-${ontology}`;
    },
  };
}

test('buildGatewayHostAppOptions stays strictly fail-closed when MDN_COMPUTE_ALLOW_LOCAL_HTTP is unset, 0, false, or non-opt-in', () => {
  const runtimeIds = { MDNCompany: 'rt-mdn', MondayV2: 'rt-monday' };
  const db = makePerOntologyDb();
  let calls = 0;
  const configuredDataConnectionOptions = () => {
    calls += 1;
    return {
      snapshotStorageRoot: '/var/lib/foundry/snapshots',
      allowedInputRoots: ['/var/lib/foundry/inputs'],
    };
  };

  const disabledEnvCases = [
    {},
    { MDN_COMPUTE_ALLOW_LOCAL_HTTP: '' },
    { MDN_COMPUTE_ALLOW_LOCAL_HTTP: '   ' },
    { MDN_COMPUTE_ALLOW_LOCAL_HTTP: '0' },
    { MDN_COMPUTE_ALLOW_LOCAL_HTTP: 'false' },
    { MDN_COMPUTE_ALLOW_LOCAL_HTTP: 'FALSE' },
    { MDN_COMPUTE_ALLOW_LOCAL_HTTP: 'no' },
    { MDN_COMPUTE_ALLOW_LOCAL_HTTP: 'yes' },
    { MDN_COMPUTE_ALLOW_LOCAL_HTTP: 'on' },
    { MDN_COMPUTE_ALLOW_LOCAL_HTTP: '2' },
  ];

  for (const env of disabledEnvCases) {
    // Without per-ontology runtimeIds: returns undefined
    const withoutRuntimeIds = buildGatewayHostAppOptions({
      hostOntologyRuntimeIds: undefined,
      db,
      env,
      config: { EIGOS_PIPELINE_SNAPSHOT_DIR: '/var/lib/foundry/snapshots' },
      configuredDataConnectionOptions,
    });
    assert.equal(withoutRuntimeIds, undefined);

    // With legacy db lacking runtimeIdForOntology: omits ontologyRuntimeIds and returns undefined
    const legacyDbResult = buildGatewayHostAppOptions({
      hostOntologyRuntimeIds: runtimeIds,
      db: { runtimeId: 'rt-legacy-only' },
      env,
      config: { EIGOS_PIPELINE_SNAPSHOT_DIR: '/var/lib/foundry/snapshots' },
      configuredDataConnectionOptions,
    });
    assert.equal(legacyDbResult, undefined);

    // With per-ontology runtimeIds + runtimeIdForOntology: preserves ontologyRuntimeIds, omits dataConnections
    const withRuntimeIds = buildGatewayHostAppOptions({
      hostOntologyRuntimeIds: runtimeIds,
      db,
      env,
      config: { EIGOS_PIPELINE_SNAPSHOT_DIR: '/var/lib/foundry/snapshots' },
      configuredDataConnectionOptions,
    });
    assert.deepEqual(withRuntimeIds, { ontologyRuntimeIds: runtimeIds });
    assert.equal(Object.hasOwn(withRuntimeIds, 'dataConnections'), false);
    assert.equal(withRuntimeIds.dataConnections, undefined);
  }

  assert.equal(calls, 0, 'configuredDataConnectionOptions must not be called when opt-in is disabled');
});

test('buildGatewayHostAppOptions enables dataConnections.allowLocalHttp for "1" and case-insensitive "true" while preserving base connection options and ontologyRuntimeIds', () => {
  const runtimeIds = { MDNCompany: 'rt-mdn', MondayV2: 'rt-monday' };
  const db = makePerOntologyDb();
  const mockSecrets = { async get(name) { return `secret:${name}`; } };
  const baseConn = Object.freeze({
    snapshotStorageRoot: '/var/lib/foundry/snapshots',
    allowedInputRoots: ['/var/lib/foundry/inputs', '/opt/ml-features'],
    secrets: mockSecrets,
  });

  for (const optInValue of ['1', ' 1 ', 'true', 'TRUE', 'True', ' true ']) {
    let receivedEnv = null;
    const configuredDataConnectionOptions = envArg => {
      receivedEnv = envArg;
      return baseConn;
    };

    const result = buildGatewayHostAppOptions({
      hostOntologyRuntimeIds: runtimeIds,
      db,
      env: {
        MDN_COMPUTE_ALLOW_LOCAL_HTTP: optInValue,
        FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE: '/etc/foundry/secrets.enc.json',
        FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE: '/etc/foundry/secrets.key',
        EIGOS_COMPONENT_SOURCE_SECRETS_FILE: '/legacy/ignored.enc.json',
        EIGOS_COMPONENT_SOURCE_SECRETS_KEY_FILE: '/legacy/ignored.key',
      },
      config: {
        EIGOS_PIPELINE_SNAPSHOT_DIR: '/var/lib/foundry/snapshots',
        EIGOS_PIPELINE_INPUT_ROOTS: '/var/lib/foundry/inputs,/opt/ml-features',
      },
      configuredDataConnectionOptions,
    });

    assert.ok(receivedEnv, `configuredDataConnectionOptions must be called for value ${JSON.stringify(optInValue)}`);
    assert.equal(receivedEnv.FOUNDRY_PIPELINE_SNAPSHOT_DIR, '/var/lib/foundry/snapshots');
    assert.equal(receivedEnv.FOUNDRY_PIPELINE_INPUT_ROOTS, '/var/lib/foundry/inputs,/opt/ml-features');
    assert.equal(receivedEnv.FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE, '/etc/foundry/secrets.enc.json');
    assert.equal(receivedEnv.FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE, '/etc/foundry/secrets.key');

    assert.deepEqual(result.ontologyRuntimeIds, runtimeIds);
    assert.equal(result.dataConnections.allowLocalHttp, true);
    assert.equal(result.dataConnections.snapshotStorageRoot, '/var/lib/foundry/snapshots');
    assert.deepEqual(result.dataConnections.allowedInputRoots, ['/var/lib/foundry/inputs', '/opt/ml-features']);
    assert.equal(result.dataConnections.secrets, mockSecrets);
    assert.notEqual(result.dataConnections, baseConn, 'must return a new object without mutating baseConn');
  }
});

test('buildGatewayHostAppOptions falls back to EIGOS_COMPONENT_SOURCE_SECRETS_* when FOUNDRY_* is unset', () => {
  let receivedEnv = null;
  const mockSecrets = { async get() { return 'tok'; } };
  const result = buildGatewayHostAppOptions({
    hostOntologyRuntimeIds: null,
    db: makePerOntologyDb(),
    env: {
      MDN_COMPUTE_ALLOW_LOCAL_HTTP: '1',
      EIGOS_COMPONENT_SOURCE_SECRETS_FILE: '/legacy/secrets.enc.json',
      EIGOS_COMPONENT_SOURCE_SECRETS_KEY_FILE: '/legacy/secrets.key',
    },
    config: {
      EIGOS_PIPELINE_SNAPSHOT_DIR: '/var/lib/foundry/snapshots',
    },
    configuredDataConnectionOptions: envArg => {
      receivedEnv = envArg;
      return {
        snapshotStorageRoot: envArg.FOUNDRY_PIPELINE_SNAPSHOT_DIR,
        allowedInputRoots: [],
        secrets: mockSecrets,
      };
    },
  });

  assert.equal(receivedEnv.FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE, '/legacy/secrets.enc.json');
  assert.equal(receivedEnv.FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE, '/legacy/secrets.key');
  assert.equal(Object.hasOwn(result, 'ontologyRuntimeIds'), false);
  assert.deepEqual(result.dataConnections, {
    snapshotStorageRoot: '/var/lib/foundry/snapshots',
    allowedInputRoots: [],
    secrets: mockSecrets,
    allowLocalHttp: true,
  });
});

test('buildGatewayHostAppOptions sets dataConnections: { allowLocalHttp: true } cleanly when configuredDataConnectionOptions returns undefined or is null', () => {
  const runtimeIds = { MDNCompany: 'rt-mdn', MondayV2: 'rt-monday' };
  const db = makePerOntologyDb();

  let callCount = 0;
  const returnsUndefined = () => {
    callCount += 1;
    return undefined;
  };

  const withUndefinedBase = buildGatewayHostAppOptions({
    hostOntologyRuntimeIds: runtimeIds,
    db,
    env: { MDN_COMPUTE_ALLOW_LOCAL_HTTP: '1' },
    config: {},
    configuredDataConnectionOptions: returnsUndefined,
  });
  assert.equal(callCount, 1);
  assert.deepEqual(withUndefinedBase, {
    ontologyRuntimeIds: runtimeIds,
    dataConnections: { allowLocalHttp: true },
  });

  const withoutRuntimeIdsOrFactory = buildGatewayHostAppOptions({
    hostOntologyRuntimeIds: null,
    db: { runtimeId: 'rt-legacy' },
    env: { MDN_COMPUTE_ALLOW_LOCAL_HTTP: 'true' },
    config: {},
    configuredDataConnectionOptions: null,
  });
  assert.deepEqual(withoutRuntimeIdsOrFactory, {
    dataConnections: { allowLocalHttp: true },
  });
});

test('buildGatewayHostAppOptions overrides baseConn.allowLocalHttp=false and supports legacy EIGOS_* configuredDataConnectionOptions readers', () => {
  const mockSecrets = { async get() { return 'secret'; } };
  const legacyConfiguredDataConnectionOptions = envArg => {
    if (!envArg.EIGOS_PIPELINE_SNAPSHOT_DIR) return undefined;
    return {
      snapshotStorageRoot: envArg.EIGOS_PIPELINE_SNAPSHOT_DIR,
      allowedInputRoots: envArg.EIGOS_PIPELINE_INPUT_ROOTS
        ? envArg.EIGOS_PIPELINE_INPUT_ROOTS.split(',')
        : [],
      secrets: envArg.EIGOS_COMPONENT_SOURCE_SECRETS_FILE && envArg.EIGOS_COMPONENT_SOURCE_SECRETS_KEY_FILE
        ? mockSecrets
        : undefined,
      allowLocalHttp: false,
    };
  };

  const result = buildGatewayHostAppOptions({
    hostOntologyRuntimeIds: { MDNCompany: 'rt-mdn' },
    db: makePerOntologyDb(),
    env: {
      MDN_COMPUTE_ALLOW_LOCAL_HTTP: '1',
      FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE: '/etc/foundry/s.enc.json',
      FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE: '/etc/foundry/s.key',
    },
    config: {
      EIGOS_PIPELINE_SNAPSHOT_DIR: '/var/lib/foundry/snapshots',
      EIGOS_PIPELINE_INPUT_ROOTS: '/var/lib/foundry/inputs',
    },
    configuredDataConnectionOptions: legacyConfiguredDataConnectionOptions,
  });

  assert.deepEqual(result, {
    ontologyRuntimeIds: { MDNCompany: 'rt-mdn' },
    dataConnections: {
      snapshotStorageRoot: '/var/lib/foundry/snapshots',
      allowedInputRoots: ['/var/lib/foundry/inputs'],
      secrets: mockSecrets,
      allowLocalHttp: true,
    },
  });
});

test('buildGatewayHostAppOptions forwards workflowLlmDriver when supplied and omits it when null/undefined', () => {
  const driver = { provider: 'deepseek', model: 'deepseek-chat', supportedModels: () => [] };
  const onlyDriver = buildGatewayHostAppOptions({
    env: {},
    config: {},
    workflowLlmDriver: driver,
  });
  assert.deepEqual(onlyDriver, { workflowLlmDriver: driver });

  const withNullDriver = buildGatewayHostAppOptions({
    env: {},
    config: {},
    workflowLlmDriver: null,
  });
  assert.equal(withNullDriver, undefined);

  const combined = buildGatewayHostAppOptions({
    hostOntologyRuntimeIds: { MDNCompany: 'rt-mdn' },
    db: makePerOntologyDb(),
    env: { MDN_COMPUTE_ALLOW_LOCAL_HTTP: '1' },
    config: {},
    workflowLlmDriver: driver,
  });
  assert.equal(combined.workflowLlmDriver, driver);
  assert.deepEqual(combined.ontologyRuntimeIds, { MDNCompany: 'rt-mdn' });
  assert.deepEqual(combined.dataConnections, { allowLocalHttp: true });
});

test('attachLocalHttpComputeRuntime stays fail-closed by default and wires ComputeRegistry when explicitly enabled', () => {
  const runtimeDb = { id: 'db-handle' };
  const attached = [];
  const constructed = [];
  const providerResilience = { id: 'resilience' };
  const secretsObj = { id: 'secrets' };
  const egressObj = { id: 'egress' };

  class FakeComputeRegistry {
    constructor(db, opts) {
      this.db = db;
      this.opts = opts;
      constructed.push({ db, opts });
    }
  }

  const caps = {
    functions: {
      providerResilience,
      attachRuntime(payload) {
        attached.push(payload);
      },
    },
  };

  // Fail-closed when allowLocalHttp is false
  const skipped = attachLocalHttpComputeRuntime(caps, runtimeDb, {
    allowLocalHttp: false,
    env: { TEST_KEY: '1' },
    computeRegistryModule: { ComputeRegistry: FakeComputeRegistry },
    componentSecretsModule: { configuredComponentSourceSecrets: () => secretsObj },
    modelEgressModule: { configuredModelEgress: () => egressObj },
  });
  assert.equal(skipped, false);
  assert.equal(attached.length, 0);
  assert.equal(constructed.length, 0);

  // Wired cleanly when allowLocalHttp is true
  const wired = attachLocalHttpComputeRuntime(caps, runtimeDb, {
    allowLocalHttp: true,
    env: { TEST_KEY: '1' },
    computeRegistryModule: { ComputeRegistry: FakeComputeRegistry },
    componentSecretsModule: { configuredComponentSourceSecrets: env => ({ ...secretsObj, env }) },
    modelEgressModule: { configuredModelEgress: (db, opts) => ({ ...egressObj, db, opts }) },
  });
  assert.equal(wired, true);
  assert.equal(constructed.length, 1);
  assert.equal(constructed[0].db, runtimeDb);
  assert.equal(constructed[0].opts.allowLocalHttp, true);
  assert.equal(constructed[0].opts.resilience, providerResilience);
  assert.equal(constructed[0].opts.secrets.id, 'secrets');
  assert.equal(constructed[0].opts.modelEgress.id, 'egress');
  assert.equal(attached.length, 1);
  assert.equal(attached[0].db, runtimeDb);
  assert.ok(attached[0].computeRegistry instanceof FakeComputeRegistry);
});
