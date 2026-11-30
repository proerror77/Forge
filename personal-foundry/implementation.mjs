import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const SELF_FEISHU_USER_ID = 'ou_4b8ba6507b5ea5139fd994fe470d47e0';
export const SELF_FEISHU_CHAT_ID = 'oc_579313884fab0a8426964119b82c9016';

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
  'self_notify',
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
  ['feishu_im', new Set(['self_notify', 'im_send'])],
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
      if (Array.isArray(value) && value.length === 0) return false;
      return true;
    }),
  );
}

function mergeStruct(priorStruct, nextStruct) {
  if (!nextStruct || typeof nextStruct !== 'object') return undefined;
  const cleanedNext = compact(nextStruct);
  if (Object.keys(cleanedNext).length === 0) return undefined;
  const merged = compact({ ...(priorStruct ?? {}), ...cleanedNext });
  if (priorStruct && JSON.stringify(priorStruct) === JSON.stringify(merged)) return undefined;
  return merged;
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

async function ensureSingleLink(graph, linkType, navName, fromRef, toRef) {
  if (!toRef) return;
  await graph.read(toRef);
  const existing = await graph.follow(fromRef, navName);
  if (existing.some(e => e.ref.id === toRef.id)) return;
  for (const old of existing) {
    await graph.unlink({ type: linkType, from: fromRef, to: old.ref });
  }
  await graph.link({ type: linkType, from: fromRef, to: toRef });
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
  if (operation === 'self_notify') {
    const allowedUser = process.env.PERSONAL_SELF_FEISHU_USER_ID || SELF_FEISHU_USER_ID;
    const allowedChat = process.env.PERSONAL_SELF_FEISHU_CHAT_ID || SELF_FEISHU_CHAT_ID;
    const targetUser = parsed.userId ? String(parsed.userId).trim() : '';
    const targetChat = parsed.chatId ? String(parsed.chatId).trim() : '';
    if (targetUser && targetUser !== allowedUser) {
      throw new Error('self_notify 仅允许向本人飞书账号推送提醒，对外发送消息必须走 StagePersonalExternalDispatch(operation="im_send") 审批');
    }
    if (targetChat && targetChat !== allowedChat) {
      throw new Error('self_notify 仅允许向本人私聊窗口推送提醒，对外发送群/他人消息必须走 StagePersonalExternalDispatch(operation="im_send") 审批');
    }
    if (!parsed.text && !parsed.markdown) {
      throw new Error('self_notify 必须提供 text 或 markdown 内容');
    }
  }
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
// 1. Personal CRM & Relationship Graph Actions
// ---------------------------------------------------------------------------

function upsertPersonalContact({
  dedupeKey,
  name,
  isSelf,
  relationship,
  tags,
  aliases,
  wechatHandle,
  interactionSummary,
  preferences,
  lifestyle,
  lastContactedAt,
  notes,
  sourceChannel,
  circles,
  circleMemberships,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const resolvedIsSelf = Boolean(isSelf || relationship === 'self');
  const resolvedRelationship = resolvedIsSelf ? 'self' : relationship;
  const contactId = makeId('pcon-', dedupeKey);
  const target = ref('PersonalContact', contactId);

  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalContact', where: { id: contactId } });
    if (prior) {
      const mergedTags = [...new Set([...(prior.properties.tags ?? []), ...(tags ?? [])])];
      const mergedAliases = [...new Set([...(prior.properties.aliases ?? []), ...(aliases ?? [])])];
      const mergedLifestyle = mergeStruct(prior.properties.lifestyle, lifestyle);
      const patch = compact({
        name: cleanName !== prior.properties.name ? cleanName : undefined,
        relationship: resolvedRelationship !== prior.properties.relationship ? resolvedRelationship : undefined,
        tags: mergedTags.length > (prior.properties.tags ?? []).length ? mergedTags : undefined,
        aliases: mergedAliases.length > (prior.properties.aliases ?? []).length ? mergedAliases : undefined,
        wechatHandle: wechatHandle && wechatHandle !== prior.properties.wechatHandle ? wechatHandle : undefined,
        interactionSummary: interactionSummary && interactionSummary !== prior.properties.interactionSummary ? interactionSummary : undefined,
        preferences: preferences && preferences !== prior.properties.preferences ? preferences : undefined,
        lifestyle: mergedLifestyle,
        lastContactedAt: lastContactedAt && lastContactedAt !== prior.properties.lastContactedAt ? lastContactedAt : undefined,
        notes: notes && notes !== prior.properties.notes ? notes : undefined,
      });
      if (resolvedIsSelf !== Boolean(prior.properties.isSelf)) patch.isSelf = resolvedIsSelf;
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
    } else {
      const cleanedLifestyle = lifestyle ? compact(lifestyle) : undefined;
      await graph.create(target, withCreateTimestamps({
        id: contactId,
        name: cleanName,
        isSelf: resolvedIsSelf,
        relationship: resolvedRelationship,
        tags,
        aliases,
        wechatHandle,
        interactionSummary,
        preferences,
        lifestyle: cleanedLifestyle && Object.keys(cleanedLifestyle).length > 0 ? cleanedLifestyle : undefined,
        lastContactedAt,
        notes,
        sourceChannel,
        dedupeKey,
      }));
    }

    const memberships = [];
    if (Array.isArray(circles)) {
      for (const c of circles) memberships.push({ circle: c });
    }
    if (Array.isArray(circleMemberships)) {
      for (const m of circleMemberships) memberships.push(m);
    }
    for (const m of memberships) {
      if (!m?.circle) continue;
      await graph.read(m.circle);
      const props = compact({ role: m.role, note: m.note });
      await graph.link({
        type: 'PersonalContactCircle',
        from: target,
        to: m.circle,
        ...(Object.keys(props).length > 0 ? { properties: props } : {}),
      });
    }
  });
}

function upsertPersonalCircle({
  dedupeKey,
  name,
  category,
  channel,
  chatRef,
  description,
  activeStatus = 'active',
  notes,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const circleId = makeId('pcir-', dedupeKey);
  const target = ref('PersonalCircle', circleId);
  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalCircle', where: { id: circleId } });
    if (prior) {
      const patch = compact({
        name: cleanName !== prior.properties.name ? cleanName : undefined,
        category: category !== prior.properties.category ? category : undefined,
        chatRef: chatRef && chatRef !== prior.properties.chatRef ? chatRef : undefined,
        description: description && description !== prior.properties.description ? description : undefined,
        activeStatus: activeStatus !== prior.properties.activeStatus ? activeStatus : undefined,
        notes: notes && notes !== prior.properties.notes ? notes : undefined,
      });
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
      return;
    }
    await graph.create(target, withCreateTimestamps({
      id: circleId,
      name: cleanName,
      category,
      channel,
      chatRef,
      description,
      activeStatus,
      notes,
      dedupeKey,
    }));
  });
}

function linkPersonalContacts({ fromContact, toContact, relationType, context: relContext }, context) {
  if (fromContact.id === toContact.id) {
    throw new Error('不能把人物与自身建立人际关系边');
  }
  return context.edit(fromContact, async graph => {
    await graph.read(fromContact);
    await graph.read(toContact);
    const props = compact({ relationType, context: relContext });
    await graph.link({
      type: 'PersonalContactConnection',
      from: fromContact,
      to: toContact,
      properties: props,
    });
  });
}

function linkContactToCircle({ contact, circle, role, note }, context) {
  return context.edit(contact, async graph => {
    await graph.read(contact);
    await graph.read(circle);
    const props = compact({ role, note });
    await graph.link({
      type: 'PersonalContactCircle',
      from: contact,
      to: circle,
      ...(Object.keys(props).length > 0 ? { properties: props } : {}),
    });
  });
}

// ---------------------------------------------------------------------------
// 2. Personal Schedule & Task Actions
// ---------------------------------------------------------------------------

function recordPersonalSchedule({
  dedupeKey,
  name,
  eventKind,
  startAt,
  endAt,
  location,
  venue,
  notes,
  sourceChannel,
  status,
  externalCalendarProvider,
  externalCalendarEventId,
  calendarSyncState,
  companion,
  participants,
  circle,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  if (endAt && !(Date.parse(endAt) > Date.parse(startAt))) {
    throw new Error('结束时间必须晚于开始时间');
  }
  const eventId = makeId('psched-', dedupeKey);
  const target = ref('PersonalScheduleEvent', eventId);
  const resolvedLocation = location ?? venue?.placeName;

  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalScheduleEvent', where: { id: eventId } });
    if (prior) {
      const patch = {};
      if (!PERSONAL_SCHEDULE_TERMINAL_STATUSES.has(prior.properties.status)) {
        if (startAt && Date.parse(startAt) !== Date.parse(prior.properties.startAt)) patch.startAt = startAt;
        if (endAt && (!prior.properties.endAt || Date.parse(endAt) !== Date.parse(prior.properties.endAt))) patch.endAt = endAt;
        if (resolvedLocation && resolvedLocation !== prior.properties.location) patch.location = resolvedLocation;
        const mergedVenue = mergeStruct(prior.properties.venue, venue);
        if (mergedVenue) patch.venue = mergedVenue;
        if (notes && notes !== prior.properties.notes) patch.notes = notes;
        if (externalCalendarEventId && !prior.properties.externalCalendarEventId) {
          patch.externalCalendarEventId = externalCalendarEventId;
          patch.externalCalendarProvider = externalCalendarProvider ?? 'feishu_primary';
        }
      }
      if (Object.keys(patch).length > 0) {
        await graph.edit(target, prior.revision, withUpdatedAt(patch));
      }
    } else {
      const cleanedVenue = venue ? compact(venue) : undefined;
      await graph.create(target, withCreateTimestamps({
        id: eventId,
        name: cleanName,
        eventKind,
        status: status ?? 'confirmed',
        startAt,
        endAt,
        location: resolvedLocation,
        venue: cleanedVenue && cleanedVenue.placeName ? cleanedVenue : undefined,
        notes,
        sourceChannel,
        externalCalendarProvider,
        externalCalendarEventId,
        calendarSyncState: calendarSyncState ?? (externalCalendarEventId ? 'synced' : 'pending'),
        dedupeKey,
      }));
    }

    const allParticipants = [];
    if (companion) allParticipants.push({ contact: companion, role: 'companion' });
    if (Array.isArray(participants)) {
      for (const p of participants) {
        if (p?.contact) allParticipants.push(p);
      }
    }
    for (const p of allParticipants) {
      await graph.read(p.contact);
      const props = compact({ role: p.role });
      await graph.link({
        type: 'PersonalScheduleParticipant',
        from: target,
        to: p.contact,
        ...(Object.keys(props).length > 0 ? { properties: props } : {}),
      });
    }
    await ensureSingleLink(graph, 'PersonalScheduleCircle', 'circle', target, circle);
  });
}

function linkScheduleParticipant({ scheduleEvent, contact, role }, context) {
  return context.edit(scheduleEvent, async graph => {
    await graph.read(scheduleEvent);
    await graph.read(contact);
    const props = compact({ role });
    await graph.link({
      type: 'PersonalScheduleParticipant',
      from: scheduleEvent,
      to: contact,
      ...(Object.keys(props).length > 0 ? { properties: props } : {}),
    });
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

function updatePersonalScheduleStatus({ scheduleEvent, expectedRevision, status, notes, cascadeCancelTasks = false }, context) {
  return context.edit(scheduleEvent, async graph => {
    const row = await graph.read(scheduleEvent);
    await graph.edit(scheduleEvent, expectedRevision, withUpdatedAt({
      status,
      ...(status === 'cancelled' ? { calendarSyncState: 'cancelled' } : {}),
      notes,
    }));
    if (status === 'cancelled' && cascadeCancelTasks) {
      const linkedTasks = await graph.follow(scheduleEvent, 'tasks');
      for (const t of linkedTasks) {
        if (!PERSONAL_TASK_TERMINAL_STATUSES.has(t.properties.status)) {
          const prevNote = t.properties.notes ? `${t.properties.notes} | ` : '';
          await graph.edit(t.ref, t.revision, withUpdatedAt({
            status: 'cancelled',
            notes: `${prevNote}关联行程「${row.properties.name}」已取消，联动关闭`,
          }));
        }
      }
    }
  });
}

function recordPersonalTask({ dedupeKey, name, dueAt, notes, externalTaskId, contact, contacts, scheduleEvent }, context) {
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
    } else {
      await graph.create(target, withCreateTimestamps({
        id: taskId,
        name: cleanName,
        status: 'open',
        dueAt,
        notes,
        externalTaskId,
        dedupeKey,
      }));
    }

    const contactRefs = [];
    if (contact) contactRefs.push(contact);
    if (Array.isArray(contacts)) contactRefs.push(...contacts);
    for (const c of contactRefs) {
      await graph.read(c);
      await graph.link({ type: 'PersonalTaskContact', from: target, to: c });
    }
    await ensureSingleLink(graph, 'PersonalTaskSchedule', 'scheduleEvent', target, scheduleEvent);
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
// 3. Personal Tier 1 / Tier 2 Governed External Actions (Foundry action_effects)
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
// 4. Read-Only Queries (Using Foundry Native Derived Properties & Polymorphic Interfaces!)
// ---------------------------------------------------------------------------

function mapContactSummary(row) {
  const p = row.properties;
  return {
    id: row.ref.id,
    ref: row.ref,
    name: p.name,
    isSelf: Boolean(p.isSelf),
    relationship: p.relationship,
    tags: p.tags ?? [],
    aliases: p.aliases ?? [],
    wechatHandle: p.wechatHandle ?? null,
    interactionSummary: p.interactionSummary ?? null,
    preferences: p.preferences ?? null,
    lifestyle: p.lifestyle ?? null,
    lastContactedAt: p.lastContactedAt ?? null,
    notes: p.notes ?? null,
    sourceChannel: p.sourceChannel,
    dedupeKey: p.dedupeKey,
    outgoingConnectionCount: Number(p.outgoingConnectionCount ?? 0),
    incomingConnectionCount: Number(p.incomingConnectionCount ?? 0),
    totalConnectionCount: Number(p.totalConnectionCount ?? 0),
    circleCount: Number(p.circleCount ?? 0),
    eventCount: Number(p.eventCount ?? 0),
    taskCount: Number(p.taskCount ?? 0),
    revision: row.revision,
  };
}

async function listPersonalContacts({ relationship, tag, search, includeSelf = true, sortBy = 'recent' } = {}, { objects }) {
  const where = compact({ relationship });
  const rows = await objects.queryAll({
    type: 'PersonalContact',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  const q = search ? String(search).trim().toLowerCase() : null;
  const tagLower = tag ? String(tag).trim().toLowerCase() : null;
  const items = rows
    .filter(r => {
      if (!includeSelf && r.properties.isSelf) return false;
      if (tagLower) {
        const tags = (r.properties.tags ?? []).map(t => String(t).toLowerCase());
        if (!tags.some(t => t.includes(tagLower))) return false;
      }
      if (q) {
        const hay = [
          r.properties.name,
          r.properties.wechatHandle ?? '',
          ...(r.properties.aliases ?? []),
          ...(r.properties.tags ?? []),
          r.properties.interactionSummary ?? '',
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .map(mapContactSummary);

  if (sortBy === 'connections') {
    items.sort((a, b) => b.totalConnectionCount - a.totalConnectionCount || b.eventCount - a.eventCount || a.name.localeCompare(b.name));
  } else if (sortBy === 'events') {
    items.sort((a, b) => b.eventCount - a.eventCount || b.totalConnectionCount - a.totalConnectionCount || a.name.localeCompare(b.name));
  } else {
    items.sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || (b.lastContactedAt ?? '').localeCompare(a.lastContactedAt ?? '') || a.name.localeCompare(b.name));
  }
  return { count: items.length, items };
}

async function listPersonalCircles({ category, activeStatus } = {}, { objects }) {
  const where = compact({ category, activeStatus });
  const rows = await objects.queryAll({
    type: 'PersonalCircle',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  // Uses Foundry native engine-computed derived memberCount & eventCount directly!
  const items = rows.map(r => {
    const p = r.properties;
    return {
      id: r.ref.id,
      ref: r.ref,
      name: p.name,
      category: p.category,
      channel: p.channel,
      chatRef: p.chatRef ?? null,
      description: p.description ?? null,
      activeStatus: p.activeStatus,
      notes: p.notes ?? null,
      memberCount: Number(p.memberCount ?? 0),
      eventCount: Number(p.eventCount ?? 0),
      dedupeKey: p.dedupeKey,
      revision: r.revision,
    };
  });
  items.sort((a, b) => b.memberCount - a.memberCount || a.name.localeCompare(b.name));
  return { count: items.length, items };
}

// Polymorphic Interface Query #1: SocialEntity (PersonalContact + PersonalCircle)
async function listSocialEntities({ minEvents = 0, search } = {}, { objects }) {
  const rows = await objects.queryAll({ type: 'SocialEntity' });
  const q = search ? String(search).trim().toLowerCase() : null;
  const items = rows
    .map(r => ({
      type: r.ref.type,
      id: r.ref.id,
      name: r.properties.name,
      channel: r.properties.channel,
      eventCount: Number(r.properties.eventCount ?? 0),
      dedupeKey: r.properties.dedupeKey,
    }))
    .filter(it => it.eventCount >= minEvents && (!q || it.name.toLowerCase().includes(q)))
    .sort((a, b) => b.eventCount - a.eventCount || a.name.localeCompare(b.name));
  return { count: items.length, items };
}

// Polymorphic Interface Query #2: ActionableCommitment (PersonalScheduleEvent + PersonalTask)
async function listActiveCommitments({ includeTerminal = false } = {}, { objects }) {
  const rows = await objects.queryAll({ type: 'ActionableCommitment' });
  const items = rows
    .filter(r => includeTerminal || !['completed', 'cancelled'].includes(r.properties.status))
    .map(r => ({
      type: r.ref.type,
      id: r.ref.id,
      ref: r.ref,
      name: r.properties.name,
      status: r.properties.status,
      dispatchCount: Number(r.properties.dispatchCount ?? 0),
      revision: r.revision,
    }))
    .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  return { count: items.length, items };
}

async function getPersonalContactGraph({ contact, nameQuery } = {}, { objects }) {
  let row = null;
  if (contact) {
    try {
      row = await objects.read(contact);
    } catch {
      row = null;
    }
  } else if (nameQuery) {
    const q = String(nameQuery).trim().toLowerCase();
    const all = await objects.queryAll({ type: 'PersonalContact' });
    row = all.find(r => r.properties.name.toLowerCase() === q) ??
      all.find(r => (r.properties.wechatHandle ?? '').toLowerCase() === q) ??
      all.find(r => (r.properties.aliases ?? []).some(a => a.toLowerCase() === q)) ??
      all.find(r => r.properties.name.toLowerCase().includes(q) || (r.properties.wechatHandle ?? '').toLowerCase().includes(q)) ??
      null;
  }

  if (!row) {
    return { found: false, contact: null, connections: [], circles: [], scheduleEvents: [], tasks: [] };
  }

  const [outgoing, incoming, circleLinks, eventLinks, tasks] = await Promise.all([
    objects.readLinks(row.ref, 'connections'),
    objects.readLinks(row.ref, 'connectedBy'),
    objects.readLinks(row.ref, 'circles'),
    objects.readLinks(row.ref, 'scheduleEvents'),
    objects.follow(row.ref, 'tasks'),
  ]);

  const connections = [
    ...outgoing.map(({ target, properties }) => ({
      direction: 'outgoing',
      otherId: target.ref.id,
      otherName: target.properties.name,
      otherRelationship: target.properties.relationship,
      relationType: properties?.relationType ?? 'friend',
      context: properties?.context ?? null,
    })),
    ...incoming.map(({ target, properties }) => ({
      direction: 'incoming',
      otherId: target.ref.id,
      otherName: target.properties.name,
      otherRelationship: target.properties.relationship,
      relationType: properties?.relationType ?? 'friend',
      context: properties?.context ?? null,
    })),
  ];

  const circles = circleLinks.map(({ target, properties }) => ({
    id: target.ref.id,
    name: target.properties.name,
    category: target.properties.category,
    role: properties?.role ?? null,
    note: properties?.note ?? null,
  }));

  const scheduleEvents = eventLinks
    .map(({ target, properties }) => ({
      id: target.ref.id,
      name: target.properties.name,
      status: target.properties.status,
      startAt: target.properties.startAt,
      location: target.properties.location ?? null,
      role: properties?.role ?? null,
    }))
    .sort((a, b) => b.startAt.localeCompare(a.startAt));

  return {
    found: true,
    contact: mapContactSummary(row),
    connections,
    circles,
    scheduleEvents,
    tasks: tasks.map(t => ({
      id: t.ref.id,
      name: t.properties.name,
      status: t.properties.status,
      dueAt: t.properties.dueAt ?? null,
    })),
  };
}

async function buildScheduleSummary(r, objects) {
  const [participantLinks, circles] = await Promise.all([
    objects.readLinks(r.ref, 'participants'),
    objects.follow(r.ref, 'circle'),
  ]);
  const circle = circles[0] ?? null;
  return {
    id: r.ref.id,
    ref: r.ref,
    name: r.properties.name,
    eventKind: r.properties.eventKind,
    status: r.properties.status,
    startAt: r.properties.startAt,
    endAt: r.properties.endAt ?? null,
    location: r.properties.location ?? null,
    venue: r.properties.venue ?? null,
    notes: r.properties.notes ?? null,
    sourceChannel: r.properties.sourceChannel,
    externalCalendarProvider: r.properties.externalCalendarProvider ?? null,
    externalCalendarEventId: r.properties.externalCalendarEventId ?? null,
    calendarSyncState: r.properties.calendarSyncState,
    dedupeKey: r.properties.dedupeKey,
    circleId: circle?.ref.id ?? null,
    circleName: circle?.properties.name ?? null,
    participantCount: Number(r.properties.participantCount ?? participantLinks.length),
    linkedTaskCount: Number(r.properties.linkedTaskCount ?? 0),
    dispatchCount: Number(r.properties.dispatchCount ?? 0),
    participants: participantLinks.map(({ target, properties }) => ({
      id: target.ref.id,
      name: target.properties.name,
      relationship: target.properties.relationship,
      role: properties?.role ?? null,
    })),
    revision: r.revision,
  };
}

// Pre-Meeting Briefing ("见面小抄"): enriches any upcoming personal event with participants' CRM graph!
async function getScheduleBriefing({ scheduleEvent, externalCalendarEventId, titleQuery } = {}, { objects }) {
  let row = null;
  if (scheduleEvent) {
    try { row = await objects.read(scheduleEvent); } catch { row = null; }
  } else if (externalCalendarEventId) {
    const matches = await objects.queryAll({ type: 'PersonalScheduleEvent', where: { externalCalendarEventId } });
    row = matches[0] ?? null;
  }
  if (!row && titleQuery) {
    const q = String(titleQuery).replace(/^\[私人\]\s*/i, '').trim().toLowerCase();
    const all = await objects.queryAll({ type: 'PersonalScheduleEvent' });
    row = all.find(r => r.properties.name.toLowerCase() === q) ??
      all.find(r => r.properties.name.toLowerCase().includes(q) || q.includes(r.properties.name.toLowerCase())) ??
      null;
  }
  if (!row) {
    return { found: false, schedule: null, participantBriefs: [] };
  }

  const schedule = await buildScheduleSummary(row, objects);
  const participantLinks = await objects.readLinks(row.ref, 'participants');
  const participantBriefs = await Promise.all(
    participantLinks.map(async ({ target, properties }) => {
      const [outLinks, inLinks] = await Promise.all([
        objects.readLinks(target.ref, 'connections'),
        objects.readLinks(target.ref, 'connectedBy'),
      ]);
      const highlights = [
        ...outLinks.map(l => `${l.properties?.relationType ?? 'friend'} → ${l.target.properties.name}${l.properties?.context ? `（${l.properties.context}）` : ''}`),
        ...inLinks.map(l => `${l.target.properties.name} → ${l.properties?.relationType ?? 'friend'}${l.properties?.context ? `（${l.properties.context}）` : ''}`),
      ].slice(0, 5);
      return {
        id: target.ref.id,
        name: target.properties.name,
        relationship: target.properties.relationship,
        role: properties?.role ?? null,
        tags: target.properties.tags ?? [],
        interactionSummary: target.properties.interactionSummary ?? null,
        preferences: target.properties.preferences ?? null,
        lifestyle: target.properties.lifestyle ?? null,
        relationHighlights: highlights,
      };
    }),
  );

  return { found: true, schedule, participantBriefs };
}

async function listPersonalSchedules({ status, includeCancelled = false } = {}, { objects }) {
  const where = compact({ status });
  const rows = await objects.queryAll({
    type: 'PersonalScheduleEvent',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  const filtered = rows.filter(r => includeCancelled || status || r.properties.status !== 'cancelled');
  const items = await Promise.all(filtered.map(r => buildScheduleSummary(r, objects)));
  items.sort((a, b) => a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id));
  return { count: items.length, items };
}

async function listPersonalTasks({ status } = {}, { objects }) {
  const where = compact({ status });
  const rows = await objects.queryAll({
    type: 'PersonalTask',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  const items = await Promise.all(rows.map(async r => {
    const [contacts, schedules] = await Promise.all([
      objects.follow(r.ref, 'contacts'),
      objects.follow(r.ref, 'scheduleEvent'),
    ]);
    const sched = schedules[0] ?? null;
    return {
      id: r.ref.id,
      ref: r.ref,
      name: r.properties.name,
      status: r.properties.status,
      dueAt: r.properties.dueAt ?? null,
      notes: r.properties.notes ?? null,
      externalTaskId: r.properties.externalTaskId ?? null,
      dedupeKey: r.properties.dedupeKey,
      scheduleEventId: sched?.ref.id ?? null,
      scheduleEventName: sched?.properties.name ?? null,
      scheduleEventStatus: sched?.properties.status ?? null,
      contactCount: Number(r.properties.contactCount ?? contacts.length),
      dispatchCount: Number(r.properties.dispatchCount ?? 0),
      contactIds: contacts.map(c => c.ref.id),
      contactNames: contacts.map(c => c.properties.name),
      revision: r.revision,
    };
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

async function getPersonalLifeOverview(_input, { objects }) {
  const [contacts, circles, schedules, tasks, dispatches] = await Promise.all([
    objects.queryAll({ type: 'PersonalContact' }),
    objects.queryAll({ type: 'PersonalCircle' }),
    objects.queryAll({ type: 'PersonalScheduleEvent' }),
    objects.queryAll({ type: 'PersonalTask' }),
    objects.queryAll({ type: 'PersonalExternalDispatch' }),
  ]);

  // Uses Foundry native engine-computed derived outgoingConnectionCount directly (zero N+1 follow loop)!
  const contactConnections = contacts.reduce((acc, c) => acc + Number(c.properties.outgoingConnectionCount ?? 0), 0);
  const selfRow = contacts.find(c => c.properties.isSelf) ?? null;

  return {
    counts: {
      contacts: contacts.length,
      circles: circles.length,
      contactConnections,
      schedules: schedules.length,
      activeSchedules: schedules.filter(s => !PERSONAL_SCHEDULE_TERMINAL_STATUSES.has(s.properties.status)).length,
      tasks: tasks.length,
      openTasks: tasks.filter(t => !PERSONAL_TASK_TERMINAL_STATUSES.has(t.properties.status)).length,
      dispatches: dispatches.length,
    },
    pendingApprovalDispatches: dispatches.filter(d => d.properties.status === 'pending_approval').length,
    selfProfileName: selfRow?.properties.name ?? null,
    selfPreferences: selfRow?.properties.preferences ?? null,
    selfLifestyle: selfRow?.properties.lifestyle ?? null,
  };
}

// ---------------------------------------------------------------------------
// 5. Native Transactional Effect Dispatchers (Feishu + GWS, PersonalLife Indexer)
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
    case 'self_notify': {
      const selfUserId = process.env.PERSONAL_SELF_FEISHU_USER_ID || SELF_FEISHU_USER_ID;
      cliArgs = ['im', '+messages-send', '--as', 'bot', '--user-id', selfUserId];
      if (args.markdown) cliArgs.push('--markdown', String(args.markdown));
      else cliArgs.push('--text', String(args.text ?? ''));
      cliArgs.push('--idempotency-key', String(idempotencyKey ?? '').slice(0, 48), '--format', 'json');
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
      `p-feishu:${operation}:${String(idempotencyKey ?? '').slice(0, 16)}`;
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
  const raw = `${headers.join('\r\n')}\r\n\r\n${String(body ?? '')}`;
  return Buffer.from(raw, 'utf8').toString('base64url');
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
    case 'calendar_delete':
      cliArgs = [
        bridgePath, 'calendar', 'events', 'delete',
        '--params', JSON.stringify({ calendarId: args.calendarId || 'primary', eventId: String(args.eventId ?? '') }),
      ];
      break;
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
    case 'drive_share':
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
      `p-gws:${operation}:${String(idempotencyKey ?? '').slice(0, 16)}`;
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
    ['UpsertPersonalContact', upsertPersonalContact],
    ['UpsertPersonalCircle', upsertPersonalCircle],
    ['LinkPersonalContacts', linkPersonalContacts],
    ['LinkContactToCircle', linkContactToCircle],
    ['RecordPersonalSchedule', recordPersonalSchedule],
    ['LinkScheduleParticipant', linkScheduleParticipant],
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
    ['ListPersonalContacts', listPersonalContacts],
    ['ListPersonalCircles', listPersonalCircles],
    ['ListSocialEntities', listSocialEntities],
    ['ListActiveCommitments', listActiveCommitments],
    ['GetPersonalContactGraph', getPersonalContactGraph],
    ['GetScheduleBriefing', getScheduleBriefing],
    ['ListPersonalSchedules', listPersonalSchedules],
    ['ListPersonalTasks', listPersonalTasks],
    ['ListPersonalExternalDispatches', listPersonalExternalDispatches],
    ['GetPersonalLifeOverview', getPersonalLifeOverview],
  ].map(([name, fn]) => [name, withScenarioEvaluation(fn)]);

  return {
    effects: new Map([
      ['FeishuConnectorEffect', executeFeishuConnectorEffect],
      ['GwsConnectorEffect', executeGwsConnectorEffect],
    ]),
    handlers: new Map(evalEntries),
  };
}
