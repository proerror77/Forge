import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import {
  checkExtraSolutionsParity,
  createHealthParityMiddleware,
} from './resident-host.mjs';

function makeInstallation(extraOntologies = ['MondayV2']) {
  return {
    model: {
      document: { id: 'MDNCompany', version: '0.8.1' },
      digest: 'a'.repeat(64),
    },
    extraSolutions: [...extraOntologies],
    extraSolutionDetails: extraOntologies.map(ontology => ({
      name: ontology,
      org: ontology.toLowerCase(),
      ontology,
      definitionDigest: 'b'.repeat(64),
    })),
  };
}

function makeDb(runtimeIdsByOntology = {}) {
  const hostRuntimeId = 'rt-host-default';
  return {
    runtimeId: hostRuntimeId,
    runtimeIdForOntology(ontology) {
      return runtimeIdsByOntology[ontology] ?? hostRuntimeId;
    },
  };
}

async function startHealthServer(t, middleware, { upstreamBody = null } = {}) {
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    req.path = parsed.pathname;
    req.query = Object.fromEntries(parsed.searchParams.entries());
    res.status = code => {
      res.statusCode = code;
      return res;
    };
    res.json = payload => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(payload));
      return res;
    };
    middleware(req, res, () => {
      res.status(200).json(
        upstreamBody ?? {
          status: 'ok',
          backend: 'postgres',
          ontologyRelease: 'rel-primary-1',
        },
      );
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

test('checkExtraSolutionsParity reuses per-ontology Metadata instances when metadataCache is provided and stays backward compatible when omitted', async () => {
  const installation = makeInstallation(['MondayV2', 'PartnerExtra']);
  const db = makeDb({
    MondayV2: 'rt-monday-1',
    PartnerExtra: 'rt-partner-1',
  });
  const capabilities = {};

  const createCounts = new Map();
  const activeCounts = new Map();
  const instances = new Map();

  const createMetadata = (_db, ontology) => {
    createCounts.set(ontology, (createCounts.get(ontology) ?? 0) + 1);
    const instance = {
      ontology,
      async active() {
        activeCounts.set(ontology, (activeCounts.get(ontology) ?? 0) + 1);
        return {
          release: `rel-${ontology}-1`,
          runtimeId: db.runtimeIdForOntology(ontology),
          digest: 'b'.repeat(64),
        };
      },
      isContractCompatible() {
        return true;
      },
    };
    instances.set(`${ontology}#${createCounts.get(ontology)}`, instance);
    return instance;
  };

  // Without metadataCache: backward compatible behavior creates Metadata on every call.
  const firstUncached = await checkExtraSolutionsParity({
    installation,
    db,
    createMetadata,
    capabilities,
  });
  const secondUncached = await checkExtraSolutionsParity({
    installation,
    db,
    createMetadata,
    capabilities,
    metadataCache: null,
  });
  assert.equal(firstUncached.ok, true);
  assert.equal(secondUncached.ok, true);
  assert.equal(createCounts.get('MondayV2'), 2);
  assert.equal(createCounts.get('PartnerExtra'), 2);
  assert.equal(activeCounts.get('MondayV2'), 2);
  assert.equal(activeCounts.get('PartnerExtra'), 2);

  // With metadataCache: creates once per ontology and reuses across subsequent calls.
  createCounts.clear();
  activeCounts.clear();
  const metadataCache = new Map();

  for (let i = 0; i < 4; i += 1) {
    const res = await checkExtraSolutionsParity({
      installation,
      db,
      createMetadata,
      capabilities,
      metadataCache,
    });
    assert.equal(res.ok, true);
    assert.equal(res.count, 2);
  }

  assert.equal(metadataCache.size, 2);
  assert.equal(createCounts.get('MondayV2'), 1);
  assert.equal(createCounts.get('PartnerExtra'), 1);
  assert.equal(activeCounts.get('MondayV2'), 4);
  assert.equal(activeCounts.get('PartnerExtra'), 4);
});

test('createHealthParityMiddleware caches healthy parity within ttlMs, reuses Metadata, and refreshes on TTL expiry', async t => {
  const installation = makeInstallation(['MondayV2', 'PartnerExtra']);
  const db = makeDb({
    MondayV2: 'rt-monday-1',
    PartnerExtra: 'rt-partner-1',
  });

  let currentNow = 1_000_000;
  let releaseSeq = 1;
  const createCounts = new Map();
  const activeCounts = new Map();

  const createMetadata = (_db, ontology) => {
    createCounts.set(ontology, (createCounts.get(ontology) ?? 0) + 1);
    return {
      async active() {
        activeCounts.set(ontology, (activeCounts.get(ontology) ?? 0) + 1);
        return {
          release: `rel-${ontology}-${releaseSeq}`,
          runtimeId: db.runtimeIdForOntology(ontology),
          digest: 'b'.repeat(64),
        };
      },
      isContractCompatible() {
        return true;
      },
    };
  };

  const middleware = createHealthParityMiddleware({
    installation,
    db,
    createMetadata,
    capabilities: {},
    ttlMs: 5000,
    now: () => currentNow,
  });
  const baseUrl = await startHealthServer(t, middleware);

  // First call populates both metadataCache and healthy TTL cache.
  const r1 = await fetch(`${baseUrl}/health`);
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.equal(b1.status, 'ok');
  assert.equal(b1.extraSolutionsParity.ok, true);
  assert.equal(b1.extraSolutions[0].activeReleaseId, 'rel-MondayV2-1');
  assert.equal(createCounts.get('MondayV2'), 1);
  assert.equal(createCounts.get('PartnerExtra'), 1);
  assert.equal(activeCounts.get('MondayV2'), 1);
  assert.equal(activeCounts.get('PartnerExtra'), 1);

  // Subsequent calls within ttlMs (including t + 4999ms) hit cache with zero extra active() calls.
  releaseSeq = 2;
  for (const ts of [1_000_000, 1_002_500, 1_004_999]) {
    currentNow = ts;
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.extraSolutionsParity.ok, true);
    assert.equal(body.extraSolutions[0].activeReleaseId, 'rel-MondayV2-1');
  }
  assert.equal(createCounts.get('MondayV2'), 1);
  assert.equal(createCounts.get('PartnerExtra'), 1);
  assert.equal(activeCounts.get('MondayV2'), 1);
  assert.equal(activeCounts.get('PartnerExtra'), 1);

  // At exact expiry (t + 5000ms), triggers fresh check while reusing cached Metadata instances.
  currentNow = 1_005_000;
  const rExpired = await fetch(`${baseUrl}/health`);
  assert.equal(rExpired.status, 200);
  const bExpired = await rExpired.json();
  assert.equal(bExpired.extraSolutionsParity.ok, true);
  assert.equal(bExpired.extraSolutions[0].activeReleaseId, 'rel-MondayV2-2');
  assert.equal(createCounts.get('MondayV2'), 1, 'createMetadata must still only be called once per ontology');
  assert.equal(createCounts.get('PartnerExtra'), 1, 'createMetadata must still only be called once per ontology');
  assert.equal(activeCounts.get('MondayV2'), 2);
  assert.equal(activeCounts.get('PartnerExtra'), 2);

  // Cached again until next expiry window (1_010_000).
  currentNow = 1_009_999;
  const rCachedAgain = await fetch(`${baseUrl}/health`);
  assert.equal(rCachedAgain.status, 200);
  assert.equal(activeCounts.get('MondayV2'), 2);

  currentNow = 1_010_000;
  releaseSeq = 3;
  const rExpiredAgain = await fetch(`${baseUrl}/health`);
  assert.equal(rExpiredAgain.status, 200);
  const bExpiredAgain = await rExpiredAgain.json();
  assert.equal(bExpiredAgain.extraSolutions[0].activeReleaseId, 'rel-MondayV2-3');
  assert.equal(createCounts.get('MondayV2'), 1);
  assert.equal(activeCounts.get('MondayV2'), 3);
});

test('createHealthParityMiddleware coalesces concurrent /health requests via single-flight', async t => {
  const installation = makeInstallation(['MondayV2']);
  const db = makeDb({ MondayV2: 'rt-monday-1' });

  let currentNow = 2_000_000;
  let createCalls = 0;
  let activeCalls = 0;
  let releaseGate = null;
  let gateEntered = null;
  let waitForGateEntry = new Promise(resolve => {
    gateEntered = resolve;
  });

  const createMetadata = () => {
    createCalls += 1;
    return {
      async active() {
        activeCalls += 1;
        gateEntered?.();
        await new Promise(resolve => {
          releaseGate = resolve;
        });
        return {
          release: `rel-monday-${activeCalls}`,
          runtimeId: 'rt-monday-1',
          digest: 'b'.repeat(64),
        };
      },
      isContractCompatible() {
        return true;
      },
    };
  };

  const middleware = createHealthParityMiddleware({
    installation,
    db,
    createMetadata,
    capabilities: {},
    ttlMs: 5000,
    now: () => currentNow,
  });
  const baseUrl = await startHealthServer(t, middleware);

  // Launch 10 concurrent /health calls while active() is in-flight.
  const batch1 = Array.from({ length: 10 }, () => fetch(`${baseUrl}/health`));
  await waitForGateEntry;
  // Yield a tick so all concurrent HTTP requests reach the middleware before resolving.
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(createCalls, 1);
  assert.equal(activeCalls, 1);

  releaseGate();
  const responses1 = await Promise.all(batch1);
  const bodies1 = await Promise.all(responses1.map(r => r.json()));
  for (let i = 0; i < responses1.length; i += 1) {
    assert.equal(responses1[i].status, 200);
    assert.equal(bodies1[i].extraSolutionsParity.ok, true);
    assert.equal(bodies1[i].extraSolutions[0].activeReleaseId, 'rel-monday-1');
  }
  assert.equal(createCalls, 1);
  assert.equal(activeCalls, 1);

  // Immediate follow-up hits the TTL cache without starting a second check.
  const cachedRes = await fetch(`${baseUrl}/health`);
  assert.equal(cachedRes.status, 200);
  assert.equal(activeCalls, 1);

  // After TTL expires, another concurrent wave coalesces into exactly 1 fresh check.
  currentNow += 5000;
  waitForGateEntry = new Promise(resolve => {
    gateEntered = resolve;
  });
  const batch2 = Array.from({ length: 6 }, () => fetch(`${baseUrl}/health`));
  await waitForGateEntry;
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(createCalls, 1);
  assert.equal(activeCalls, 2);

  releaseGate();
  const responses2 = await Promise.all(batch2);
  const bodies2 = await Promise.all(responses2.map(r => r.json()));
  for (let i = 0; i < responses2.length; i += 1) {
    assert.equal(responses2[i].status, 200);
    assert.equal(bodies2[i].extraSolutions[0].activeReleaseId, 'rel-monday-2');
  }
  assert.equal(createCalls, 1);
  assert.equal(activeCalls, 2);
});

test('createHealthParityMiddleware bypasses cache on ?fresh=1, ?fresh=true, and ?strict=1/true/yes and invalidates stale healthy cache on drift', async t => {
  const installation = makeInstallation(['MondayV2']);
  const db = makeDb({ MondayV2: 'rt-monday-expected' });

  let currentNow = 3_000_000;
  let activeRuntimeId = 'rt-monday-expected';
  let createCalls = 0;
  let activeCalls = 0;

  const createMetadata = () => {
    createCalls += 1;
    return {
      async active() {
        activeCalls += 1;
        return {
          release: `rel-monday-${activeCalls}`,
          runtimeId: activeRuntimeId,
          digest: 'b'.repeat(64),
        };
      },
      isContractCompatible() {
        return true;
      },
    };
  };

  const middleware = createHealthParityMiddleware({
    installation,
    db,
    createMetadata,
    capabilities: {},
    ttlMs: 5000,
    now: () => currentNow,
  });
  const baseUrl = await startHealthServer(t, middleware);

  // Warm cache.
  assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
  assert.equal(activeCalls, 1);
  assert.equal(createCalls, 1);

  // Plain /health uses cache.
  assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
  assert.equal(activeCalls, 1);

  // ?fresh=1 and ?fresh=true bypass cache while reusing Metadata.
  const fresh1 = await fetch(`${baseUrl}/health?fresh=1`);
  assert.equal(fresh1.status, 200);
  assert.equal((await fresh1.json()).extraSolutions[0].activeReleaseId, 'rel-monday-2');
  assert.equal(activeCalls, 2);
  assert.equal(createCalls, 1);

  const freshTrue = await fetch(`${baseUrl}/health?fresh=true`);
  assert.equal(freshTrue.status, 200);
  assert.equal((await freshTrue.json()).extraSolutions[0].activeReleaseId, 'rel-monday-3');
  assert.equal(activeCalls, 3);
  assert.equal(createCalls, 1);

  // ?strict=1, ?strict=true, ?strict=yes bypass cache while reusing Metadata.
  for (const strictQuery of ['strict=1', 'strict=true', 'strict=yes']) {
    const res = await fetch(`${baseUrl}/health?${strictQuery}`);
    assert.equal(res.status, 200);
  }
  assert.equal(activeCalls, 6);
  assert.equal(createCalls, 1);

  // Simulate drift while cache is still within ttlMs: ?strict=1 must detect drift immediately,
  // return 503, and clear the previously cached healthy result so plain /health also sees drift.
  activeRuntimeId = 'rt-monday-drifted';
  const strictDrift = await fetch(`${baseUrl}/health?strict=1`);
  assert.equal(strictDrift.status, 503);
  const strictDriftBody = await strictDrift.json();
  assert.equal(strictDriftBody.extraSolutionsParity.ok, false);
  assert.equal(activeCalls, 7);

  const plainAfterDrift = await fetch(`${baseUrl}/health`);
  assert.equal(plainAfterDrift.status, 200);
  const plainAfterDriftBody = await plainAfterDrift.json();
  assert.equal(plainAfterDriftBody.extraSolutionsParity.ok, false);
  assert.equal(activeCalls, 8);
  assert.equal(createCalls, 1);
});

test('createHealthParityMiddleware NEVER caches unhealthy parity (ok === false) or thrown errors and recovers immediately', async t => {
  const installation = makeInstallation(['MondayV2']);
  const db = makeDb({ MondayV2: 'rt-monday-expected' });

  let currentNow = 4_000_000;
  let mode = 'drift'; // 'drift' | 'active-throw' | 'healthy'
  let createCalls = 0;
  let activeCalls = 0;

  const createMetadata = () => {
    createCalls += 1;
    return {
      async active() {
        activeCalls += 1;
        if (mode === 'active-throw') {
          throw new Error('pg connection reset');
        }
        return {
          release: `rel-monday-${activeCalls}`,
          runtimeId: mode === 'healthy' ? 'rt-monday-expected' : 'rt-monday-stale',
          digest: 'b'.repeat(64),
        };
      },
      isContractCompatible() {
        return true;
      },
    };
  };

  const middleware = createHealthParityMiddleware({
    installation,
    db,
    createMetadata,
    capabilities: {},
    ttlMs: 5000,
    now: () => currentNow,
  });
  const baseUrl = await startHealthServer(t, middleware);

  // 1. Drifted (ok === false) is NEVER cached even at the exact same timestamp.
  const drift1 = await fetch(`${baseUrl}/health`);
  assert.equal(drift1.status, 200);
  assert.equal((await drift1.json()).extraSolutionsParity.ok, false);
  assert.equal(activeCalls, 1);

  const drift2 = await fetch(`${baseUrl}/health`);
  assert.equal(drift2.status, 200);
  assert.equal((await drift2.json()).extraSolutionsParity.ok, false);
  assert.equal(activeCalls, 2);
  assert.equal(createCalls, 1);

  // 2. active() error (caught into ok === false) is NEVER cached.
  mode = 'active-throw';
  const err1 = await fetch(`${baseUrl}/health`);
  assert.equal(err1.status, 200);
  const err1Body = await err1.json();
  assert.equal(err1Body.extraSolutionsParity.ok, false);
  assert.match(err1Body.extraSolutions[0].reason, /pg connection reset/);
  assert.equal(activeCalls, 3);

  const err2 = await fetch(`${baseUrl}/health`);
  assert.equal(err2.status, 200);
  assert.equal((await err2.json()).extraSolutionsParity.ok, false);
  assert.equal(activeCalls, 4);
  assert.equal(createCalls, 1);

  // 3. Recovery at the exact same timestamp is detected immediately, and healthy result IS cached.
  mode = 'healthy';
  const recovered = await fetch(`${baseUrl}/health`);
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).extraSolutionsParity.ok, true);
  assert.equal(activeCalls, 5);
  assert.equal(createCalls, 1);

  // Next call within ttlMs hits the healthy cache.
  currentNow += 1000;
  const cachedHealthy = await fetch(`${baseUrl}/health`);
  assert.equal(cachedHealthy.status, 200);
  assert.equal((await cachedHealthy.json()).extraSolutionsParity.ok, true);
  assert.equal(activeCalls, 5);
  assert.equal(createCalls, 1);
});

test('createHealthParityMiddleware NEVER caches rejected checkExtraSolutionsParity errors and does not poison metadataCache or inFlight', async t => {
  const installation = makeInstallation(['MondayV2']);
  const db = makeDb({ MondayV2: 'rt-monday-expected' });

  let currentNow = 5_000_000;
  let shouldThrowCreate = true;
  let createCalls = 0;
  let activeCalls = 0;

  const createMetadata = () => {
    createCalls += 1;
    if (shouldThrowCreate) {
      throw new Error('metadata factory boom');
    }
    return {
      async active() {
        activeCalls += 1;
        return {
          release: 'rel-monday-ok',
          runtimeId: 'rt-monday-expected',
          digest: 'b'.repeat(64),
        };
      },
      isContractCompatible() {
        return true;
      },
    };
  };

  const middleware = createHealthParityMiddleware({
    installation,
    db,
    createMetadata,
    capabilities: {},
    ttlMs: 5000,
    now: () => currentNow,
  });
  const baseUrl = await startHealthServer(t, middleware);

  // First failure returns HTTP 503 with error details and is NOT cached.
  const fail1 = await fetch(`${baseUrl}/health`);
  assert.equal(fail1.status, 503);
  const fail1Body = await fail1.json();
  assert.equal(fail1Body.extraSolutionsParity.ok, false);
  assert.equal(fail1Body.extraSolutionsParity.error, 'metadata factory boom');
  assert.equal(createCalls, 1);
  assert.equal(activeCalls, 0);

  // Second wave: concurrent failures coalesce, return 503 cleanly without unhandled rejections,
  // and still clear inFlight without caching.
  const concurrentFails = await Promise.all([
    fetch(`${baseUrl}/health`),
    fetch(`${baseUrl}/health`),
    fetch(`${baseUrl}/health?strict=1`),
  ]);
  for (const res of concurrentFails) {
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.extraSolutionsParity.ok, false);
    assert.equal(body.extraSolutionsParity.error, 'metadata factory boom');
  }
  const createCallsAfterConcurrentFail = createCalls;
  assert.ok(createCallsAfterConcurrentFail >= 2);
  assert.equal(activeCalls, 0);

  // Recovery at same timestamp succeeds, populates metadataCache, and caches healthy result.
  shouldThrowCreate = false;
  const ok1 = await fetch(`${baseUrl}/health`);
  assert.equal(ok1.status, 200);
  assert.equal((await ok1.json()).extraSolutionsParity.ok, true);
  assert.equal(createCalls, createCallsAfterConcurrentFail + 1);
  assert.equal(activeCalls, 1);

  // Follow-up hits TTL cache; ?fresh=1 reuses the newly cached Metadata instance.
  const okCached = await fetch(`${baseUrl}/health`);
  assert.equal(okCached.status, 200);
  assert.equal(createCalls, createCallsAfterConcurrentFail + 1);
  assert.equal(activeCalls, 1);

  const okFresh = await fetch(`${baseUrl}/health?fresh=1`);
  assert.equal(okFresh.status, 200);
  assert.equal(createCalls, createCallsAfterConcurrentFail + 1);
  assert.equal(activeCalls, 2);
});

test('createHealthParityMiddleware honors MDN_HEALTH_PARITY_CACHE_TTL_MS and supports ttlMs=0 to disable TTL caching while still reusing Metadata', async t => {
  const installation = makeInstallation(['MondayV2']);
  const db = makeDb({ MondayV2: 'rt-monday-expected' });

  const prevEnv = process.env.MDN_HEALTH_PARITY_CACHE_TTL_MS;
  t.after(() => {
    if (prevEnv === undefined) {
      delete process.env.MDN_HEALTH_PARITY_CACHE_TTL_MS;
    } else {
      process.env.MDN_HEALTH_PARITY_CACHE_TTL_MS = prevEnv;
    }
  });

  // Part 1: MDN_HEALTH_PARITY_CACHE_TTL_MS env override.
  process.env.MDN_HEALTH_PARITY_CACHE_TTL_MS = '2500';
  let currentNow = 6_000_000;
  let envCreateCalls = 0;
  let envActiveCalls = 0;
  const envMiddleware = createHealthParityMiddleware({
    installation,
    db,
    createMetadata: () => {
      envCreateCalls += 1;
      return {
        async active() {
          envActiveCalls += 1;
          return { release: 'rel-1', runtimeId: 'rt-monday-expected', digest: 'b'.repeat(64) };
        },
        isContractCompatible: () => true,
      };
    },
    capabilities: {},
    now: () => currentNow,
  });
  const envBaseUrl = await startHealthServer(t, envMiddleware);

  assert.equal((await fetch(`${envBaseUrl}/health`)).status, 200);
  assert.equal(envActiveCalls, 1);

  currentNow += 2499;
  assert.equal((await fetch(`${envBaseUrl}/health`)).status, 200);
  assert.equal(envActiveCalls, 1);

  currentNow += 1; // +2500ms total -> expired
  assert.equal((await fetch(`${envBaseUrl}/health`)).status, 200);
  assert.equal(envActiveCalls, 2);
  assert.equal(envCreateCalls, 1);

  // Part 2: ttlMs = 0 disables TTL cache while still reusing Metadata instance.
  let zeroCreateCalls = 0;
  let zeroActiveCalls = 0;
  const zeroMiddleware = createHealthParityMiddleware({
    installation,
    db,
    createMetadata: () => {
      zeroCreateCalls += 1;
      return {
        async active() {
          zeroActiveCalls += 1;
          return { release: 'rel-1', runtimeId: 'rt-monday-expected', digest: 'b'.repeat(64) };
        },
        isContractCompatible: () => true,
      };
    },
    capabilities: {},
    ttlMs: 0,
    now: () => currentNow,
  });
  const zeroBaseUrl = await startHealthServer(t, zeroMiddleware);

  assert.equal((await fetch(`${zeroBaseUrl}/health`)).status, 200);
  assert.equal((await fetch(`${zeroBaseUrl}/health`)).status, 200);
  assert.equal((await fetch(`${zeroBaseUrl}/health`)).status, 200);
  assert.equal(zeroCreateCalls, 1);
  assert.equal(zeroActiveCalls, 3);
});

test('createHealthParityMiddleware prevents stale in-flight normal check from overwriting newer ?strict=1 drift detection', async t => {
  const installation = makeInstallation(['MondayV2']);
  const db = makeDb({ MondayV2: 'rt-monday-expected' });

  let currentNow = 7_000_000;
  let activeCalls = 0;
  let releaseFirst = null;
  let firstEntered = null;
  const waitFirstEntered = new Promise(resolve => {
    firstEntered = resolve;
  });

  const createMetadata = () => ({
    async active() {
      const callNum = ++activeCalls;
      if (callNum === 1) {
        firstEntered();
        await new Promise(resolve => {
          releaseFirst = resolve;
        });
        // Returns stale pre-drift healthy state AFTER call #2 already observed drift.
        return {
          release: 'rel-stale-ok',
          runtimeId: 'rt-monday-expected',
          digest: 'b'.repeat(64),
        };
      }
      // Call #2 (?strict=1) and #3 (subsequent /health) observe live drift immediately.
      return {
        release: 'rel-drifted',
        runtimeId: 'rt-monday-drifted',
        digest: 'b'.repeat(64),
      };
    },
    isContractCompatible: () => true,
  });

  const middleware = createHealthParityMiddleware({
    installation,
    db,
    createMetadata,
    capabilities: {},
    ttlMs: 5000,
    now: () => currentNow,
  });
  const baseUrl = await startHealthServer(t, middleware);

  // Start slow normal /health (call #1).
  const slowNormalPromise = fetch(`${baseUrl}/health`);
  await waitFirstEntered;

  // While call #1 is in-flight, ?strict=1 bypasses and starts call #2, which sees drift immediately.
  const strictRes = await fetch(`${baseUrl}/health?strict=1`);
  assert.equal(strictRes.status, 503);
  assert.equal((await strictRes.json()).extraSolutionsParity.ok, false);
  assert.equal(activeCalls, 2);

  // Now let call #1 finish with its stale ok=true response.
  releaseFirst();
  const slowNormalRes = await slowNormalPromise;
  assert.equal(slowNormalRes.status, 200);
  assert.equal((await slowNormalRes.json()).extraSolutionsParity.ok, true);

  // Next plain /health MUST NOT receive stale cached ok=true from call #1!
  const nextRes = await fetch(`${baseUrl}/health`);
  assert.equal(nextRes.status, 200);
  assert.equal((await nextRes.json()).extraSolutionsParity.ok, false);
  assert.equal(activeCalls, 3);
});

