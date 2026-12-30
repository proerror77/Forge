#!/usr/bin/env node
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectVerifiedInput, withPinnedRelease } from './collector-receipt.mjs';
import { resolveGatewayOperatorToken } from './foundry-pipeline-trigger.mjs';
import { verifyCrmSnapshot, verifyCommSnapshot } from './extract-pipeline-inputs.mjs';
import { verifyAuxSnapshot } from './extract-aux-pipeline-inputs.mjs';
import { verifySeoSnapshot } from './extract-seo-geo-inputs.mjs';

export async function verifyCompanyInput([source, flag, ...extra], options = {}) {
  if (!['comm', 'comm_wechat', 'organizations', 'persons', 'tasks', 'minutes', 'schedules', 'assets', 'crawl', 'funnel'].includes(source) ||
      (flag !== undefined && flag !== '--publish') || extra.length) throw new Error('未知采集类型');
  const homeDir = resolve(options.homeDir ?? process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const gatewayUrl = (options.gatewayUrl ?? process.env.MDN_GATEWAY_URL ?? 'http://127.0.0.1:4780').replace(/\/+$/, '');
  const fetcher = options.fetcher ?? fetch;
  return collectVerifiedInput(homeDir, source, ({ inputPath, release, collectedAt }) =>
    withPinnedRelease(gatewayUrl, release, async () => {
      const token = source === 'assets' ? null : (options.token ?? resolveGatewayOperatorToken({ homeDir }));
      if (source !== 'assets' && !token) throw new Error('缺少受权读取身份');
      if (source === 'comm') {
        return verifyCommSnapshot({
          homeDir,
          gatewayUrl,
          token,
          fetcher,
          channelScope: 'cloud',
          overridesPath: options.overridesPath,
          collectAndIngestFn: options.collectAndIngestFn,
        });
      }
      if (source === 'comm_wechat') {
        return verifyCommSnapshot({
          homeDir,
          gatewayUrl,
          token,
          fetcher,
          channelScope: 'wechat',
          overridesPath: options.overridesPath,
          collectAndIngestFn: options.collectAndIngestFn,
        });
      }
      if (['organizations', 'persons'].includes(source)) return verifyCrmSnapshot(source, gatewayUrl, token, fetcher);
      if (['crawl', 'funnel'].includes(source)) return verifySeoSnapshot(source, { inputPath, gatewayUrl, token, fetcher });
      return verifyAuxSnapshot(source, {
        homeDir,
        gatewayUrl,
        token,
        now: new Date(collectedAt),
        fetchImpl: fetcher,
        ...(options.runCommand ? { runCommand: options.runCommand } : {}),
        ...(options.personalDenyIds !== undefined ? { personalDenyIds: options.personalDenyIds } : {}),
        ...(options.requirePersonalDenyList !== undefined ? { requirePersonalDenyList: options.requirePersonalDenyList } : {}),
      });
    }, fetcher), { publish: flag === '--publish' });
}

const reasons = new Map([
  ['未知采集类型', 'UNKNOWN_SOURCE'],
  ['参数无效', 'UNKNOWN_SOURCE'],
  ['沟通渠道采集不完整', 'COMM_CHANNEL_INCOMPLETE'],
  ['微信沟通覆盖不完整', 'WECHAT_COVERAGE_INCOMPLETE'],
  ['沟通线索身份缺失或重复', 'COMM_ID_INVALID'],
  ['采集期间本体水位已推进', 'WATERMARK_ADVANCED'],
  ['采集期间本体水位不可用', 'WATERMARK_UNAVAILABLE'],
  ['实际文件与采集结果或绑定不一致', 'SNAPSHOT_MISMATCH'],
  ['采集期间发布版本读取超时', 'RELEASE_CHECK_TIMEOUT'],
  ['采集期间发布版本读取不可用', 'RELEASE_CHECK_UNAVAILABLE'],
  ['采集期间发布版本未通过核验', 'RELEASE_MISMATCH'],
  ['采集输入绑定不符', 'BINDING_MISMATCH'],
  ['采集绑定缺失或重复', 'BINDING_MISSING_OR_DUPLICATE'],
  ['妙记采集不完整', 'MINUTES_INCOMPLETE'],
  ['妙记归属歧义', 'MINUTES_IDENTITY_AMBIGUOUS'],
  ['妙记空产物需隔离确认', 'MINUTES_EMPTY_ARTIFACTS'],
  ['妙记裁决无效', 'MINUTES_ADJUDICATION_INVALID'],
  ['妙记裁决组织无效', 'MINUTES_ADJUDICATION_ORG_INVALID'],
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
  ['日程列表读取失败', 'SCHEDULE_LIST_FAILED'],
  ['日程分页不完整', 'SCHEDULE_PAGINATION_INCOMPLETE'],
  ['日程分页超限', 'SCHEDULE_PAGE_LIMIT'],
  ['日程身份缺失或重复', 'SCHEDULE_ID_INVALID'],
  ['日程归属或观测冲突', 'SCHEDULE_CONFLICT'],
  ['个人日程隔离表核验失败', 'SCHEDULE_DENY_LIST_FAILED'],
  ['历史日程未获原始来源核实', 'SCHEDULE_HISTORY_UNVERIFIED'],
  ['站点巡检不完整', 'CRAWL_INCOMPLETE'],
  ['TARGET_PRIOR_OBSERVATION_REQUIRED', 'TARGET_PRIOR_OBSERVATION_REQUIRED'],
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
    const diagnostics = ['MINUTES_IDENTITY_AMBIGUOUS', 'MINUTES_INCOMPLETE', 'MINUTES_EMPTY_ARTIFACTS'].includes(code)
      ? JSON.stringify(err.minutesCounts ?? {})
      : code === 'SCHEDULE_CONFLICT'
        ? JSON.stringify(err.scheduleCounts ?? {}) : '';
    console.error('Company 输入采集未通过，保留原回执及健康阈值', code, diagnostics);
    process.exitCode = 1;
  });
}
