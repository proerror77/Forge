import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileMdnCompanyOntology, ontology } from '../ontology.mjs';
import {
  buildMdnCompanySolutionPackage,
  resolveDefaultFoundryEngineDir,
} from '../workshop/solution-package.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const MDN_FOUNDRY_DIR = resolve(THIS_DIR, '..');
const EXPECTED_V083_DEFINITION_DIGEST = 'c886a19dc29ac74051969597e43dd74b833f782549a251a0a95159b883518e6c';
const EXPECTED_V084_DEFINITION_DIGEST = '3e1d37d57fa0d3793847394f612760993cda5ba74047f81c378441fd86f21fcb';
const EXPECTED_V084_PACKAGE_DIGEST = '5a851b35ee94035b04ccca9efa20b6744bca8ae257e9a2bacbaea7c75091bb65';
const EXPECTED_IMPL_SHA256 = '883aa95f758c21c287f270739760ac8465a6597fef8b7d423d233ae03e491076';
const EXPECTED_MAIN_CORE_DIGEST = '719fa193705e753d110fb7b29c06356b0b0789e0b2a36a631d65c75b4b846930';
const EXPECTED_MAIN_RUNTIME_ID = '13fd9f9d8a2b36d150314e8a0ff716a85a11982ea935d0927533f199ca29072c';

const BLOCKED_PRODUCTION_PORTS = new Set(['4780', '4781', '4782', '8090', '8787', '5439']);

function assertSafeSyntheticDatabaseUrl(databaseUrl) {
  const url = new URL(databaseUrl);
  assert.equal(url.protocol, 'postgres:', 'MDN_TEST_DATABASE_URL must use postgres:');
  assert.equal(url.hostname, '127.0.0.1', 'MDN_TEST_DATABASE_URL must target loopback 127.0.0.1');
  assert.equal(url.password, 'synthetic-only', 'MDN_TEST_DATABASE_URL must use synthetic-only password');
  assert.notEqual(url.port, '5439', 'MDN_TEST_DATABASE_URL must never target production port 5439');
}

function buildV083BaselineDocument(v084Doc) {
  const doc = structuredClone(v084Doc);
  doc.version = '0.8.3';
  const outreachLog = doc.objectTypes.find(o => o.apiName === 'OutreachThreadStateLog');
  assert.ok(outreachLog?.machinery?.transitions, 'Expected OutreachThreadStateLog machinery transitions');
  outreachLog.machinery.transitions = outreachLog.machinery.transitions.filter(
    t => !(
      t.action === 'CheckOutreachSilence' &&
      ((t.from === 'awaiting_reply' && t.to === 'awaiting_reply') ||
        (t.from === 'follow_up_sent' && t.to === 'follow_up_sent'))
    ),
  );
  return doc;
}

function installFetchGuard(allowedOrigin) {
  const originalFetch = globalThis.fetch;
  let outboundAttempts = 0;
  const blockedUrls = [];
  globalThis.fetch = async (input, init) => {
    const rawUrl = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input?.url;
    const parsed = new URL(rawUrl);
    const isAllowed =
      parsed.origin === allowedOrigin &&
      parsed.hostname === '127.0.0.1' &&
      !BLOCKED_PRODUCTION_PORTS.has(parsed.port);
    if (!isAllowed) {
      outboundAttempts += 1;
      blockedUrls.push(parsed.href);
      throw new Error(`Blocked outbound fetch in isolated test: ${parsed.href}`);
    }
    return originalFetch(input, init);
  };
  return {
    get outboundAttempts() {
      return outboundAttempts;
    },
    get blockedUrls() {
      return blockedUrls;
    },
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

test('Forge 0.8.4 Option A1a preserves implementation SHA-256, runtimeId, exact self-loop transitions, and matrix alignment', async () => {
  const engineDir = resolveDefaultFoundryEngineDir();
  const { model, bundle } = await compileMdnCompanyOntology(engineDir);
  const pkg = await buildMdnCompanySolutionPackage({ engineDir });
  const implBytes = readFileSync(resolve(MDN_FOUNDRY_DIR, 'implementation.mjs'));
  const implSha256 = createHash('sha256').update(implBytes).digest('hex');

  const { implementationDigest } = await import(
    pathToFileURL(resolve(engineDir, 'packages/runtime/implementation.js')).href
  );
  const { computeOntologyRuntimeId } = await import(
    pathToFileURL(resolve(engineDir, 'packages/runtime/runtime-id.js')).href
  );
  const { Ontology } = await import(
    pathToFileURL(resolve(engineDir, 'packages/ontology/model.js')).href
  );

  assert.equal(ontology.version, '0.8.4');
  assert.equal(model.document.version, '0.8.4');
  assert.equal(bundle.digest, EXPECTED_V084_DEFINITION_DIGEST);
  assert.equal(pkg.version, '0.8.4');
  assert.equal(pkg.packageDigest, EXPECTED_V084_PACKAGE_DIGEST);
  assert.equal(implSha256, EXPECTED_IMPL_SHA256, 'implementation.mjs must stay byte-identical to 0.8.3');

  // Reconstructed 0.8.3 baseline must match the frozen signed 0.8.3 definitionDigest
  const v083Model = new Ontology(buildV083BaselineDocument(bundle.document));
  assert.equal(v083Model.digest, EXPECTED_V083_DEFINITION_DIGEST);

  // runtimeId depends solely on (engineCoreDigest, implementationSha256) so 0.8.3 === 0.8.4
  const coreDigest = implementationDigest();
  const runtimeId = computeOntologyRuntimeId(coreDigest, implSha256);
  if (coreDigest === EXPECTED_MAIN_CORE_DIGEST) {
    assert.equal(runtimeId, EXPECTED_MAIN_RUNTIME_ID);
  }

  // Exact OutreachThreadStateLog Machinery CheckOutreachSilence transitions
  const outreachLog = bundle.document.objectTypes.find(o => o.apiName === 'OutreachThreadStateLog');
  assert.ok(outreachLog, 'Expected OutreachThreadStateLog');
  const silenceTransitions = (outreachLog.machinery?.transitions ?? []).filter(
    t => t.action === 'CheckOutreachSilence',
  );
  assert.equal(
    silenceTransitions.every(t => t.execution?.subject === 'thread'),
    true,
    'Every CheckOutreachSilence transition must retain execution.subject = thread',
  );
  assert.deepEqual(
    silenceTransitions.map(t => `${t.from}->${t.to}`).sort(),
    [
      'awaiting_reply->awaiting_reply',
      'awaiting_reply->follow_up_due',
      'follow_up_sent->follow_up_due',
      'follow_up_sent->follow_up_sent',
    ],
  );
  // Negative contract guard: terminal / non-dwell states must never expose CheckOutreachSilence
  for (const forbiddenFrom of [null, 'replied', 'closed', 'dormant', 'follow_up_due', 'follow_up_proposed']) {
    assert.equal(
      silenceTransitions.some(t => t.from === forbiddenFrom),
      false,
      `CheckOutreachSilence must not have transition from ${String(forbiddenFrom)}`,
    );
  }

  // Permissions matrix metadata must stay synchronized with 0.8.4
  const matrix = JSON.parse(readFileSync(resolve(MDN_FOUNDRY_DIR, 'pa/mcp-permissions-matrix.json'), 'utf8'));
  assert.equal(matrix.ontology.id, 'MDNCompany');
  assert.equal(matrix.ontology.version, '0.8.4');
  assert.ok(matrix.ontology.supportedVersions.includes('0.8.3'));
  assert.ok(matrix.ontology.supportedVersions.includes('0.8.4'));
  assert.equal(matrix.ontology.definitionDigest, bundle.digest);
});

const databaseUrl = process.env.MDN_TEST_DATABASE_URL;
const skipPgReason = !databaseUrl
  ? 'Set MDN_TEST_DATABASE_URL=postgres://postgres:synthetic-only@127.0.0.1:<port>/postgres to run isolated PG17 E2E verification'
  : false;

test('Isolated Foundry + PG17 E2E: reproduces 0.8.3 D1 failure, verifies 0.8.3 -> 0.8.4 in-place upgrade, full outreach matrix, and 409 security guard', {
  skip: skipPgReason,
  timeout: 120_000,
}, async () => {
  assertSafeSyntheticDatabaseUrl(databaseUrl);
  const engineDir = resolveDefaultFoundryEngineDir();
  const fromEngine = rel => import(pathToFileURL(resolve(engineDir, rel)).href);

  const [
    { loadInstallation },
    { Database },
    { Metadata },
    { Automation },
    { Access, businessGrants, setGrants },
    { Objects },
    { createHostApp },
    { readConfig },
    { implementationDigest },
    { Ontology },
  ] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/database.js'),
    fromEngine('packages/runtime/metadata.js'),
    fromEngine('packages/runtime/automation.js'),
    fromEngine('packages/runtime/access.js'),
    fromEngine('packages/runtime/objects.js'),
    fromEngine('apps/gateway/host.js'),
    fromEngine('packages/core/config.js'),
    fromEngine('packages/runtime/implementation.js'),
    fromEngine('packages/ontology/model.js'),
  ]);

  const prevRuleRes = process.env.FOUNDRY_RULE_WORKFLOW_RESOLUTION;
  const prevRuleOnt = process.env.FOUNDRY_RULE_PUBLISHED_WORKFLOW_ONTOLOGIES;
  process.env.FOUNDRY_RULE_WORKFLOW_RESOLUTION = 'legacy';
  delete process.env.FOUNDRY_RULE_PUBLISHED_WORKFLOW_ONTOLOGIES;

  const fixtureDir = await mkdtemp(join(tmpdir(), 'mdn-outreach-selfloop-'));
  const implBytes = readFileSync(resolve(MDN_FOUNDRY_DIR, 'implementation.mjs'));
  const implSha256 = createHash('sha256').update(implBytes).digest('hex');
  const coreDigest = implementationDigest();

  const { bundle: v084Bundle } = await compileMdnCompanyOntology(engineDir);
  const v083Doc = buildV083BaselineDocument(v084Bundle.document);
  const v083Model = new Ontology(v083Doc);
  assert.equal(v083Model.digest, EXPECTED_V083_DEFINITION_DIGEST);

  async function writeInstallationFixture(subdir, ontBundle) {
    await writeFile(join(fixtureDir, `${subdir}-ontology.json`), JSON.stringify(ontBundle, null, 2) + '\n');
    await writeFile(join(fixtureDir, `${subdir}-implementation.mjs`), implBytes);
    const manifestPath = join(fixtureDir, `${subdir}-installation.json`);
    await writeFile(
      manifestPath,
      JSON.stringify({
        format: 'ontology-installation-v1',
        definition: `${subdir}-ontology.json`,
        definitionDigest: ontBundle.digest,
        implementation: { file: `${subdir}-implementation.mjs`, sha256: implSha256 },
      }, null, 2) + '\n',
    );
    return manifestPath;
  }

  const v083Pkg = {
    format: 'eigos-ontology-package-v1',
    ontology: 'MDNCompany',
    version: '0.8.3',
    digest: v083Model.digest,
    document: v083Doc,
  };
  const v083Manifest = await writeInstallationFixture('v083', v083Pkg);
  const v084Manifest = await writeInstallationFixture('v084', v084Bundle);
  const [v083Install, v084Install] = await Promise.all([
    loadInstallation(v083Manifest),
    loadInstallation(v084Manifest),
  ]);

  const v083RuntimeId = v083Install.runtimeId(coreDigest);
  const v084RuntimeId = v084Install.runtimeId(coreDigest);
  assert.equal(v084RuntimeId, v083RuntimeId, '0.8.3 and 0.8.4 must share identical runtimeId');
  if (coreDigest === EXPECTED_MAIN_CORE_DIGEST) {
    assert.equal(v084RuntimeId, EXPECTED_MAIN_RUNTIME_ID);
  }

  const schemasToDrop = [];
  const dbsToClose = [];
  const serversToClose = [];
  let fetchGuard;

  async function createSandboxHost(install, schemaPrefix) {
    const schema = `${schemaPrefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    schemasToDrop.push(schema);
    const db = new Database(databaseUrl, schema, install.runtimeId(coreDigest));
    dbsToClose.push(db);
    await db.initialize();
    const { model } = install;
    const capabilities = install.assemble(db);
    const metadata = new Metadata(db, model.document.id);
    const scopes = ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'];
    const principal = { owner: 'synthetic-outreach-owner', clientId: 'sonic-operator', scopes };
    const publisher = { owner: 'synthetic-outreach-publisher', scopes };
    await setGrants(db, publisher.owner, [
      { resource: model.document.id, permission: 'manage_definition' },
      { resource: model.document.id, permission: 'edit_definition' },
    ]);
    await setGrants(db, principal.owner, [
      ...businessGrants(model),
      { resource: model.document.id, permission: 'manage_definition' },
      { resource: model.document.id, permission: 'edit_definition' },
    ]);
    const publisherAccess = await Access.load(db, publisher);
    const operatorAccess = await Access.load(db, principal);
    const active = await metadata.publish(model.document, capabilities, publisherAccess);

    const token = 'synthetic-outreach-operator-token';
    const config = readConfig({
      DATABASE_URL: databaseUrl,
      EIGOS_AUTH_MODE: 'development',
      EIGOS_DEV_TOKEN: 'synthetic-dev-token-for-outreach-e2e'.repeat(2),
      PUBLIC_URL: 'http://127.0.0.1',
    });
    const host = createHostApp(
      config,
      db,
      capabilities,
      model.document.id,
      async candidateToken => (candidateToken === token ? principal : undefined),
    );
    const server = host.app.listen(0, '127.0.0.1');
    serversToClose.push(server);
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const automation = new Automation(db, metadata, capabilities.actions);

    async function callHttp(path, body) {
      const res = await fetch(`${origin}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          connection: 'close',
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      return { status: res.status, ok: res.ok, data };
    }

    async function svc(name, body = {}) {
      const r = await callHttp(`/ontology/services/${name}`, body);
      assert.equal(r.ok, true, `Service ${name} failed HTTP ${r.status}: ${JSON.stringify(r.data)}`);
      return r.data;
    }

    async function act(action, input, requestId = randomUUID()) {
      const r = await callHttp('/ontology/actions', { action, requestId, input });
      assert.equal(r.ok, true, `Action ${action} failed HTTP ${r.status}: ${JSON.stringify(r.data)}`);
      return r.data;
    }

    async function scanAllRules() {
      for (let i = 0; i < 64; i += 1) {
        const proc = await automation.scanProcessRules(true);
        const obj = await automation.scanObjectRules(true);
        if (!proc && !obj) return;
      }
      throw new Error('Rule scanning did not converge');
    }

    async function drainDueRuns() {
      let ran = 0;
      for (let i = 0; i < 128; i += 1) {
        const didRun = await automation.runOne();
        if (!didRun) break;
        ran += 1;
      }
      return ran;
    }

    async function advancePendingRuns(ruleIds, objectIds = null) {
      if (objectIds) {
        await db.query(
          `UPDATE ${db.schema}.workflow_runs
             SET available_at = now() - interval '1 second'
           WHERE state = 'pending'
             AND (process_trigger->>'ruleId') = ANY($1::text[])
             AND (object_ref->>'id') = ANY($2::text[])`,
          [ruleIds, objectIds],
        );
      } else {
        await db.query(
          `UPDATE ${db.schema}.workflow_runs
             SET available_at = now() - interval '1 second'
           WHERE state = 'pending'
             AND (process_trigger->>'ruleId') = ANY($1::text[])`,
          [ruleIds],
        );
      }
    }

    async function getRunsForObject(objectId) {
      const { rows } = await db.query(
        `SELECT id,
                process_trigger->>'ruleId' AS rule_id,
                workflow_id,
                state,
                attempts,
                error,
                available_at
           FROM ${db.schema}.workflow_runs
          WHERE object_ref->>'id' = $1
          ORDER BY created_at ASC, id ASC`,
        [objectId],
      );
      return rows;
    }

    return {
      db,
      schema,
      metadata,
      capabilities,
      publisherAccess,
      operatorAccess,
      active,
      origin,
      automation,
      callHttp,
      svc,
      act,
      scanAllRules,
      drainDueRuns,
      advancePendingRuns,
      getRunsForObject,
    };
  }

  try {
    // -------------------------------------------------------------------------
    // Phase 1: Confirm exact 0.8.3 baseline reproduces HTTP 409 -> state='failed'
    // -------------------------------------------------------------------------
    const repro = await createSandboxHost(v083Install, 'eigos_outreach_repro083');
    fetchGuard = installFetchGuard(repro.origin);
    try {
      const ownerRef = { type: 'Person', id: 'person-owner-repro' };
      await new Objects(repro.db, repro.active, repro.operatorAccess).create(ownerRef, {
        id: ownerRef.id,
        name: 'Synthetic Owner',
      });
      const d1Rule083 = await repro.svc('save_rule', {
        name: 'OutreachAwaitingReplyD1DwellRule',
        enabled: true,
        process: { type: 'OutreachThreadStateLog', to: 'awaiting_reply', dwellSeconds: 86400 },
        effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
      });
      const created = await repro.act('UpsertOutreachThread', {
        channel: 'wechat',
        threadRef: 'repro-083-null-followup',
        peerLabel: 'Social Lead 083',
        peerFingerprint: 'xhs:repro-083',
        subject: 'Synthetic social lead without nextFollowUpAt',
        direction: 'outbound',
        forceReplyState: 'awaiting_reply',
        sourceSystem: 'xiaohongshu',
        ownerPerson: ownerRef,
      });
      const threadId = created.id;
      assert.ok(typeof threadId === 'string' && threadId.startsWith('outreach-'), `Unexpected action receipt: ${JSON.stringify(created)}`);
      await repro.scanAllRules();
      await repro.advancePendingRuns([d1Rule083.id], [threadId]);
      await repro.drainDueRuns();
      const runs = await repro.getRunsForObject(threadId);
      assert.equal(runs.length, 1);
      assert.equal(runs[0].state, 'failed', '0.8.3 baseline must reproduce state=failed on null nextFollowUpAt');
      assert.equal(runs[0].attempts, 1);
      assert.equal(fetchGuard.outboundAttempts, 0);
    } finally {
      fetchGuard.restore();
      fetchGuard = null;
    }

    // -------------------------------------------------------------------------
    // Phase 2: 0.8.3 -> 0.8.4 in-place projection upgrade + Full Outreach Matrix
    // -------------------------------------------------------------------------
    const env = await createSandboxHost(v083Install, 'eigos_outreach_v084');
    fetchGuard = installFetchGuard(env.origin);
    try {
      const ownerRef = { type: 'Person', id: 'person-owner-v084' };
      await new Objects(env.db, env.active, env.operatorAccess).create(ownerRef, {
        id: ownerRef.id,
        name: 'Synthetic Owner v084',
      });

      // Provision all outreach workflow + rules ON 0.8.3 BEFORE upgrading to 0.8.4
      const proposalWorkflow = await env.svc('save_workflow', {
        name: 'OutreachFollowUpProposalWorkflow',
        description: 'Synthetic isolated proposal workflow mirroring activate-v051-rules.mjs',
        steps: [],
        proposal: {
          name: 'OutreachFollowUpProposal',
          goal: 'Synthetic test proposal goal',
          actions: ['ProposeOutreachFollowUp'],
          functions: ['GetOutreachFollowUpContext'],
          reviewers: ['sonic-reviewer'],
          validation: {
            function: 'ValidateOutreachFollowUpProposal',
            objectParameter: 'thread',
          },
          mergeAction: 'MergeOutreachFollowUpProposal',
          mergeObjectParameter: 'thread',
          maxToolCalls: 4,
          timeoutSeconds: 86400,
        },
      });
      const dueFollowUpRule = await env.svc('save_rule', {
        name: 'DueOutreachFollowUpRule',
        enabled: true,
        workflow: proposalWorkflow.id,
        query: { type: 'OutreachThread', where: { replyState: 'follow_up_due' } },
      });
      const d1Rule = await env.svc('save_rule', {
        name: 'OutreachAwaitingReplyD1DwellRule',
        enabled: true,
        process: { type: 'OutreachThreadStateLog', to: 'awaiting_reply', dwellSeconds: 86400 },
        effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
      });
      const d3Rule = await env.svc('save_rule', {
        name: 'OutreachAwaitingReplyD3DwellRule',
        enabled: true,
        process: { type: 'OutreachThreadStateLog', to: 'awaiting_reply', dwellSeconds: 259200 },
        effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
      });
      const d2FollowUpRule = await env.svc('save_rule', {
        name: 'OutreachFollowUpSentD2DwellRule',
        enabled: true,
        process: { type: 'OutreachThreadStateLog', to: 'follow_up_sent', dwellSeconds: 172800 },
        effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
      });
      const d5FollowUpRule = await env.svc('save_rule', {
        name: 'OutreachFollowUpSentD5DwellRule',
        enabled: true,
        process: { type: 'OutreachThreadStateLog', to: 'follow_up_sent', dwellSeconds: 432000 },
        effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
      });

      const beforeUpgrade = await env.metadata.active();
      assert.equal(beforeUpgrade.document.version, '0.8.3');
      assert.equal(beforeUpgrade.digest, EXPECTED_V083_DEFINITION_DIGEST);

      // Perform real in-place upgrade 0.8.3 -> 0.8.4 WITHOUT resaving any rules
      const v084Active = await env.metadata.publish(
        v084Install.model.document,
        v084Install.assemble(env.db),
        env.publisherAccess,
      );
      assert.equal(v084Active.document.version, '0.8.4');
      assert.equal(v084Active.digest, EXPECTED_V084_DEFINITION_DIGEST);
      assert.notEqual(v084Active.release, beforeUpgrade.release);
      assert.equal(v084Active.runtimeId, beforeUpgrade.runtimeId, 'runtimeId must remain unchanged across 0.8.3 -> 0.8.4');
      assert.equal(
        v084Active.projection,
        beforeUpgrade.projection,
        '0.8.3 -> 0.8.4 must reuse projection in-place',
      );

      const savedRulesAfterUpgrade = (await env.svc('rules', {})).items;
      assert.equal(savedRulesAfterUpgrade.length, 5);
      assert.ok(savedRulesAfterUpgrade.some(r => r.id === dueFollowUpRule.id));
      for (const r of savedRulesAfterUpgrade) {
        assert.equal(r.enabled, true, `Rule ${r.name} must remain enabled after in-place upgrade`);
        assert.equal(r.error ?? null, null, `Rule ${r.name} must have null error after in-place upgrade`);
      }

      const readThread = id => env.svc('read_object', { object: { type: 'OutreachThread', id } });
      const DAY_MS = 86_400_000;
      const nowMs = Date.now();

      // Helper to create a thread in awaiting_reply with explicit nextFollowUpAt (or null)
      async function createAwaitingReplyThread(key, nextFollowUpMs) {
        const input = {
          channel: nextFollowUpMs === null ? 'wechat' : 'feishu_mail',
          threadRef: key,
          peerLabel: `Peer ${key}`,
          peerFingerprint: `fp:${key}`,
          subject: `Subject ${key}`,
          direction: 'outbound',
          ...(nextFollowUpMs === null ? { sourceSystem: 'xiaohongshu' } : {}),
          ownerPerson: ownerRef,
        };
        if (nextFollowUpMs === null) {
          input.forceReplyState = 'awaiting_reply';
        } else {
          // UpsertOutreachThread computes nextFollowUpAt = lastOutboundAt + 3d for standard initial outbound
          input.lastOutboundAt = new Date(nextFollowUpMs - 3 * DAY_MS).toISOString();
        }
        const res = await env.act('UpsertOutreachThread', input);
        const obj = await readThread(res.id);
        assert.equal(obj.properties.replyState, 'awaiting_reply');
        if (nextFollowUpMs === null) {
          assert.equal(obj.properties.nextFollowUpAt ?? null, null);
        } else {
          assert.equal(Date.parse(obj.properties.nextFollowUpAt), nextFollowUpMs);
        }
        return obj.ref.id;
      }

      // Helper to create a thread in follow_up_sent with explicit nextFollowUpAt (or null)
      async function createFollowUpSentThread(key, nextFollowUpMs) {
        const res = await env.act('UpsertOutreachThread', {
          channel: 'feishu_mail',
          threadRef: key,
          peerLabel: `Peer ${key}`,
          peerFingerprint: `fp:${key}`,
          subject: `Subject ${key}`,
          direction: 'outbound',
          forceReplyState: 'follow_up_sent',
          ownerPerson: ownerRef,
        });
        const threadId = res.id;
        if (nextFollowUpMs !== null) {
          const current = await readThread(threadId);
          const graph = new Objects(env.db, v084Active, env.operatorAccess);
          await graph.edit({ type: 'OutreachThread', id: threadId }, current.revision, {
            nextFollowUpAt: new Date(nextFollowUpMs).toISOString(),
          });
        }
        const obj = await readThread(threadId);
        assert.equal(obj.properties.replyState, 'follow_up_sent');
        if (nextFollowUpMs === null) {
          assert.equal(obj.properties.nextFollowUpAt ?? null, null);
        } else {
          assert.equal(Date.parse(obj.properties.nextFollowUpAt), nextFollowUpMs);
        }
        return threadId;
      }

      // --- Case 1: awaiting_reply + nextFollowUpAt = null (social lead) ---
      const case1Id = await createAwaitingReplyThread('case1-social-null', null);

      // --- Case 2a: awaiting_reply + standard D+3 future nextFollowUpAt (T0 + 3d) ---
      const case2aDueMs = nowMs + 3 * DAY_MS;
      const case2aId = await createAwaitingReplyThread('case2a-d3-lifecycle', case2aDueMs);

      // --- Case 2b: awaiting_reply + far-future nextFollowUpAt (T0 + 5d) ---
      const case2bDueMs = nowMs + 5 * DAY_MS;
      const case2bId = await createAwaitingReplyThread('case2b-future-5d', case2bDueMs);

      // --- Case 3: awaiting_reply + already due (T0 - 1d) ---
      const case3Id = await createAwaitingReplyThread('case3-due-now', nowMs - DAY_MS);

      // --- Case 4: early replied before D1/D3 fire ---
      const case4Id = await createAwaitingReplyThread('case4-early-replied', nowMs - DAY_MS);

      // --- Case 5a: follow_up_sent + nextFollowUpAt = null ---
      const case5aId = await createFollowUpSentThread('case5a-followup-null', null);

      // --- Case 5b: follow_up_sent + future nextFollowUpAt (T0 + 7d) ---
      const case5bDueMs = nowMs + 7 * DAY_MS;
      const case5bId = await createFollowUpSentThread('case5b-followup-7d', case5bDueMs);

      // --- Case 5c: follow_up_sent + already due (T0 - 1d) ---
      const case5cId = await createFollowUpSentThread('case5c-followup-due', nowMs - DAY_MS);

      // Scan process rules so all initial D1/D3/D2/D5 pending runs are enqueued
      await env.scanAllRules();

      // Case 4 replies BEFORE D1/D3 become due
      await env.act('UpsertOutreachThread', {
        channel: 'feishu_mail',
        threadRef: 'case4-early-replied',
        peerLabel: 'Peer case4-early-replied',
        peerFingerprint: 'fp:case4-early-replied',
        subject: 'Subject case4-early-replied',
        direction: 'inbound',
        lastInboundAt: new Date(Date.now() + 1000).toISOString(),
        ownerPerson: ownerRef,
      });
      assert.equal((await readThread(case4Id)).properties.replyState, 'replied');

      // Fire D1 (awaiting_reply) and D2 (follow_up_sent) FIRST
      await env.advancePendingRuns([d1Rule.id, d2FollowUpRule.id]);
      await env.drainDueRuns();
      await env.scanAllRules();
      await env.drainDueRuns();

      // Verify Case 2a BEFORE its nextFollowUpAt expires: D1 completed as no-op, state stays awaiting_reply, D3 still pending!
      const case2aAfterD1 = await readThread(case2aId);
      assert.equal(case2aAfterD1.properties.replyState, 'awaiting_reply');
      assert.equal(case2aAfterD1.revision, 1, 'No-op D1 must not increment revision');
      const case2aRunsAfterD1 = await env.getRunsForObject(case2aId);
      assert.equal(case2aRunsAfterD1.find(r => r.rule_id === d1Rule.id)?.state, 'completed');
      assert.equal(case2aRunsAfterD1.find(r => r.rule_id === d1Rule.id)?.error, null);
      assert.equal(case2aRunsAfterD1.find(r => r.rule_id === d3Rule.id)?.state, 'pending');
      assert.equal(case2aRunsAfterD1.filter(r => r.workflow_id === proposalWorkflow.id).length, 0);

      // Simulate T+72h arrival for Case 2a (without altering replyState or process log sequence)
      // so the pending D3 dwell run fires CheckOutreachSilence when nextFollowUpAt <= now.
      await new Objects(env.db, v084Active, env.operatorAccess).edit(
        { type: 'OutreachThread', id: case2aId },
        case2aAfterD1.revision,
        { nextFollowUpAt: new Date(Date.now() - 60_000).toISOString() },
      );

      // Now fire D3 (awaiting_reply) and D5 (follow_up_sent)
      await env.advancePendingRuns([d3Rule.id, d5FollowUpRule.id]);
      await env.drainDueRuns();
      await env.scanAllRules();
      await env.drainDueRuns();

      // Assertions for Case 1 (awaiting_reply + null)
      const case1Obj = await readThread(case1Id);
      assert.equal(case1Obj.properties.replyState, 'awaiting_reply');
      assert.equal(case1Obj.revision, 1);
      const case1Logs = await env.svc('follow_links', {
        object: { type: 'OutreachThread', id: case1Id },
        link: 'replyStateLogs',
      });
      assert.equal(case1Logs.length, 1, 'No-op CheckOutreachSilence self-loops must not pollute OutreachThreadStateLog');
      const case1Runs = await env.getRunsForObject(case1Id);
      assert.equal(case1Runs.length, 2, 'No-op D1/D3 must not re-enqueue additional dwell runs');
      assert.equal(case1Runs.find(r => r.rule_id === d1Rule.id)?.state, 'completed');
      assert.equal(case1Runs.find(r => r.rule_id === d1Rule.id)?.error, null);
      assert.equal(case1Runs.find(r => r.rule_id === d3Rule.id)?.state, 'completed');
      assert.equal(case1Runs.find(r => r.rule_id === d3Rule.id)?.error, null);
      assert.equal(case1Runs.filter(r => r.workflow_id === proposalWorkflow.id).length, 0);

      // Assertions for Case 2a (D+3 lifecycle: D1 no-op -> D3 due -> follow_up_due + proposal workflow)
      const case2aFinal = await readThread(case2aId);
      assert.equal(case2aFinal.properties.replyState, 'follow_up_due');
      const case2aRuns = await env.getRunsForObject(case2aId);
      assert.equal(case2aRuns.find(r => r.rule_id === d1Rule.id)?.state, 'completed');
      assert.equal(case2aRuns.find(r => r.rule_id === d3Rule.id)?.state, 'completed');
      assert.equal(case2aRuns.filter(r => r.workflow_id === proposalWorkflow.id).length, 1);

      // Assertions for Case 2b (future +5d: D1/D3 completed as no-op -> reconciler CheckOutreachSilence at +5d+1h transitions to follow_up_due)
      assert.equal((await readThread(case2bId)).properties.replyState, 'awaiting_reply');
      assert.equal((await readThread(case2bId)).revision, 1);
      const case2bRunsBeforeReconcile = await env.getRunsForObject(case2bId);
      assert.equal(case2bRunsBeforeReconcile.find(r => r.rule_id === d1Rule.id)?.state, 'completed');
      assert.equal(case2bRunsBeforeReconcile.find(r => r.rule_id === d3Rule.id)?.state, 'completed');
      assert.equal(case2bRunsBeforeReconcile.filter(r => r.workflow_id === proposalWorkflow.id).length, 0);
      await env.act('CheckOutreachSilence', {
        thread: { type: 'OutreachThread', id: case2bId },
        asOfIso: new Date(case2bDueMs + 3_600_000).toISOString(),
      });
      assert.equal((await readThread(case2bId)).properties.replyState, 'follow_up_due');
      await env.scanAllRules();
      await env.drainDueRuns();
      assert.equal((await env.getRunsForObject(case2bId)).filter(r => r.workflow_id === proposalWorkflow.id).length, 1);

      // Assertions for Case 3 (due awaiting_reply: D1 -> follow_up_due + 1 proposal; D3 auto-canceled)
      assert.equal((await readThread(case3Id)).properties.replyState, 'follow_up_due');
      const case3Runs = await env.getRunsForObject(case3Id);
      assert.equal(case3Runs.find(r => r.rule_id === d1Rule.id)?.state, 'completed');
      assert.equal(case3Runs.find(r => r.rule_id === d3Rule.id)?.state, 'canceled');
      assert.equal(case3Runs.filter(r => r.workflow_id === proposalWorkflow.id).length, 1);

      // Assertions for Case 4 (early replied: D1/D3 auto-canceled, 0 follow-up proposals, stays replied)
      assert.equal((await readThread(case4Id)).properties.replyState, 'replied');
      const case4Runs = await env.getRunsForObject(case4Id);
      assert.equal(case4Runs.find(r => r.rule_id === d1Rule.id)?.state, 'canceled');
      assert.equal(case4Runs.find(r => r.rule_id === d3Rule.id)?.state, 'canceled');
      assert.equal(case4Runs.filter(r => r.workflow_id === proposalWorkflow.id).length, 0);

      // Assertions for Case 5a (follow_up_sent + null: D2/D5 completed as no-op, stays follow_up_sent)
      assert.equal((await readThread(case5aId)).properties.replyState, 'follow_up_sent');
      assert.equal((await readThread(case5aId)).revision, 1);
      const case5aLogs = await env.svc('follow_links', {
        object: { type: 'OutreachThread', id: case5aId },
        link: 'replyStateLogs',
      });
      assert.equal(case5aLogs.length, 1, 'No-op follow_up_sent self-loops must not pollute OutreachThreadStateLog');
      const case5aRuns = await env.getRunsForObject(case5aId);
      assert.equal(case5aRuns.length, 2, 'No-op D2/D5 must not re-enqueue additional dwell runs');
      assert.equal(case5aRuns.find(r => r.rule_id === d2FollowUpRule.id)?.state, 'completed');
      assert.equal(case5aRuns.find(r => r.rule_id === d5FollowUpRule.id)?.state, 'completed');
      assert.equal(case5aRuns.filter(r => r.workflow_id === proposalWorkflow.id).length, 0);

      // Assertions for Case 5b (follow_up_sent + future +7d: D2/D5 completed no-op -> reconciler transitions to follow_up_due)
      const case5bBeforeReconcile = await readThread(case5bId);
      assert.equal(case5bBeforeReconcile.properties.replyState, 'follow_up_sent');
      assert.equal(case5bBeforeReconcile.revision, 2, 'No-op D2/D5 must not increment revision on future follow_up_sent');
      const case5bRunsBeforeReconcile = await env.getRunsForObject(case5bId);
      assert.equal(case5bRunsBeforeReconcile.find(r => r.rule_id === d2FollowUpRule.id)?.state, 'completed');
      assert.equal(case5bRunsBeforeReconcile.find(r => r.rule_id === d5FollowUpRule.id)?.state, 'completed');
      assert.equal(case5bRunsBeforeReconcile.filter(r => r.workflow_id === proposalWorkflow.id).length, 0);
      await env.act('CheckOutreachSilence', {
        thread: { type: 'OutreachThread', id: case5bId },
        asOfIso: new Date(case5bDueMs + 3_600_000).toISOString(),
      });
      assert.equal((await readThread(case5bId)).properties.replyState, 'follow_up_due');
      await env.scanAllRules();
      await env.drainDueRuns();
      assert.equal((await env.getRunsForObject(case5bId)).filter(r => r.workflow_id === proposalWorkflow.id).length, 1);

      // Assertions for Case 5c (due follow_up_sent: D2 -> follow_up_due + 1 proposal; D5 auto-canceled)
      assert.equal((await readThread(case5cId)).properties.replyState, 'follow_up_due');
      const case5cRuns = await env.getRunsForObject(case5cId);
      assert.equal(case5cRuns.find(r => r.rule_id === d2FollowUpRule.id)?.state, 'completed');
      assert.equal(case5cRuns.find(r => r.rule_id === d5FollowUpRule.id)?.state, 'canceled');
      assert.equal(case5cRuns.filter(r => r.workflow_id === proposalWorkflow.id).length, 1);

      // --- Negative Machinery Security Guard Regression: replied & closed MUST still return 409 ---
      const repliedDirect = await env.callHttp('/ontology/actions', {
        action: 'CheckOutreachSilence',
        requestId: randomUUID(),
        input: { thread: { type: 'OutreachThread', id: case4Id } },
      });
      assert.equal(repliedDirect.status, 409, `Expected 409 on replied thread, got ${JSON.stringify(repliedDirect)}`);
      assert.match(String(repliedDirect.data?.error ?? ''), /Machinery transition/i);

      const closedRes = await env.act('UpsertOutreachThread', {
        channel: 'feishu_mail',
        threadRef: 'case-closed-guard',
        peerLabel: 'Closed Peer',
        peerFingerprint: 'fp:closed-guard',
        subject: 'Closed thread guard check',
        direction: 'outbound',
        forceReplyState: 'closed',
        ownerPerson: ownerRef,
      });
      const closedDirect = await env.callHttp('/ontology/actions', {
        action: 'CheckOutreachSilence',
        requestId: randomUUID(),
        input: { thread: { type: 'OutreachThread', id: closedRes.id } },
      });
      assert.equal(closedDirect.status, 409, `Expected 409 on closed thread, got ${JSON.stringify(closedDirect)}`);
      assert.match(String(closedDirect.data?.error ?? ''), /Machinery transition/i);

      // --- Global Invariants on 0.8.4 ---
      const { rows: stateSummary } = await env.db.query(
        `SELECT state, count(*)::int AS count FROM ${env.db.schema}.workflow_runs GROUP BY state ORDER BY state`,
      );
      const failedCount = stateSummary.find(r => r.state === 'failed')?.count ?? 0;
      assert.equal(failedCount, 0, `Expected 0 failed workflow_runs on 0.8.4, got ${JSON.stringify(stateSummary)}`);

      const { rows: [effectsRow] } = await env.db.query(
        `SELECT count(*)::int AS count FROM ${env.db.schema}.action_effects`,
      );
      assert.equal(effectsRow.count, 0, 'Expected 0 action_effects in isolated outreach matrix');
      assert.equal(fetchGuard.outboundAttempts, 0, `Unexpected outbound fetches: ${JSON.stringify(fetchGuard.blockedUrls)}`);
    } finally {
      fetchGuard.restore();
      fetchGuard = null;
    }
  } finally {
    if (fetchGuard) fetchGuard.restore();
    if (prevRuleRes === undefined) delete process.env.FOUNDRY_RULE_WORKFLOW_RESOLUTION;
    else process.env.FOUNDRY_RULE_WORKFLOW_RESOLUTION = prevRuleRes;
    if (prevRuleOnt === undefined) delete process.env.FOUNDRY_RULE_PUBLISHED_WORKFLOW_ONTOLOGIES;
    else process.env.FOUNDRY_RULE_PUBLISHED_WORKFLOW_ONTOLOGIES = prevRuleOnt;

    for (const server of serversToClose.reverse()) {
      await new Promise(resolveClose => server.close(resolveClose));
    }
    for (let i = dbsToClose.length - 1; i >= 0; i -= 1) {
      const db = dbsToClose[i];
      const schema = schemasToDrop[i];
      try {
        await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await db.close();
      }
    }
    await rm(fixtureDir, { recursive: true, force: true });
  }
});
