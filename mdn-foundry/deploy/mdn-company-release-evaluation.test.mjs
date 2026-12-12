import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluationDigest, verifyCompanyTrial } from './mdn-company-release-evaluation.mjs';

const release = 'a'.repeat(64);
const trial = {
  cases: [{ name: 'Case', inputs: {}, evidence: [{ object: { type: 'Organization', id: 'synthetic' }, revision: 1 }] }],
  variants: [{ name: 'Variant', steps: [{ kind: 'check', name: 'Zero', function: 'Count', input: {}, path: [], equals: 0 }] }],
  metrics: [{ name: 'Count', function: 'Count', input: {}, path: [] }],
};
const report = {
  mode: 'offline',
  release,
  experimentDigest: evaluationDigest(trial),
  cases: [{
    name: 'Case',
    evidence: trial.cases[0].evidence,
    inputDigest: 'b'.repeat(64),
    variants: [{
      name: 'Variant',
      status: 'completed',
      steps: [{ name: 'Zero', operation: 'Count', status: 'completed', value: 0 }],
      metrics: { Count: 0 },
      changes: { conflicts: false },
    }],
  }],
};

test('receipts cover recorded checks, steps, case evidence and metrics', () => {
  assert.equal(verifyCompanyTrial(trial, report, release).length, 2);
});

for (const [name, alter, expected] of [
  ['different release', value => { value.release = 'c'.repeat(64); }, 'SCENARIO_REPORT_MISMATCH'],
  ['substituted experiment', value => { value.experimentDigest = 'c'.repeat(64); }, 'SCENARIO_REPORT_MISMATCH'],
  ['rewritten evidence', value => { value.cases[0].evidence[0].revision++; }, 'SCENARIO_CASE_MISMATCH'],
  ['missing branch', value => { value.cases[0].variants.pop(); }, 'SCENARIO_CASE_MISMATCH'],
  ['skipped check', value => { value.cases[0].variants[0].steps.pop(); }, 'SCENARIO_VARIANT_FAILED'],
  ['wrong business result', value => { value.cases[0].variants[0].steps[0].value = 1; }, 'SCENARIO_ASSERTION_FAILED'],
  ['missing metric', value => { delete value.cases[0].variants[0].metrics.Count; }, 'SCENARIO_METRICS_OR_CONFLICT_MISMATCH'],
  ['candidate conflicts', value => { value.cases[0].variants[0].changes.conflicts = true; }, 'SCENARIO_METRICS_OR_CONFLICT_MISMATCH'],
]) {
  test('rejects a report with ' + name, () => {
    const modified = structuredClone(report);
    alter(modified);
    assert.throws(() => verifyCompanyTrial(trial, modified, release), { message: expected });
  });
}
