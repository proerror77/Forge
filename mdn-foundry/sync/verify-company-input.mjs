#!/usr/bin/env node
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectVerifiedInput, withPinnedRelease } from './collector-receipt.mjs';
import { resolveGatewayOperatorToken } from './foundry-pipeline-trigger.mjs';
import { verifyCrmSnapshot } from './extract-pipeline-inputs.mjs';
import { verifyAuxSnapshot } from './extract-aux-pipeline-inputs.mjs';
import { verifySeoSnapshot } from './extract-seo-geo-inputs.mjs';

async function main([source, flag, ...extra]) {
  if (!['organizations', 'persons', 'tasks', 'minutes', 'assets', 'crawl', 'funnel'].includes(source) ||
      (flag !== undefined && flag !== '--publish') || extra.length) throw new Error('参数无效');
  const homeDir = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const gatewayUrl = 'http://127.0.0.1:4780';
  return collectVerifiedInput(homeDir, source, ({ inputPath, release }) =>
    withPinnedRelease(gatewayUrl, release, async () => {
      const token = source === 'assets' ? null : resolveGatewayOperatorToken({ homeDir });
      if (source !== 'assets' && !token) throw new Error('缺少受权读取身份');
      if (['organizations', 'persons'].includes(source)) return verifyCrmSnapshot(source, gatewayUrl, token);
      if (['crawl', 'funnel'].includes(source)) return verifySeoSnapshot(source, { inputPath, gatewayUrl, token });
      return verifyAuxSnapshot(source, { homeDir, gatewayUrl, token });
    }), { publish: flag === '--publish' });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).then(summary => console.log(JSON.stringify(summary))).catch(() => {
    console.error('Company 输入采集未通过，保留原回执及健康阈值');
    process.exitCode = 1;
  });
}
