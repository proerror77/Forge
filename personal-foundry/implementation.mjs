import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const PERSONAL_SCHEDULE_TERMINAL_STATUSES = new Set(['completed', 'cancelled']);
export const PERSONAL_SCHEDULE_LEGAL_TRANSITIONS = new Map([
  ['tentative', new Set(['confirmed', 'synced', 'completed', 'cancelled'])],
  ['confirmed', new Set(['synced', 'completed', 'cancelled'])],
  ['synced', new Set(['completed', 'cancelled'])],
  ['completed', new Set()],
  ['cancelled', new Set()],
]);

export const PERSONAL_TASK_TERMINAL_STATUSES = new Set(['completed', 'cancelled']);
export const PERSONAL_DISPATCH_TERMINAL_STATUSES = new Set([
  'dispatched',
  'failed',
  'rejected',
  'cancelled',
]);

const TIER1_SELF_OPERATIONS = new Set([
  'calendar_create',
  'calendar_update',
  'calendar_delete',
  'task_create',
  'task_complete',
  'task_reopen',
  'mail_draft',
  'doc_create',
  'drive_create_folder',
]);

const TIER2_HITL_OPERATIONS = new Set([
  'calendar_invite',
  'mail_send',
  'im_send',
  'drive_share',
]);

const CONNECTOR_ALLOWED_OPS = new Map([
  ['feishu_calendar', new Set(['calendar_create', 'calendar_update', 'calendar_delete', 'calendar_invite'])],
  ['feishu_task', new Set(['task_create', 'task_complete', 'task_reopen'])],
  ['feishu_mail', new Set(['mail_draft', 'mail_send'])],
  ['feishu_im', new Set(['im_send'])],
  ['feishu_docs', new Set(['doc_create'])],
  ['feishu_drive', new Set(['drive_create_folder', 'drive_share'])],
  ['gws_calendar', new Set(['calendar_create', 'calendar_update', 'calendar_delete', 'calendar_invite'])],
  ['gws_gmail', new Set(['mail_draft', 'mail_send'])],
  ['gws_drive', new Set(['drive_create_folder', 'drive_share'])],
]);

const ref = (type, id) => ({ type, id });
const actorId = context => context.principal.clientId ?? context.principal.owner;
const SCENARIO_EVAL_TIMESTAMP = '2026-01-01T00:00:00.000Z';
const scenarioEvalClock = new AsyncLocalStorage();
const nowIso = context =>
  context?.scenarioEvaluation || scenarioEvalClock.getStore()
    ? SCENARIO_EVAL_TIMESTAMP
    : new Date().toISOString();

function compact(fields) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => {
      if (value === undefined || value === null) return false;
      if (typeof value === 'string' && value.trim().length === 0) return false;
      return true;
    }),
  );
}

function withCreateTimestamps(fields) {
  const ts = nowIso();
  return compact({ ...fields, recordedAt: ts, updatedAt: ts });
}

function withUpdatedAt(fields) {
  return compact({ ...fields, updatedAt: nowIso() });
}

function withScenarioEvaluation(fn) {
  const wrapped = (input, context) => {
    const inEval = Boolean(context?.scenarioEvaluation);
    const nextContext =
      inEval && typeof context?.edit === 'function'
        ? {
            ...context,
            edit: (result, write) =>
              context.edit(result, graph => scenarioEvalClock.run(true, () => write(graph))),
          }
        : context;
    return scenarioEvalClock.run(inEval, () => fn(input, nextContext));
  };
  wrapped.scenarioEvaluation = true;
  return wrapped;
}

function makeId(prefix, dedupeKey) {
  const cleaned = String(dedupeKey ?? '').trim();
  if (!cleaned || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(cleaned)) {
    throw new Error('dedupeKey 格式不合法');
  }
  const candidate = cleaned.startsWith(prefix) ? cleaned : `${prefix}${cleaned}`;
  return candidate.slice(0, 80);
}

function assertNotCompanyPrefixed(name) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('名称不能为空');
  if (/^\[(?:公司|company)\]/i.test(clean)) {
    throw new Error('PersonalLife 仅允许私人事务，公司事务必须归档至独立公司本体 MDNCompany');
  }
  return clean;
}

function parseAndValidateExternalPayload(connector, operation, payloadJson, expectedTier) {
  const allowed = CONNECTOR_ALLOWED_OPS.get(connector);
  if (!allowed || !allowed.has(operation)) {
    throw new Error(`连接器 ${connector} 不支持操作 ${operation}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(String(payloadJson ?? ''));
  } catch {
    throw new Error('payloadJson 必须是合法 JSON 对象字符串');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('payloadJson 必须为 JSON 对象');
  }
  const hasExternalAttendees =
    (Array.isArray(parsed.attendeeIds) && parsed.attendeeIds.length > 0) ||
    (Array.isArray(parsed.attendees) && parsed.attendees.length > 0);
  if (expectedTier === 'tier1_auto') {
    if (!TIER1_SELF_OPERATIONS.has(operation)) {
      throw new Error(`操作 ${operation} 属于 Tier 2 高风险对外动作，必须走 StagePersonalExternalDispatch 审批`);
    }
    if ((operation === 'calendar_create' || operation === 'calendar_update') && hasExternalAttendees) {
      throw new Error('包含外部参会人的日历邀请属于 Tier 2 高风险动作，请改用 StagePersonalExternalDispatch(operation="calendar_invite")');
    }
  } else if (!TIER2_HITL_OPERATIONS.has(operation) && !TIER1_SELF_OPERATIONS.has(operation)) {
    throw new Error(`未知操作: ${operation}`);
  }
  return parsed;
}

function resolveEffectHandlerName(connector) {
  return String(connector).startsWith('gws_') ? 'GwsConnectorEffect' : 'FeishuConnectorEffect';
}

function buildPersonalCallbackMeta(dispatchId) {
  const homeDir = process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal');
  const gatewayUrl = (process.env.PERSONAL_PUBLIC_URL || process.env.PUBLIC_URL || 'http://127.0.0.1:4781').replace(/\/+$/, '');
  return {
    homeDir,
    gatewayUrl,
    dispatchId,
    objectType: 'PersonalExternalDispatch',
    receiptAction: 'RecordPersonalDispatchReceipt',
  };
}

// ---------------------------------------------------------------------------
// Personal Schedule & Task Actions
// ---------------------------------------------------------------------------

function recordPersonalSchedule({
  dedupeKey,
  name,
  eventKind,
  startAt,
  endAt,
  location,
  notes,
  sourceChannel,
  status,
  externalCalendarProvider,
  externalCalendarEventId,
  calendarSyncState,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  if (endAt && !(Date.parse(endAt) > Date.parse(startAt))) {
    throw new Error('结束时间必须晚于开始时间');
  }
  const eventId = makeId('psched-', dedupeKey);
  const target = ref('PersonalScheduleEvent', eventId);

  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalScheduleEvent', where: { id: eventId } });
    if (prior) {
      const patch = {};
      if (!PERSONAL_SCHEDULE_TERMINAL_STATUSES.has(prior.properties.status)) {
        if (startAt && Date.parse(startAt) !== Date.parse(prior.properties.startAt)) patch.startAt = startAt;
        if (endAt && (!prior.properties.endAt || Date.parse(endAt) !== Date.parse(prior.properties.endAt))) patch.endAt = endAt;
        if (location && location !== prior.properties.location) patch.location = location;
        if (notes && notes !== prior.properties.notes) patch.notes = notes;
        if (externalCalendarEventId && !prior.properties.externalCalendarEventId) {
          patch.externalCalendarEventId = externalCalendarEventId;
          patch.externalCalendarProvider = externalCalendarProvider ?? 'feishu_primary';
        }
      }
      if (Object.keys(patch).length > 0) {
        await graph.edit(target, prior.revision, withUpdatedAt(patch));
      }
      return;
    }

    await graph.create(target, withCreateTimestamps({
      id: eventId,
      name: cleanName,
      eventKind,
      status: status ?? 'confirmed',
      startAt,
      endAt,
      location,
      notes,
      sourceChannel,
      externalCalendarProvider,
      externalCalendarEventId,
      calendarSyncState: calendarSyncState ?? (externalCalendarEventId ? 'synced' : 'pending'),
      dedupeKey,
    }));
  });
}

function markPersonalScheduleSynced({
  scheduleEvent,
  expectedRevision,
  externalCalendarProvider,
  externalCalendarEventId,
  calendarSyncState = 'synced',
}, context) {
  return context.edit(scheduleEvent, async graph => {
    const row = await graph.read(scheduleEvent);
    const cur = row.properties.status;
    const nextStatus = calendarSyncState === 'synced' && (cur === 'tentative' || cur === 'confirmed') ? 'synced' : undefined;
    await graph.edit(scheduleEvent, expectedRevision, withUpdatedAt({
      externalCalendarProvider,
      externalCalendarEventId: externalCalendarEventId?.trim() || undefined,
      calendarSyncState,
      ...(nextStatus ? { status: nextStatus } : {}),
    }));
  });
}

async function canUpdatePersonalScheduleStatus({ scheduleEvent, status }, { objects }) {
  const row = await objects.read(scheduleEvent);
  const cur = row.properties.status;
  return Boolean(PERSONAL_SCHEDULE_LEGAL_TRANSITIONS.get(cur)?.has(status));
}

function updatePersonalScheduleStatus({ scheduleEvent, expectedRevision, status, notes }, context) {
  return context.edit(scheduleEvent, async graph => {
    await graph.edit(scheduleEvent, expectedRevision, withUpdatedAt({
      status,
      ...(status === 'cancelled' ? { calendarSyncState: 'cancelled' } : {}),
      notes,
    }));
  });
}

function recordPersonalTask({ dedupeKey, name, dueAt, notes, externalTaskId }, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const taskId = makeId('ptask-', dedupeKey);
  const target = ref('PersonalTask', taskId);
  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalTask', where: { id: taskId } });
    if (prior) {
      const patch = {};
      if (dueAt && dueAt !== prior.properties.dueAt) patch.dueAt = dueAt;
      if (notes && notes !== prior.properties.notes) patch.notes = notes;
      if (externalTaskId && !prior.properties.externalTaskId) patch.externalTaskId = externalTaskId;
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
      return;
    }
    await graph.create(target, withCreateTimestamps({
      id: taskId,
      name: cleanName,
      status: 'open',
      dueAt,
      notes,
      externalTaskId,
      dedupeKey,
    }));
  });
}

function updatePersonalTaskStatus({ personalTask, expectedRevision, status, externalTaskId, notes }, context) {
  return context.edit(personalTask, async graph => {
    await graph.edit(personalTask, expectedRevision, withUpdatedAt({
      status,
      externalTaskId,
      notes,
    }));
  });
}

// ---------------------------------------------------------------------------
// Personal Tier 1 / Tier 2 Governed External Actions (Foundry action_effects)
// ---------------------------------------------------------------------------

function requestPersonalSelfAction({
  dedupeKey,
  name,
  connector,
  operation,
  targetSummary,
  payloadJson,
  scheduleEvent,
  personalTask,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const parsedPayload = parseAndValidateExternalPayload(connector, operation, payloadJson, 'tier1_auto');
  const dispatchId = makeId('pext-', dedupeKey);
  const dispatchRef = ref('PersonalExternalDispatch', dispatchId);
  const effectHandler = resolveEffectHandlerName(connector);

  return context.edit(dispatchRef, async graph => {
    if (scheduleEvent) await graph.read(scheduleEvent);
    if (personalTask) await graph.read(personalTask);
    const [prior] = await graph.queryAll({ type: 'PersonalExternalDispatch', where: { id: dispatchId } });
    if (prior) return;

    await graph.create(dispatchRef, withCreateTimestamps({
      id: dispatchId,
      name: cleanName,
      connector,
      operation,
      governanceTier: 'tier1_auto',
      status: 'queued',
      targetSummary: String(targetSummary).trim(),
      payloadJson: JSON.stringify(parsedPayload),
      dedupeKey,
    }));

    if (scheduleEvent) await graph.link({ type: 'PersonalDispatchSchedule', from: dispatchRef, to: scheduleEvent });
    if (personalTask) await graph.link({ type: 'PersonalDispatchTask', from: dispatchRef, to: personalTask });

    if (typeof context.deferEffect === 'function' && !context.scenarioEvaluation) {
      context.deferEffect({
        name: `pdispatch_${dispatchId}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64),
        handler: effectHandler,
        payload: {
          dispatchId,
          connector,
          operation,
          governanceTier: 'tier1_auto',
          args: parsedPayload,
          callback: buildPersonalCallbackMeta(dispatchId),
        },
      });
    }
  });
}

function stagePersonalExternalDispatch({
  dedupeKey,
  name,
  connector,
  operation,
  targetSummary,
  payloadJson,
  scheduleEvent,
  personalTask,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const parsedPayload = parseAndValidateExternalPayload(connector, operation, payloadJson, 'tier2_hitl');
  const dispatchId = makeId('pext-', dedupeKey);
  const dispatchRef = ref('PersonalExternalDispatch', dispatchId);

  return context.edit(dispatchRef, async graph => {
    if (scheduleEvent) await graph.read(scheduleEvent);
    if (personalTask) await graph.read(personalTask);
    const [prior] = await graph.queryAll({ type: 'PersonalExternalDispatch', where: { id: dispatchId } });
    if (prior) return;

    // ZERO deferEffect — Tier 2 MUST be explicitly approved before executing!
    await graph.create(dispatchRef, withCreateTimestamps({
      id: dispatchId,
      name: cleanName,
      connector,
      operation,
      governanceTier: 'tier2_hitl',
      status: 'pending_approval',
      targetSummary: String(targetSummary).trim(),
      payloadJson: JSON.stringify(parsedPayload),
      dedupeKey,
    }));
    if (scheduleEvent) await graph.link({ type: 'PersonalDispatchSchedule', from: dispatchRef, to: scheduleEvent });
    if (personalTask) await graph.link({ type: 'PersonalDispatchTask', from: dispatchRef, to: personalTask });
  });
}

async function canApprovePersonalExternalDispatch({ dispatch }, { objects }) {
  return (await objects.read(dispatch)).properties.status === 'pending_approval';
}

function approvePersonalExternalDispatch({ dispatch, expectedRevision, approvalNote }, context) {
  return context.edit(dispatch, async graph => {
    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status: 'approved',
      approvalNote: approvalNote ?? `Approved by ${actorId(context)}`,
    }));
  });
}

async function canRejectPersonalExternalDispatch({ dispatch }, { objects }) {
  const st = (await objects.read(dispatch)).properties.status;
  return st === 'pending_approval' || st === 'draft';
}

function rejectPersonalExternalDispatch({ dispatch, expectedRevision, approvalNote }, context) {
  return context.edit(dispatch, async graph => {
    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status: 'rejected',
      approvalNote,
    }));
  });
}

async function canExecuteApprovedPersonalDispatch({ dispatch }, { objects }) {
  return (await objects.read(dispatch)).properties.status === 'approved';
}

function executeApprovedPersonalDispatch({ dispatch, expectedRevision }, context) {
  return context.edit(dispatch, async graph => {
    const row = await graph.read(dispatch);
    if (row.properties.status !== 'approved') {
      throw new Error('个人外部动作单尚未获批准');
    }
    const parsedPayload = JSON.parse(row.properties.payloadJson);
    const effectHandler = resolveEffectHandlerName(row.properties.connector);

    await graph.edit(dispatch, expectedRevision, withUpdatedAt({ status: 'queued' }));

    if (typeof context.deferEffect === 'function' && !context.scenarioEvaluation) {
      context.deferEffect({
        name: `pdispatch_${row.ref.id}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64),
        handler: effectHandler,
        payload: {
          dispatchId: row.ref.id,
          connector: row.properties.connector,
          operation: row.properties.operation,
          governanceTier: row.properties.governanceTier,
          args: parsedPayload,
          callback: buildPersonalCallbackMeta(row.ref.id),
        },
      });
    }
  });
}

function recordPersonalDispatchReceipt({
  dispatch,
  expectedRevision,
  status,
  externalResourceId,
  dispatchReceipt,
}, context) {
  return context.edit(dispatch, async graph => {
    const row = await graph.read(dispatch);
    if (row.properties.status !== 'queued') return;
    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status,
      externalResourceId,
      dispatchReceipt,
    }));

    const [linkedSchedule] = await graph.follow(dispatch, 'scheduleEvent');
    if (linkedSchedule && status === 'dispatched') {
      const op = row.properties.operation;
      const provider = row.properties.connector === 'gws_calendar' ? 'google_primary' : 'feishu_primary';
      if ((op === 'calendar_create' || op === 'calendar_invite') && externalResourceId) {
        const cur = linkedSchedule.properties.status;
        const nextStatus = cur === 'tentative' || cur === 'confirmed' ? 'synced' : undefined;
        await graph.edit(linkedSchedule.ref, linkedSchedule.revision, withUpdatedAt({
          externalCalendarProvider: provider,
          externalCalendarEventId: externalResourceId,
          calendarSyncState: 'synced',
          ...(nextStatus ? { status: nextStatus } : {}),
        }));
      } else if (op === 'calendar_delete' && !PERSONAL_SCHEDULE_TERMINAL_STATUSES.has(linkedSchedule.properties.status)) {
        await graph.edit(linkedSchedule.ref, linkedSchedule.revision, withUpdatedAt({
          status: 'cancelled',
          calendarSyncState: 'cancelled',
        }));
      }
    }

    const [linkedTask] = await graph.follow(dispatch, 'personalTask');
    if (linkedTask && status === 'dispatched') {
      const op = row.properties.operation;
      if (op === 'task_create' && externalResourceId) {
        await graph.edit(linkedTask.ref, linkedTask.revision, withUpdatedAt({ externalTaskId: externalResourceId }));
      } else if (op === 'task_complete' && !PERSONAL_TASK_TERMINAL_STATUSES.has(linkedTask.properties.status)) {
        await graph.edit(linkedTask.ref, linkedTask.revision, withUpdatedAt({ status: 'completed' }));
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Read-Only Queries
// ---------------------------------------------------------------------------

async function listPersonalSchedules({ status, includeCancelled = false } = {}, { objects }) {
  const where = compact({ status });
  const rows = await objects.queryAll({
    type: 'PersonalScheduleEvent',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  const items = rows
    .filter(r => includeCancelled || status || r.properties.status !== 'cancelled')
    .map(r => ({
      id: r.ref.id,
      ref: r.ref,
      name: r.properties.name,
      eventKind: r.properties.eventKind,
      status: r.properties.status,
      startAt: r.properties.startAt,
      endAt: r.properties.endAt ?? null,
      location: r.properties.location ?? null,
      notes: r.properties.notes ?? null,
      sourceChannel: r.properties.sourceChannel,
      externalCalendarProvider: r.properties.externalCalendarProvider ?? null,
      externalCalendarEventId: r.properties.externalCalendarEventId ?? null,
      calendarSyncState: r.properties.calendarSyncState,
      dedupeKey: r.properties.dedupeKey,
      revision: r.revision,
    }))
    .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id));
  return { count: items.length, items };
}

async function listPersonalTasks({ status } = {}, { objects }) {
  const where = compact({ status });
  const rows = await objects.queryAll({
    type: 'PersonalTask',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  const items = rows.map(r => ({
    id: r.ref.id,
    ref: r.ref,
    name: r.properties.name,
    status: r.properties.status,
    dueAt: r.properties.dueAt ?? null,
    notes: r.properties.notes ?? null,
    externalTaskId: r.properties.externalTaskId ?? null,
    dedupeKey: r.properties.dedupeKey,
    revision: r.revision,
  }));
  return { count: items.length, items };
}

async function listPersonalExternalDispatches({ connector, governanceTier, status } = {}, { objects }) {
  const where = compact({ connector, governanceTier, status });
  const rows = await objects.queryAll({
    type: 'PersonalExternalDispatch',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  let pendingApprovalCount = 0;
  let queuedCount = 0;
  let dispatchedCount = 0;
  const items = [];
  for (const r of rows) {
    const p = r.properties;
    if (p.status === 'pending_approval') pendingApprovalCount += 1;
    else if (p.status === 'queued') queuedCount += 1;
    else if (p.status === 'dispatched') dispatchedCount += 1;
    const [sched] = await objects.follow(r.ref, 'scheduleEvent');
    const [task] = await objects.follow(r.ref, 'personalTask');
    items.push({
      id: r.ref.id,
      ref: r.ref,
      name: p.name,
      connector: p.connector,
      operation: p.operation,
      governanceTier: p.governanceTier,
      status: p.status,
      targetSummary: p.targetSummary,
      payloadJson: p.payloadJson,
      externalResourceId: p.externalResourceId ?? null,
      approvalNote: p.approvalNote ?? null,
      dispatchReceipt: p.dispatchReceipt ?? null,
      dedupeKey: p.dedupeKey,
      scheduleEventId: sched?.ref.id ?? null,
      scheduleEventRef: sched?.ref ?? null,
      personalTaskId: task?.ref.id ?? null,
      personalTaskRef: task?.ref ?? null,
      recordedAt: p.recordedAt ?? null,
      updatedAt: p.updatedAt ?? null,
      revision: r.revision,
    });
  }
  items.sort((a, b) => (b.recordedAt ?? '').localeCompare(a.recordedAt ?? '') || a.id.localeCompare(b.id));
  return { count: items.length, pendingApprovalCount, queuedCount, dispatchedCount, items };
}

// ---------------------------------------------------------------------------
// Native Transactional Effect Dispatchers (Feishu + GWS, PersonalLife Indexer)
// ---------------------------------------------------------------------------

function buildConnectorExecEnv() {
  const home = homedir();
  const extraPaths = [
    join(home, '.local', 'bin'),
    join(home, '.nvm', 'versions', 'node', 'v24.11.1', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.hermes', 'node', 'bin'),
  ];
  const current = process.env.PATH ?? '';
  const merged = [...new Set([...current.split(':').filter(Boolean), ...extraPaths])].join(':');
  return {
    ...process.env,
    HOME: process.env.HOME || home,
    PATH: merged,
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
  };
}

function parseJsonBestEffort(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return {};
  try {
    return JSON.parse(s);
  } catch {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try { return JSON.parse(s.slice(a, b + 1)); } catch { return {}; }
    }
    return {};
  }
}

function resolvePersonalCallbackToken(homeDir) {
  if (process.env.PERSONAL_EFFECT_CALLBACK_TOKEN?.trim()) return process.env.PERSONAL_EFFECT_CALLBACK_TOKEN.trim();
  try {
    const tokensPath = join(homeDir, 'tokens.json');
    if (existsSync(tokensPath)) {
      const doc = JSON.parse(readFileSync(tokensPath, 'utf8'));
      const tok = doc?.tokens?.operator?.token ?? null;
      if (typeof tok === 'string' && tok.length >= 16) return tok;
    }
  } catch {
    // ignore
  }
  return null;
}

async function reportPersonalDispatchReceipt(callbackMeta, { status, externalResourceId, dispatchReceipt }, signal) {
  if (!callbackMeta || process.env.MDN_EFFECT_CALLBACK_SKIP === '1') return;
  const gatewayUrl = (process.env.PERSONAL_EFFECT_CALLBACK_URL || callbackMeta.gatewayUrl || '').replace(/\/+$/, '');
  const token = resolvePersonalCallbackToken(callbackMeta.homeDir);
  if (!gatewayUrl || !token) return;
  try {
    const queryRes = await fetch(`${gatewayUrl}/ontology/query`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: { type: 'PersonalExternalDispatch', where: { id: callbackMeta.dispatchId } },
      }),
      signal,
    });
    if (!queryRes.ok) return;
    const queryBody = await queryRes.json();
    const row = queryBody?.items?.[0];
    if (!row?.revision) return;
    await fetch(`${gatewayUrl}/ontology/actions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'RecordPersonalDispatchReceipt',
        requestId: `peff-rcpt-${callbackMeta.dispatchId}-${row.revision}`,
        input: compact({
          dispatch: { type: 'PersonalExternalDispatch', id: callbackMeta.dispatchId },
          expectedRevision: row.revision,
          status,
          externalResourceId: externalResourceId ? String(externalResourceId).slice(0, 180) : undefined,
          dispatchReceipt: dispatchReceipt ? String(dispatchReceipt).slice(0, 1800) : undefined,
        }),
      }),
      signal,
    });
  } catch {
    // Non-fatal callback error
  }
}

async function executeFeishuConnectorEffect(payload, { idempotencyKey, signal }) {
  const { operation, args = {}, callback } = payload ?? {};
  const env = buildConnectorExecEnv();
  const calId = args.calendarId || 'primary';
  let cliArgs;

  switch (operation) {
    case 'calendar_create':
    case 'calendar_invite': {
      cliArgs = [
        'calendar', '+create', '--as', 'user', '--calendar-id', calId,
        '--summary', String(args.summary ?? ''),
        '--start', String(args.startAt ?? args.start ?? ''),
        '--end', String(args.endAt ?? args.end ?? ''),
      ];
      if (args.description) cliArgs.push('--description', String(args.description));
      if (operation === 'calendar_invite' && Array.isArray(args.attendeeIds) && args.attendeeIds.length > 0) {
        cliArgs.push('--attendee-ids', args.attendeeIds.join(','));
      }
      cliArgs.push('--format', 'json');
      break;
    }
    case 'calendar_update': {
      cliArgs = ['calendar', '+update', '--as', 'user', '--calendar-id', calId, '--event-id', String(args.eventId ?? '')];
      if (args.summary) cliArgs.push('--summary', String(args.summary));
      if (args.startAt && args.endAt) cliArgs.push('--start', String(args.startAt), '--end', String(args.endAt));
      if (args.description) cliArgs.push('--description', String(args.description));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'calendar_delete': {
      cliArgs = [
        'calendar', '+delete', '--as', 'user', '--calendar-id', calId,
        '--event-id', String(args.eventId ?? ''), '--yes', '--format', 'json',
      ];
      break;
    }
    case 'task_create': {
      cliArgs = [
        'task', '+create', '--as', 'user',
        '--summary', String(args.summary ?? ''),
        '--idempotency-key', String(idempotencyKey ?? '').slice(0, 48),
      ];
      if (args.description) cliArgs.push('--description', String(args.description));
      if (args.dueAt || args.due) cliArgs.push('--due', String(args.dueAt ?? args.due));
      if (args.tasklistId) cliArgs.push('--tasklist-id', String(args.tasklistId));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'task_complete':
      cliArgs = ['task', '+complete', '--as', 'user', '--task-id', String(args.taskId ?? ''), '--format', 'json'];
      break;
    case 'task_reopen':
      cliArgs = ['task', '+reopen', '--as', 'user', '--task-id', String(args.taskId ?? ''), '--format', 'json'];
      break;
    case 'mail_draft':
    case 'mail_send': {
      cliArgs = [
        'mail', operation === 'mail_send' ? '+send' : '+draft-create', '--as', 'user',
        '--subject', String(args.subject ?? ''),
        '--body', String(args.body ?? ''),
      ];
      const toList = Array.isArray(args.to) ? args.to : (args.to ? [args.to] : []);
      for (const addr of toList) cliArgs.push('--to', String(addr));
      const ccList = Array.isArray(args.cc) ? args.cc : (args.cc ? [args.cc] : []);
      for (const addr of ccList) cliArgs.push('--cc', String(addr));
      if (operation === 'mail_send') cliArgs.push('--confirm-send');
      cliArgs.push('--format', 'json');
      break;
    }
    case 'im_send': {
      cliArgs = ['im', '+messages-send', '--as', 'user'];
      if (args.chatId) cliArgs.push('--chat-id', String(args.chatId));
      else if (args.userId) cliArgs.push('--user-id', String(args.userId));
      else throw new Error('im_send 缺少 chatId 或 userId');
      if (args.markdown) cliArgs.push('--markdown', String(args.markdown));
      else cliArgs.push('--text', String(args.text ?? ''));
      cliArgs.push('--idempotency-key', String(idempotencyKey ?? '').slice(0, 48), '--format', 'json');
      break;
    }
    case 'doc_create': {
      cliArgs = ['docs', '+create', '--as', 'user', '--title', String(args.title ?? '')];
      if (args.content) cliArgs.push('--content', String(args.content));
      if (args.parentToken) cliArgs.push('--parent-token', String(args.parentToken));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'drive_create_folder': {
      cliArgs = ['drive', '+create-folder', '--as', 'user', '--name', String(args.name ?? '')];
      if (args.parentToken) cliArgs.push('--parent-token', String(args.parentToken));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'drive_share': {
      cliArgs = [
        'drive', '+member-add', '--as', 'user',
        '--token', String(args.token ?? ''),
        '--member-id', String(args.memberId ?? ''),
        '--perm', String(args.perm ?? 'view'),
        '--format', 'json',
      ];
      break;
    }
    default:
      throw new Error(`Personal FeishuConnectorEffect 不支持的操作: ${operation}`);
  }

  try {
    const { stdout } = await execFileAsync('lark-cli', cliArgs, { env, timeout: 40_000, signal, maxBuffer: 8 * 1024 * 1024 });
    const parsed = parseJsonBestEffort(stdout);
    const resourceId =
      parsed?.data?.event?.event_id ??
      parsed?.data?.event_id ??
      parsed?.data?.task?.guid ??
      parsed?.data?.guid ??
      parsed?.data?.draft_id ??
      parsed?.data?.message_id ??
      parsed?.data?.document?.document_id ??
      parsed?.data?.document_id ??
      parsed?.data?.token ??
      parsed?.data?.file_token ??
      args.eventId ??
      args.taskId ??
      args.token ??
      `feishu:${operation}:${String(idempotencyKey ?? '').slice(0, 16)}`;
    await reportPersonalDispatchReceipt(callback, {
      status: 'dispatched',
      externalResourceId: String(resourceId),
      dispatchReceipt: `Personal Feishu ${operation} succeeded (${String(resourceId)})`,
    }, signal);
    return 'completed';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await reportPersonalDispatchReceipt(callback, {
      status: 'failed',
      dispatchReceipt: `Personal Feishu ${operation} failed: ${msg.slice(0, 300)}`,
    }, signal);
    throw err;
  }
}

function buildRawRfc2822Email({ to, cc, subject, body }) {
  const toLine = Array.isArray(to) ? to.join(', ') : String(to ?? '');
  const ccLine = Array.isArray(cc) && cc.length > 0 ? cc.join(', ') : (typeof cc === 'string' && cc ? cc : '');
  const encodedSubj = `=?UTF-8?B?${Buffer.from(String(subject ?? ''), 'utf8').toString('base64')}?=`;
  const headers = [
    `To: ${toLine}`,
    ...(ccLine ? [`Cc: ${ccLine}`] : []),
    `Subject: ${encodedSubj}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
  ];
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${String(body ?? '')}`, 'utf8').toString('base64url');
}

async function executeGwsConnectorEffect(payload, { idempotencyKey, signal }) {
  const { operation, args = {}, callback } = payload ?? {};
  const env = buildConnectorExecEnv();
  const bridgePath =
    process.env.MDN_GWS_BRIDGE_PATH ||
    join(homedir(), '.hermes', 'skills', 'productivity', 'google-workspace', 'scripts', 'gws_bridge.py');
  let cliArgs;

  switch (operation) {
    case 'calendar_create':
    case 'calendar_invite': {
      const eventBody = {
        summary: String(args.summary ?? ''),
        description: String(args.description ?? ''),
        start: { dateTime: String(args.startAt ?? args.start ?? ''), timeZone: 'Asia/Shanghai' },
        end: { dateTime: String(args.endAt ?? args.end ?? ''), timeZone: 'Asia/Shanghai' },
        ...(args.location ? { location: String(args.location) } : {}),
        ...(operation === 'calendar_invite' && Array.isArray(args.attendees) && args.attendees.length > 0
          ? { attendees: args.attendees.map(email => (typeof email === 'string' ? { email } : email)) }
          : {}),
      };
      cliArgs = [
        bridgePath, 'calendar', 'events', 'insert',
        '--params', JSON.stringify({ calendarId: args.calendarId || 'primary' }),
        '--json', JSON.stringify(eventBody),
      ];
      break;
    }
    case 'calendar_update': {
      const patchBody = compact({
        summary: args.summary,
        description: args.description,
        location: args.location,
        ...(args.startAt ? { start: { dateTime: String(args.startAt), timeZone: 'Asia/Shanghai' } } : {}),
        ...(args.endAt ? { end: { dateTime: String(args.endAt), timeZone: 'Asia/Shanghai' } } : {}),
      });
      cliArgs = [
        bridgePath, 'calendar', 'events', 'patch',
        '--params', JSON.stringify({ calendarId: args.calendarId || 'primary', eventId: String(args.eventId ?? '') }),
        '--json', JSON.stringify(patchBody),
      ];
      break;
    }
    case 'calendar_delete': {
      cliArgs = [
        bridgePath, 'calendar', 'events', 'delete',
        '--params', JSON.stringify({ calendarId: args.calendarId || 'primary', eventId: String(args.eventId ?? '') }),
      ];
      break;
    }
    case 'mail_draft': {
      const raw = buildRawRfc2822Email(args);
      cliArgs = [
        bridgePath, 'gmail', 'users', 'drafts', 'create',
        '--params', JSON.stringify({ userId: 'me' }),
        '--json', JSON.stringify({ message: { raw } }),
      ];
      break;
    }
    case 'mail_send': {
      const raw = buildRawRfc2822Email(args);
      cliArgs = [
        bridgePath, 'gmail', 'users', 'messages', 'send',
        '--params', JSON.stringify({ userId: 'me' }),
        '--json', JSON.stringify({ raw }),
      ];
      break;
    }
    case 'drive_create_folder': {
      const meta = {
        name: String(args.name ?? ''),
        mimeType: 'application/vnd.google-apps.folder',
        ...(args.parentId ? { parents: [String(args.parentId)] } : {}),
      };
      cliArgs = [bridgePath, 'drive', 'files', 'create', '--json', JSON.stringify(meta)];
      break;
    }
    case 'drive_share': {
      cliArgs = [
        bridgePath, 'drive', 'permissions', 'create',
        '--params', JSON.stringify({ fileId: String(args.fileId ?? '') }),
        '--json', JSON.stringify({
          type: String(args.type ?? 'user'),
          role: String(args.role ?? 'reader'),
          ...(args.emailAddress ? { emailAddress: String(args.emailAddress) } : {}),
        }),
      ];
      break;
    }
    default:
      throw new Error(`Personal GwsConnectorEffect 不支持的操作: ${operation}`);
  }

  try {
    const { stdout } = await execFileAsync('python3', cliArgs, { env, timeout: 40_000, signal, maxBuffer: 8 * 1024 * 1024 });
    const parsed = parseJsonBestEffort(stdout);
    const resourceId =
      parsed?.id ??
      parsed?.message?.id ??
      parsed?.eventId ??
      args.eventId ??
      args.fileId ??
      `gws:${operation}:${String(idempotencyKey ?? '').slice(0, 16)}`;
    await reportPersonalDispatchReceipt(callback, {
      status: 'dispatched',
      externalResourceId: String(resourceId),
      dispatchReceipt: `Personal GWS ${operation} succeeded (${String(resourceId)})`,
    }, signal);
    return 'completed';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await reportPersonalDispatchReceipt(callback, {
      status: 'failed',
      dispatchReceipt: `Personal GWS ${operation} failed: ${msg.slice(0, 300)}`,
    }, signal);
    throw err;
  }
}

export function register() {
  const evalEntries = [
    ['RecordPersonalSchedule', recordPersonalSchedule],
    ['MarkPersonalScheduleSynced', markPersonalScheduleSynced],
    ['UpdatePersonalScheduleStatus', updatePersonalScheduleStatus],
    ['CanUpdatePersonalScheduleStatus', canUpdatePersonalScheduleStatus],
    ['RecordPersonalTask', recordPersonalTask],
    ['UpdatePersonalTaskStatus', updatePersonalTaskStatus],
    ['RequestPersonalSelfAction', requestPersonalSelfAction],
    ['StagePersonalExternalDispatch', stagePersonalExternalDispatch],
    ['ApprovePersonalExternalDispatch', approvePersonalExternalDispatch],
    ['CanApprovePersonalExternalDispatch', canApprovePersonalExternalDispatch],
    ['RejectPersonalExternalDispatch', rejectPersonalExternalDispatch],
    ['CanRejectPersonalExternalDispatch', canRejectPersonalExternalDispatch],
    ['ExecuteApprovedPersonalDispatch', executeApprovedPersonalDispatch],
    ['CanExecuteApprovedPersonalDispatch', canExecuteApprovedPersonalDispatch],
    ['RecordPersonalDispatchReceipt', recordPersonalDispatchReceipt],
    ['ListPersonalSchedules', listPersonalSchedules],
    ['ListPersonalTasks', listPersonalTasks],
    ['ListPersonalExternalDispatches', listPersonalExternalDispatches],
  ].map(([name, fn]) => [name, withScenarioEvaluation(fn)]);

  return {
    effects: new Map([
      ['FeishuConnectorEffect', executeFeishuConnectorEffect],
      ['GwsConnectorEffect', executeGwsConnectorEffect],
    ]),
    handlers: new Map(evalEntries),
  };
}
