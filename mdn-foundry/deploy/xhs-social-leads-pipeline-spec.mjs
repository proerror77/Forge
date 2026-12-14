#!/usr/bin/env node
// 仅生成声明。部署时用注册结果替换 pipelineId，凭证由 Foundry secretRef 解析。
import { pathToFileURL } from 'node:url';

const CONNECTION = 'mdn-xhs-social-leads-http';
const PIPELINE = 'pipe-mdn-xhs-social-leads';
const SOURCE = 'SocialLeadRawSource';

export function buildXhsDataConnectionSpec({
  baseUrl = 'http://127.0.0.1:4792', secretRef = 'xhs_source_agent_token', datasource = SOURCE,
} = {}) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('数据连接仅允许本地回环地址');
  }
  return {
    name: CONNECTION, kind: 'http_json', datasource, secretRef, syncMode: 'snapshot',
    config: {
      url: url.origin + '/v1/xhs/leads', itemsPath: 'items',
      completeExport: { completePath: 'complete', totalRowsPath: 'totalRows' },
      authHeader: 'Authorization', authPrefix: 'Bearer ', timeoutMs: 480_000,
    },
  };
}

export function buildXhsSocialLeadsPipelineSpec({ connectionName = CONNECTION, datasource = SOURCE } = {}) {
  const filter = (id, predicate) => ({ id, kind: 'filter', predicate });
  return {
    name: PIPELINE, version: '1.0.0', targetDatasource: datasource,
    definition: {
      primaryInput: 'xhs', inputs: [{ alias: 'xhs', connectionName }],
      steps: [
        filter('channel', { op: 'eq', field: 'sourceChannel', value: 'xiaohongshu' }),
        filter('experienced', { op: 'eq', field: 'isInternOrCampusOnly', value: false }),
        // Foundry 每个谓词只接受单字段。代理按 B2B 优先、其次 isAiNativeOrStartup 派生互斥分类。
        filter('target', { op: 'in', field: 'leadTrack', values: ['ai_startup_hiring', 'b2b_opportunity'] }),
        ...['big_tech', 'research_lab', 'traditional_enterprise'].map(value =>
          filter('exclude_' + value, { op: 'neq', field: 'companyCategory', value })),
        { id: 'normalize', kind: 'normalize', rules: [
          { field: 'leadKey', trim: true, lowercase: true },
          { field: 'contactEmail', trim: true, lowercase: true },
        ] },
        { id: 'unique', kind: 'deduplicate', keys: ['leadKey'], orderBy: { field: 'capturedAt', direction: 'desc' } },
      ],
      expectations: [
        { name: 'pk', kind: 'primary_key', field: 'leadKey' },
        ...['leadKey', 'noteId', 'sourceUrl', 'followUpChannel'].map(field =>
          ({ name: 'required_' + field, kind: 'not_null', field })),
        { name: 'channel', kind: 'enum_in', field: 'sourceChannel', values: ['xiaohongshu'] },
        { name: 'follow_up', kind: 'enum_in', field: 'followUpChannel', values: ['email', 'xhs_manual_dm'] },
        { name: 'volume', kind: 'row_count_bounds', minRows: 0, maxRows: 64 },
      ],
    },
  };
}

function validatePipelineId(pipelineId) {
  if (typeof pipelineId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pipelineId)) {
    throw new Error('pipelineId 必须是有效的 UUID');
  }
}

export function buildXhsSyncScheduleSpec({ pipelineId } = {}) {
  validatePipelineId(pipelineId);
  return {
    pipelineId, dailyAt: '09:20', timezone: 'Asia/Shanghai', mode: 'incremental', enabled: true,
    skipUnchanged: true, pauseOnFatalHttpStatuses: [423, 451], pauseOnFailClosedHeader: true,
  };
}

export function buildXhsDataHealthChecksSpec({ pipelineId, includeSchedulePausedCheck = true } = {}) {
  validatePipelineId(pipelineId);
  const common = { target: { kind: 'pipeline', pipelineId }, cooldownSeconds: 3600, enabled: true };
  return [
    { ...common, name: 'mdn-xhs-freshness', kind: 'freshness', config: {
      maxStalenessSeconds: 129600, warningStalenessSeconds: 100800,
      maxConsecutiveFailures: 1, ...(includeSchedulePausedCheck ? { alertOnSchedulePaused: true } : {}),
    } },
    { ...common, name: 'mdn-xhs-quarantine', kind: 'quarantine_spike', config: { criticalThreshold: 10, openOnly: true } },
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv.length !== 3 || process.argv[2] !== '--dry-run') {
    console.error('仅支持 --dry-run');
    process.exitCode = 1;
  } else {
    // 仅用于预览，注册时使用实际管道 UUID。
    const pipelineId = '00000000-0000-4000-8000-000000000001';
    console.log(JSON.stringify({
      connection: buildXhsDataConnectionSpec(), pipeline: buildXhsSocialLeadsPipelineSpec(),
      schedule: buildXhsSyncScheduleSpec({ pipelineId }),
      healthChecks: buildXhsDataHealthChecksSpec({ pipelineId }),
    }, null, 2));
  }
}
