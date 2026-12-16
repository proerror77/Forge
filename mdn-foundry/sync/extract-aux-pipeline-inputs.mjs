#!/usr/bin/env node
/**
 * MDNCompany v0.7.0 Thin Read-Only Auxiliary Pipeline Input Extractor
 *
 * Strictly READ-ONLY toward MDNCompany Ontology (ZERO Action writes!):
 *   1. `schedule_events.csv`  -> Feishu Calendar (`lark-cli calendar +agenda`) company meetings + existing ScheduleEvents
 *   2. `meeting_minutes.csv`  -> Feishu Minutes (`lark-cli minutes +search/+detail`) + recently completed client meetings + existing Evidence
 *   3. `sales_assets.csv`     -> Local `~/Documents/Forge/sales/` sales collateral & Pitch Deck templates (SHA-256 versioned)
 *
 * Consumed natively by Foundry D1 Pipelines (`schedule-events-pipeline`, `meeting-minutes-pipeline`, `sales-assets-pipeline`)
 * with SHA-256 InputSnapshots, Data Expectations, Normalization, Indexing (`user_wins`) & Lineage.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { buildAugmentedEnv, desensitizeIntakeText } from './collect-comm-intake.mjs';
import {
  resolveGatewayOperatorToken,
  triggerFoundryPipelines,
  writeCsvIfChanged,
  writeFileIfChanged,
} from './foundry-pipeline-trigger.mjs';
import {
  buildCalendarIndex, calendarIdentity, calendarIdentityKey, calendarScheduleId, cleanReference, matchScheduleRelationships,
} from './schedule-identity.mjs';

const execFileAsync = promisify(execFile);

function resolveDefaultLarkCli() {
  return process.env.MDN_LARK_CLI_PATH || 'lark-cli';
}

function resolveDefaultHome() {
  return process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
}

function resolveDefaultOutputDir(homeDir) {
  return resolve(process.env.MDN_PIPELINE_INPUT_DIR || join(homeDir, 'pipeline-inputs'));
}

function resolveSalesDir() {
  if (process.env.FORGE_SALES_DIR) return resolve(process.env.FORGE_SALES_DIR);
  if (process.env.MDN_FORGE_SALES_DIR) return resolve(process.env.MDN_FORGE_SALES_DIR);
  const relativeSalesDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../sales');
  if (existsSync(relativeSalesDir)) return relativeSalesDir;
  return join(homedir(), 'Documents', 'Forge', 'sales');
}

function resolveDefaultGatewayUrl() {
  return (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
}

function loadOperatorToken({ token, homeDir } = {}) {
  const resolved = resolveGatewayOperatorToken({ token, homeDir: homeDir || resolveDefaultHome(), env: process.env });
  if (!resolved) throw new Error('FOUNDRY_DEV_TOKEN not found');
  return resolved;
}

export const FEISHU_TASK_GUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const WORK_ITEM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const OPEN_WORK_ITEM_STATUSES = new Set(['todo', 'in_progress', 'blocked']);

export function resolveFeishuTaskInboundConfig({
  allowlistPath = join(resolveDefaultHome(), 'state', 'feishu-task-inbound-allowlist.json'),
  env = process.env,
} = {}) {
  const envOverride = String(env?.MDN_FEISHU_TASK_PILOT_WORK_ITEMS ?? '').trim();
  if (envOverride) {
    if (envOverride === 'all_linked' || envOverride === '*') {
      return { mode: 'all_linked', workItems: null, source: 'env' };
    }
    if (envOverride === 'disabled' || envOverride === 'none') {
      return { mode: 'disabled', workItems: [], source: 'env' };
    }
    const ids = [...new Set(envOverride.split(',').map(x => x.trim()).filter(id => WORK_ITEM_ID_RE.test(id)))];
    return { mode: 'allowlist', workItems: ids, source: 'env' };
  }

  if (allowlistPath && existsSync(allowlistPath)) {
    const config = JSON.parse(readFileSync(allowlistPath, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error('Invalid bounded WorkItem configuration');
    }
    if (config.enabled === false || config.mode === 'disabled') {
      return { mode: 'disabled', workItems: [], source: 'allowlist_file' };
    }
    if (config.mode === 'all_linked') {
      return { mode: 'all_linked', workItems: null, source: 'allowlist_file' };
    }
    if (Array.isArray(config.workItems)) {
      if (config.workItems.some(x => typeof x !== 'string')) {
        throw new Error('Invalid bounded WorkItem configuration');
      }
      const ids = [...new Set(config.workItems.map(x => x.trim()).filter(id => WORK_ITEM_ID_RE.test(id)))];
      return { mode: 'allowlist', workItems: ids, source: 'allowlist_file' };
    }
    throw new Error('Invalid bounded WorkItem configuration');
  }

  // Default when allowlist file is absent: dynamically inspect ALL open MDNCompany WorkItems
  // linked to feishu_task (bounded by maxTasks + unique 1:1 GUID binding).
  return { mode: 'all_linked', workItems: null, source: 'default' };
}

// Fallback while Feishu's completion events are not subscribed. Use this
// existing read-only transport, not another daemon. A Foundry D1 schedule
// independently ingests this bounded snapshot and decides whether to act.
export async function extractBoundFeishuCompletions(token, configOrOptions = null) {
  let opts;
  if (typeof configOrOptions === 'string') {
    const ids = [...new Set(configOrOptions.split(',').map(x => x.trim()).filter(id => WORK_ITEM_ID_RE.test(id)))];
    opts = { mode: 'allowlist', workItems: ids };
  } else if (configOrOptions && typeof configOrOptions === 'object') {
    opts = configOrOptions;
  } else {
    opts = resolveFeishuTaskInboundConfig();
  }

  const mode = opts.mode ?? (Array.isArray(opts.workItems) ? 'allowlist' : 'all_linked');
  if (mode === 'disabled') return null;

  const gatewayUrl = String(opts.gatewayUrl ?? resolveDefaultGatewayUrl()).replace(/\/+$/, '');
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(gatewayUrl)) {
    throw new Error('Exact WorkItem pilot required');
  }
  const homeDir = resolve(opts.homeDir ?? resolveDefaultHome());
  const outputDir = resolve(opts.outputDir ?? resolveDefaultOutputDir(homeDir));
  const maxTasks = Math.max(1, Number(opts.maxTasks ?? 100));
  const fetchImpl = opts.fetchImpl ?? fetch;
  const runCommand = opts.runCommand ?? (async (cmd, args, execOpts) => {
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, execOpts);
      return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' };
    } catch (err) {
      return { ok: false, stdout: err?.stdout ?? '', stderr: err?.stderr ?? String(err) };
    }
  });
  const dryRun = Boolean(opts.dryRun);

  const query = async (where, limit = 100) => {
    const items = [];
    let cursor;
    for (let page = 0; page < 20; page += 1) {
      const r = await fetchImpl(`${gatewayUrl}/ontology/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: { type: 'WorkItem', where, limit, ...(cursor ? { cursor } : {}) } }),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error('Foundry WorkItem read failed');
      const data = await r.json();
      const batch = Array.isArray(data.items) ? data.items : [];
      items.push(...batch);
      const next = data.nextCursor ?? data.cursor;
      if (!next || next === cursor || batch.length < limit) break;
      cursor = next;
    }
    return items;
  };

  const candidates = [];
  if (mode === 'allowlist') {
    const ids = [...new Set((opts.workItems ?? []).map(x => String(x).trim()).filter(id => WORK_ITEM_ID_RE.test(id)))];
    if (!ids.length) return null;
    if (ids.length > maxTasks) throw new Error('Bounded WorkItem limit exceeded');
    for (const id of ids) {
      const [row] = await query({ id }, 2);
      const guid = String(row?.properties?.sourceId || '').trim().toLowerCase();
      if (
        row?.ref?.id !== id ||
        row.properties?.sourceSystem !== 'feishu_task' ||
        !OPEN_WORK_ITEM_STATUSES.has(row.properties?.status) ||
        !FEISHU_TASK_GUID_RE.test(guid)
      ) {
        continue;
      }
      const matches = await query({ sourceSystem: 'feishu_task', sourceId: guid }, 2);
      if (matches.length !== 1 || matches[0].ref?.id !== id) continue;
      candidates.push({ id, guid });
    }
    candidates.sort((a, b) => a.id.localeCompare(b.id));
  } else {
    const allLinked = await query({ sourceSystem: 'feishu_task' }, 100);
    const countByGuid = new Map();
    for (const row of allLinked) {
      const guid = String(row?.properties?.sourceId || '').trim().toLowerCase();
      if (!FEISHU_TASK_GUID_RE.test(guid)) continue;
      countByGuid.set(guid, (countByGuid.get(guid) ?? 0) + 1);
    }
    const eligible = [];
    for (const row of allLinked) {
      const id = String(row?.ref?.id ?? '').trim();
      const guid = String(row?.properties?.sourceId || '').trim().toLowerCase();
      if (
        !WORK_ITEM_ID_RE.test(id) ||
        row.properties?.sourceSystem !== 'feishu_task' ||
        !OPEN_WORK_ITEM_STATUSES.has(row.properties?.status) ||
        !FEISHU_TASK_GUID_RE.test(guid)
      ) {
        continue;
      }
      if (countByGuid.get(guid) !== 1) continue;
      eligible.push({ id, guid });
    }
    eligible.sort((a, b) => a.id.localeCompare(b.id));
    candidates.push(...eligible.slice(0, maxTasks));
  }

  const records = [];
  const warnings = [];
  const seenWorkItems = new Set();

  for (const { id, guid } of candidates) {
    if (seenWorkItems.has(id)) continue;
    seenWorkItems.add(id);
    const res = await runCommand(
      opts.larkCli ?? resolveDefaultLarkCli(),
      ['task', 'tasks', 'get', '--as', 'user', '--params', JSON.stringify({ task_guid: guid }), '--format', 'json'],
      { env: buildAugmentedEnv(), timeout: 8000, maxBuffer: 1024 * 1024 },
    );
    if (!res.ok) {
      warnings.push(`Feishu task get failed for ${id} (${guid})`);
      continue;
    }
    let result;
    try {
      result = JSON.parse(res.stdout);
    } catch {
      warnings.push(`Feishu task get invalid JSON for ${id} (${guid})`);
      continue;
    }
    const task = result?.data?.task;
    const completedAtRaw = String(task?.completed_at ?? '').trim();
    if (result?.ok !== true || task?.guid?.toLowerCase() !== guid || !/^\d{1,16}$/.test(completedAtRaw)) {
      warnings.push(`Bound Feishu task not verified for ${id} (${guid})`);
      continue;
    }
    if (Number(completedAtRaw) === 0 && String(task?.status ?? '').toLowerCase() !== 'done') continue;
    const eventDigest = createHash('sha256')
      .update(JSON.stringify(['feishu-exact-read', guid, completedAtRaw]))
      .digest('hex');
    records.push({
      id: 'feishu-task-signal-' + eventDigest,
      name: '飞书原待办完成状态待核对',
      workItemId: id,
      taskGuid: guid,
      eventDigest,
    });
  }

  records.sort((a, b) => a.id.localeCompare(b.id));

  let csvChange = null;
  if (!dryRun) {
    mkdirSync(outputDir, { recursive: true });
    const path = join(outputDir, 'feishu_task_completion_signals.csv');
    csvChange = writeCsvIfChanged(path, ['id', 'name', 'taskGuid', 'workItemId', 'eventDigest'], records);
  }
  return {
    mode,
    rows: records.length,
    scopedWorkItems: candidates.length,
    completedWorkItems: records.map(r => r.workItemId),
    csvChange,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

async function queryAllObjects(gatewayUrl, token, type, fetchImpl = fetch) {
  const items = [];
  let cursor;
  for (let page = 0; page < 50; page++) {
    const res = await fetchImpl(`${gatewayUrl}/ontology/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: { type, limit: 100, ...(cursor ? { cursor } : {}) } }),
    });
    if (!res.ok) throw new Error(`Query ${type} failed: HTTP ${res.status}`);
    const data = await res.json();
    const batch = Array.isArray(data.items) ? data.items : [];
    items.push(...batch);
    const next = data.nextCursor ?? data.cursor;
    if (!next) return items;
    if (next === cursor) throw new Error(`Query ${type} returned a repeated cursor`);
    cursor = next;
  }
  throw new Error(`Query ${type} exceeded the snapshot pagination limit`);
}

async function queryLink(gatewayUrl, token, targetType, fromRef, linkName, fetchImpl = fetch) {
  const res = await fetchImpl(`${gatewayUrl}/ontology/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { type: targetType, from: { object: fromRef, link: linkName } } }),
  });
  if (!res.ok) throw new Error(`Follow ${fromRef.type}.${linkName} failed: HTTP ${res.status}`);
  const data = await res.json();
  return Array.isArray(data.items) ? data.items : [];
}

const PERSONAL_CALENDAR_RE = /健身|泰拳|医院|体检|牙科|理发|私教|家人|聚餐|生日|旅游|休假|电影|演唱会|拳赛|私人|^\s*\[(?:私人|个人|private)\]|PersonalLife\s+ID|(?:^|[\s·•\-（(])(?:爸|妈|爸爸|妈妈|父亲|母亲|父母|爷爷|奶奶|外公|外婆|老婆|媳妇|老公|儿子|女儿|孩子|亲戚|家姐|姐夫|表哥|表姐|表弟|表妹)|接机|送机|桃园|返台|回台北|回台湾/i;
const PERSONAL_NON_BUSINESS_EVENT_KINDS = new Set([
  'personal_booking',
  'personal_appointment',
  'personal_travel',
  'personal_activity',
  'family_event',
  'social_gathering',
  'health_fitness',
]);

async function loadPersonalCalendarDenyIds(fetchImpl = fetch) {
  const denyIds = new Set();
  try {
    const personalHome = process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal');
    const tokensPath = join(personalHome, 'tokens.json');
    if (!existsSync(tokensPath)) return denyIds;
    const token = JSON.parse(readFileSync(tokensPath, 'utf8'))?.tokens?.operator?.token;
    if (typeof token !== 'string' || token.length < 16) return denyIds;
    const personalUrl = (process.env.PERSONAL_GATEWAY_URL || 'http://127.0.0.1:4781').replace(/\/+$/, '');
    const res = await fetchImpl(`${personalUrl}/ontology/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: { type: 'Event', limit: 200, select: ['eventKind', 'externalCalendarEventId'] } }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return denyIds;
    const data = await res.json();
    for (const item of data?.items ?? []) {
      const p = item?.properties ?? {};
      const calId = typeof p.externalCalendarEventId === 'string' ? p.externalCalendarEventId.trim() : '';
      if (!calId) continue;
      if (PERSONAL_NON_BUSINESS_EVENT_KINDS.has(p.eventKind)) {
        denyIds.add(calId);
      }
    }
  } catch {
    // Fail-soft: deterministic PERSONAL_CALENDAR_RE always applies even if PersonalLife is unreachable.
  }
  return denyIds;
}

export function isPersonalCalendarEvent(summary, desc, externalCalendarEventId, personalDenyIds = null) {
  const calId = typeof externalCalendarEventId === 'string' ? externalCalendarEventId.trim() : '';
  if (calId && personalDenyIds?.has(calId)) return true;
  const combined = `${String(summary ?? '').trim()} ${String(desc ?? '').trim()}`.trim();
  if (!combined) return false;
  return PERSONAL_CALENDAR_RE.test(combined);
}
const SALES_ASSET_CATALOG = [
  {
    id: 'asset-sales-pitch-deck-v12',
    file: 'pitch-deck-v12.html',
    name: 'Operation Front 客户 Pitch Deck 标准模板（中文 v12）',
    assetKind: 'pitch_deck_template',
    version: 'v12.0',
    description: 'ManDoNothing CI 视觉体系 8 页客户 Pitch Deck 标准 HTML 模板，作为自动生成行业定制版 Pitch Deck 的母版。',
  },
  {
    id: 'asset-sales-pitch-deck-en',
    file: 'pitch-deck-en.html',
    name: 'Operation Front Client Pitch Deck Template (EN)',
    assetKind: 'pitch_deck_template',
    version: 'v1.0',
    description: 'English client Pitch Deck HTML template for overseas / bilingual prospects.',
  },
  {
    id: 'asset-sales-00-pitch-deck-client',
    file: '00-pitch-deck-client.md',
    name: '客户 Pitch Deck 核心叙事脚本（00-pitch-deck-client）',
    assetKind: 'sales_collateral',
    version: 'v1.0',
    description: '面向企业 CTO/VP/CEO 的核心价值主张、问题诊断与转型路线叙事文档。',
  },
  {
    id: 'asset-sales-01-capability-sheet',
    file: '01-capability-sheet.md',
    name: 'Operation Front 能力单页（01-capability-sheet）',
    assetKind: 'sales_collateral',
    version: 'v1.0',
    description: 'ManDoNothing 企业 AI 研发导入核心能力与服务边界单页介绍。',
  },
  {
    id: 'asset-sales-02-proposal-structure',
    file: '02-proposal-deck-structure.md',
    name: '客户定制方案 Deck 结构蓝图（02-proposal-deck-structure）',
    assetKind: 'sales_collateral',
    version: 'v1.0',
    description: '用于针对具体客户痛点组织定制化售前方案与汇报 Deck 的标准结构框架。',
  },
  {
    id: 'asset-sales-03-deliverables-matrix',
    file: '03-deliverables-matrix.md',
    name: '交付物与验收标准矩阵（03-deliverables-matrix）',
    assetKind: 'sales_collateral',
    version: 'v1.0',
    description: '各阶段明确交付物清单、控制框架与验收标准说明。',
  },
  {
    id: 'asset-sales-05-pilot-package',
    file: '05-pilot-package-sheet.md',
    name: '首期试点方案单页（05-pilot-package-sheet）',
    assetKind: 'sales_collateral',
    version: 'v1.0',
    description: '低门槛首期试点包（Pilot Package）范围、周期、团队配置与产出物说明。',
  },
  {
    id: 'asset-sales-06-commercial-faq',
    file: '06-commercial-faq.md',
    name: '商务与安全治理 FAQ（06-commercial-faq）',
    assetKind: 'sales_collateral',
    version: 'v1.0',
    description: '常见客户商务、数据安全、模型治理与 ROI 口径问答素材。',
  },
  {
    id: 'asset-sales-07-six-systems',
    file: '07-six-systems-client-brief.md',
    name: '六大 AI 研发治理体系客户简报（07-six-systems-client-brief）',
    assetKind: 'sales_collateral',
    version: 'v1.0',
    description: '面向客户管理层的六大体系精简版说明材料。',
  },
  {
    id: 'asset-sales-08-rd-transformation',
    file: '08-ai-native-rd-transformation.md',
    name: 'AI-Native 研发体系深度转型白皮书（08-ai-native-rd-transformation）',
    assetKind: 'sales_collateral',
    version: 'v1.0',
    description: '深度方法论白皮书，用于 D+7 价值跟进或技术高管深度沟通。',
  },
];

function parseFeishuIso(val) {
  if (!val) return null;
  if (typeof val === 'object') {
    if (val.timestamp) {
      const n = Number(val.timestamp);
      return Number.isFinite(n) ? new Date(n > 1e11 ? n : n * 1000).toISOString() : null;
    }
    if (val.datetime) return parseFeishuIso(val.datetime);
    if (val.date) return `${val.date}T09:00:00+08:00`;
  }
  const s = String(val).trim();
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    return new Date(n > 1e11 ? n : n * 1000).toISOString();
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const MINUTES_HEADERS = Object.freeze([
  'id', 'name', 'kind', 'meetingFollowThroughStatus',
  'sourceRef', 'sourceVersion', 'occurredAt', 'recordedAt',
  'sourceSystem', 'sourceId', 'confirmationState', 'notes',
  'matchedOrganizationId', 'matchedOpportunityId', 'relationshipReview',
]);

async function buildOppByOrgId(gatewayUrl, token, opps, fetchImpl = fetch) {
  const oppByOrgId = new Map();
  for (const opp of opps) {
    if (['won', 'lost'].includes(opp.properties?.stage)) continue;
    const orgsForOpp = await queryLink(gatewayUrl, token, 'Organization', opp.ref, 'organization', fetchImpl);
    if (orgsForOpp.length !== 1) continue;
    const orgId = cleanReference(orgsForOpp[0].ref.id);
    const candidates = oppByOrgId.get(orgId) ?? [];
    candidates.push(cleanReference(opp.ref.id));
    oppByOrgId.set(orgId, candidates);
  }
  return oppByOrgId;
}

function seedExistingMinutesMap(existingEvidences) {
  const minutesById = new Map();
  for (const ev of existingEvidences) {
    const p = ev.properties ?? {};
    if (!['meeting_minutes'].includes(p.kind) && !['feishu_minutes', 'mdn_schedule_completion'].includes(p.sourceSystem)) {
      continue;
    }
    const id = ev.ref?.id;
    if (!id || !/^ev-(min|cal)-/.test(id)) continue;
    minutesById.set(id, {
      id,
      name: p.name ?? '',
      kind: p.kind ?? 'meeting_minutes',
      meetingFollowThroughStatus: p.meetingFollowThroughStatus ?? '',
      sourceRef: p.sourceRef ?? `evidence:${id}`,
      sourceVersion: p.sourceVersion ?? `ev-rev-${ev.revision ?? 1}`,
      occurredAt: p.occurredAt ?? '',
      recordedAt: p.recordedAt ?? p.occurredAt ?? '',
      sourceSystem: p.sourceSystem ?? 'feishu_minutes',
      sourceId: p.sourceId ?? id,
      confirmationState: p.confirmationState ?? 'confirmed',
      notes: p.notes ?? '',
      matchedOrganizationId: cleanReference(p.matchedOrganizationId),
      matchedOpportunityId: cleanReference(p.matchedOpportunityId),
      relationshipReview: p.relationshipReview ?? '',
    });
  }
  return minutesById;
}

function defaultExecRunner() {
  return async (cmd, args, execOpts) => {
    const { stdout, stderr } = await execFileAsync(cmd, args, execOpts);
    return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' };
  };
}

async function fetchFeishuMinutesIntoMap({
  minutesById,
  orgs,
  oppByOrgId,
  larkCli,
  env,
  runCommand,
  warnings,
  identityIssues,
  now = new Date(),
}) {
  let newMinutesCount = 0;
  try {
    const startDate = new Date(now.getTime() - 14 * 86400_000).toISOString().slice(0, 10);
    const searchOut = await runCommand(
      larkCli,
      ['minutes', '+search', '--as', 'user', '--start', startDate, '--page-size', '20', '--format', 'json'],
      { env, timeout: 45_000, maxBuffer: 8 * 1024 * 1024 },
    );
    if (searchOut && searchOut.ok === false) {
      throw new Error(searchOut.stderr || 'lark-cli minutes +search failed');
    }
    const parsed = JSON.parse(String(searchOut?.stdout ?? '').trim());
    const items = parsed?.data?.items ?? [];
    for (const m of items) {
      const tokenKey = String(m.minute_token || m.token || m.id || '').trim();
      if (!tokenKey) continue;
      const evId = `ev-min-${createHash('sha256').update(tokenKey).digest('hex').slice(0, 20)}`;
      if (minutesById.has(evId)) continue;

      let summaryText = '';
      let todoText = '';
      try {
        const detOut = await runCommand(
          larkCli,
          ['minutes', '+detail', '--as', 'user', '--minute-tokens', tokenKey, '--summary', '--todo', '--format', 'json'],
          { env, timeout: 45_000, maxBuffer: 8 * 1024 * 1024 },
        );
        if (detOut && detOut.ok === false) {
          throw new Error(detOut.stderr || 'lark-cli minutes +detail failed');
        }
        const det = JSON.parse(String(detOut?.stdout ?? '').trim());
        const entry = Array.isArray(det?.data?.items) ? det.data.items[0] : (det?.data ?? det);
        summaryText = typeof entry?.summary === 'string' ? entry.summary : JSON.stringify(entry?.summary ?? '');
        todoText = Array.isArray(entry?.todos) ? entry.todos.map((t) => t.content || t.title || '').filter(Boolean).join('；') : '';
      } catch (err) {
        warnings.push(`minutes detail skipped (${tokenKey}): ${err instanceof Error ? err.message.slice(0, 100) : 'error'}`);
      }

      const title = String(m.title || m.topic || `飞书妙记 ${tokenKey}`);
      const match = matchScheduleRelationships(`${title} ${summaryText} ${todoText}`, orgs, oppByOrgId, { historical: true });
      if (!match.organizationId) {
        if (match.issues.length) identityIssues.push({ evidenceId: evId, ...match.issues[0] });
        continue;
      }
      const occurredAt = m.create_time
        ? new Date(Number(m.create_time) > 1e11 ? Number(m.create_time) : Number(m.create_time) * 1000).toISOString()
        : '';
      const notes = desensitizeIntakeText(
        `[会议总结] ${summaryText || title}${todoText ? ` | [会中待办] ${todoText}` : ''}`,
        1800,
        title,
      );
      minutesById.set(evId, {
        id: evId,
        name: desensitizeIntakeText(`[客户会议纪要] ${title}`, 300, '[客户会议纪要]'),
        kind: 'meeting_minutes',
        meetingFollowThroughStatus: 'pending',
        sourceRef: `feishu-minute:${tokenKey}`,
        sourceVersion: `min:${createHash('sha256').update(notes).digest('hex').slice(0, 12)}`,
        occurredAt,
        recordedAt: occurredAt,
        sourceSystem: 'feishu_minutes',
        sourceId: tokenKey,
        confirmationState: 'confirmed',
        notes,
        matchedOrganizationId: match.organizationId,
        matchedOpportunityId: match.opportunityId ?? '',
        relationshipReview: match.issues.length ? JSON.stringify(match.issues) : '',
      });
      newMinutesCount += 1;
    }
  } catch (err) {
    warnings.push(`feishu minutes read warning: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`);
  }
  return newMinutesCount;
}

function collectDuplicateScheduleEvidence(minutesById, blockedSchedules = new Set()) {
  const priorScheduleEvidence = new Map();
  const blockedEvidence = new Set();
  const duplicateIssues = [];
  for (const ev of minutesById.values()) {
    if (ev.sourceSystem !== 'mdn_schedule_completion') continue;
    const scheduleId = ev.sourceRef.startsWith('schedule:') ? ev.sourceRef.slice('schedule:'.length) : ev.sourceId;
    const ids = priorScheduleEvidence.get(scheduleId) ?? [];
    priorScheduleEvidence.set(scheduleId, [...ids, ev.id]);
  }
  for (const [scheduleId, ids] of priorScheduleEvidence) {
    if (ids.length > 1) {
      duplicateIssues.push({ reason: 'duplicate_schedule_evidence', scheduleId, evidenceIds: [...ids].sort() });
    }
    if (ids.length > 1 || blockedSchedules.has(scheduleId)) {
      ids.forEach(id => blockedEvidence.add(id));
    }
  }
  return { priorScheduleEvidence, blockedEvidence, duplicateIssues };
}

export function parseAuxArgs(argv = []) {
  let minutesOnly = false;
  let taskCompletionsOnly = false;
  let dryRun = false;
  let triggerPipelines = true;
  let forceTrigger = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--minutes-only') minutesOnly = true;
    else if (a === '--task-completions-only') taskCompletionsOnly = true;
    else if (a === '--dry-run') dryRun = true;
    else if (a === '--trigger-pipelines') triggerPipelines = true;
    else if (a === '--no-trigger') triggerPipelines = false;
    else if (a === '--force-trigger') forceTrigger = true;
  }
  return { minutesOnly, taskCompletionsOnly, dryRun, triggerPipelines, forceTrigger };
}

/**
 * Fast-path for real-time Feishu `minutes.minute.generated_v1` / `vc.note.generated_v1` events:
 * refreshes ONLY `meeting_minutes.csv` and immediately triggers `meeting-minutes-pipeline`
 * when changed (skipping calendar, sales assets, and task completions).
 */
export async function extractMeetingMinutesOnly(opts = {}) {
  const {
    triggerPipelines = true,
    forceTrigger = false,
    dryRun = false,
    fetchImpl = fetch,
    runCommand = defaultExecRunner(),
    pipelineTimeoutMs,
    now = new Date(),
  } = opts;
  const homeDir = resolve(opts.homeDir ?? resolveDefaultHome());
  const outputDir = resolve(opts.outputDir ?? resolveDefaultOutputDir(homeDir));
  const gatewayUrl = (opts.gatewayUrl ?? resolveDefaultGatewayUrl()).replace(/\/+$/, '');
  const larkCli = opts.larkCli ?? resolveDefaultLarkCli();
  const token = loadOperatorToken({ token: opts.token, homeDir });
  const env = buildAugmentedEnv(process.env);
  const warnings = [];
  const identityIssues = [];

  if (!dryRun) mkdirSync(outputDir, { recursive: true });

  const [orgs, opps, existingEvidences] = await Promise.all([
    queryAllObjects(gatewayUrl, token, 'Organization', fetchImpl),
    queryAllObjects(gatewayUrl, token, 'Opportunity', fetchImpl),
    queryAllObjects(gatewayUrl, token, 'Evidence', fetchImpl),
  ]);
  const oppByOrgId = await buildOppByOrgId(gatewayUrl, token, opps, fetchImpl);

  const minutesById = seedExistingMinutesMap(existingEvidences);
  const newMinutesCount = await fetchFeishuMinutesIntoMap({
    minutesById,
    orgs,
    oppByOrgId,
    larkCli,
    env,
    runCommand,
    warnings,
    identityIssues,
    now,
  });

  const { blockedEvidence } = collectDuplicateScheduleEvidence(minutesById);
  const minutesRows = [...minutesById.values()]
    .filter(row => !blockedEvidence.has(row.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  const minutesCsvPath = join(outputDir, 'meeting_minutes.csv');
  const minutesWrite = dryRun
    ? { path: minutesCsvPath, changed: false, skipped: true, rows: minutesRows.length }
    : writeCsvIfChanged(minutesCsvPath, MINUTES_HEADERS, minutesRows);

  const pipelinesToTrigger = minutesWrite.changed || forceTrigger ? ['meeting-minutes-pipeline'] : [];
  const pipelineTrigger = triggerPipelines
    ? await triggerFoundryPipelines({
        gatewayUrl,
        token,
        pipelineNames: pipelinesToTrigger,
        fetcher: fetchImpl,
        timeoutMs: pipelineTimeoutMs,
        dryRun,
      })
    : {
        status: 'skipped',
        reason: 'trigger_disabled',
        triggered: [],
        skipped: pipelinesToTrigger,
        errors: [],
      };

  return {
    status: 'extracted',
    mode: dryRun ? 'dry-run' : 'minutes-only',
    readOnlyOntologyMode: true,
    outputDir,
    files: {
      meeting_minutes: {
        path: minutesCsvPath,
        rows: minutesRows.length,
        newMinutes: newMinutesCount,
      },
    },
    csvChanges: {
      meeting_minutes: minutesWrite,
    },
    pipelineTrigger,
    warnings,
  };
}

export async function extractTaskCompletionsOnly(opts = {}) {
  const {
    dryRun = false,
    triggerPipelines = true,
    forceTrigger = false,
    fetchImpl = fetch,
    runCommand,
    pipelineTimeoutMs,
  } = opts;
  const homeDir = resolve(opts.homeDir ?? resolveDefaultHome());
  const outputDir = resolve(opts.outputDir ?? resolveDefaultOutputDir(homeDir));
  const gatewayUrl = (opts.gatewayUrl ?? resolveDefaultGatewayUrl()).replace(/\/+$/, '');
  const inboundConfig = opts.inboundConfig ?? resolveFeishuTaskInboundConfig({
    allowlistPath: opts.allowlistPath ?? join(homeDir, 'state', 'feishu-task-inbound-allowlist.json'),
    env: opts.env ?? process.env,
  });
  if (inboundConfig.mode === 'disabled') {
    return {
      status: 'disabled',
      mode: 'disabled',
      taskCompletionSignals: null,
      pipelineTrigger: { status: 'no_change', triggered: [], skipped: [], errors: [] },
    };
  }
  const token = loadOperatorToken({ token: opts.token, homeDir });
  if (!dryRun) mkdirSync(outputDir, { recursive: true });
  const taskCompletionSignals = await extractBoundFeishuCompletions(token, {
    ...inboundConfig,
    homeDir,
    outputDir,
    gatewayUrl,
    fetchImpl,
    ...(runCommand ? { runCommand } : {}),
    dryRun,
  });
  const csvChange = taskCompletionSignals?.csvChange ?? null;
  const pipelinesToTrigger =
    csvChange?.changed || forceTrigger ? ['feishu-bound-task-completion-pipeline'] : [];
  const pipelineTrigger = triggerPipelines
    ? await triggerFoundryPipelines({
        gatewayUrl,
        token,
        pipelineNames: pipelinesToTrigger,
        fetcher: fetchImpl,
        timeoutMs: pipelineTimeoutMs,
        dryRun,
      })
    : {
        status: 'skipped',
        reason: 'trigger_disabled',
        triggered: [],
        skipped: pipelinesToTrigger,
        errors: [],
      };
  return {
    status: 'extracted',
    mode: dryRun ? 'dry-run' : 'apply',
    inboundMode: inboundConfig.mode,
    taskCompletionSignals,
    csvChanges: {
      feishu_task_completion_signals: csvChange,
    },
    pipelineTrigger,
  };
}

export async function extractAuxPipelineInputs(opts = {}) {
  if (opts.minutesOnly) return extractMeetingMinutesOnly(opts);
  if (opts.taskCompletionsOnly) return extractTaskCompletionsOnly(opts);

  const {
    triggerPipelines = true,
    forceTrigger = false,
    dryRun = false,
    fetchImpl = fetch,
    runCommand = defaultExecRunner(),
    pipelineTimeoutMs,
    now = new Date(),
  } = opts;
  const homeDir = resolve(opts.homeDir ?? resolveDefaultHome());
  const outputDir = resolve(opts.outputDir ?? resolveDefaultOutputDir(homeDir));
  const gatewayUrl = (opts.gatewayUrl ?? resolveDefaultGatewayUrl()).replace(/\/+$/, '');
  const salesDir = resolve(opts.salesDir ?? resolveSalesDir());
  const larkCli = opts.larkCli ?? resolveDefaultLarkCli();
  const token = loadOperatorToken({ token: opts.token, homeDir });
  const env = buildAugmentedEnv(process.env);
  const warnings = [];
  if (!dryRun) mkdirSync(outputDir, { recursive: true });

  const [orgs, opps, existingSchedules, existingEvidences] = await Promise.all([
    queryAllObjects(gatewayUrl, token, 'Organization', fetchImpl),
    queryAllObjects(gatewayUrl, token, 'Opportunity', fetchImpl),
    queryAllObjects(gatewayUrl, token, 'ScheduleEvent', fetchImpl),
    queryAllObjects(gatewayUrl, token, 'Evidence', fetchImpl),
  ]);

  const oppByOrgId = await buildOppByOrgId(gatewayUrl, token, opps, fetchImpl);

  // =========================================================================
  // 1. schedule_events.csv (Feishu Calendar + existing ScheduleEvents)
  // =========================================================================
  const scheduleHeaders = [
    'id', 'name', 'eventKind', 'status', 'startAt', 'endAt',
    'location', 'agendaSummary', 'sourceChannel',
    'externalCalendarProvider', 'externalCalendarId', 'externalCalendarEventId', 'calendarSyncState',
    'dataScope', 'dedupeKey',
    'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId', 'relationshipReview',
    'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
  ];
  const scheduleById = new Map();
  const identityIssues = [];
  const blockedSchedules = new Set();
  const personalDenyIds = await loadPersonalCalendarDenyIds(fetchImpl);
  for (const sc of existingSchedules) {
    const p = sc.properties ?? {};
    const id = sc.ref?.id;
    if (!id) continue;
    if (isPersonalCalendarEvent(p.name, p.agendaSummary, p.externalCalendarEventId, personalDenyIds)) {
      blockedSchedules.add(id);
      continue;
    }
    scheduleById.set(id, {
      id,
      name: p.name ?? '',
      eventKind: p.eventKind ?? 'client_meeting',
      status: p.status ?? 'confirmed',
      startAt: p.startAt ?? '',
      endAt: p.endAt ?? '',
      location: p.location ?? '',
      agendaSummary: p.agendaSummary ?? '',
      sourceChannel: p.sourceChannel ?? 'feishu_im',
      externalCalendarProvider: p.externalCalendarProvider ?? '',
      externalCalendarId: p.externalCalendarId ?? '',
      externalCalendarEventId: p.externalCalendarEventId ?? '',
      calendarSyncState: p.calendarSyncState ?? 'synced',
      dataScope: p.dataScope ?? 'company_internal',
      dedupeKey: p.dedupeKey ?? id,
      ownerPersonId: cleanReference(p.ownerPersonId),
      matchedOrganizationId: cleanReference(p.matchedOrganizationId),
      matchedOpportunityId: cleanReference(p.matchedOpportunityId),
      relationshipReview: p.relationshipReview ?? '',
      sourceSystem: p.sourceSystem ?? 'feishu_calendar',
      sourceId: p.sourceId ?? id,
      sourceVersion: p.sourceVersion ?? `rev-${sc.revision ?? 1}`,
      occurredAt: p.occurredAt ?? p.startAt ?? '',
      confirmationState: p.confirmationState ?? 'confirmed',
    });
  }

  let feishuCalCount = 0;
  try {
    const startIso = new Date(now.getTime() - 7 * 86400_000).toISOString();
    const endIso = new Date(now.getTime() + 14 * 86400_000).toISOString();
    const calOut = await runCommand(
      larkCli,
      ['calendar', '+agenda', '--as', 'user', '--start', startIso, '--end', endIso, '--format', 'json'],
      { env, timeout: 45_000, maxBuffer: 8 * 1024 * 1024 },
    );
    if (calOut && calOut.ok === false) {
      throw new Error(calOut.stderr || 'lark-cli calendar +agenda failed');
    }
    const parsed = JSON.parse(String(calOut?.stdout ?? '').trim());
    const events = Array.isArray(parsed?.data) ? parsed.data : (parsed?.data?.items ?? parsed?.data?.events ?? parsed?.items);
    if (parsed?.ok === false || !Array.isArray(events)) throw new Error('飞书日历快照无有效事件列表');
    const index = buildCalendarIndex([...scheduleById.values()], events);
    index.blocked.forEach(id => blockedSchedules.add(id));
    identityIssues.push(...index.issues);
    const observations = new Map();
    for (const ev of events) {
      const identity = calendarIdentity(ev);
      const key = calendarIdentityKey(identity);
      const snapshot = JSON.stringify([ev.summary ?? ev.title, ev.description, ev.start_time ?? ev.start, ev.end_time ?? ev.end, ev.status, ev.location]);
      const previous = observations.get(key);
      if (!previous) observations.set(key, { ev, identity, snapshot, conflict: false });
      else if (previous.snapshot !== snapshot) previous.conflict = true;
    }
    for (const { ev, identity, conflict } of observations.values()) {
      const summary = String(ev.summary || ev.title || '').trim();
      const desc = String(ev.description || '').trim();
      if (!summary || isPersonalCalendarEvent(summary, desc, identity.eventId, personalDenyIds)) continue;
      if (String(ev.status || '').toLowerCase() === 'cancelled') continue;

      const startAt = parseFeishuIso(ev.start_time || ev.start || ev.startTime);
      const endAt = parseFeishuIso(ev.end_time || ev.end || ev.endTime);
      if (!startAt || !endAt || Date.parse(endAt) <= Date.parse(startAt)) continue;

      if (!identity.eventId) continue;
      const resolved = index.resolve(identity, desc);
      if (conflict || resolved.issue) {
        identityIssues.push(resolved.issue ?? { reason: 'conflicting_calendar_observations', ...identity });
        if (resolved.row) blockedSchedules.add(resolved.row.id);
        continue;
      }

      const previous = resolved.row;
      const id = previous?.id ?? calendarScheduleId(identity);
      const dedupeKey = previous?.dedupeKey ?? `feishu-cal-${id}`;
      const isCompleted = Date.parse(endAt) < now.getTime();
      const isHistorical = previous?.status === 'completed' || previous?.status === 'cancelled';
      const preserveMatch = isHistorical || (previous && previous.sourceSystem !== 'feishu_calendar');
      const match = preserveMatch ? {
        organizationId: previous.matchedOrganizationId, opportunityId: previous.matchedOpportunityId, issues: [],
      } : matchScheduleRelationships(`${summary} ${desc}`, orgs, oppByOrgId, { historical: isCompleted });
      const eventKind = previous?.eventKind ?? (match.organizationId
        ? (/demo|演示|原型/i.test(summary) ? 'sales_demo' : /交付|评审|验收/i.test(summary) ? 'delivery_review' : 'client_meeting')
        : (/伙伴|合作|生态/i.test(summary) ? 'partner_sync' : /出差|航班|高铁/i.test(summary) ? 'travel_business' : 'internal_meeting'));

      const safeName = desensitizeIntakeText(summary, 300, '公司日程');
      const safeLoc = ev.location?.name ? desensitizeIntakeText(String(ev.location.name), 200, '') : '';
      const safeAgenda = desc ? desensitizeIntakeText(desc, 1200, '') : '';
      const version = createHash('sha256').update(JSON.stringify([safeName, startAt, endAt, safeLoc, safeAgenda])).digest('hex').slice(0, 16);

      scheduleById.set(id, {
        id,
        name: safeName,
        eventKind,
        status: isHistorical ? previous.status : isCompleted ? 'completed' : 'synced',
        startAt,
        endAt,
        location: safeLoc,
        agendaSummary: safeAgenda,
        sourceChannel: previous?.sourceChannel ?? 'feishu_im',
        externalCalendarProvider: identity.provider,
        externalCalendarId: identity.calendarId,
        externalCalendarEventId: identity.eventId,
        calendarSyncState: 'synced',
        dataScope: 'company_internal',
        dedupeKey,
        ownerPersonId: previous?.ownerPersonId ?? 'person-sonic',
        matchedOrganizationId: match.organizationId ?? '',
        matchedOpportunityId: match.opportunityId ?? '',
        relationshipReview: preserveMatch ? previous.relationshipReview : match.issues.length ? JSON.stringify(match.issues) : '',
        sourceSystem: previous?.sourceSystem ?? 'feishu_calendar',
        sourceId: previous?.sourceId ?? identity.eventId,
        sourceVersion: `fcal:${version}`,
        occurredAt: startAt,
        confirmationState: 'confirmed',
      });
      feishuCalCount += 1;
    }
  } catch (err) {
    warnings.push(`feishu calendar read warning: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`);
  }

  const historicalIndex = buildCalendarIndex([...scheduleById.values()], []);
  for (const issue of historicalIndex.issues) {
    if (!identityIssues.some(existing => JSON.stringify(existing.resource) === JSON.stringify(issue.resource))) identityIssues.push(issue);
  }
  historicalIndex.blocked.forEach(id => blockedSchedules.add(id));
  const scheduleRows = [...scheduleById.values()]
    .filter(row => !blockedSchedules.has(row.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  const scheduleCsvPath = join(outputDir, 'schedule_events.csv');
  const scheduleWrite = dryRun
    ? { path: scheduleCsvPath, changed: false, skipped: true, rows: scheduleRows.length }
    : writeCsvIfChanged(scheduleCsvPath, scheduleHeaders, scheduleRows);

  // =========================================================================
  // 2. meeting_minutes.csv (Feishu Minutes + completed client schedules + existing meeting Evidence)
  // =========================================================================
  const minutesById = seedExistingMinutesMap(existingEvidences);
  const newMinutesCount = await fetchFeishuMinutesIntoMap({
    minutesById,
    orgs,
    oppByOrgId,
    larkCli,
    env,
    runCommand,
    warnings,
    identityIssues,
    now,
  });

  // Also emit recently completed external client schedules as outreach_activity Evidence
  const nowMs = now.getTime();
  let completedSchedEvCount = 0;
  const {
    priorScheduleEvidence,
    blockedEvidence,
    duplicateIssues,
  } = collectDuplicateScheduleEvidence(minutesById, blockedSchedules);
  identityIssues.push(...duplicateIssues);
  for (const sc of scheduleRows) {
    if (!['client_meeting', 'sales_demo', 'delivery_review', 'partner_sync'].includes(sc.eventKind)) continue;
    if (sc.status === 'cancelled' || !sc.matchedOrganizationId) continue;
    const endMs = Date.parse(sc.endAt || sc.startAt || 0);
    if (!Number.isFinite(endMs) || endMs > nowMs || nowMs - endMs > 14 * 86400_000) continue;
    const evId = `ev-cal-${createHash('sha256').update(sc.id).digest('hex').slice(0, 20)}`;
    if (minutesById.has(evId) || priorScheduleEvidence.has(sc.id)) continue;
    const endedIso = new Date(endMs).toISOString();
    minutesById.set(evId, {
      id: evId,
      name: desensitizeIntakeText(`[已完成客户会议] ${sc.name}`, 300, '[已完成客户会议]'),
      kind: 'outreach_activity',
      meetingFollowThroughStatus: '',
      sourceRef: `schedule:${sc.id}`,
      sourceVersion: `sched:${sc.sourceVersion}`,
      occurredAt: endedIso,
      recordedAt: endedIso,
      sourceSystem: 'mdn_schedule_completion',
      sourceId: sc.id,
      confirmationState: 'confirmed',
      notes: desensitizeIntakeText(`客户日程已结束（${sc.startAt} ~ ${sc.endAt}），由 D1 Pipeline 自动回写接触留痕。`, 500),
      matchedOrganizationId: sc.matchedOrganizationId,
      matchedOpportunityId: sc.matchedOpportunityId,
      relationshipReview: sc.relationshipReview,
    });
    completedSchedEvCount += 1;
  }

  for (const issue of identityIssues) {
    if (issue.scheduleIds) {
      const evidenceIds = [...new Set(issue.scheduleIds.flatMap(id => priorScheduleEvidence.get(id) ?? []))].sort();
      if (evidenceIds.length) issue.evidenceIds = evidenceIds;
    }
  }
  const minutesRows = [...minutesById.values()]
    .filter(row => !blockedEvidence.has(row.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  const minutesCsvPath = join(outputDir, 'meeting_minutes.csv');
  const minutesWrite = dryRun
    ? { path: minutesCsvPath, changed: false, skipped: true, rows: minutesRows.length }
    : writeCsvIfChanged(minutesCsvPath, MINUTES_HEADERS, minutesRows);
  const reviewPath = join(outputDir, 'calendar-identity-review.json');
  if (!dryRun) {
    writeFileIfChanged(reviewPath, JSON.stringify({ issues: identityIssues }, null, 2) + '\n', { mode: 0o600 });
  }

  // =========================================================================
  // 3. sales_assets.csv (Local ~/Documents/Forge/sales/ catalog, SHA-256 versioned)
  // =========================================================================
  const assetHeaders = [
    'id', 'name', 'assetKind', 'version', 'reuseScope', 'status',
    'canonicalRef', 'description',
    'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
  ];
  const assetRows = [];
  for (const item of SALES_ASSET_CATALOG) {
    const fullPath = join(salesDir, item.file);
    if (!existsSync(fullPath)) continue;
    const fileSha = createHash('sha256').update(readFileSync(fullPath)).digest('hex').slice(0, 16);
    const fileMtimeIso = statSync(fullPath).mtime.toISOString();
    assetRows.push({
      id: item.id,
      name: item.name,
      assetKind: item.assetKind,
      version: item.version,
      reuseScope: 'client_reusable',
      status: 'active',
      canonicalRef: fullPath,
      description: item.description,
      sourceSystem: 'forge_sales_repo',
      sourceId: item.file,
      sourceVersion: fileSha,
      occurredAt: fileMtimeIso,
      confirmationState: 'confirmed',
    });
  }
  const assetCsvPath = join(outputDir, 'sales_assets.csv');
  const assetWrite = dryRun
    ? { path: assetCsvPath, changed: false, skipped: true, rows: assetRows.length }
    : writeCsvIfChanged(assetCsvPath, assetHeaders, assetRows);

  let taskCompletionSignals = null;
  try {
    const inboundConfig = opts.inboundConfig ?? resolveFeishuTaskInboundConfig({
      allowlistPath: opts.allowlistPath ?? join(homeDir, 'state', 'feishu-task-inbound-allowlist.json'),
      env: opts.env ?? process.env,
    });
    taskCompletionSignals = await extractBoundFeishuCompletions(token, {
      ...inboundConfig,
      homeDir,
      outputDir,
      gatewayUrl,
      fetchImpl,
      ...(opts.runCommand ? { runCommand: opts.runCommand } : {}),
      dryRun,
    });
  } catch {
    warnings.push('Bound Feishu task status unverified; no new completion snapshot');
  }

  // =========================================================================
  // 4. Immediately trigger changed Foundry D1 pipelines in exact dependency order
  // =========================================================================
  const pipelinesToTrigger = [];
  if (taskCompletionSignals?.csvChange?.changed || (forceTrigger && taskCompletionSignals)) {
    pipelinesToTrigger.push('feishu-bound-task-completion-pipeline');
  }
  if (minutesWrite.changed || forceTrigger) {
    pipelinesToTrigger.push('meeting-minutes-pipeline');
  }
  if (scheduleWrite.changed || forceTrigger) {
    pipelinesToTrigger.push('schedule-events-pipeline');
  }
  if (assetWrite.changed || forceTrigger) {
    pipelinesToTrigger.push('sales-assets-pipeline');
  }

  const pipelineTrigger = triggerPipelines
    ? await triggerFoundryPipelines({
        gatewayUrl,
        token,
        pipelineNames: pipelinesToTrigger,
        fetcher: fetchImpl,
        timeoutMs: pipelineTimeoutMs,
        dryRun,
      })
    : {
        status: 'skipped',
        reason: 'trigger_disabled',
        triggered: [],
        skipped: pipelinesToTrigger,
        errors: [],
      };

  return {
    status: 'extracted',
    readOnlyOntologyMode: true,
    outputDir,
    files: {
      schedule_events: { path: scheduleCsvPath, rows: scheduleRows.length, feishuCalendarExtracted: feishuCalCount },
      meeting_minutes: { path: minutesCsvPath, rows: minutesRows.length, newMinutes: newMinutesCount, completedScheduleEvidences: completedSchedEvCount },
      sales_assets: { path: assetCsvPath, rows: assetRows.length },
      ...(taskCompletionSignals ? { feishu_task_completion_signals: taskCompletionSignals } : {}),
    },
    csvChanges: {
      ...(taskCompletionSignals ? { feishu_task_completion_signals: taskCompletionSignals.csvChange ?? null } : {}),
      meeting_minutes: minutesWrite,
      schedule_events: scheduleWrite,
      sales_assets: assetWrite,
    },
    pipelineTrigger,
    warnings,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseAuxArgs(process.argv.slice(2));
  const summary = await extractAuxPipelineInputs(args);
  console.log(JSON.stringify(summary, null, 2));
}
