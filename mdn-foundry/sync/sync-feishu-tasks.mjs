#!/usr/bin/env node
/**
 * MDNCompany Bidirectional Feishu Task Sync Helper (Item #83)
 *
 * Safe `--dry-run` by default; pass `--apply` to commit governed Ontology Actions.
 * --audit-bindings verifies open items without mutating them or authorizing immediate effects.
 * --outbound-only <WorkItem ID> scopes a completion run to one item with no ingestion.
 *
 * 1. Input A (Dynamic Inbound Completion Detection):
 *    - Honors `resolveFeishuTaskInboundConfig()` (`all_linked` by default when allowlist is absent
 *      or `{ "mode": "all_linked" }`; respects explicit `workItems` allowlist or `disabled`).
 *    - Verifies real Feishu completion status for open `WorkItem`s with `sourceSystem === 'feishu_task'`
 *      and unique 1:1 GUID binding, then invokes guarded `ApplyFeishuTaskCompletion`.
 * 2. Input B (Configured Company Tasklist Ingestion):
 *    - Reads ONLY explicitly configured `CRM` (`MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID`) and
 *      `业务运营` (`MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID`) Feishu tasklists (refusing personal list GUID).
 *    - Ingests genuinely new open company tasks via `RecordWorkItem` with strict `sourceId = guid` dedupe
 *      (never resurrects closed WorkItems; never echoes back outbound ExternalDispatch `task_create` tasks).
 * 3. Output (Outbound Governed Completion Sync):
 *    - When a uniquely bound `WorkItem` (`sourceSystem === 'feishu_task'`, `sourceId = guid`) is
 *      `done` and its self-owned company task is confirmed still open, dispatches Tier-1
 *      `RequestSelfExternalAction(connector='feishu_task', operation='task_complete')` through
 *      MDNCompany's governed outbox (never bypassing governance or calling `task +complete` directly).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildAugmentedEnv, desensitizeIntakeText } from './collect-comm-intake.mjs';
import { FEISHU_TASK_GUID_RE, resolveFeishuTaskInboundConfig } from './extract-aux-pipeline-inputs.mjs';

const execFileAsync = promisify(execFile);

const DEFAULT_COMPANY_HOME = join(homedir(), '.mdn-company');
const DEFAULT_PERSONAL_HOME = join(homedir(), '.mdn-personal');
const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:4780';
const DEFAULT_OWNER_PERSON_ID = 'person-sonic';

const OPEN_WORK_ITEM_STATUSES = new Set(['todo', 'in_progress', 'blocked']);
const PRIVATE_PREFIX_RE = /^\s*\[(?:私人|个人|private)\]/i;

function sha256Hex(val) {
  return createHash('sha256').update(String(val)).digest('hex');
}

function parseEnvFile(path) {
  if (!path || !existsSync(path)) return {};
  const out = {};
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

function parseJsonBestEffort(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  try {
    return JSON.parse(s);
  } catch {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(s.slice(a, b + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseFeishuDueIso(due) {
  if (!due) return undefined;
  const raw = typeof due === 'object' ? due.timestamp ?? due.date : due;
  if (!raw) return undefined;
  const s = String(raw).trim();
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    const ms = n > 1e11 ? n : n * 1000;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return `${s}T18:00:00+08:00`;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

export function isFeishuTaskCompleted(task) {
  if (!task || typeof task !== 'object') return false;
  if (String(task.status ?? '').trim().toLowerCase() === 'done') return true;
  const completedAt = String(task.completed_at ?? '').trim();
  return /^[1-9]\d{0,15}$/.test(completedAt);
}

export function resolveCompanyFeishuTasklists({
  explicitCrm = undefined,
  explicitOps = undefined,
  explicitPersonal = undefined,
  env = process.env,
  companyHomeDir = DEFAULT_COMPANY_HOME,
  personalHomeDir = DEFAULT_PERSONAL_HOME,
} = {}) {
  const compEnv = companyHomeDir ? parseEnvFile(join(companyHomeDir, 'env')) : {};
  const persEnv = personalHomeDir ? parseEnvFile(join(personalHomeDir, 'env')) : {};

  const cleanGuid = raw => {
    const v = String(raw ?? '').trim().toLowerCase();
    return FEISHU_TASK_GUID_RE.test(v) ? v : null;
  };

  const personalGuid =
    explicitPersonal !== undefined
      ? cleanGuid(explicitPersonal)
      : cleanGuid(env?.MDN_PERSONAL_FEISHU_TASKLIST_GUID) ??
        cleanGuid(persEnv.MDN_PERSONAL_FEISHU_TASKLIST_GUID) ??
        cleanGuid(compEnv.MDN_PERSONAL_FEISHU_TASKLIST_GUID);

  const rawCrm =
    explicitCrm !== undefined
      ? cleanGuid(explicitCrm)
      : cleanGuid(env?.MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID) ??
        cleanGuid(compEnv.MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID);

  const rawOps =
    explicitOps !== undefined
      ? cleanGuid(explicitOps)
      : cleanGuid(env?.MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID) ??
        cleanGuid(compEnv.MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID);

  const warnings = [];
  let crmGuid = rawCrm;
  let opsGuid = rawOps;
  if (personalGuid && crmGuid && crmGuid === personalGuid) {
    warnings.push('Ignored MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID because it matches personal tasklist GUID');
    crmGuid = null;
  }
  if (personalGuid && opsGuid && opsGuid === personalGuid) {
    warnings.push('Ignored MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID because it matches personal tasklist GUID');
    opsGuid = null;
  }

  const tasklists = [];
  if (crmGuid) {
    tasklists.push({ kind: 'crm', label: 'CRM', guid: crmGuid });
  }
  if (opsGuid && opsGuid !== crmGuid) {
    tasklists.push({ kind: 'ops', label: '业务运营', guid: opsGuid });
  }

  return {
    crmGuid,
    opsGuid,
    personalGuid,
    tasklists,
    warnings,
  };
}

export function resolveTargetProjectForTasklist(
  kind,
  projects = [],
  { env = process.env, crmProjectId = null, opsProjectId = null } = {},
) {
  const byId = new Map();
  const active = [];
  for (const p of projects ?? []) {
    const id = String(p?.ref?.id ?? p?.id ?? '').trim();
    if (!id) continue;
    const props = p.properties ?? p;
    byId.set(id, { type: 'Project', id, name: String(props?.name ?? id), status: String(props?.status ?? 'active') });
    if (!['archived', 'cancelled', 'closed'].includes(String(props?.status ?? 'active').toLowerCase())) {
      active.push(byId.get(id));
    }
  }
  const pool = active.length > 0 ? active : [...byId.values()];
  if (pool.length === 0) return null;

  const explicitId =
    kind === 'crm'
      ? (crmProjectId || env?.MDN_COMPANY_FEISHU_CRM_PROJECT_ID || '').trim()
      : (opsProjectId || env?.MDN_COMPANY_FEISHU_OPS_PROJECT_ID || '').trim();
  if (explicitId && byId.has(explicitId)) {
    const hit = byId.get(explicitId);
    return { type: 'Project', id: hit.id };
  }

  const hintRe = kind === 'crm' ? /crm|sales|商机|销售/i : /ops|operat|运营|eigos/i;
  const matched = pool.find(p => hintRe.test(`${p.id} ${p.name}`));
  if (matched) return { type: 'Project', id: matched.id };
  if (byId.has('proj-eigos')) return { type: 'Project', id: 'proj-eigos' };
  return { type: 'Project', id: pool[0].id };
}

async function defaultRunCommand(cmd, args, timeoutMs = 30_000) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      env: buildAugmentedEnv(),
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (err) {
    return { ok: false, stdout: err?.stdout ?? '', stderr: err?.stderr ?? String(err) };
  }
}

export async function fetchFeishuTasklistTasks(
  tasklistGuid,
  { completed = false, runCommand = defaultRunCommand, maxPages = 20, pageSize = 100 } = {},
) {
  const cleanGuid = String(tasklistGuid ?? '').trim().toLowerCase();
  if (!FEISHU_TASK_GUID_RE.test(cleanGuid)) {
    return { ok: false, items: [], pagesRead: 0, error: 'invalid_tasklist_guid' };
  }
  const items = [];
  const seenTokens = new Set();
  let pageToken = null;
  let pagesRead = 0;

  for (let page = 0; page < maxPages; page += 1) {
    const params = {
      tasklist_guid: cleanGuid,
      page_size: pageSize,
      ...(typeof completed === 'boolean' ? { completed } : {}),
      ...(pageToken ? { page_token: pageToken } : {}),
    };
    const res = await runCommand(
      'lark-cli',
      ['task', 'tasklists', 'tasks', '--as', 'user', '--params', JSON.stringify(params), '--format', 'json'],
      45_000,
    );
    if (!res.ok) {
      return {
        ok: pagesRead > 0,
        items,
        pagesRead,
        error: String(res.stderr || res.stdout || 'tasklist_read_failed').slice(0, 200),
      };
    }
    const parsed = parseJsonBestEffort(res.stdout);
    if (!parsed || parsed.ok === false) {
      return {
        ok: pagesRead > 0,
        items,
        pagesRead,
        error: String(parsed?.error?.message || 'tasklist_invalid_response').slice(0, 200),
      };
    }
    pagesRead += 1;
    const batch = Array.isArray(parsed?.data?.items) ? parsed.data.items : [];
    items.push(...batch);
    const hasMore = Boolean(parsed?.data?.has_more);
    const nextToken = String(parsed?.data?.page_token ?? '').trim();
    if (!hasMore || !nextToken || seenTokens.has(nextToken)) break;
    seenTokens.add(nextToken);
    pageToken = nextToken;
  }

  return { ok: true, items, pagesRead, error: null };
}

export async function readFeishuTaskByGuid(guid, { runCommand = defaultRunCommand } = {}) {
  const cleanGuid = String(guid ?? '').trim().toLowerCase();
  if (!FEISHU_TASK_GUID_RE.test(cleanGuid)) {
    return { status: 'invalid', task: null };
  }
  const res = await runCommand(
    'lark-cli',
    ['task', 'tasks', 'get', '--as', 'user', '--params', JSON.stringify({ task_guid: cleanGuid }), '--format', 'json'],
    15_000,
  );
  const parsed = parseJsonBestEffort(res.stdout || res.stderr);
  const task = parsed?.data?.task;
  if (res.ok && parsed?.ok === true && task && String(task.guid ?? '').toLowerCase() === cleanGuid) {
    return {
      status: isFeishuTaskCompleted(task) ? 'completed' : 'open',
      task,
    };
  }
  if (parsed?.ok === false) {
    const err = parsed.error ?? parsed;
    const code = Number(err?.code ?? NaN);
    const httpStatus = Number(err?.http_status ?? err?.status ?? NaN);
    const msg = String(err?.message ?? err?.msg ?? res.stderr ?? '');
    if (
      code === 1470404 ||
      httpStatus === 404 ||
      /\b(?:task[\s_-]*not[\s_-]*found|resource[\s_-]*not[\s_-]*found|1470404)\b|任务不存在|已删除/i.test(msg)
    ) {
      return { status: 'not_found', task: null };
    }
  }
  return { status: 'error', task: null, error: String(res.stderr || parsed?.error?.message || 'read_failed').slice(0, 200) };
}

// Only positively identified company tasks can join the periodic writeback path.
// List membership alone does not imply responsibility. Recheck the exact task on each dispatch.
export function writebackExclusion(task, guid, selfId, config, approved = false) {
  if (!selfId || typeof selfId !== 'string') return 'identity_unavailable';
  if (!task || task.guid !== guid || task.status !== 'todo' || String(task.completed_at) !== '0') {
    return 'not_verified_open';
  }
  if (PRIVATE_PREFIX_RE.test(task.summary)) return 'private_prefix_excluded';
  const lists = task.tasklists;
  const companyList = list => config.tasklists.some(t => t.guid === list?.tasklist_guid);
  // A pre-approved one-to-one binding can also belong to an additional non-personal list.
  if (!config.personalGuid || !Array.isArray(lists) || !lists.some(companyList) ||
      lists.some(list => !FEISHU_TASK_GUID_RE.test(list?.tasklist_guid) ||
        list.tasklist_guid.toLowerCase() === config.personalGuid || (!approved && !companyList(list)))) {
    return 'outside_company_lists';
  }
  const members = task.members === undefined ? [] : task.members;
  if (!Array.isArray(members) || members.some(m => !m?.id || !m.role)) return 'invalid_members';
  const assignees = members.filter(m => m.role === 'assignee');
  if (assignees.length === 0) return task.creator?.id === selfId ? null : 'not_self_created';
  return assignees.length === 1 && assignees[0].id === selfId ? null : 'other_assignee';
}

function loadOperatorToken(companyHomeDir, env = process.env) {
  const direct = String(env?.FOUNDRY_DEV_TOKEN || env?.EIGOS_DEV_TOKEN || env?.MDN_OPERATOR_TOKEN || '').trim();
  if (direct) return direct;
  const tokPath = join(companyHomeDir, 'tokens.json');
  if (existsSync(tokPath)) {
    const doc = JSON.parse(readFileSync(tokPath, 'utf8'));
    const tok = doc?.tokens?.operator?.token;
    if (typeof tok === 'string' && tok.length >= 16) return tok;
  }
  const envFile = parseEnvFile(join(companyHomeDir, 'env'));
  const fromEnv = String(envFile.FOUNDRY_DEV_TOKEN || envFile.EIGOS_DEV_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  throw new Error(`MDNCompany operator token not found under ${companyHomeDir}`);
}

function createCompanyGatewayClient(gatewayUrl, token, fetchImpl = fetch) {
  const base = String(gatewayUrl).replace(/\/+$/, '');
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) {
    throw new Error('MDNCompany Feishu task sync requires loopback Foundry gateway');
  }

  async function post(path, body) {
    const res = await fetchImpl(`${base}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return { ok: res.ok, status: res.status, data };
  }

  return {
    async queryAll(type, where = undefined) {
      const items = [];
      let cursor;
      for (let page = 0; page < 30; page += 1) {
        const res = await post('/ontology/query', {
          query: { type, ...(where ? { where } : {}), limit: 100, ...(cursor ? { cursor } : {}) },
        });
        if (!res.ok) {
          throw new Error(`query(${type}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
        }
        if (!Array.isArray(res.data?.items)) throw new Error('Invalid ' + type + ' query response');
        const batch = res.data.items;
        items.push(...batch);
        const next = res.data?.nextCursor ?? res.data?.cursor;
        if (!next) break;
        if (next === cursor || page === 29) throw new Error('Incomplete ' + type + ' pagination');
        cursor = next;
      }
      return items;
    },
    async queryLink(targetType, fromRef, linkName) {
      const res = await post('/ontology/query', {
        query: { type: targetType, from: { object: fromRef, link: linkName } },
      });
      if (!res.ok) return [];
      return Array.isArray(res.data?.items) ? res.data.items : [];
    },
    async applyAction(action, requestId, input) {
      return post('/ontology/actions', { action, requestId, input });
    },
  };
}

export async function runMdnFeishuTaskSync(options = {}) {
  const auditBindings = Boolean(options.auditBindings);
  const outboundOnly = options.outboundOnly;
  if (outboundOnly !== undefined && (typeof outboundOnly !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$/.test(outboundOnly))) {
    throw new Error('--outbound-only requires one WorkItem ID');
  }
  if (auditBindings && (options.apply || outboundOnly)) throw new Error('Binding audit is read-only and unscoped');
  const apply = Boolean(options.apply);
  const env = options.env ?? process.env;
  const companyHomeDir = resolve(options.companyHomeDir ?? env.MDN_COMPANY_HOME ?? DEFAULT_COMPANY_HOME);
  const personalHomeDir = resolve(options.personalHomeDir ?? env.MDN_PERSONAL_HOME ?? DEFAULT_PERSONAL_HOME);
  const gatewayUrl = String(options.gatewayUrl ?? env.MDN_GATEWAY_URL ?? DEFAULT_GATEWAY_URL).replace(/\/+$/, '');
  const token = options.token ?? loadOperatorToken(companyHomeDir, env);
  const ownerPersonId = String(options.ownerPersonId ?? env.MDN_OWNER_PERSON_ID ?? DEFAULT_OWNER_PERSON_ID).trim();
  const maxPointReads = Math.max(1, Number(options.maxPointReads ?? 50));
  const nowIso = options.nowIso ?? new Date().toISOString();
  const runCommand = options.runCommand ?? defaultRunCommand;
  const fetchImpl = options.fetchImpl ?? fetch;

  const client = createCompanyGatewayClient(gatewayUrl, token, fetchImpl);
  const allowlistPath =
    options.allowlistPath !== undefined
      ? options.allowlistPath
      : join(companyHomeDir, 'state', 'feishu-task-inbound-allowlist.json');
  const inboundConfig =
    options.inboundConfig ?? resolveFeishuTaskInboundConfig({ allowlistPath, env });
  const tasklistConfig = resolveCompanyFeishuTasklists({
    explicitCrm: options.crmTasklistGuid,
    explicitOps: options.opsTasklistGuid,
    explicitPersonal: options.personalTasklistGuid,
    env,
    companyHomeDir,
    personalHomeDir,
  });

  const warnings = [...tasklistConfig.warnings];
  const errors = [];

  // 1. Read MDNCompany Ontology state once
  const [workItems, projects, dispatches, existingSignals] = await Promise.all([
    client.queryAll('WorkItem'),
    client.queryAll('Project'),
    client.queryAll('ExternalDispatch'),
    client.queryAll('FeishuTaskCompletionSignal'),
  ]);

  // 2. Read configured CRM / 业务运营 tasklists (bounded strictly to configured company tasklists!)
  const knownOpenByGuid = new Map();
  const knownCompletedByGuid = new Map();
  const tasklistOpenCandidates = [];
  const tasklistsRead = [];

  for (const tl of auditBindings || outboundOnly ? [] : tasklistConfig.tasklists) {
    const [openRes, completedRes] = await Promise.all([
      fetchFeishuTasklistTasks(tl.guid, { completed: false, runCommand }),
      fetchFeishuTasklistTasks(tl.guid, { completed: true, runCommand, maxPages: 10 }),
    ]);
    tasklistsRead.push({
      kind: tl.kind,
      label: tl.label,
      guid: tl.guid,
      openOk: openRes.ok,
      openCount: openRes.items.length,
      completedCount: completedRes.items.length,
    });
    if (!openRes.ok) {
      warnings.push(`Failed reading ${tl.label} tasklist (${tl.guid}): ${openRes.error}`);
    }
    for (const raw of openRes.items) {
      const guid = String(raw?.guid ?? '').trim().toLowerCase();
      const summary = String(raw?.summary ?? '').trim();
      if (!FEISHU_TASK_GUID_RE.test(guid) || !summary) continue;
      if (isFeishuTaskCompleted(raw)) {
        knownCompletedByGuid.set(guid, raw);
      } else {
        knownOpenByGuid.set(guid, raw);
        tasklistOpenCandidates.push({
          guid,
          summary,
          dueAt: parseFeishuDueIso(raw?.due),
          tasklistKind: tl.kind,
          tasklistLabel: tl.label,
          tasklistGuid: tl.guid,
        });
      }
    }
    for (const raw of completedRes.items) {
      const guid = String(raw?.guid ?? '').trim().toLowerCase();
      if (!FEISHU_TASK_GUID_RE.test(guid)) continue;
      if (isFeishuTaskCompleted(raw) || raw?.completed_at === undefined) {
        knownCompletedByGuid.set(guid, raw);
      }
    }
  }
  for (const cid of knownCompletedByGuid.keys()) {
    knownOpenByGuid.delete(cid);
  }

  // Index existing WorkItems & ExternalDispatches for strict 1:1 binding & echo dedupe
  const workItemsByFeishuGuid = new Map();
  const existingWorkItemIds = new Set();
  for (const wi of workItems) {
    const id = String(wi?.ref?.id ?? '').trim();
    if (id) existingWorkItemIds.add(id);
    if (wi?.properties?.sourceSystem !== 'feishu_task') continue;
    const guid = String(wi.properties?.sourceId ?? '').trim().toLowerCase();
    if (!FEISHU_TASK_GUID_RE.test(guid)) continue;
    const list = workItemsByFeishuGuid.get(guid) ?? [];
    list.push(wi);
    workItemsByFeishuGuid.set(guid, list);
  }

  const dispatchedTaskCreateGuids = new Set();
  const dispatchedOrQueuedTaskCompleteGuids = new Set();
  const existingDispatchDedupeKeys = new Set();
  for (const d of dispatches) {
    const p = d?.properties ?? {};
    if (p.connector !== 'feishu_task') continue;
    if (p.dedupeKey && (p.status === 'queued' || p.status === 'dispatched')) {
      existingDispatchDedupeKeys.add(String(p.dedupeKey).trim());
    }
    if (p.operation === 'task_create' && p.status === 'dispatched' && p.externalResourceId) {
      const g = String(p.externalResourceId).trim().toLowerCase();
      if (FEISHU_TASK_GUID_RE.test(g)) dispatchedTaskCreateGuids.add(g);
    }
    if (p.operation === 'task_complete' && (p.status === 'queued' || p.status === 'dispatched')) {
      const payload = parseJsonBestEffort(p.payloadJson);
      const tid = String(payload?.taskId ?? p.externalResourceId ?? '').trim().toLowerCase();
      if (FEISHU_TASK_GUID_RE.test(tid)) dispatchedOrQueuedTaskCompleteGuids.add(tid);
    }
  }

  const existingCompletionSignalGuids = new Set();
  for (const sig of existingSignals) {
    const g = String(sig?.properties?.taskGuid ?? '').trim().toLowerCase();
    if (FEISHU_TASK_GUID_RE.test(g)) existingCompletionSignalGuids.add(g);
  }

  let pointReads = 0;
  const pointReadCache = new Map();
  async function verifyRemoteTaskState(guid) {
    if (knownCompletedByGuid.has(guid)) return { status: 'completed', source: 'tasklist' };
    if (knownOpenByGuid.has(guid)) return { status: 'open', source: 'tasklist' };
    if (pointReadCache.has(guid)) return pointReadCache.get(guid);
    if (pointReads >= maxPointReads) {
      return { status: 'budget_exhausted', source: 'none' };
    }
    pointReads += 1;
    const res = await readFeishuTaskByGuid(guid, { runCommand });
    const wrapped = { ...res, source: 'point_read' };
    pointReadCache.set(guid, wrapped);
    return wrapped;
  }

  // =========================================================================
  // Direction 1 (Input A): Dynamic Inbound Completion Detection -> ApplyFeishuTaskCompletion
  // =========================================================================
  const inboundCompletions = {
    mode: inboundConfig.mode,
    checked: 0,
    planned: [],
    applied: [],
    skipped: [],
  };

  if (!auditBindings && !outboundOnly && inboundConfig.mode !== 'disabled') {
    const allowedSet =
      inboundConfig.mode === 'allowlist' && Array.isArray(inboundConfig.workItems)
        ? new Set(inboundConfig.workItems)
        : null;

    for (const [guid, boundList] of workItemsByFeishuGuid.entries()) {
      if (boundList.length !== 1) {
        inboundCompletions.skipped.push({ guid, reason: 'non_unique_binding' });
        continue;
      }
      const wi = boundList[0];
      const wiId = wi.ref.id;
      if (allowedSet && !allowedSet.has(wiId)) continue;
      if (!OPEN_WORK_ITEM_STATUSES.has(wi.properties?.status)) continue;

      inboundCompletions.checked += 1;
      const remote = await verifyRemoteTaskState(guid);
      if (remote.status !== 'completed') {
        if (remote.status === 'error') {
          warnings.push(`Could not verify Feishu task ${guid} for WorkItem ${wiId}: ${remote.error}`);
        }
        continue;
      }

      const planEntry = {
        workItemId: wiId,
        expectedRevision: wi.revision,
        taskGuid: guid,
        name: wi.properties?.name,
        verifiedBy: remote.source,
      };
      inboundCompletions.planned.push(planEntry);

      if (apply) {
        const reqId = `sync-ftask-complete-${sha256Hex(`${wiId}|${guid}|${wi.revision}`).slice(0, 20)}`;
        const actRes = await client.applyAction('ApplyFeishuTaskCompletion', reqId, {
          workItem: { type: 'WorkItem', id: wiId },
          expectedRevision: wi.revision,
          taskGuid: guid,
        });
        if (actRes.ok) {
          inboundCompletions.applied.push(planEntry);
        } else {
          errors.push({
            direction: 'inbound_completion',
            workItemId: wiId,
            taskGuid: guid,
            status: actRes.status,
            data: actRes.data,
          });
        }
      }
    }
  }

  // =========================================================================
  // Direction 2 (Input B): Configured CRM / 业务运营 Open Tasks -> RecordWorkItem
  // =========================================================================
  const inboundTasklistIngest = {
    scanned: tasklistOpenCandidates.length,
    planned: [],
    applied: [],
    skipped: [],
  };
  const seenCandidateGuids = new Set();

  for (const cand of tasklistOpenCandidates) {
    if (seenCandidateGuids.has(cand.guid)) continue;
    seenCandidateGuids.add(cand.guid);

    if (PRIVATE_PREFIX_RE.test(cand.summary)) {
      inboundTasklistIngest.skipped.push({ guid: cand.guid, reason: 'private_prefix_excluded' });
      continue;
    }
    if (workItemsByFeishuGuid.has(cand.guid)) {
      inboundTasklistIngest.skipped.push({ guid: cand.guid, reason: 'already_tracked_work_item' });
      continue;
    }
    if (dispatchedTaskCreateGuids.has(cand.guid)) {
      inboundTasklistIngest.skipped.push({ guid: cand.guid, reason: 'owned_by_external_dispatch' });
      continue;
    }

    const wiId = `wi-ftask-${sha256Hex(cand.guid).slice(0, 16)}`;
    if (existingWorkItemIds.has(wiId)) {
      inboundTasklistIngest.skipped.push({ guid: cand.guid, workItemId: wiId, reason: 'work_item_id_exists' });
      continue;
    }

    const projectRef = resolveTargetProjectForTasklist(cand.tasklistKind, projects, {
      env,
      crmProjectId: options.crmProjectId,
      opsProjectId: options.opsProjectId,
    });
    if (!projectRef) {
      warnings.push(`No MDNCompany Project available to bind Feishu task ${cand.guid}`);
      inboundTasklistIngest.skipped.push({ guid: cand.guid, reason: 'no_target_project' });
      continue;
    }

    const recordInput = {
      project: projectRef,
      id: wiId,
      name: desensitizeIntakeText(cand.summary, 500, cand.summary.slice(0, 500)),
      ownerPerson: { type: 'Person', id: ownerPersonId },
      status: 'todo',
      description: desensitizeIntakeText(
        `来源：飞书「${cand.tasklistLabel}」任务清单（tasklist_guid=${cand.tasklistGuid}, guid=${cand.guid}）`,
        1800,
      ),
      ...(cand.dueAt ? { dueAt: cand.dueAt } : {}),
      sourceSystem: 'feishu_task',
      sourceId: cand.guid,
      sourceVersion: `feishu-tasklist:${cand.tasklistKind}`,
      occurredAt: nowIso,
      confirmationState: 'confirmed',
    };

    const planEntry = {
      workItemId: wiId,
      taskGuid: cand.guid,
      name: recordInput.name,
      tasklistKind: cand.tasklistKind,
      projectId: projectRef.id,
      dueAt: cand.dueAt ?? null,
    };
    inboundTasklistIngest.planned.push(planEntry);

    if (apply) {
      const reqId = `sync-ftask-in-${sha256Hex(cand.guid).slice(0, 20)}`;
      const actRes = await client.applyAction('RecordWorkItem', reqId, recordInput);
      if (actRes.ok) {
        inboundTasklistIngest.applied.push(planEntry);
        existingWorkItemIds.add(wiId);
      } else if (actRes.status === 409) {
        inboundTasklistIngest.skipped.push({ guid: cand.guid, workItemId: wiId, reason: 'already_exists_409' });
      } else {
        errors.push({
          direction: 'inbound_tasklist_ingest',
          workItemId: wiId,
          taskGuid: cand.guid,
          status: actRes.status,
          data: actRes.data,
        });
      }
    }
  }

  // =========================================================================
  // Direction 3 (Output): Completed WorkItem (done) -> Tier-1 RequestSelfExternalAction(task_complete)
  // =========================================================================
  const writebackBindings = { eligible: [], skipped: [] };
  const rawBindings = env.MDN_FEISHU_TASK_WRITEBACK_BINDINGS ??
    parseEnvFile(join(companyHomeDir, 'env')).MDN_FEISHU_TASK_WRITEBACK_BINDINGS ?? '{}';
  const approvedBindings = JSON.parse(rawBindings);
  if (!approvedBindings || typeof approvedBindings !== 'object' || Array.isArray(approvedBindings)) {
    throw new Error('Invalid company task writeback bindings');
  }
  let selfId;
  const outboundCompletions = {
    checked: 0,
    planned: [],
    applied: [],
    skipped: [],
  };

  for (const [guid, boundList] of workItemsByFeishuGuid.entries()) {
    if (outboundOnly && !boundList.some(w => w.ref.id === outboundOnly)) continue;
    const skipped = auditBindings ? writebackBindings.skipped : outboundCompletions.skipped;
    if (boundList.length !== 1) {
      skipped.push({ guid, reason: 'non_unique_binding' });
      continue;
    }
    const wi = boundList[0];
    const wiId = wi.ref.id;
    const status = String(wi.properties?.status ?? '');
    if (auditBindings ? !OPEN_WORK_ITEM_STATUSES.has(status) : status !== 'done') continue;

    if (PRIVATE_PREFIX_RE.test(String(wi.properties?.name ?? ''))) {
      skipped.push({ workItemId: wiId, guid, reason: 'private_prefix_excluded' });
      continue;
    }
    const dedupeKey = `ftask-done-${sha256Hex(`${wiId}|${guid}|${status}`).slice(0, 20)}`;
    if (dispatchedOrQueuedTaskCompleteGuids.has(guid) || existingDispatchDedupeKeys.has(dedupeKey)) {
      skipped.push({ workItemId: wiId, guid, reason: 'already_dispatched_or_queued' });
      continue;
    }
    if (knownCompletedByGuid.has(guid) || existingCompletionSignalGuids.has(guid)) {
      skipped.push({ workItemId: wiId, guid, reason: 'already_completed_in_feishu' });
      continue;
    }

    outboundCompletions.checked += 1;
    if (selfId === undefined) {
      const auth = await runCommand('lark-cli', ['auth', 'status'], 10_000);
      selfId = auth.ok ? parseJsonBestEffort(auth.stdout)?.identities?.user?.openId ?? null : null;
    }
    const remote = await readFeishuTaskByGuid(guid, { runCommand });
    const approved = Object.hasOwn(approvedBindings, wiId) && approvedBindings[wiId] === guid &&
      Object.values(approvedBindings).filter(value => value === guid).length === 1;
    if (!approved && (Object.hasOwn(approvedBindings, wiId) || Object.values(approvedBindings).includes(guid))) {
      skipped.push({ workItemId: wiId, guid, reason: 'conflicting_approval' });
      continue;
    }
    const reason = writebackExclusion(remote.task, guid, selfId, tasklistConfig, approved);
    if (reason) {
      skipped.push({ workItemId: wiId, guid, reason: remote.status === 'open' ? reason : 'remote_' + remote.status });
      continue;
    }
    const linkedOwners = await client.queryLink('Person', wi.ref, 'ownerPerson');
    if (linkedOwners.length !== 1 || linkedOwners[0]?.ref?.id !== ownerPersonId) {
      skipped.push({ workItemId: wiId, guid, reason: 'owner_mismatch' });
      continue;
    }
    writebackBindings.eligible.push({ workItemId: wiId, taskGuid: guid });
    if (auditBindings) continue;

    const ownerRef = { type: 'Person', id: ownerPersonId };
    const linkedProjects = await client.queryLink('Project', wi.ref, 'project').catch(() => []);
    const projectRef = linkedProjects[0]?.ref?.id
      ? { type: 'Project', id: linkedProjects[0].ref.id }
      : undefined;

    const dispatchInput = {
      dedupeKey,
      name: `[飞书任务闭环] ${String(wi.properties?.name ?? wiId)}`.slice(0, 200),
      connector: 'feishu_task',
      operation: 'task_complete',
      targetSummary: `同步完结飞书任务 ${guid}（WorkItem ${wiId} 状态：${status}）`.slice(0, 200),
      payloadJson: JSON.stringify({ taskId: guid }),
      ownerPerson: ownerRef,
      ...(projectRef ? { project: projectRef } : {}),
      dataScope: 'company_internal',
      sourceSystem: 'mdn_feishu_task_sync',
      sourceId: wiId,
      occurredAt: nowIso,
      confirmationState: 'confirmed',
    };

    const planEntry = {
      workItemId: wiId,
      workItemStatus: status,
      taskGuid: guid,
      dedupeKey,
      name: wi.properties?.name,
    };
    outboundCompletions.planned.push(planEntry);

    if (apply) {
      const actRes = await client.applyAction('RequestSelfExternalAction', `req-${dedupeKey}`, dispatchInput);
      if (actRes.ok) {
        outboundCompletions.applied.push(planEntry);
        dispatchedOrQueuedTaskCompleteGuids.add(guid);
        existingDispatchDedupeKeys.add(dedupeKey);
      } else {
        errors.push({
          direction: 'outbound_completion',
          workItemId: wiId,
          taskGuid: guid,
          status: actRes.status,
          data: actRes.data,
        });
      }
    }
  }

  return {
    status: errors.length > 0 ? 'partial_error' : 'ok',
    mode: apply ? 'apply' : 'dry-run',
    syncedAt: nowIso,
    inboundConfig,
    tasklistsRead,
    pointReads,
    inboundCompletions,
    inboundTasklistIngest,
    outboundCompletions,
    writebackBindings,
    warnings,
    errors,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const apply = process.argv.includes('--apply') && !process.argv.includes('--dry-run');
  const scopeIndex = process.argv.indexOf('--outbound-only');
  const auditBindings = process.argv.includes('--audit-bindings');
  const outboundOnly = scopeIndex === -1 ? undefined : process.argv[scopeIndex + 1] ?? '';
  for (let i = 2; i < process.argv.length; i++) {
    if (i === scopeIndex) { i++; continue; }
    if (!['--apply', '--dry-run', '--audit-bindings'].includes(process.argv[i])) {
      throw new Error('Unexpected argument to Feishu Task Sync');
    }
  }
  runMdnFeishuTaskSync({ apply, auditBindings, outboundOnly })
    .then(res => {
      console.log(JSON.stringify(res, null, 2));
      if (res.errors.length > 0) process.exit(1);
    })
    .catch(err => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      process.exit(1);
    });
}
