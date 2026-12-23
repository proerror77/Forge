import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCandidate, scheduleEvidence, supportedUpgrade, trialEvidence } from './evaluate-personal-candidate.mjs';

const rows = ['contact-identities', 'interactions', 'evidence', 'subs-billing-evidence'].map((name, i) => ({
  id: String(i), name: 'personal-' + name + '-pipeline', version: '1.1.0', definition_digest: 'sha' + i,
  enabled: true, skip_unchanged: true, build_id: 'build' + i,
}));
const previous = { ...rows[0], id: 'old', version: '1.0.0', enabled: false };

function report() {
  return { release: 'target', experimentDigest: 'trial', cases: [{ variants: [
    ['SelfAttestedFulfillCommitment', 'commitmentFulfilled'],
    ['LightweightArchiveMatter', 'matterArchived'],
    ['PastEventAutoCompletePreservesFuture', 'futureEventConfirmed'],
    ['CompanyVsPersonalRoutingIsolation', 'futureEventConfirmed'],
  ].map(([name, metric]) => ({
    name, status: 'completed', steps: [{ status: 'completed' }], changes: { conflicts: false },
    metrics: { [metric]: true },
  })) }] };
}

test('only enabled latest pipelines with skipUnchanged and disabled older schedules pass', () => {
  const { checks, pipelines } = scheduleEvidence([previous, ...rows]);
  assert(checks.every(c => c.passed));
  assert.deepEqual(pipelines[previous.name], {
    pipelineId: '0', version: '1.1.0', definitionDigest: 'sha0', buildId: 'build0',
  });
  for (const input of [[{ ...previous, enabled: true }, ...rows],
    [{ ...rows[0], enabled: false }, ...rows.slice(1)], [{ ...rows[0], skip_unchanged: false }, ...rows.slice(1)]]) {
    assert(scheduleEvidence(input).checks.some(c => !c.passed));
  }
  assert.throws(() => scheduleEvidence(rows.slice(1)));
});

test('trial results must cover all four distinct variants and verify their actual outcomes', () => {
  assert(trialEvidence(report(), 'target').every(c => c.passed));
  assert.throws(() => trialEvidence(report(), 'stale'));
  const repeated = report();
  repeated.cases[0].variants[1] = repeated.cases[0].variants[2];
  assert.throws(() => trialEvidence(repeated, 'target'));
  for (const drift of [{ status: 'rejected' }, { changes: { conflicts: true } }, { steps: [] },
    { steps: [{ status: 'rejected' }] }, { metrics: { commitmentFulfilled: false } }]) {
    const input = report();
    Object.assign(input.cases[0].variants[0], drift);
    assert(!trialEvidence(input, 'target')[0].passed);
  }
});

function fixture(reverse, passed, failTelemetry = false, upgrade = supportedUpgrade('1.5.0', '1.6.0')) {
  const tx = {}, records = [];
  let inVariant = false;
  const pool = {
    schema: 'personal',
    async query(sql, args, client) {
      assert.equal(client, tx);
      if (sql.includes('function_invocations')) {
        assert.equal(inVariant, false);
        assert.deepEqual(args, ['measurement']);
        if (failTelemetry) throw Error('telemetry write failed');
        return { rowCount: 1 };
      }
      if (sql.includes('pipeline_definitions')) return { rows };
      if (sql.includes('evaluation_suites')) return { rows: [{ id: 'suite', revision: 6 }] };
      if (sql.includes('transaction_isolation')) return { rows: [{ isolation: 'serializable', release: 'live' }] };
      if (sql.includes('clock_timestamp')) return { rows: [{ at: new Date() }] };
      throw Error(sql);
    },
  };
  const prepared = {
    release: 'target', document: { id: 'PersonalLife', version: reverse ? upgrade.previous : upgrade.version },
    scoped: (_, scope) => scope,
  };
  const access = { principal: { owner: 'operator' }, require() {}, refresh(client) { assert.equal(client, tx); } };
  class CandidateBundles {
    getPolicy() {
      return [{ policy: 'personal-life-release-gate-v1', evaluatorKind: 'static_check' },
        { policy: 'personal-life-eval-suite-v1', evaluatorKind: 'agent_eval' }];
    }
    create(actor, model, input, client) {
      assert.equal(client, tx);
      assert.equal(input.ontologyRelease, model.release);
      return { bundleDigest: 'candidate' };
    }
    recordEvaluation(actor, model, input, client) {
      assert.equal(client, tx);
      assert.equal(input.bundleDigest, 'candidate');
      records.push(input);
    }
    evaluateGate(actor, model, bundleDigest, override, client) {
      assert.equal(client, tx);
      assert.equal(override, undefined);
      return { bundleDigest, passed };
    }
  }
  class FunctionInvocations {
    constructor(db) { this.db = db; }
  }
  class ScenarioEvaluations {
    constructor(db, actions, functions) {
      assert.equal(actions.functions, functions);
      this.functions = functions;
    }
    loadSuite(actor, model, id, revision, client) {
      assert.equal(client, tx);
      assert.equal(revision, 6);
      return { trial: report() };
    }
    trialReport(actor, model, trial, base) {
      return this.trialSnapshot(actor, model, async () => {
        inVariant = true;
        this.functions.invocations.db.query('INSERT INTO personal.function_invocations', ['measurement']).catch(() => {});
        await Promise.resolve();
        inVariant = false;
        return trial;
      }, base);
    }
  }
  const engine = async () => ({
    CandidateBundles, ScenarioEvaluations, FunctionInvocations, digest: () => 'sha',
    lockEdits(db, scope, owner, client) {
      assert.equal(client, tx);
      assert.deepEqual(scope, { base: 'live', client: tx });
    },
  });
  return { evaluate: () => evaluateCandidate({ tx, pool, access, prepared, reverse, engine, upgrade, capabilities: { actions: {}, functions: {} } }), records };
}

test('both upgrade and recovery pin the evaluated bundle in the publication transaction', async () => {
  for (const reverse of [false, true]) {
    const { evaluate, records } = fixture(reverse, true);
    assert.equal(await evaluate(), 'candidate');
    assert.deepEqual(records.map(r => r.checks.length), [2, 4]);
    assert.equal(records[1].summary.suiteRevision, 6);
    assert.equal(records[1].summary.trialBudgetMs, 15_000);
    assert.equal(records[1].evalSuiteDigest, 'trial');
    await assert.rejects(fixture(reverse, true, true).evaluate(), /telemetry write failed/);
    await assert.rejects(fixture(reverse, false).evaluate(), /bundle gate failed/);
  }
});

test('patch requires the same static and trial gates for 1.6.1 and recovery to 1.6.0', async () => {
  const patch = supportedUpgrade('1.6.0', '1.6.1');
  for (const reverse of [false, true]) {
    const { evaluate, records } = fixture(reverse, true, false, patch);
    assert.equal(await evaluate(), 'candidate');
    assert.deepEqual(records.map(r => r.checks.length), [2, 4]);
    assert.equal(records[1].summary.trialBudgetMs, 120_000);
    assert(Number.isFinite(records[1].summary.trialElapsedMs));
    await assert.rejects(fixture(reverse, false, false, patch).evaluate(), /bundle gate failed/);
    await assert.rejects(fixture(reverse, true, false, { previous: '1.5.0', version: '1.6.1' }).evaluate(), /Unsupported/);
  }
});

test('patch 1.6.2 requires the same static and trial gates and recovery to 1.6.1', async () => {
  const patch = supportedUpgrade('1.6.1', '1.6.2');
  assert.equal(patch.patch, true);
  assert.equal(patch.tag, '162');
  for (const reverse of [false, true]) {
    const { evaluate, records } = fixture(reverse, true, false, patch);
    assert.equal(await evaluate(), 'candidate');
    assert.deepEqual(records.map(r => r.checks.length), [2, 4]);
    assert.equal(records[1].summary.trialBudgetMs, 120_000);
    await assert.rejects(fixture(reverse, false, false, patch).evaluate(), /bundle gate failed/);
    await assert.rejects(fixture(reverse, true, false, { previous: '1.6.0', version: '1.6.2' }).evaluate(), /Unsupported/);
  }
});

test('patch 1.6.3 requires the same static and trial gates and recovery to 1.6.2', async () => {
  const patch = supportedUpgrade('1.6.2', '1.6.3');
  assert.equal(patch.patch, true);
  assert.equal(patch.tag, '163');
  for (const reverse of [false, true]) {
    const { evaluate, records } = fixture(reverse, true, false, patch);
    assert.equal(await evaluate(), 'candidate');
    assert.deepEqual(records.map(r => r.checks.length), [2, 4]);
    assert.equal(records[1].summary.trialBudgetMs, 120_000);
    await assert.rejects(fixture(reverse, false, false, patch).evaluate(), /bundle gate failed/);
    await assert.rejects(fixture(reverse, true, false, { previous: '1.6.1', version: '1.6.3' }).evaluate(), /Unsupported/);
  }
});

test('minor 1.7.0 requires scoped static and trial gates and recovery to 1.6.3', async () => {
  const upgrade = supportedUpgrade('1.6.3', '1.7.0');
  assert.equal(upgrade.patch, false);
  assert.equal(upgrade.scoped, true);
  assert.equal(upgrade.tag, '170');
  for (const reverse of [false, true]) {
    const { evaluate, records } = fixture(reverse, true, false, upgrade);
    assert.equal(await evaluate(), 'candidate');
    assert.deepEqual(records.map(r => r.checks.length), [2, 4]);
    assert.equal(records[1].summary.trialBudgetMs, 120_000);
    await assert.rejects(fixture(reverse, false, false, upgrade).evaluate(), /bundle gate failed/);
    await assert.rejects(fixture(reverse, true, false, { previous: '1.6.2', version: '1.7.0' }).evaluate(), /Unsupported/);
  }
});

test('minor 1.8.0 requires scoped static and trial gates and recovery to 1.7.0', async () => {
  const upgrade = supportedUpgrade('1.7.0', '1.8.0');
  assert.equal(upgrade.patch, false);
  assert.equal(upgrade.scoped, true);
  assert.equal(upgrade.tag, '180');
  for (const reverse of [false, true]) {
    const { evaluate, records } = fixture(reverse, true, false, upgrade);
    assert.equal(await evaluate(), 'candidate');
    assert.deepEqual(records.map(r => r.checks.length), [2, 4]);
    assert.equal(records[1].summary.trialBudgetMs, 120_000);
    await assert.rejects(fixture(reverse, false, false, upgrade).evaluate(), /bundle gate failed/);
    await assert.rejects(fixture(reverse, true, false, { previous: '1.6.3', version: '1.8.0' }).evaluate(), /Unsupported/);
  }
});
