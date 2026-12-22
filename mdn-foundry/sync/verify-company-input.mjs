#!/usr/bin/env node
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectVerifiedInput, withPinnedRelease } from './collector-receipt.mjs';
import { resolveGatewayOperatorToken } from './foundry-pipeline-trigger.mjs';
import { verifyCrmSnapshot } from './extract-pipeline-inputs.mjs';
import { verifyAuxSnapshot } from './extract-aux-pipeline-inputs.mjs';
import { verifySeoSnapshot } from './extract-seo-geo-inputs.mjs';

export async function verifyCompanyInput([source, flag, ...extra]) {
  if (!['organizations', 'persons', 'tasks', 'minutes', 'assets', 'crawl', 'funnel'].includes(source) ||
      (flag !== undefined && flag !== '--publish') || extra.length) throw new Error('参数无效');
  const homeDir = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const gatewayUrl = 'http://127.0.0.1:4780';
  return collectVerifiedInput(homeDir, source, ({ inputPath, release, collectedAt }) =>
    withPinnedRelease(gatewayUrl, release, async () => {
      const token = source === 'assets' ? null : resolveGatewayOperatorToken({ homeDir });
      if (source !== 'assets' && !token) throw new Error('缺少受权读取身份');
      if (['organizations', 'persons'].includes(source)) return verifyCrmSnapshot(source, gatewayUrl, token);
      if (['crawl', 'funnel'].includes(source)) return verifySeoSnapshot(source, { inputPath, gatewayUrl, token });
      return verifyAuxSnapshot(source, { homeDir, gatewayUrl, token, now: new Date(collectedAt) });
    }), { publish: flag === '--publish' });
}

const reasons = new Map([
  ['实际文件与采集结果或绑定不一致', 'SNAPSHOT_MISMATCH'],
  ['采集期间发布版本未通过核验', 'RELEASE_MISMATCH'],
  ['采集输入绑定不符', 'BINDING_MISMATCH'],
  ['采集绑定缺失或重复', 'BINDING_MISSING_OR_DUPLICATE'],
  ['妙记采集不完整', 'MINUTES_INCOMPLETE'],
  ['妙记归属歧义', 'MINUTES_IDENTITY_AMBIGUOUS'],
  ['妙记列表读取失败', 'MINUTES_LIST_FAILED'],
  ['妙记详情核对失败', 'MINUTES_DETAIL_FAILED'],
  ['妙记元数据核对失败', 'MINUTES_METADATA_FAILED'],
  ['妙记时间不完整', 'MINUTES_TIME_INVALID'],
  ['妙记分页超限', 'MINUTES_PAGE_LIMIT'],
  ['妙记总数不符', 'MINUTES_COUNT_MISMATCH'],
  ['妙记分页不完整', 'MINUTES_PAGINATION_INCOMPLETE'],
  ['妙记 ID 缺失或重复', 'MINUTES_ID_INVALID'],
  ['日程缺字段', 'MINUTES_EVENT_MALFORMED'],
  ['日程来源不完整', 'MINUTES_EVENT_UNVERIFIED'],
  ['历史纪要未获原始来源核实', 'MINUTES_HISTORY_UNVERIFIED'],
  ['站点巡检不完整', 'CRAWL_INCOMPLETE'],
  ['站点巡检地图不完整', 'CRAWL_SITEMAP_INCOMPLETE'],
  ['站点巡检页面不存在', 'CRAWL_HTTP_404'],
  ['未核实站点登记范围', 'SITE_REGISTRY_UNVERIFIED'],
  ['询盘采集不完整', 'FUNNEL_INCOMPLETE'],
  ['询盘身份缺失', 'FUNNEL_INQUIRY_ID_INVALID'],
  ['询盘身份重复', 'FUNNEL_INQUIRY_DUPLICATE'],
  ['询盘归属冲突', 'FUNNEL_OWNER_CONFLICT'],
  ['Follow targetPage failed', 'FUNNEL_LINK_FAILED'],
  ['Unknown targetPage', 'FUNNEL_LINK_UNKNOWN'],
  ['Incomplete targetPage', 'FUNNEL_LINK_INCOMPLETE'],
]);
export function companyFailureCode(error) {
  return reasons.get(error?.message) ?? 'COLLECTION_UNVERIFIED';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  verifyCompanyInput(process.argv.slice(2)).then(summary => console.log(JSON.stringify(summary))).catch(err => {
    const code = companyFailureCode(err);
    const diagnostics = code === 'MINUTES_IDENTITY_AMBIGUOUS' || code === 'MINUTES_INCOMPLETE'
      ? JSON.stringify(err.minutesCounts ?? {}) : '';
    console.error('Company 输入采集未通过，保留原回执及健康阈值', code, diagnostics);
    process.exitCode = 1;
  });
}
