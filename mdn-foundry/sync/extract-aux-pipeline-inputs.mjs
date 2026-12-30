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
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { buildAugmentedEnv, desensitizeIntakeText } from './collect-comm-intake.mjs';
import {
  resolveGatewayOperatorToken,
  triggerFoundryPipelines, triggerAutomaticAuxPipelines,
  writeCsvIfChanged, formatCsv,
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

// 仅重读同一条待办。execFile 超时会主动发 SIGTERM，超出输出上限则另有错误码。
// 只认无业务响应的传输错误，不根据错误文案推测权限、认证或数据问题。
async function readFeishuTask(runCommand, cli, guid, timeout) {
  let failure;
  try {
    const response = await runCommand(
      cli,
      ['task', 'tasks', 'get', '--as', 'user', '--params', JSON.stringify({ task_guid: guid }), '--format', 'json'],
      { env: buildAugmentedEnv(), timeout, maxBuffer: 1024 * 1024 },
    );
    if (response?.ok === true) return response;
    if (response?.ok === false) failure = response;
  } catch (error) {
    failure = error;
  }
  const retryable = !failure?.stdout && !failure?.stderr && (
    (failure?.killed === true && failure.signal === 'SIGTERM' && failure.code === null) ||
    ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(failure?.code)
  );
  return { ok: false, retryable };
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
  const runCommand = opts.runCommand ?? defaultExecRunner();
  const larkCli = opts.larkCli ?? resolveDefaultLarkCli();
  const dryRun = Boolean(opts.dryRun);

  // Share one budget across pagination and all allowlist identity checks.
  const workItemBudget = AbortSignal.timeout(120_000);
  const query = async (where, limit = 100) => {
    const items = [];
    const seen = new Set();
    let cursor;
    for (let page = 0; page < 20; page += 1) {
      workItemBudget.throwIfAborted();
      const signal = AbortSignal.any([workItemBudget, AbortSignal.timeout(35_000)]);
      const r = await fetchImpl(`${gatewayUrl}/ontology/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: { type: 'WorkItem', where, limit, ...(cursor ? { cursor } : {}) } }),
        signal,
      });
      if (!r.ok) throw new Error('Foundry WorkItem read failed');
      const data = await r.json();
      signal.throwIfAborted();
      if (!Array.isArray(data?.items)) throw new Error('Foundry WorkItem read missing items');
      const batch = data.items;
      items.push(...batch);
      const next = data.nextCursor ?? data.cursor;
      // A short page can still have a duplicate binding on the next page.
      if (next == null || next === '') {
        if (data.hasMore || data.has_more) throw new Error('Foundry WorkItem read missing cursor');
        return items;
      }
      if (typeof next !== 'string' || !next.trim() || !batch.length || seen.has(next)) {
        throw new Error('Foundry WorkItem read incomplete pagination');
      }
      seen.add(next);
      cursor = next;
    }
    throw new Error('Foundry WorkItem read exceeded pagination limit');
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
    if (opts.verifySnapshot && (eligible.length > maxTasks ||
        new Set(allLinked.map(row => row.ref?.id)).size !== allLinked.length || allLinked.some(row =>
      row.ref?.type !== 'WorkItem' || !row.ref.id || row.properties?.sourceSystem !== 'feishu_task' ||
      !['todo', 'in_progress', 'blocked', 'done', 'cancelled'].includes(row.properties.status) ||
      (OPEN_WORK_ITEM_STATUSES.has(row.properties.status) && !eligible.some(x => x.id === row.ref?.id))))) {
      throw new Error('未核实所有飞书待办绑定');
    }
    candidates.push(...eligible.slice(0, maxTasks));
  }

  const records = [];
  const seenWorkItems = new Set();
  // 每条最多一次，全批额外等待预算最多 40 秒。
  let retriesLeft = 2;

  for (const { id, guid } of candidates) {
    if (seenWorkItems.has(id)) continue;
    seenWorkItems.add(id);
    let res = await readFeishuTask(runCommand, larkCli, guid, 8_000);
    if (!res.ok && res.retryable && retriesLeft > 0) {
      retriesLeft -= 1;
      res = await readFeishuTask(runCommand, larkCli, guid, 20_000);
    }
    // 提前退出，避免部分结果覆盖已核实的 CSV 或被强制触发的管道消费。
    if (!res.ok) throw new Error('飞书待办采集不完整');
    let result;
    try {
      result = JSON.parse(res.stdout);
    } catch {
      throw new Error('飞书待办采集不完整');
    }
    const task = result?.data?.task;
    // 与下游完成动作核验一致，禁止把非规范时间或矛盾状态转换成有效信号。
    const completedAtRaw = typeof task?.completed_at === 'string' ? task.completed_at
      : Number.isSafeInteger(task?.completed_at) ? String(task.completed_at) : '';
    const pending = completedAtRaw === '0';
    if (result?.ok !== true || typeof task?.guid !== 'string' || task.guid.toLowerCase() !== guid ||
        (!pending && !/^[1-9][0-9]{0,15}$/.test(completedAtRaw)) ||
        (task.status !== undefined && task.status !== (pending ? 'todo' : 'done'))) {
      throw new Error('飞书待办采集不完整');
    }
    if (pending) continue;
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

  if (opts.verifySnapshot) {
    if (mode !== 'all_linked' || seenWorkItems.size !== candidates.length) {
      throw new Error('飞书待办采集不完整');
    }
    return { complete: true, confirmedEmpty: records.length === 0, rows: records.length,
      csv: formatCsv(['id','name','taskGuid','workItemId','eventDigest'], records) };
  }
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
  };
}

// 只接受无冲突的成功响应。老版网关和 CLI 可能省略部分状态字段。
function incomplete(value) {
  return value && (value.error || value.errors?.length || value.partial || value.truncated || value.timedOut ||
    value.timeout === true || value.killed || value.signal || value.incomplete || value.failed ||
    ['error', 'failed', 'failure', 'timeout', 'partial', 'truncated'].includes(value.status) ||
    (value.ok !== undefined && value.ok !== true) || (value.success !== undefined && value.success !== true) ||
    (value.complete !== undefined && value.complete !== true) || (value.code !== undefined && value.code !== 0));
}

function checkTotal(prior, count, more, message, ...parts) {
  for (const part of parts) {
    for (const total of [part?.total, part?.total_count, part?.totalCount]) {
      if (total === undefined) continue;
      if (!Number.isSafeInteger(total) || total < 0 || (prior !== undefined && prior !== total)) throw new Error(message);
      prior = total;
    }
  }
  if (prior !== undefined && (more ? prior <= count : prior !== count)) throw new Error(message);
  return prior;
}

async function queryPage(gatewayUrl, token, query, fetchImpl, ids) {
  const ontology = query.type === 'Event' ? 'PersonalLife' : 'MDNCompany';
  const signal = AbortSignal.timeout(ontology === 'PersonalLife' ? 8_000 : 35_000);
  const res = await fetchImpl(`${gatewayUrl}/ontology/query`, {
    method: 'POST', redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }), signal,
  });
  if (res.ok !== true || (res.status !== undefined && res.status !== 200)) throw new Error('对象读取失败');
  const data = await res.json();
  if (signal.aborted || !Array.isArray(data?.items) || data.items.length > 100) throw new Error('对象读取不完整');
  for (const part of [data, data.meta]) {
    if (incomplete(part) || (part?.ontology !== undefined && part.ontology !== ontology) ||
        (part?.identity !== undefined && !['operator', 'user'].includes(part.identity))) throw new Error('对象读取不完整');
  }
  for (const item of data.items) {
    const ref = item?.ref;
    if (incomplete(item) || ref?.type !== query.type || typeof ref.id !== 'string' || !ref.id.trim() || ids.has(ref.id) ||
        (ref.ontology !== undefined && ref.ontology !== ontology) ||
        (item.properties?.id !== undefined && item.properties.id !== ref.id)) throw new Error('来源对象身份缺失或重复');
    ids.add(ref.id);
  }
  const next = data.nextCursor ?? data.cursor;
  const more = next != null && next !== '';
  for (const part of [data, data.meta]) {
    if ([part?.hasMore, part?.has_more].some(flag => flag !== undefined && flag !== more) ||
        [part?.nextCursor, part?.cursor].some(cursor => cursor != null && cursor !== next) ||
        part?.next_cursor || part?.next_page_token || part?.page_token) throw new Error('对象读取分页不完整');
  }
  if (more && (query.from || !data.items.length || typeof next !== 'string' || !next.trim()))
    throw new Error('对象读取分页不完整');
  return { data, next: more ? next : undefined };
}

async function queryAllObjects(gatewayUrl, token, type, fetchImpl = fetch) {
  const items = [], seen = new Set(), ids = new Set();
  let cursor, total;
  for (let page = 0; page < 50; page++) {
    const { data, next } = await queryPage(gatewayUrl, token,
      { type, limit: 100, ...(cursor ? { cursor } : {}) }, fetchImpl, ids);
    items.push(...data.items);
    total = checkTotal(total, items.length, Boolean(next), '对象总数不符', data, data.meta);
    if (!next) return items;
    if (seen.has(next)) throw new Error('对象读取分页重复');
    seen.add(next);
    cursor = next;
  }
  throw new Error('对象读取分页超限');
}

async function queryLink(gatewayUrl, token, targetType, fromRef, linkName, fetchImpl = fetch) {
  const { data } = await queryPage(gatewayUrl, token,
    { type: targetType, from: { object: fromRef, link: linkName } }, fetchImpl, new Set());
  checkTotal(undefined, data.items.length, false, '关联总数不符', data, data.meta);
  return data.items;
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

// 日常导出与签名复核使用同一隔离条件。只有确实读完的空表才能放行。
async function loadPersonalCalendarDenyIds(fetchImpl) {
  const denyIds = new Set();
  try {
    const personalHome = process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal');
    const tokensPath = join(personalHome, 'tokens.json');
    const st = lstatSync(tokensPath);
    if (realpathSync(tokensPath) !== tokensPath || !st.isFile() || st.nlink !== 1 ||
        st.uid !== process.getuid() || (st.mode & 0o077)) throw new Error();
    const token = JSON.parse(readFileSync(tokensPath, 'utf8'))?.tokens?.operator?.token;
    if (typeof token !== 'string' || token.trim().length < 16) throw new Error();
    const personalUrl = (process.env.PERSONAL_GATEWAY_URL || 'http://127.0.0.1:4781').replace(/\/+$/, '');
    const events = await queryAllObjects(personalUrl, token, 'Event', fetchImpl);
    for (const { ref, properties: p } of events) {
      const personal = PERSONAL_NON_BUSINESS_EVENT_KINDS.has(p?.eventKind);
      if (p?.id !== ref.id || (!personal && !['external_meeting', 'work_block'].includes(p.eventKind)) ||
          !['pending', 'synced', 'skipped', 'failed', 'cancelled'].includes(p.calendarSyncState)) throw new Error();
      // 未同步时可先选目标日历，也可省略两列或投影为两个 null。已同步时必须有外部 ID。
      const id = p.externalCalendarEventId;
      const knownProvider = ['feishu_primary', 'google_primary'].includes(p.calendarProvider);
      if (id == null) {
        if (p.calendarSyncState === 'synced' || (!knownProvider && id !== p.calendarProvider)) throw new Error();
        continue;
      }
      if (typeof id !== 'string' || !id.trim() || (p.calendarProvider !== undefined && !knownProvider))
        throw new Error();
      if (personal) denyIds.add(id.trim());
    }
    return denyIds;
  } catch {
    // 不传播网关、凭据文件或上游响应中的原始错误。
    throw new Error('个人日程隔离表核验失败');
  }
}

export function isPersonalCalendarEvent(summary, desc, externalCalendarEventId, personalDenyIds = null) {
  const calId = typeof externalCalendarEventId === 'string' ? externalCalendarEventId.trim() : '';
  if (calId && personalDenyIds?.has(calId)) return true;
  const combined = `${String(summary ?? '').trim()} ${String(desc ?? '').trim()}`.trim();
  if (!combined) return false;
  return PERSONAL_CALENDAR_RE.test(combined);
}

async function resolvePersonalCalendarDenyIds({ personalDenyIds = null, requirePersonalDenyList = true, fetchImpl = fetch } = {}) {
  if (personalDenyIds instanceof Set) return personalDenyIds;
  if (requirePersonalDenyList === false) return new Set();
  // Fail closed when personal calendar isolation table is unreadable or unverified.
  return await loadPersonalCalendarDenyIds(fetchImpl);
}

function hasScheduleExternalCalendarId(props) {
  const p = props ?? {};
  const extId = typeof p.externalCalendarEventId === 'string' ? p.externalCalendarEventId.trim() : '';
  const fallbackSourceExtId =
    p.sourceSystem === 'feishu_calendar' && typeof p.sourceId === 'string' ? p.sourceId.trim() : '';
  return Boolean(extId || fallbackSourceExtId);
}

function isIsolatedPersonalScheduleProps(props, personalDenyIds = null) {
  const p = props ?? {};
  const extId = typeof p.externalCalendarEventId === 'string' ? p.externalCalendarEventId.trim() : '';
  const fallbackSourceExtId =
    p.sourceSystem === 'feishu_calendar' && typeof p.sourceId === 'string' ? p.sourceId.trim() : '';
  if ((extId && personalDenyIds?.has(extId)) || (fallbackSourceExtId && personalDenyIds?.has(fallbackSourceExtId))) {
    return true;
  }
  return isPersonalCalendarEvent(p.name, p.agendaSummary, extId || fallbackSourceExtId, personalDenyIds);
}

const SCHEDULE_HEADERS = Object.freeze([
  'id', 'name', 'eventKind', 'status', 'startAt', 'endAt',
  'location', 'agendaSummary', 'sourceChannel',
  'externalCalendarProvider', 'externalCalendarId', 'externalCalendarEventId', 'calendarSyncState',
  'dataScope', 'dedupeKey',
  'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId', 'relationshipReview',
  'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
]);

function hasNonEmptyMinuteArtifacts(content) {
  if (!content || typeof content !== 'object') return false;
  for (const key of ['chapters', 'keywords', 'outline', 'highlights', 'action_items', 'topics']) {
    const val = content[key];
    if (Array.isArray(val) && val.length > 0) return true;
    if (typeof val === 'string' && val.trim().length > 0) return true;
  }
  return false;
}

export function loadMinutesPolicy(homeDir) {
  if (!homeDir) return { allowEmptyArtifactQuarantine: false, adjudications: {} };
  const filePath = join(resolve(homeDir), 'state', 'minutes-adjudications.json');
  if (!existsSync(filePath)) return { allowEmptyArtifactQuarantine: false, adjudications: {} };
  let st;
  try {
    st = lstatSync(filePath);
  } catch {
    throw new Error('妙记裁决无效');
  }
  if (realpathSync(filePath) !== filePath || !st.isFile() || st.nlink !== 1 ||
      st.uid !== process.getuid() || (st.mode & 0o077) !== 0) {
    throw new Error('妙记裁决无效');
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    throw new Error('妙记裁决无效');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1 ||
      typeof parsed.allowEmptyArtifactQuarantine !== 'boolean' ||
      !parsed.adjudications || typeof parsed.adjudications !== 'object' || Array.isArray(parsed.adjudications)) {
    throw new Error('妙记裁决无效');
  }
  const adjudications = {};
  for (const [tokenKey, entry] of Object.entries(parsed.adjudications)) {
    if (!tokenKey.trim() || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('妙记裁决无效');
    }
    if (!['assign_organization', 'exclude_non_single_org'].includes(entry.decision) ||
        typeof entry.reason !== 'string' || !entry.reason.trim()) {
      throw new Error('妙记裁决无效');
    }
    if (entry.decision === 'assign_organization' &&
        (typeof entry.organizationId !== 'string' || !entry.organizationId.trim())) {
      throw new Error('妙记裁决无效');
    }
    adjudications[tokenKey] = entry;
  }
  return { allowEmptyArtifactQuarantine: parsed.allowEmptyArtifactQuarantine, adjudications };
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

// Date.parse 会将 2 月 30 日滚入下月，且会把某些非日期字符串解析为日期。
function checkedCalendarTime(value) {
  const raw = value?.timestamp ?? value?.datetime ?? value?.date ?? value;
  if (!['string', 'number'].includes(typeof raw)) return null;
  const text = String(raw).trim();
  const epoch = /^\d{10,13}$/.test(text);
  if (value.timestamp != null && !epoch) return null;
  if (value.date != null && !value.datetime && !value.timestamp && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  if (!epoch) {
    const date = /^(\d{4}-\d{2}-\d{2})(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/.exec(text)?.[1];
    if (!date || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return null;
  }
  const iso = parseFeishuIso(value);
  return Number.isFinite(Date.parse(iso)) ? iso : null;
}

// 核验和自动提取按实际参与隔离、关联和写入的值比较，忽略上游键顺序及字段别名。
function calendarObservations(events, denyIds, mode) {
  const manual = mode === 'manual';
  const parseTime = manual ? parseFeishuIso : checkedCalendarTime;
  const observations = new Map();
  for (const ev of events) {
    const identity = calendarIdentity(ev);
    const key = calendarIdentityKey(identity);
    const previous = observations.get(key);
    if (mode === 'window' && previous) throw new Error('日程身份缺失或重复');
    const title = ev.summary || ev.title || '';
    const summary = String(title).trim();
    const desc = String(ev.description || '').trim();
    const status = String(ev.status || '').toLowerCase();
    const personal = isPersonalCalendarEvent(summary, desc, identity.eventId, denyIds);
    const cancelled = status === 'cancelled';
    if (!manual && !identity.eventId) {
      if (mode === 'agenda' && (personal || cancelled)) continue;
      throw new Error('日程身份缺失或重复');
    }
    const skipTime = manual && (previous || !summary || personal || cancelled);
    const startAt = skipTime ? null : parseTime(ev.start_time || ev.start || ev.startTime);
    const endAt = skipTime ? null : parseTime(ev.end_time || ev.end || ev.endTime);
    if (!manual && !personal && !cancelled) {
      if (mode === 'agenda' && !identity.calendarId) throw new Error('日程归属或观测冲突');
      if (!summary || typeof title !== 'string') throw new Error('日程身份缺失或重复');
      if (!startAt || !endAt || Date.parse(endAt) <= Date.parse(startAt)) throw new Error('日程来源不完整');
    }
    const snapshot = manual
      ? JSON.stringify([ev.summary ?? ev.title, ev.description, ev.start_time ?? ev.start, ev.end_time ?? ev.end, ev.status, ev.location])
      : JSON.stringify([summary, desc, startAt, endAt, status, String(ev.location?.name || '')]);
    if (!previous) observations.set(key, { ev, identity, snapshot, summary, desc, personal, cancelled, startAt, endAt, conflict: false });
    else if (previous.snapshot !== snapshot) {
      if (!manual) throw new Error('日程归属或观测冲突');
      previous.conflict = true;
    }
  }
  return observations;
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

function larkResponse(command) {
  if (!command || incomplete(command) || (typeof command.status === 'number' && command.status !== 0)) throw new Error('飞书读取失败');
  const body = JSON.parse(command.stdout);
  const { data, meta } = body;
  for (const part of [body, meta, data]) {
    if (incomplete(part) || (part?.identity !== undefined && part.identity !== 'user') ||
        part?.nextCursor || part?.next_cursor || part?.cursor || part?.hasMore ||
        (part !== data && (part?.has_more || part?.page_token || part?.next_page_token)))
      throw new Error('飞书响应不完整');
  }
  return body;
}

function singleLarkResult(body, count) {
  const { data, meta } = body;
  if ((data?.has_more !== undefined && data.has_more !== false) || data?.page_token || data?.next_page_token)
    throw new Error('飞书分页未完成');
  checkTotal(undefined, count, false, '飞书总数不符', body, meta, data);
}

const LARK_MINUTES_ATTEMPT_TIMEOUT_MS = 25_000;

export function isTransientLarkMinutesFailure(errOrOut) {
  if (!errOrOut || typeof errOrOut !== 'object') return false;
  if (errOrOut.killed === true || errOrOut.signal === 'SIGTERM') return true;
  const code = String(errOrOut.code ?? '').trim();
  if (['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'SIGTERM'].includes(code)) return true;
  const haystack = [errOrOut.message, errOrOut.stderr, errOrOut.stdout]
    .filter(v => typeof v === 'string' && v.length > 0)
    .join(' ');
  return /\b(?:ETIMEDOUT|ECONNRESET|EAI_AGAIN|SIGTERM)\b/i.test(haystack) ||
    /(?:HTTP(?:\/\d(?:\.\d)?)?|status(?:\s*code)?|http[_\s-]*status|["']?(?:http_?status|status_?code|status)["']?\s*[:=])\s*(?:429|502|503|504)\b/i.test(haystack) ||
    /\b(?:429\s+Too\s+Many\s+Requests|502\s+Bad\s+Gateway|503\s+Service\s+Unavailable|504\s+Gateway\s+Timeout)\b/i.test(haystack);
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
  fullScan = false,
  requiredHistory,
  automatic = false,
  allowEmpty = false,
  minutesCounts,
  emptyArtifactQuarantine = null,
  adjudications = null,
  now = new Date(),
  retryDelayMs = 1500,
}) {
  let newMinutesCount = 0;
  const runLarkMinutesCmd = async (args, opts = {}) => {
    const boundedOpts = {
      ...opts,
      timeout: Math.min(Number(opts.timeout) || LARK_MINUTES_ATTEMPT_TIMEOUT_MS, LARK_MINUTES_ATTEMPT_TIMEOUT_MS),
    };
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await runCommand(larkCli, args, boundedOpts);
        if (res && res.ok === false && isTransientLarkMinutesFailure(res) && attempt < 2) {
          if (retryDelayMs > 0) await new Promise(r => setTimeout(r, retryDelayMs * (attempt + 1)));
          continue;
        }
        return res;
      } catch (err) {
        lastErr = err;
        if (attempt < 2 && isTransientLarkMinutesFailure(err)) {
          if (retryDelayMs > 0) await new Promise(r => setTimeout(r, retryDelayMs * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  };
  try {
    const startDate = new Date(now.getTime() - 14 * 86400_000).toISOString().slice(0, 10);
    const endDate = now.toISOString();
    const items = [];
    let pageToken, reported;
    const pages = new Set();
    do {
      if (pages.size >= 100) throw new Error('妙记分页超限');
      const searchOut = await runLarkMinutesCmd([
        'minutes', '+search', '--as', 'user', ...(fullScan ? ['--end', endDate] : ['--start', startDate]),
        '--page-size', '20', '--format', 'json', ...(pageToken ? ['--page-token',pageToken] : []),
      ], { env, timeout: LARK_MINUTES_ATTEMPT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 });
      const parsed = larkResponse(searchOut);
      const data = parsed.data;
      if (!Array.isArray(data?.items)) throw new Error('缺失妙记列表');
      items.push(...data.items);
      if (!fullScan && !automatic) break;
      reported = checkTotal(reported, items.length, data.has_more === true, '妙记总数不符', parsed, parsed.meta, data);
      // +search 末页可能保留非空 page_token，只有明确 has_more=false 才允许该形态。
      if (data.has_more === false || (!fullScan && data.has_more === undefined && !data.page_token)) {
        if (data.next_page_token || (data.page_token != null && typeof data.page_token !== 'string'))
          throw new Error('妙记分页不完整');
        break;
      }
      pageToken = data.page_token ?? data.next_page_token;
      if (data.has_more !== true || !data.items.length || typeof pageToken !== 'string' ||
          !pageToken.trim() || pages.has(pageToken) ||
          (data.next_page_token && data.next_page_token !== pageToken)) throw new Error('妙记分页不完整');
      pages.add(pageToken);
    } while (pageToken);
    const seen = new Set();
    const readToken = m => {
      if (incomplete(m)) throw new Error('妙记列表读取失败');
      const tokenKey = String(m.minute_token || m.token || m.id || '').trim();
      if ((fullScan || automatic) && (!tokenKey || seen.has(tokenKey))) throw new Error('妙记 ID 缺失或重复');
      seen.add(tokenKey);
      return tokenKey;
    };
    const tokens = requiredHistory ? items.map(readToken) : null;
    // 仅全量签收要求历史飞书来源仍在完整列表中。先检查覆盖，再付出逐项读取详情的成本。
    for (const old of requiredHistory ?? []) {
      if (old.sourceSystem === 'feishu_minutes' && !seen.has(old.sourceId))
        throw new Error('历史纪要未获原始来源核实');
    }
    for (const [i, m] of items.entries()) {
      const tokenKey = tokens ? tokens[i] : readToken(m);
      if (!tokenKey) continue;
      const evId = `ev-min-${createHash('sha256').update(tokenKey).digest('hex').slice(0, 20)}`;
      if (minutesById.has(evId)) continue;

      // CLI 1.0.96 列表仅返回展示元数据。串行按 token 读取权威详情，不解析展示日期。
      const needsMetadata = !m.create_time || !(m.title || m.topic) || ((fullScan || automatic) && m.status === undefined);
      let metadata = m;
      if (needsMetadata) {
        try {
          const result = await runLarkMinutesCmd([
            'minutes', 'minutes', 'get', '--minute-token', tokenKey, '--as', 'user', '--format', 'json',
          ], { env, timeout: LARK_MINUTES_ATTEMPT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 });
          const parsed = larkResponse(result);
          singleLarkResult(parsed, 1);
          metadata = parsed?.data?.minute;
          // 0 和 1 均有完整详情样本，不据状态推断完成度，后续仍核对身份、标题和内容。
          if (incomplete(metadata) || metadata?.token !== tokenKey || !metadata.title?.trim() ||
              !/^\d{13}$/.test(metadata.create_time) ||
              ((m.title || m.topic) && (m.title || m.topic) !== metadata.title) ||
              (m.create_time && String(m.create_time) !== String(metadata.create_time))) throw new Error();
        } catch {
          if (fullScan || automatic) throw new Error('妙记元数据核对失败');
          warnings.push('妙记元数据核对失败');
          continue;
        }
      }
      const title = String(metadata.title || metadata.topic);
      if ((fullScan || automatic || needsMetadata) && (!title.trim() || ![0, 1, '0', '1'].includes(metadata.status) ||
          (m.status !== undefined && String(m.status) !== String(metadata.status)))) {
        if (fullScan || automatic) throw new Error('妙记元数据核对失败');
        warnings.push('妙记元数据核对失败');
        continue;
      }
      const timestamp = String(metadata.create_time ?? '');
      const milliseconds = /^\d{13}$/.test(timestamp) ? Number(timestamp) :
        /^\d{10}$/.test(timestamp) ? Number(timestamp) * 1000 : NaN;
      if (!Number.isFinite(milliseconds) || milliseconds <= 0 || (fullScan && milliseconds > now.getTime())) {
        if (fullScan || automatic) throw new Error('妙记时间不完整');
        warnings.push('妙记时间不完整');
        continue;
      }
      const occurredAt = new Date(milliseconds).toISOString();
      let summaryText = '';
      let todoText = '';
      let isEmptyUpstreamArtifact = false;
      try {
        const detOut = await runLarkMinutesCmd(
          ['minutes', '+detail', '--as', 'user', '--minute-tokens', tokenKey, '--summary', '--todo', '--format', 'json'],
          { env, timeout: LARK_MINUTES_ATTEMPT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
        );
        const det = larkResponse(detOut);
        singleLarkResult(det, 1);
        const entries = det?.data?.minutes ?? det?.data?.items;
        const entry = Array.isArray(entries) ? entries[0] : (det?.data ?? det);
        const content = entry?.artifacts ?? entry;
        const baseDetailValid = !incomplete(entry) && !incomplete(content) &&
          (!entries || (Array.isArray(entries) && entries.length === 1)) &&
          typeof content?.summary === 'string' && Array.isArray(content.todos) &&
          (entry.minute_token ?? entry.token ?? entry.id) === tokenKey &&
          (entry.status === undefined || String(entry.status) === String(metadata.status)) &&
          (entry.title == null || entry.title === title) && (!needsMetadata || Boolean(entry.title));
        // 严格区分：上游确认空产物（summary === '' 且 todos 为空且无章节/关键词等二次产物）走显式隔离计数，
        // 绝不用标题替代摘要；空白字符串（如 ' '）或有待办/章节却缺摘要仍按详情损坏拒绝。
        const emptyClipConfirmed = baseDetailValid && content.summary === '' &&
          content.todos.length === 0 && !hasNonEmptyMinuteArtifacts(content);
        if ((fullScan || automatic || needsMetadata) && (!baseDetailValid || (!content.summary.trim() && !emptyClipConfirmed)))
          throw new Error('妙记详情核对失败');
        if (emptyClipConfirmed) {
          isEmptyUpstreamArtifact = true;
        } else {
          summaryText = typeof content?.summary === 'string' ? content.summary : JSON.stringify(content?.summary ?? '');
          todoText = Array.isArray(content?.todos) ? content.todos.map(t => t.content || t.title || t.text || '').filter(Boolean).join('；') : '';
        }
      } catch {
        if (fullScan || automatic) throw new Error('妙记详情核对失败');
        if (needsMetadata) {
          warnings.push('妙记详情核对失败');
          continue;
        }
        warnings.push('minutes detail skipped');
      }
      if (isEmptyUpstreamArtifact) {
        if (automatic && !allowEmpty) throw new Error('妙记空产物需隔离确认');
        if (fullScan) {
          minutesCounts.total++;
          minutesCounts.emptyArtifacts++;
          if (Array.isArray(emptyArtifactQuarantine)) {
            emptyArtifactQuarantine.push({
              tokenSha256: createHash('sha256').update(tokenKey).digest('hex').slice(0, 16),
              status: String(metadata.status),
              occurredAt,
              reason: 'empty_upstream_artifacts',
            });
          }
        } else {
          warnings.push(`minutes empty upstream artifact quarantined (${createHash('sha256').update(tokenKey).digest('hex').slice(0, 12)})`);
        }
        continue;
      }

      const adjudication = adjudications && Object.hasOwn(adjudications, tokenKey) ? adjudications[tokenKey] : null;
      let match;
      if (adjudication) {
        if (adjudication.decision === 'exclude_non_single_org') {
          if (fullScan) {
            minutesCounts.total++;
            minutesCounts.adjudicatedExcluded = (minutesCounts.adjudicatedExcluded ?? 0) + 1;
          }
          continue;
        }
        const targetOrg = orgs.find(o => o.ref?.id === adjudication.organizationId &&
          !['internal', 'vendor'].includes(o.properties?.orgRole) && o.properties?.confirmationState !== 'revoked');
        if (!targetOrg) throw new Error('妙记裁决组织无效');
        const oppIds = [...new Set((oppByOrgId.get(targetOrg.ref.id) ?? []).filter(Boolean))].sort();
        match = {
          organizationId: targetOrg.ref.id,
          opportunityId: oppIds.length === 1 ? oppIds[0] : undefined,
          issues: oppIds.length > 1 ? [{ field: 'matchedOpportunityId', reason: 'ambiguous_opportunity', candidateIds: oppIds }] : [],
        };
      } else {
        match = matchScheduleRelationships(`${title} ${summaryText} ${todoText}`, orgs, oppByOrgId, { historical: true });
      }
      if (fullScan) {
        minutesCounts.total++;
        if (match.issues.length) {
          const reason = match.issues[0].reason;
          if (reason === 'ambiguous_organization') minutesCounts.ambiguousOrganization++;
          else if (reason === 'ambiguous_opportunity') minutesCounts.ambiguousOpportunity++;
          else minutesCounts.otherIssue++;
          // 继续只读扫描其余条目以取得完整计数，任何歧义都会阻断整批签名。
          continue;
        }
        if (match.organizationId) minutesCounts.matched++;
        else minutesCounts.unmatchedOrganization++;
      }
      if (!match.organizationId) {
        if (match.issues.length) identityIssues.push({ evidenceId: evId, ...match.issues[0] });
        continue;
      }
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
    if (fullScan) {
      if (['历史纪要未获原始来源核实', '妙记元数据核对失败', '妙记时间不完整', '妙记详情核对失败', '妙记分页超限', '妙记总数不符', '妙记分页不完整', '妙记 ID 缺失或重复', '妙记裁决无效', '妙记裁决组织无效'].includes(err.message)) throw err;
      throw new Error('妙记列表读取失败');
    }
    if (automatic) throw new Error('妙记采集不完整');
    warnings.push('feishu minutes read warning');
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
  let minutesFullScan = false;
  let taskCompletionsOnly = false;
  let dryRun = false;
  let triggerPipelines = true;
  let forceTrigger = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--minutes-only') minutesOnly = true;
    else if (a === '--full-minutes') minutesFullScan = true;
    else if (a === '--task-completions-only') taskCompletionsOnly = true;
    else if (a === '--dry-run') dryRun = true;
    else if (a === '--trigger-pipelines') triggerPipelines = true;
    else if (a === '--no-trigger') triggerPipelines = false;
    else if (a === '--force-trigger') forceTrigger = true;
  }
  return {
    minutesOnly,
    ...(minutesFullScan ? { minutesFullScan } : {}),
    taskCompletionsOnly,
    dryRun,
    triggerPipelines,
    forceTrigger,
  };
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

  const fullScan = Boolean(opts.minutesFullScan);
  const [orgs, opps, existingEvidences, existingSchedules] = await Promise.all([
    queryAllObjects(gatewayUrl, token, 'Organization', fetchImpl),
    queryAllObjects(gatewayUrl, token, 'Opportunity', fetchImpl),
    queryAllObjects(gatewayUrl, token, 'Evidence', fetchImpl),
    fullScan ? queryAllObjects(gatewayUrl, token, 'ScheduleEvent', fetchImpl) : Promise.resolve([]),
  ]);
  const oppByOrgId = await buildOppByOrgId(gatewayUrl, token, opps, fetchImpl);
  const minutesPolicy = loadMinutesPolicy(homeDir);
  const minutesCounts = { total: 0, matched: 0, unmatchedOrganization: 0,
    ambiguousOrganization: 0, ambiguousOpportunity: 0, emptyArtifacts: 0, otherIssue: 0 };

  const existingMinutes = seedExistingMinutesMap(existingEvidences);
  // In --full-minutes mode, rebuild feishu_minutes from upstream so opportunity/org attribution changes heal cleanly,
  // while preserving valid action-owned meetingFollowThroughStatus and emitting schedule-derived ev-cal-* rows.
  const minutesById = fullScan ? new Map() : existingMinutes;
  const newMinutesCount = await fetchFeishuMinutesIntoMap({
    minutesById,
    orgs,
    oppByOrgId,
    larkCli,
    env,
    runCommand,
    warnings,
    identityIssues,
    fullScan,
    allowEmpty: minutesPolicy.allowEmptyArtifactQuarantine,
    minutesCounts,
    adjudications: minutesPolicy.adjudications,
    now,
    ...(opts.minutesRetryDelayMs !== undefined ? { retryDelayMs: opts.minutesRetryDelayMs } : {}),
  });

  const blockedSchedules = new Set();
  if (fullScan) {
    const followThroughStatuses = new Set(['pending', 'proposed', 'completed', 'skipped']);
    for (const [id, row] of minutesById) {
      const old = existingMinutes.get(id);
      if (row.sourceSystem === 'feishu_minutes' && old?.sourceSystem === 'feishu_minutes' &&
          followThroughStatuses.has(old.meetingFollowThroughStatus)) {
        row.meetingFollowThroughStatus = old.meetingFollowThroughStatus;
      }
    }
    const personalDenyIds = await resolvePersonalCalendarDenyIds({
      personalDenyIds: opts.personalDenyIds,
      requirePersonalDenyList: opts.requirePersonalDenyList !== false,
      fetchImpl,
    });
    for (const scObj of existingSchedules) {
      const p = scObj?.properties ?? {};
      const scId = scObj?.ref?.id ?? p.id ?? '';
      if (!scId) continue;
      if (isIsolatedPersonalScheduleProps(p, personalDenyIds)) {
        blockedSchedules.add(scId);
        continue;
      }
      const sc = {
        ...p,
        id: scId,
        matchedOrganizationId: cleanReference(p.matchedOrganizationId),
        matchedOpportunityId: cleanReference(p.matchedOpportunityId),
        relationshipReview: p.relationshipReview ?? '',
      };
      if (!sc.eventKind || !sc.status) continue;
      if (sc.status === 'cancelled' || !sc.matchedOrganizationId ||
          !['client_meeting', 'sales_demo', 'delivery_review', 'partner_sync'].includes(sc.eventKind)) continue;
      const end = Date.parse(sc.endAt);
      if (!Number.isFinite(end)) continue;
      if (end > now.getTime()) continue;
      const evId = 'ev-cal-' + createHash('sha256').update(sc.id).digest('hex').slice(0, 20);
      if (now.getTime() - end > 14 * 86400_000 && !existingMinutes.has(evId)) continue;
      if (!sc.startAt || !sc.sourceVersion || !sc.name || sc.relationshipReview) continue;
      minutesById.set(evId, completedMeetingRow(sc, evId, new Date(end).toISOString()));
    }
  }

  const { blockedEvidence } = collectDuplicateScheduleEvidence(minutesById, blockedSchedules);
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
    csvChange?.changed || (forceTrigger && taskCompletionSignals) ? ['feishu-bound-task-completion-pipeline'] : [];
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
  const automatic = triggerPipelines && !forceTrigger && !dryRun;
  let calendarFailed = false, minutesFailed = false;
  const scheduleHeaders = [...SCHEDULE_HEADERS];
  const scheduleById = new Map();
  const identityIssues = [];
  const blockedSchedules = new Set();
  const personalDenyIds = await resolvePersonalCalendarDenyIds({
    personalDenyIds: opts.personalDenyIds,
    requirePersonalDenyList: opts.requirePersonalDenyList !== false,
    fetchImpl,
  });
  for (const sc of existingSchedules) {
    const p = sc.properties ?? {};
    const id = sc.ref?.id;
    if (!id) continue;
    if (isIsolatedPersonalScheduleProps(p, personalDenyIds)) {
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
    const parsed = larkResponse(calOut);
    const events = Array.isArray(parsed?.data) ? parsed.data : (parsed?.data?.items ?? parsed?.data?.events ?? parsed?.items);
    if (!Array.isArray(events) || events.some(incomplete)) throw new Error('飞书日历快照无有效事件列表');
    singleLarkResult(parsed, events.length);
    const index = buildCalendarIndex([...scheduleById.values()], events);
    index.blocked.forEach(id => blockedSchedules.add(id));
    identityIssues.push(...index.issues);
    const observations = calendarObservations(events, personalDenyIds, automatic ? 'agenda' : 'manual');
    for (const { ev, identity, conflict, summary, desc, personal, cancelled, startAt, endAt } of observations.values()) {
      if (!summary || personal || cancelled) continue;
      if (!startAt || !endAt || Date.parse(endAt) <= Date.parse(startAt) || !identity.eventId) continue;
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
  } catch {
    calendarFailed = automatic;
    warnings.push('feishu calendar read warning');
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
  const scheduleWrite = dryRun || calendarFailed
    ? { path: scheduleCsvPath, changed: false, skipped: true, rows: scheduleRows.length }
    : writeCsvIfChanged(scheduleCsvPath, scheduleHeaders, scheduleRows);

  // =========================================================================
  // 2. meeting_minutes.csv (Feishu Minutes + completed client schedules + existing meeting Evidence)
  // =========================================================================
  const minutesPolicy = loadMinutesPolicy(homeDir);
  const minutesById = seedExistingMinutesMap(existingEvidences);
  let newMinutesCount = 0;
  try {
    newMinutesCount = await fetchFeishuMinutesIntoMap({
      minutesById, orgs, oppByOrgId, larkCli, env, runCommand, warnings, identityIssues, automatic,
      adjudications: minutesPolicy.adjudications, allowEmpty: minutesPolicy.allowEmptyArtifactQuarantine, now,
    });
  } catch {
    minutesFailed = true;
    warnings.push('feishu minutes read warning');
  }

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
    minutesById.set(evId, completedMeetingRow(sc, evId, endedIso));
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
  // 妙记 CSV 还包含日程派生行。任一来源不完整时保留原件，独立的任务和资产照常处理。
  const minutesWrite = dryRun || calendarFailed || minutesFailed
    ? { path: minutesCsvPath, changed: false, skipped: true, rows: minutesRows.length }
    : writeCsvIfChanged(minutesCsvPath, MINUTES_HEADERS, minutesRows);
  const reviewPath = join(outputDir, 'calendar-identity-review.json');
  if (!dryRun) {
    writeFileIfChanged(reviewPath, JSON.stringify({ issues: identityIssues }, null, 2) + '\n', { mode: 0o600 });
  }

  // =========================================================================
  // 3. sales_assets.csv (Local ~/Documents/Forge/sales/ catalog, pinned Git commit SHA)
  // =========================================================================
  const assetCsvPath = join(outputDir, 'sales_assets.csv');
  let assetWrite;
  let assetRowCount = 0;
  try {
    const { assetHeaders, assetRows } = readAssetCatalog(salesDir);
    assetRowCount = assetRows.length;
    assetWrite = dryRun
      ? { path: assetCsvPath, changed: false, skipped: true, rows: assetRows.length }
      : writeCsvIfChanged(assetCsvPath, assetHeaders, assetRows);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    warnings.push(`Sales assets Git HEAD snapshot unverified (${msg}); retained existing sales_assets.csv`);
    assetWrite = { path: assetCsvPath, changed: false, skipped: true, reason: msg, rows: 0 };
  }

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
    ? await (automatic ? triggerAutomaticAuxPipelines : triggerFoundryPipelines)({
        gatewayUrl,
        token,
        pipelineNames: pipelinesToTrigger,
        fetcher: fetchImpl,
        timeoutMs: pipelineTimeoutMs,
        dryRun,
      }, scheduleWrite)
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
      sales_assets: { path: assetCsvPath, rows: assetRowCount },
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
  // 调度器仅在完整自动提取成功后才可核验，不能把部分触发或待定构建当成功。
  if (!args.minutesOnly && !args.taskCompletionsOnly && !args.dryRun && !args.forceTrigger && args.triggerPipelines) {
    if (summary.csvChanges.schedule_events.skipped || summary.csvChanges.meeting_minutes.skipped ||
        !['ok', 'no_change'].includes(summary.pipelineTrigger.status)) process.exitCode = 1;
  }
}

function hasGitWorktreeAncestor(startDir) {
  let cur = resolve(startDir);
  for (;;) {
    if (existsSync(join(cur, '.git'))) return true;
    const parent = dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

function pinForgeGitSnapshotContext(salesDir, gitExec = execFileSync) {
  const allowDirty = process.env.MDN_FORGE_ALLOW_DIRTY_SALES === '1';
  if (allowDirty) return { mode: 'disk' };
  const inGitAncestor = hasGitWorktreeAncestor(salesDir);
  let repoRoot;
  try {
    repoRoot = gitExec('git', ['-C', salesDir, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
  } catch (err) {
    if (inGitAncestor) {
      throw Object.assign(
        new Error(`Forge Git worktree detected at ${salesDir} but git rev-parse failed: ${err?.message ?? err}`),
        { code: 'FORGE_GIT_SNAPSHOT_UNVERIFIED' },
      );
    }
    return { mode: 'disk' };
  }
  if (!repoRoot) {
    if (inGitAncestor) {
      throw Object.assign(new Error(`Empty git toplevel for ${salesDir}`), { code: 'FORGE_GIT_SNAPSHOT_UNVERIFIED' });
    }
    return { mode: 'disk' };
  }
  let headCommit;
  try {
    headCommit = gitExec('git', ['-C', repoRoot, 'rev-parse', '--verify', 'HEAD^{commit}'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
  } catch (err) {
    throw Object.assign(
      new Error(`Forge Git HEAD commit unverified in ${repoRoot}: ${err?.message ?? err}`),
      { code: 'FORGE_GIT_SNAPSHOT_UNVERIFIED' },
    );
  }
  const realSales = existsSync(salesDir) ? realpathSync(salesDir) : resolve(salesDir);
  const realRepo = existsSync(repoRoot) ? realpathSync(repoRoot) : resolve(repoRoot);
  if (realSales !== realRepo && !realSales.startsWith(realRepo + '/')) {
    throw Object.assign(
      new Error(`Sales directory ${realSales} escaped Git root ${realRepo}`),
      { code: 'FORGE_GIT_SNAPSHOT_UNVERIFIED' },
    );
  }
  const prefix = realSales === realRepo ? '' : realSales.slice(realRepo.length + 1) + '/';
  const lsOut = gitExec('git', ['-C', realRepo, 'ls-tree', '-r', '-z', headCommit, ...(prefix ? ['--', prefix] : [])], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 16 * 1024 * 1024,
    timeout: 5000,
  });
  const trackedSet = new Set();
  for (const entry of lsOut.split('\0')) {
    if (!entry) continue;
    const tabIdx = entry.indexOf('\t');
    if (tabIdx > 0) trackedSet.add(entry.slice(tabIdx + 1));
  }
  return { mode: 'git', realRepo, headCommit, prefix, trackedSet, gitExec };
}

function resolvePublishedForgeAssetSnapshot(salesDir, relativeFile, ctx) {
  const fullPath = join(salesDir, relativeFile);
  if (ctx.mode === 'git') {
    const repoRel = (ctx.prefix + relativeFile).replace(/\\/g, '/');
    if (!ctx.trackedSet.has(repoRel)) {
      return null;
    }
    try {
      const committedBytes = ctx.gitExec('git', ['-C', ctx.realRepo, 'show', `${ctx.headCommit}:${repoRel}`], {
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 32 * 1024 * 1024,
        timeout: 5000,
      });
      const committedIso = ctx.gitExec('git', ['-C', ctx.realRepo, 'log', '-1', '--format=%cI', ctx.headCommit, '--', repoRel], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 3000,
      }).trim();
      if (!committedIso) {
        throw new Error(`Missing commit timestamp for ${ctx.headCommit}:${repoRel}`);
      }
      return {
        bytes: committedBytes,
        occurredAt: committedIso,
        canonicalRef: fullPath,
      };
    } catch (err) {
      throw Object.assign(
        new Error(`Failed reading pinned Git blob ${ctx.headCommit}:${repoRel}: ${err?.message ?? err}`),
        { code: 'FORGE_GIT_SNAPSHOT_UNVERIFIED' },
      );
    }
  }
  if (!existsSync(fullPath)) return null;
  return {
    bytes: readFileSync(fullPath),
    occurredAt: statSync(fullPath).mtime.toISOString(),
    canonicalRef: fullPath,
  };
}

export function readAssetCatalog(salesDir, options = {}) {
  const assetHeaders = [
    'id', 'name', 'assetKind', 'version', 'reuseScope', 'status',
    'canonicalRef', 'description',
    'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
  ];
  const ctx = pinForgeGitSnapshotContext(salesDir, options.gitExec ?? execFileSync);
  const assetRows = [];
  for (const item of SALES_ASSET_CATALOG) {
    const snap = resolvePublishedForgeAssetSnapshot(salesDir, item.file, ctx);
    if (!snap) continue;
    const fileSha = createHash('sha256').update(snap.bytes).digest('hex').slice(0, 16);
    assetRows.push({
      id: item.id,
      name: item.name,
      assetKind: item.assetKind,
      version: item.version,
      reuseScope: 'client_reusable',
      status: 'active',
      canonicalRef: snap.canonicalRef,
      description: item.description,
      sourceSystem: 'forge_sales_repo',
      sourceId: item.file,
      sourceVersion: fileSha,
      occurredAt: snap.occurredAt,
      confirmationState: 'confirmed',
    });
  }
  return { assetHeaders, assetRows, headCommit: ctx.headCommit ?? null };
}

export async function verifyScheduleSnapshot({
  homeDir = resolveDefaultHome(),
  gatewayUrl = resolveDefaultGatewayUrl(),
  token,
  now = new Date(),
  fetchImpl = fetch,
  runCommand = defaultExecRunner(),
  larkCli = resolveDefaultLarkCli(),
  personalDenyIds = null,
  requirePersonalDenyList = true,
  calendarId = 'primary',
}) {
  const types = ['Organization', 'Opportunity', 'ScheduleEvent'];
  const groups = await Promise.all(types.map(t => queryAllObjects(gatewayUrl, token, t, fetchImpl)));
  const [orgs, opps, existingSchedules] = groups;
  for (const [i, rows] of groups.entries()) {
    if (rows.some(o => !o.ref?.id || o.ref.type !== types[i] || o.properties?.id !== o.ref.id) ||
        new Set(rows.map(o => o.ref.id)).size !== rows.length) throw new Error('来源对象身份缺失或重复');
  }
  const oppByOrgId = await buildOppByOrgId(gatewayUrl, token, opps, fetchImpl);
  const denyIds = await resolvePersonalCalendarDenyIds({ personalDenyIds, requirePersonalDenyList, fetchImpl });

  const windowStartMs = now.getTime() - 7 * 86400_000;
  const windowEndMs = now.getTime() + 14 * 86400_000;
  const startSec = Math.floor(windowStartMs / 1000);
  const endSec = Math.floor(windowEndMs / 1000);
  const env = buildAugmentedEnv(process.env);
  const INSTANCE_VIEW_CAP = 1000;
  let explicitList = false;

  async function fetchInstanceViewRange(rangeStartSec, rangeEndSec) {
    const collected = [];
    let pageToken, reported;
    const pages = new Set();
    do {
      if (pages.size >= 50) throw new Error('日程分页超限');
      const args = [
        'calendar', 'events', 'instance_view',
        '--calendar-id', calendarId,
        '--start-time', String(rangeStartSec),
        '--end-time', String(rangeEndSec),
        '--as', 'user',
        '--format', 'json',
        ...(pageToken ? ['--params', JSON.stringify({ page_token: pageToken })] : []),
      ];
      let out;
      try {
        out = await runCommand(larkCli, args, { env, timeout: 45_000, maxBuffer: 8 * 1024 * 1024 });
      } catch {
        throw new Error('日程列表读取失败');
      }
      let parsed;
      try {
        parsed = larkResponse(out);
      } catch {
        throw new Error('日程列表读取失败');
      }
      const data = parsed?.data;
      // instance_view 的成功空窗可能恰好返回 data: {}，仅承认 user 首页面的原始形态。
      if (!pageToken && out?.ok === true && parsed?.ok === true && parsed.identity === 'user' &&
          Object.keys(parsed).length === 3 && data && typeof data === 'object' &&
          !Array.isArray(data) && !Object.keys(data).length) return [];
      if (!Array.isArray(data?.items)) throw new Error('日程列表读取失败');
      explicitList = true;
      if (data.items.some(incomplete)) throw new Error('日程列表读取失败');
      if (data.items.length >= INSTANCE_VIEW_CAP ||
          (data.page_token && data.next_page_token && data.page_token !== data.next_page_token))
        throw new Error('日程分页不完整');
      collected.push(...data.items);
      reported = checkTotal(reported, collected.length, data.has_more === true, '日程分页不完整', parsed, parsed.meta, data);
      if (data.has_more === false || data.has_more === undefined) {
        if (data.next_page_token || data.page_token) throw new Error('日程分页不完整');
        break;
      }
      pageToken = data.page_token ?? data.next_page_token;
      if (data.has_more !== true || !data.items.length || typeof pageToken !== 'string' ||
          !pageToken.trim() || pages.has(pageToken)) {
        throw new Error('日程分页不完整');
      }
      pages.add(pageToken);
    } while (pageToken);
    return collected;
  }

  // 飞书 calendar events instance_view 单窗上限 1000 且通常无分页令牌：
  // 每窗（含所有分页）内身份必须唯一。相邻子窗可重复观测跨界事件，但都须与整窗逐项一致。
  const events = await fetchInstanceViewRange(startSec, endSec);
  const observations = calendarObservations(events, denyIds, 'window');
  const chunkSpan = 7 * 86400;
  const seen = new Set();
  for (let s = startSec; s < endSec; s += chunkSpan) {
    const chunk = await fetchInstanceViewRange(s, Math.min(endSec, s + chunkSpan));
    for (const [key, item] of calendarObservations(chunk, denyIds, 'window')) {
      const full = observations.get(key);
      if (!full) throw new Error('日程分页不完整');
      if (item.snapshot !== full.snapshot) throw new Error('日程归属或观测冲突');
      seen.add(key);
    }
  }
  if (!explicitList || seen.size !== observations.size) throw new Error('日程分页不完整');

  const scheduleCounts = {
    totalObserved: 0,
    excludedPersonal: 0,
    excludedCancelled: 0,
    companyIncluded: 0,
    historicalPreserved: 0,
    identityIssues: 0,
  };

  const existingById = new Map();
  for (const sc of existingSchedules) {
    const p = sc.properties ?? {};
    const id = sc.ref.id;
    if (isIsolatedPersonalScheduleProps(p, denyIds)) {
      scheduleCounts.identityIssues += 1;
      throw Object.assign(new Error('日程归属或观测冲突'), { scheduleCounts });
    }
    existingById.set(id, {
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

  const index = buildCalendarIndex([...existingById.values()], events);
  if (index.issues.length || index.blocked.size) {
    scheduleCounts.identityIssues += index.issues.length || index.blocked.size;
    throw Object.assign(new Error('日程归属或观测冲突'), { scheduleCounts });
  }

  const verifiedById = new Map();
  const seenUpstreamIds = new Set();
  for (const { ev, identity, summary, desc, personal, cancelled, startAt, endAt } of observations.values()) {
    scheduleCounts.totalObserved += 1;
    seenUpstreamIds.add(identity.eventId);
    if (personal) {
      scheduleCounts.excludedPersonal += 1;
      continue;
    }
    if (cancelled) {
      scheduleCounts.excludedCancelled += 1;
      continue;
    }
    const resolved = index.resolve(identity, desc);
    if (resolved.issue) {
      scheduleCounts.identityIssues += 1;
      throw Object.assign(new Error('日程归属或观测冲突'), { scheduleCounts });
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
    if (match.issues.length) {
      scheduleCounts.identityIssues += match.issues.length;
      throw Object.assign(new Error('日程归属或观测冲突'), { scheduleCounts });
    }
    const eventKind = previous?.eventKind ?? (match.organizationId
      ? (/demo|演示|原型/i.test(summary) ? 'sales_demo' : /交付|评审|验收/i.test(summary) ? 'delivery_review' : 'client_meeting')
      : (/伙伴|合作|生态/i.test(summary) ? 'partner_sync' : /出差|航班|高铁/i.test(summary) ? 'travel_business' : 'internal_meeting'));
    const safeName = desensitizeIntakeText(summary, 300, '公司日程');
    const safeLoc = ev.location?.name ? desensitizeIntakeText(String(ev.location.name), 200, '') : '';
    const safeAgenda = desc ? desensitizeIntakeText(desc, 1200, '') : '';
    const version = createHash('sha256').update(JSON.stringify([safeName, startAt, endAt, safeLoc, safeAgenda])).digest('hex').slice(0, 16);
    verifiedById.set(id, {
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
      relationshipReview: preserveMatch ? previous.relationshipReview : '',
      sourceSystem: previous?.sourceSystem ?? 'feishu_calendar',
      sourceId: previous?.sourceId ?? identity.eventId,
      sourceVersion: `fcal:${version}`,
      occurredAt: startAt,
      confirmationState: 'confirmed',
    });
    scheduleCounts.companyIncluded += 1;
  }

  for (const [id, old] of existingById) {
    if (verifiedById.has(id)) continue;
    const startMs = Date.parse(old.startAt);
    const endMs = Date.parse(old.endAt);
    if (!old.name || !old.sourceVersion || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new Error('历史日程未获原始来源核实');
    }
    const overlapsWindow = endMs >= windowStartMs && startMs <= windowEndMs;
    if (old.sourceSystem === 'feishu_calendar' && overlapsWindow && old.status !== 'cancelled' &&
        !seenUpstreamIds.has(old.externalCalendarEventId || old.sourceId)) {
      throw new Error('历史日程未获原始来源核实');
    }
    if (!overlapsWindow || old.sourceSystem !== 'feishu_calendar') {
      verifiedById.set(id, old);
      scheduleCounts.historicalPreserved += 1;
    }
  }

  const finalIndex = buildCalendarIndex([...verifiedById.values()], []);
  if (finalIndex.issues.length || finalIndex.blocked.size) {
    scheduleCounts.identityIssues += finalIndex.issues.length || finalIndex.blocked.size;
    throw Object.assign(new Error('日程归属或观测冲突'), { scheduleCounts });
  }
  const rows = [...verifiedById.values()].sort((a, b) => a.id.localeCompare(b.id));
  return {
    complete: true,
    confirmedEmpty: !rows.length,
    rows: rows.length,
    coverage: scheduleCounts,
    csv: formatCsv(SCHEDULE_HEADERS, rows),
  };
}

export async function verifyAuxSnapshot(source, { homeDir, gatewayUrl, token, salesDir = resolveSalesDir(), now = new Date(),
  fetchImpl = fetch, runCommand = defaultExecRunner(), allowEmptyArtifactQuarantine = undefined,
  adjudications = undefined, personalDenyIds = null, requirePersonalDenyList = undefined, calendarId = 'primary' }) {
  if (source === 'assets') {
    const { assetHeaders, assetRows } = readAssetCatalog(salesDir);
    if (!assetRows.length || assetRows.length !== SALES_ASSET_CATALOG.length) throw new Error('销售资产缺失');
    return { complete: true, rows: assetRows.length, csv: formatCsv(assetHeaders, assetRows) };
  }
  if (source === 'tasks') {
    const config = resolveFeishuTaskInboundConfig({ allowlistPath: join(homeDir,'state','feishu-task-inbound-allowlist.json') });
    if (config.mode !== 'all_linked') throw new Error('非全量待办模式');
    return extractBoundFeishuCompletions(token, { ...config, homeDir, gatewayUrl, verifySnapshot: true, dryRun: true,
      fetchImpl, runCommand });
  }
  if (source === 'schedules') {
    return verifyScheduleSnapshot({
      homeDir, gatewayUrl, token, now, fetchImpl, runCommand, personalDenyIds,
      requirePersonalDenyList: requirePersonalDenyList ?? true, calendarId,
    });
  }
  if (source !== 'minutes') throw new Error('未知采集类型');
  const types = ['Organization', 'Opportunity', 'ScheduleEvent', 'Evidence'];
  const groups = await Promise.all(types.map(t => queryAllObjects(gatewayUrl, token, t, fetchImpl)));
  const [orgs, opps, events, evidence] = groups;
  for (const [i, rows] of groups.entries()) {
    if (rows.some(o => !o.ref?.id || o.ref.type !== types[i] || o.properties?.id !== o.ref.id) ||
        new Set(rows.map(o => o.ref.id)).size !== rows.length) throw new Error('来源对象身份缺失或重复');
  }
  const policy = (allowEmptyArtifactQuarantine === undefined || adjudications === undefined)
    ? loadMinutesPolicy(homeDir) : { allowEmptyArtifactQuarantine: false, adjudications: {} };
  const effectiveAllowEmpty = allowEmptyArtifactQuarantine ?? policy.allowEmptyArtifactQuarantine;
  const effectiveAdjudications = adjudications ?? policy.adjudications;
  const oppByOrgId = await buildOppByOrgId(gatewayUrl, token, opps, fetchImpl);
  const minutesById = new Map(), warnings = [], identityIssues = [], emptyArtifactQuarantine = [];
  const minutesCounts = { total: 0, matched: 0, unmatchedOrganization: 0,
    ambiguousOrganization: 0, ambiguousOpportunity: 0, emptyArtifacts: 0, otherIssue: 0 };
  const existingMinutes = seedExistingMinutesMap(evidence);
  await fetchFeishuMinutesIntoMap({ minutesById, orgs, oppByOrgId, larkCli: resolveDefaultLarkCli(),
    env: buildAugmentedEnv(process.env), runCommand, warnings, identityIssues, fullScan: true,
    requiredHistory: existingMinutes.values(), minutesCounts, emptyArtifactQuarantine, adjudications: effectiveAdjudications, now });
  if (minutesCounts.ambiguousOrganization || minutesCounts.ambiguousOpportunity)
    throw Object.assign(new Error('妙记归属歧义'), { minutesCounts });
  if (warnings.length || identityIssues.length || minutesCounts.otherIssue)
    throw Object.assign(new Error('妙记采集不完整'), { minutesCounts });
  if (minutesCounts.emptyArtifacts > 0 && !effectiveAllowEmpty)
    throw Object.assign(new Error('妙记空产物需隔离确认'), { minutesCounts, emptyArtifactQuarantine });
  const needsMinutesPersonalDenyList =
    requirePersonalDenyList === true ||
    (requirePersonalDenyList !== false && events.some(e => hasScheduleExternalCalendarId(e?.properties)));
  const minutesDenyIds = await resolvePersonalCalendarDenyIds({
    personalDenyIds,
    requirePersonalDenyList: needsMinutesPersonalDenyList,
    fetchImpl,
  });
  const blockedMinutesSchedules = new Set();
  // 全量核对日程派生证据。只从当前非个人 ScheduleEvent 重建，历史 Evidence 仅用于拒绝遗漏或残留个人证据。
  for (const { properties: rawSc, ref } of events) {
    const scId = rawSc?.id ?? ref?.id ?? '';
    if (isIsolatedPersonalScheduleProps(rawSc, minutesDenyIds)) {
      if (scId) blockedMinutesSchedules.add(scId);
      continue;
    }
    const sc = {
      ...rawSc,
      id: scId,
      matchedOrganizationId: cleanReference(rawSc?.matchedOrganizationId),
      matchedOpportunityId: cleanReference(rawSc?.matchedOpportunityId),
      relationshipReview: rawSc?.relationshipReview ?? '',
    };
    if (!sc.eventKind || !sc.status) throw new Error('日程缺字段');
    if (sc.status === 'cancelled' || !sc.matchedOrganizationId ||
        !['client_meeting', 'sales_demo', 'delivery_review', 'partner_sync'].includes(sc.eventKind)) continue;
    const end = Date.parse(sc.endAt);
    if (!Number.isFinite(end)) throw new Error('日程来源不完整');
    if (end > now.getTime()) continue;
    const evId = 'ev-cal-' + createHash('sha256').update(sc.id).digest('hex').slice(0, 20);
    if (now.getTime() - end > 14 * 86400_000 && !existingMinutes.has(evId)) continue;
    if (!sc.startAt || !sc.sourceVersion || !sc.name || sc.relationshipReview)
      throw new Error('日程来源不完整');
    minutesById.set(evId, completedMeetingRow(sc, evId, new Date(end).toISOString()));
  }
  const { blockedEvidence: blockedVerifyEvidence } = collectDuplicateScheduleEvidence(minutesById, blockedMinutesSchedules);
  for (const blockedId of blockedVerifyEvidence) {
    minutesById.delete(blockedId);
  }
  const followThroughStatuses = new Set(['pending', 'proposed', 'completed', 'skipped']);
  for (const [id, old] of existingMinutes) {
    const current = minutesById.get(id);
    if (!current || current.sourceSystem !== old.sourceSystem ||
        current.sourceId !== old.sourceId || current.sourceVersion !== old.sourceVersion)
      throw new Error('历史纪要未获原始来源核实');
    // 会后跟进状态由本体 Action 维护（initial(MeetingMinutesSource)），在原始纪要内容核实一致后予以保留。
    if (current.sourceSystem === 'feishu_minutes' && old.meetingFollowThroughStatus) {
      if (!followThroughStatuses.has(old.meetingFollowThroughStatus))
        throw new Error('历史纪要未获原始来源核实');
      current.meetingFollowThroughStatus = old.meetingFollowThroughStatus;
    }
  }
  const rows = [...minutesById.values()].sort((a,b) => a.id.localeCompare(b.id));
  return {
    complete: true,
    confirmedEmpty: !rows.length,
    rows: rows.length,
    coverage: minutesCounts,
    ...(emptyArtifactQuarantine.length ? { quarantinedEmptyArtifacts: emptyArtifactQuarantine } : {}),
    csv: formatCsv(MINUTES_HEADERS, rows),
  };
}

function completedMeetingRow(sc, evId, endedIso) {
  return {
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
  };
}
