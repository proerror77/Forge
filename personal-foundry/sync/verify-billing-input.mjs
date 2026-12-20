#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBillingMessages, billingFailure } from './run-life-automation.mjs';
import { personalRowsCsv } from './personal-pipeline-ingest.mjs';

const DAY_MS = 86400000;
export async function verifyBillingSnapshot(options = {}) {
  const { priorBilling, collectedAt = new Date().toISOString() } = options;
  const through = Date.parse(collectedAt);
  const anchor = priorBilling == null ? null : Date.parse(priorBilling);
  if (!Number.isFinite(through) || (anchor !== null && (!Number.isFinite(anchor) || anchor >= through)))
    throw new Error('账单连续采集锚点无效');
  // 完整回扫供独立对账。确认过的时间点向前重叠一天，跨天漏跑不丢弃中间区间。
  const { messages, coverage } = await readBillingMessages({ ...options, fullScan: true, afterSeconds: null });
  const from = (anchor ?? through) - DAY_MS;
  const timestamp = m => /^\d{1,15}$/.test(String(m.internalDate)) ? Number(m.internalDate) : NaN;
  const failures = messages.filter(billingFailure);
  const historical = failures.filter(m => timestamp(m) < from);
  const summary = { ...coverage, priorVerifiedAt: priorBilling ?? null, through: collectedAt,
    queryFrom: new Date(from).toISOString(), historicalCandidates: historical.length,
    periodCandidates: failures.length - historical.length, continuous: false };
  const fail = reason => { throw Object.assign(new Error(reason), { coverage: summary }); };
  if (anchor !== null) {
    if (messages.some(m => !(timestamp(m) > 0))) fail('账单区间时间未核实');
    const afterSeconds = Math.floor(from / 1000) - 1;
    const overlap = await readBillingMessages({ ...options, fullScan: true, afterSeconds });
    const expected = messages.filter(m => timestamp(m) >= from);
    const actual = new Map(overlap.messages.map(m => [m.id, m]));
    if (overlap.messages.some(m => !(timestamp(m) > 0)) ||
        expected.length !== overlap.messages.filter(m => timestamp(m) >= from).length ||
        expected.some(m => JSON.stringify(actual.get(m.id)) !== JSON.stringify(m))) fail('账单覆盖断档');
    summary.overlapPages = overlap.coverage.pages;
    summary.overlapMessages = overlap.messages.length;
    summary.overlapDigest = overlap.coverage.idDigest;
  }
  // 从未确证过全量水位时，历史候选必须单列，不能仅靠最近一天为空推进。
  if (anchor === null && historical.length) fail('账单历史覆盖待核实');
  if (summary.periodCandidates) fail('检出扣费失败候选，不能证明空批次');
  summary.continuous = true;
  return { complete: true, confirmedEmpty: true, rows: 0, csv: personalRowsCsv([]), coverage: summary };
}

const codes = new Map([
  ['账单连续采集锚点无效', 'BILLING_ANCHOR_INVALID'],
  ['账单区间时间未核实', 'BILLING_TIME_UNVERIFIED'],
  ['账单覆盖断档', 'BILLING_COVERAGE_GAP'],
  ['账单历史覆盖待核实', 'BILLING_HISTORY_UNVERIFIED'],
  ['检出扣费失败候选，不能证明空批次', 'BILLING_CANDIDATE_PRESENT'],
  ['实际文件与采集结果或绑定不一致', 'SNAPSHOT_MISMATCH'],
  ['采集期间发布版本未通过核验', 'RELEASE_MISMATCH'],
]);
export function billingFailureCode(error) {
  if (error?.message?.startsWith('Gmail 元数据')) return 'BILLING_METADATA_FAILED';
  if (error?.message?.startsWith('Gmail ')) return 'BILLING_LIST_INCOMPLETE';
  return codes.get(error?.message) ?? 'BILLING_UNVERIFIED';
}

async function main(args) {
  if (args.length && (args.length !== 1 || args[0] !== '--publish')) throw new Error('参数无效');
  const local = new URL('./collector-receipt.mjs', import.meta.url);
  const { collectVerifiedInput, withPinnedRelease } = await import(
    existsSync(local) ? local : new URL('../../mdn-foundry/sync/collector-receipt.mjs', import.meta.url));
  const home = resolve(process.env.MDN_PERSONAL_HOME ?? join(homedir(), '.mdn-personal'));
  return collectVerifiedInput(home, 'billing', ({ release, priorBilling, collectedAt }) =>
    withPinnedRelease('http://127.0.0.1:4781', release, () => verifyBillingSnapshot({ priorBilling, collectedAt })), { publish: args.length === 1 });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).then(summary => console.log(JSON.stringify(summary))).catch(err => {
    console.error('账单输入未核实，保留原回执及阈值', billingFailureCode(err),
      err.coverage ? JSON.stringify(err.coverage) : '');
    process.exitCode = 1;
  });
}
