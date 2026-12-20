// 只读核对已归档的冻结范围、分批恢复回执、巡检和扫描结果。没有写入或恢复入口。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const hash = value => createHash('sha256').update(value).digest('hex');
const digest = value => hash(JSON.stringify(value));
const sha = /^[0-9a-f]{64}$/;
const count = value => {
  assert(Number.isSafeInteger(value) && value >= 0, '计数缺失或不合法');
  return value;
};

export function assessRecovery({ plan, freezeText, monitor, batches, scans }) {
  const freeze = JSON.parse(freezeText);
  const dispatch = monitor.checks.automationDispatch;
  const release = plan.release.MDNCompany;
  assert.match(release, sha);
  assert.equal(monitor.checks.strict4780.ontologyRelease, release);
  assert.equal(monitor.checks.strict4780.ok, true);
  assert.equal(freeze.mode, 'freeze');
  assert.equal(freeze.otherDrift, false);
  assert.equal(freeze.release.MDNCompany, release);
  assert.equal(freeze.plan, digest(plan));
  assert.equal(dispatch.freeze, hash(freezeText));
  assert.equal(dispatch.plan, freeze.plan);
  assert.equal(dispatch.drift, 0);
  const targets = plan.state.rules.filter(rule => rule.enabled === true && rule.machine === false);
  assert.deepEqual(targets.map(rule => rule.id), freeze.targets);
  const rules = targets.filter(rule => rule.ontology === 'MDNCompany');
  const byId = new Map(rules.map(rule => [rule.id, rule]));
  assert.equal(rules.length, 34);
  assert.equal(byId.size, 34);
  assert.equal(dispatch.expected, 34);
  const enabled = new Set();
  for (const batch of batches) {
    assert(batch.mode === 'thaw' && batch.verified === true && batch.outcome === 'committed');
    for (const target of batch.targets) {
      const rule = byId.get(target.id);
      assert(rule && !enabled.has(rule.id), '恢复回执重复或超出原冻结范围');
      assert.equal(target.from, rule.off);
      assert.equal(target.to, rule.on);
      enabled.add(rule.id);
    }
  }
  assert.equal(enabled.size, dispatch.enabled);
  assert.equal(scans.length, dispatch.held);
  assert.equal(enabled.size + scans.length, 34);
  const observations = rules.map(rule => {
    assert.match(rule.off, sha);
    assert.match(rule.on, sha);
    const on = enabled.has(rule.id);
    return [rule.id, rule.revision, on, on ? null : rule.off];
  });
  assert.equal(dispatch.stateDigest, digest(observations));
  const seen = new Set();
  let incomplete = 0, runs = 0, pending = 0, notifications = 0, canceled = 0;
  for (const scan of scans) {
    const rule = byId.get(scan.id);
    assert(rule && !enabled.has(scan.id) && !seen.has(scan.id), '扫描重复或范围不符');
    seen.add(scan.id);
    assert.equal(scan.pin, rule.off);
    assert.equal(scan.revision, rule.revision);
    assert.equal(scan.release, release);
    assert.match(scan.tip, /^[0-9]+$/);
    assert.equal(scan.tip, scans[0].tip);
    pending += count(scan.pending);
    canceled += count(scan.canceled);
    if (scan.complete !== true || !scan.pages.length) incomplete++;
    for (const [i, page] of scan.pages.entries()) {
      assert.equal(page.more, i < scan.pages.length - 1, '扫描分页不完整');
      runs += count(page.runs);
      notifications += count(page.notifications);
    }
  }
  return { decision: 'hold', canDispatch: false, release, observedAt: monitor.at, enabled: enabled.size,
    held: scans.length, incomplete, runs, notifications, pending, canceled };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [plan, freeze, monitor, scans, ...batches] = process.argv.slice(2);
  const read = file => readFileSync(file, 'utf8');
  const json = file => JSON.parse(read(file));
  const result = assessRecovery({ plan: json(plan), freezeText: read(freeze), monitor: json(monitor),
    batches: batches.map(json), scans: read(scans).trim().split(/\r?\n/).map(line => JSON.parse(line)) });
  console.log(JSON.stringify(result));
  process.exitCode = 2; // 保持冻结。输入不一致时抛错退出 1。
}
