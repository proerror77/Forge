#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBillingMessages, billingFailure } from './run-life-automation.mjs';
import { personalRowsCsv } from './personal-pipeline-ingest.mjs';

export async function verifyBillingSnapshot(options) {
  const { messages, coverage } = await readBillingMessages({ ...options, fullScan: true });
  // 管道写入是事件批次；不能把未知的历史匹配当成已处理，也不能重建旧的 capturedAt。
  if (messages.some(billingFailure)) throw new Error('检出扣费失败候选，不能证明空批次');
  return { complete: true, confirmedEmpty: true, rows: 0, csv: personalRowsCsv([]), coverage };
}

async function main(args) {
  if (args.length && (args.length !== 1 || args[0] !== '--publish')) throw new Error('参数无效');
  const local = new URL('./collector-receipt.mjs', import.meta.url);
  const { collectVerifiedInput, withPinnedRelease } = await import(
    existsSync(local) ? local : new URL('../../mdn-foundry/sync/collector-receipt.mjs', import.meta.url));
  const home = resolve(process.env.MDN_PERSONAL_HOME ?? join(homedir(), '.mdn-personal'));
  return collectVerifiedInput(home, 'billing', ({ release }) =>
    withPinnedRelease('http://127.0.0.1:4781', release, () => verifyBillingSnapshot()), { publish: args.length === 1 });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).then(summary => console.log(JSON.stringify(summary))).catch(err => {
    console.error('账单输入未核实，保留原回执及阈值', err.message.startsWith('Gmail ') ? err.message : '');
    process.exitCode = 1;
  });
}
