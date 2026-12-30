#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBillingMessages, billingFailure } from './run-life-automation.mjs';
import { personalRowsCsv } from './personal-pipeline-ingest.mjs';

const DAY_MS = 86400000;
const VERIFIED_PRIOR_BILLING_SYMBOL = Symbol.for('mdn.collectorReceipt.verifiedPriorBilling');

function parseExistingBillingCsv(inputPath) {
  if (!inputPath || !existsSync(inputPath)) return [];
  const raw = readFileSync(inputPath, 'utf8');
  if (raw === personalRowsCsv([])) return [];
  const rows = [];
  let inQuotes = false;
  let cell = '';
  let current = [];
  const lines = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '"') {
      if (inQuotes && raw[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      current.push(cell);
      cell = '';
    } else if (ch === '\n' && !inQuotes) {
      current.push(cell);
      cell = '';
      lines.push(current);
      current = [];
    } else if (ch !== '\r' || inQuotes) {
      cell += ch;
    }
  }
  if (inQuotes || cell.length > 0 || current.length > 0 || lines[0]?.join(',') !== 'id,dedupeKey,updatedAt,row_json') {
    throw new Error('实际文件与采集结果或绑定不一致');
  }
  for (let idx = 1; idx < lines.length; idx += 1) {
    const cols = lines[idx];
    if (cols.length !== 4) throw new Error('实际文件与采集结果或绑定不一致');
    const parsed = JSON.parse(cols[3]);
    if (!parsed?.id || cols[0] !== parsed.id || cols[1] !== parsed.dedupeKey || cols[2] !== parsed.updatedAt) {
      throw new Error('实际文件与采集结果或绑定不一致');
    }
    rows.push(parsed);
  }
  if (personalRowsCsv(rows) !== raw) {
    throw new Error('实际文件与采集结果或绑定不一致');
  }
  return rows;
}

export async function verifyBillingSnapshot(options = {}) {
  const { inputPath, priorBilling, priorBillingInput = null, collectedAt = new Date().toISOString() } = options;
  const through = Date.parse(collectedAt);
  const anchor = priorBilling == null ? null : Date.parse(priorBilling);
  if (!Number.isFinite(through) || (anchor !== null && (!Number.isFinite(anchor) || anchor >= through)))
    throw new Error('账单连续采集锚点无效');
  const existingRows = parseExistingBillingCsv(inputPath);
  const diskCsv = personalRowsCsv(existingRows);
  const diskSha256 = createHash('sha256').update(diskCsv).digest('hex');
  const existingExternalIds = new Set(
    existingRows
      .map(r => (r?.sourceRef?.sourceSystem === 'gmail' ? String(r.sourceRef.externalId ?? '') : ''))
      .filter(Boolean),
  );
  // 完整回扫供独立对账。确认过的时间点向前重叠一天，跨天漏跑不丢弃中间区间。
  const { messages, coverage } = await readBillingMessages({ ...options, fullScan: true, afterSeconds: null });
  const from = (anchor ?? through) - DAY_MS;
  const timestamp = m => /^\d{1,15}$/.test(String(m.internalDate)) ? Number(m.internalDate) : NaN;
  const liveFailureMessages = messages.filter(m => billingFailure(m));
  const liveFailureIds = new Set(liveFailureMessages.map(m => String(m.id)));
  const failures = liveFailureMessages.filter(m => !existingExternalIds.has(String(m.id)));
  const historical = failures.filter(m => timestamp(m) < from);
  const summary = { ...coverage, priorVerifiedAt: priorBilling ?? null, through: collectedAt,
    queryFrom: new Date(from).toISOString(), historicalCandidates: historical.length,
    periodCandidates: failures.length - historical.length, continuous: false };
  const fail = reason => { throw Object.assign(new Error(reason), { coverage: summary }); };
  if (anchor !== null) {
    if (messages.some(m => !(timestamp(m) > 0))) fail('账单区间时间未核实');
    const afterSeconds = Math.floor(from / 1000) - 1;
    const overlap = await readBillingMessages({ ...options, fullScan: true, afterSeconds });
    const full = new Map(messages.map(m => [m.id, m]));
    const actualIds = new Set(overlap.messages.map(m => m.id));
    // after: 是秒级边界，额外取到的边界邮件也必须在全量回扫中逐条核对。
    if (overlap.messages.some(m => !(timestamp(m) > 0) || JSON.stringify(full.get(m.id)) !== JSON.stringify(m)) ||
        messages.some(m => timestamp(m) >= from && !actualIds.has(m.id))) fail('账单覆盖断档');
    summary.overlapPages = overlap.coverage.pages;
    summary.overlapMessages = overlap.messages.length;
    summary.overlapDigest = overlap.coverage.idDigest;
  }
  if (existingRows.length > 0) {
    if (existingExternalIds.size !== existingRows.length) {
      fail('账单历史覆盖待核实');
    }
    let verifiedPrefixRows = 0;
    if (
      priorBillingInput &&
      priorBillingInput[VERIFIED_PRIOR_BILLING_SYMBOL] === true &&
      priorBillingInput.complete === true &&
      Number.isSafeInteger(priorBillingInput.rows) &&
      priorBillingInput.rows >= 0 &&
      priorBillingInput.rows <= existingRows.length
    ) {
      const prefixCsv =
        priorBillingInput.rows === existingRows.length
          ? diskCsv
          : personalRowsCsv(existingRows.slice(0, priorBillingInput.rows));
      const prefixSha256 = createHash('sha256').update(prefixCsv).digest('hex');
      if (prefixSha256 === priorBillingInput.contentSha256) {
        verifiedPrefixRows = priorBillingInput.rows;
      }
    }
    const tailRows = existingRows.slice(verifiedPrefixRows);
    const allTailInLiveGmail = tailRows.every(r => {
      const srcSys = r?.sourceRef?.sourceSystem ?? r?.sourceSystem;
      const extId = String(r?.sourceRef?.externalId ?? r?.externalId ?? '').trim();
      return srcSys === 'gmail' && extId.length > 0 && liveFailureIds.has(extId);
    });
    if (!allTailInLiveGmail) {
      fail('账单历史覆盖待核实');
    }
  }
  // 前次快照外的未核销候选一律阻断。
  if (historical.length) fail('账单历史覆盖待核实');
  if (summary.periodCandidates) fail('检出扣费失败候选，不能证明空批次');
  summary.continuous = true;
  return {
    complete: true,
    confirmedEmpty: existingRows.length === 0,
    rows: existingRows.length,
    csv: diskCsv,
    coverage: summary,
  };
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

export async function verifyBillingInput(args = [], options = {}) {
  if (args.length && (args.length !== 1 || args[0] !== '--publish')) throw new Error('参数无效');
  const local = new URL('./collector-receipt.mjs', import.meta.url);
  const { collectVerifiedInput, withPinnedRelease } = await import(
    existsSync(local) ? local : new URL('../../mdn-foundry/sync/collector-receipt.mjs', import.meta.url));
  const home = resolve(options.homeDir ?? process.env.MDN_PERSONAL_HOME ?? join(homedir(), '.mdn-personal'));
  const gatewayUrl = (options.gatewayUrl ?? process.env.PERSONAL_GATEWAY_URL ?? 'http://127.0.0.1:4781').replace(/\/+$/, '');
  const fetcher = options.fetcher ?? fetch;
  return collectVerifiedInput(
    home,
    'billing',
    ({ inputPath, release, priorBilling, priorBillingInput, collectedAt }) =>
      withPinnedRelease(
        gatewayUrl,
        release,
        () => verifyBillingSnapshot({ ...options, inputPath, priorBilling, priorBillingInput, collectedAt }),
        fetcher,
      ),
    { publish: args.length === 1 },
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  verifyBillingInput(process.argv.slice(2)).then(summary => console.log(JSON.stringify(summary))).catch(err => {
    console.error('账单输入未核实，保留原回执及阈值', billingFailureCode(err),
      err.coverage ? JSON.stringify(err.coverage) : '');
    process.exitCode = 1;
  });
}
