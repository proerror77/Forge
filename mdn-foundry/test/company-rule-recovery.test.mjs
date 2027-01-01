import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { assessRecovery } from './company-rule-recovery.mjs';

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function fixture() {
  const release = hash('release');
  const rules = Array.from({ length: 34 }, (_, i) => ({
    id: 'rule-' + i, ontology: 'MDNCompany', revision: 2, enabled: true, machine: false,
    off: hash(['off', i]), on: hash(['on', i]),
  }));
  const plan = { release: { MDNCompany: release }, state: { rules } };
  const freeze = { mode: 'freeze', otherDrift: false, plan: hash(plan), release: plan.release, targets: rules.map(r => r.id) };
  const batches = [{ mode: 'thaw', verified: true, outcome: 'committed',
    targets: rules.slice(0, 7).map(r => ({ id: r.id, from: r.off, to: r.on })) }];
  const scans = rules.slice(7).map(r => ({ id: r.id, release, pin: r.off, revision: 2, complete: true,
    pages: [{ runs: 0, notifications: 0, more: false }], pending: 0, canceled: 0, tip: '5' }));
  const stateDigest = hash(rules.map((r, i) => [r.id, r.revision, i < 7, i < 7 ? null : r.off]));
  const monitor = { at: new Date().toISOString(), checks: { strict4780: { ok: true, ontologyRelease: release },
    automationDispatch: { expected: 34, held: 27, enabled: 7, drift: 0, stateDigest, plan: hash(plan), freeze: hash(freeze) } } };
  return { plan, freezeText: JSON.stringify(freeze), batches, scans, monitor };
}

test('零积压不授予恢复权限；未完成的扫描单列，历史取消不计为新任务', () => {
  const input = fixture();
  assert.equal(assessRecovery(input).canDispatch, false);
  input.scans[0].pages[0].runs = 66;
  input.scans[1].pending = 40;
  input.scans[2].canceled = 90;
  input.scans[3].complete = false;
  input.scans[3].pages = [];
  const result = assessRecovery(input);
  assert.deepEqual([result.decision, result.enabled, result.held, result.runs, result.pending, result.canceled, result.incomplete],
    ['hold', 7, 27, 66, 40, 90, 1]);
});

test('拒绝冻结清单、恢复凭据、版本、分页、水位和监控指纹不一致', () => {
  for (const mutate of [
    x => x.plan.state.rules.pop(),
    x => x.batches[0].verified = false,
    x => x.batches[0].targets[0].from = hash('wrong'),
    x => x.scans.pop(),
    x => x.scans[0] = x.scans[1],
    x => x.scans[0].release = hash('old'),
    x => x.scans[0].revision++,
    x => x.scans[0].tip = '3',
    x => x.scans[0].pages[0].more = true,
    x => x.scans[0].pages[0].runs = -1,
    x => x.monitor.checks.automationDispatch.stateDigest = hash('other'),
    x => x.monitor.checks.automationDispatch.drift = 1,
  ]) {
    const input = fixture();
    mutate(input);
    assert.throws(() => assessRecovery(input), String(mutate));
  }
});
