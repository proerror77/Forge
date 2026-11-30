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

export const PERSONAL_SUBSCRIPTION_TERMINAL_STATUSES = new Set(['cancelled', 'resolved']);
export const PERSONAL_SUBSCRIPTION_LEGAL_TRANSITIONS = new Map([
  ['active', new Set(['watch', 'cancel_pending', 'payment_failed', 'paused', 'cancelled'])],
  ['watch', new Set(['active', 'cancel_pending', 'cancelled', 'resolved'])],
  ['cancel_pending', new Set(['cancelled', 'active', 'resolved'])],
  ['payment_failed', new Set(['active', 'cancel_pending', 'resolved'])],
  ['paused', new Set(['active', 'cancelled', 'resolved'])],
  ['cancelled', new Set()],
  ['resolved', new Set()],
]);

export const PERSONAL_MEDIA_TERMINAL_STATUSES = new Set(['completed', 'dropped']);
export const PERSONAL_MEDIA_LEGAL_TRANSITIONS = new Map([
  ['candidate_wanted', new Set(['tracking', 'available_in_quark', 'dropped'])],
  ['tracking', new Set(['available_in_quark', 'completed', 'paused', 'dropped'])],
  ['available_in_quark', new Set(['tracking', 'completed', 'dropped'])],
  ['paused', new Set(['tracking', 'completed', 'dropped'])],
  ['completed', new Set()],
  ['dropped', new Set()],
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
  companion,
  place,
  pet,
  circle,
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
      await ensureSingleLink(graph, 'PersonalScheduleContact', 'companion', target, companion);
      await ensureSingleLink(graph, 'PersonalSchedulePlace', 'place', target, place);
      await ensureSingleLink(graph, 'PersonalSchedulePet', 'pet', target, pet);
      await ensureSingleLink(graph, 'PersonalScheduleCircle', 'circle', target, circle);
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
    await ensureSingleLink(graph, 'PersonalScheduleContact', 'companion', target, companion);
    await ensureSingleLink(graph, 'PersonalSchedulePlace', 'place', target, place);
    await ensureSingleLink(graph, 'PersonalSchedulePet', 'pet', target, pet);
    await ensureSingleLink(graph, 'PersonalScheduleCircle', 'circle', target, circle);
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

function recordPersonalTask({ dedupeKey, name, dueAt, notes, externalTaskId, contact, pet, subscription }, context) {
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
      await ensureSingleLink(graph, 'PersonalTaskContact', 'contact', target, contact);
      await ensureSingleLink(graph, 'PersonalTaskPet', 'pet', target, pet);
      await ensureSingleLink(graph, 'PersonalTaskSubscription', 'subscription', target, subscription);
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
    await ensureSingleLink(graph, 'PersonalTaskContact', 'contact', target, contact);
    await ensureSingleLink(graph, 'PersonalTaskPet', 'pet', target, pet);
    await ensureSingleLink(graph, 'PersonalTaskSubscription', 'subscription', target, subscription);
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
// Personal Life 0.2.0 Rich Domain Object Actions
// ---------------------------------------------------------------------------

function upsertPersonalContact({
  dedupeKey,
  name,
  relationship,
  aliases,
  wechatHandle,
  interactionSummary,
  preferences,
  lastContactedAt,
  notes,
  sourceChannel,
  circles,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const contactId = makeId('pcon-', dedupeKey);
  const target = ref('PersonalContact', contactId);
  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalContact', where: { id: contactId } });
    if (prior) {
      const mergedAliases = [...new Set([...(prior.properties.aliases ?? []), ...(aliases ?? [])])];
      const patch = compact({
        name: cleanName !== prior.properties.name ? cleanName : undefined,
        relationship: relationship !== prior.properties.relationship ? relationship : undefined,
        aliases: mergedAliases.length > (prior.properties.aliases ?? []).length ? mergedAliases : undefined,
        wechatHandle: wechatHandle && wechatHandle !== prior.properties.wechatHandle ? wechatHandle : undefined,
        interactionSummary: interactionSummary && interactionSummary !== prior.properties.interactionSummary ? interactionSummary : undefined,
        preferences: preferences && preferences !== prior.properties.preferences ? preferences : undefined,
        lastContactedAt: lastContactedAt && lastContactedAt !== prior.properties.lastContactedAt ? lastContactedAt : undefined,
        notes: notes && notes !== prior.properties.notes ? notes : undefined,
      });
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
    } else {
      await graph.create(target, withCreateTimestamps({
        id: contactId,
        name: cleanName,
        relationship,
        aliases,
        wechatHandle,
        interactionSummary,
        preferences,
        lastContactedAt,
        notes,
        sourceChannel,
        dedupeKey,
      }));
    }
    if (Array.isArray(circles) && circles.length > 0) {
      const existing = await graph.follow(target, 'circles');
      const existingIds = new Set(existing.map(c => c.ref.id));
      for (const c of circles) {
        await graph.read(c);
        if (!existingIds.has(c.id)) {
          await graph.link({ type: 'PersonalContactCircle', from: target, to: c });
        }
      }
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

function upsertPet({
  dedupeKey,
  name,
  species,
  breed,
  careStatus = 'healthy',
  lastVaccineAt,
  nextVaccineDueAt,
  licenseNote,
  routineNote,
  notes,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const petId = makeId('ppet-', dedupeKey);
  const target = ref('Pet', petId);
  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'Pet', where: { id: petId } });
    if (prior) {
      const patch = compact({
        name: cleanName !== prior.properties.name ? cleanName : undefined,
        breed: breed && breed !== prior.properties.breed ? breed : undefined,
        careStatus: careStatus !== prior.properties.careStatus ? careStatus : undefined,
        lastVaccineAt: lastVaccineAt && lastVaccineAt !== prior.properties.lastVaccineAt ? lastVaccineAt : undefined,
        nextVaccineDueAt: nextVaccineDueAt && nextVaccineDueAt !== prior.properties.nextVaccineDueAt ? nextVaccineDueAt : undefined,
        licenseNote: licenseNote && licenseNote !== prior.properties.licenseNote ? licenseNote : undefined,
        routineNote: routineNote && routineNote !== prior.properties.routineNote ? routineNote : undefined,
        notes: notes && notes !== prior.properties.notes ? notes : undefined,
      });
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
      return;
    }
    await graph.create(target, withCreateTimestamps({
      id: petId,
      name: cleanName,
      species,
      breed,
      careStatus,
      lastVaccineAt,
      nextVaccineDueAt,
      licenseNote,
      routineNote,
      notes,
      dedupeKey,
    }));
  });
}

function upsertPersonalSubscription({
  dedupeKey,
  name,
  serviceCategory,
  status,
  amountText,
  billingCycle,
  nextDueText,
  lastPaidNote,
  paymentMethod,
  priority = 'normal',
  muted = false,
  mutePattern,
  why,
  recommendedAction,
  evidenceNote,
  notes,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const subId = makeId('psub-', dedupeKey);
  const target = ref('PersonalSubscription', subId);
  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalSubscription', where: { id: subId } });
    if (prior) {
      // Do not mutate Machinery status directly in upsert; update metadata fields only!
      const patch = compact({
        name: cleanName !== prior.properties.name ? cleanName : undefined,
        amountText: amountText && amountText !== prior.properties.amountText ? amountText : undefined,
        billingCycle: billingCycle && billingCycle !== prior.properties.billingCycle ? billingCycle : undefined,
        nextDueText: nextDueText && nextDueText !== prior.properties.nextDueText ? nextDueText : undefined,
        lastPaidNote: lastPaidNote && lastPaidNote !== prior.properties.lastPaidNote ? lastPaidNote : undefined,
        paymentMethod: paymentMethod && paymentMethod !== prior.properties.paymentMethod ? paymentMethod : undefined,
        priority: priority !== prior.properties.priority ? priority : undefined,
        mutePattern: mutePattern && mutePattern !== prior.properties.mutePattern ? mutePattern : undefined,
        why: why && why !== prior.properties.why ? why : undefined,
        recommendedAction: recommendedAction && recommendedAction !== prior.properties.recommendedAction ? recommendedAction : undefined,
        evidenceNote: evidenceNote && evidenceNote !== prior.properties.evidenceNote ? evidenceNote : undefined,
        notes: notes && notes !== prior.properties.notes ? notes : undefined,
      });
      if (muted !== prior.properties.muted) patch.muted = muted;
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
      return;
    }
    await graph.create(target, withCreateTimestamps({
      id: subId,
      name: cleanName,
      serviceCategory,
      status,
      amountText,
      billingCycle,
      nextDueText,
      lastPaidNote,
      paymentMethod,
      priority,
      muted,
      mutePattern,
      why,
      recommendedAction,
      evidenceNote,
      notes,
      dedupeKey,
    }));
  });
}

async function canUpdatePersonalSubscriptionStatus({ subscription, status }, { objects }) {
  const row = await objects.read(subscription);
  return Boolean(PERSONAL_SUBSCRIPTION_LEGAL_TRANSITIONS.get(row.properties.status)?.has(status));
}

function updatePersonalSubscriptionStatus({
  subscription,
  expectedRevision,
  status,
  muted,
  recommendedAction,
  notes,
}, context) {
  return context.edit(subscription, async graph => {
    const patch = {
      status,
      ...(muted !== undefined ? { muted } : {}),
      recommendedAction,
      notes,
    };
    await graph.edit(subscription, expectedRevision, withUpdatedAt(patch));
  });
}

function upsertPersonalPlace({
  dedupeKey,
  name,
  placeKind,
  area,
  address,
  visitStatus = 'wishlist',
  notes,
  sourceChannel,
  recommendedBy,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const placeId = makeId('pplc-', dedupeKey);
  const target = ref('PersonalPlace', placeId);
  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalPlace', where: { id: placeId } });
    if (prior) {
      const patch = compact({
        name: cleanName !== prior.properties.name ? cleanName : undefined,
        area: area && area !== prior.properties.area ? area : undefined,
        address: address && address !== prior.properties.address ? address : undefined,
        visitStatus: visitStatus !== prior.properties.visitStatus ? visitStatus : undefined,
        notes: notes && notes !== prior.properties.notes ? notes : undefined,
      });
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
    } else {
      await graph.create(target, withCreateTimestamps({
        id: placeId,
        name: cleanName,
        placeKind,
        area,
        address,
        visitStatus,
        notes,
        sourceChannel,
        dedupeKey,
      }));
    }
    await ensureSingleLink(graph, 'PersonalPlaceRecommender', 'recommendedBy', target, recommendedBy);
  });
}

function upsertHomeAssetMaintenance({
  dedupeKey,
  name,
  assetKind,
  status,
  vendorName,
  scheduledAt,
  locationArea,
  notes,
  sourceChannel,
  contact,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const homeId = makeId('phome-', dedupeKey);
  const target = ref('HomeAssetMaintenance', homeId);
  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'HomeAssetMaintenance', where: { id: homeId } });
    if (prior) {
      const patch = compact({
        name: cleanName !== prior.properties.name ? cleanName : undefined,
        status: status !== prior.properties.status ? status : undefined,
        vendorName: vendorName && vendorName !== prior.properties.vendorName ? vendorName : undefined,
        scheduledAt: scheduledAt && scheduledAt !== prior.properties.scheduledAt ? scheduledAt : undefined,
        locationArea: locationArea && locationArea !== prior.properties.locationArea ? locationArea : undefined,
        notes: notes && notes !== prior.properties.notes ? notes : undefined,
      });
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
    } else {
      await graph.create(target, withCreateTimestamps({
        id: homeId,
        name: cleanName,
        assetKind,
        status,
        vendorName,
        scheduledAt,
        locationArea,
        notes,
        sourceChannel,
        dedupeKey,
      }));
    }
    await ensureSingleLink(graph, 'HomeMaintenanceContact', 'contact', target, contact);
  });
}

function recordPersonalHealthLog({
  dedupeKey,
  name,
  healthKind,
  occurredAt,
  status = 'completed',
  bodyFocus,
  notes,
  sourceChannel,
  companion,
  place,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const logId = makeId('phlt-', dedupeKey);
  const target = ref('PersonalHealthLog', logId);
  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalHealthLog', where: { id: logId } });
    if (prior) {
      const patch = compact({
        status: status !== prior.properties.status ? status : undefined,
        bodyFocus: bodyFocus && bodyFocus !== prior.properties.bodyFocus ? bodyFocus : undefined,
        notes: notes && notes !== prior.properties.notes ? notes : undefined,
      });
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
    } else {
      await graph.create(target, withCreateTimestamps({
        id: logId,
        name: cleanName,
        healthKind,
        occurredAt,
        status,
        bodyFocus,
        notes,
        sourceChannel,
        dedupeKey,
      }));
    }
    await ensureSingleLink(graph, 'PersonalHealthContact', 'companion', target, companion);
    await ensureSingleLink(graph, 'PersonalHealthPlace', 'place', target, place);
  });
}

function upsertPersonalMediaItem({
  dedupeKey,
  name,
  mediaKind,
  watchStatus,
  qualitySpec,
  quarkPath,
  candidateLink,
  missingEpisodesSummary,
  activeTracking = false,
  notes,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const mediaId = makeId('pmed-', dedupeKey);
  const target = ref('PersonalMediaItem', mediaId);
  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalMediaItem', where: { id: mediaId } });
    if (prior) {
      const patch = compact({
        name: cleanName !== prior.properties.name ? cleanName : undefined,
        qualitySpec: qualitySpec && qualitySpec !== prior.properties.qualitySpec ? qualitySpec : undefined,
        quarkPath: quarkPath && quarkPath !== prior.properties.quarkPath ? quarkPath : undefined,
        candidateLink: candidateLink && candidateLink !== prior.properties.candidateLink ? candidateLink : undefined,
        missingEpisodesSummary:
          missingEpisodesSummary !== undefined && missingEpisodesSummary !== prior.properties.missingEpisodesSummary
            ? missingEpisodesSummary
            : undefined,
        notes: notes && notes !== prior.properties.notes ? notes : undefined,
      });
      if (activeTracking !== prior.properties.activeTracking) patch.activeTracking = activeTracking;
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
      return;
    }
    await graph.create(target, withCreateTimestamps({
      id: mediaId,
      name: cleanName,
      mediaKind,
      watchStatus,
      qualitySpec,
      quarkPath,
      candidateLink,
      missingEpisodesSummary,
      activeTracking,
      notes,
      dedupeKey,
    }));
  });
}

async function canUpdatePersonalMediaStatus({ mediaItem, watchStatus }, { objects }) {
  const row = await objects.read(mediaItem);
  return Boolean(PERSONAL_MEDIA_LEGAL_TRANSITIONS.get(row.properties.watchStatus)?.has(watchStatus));
}

function updatePersonalMediaStatus({
  mediaItem,
  expectedRevision,
  watchStatus,
  qualitySpec,
  quarkPath,
  missingEpisodesSummary,
  activeTracking,
  notes,
}, context) {
  return context.edit(mediaItem, async graph => {
    const patch = {
      watchStatus,
      qualitySpec,
      quarkPath,
      missingEpisodesSummary,
      ...(activeTracking !== undefined ? { activeTracking } : {}),
      notes,
    };
    await graph.edit(mediaItem, expectedRevision, withUpdatedAt(patch));
  });
}

function recordPersonalFinanceNote({
  dedupeKey,
  name,
  financeKind,
  occurredAt,
  amountText,
  currency,
  sentimentOrAction,
  notes,
  sourceChannel,
  contact,
  subscription,
}, context) {
  const cleanName = assertNotCompanyPrefixed(name);
  const finId = makeId('pfin-', dedupeKey);
  const target = ref('PersonalFinanceNote', finId);
  return context.edit(target, async graph => {
    const [prior] = await graph.queryAll({ type: 'PersonalFinanceNote', where: { id: finId } });
    if (prior) {
      const patch = compact({
        amountText: amountText && amountText !== prior.properties.amountText ? amountText : undefined,
        sentimentOrAction: sentimentOrAction && sentimentOrAction !== prior.properties.sentimentOrAction ? sentimentOrAction : undefined,
        notes: notes && notes !== prior.properties.notes ? notes : undefined,
      });
      if (Object.keys(patch).length > 0) await graph.edit(target, prior.revision, withUpdatedAt(patch));
    } else {
      await graph.create(target, withCreateTimestamps({
        id: finId,
        name: cleanName,
        financeKind,
        occurredAt,
        amountText,
        currency,
        sentimentOrAction,
        notes,
        sourceChannel,
        dedupeKey,
      }));
    }
    await ensureSingleLink(graph, 'PersonalFinanceContact', 'contact', target, contact);
    await ensureSingleLink(graph, 'PersonalFinanceSubscription', 'subscription', target, subscription);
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

async function listPersonalSubscriptions({ status, includeMuted = true } = {}, { objects }) {
  const where = compact({ status });
  const rows = await objects.queryAll({
    type: 'PersonalSubscription',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  const filtered = rows.filter(r => includeMuted || !r.properties.muted);
  let cancelPendingCount = 0;
  let paymentFailedCount = 0;
  let watchCount = 0;
  const items = filtered.map(r => {
    const p = r.properties;
    if (p.status === 'cancel_pending') cancelPendingCount += 1;
    else if (p.status === 'payment_failed') paymentFailedCount += 1;
    else if (p.status === 'watch') watchCount += 1;
    return {
      id: r.ref.id,
      ref: r.ref,
      name: p.name,
      serviceCategory: p.serviceCategory,
      status: p.status,
      amountText: p.amountText ?? null,
      billingCycle: p.billingCycle ?? null,
      nextDueText: p.nextDueText ?? null,
      lastPaidNote: p.lastPaidNote ?? null,
      paymentMethod: p.paymentMethod ?? null,
      priority: p.priority,
      muted: Boolean(p.muted),
      mutePattern: p.mutePattern ?? null,
      why: p.why ?? null,
      recommendedAction: p.recommendedAction ?? null,
      evidenceNote: p.evidenceNote ?? null,
      dedupeKey: p.dedupeKey,
      revision: r.revision,
    };
  });
  items.sort((a, b) => a.priority.localeCompare(b.priority) || a.id.localeCompare(b.id));
  return { count: items.length, cancelPendingCount, paymentFailedCount, watchCount, items };
}

async function listPersonalMediaItems({ mediaKind, watchStatus, activeTrackingOnly = false } = {}, { objects }) {
  const where = compact({ mediaKind, watchStatus });
  const rows = await objects.queryAll({
    type: 'PersonalMediaItem',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  const filtered = rows.filter(r => !activeTrackingOnly || r.properties.activeTracking === true);
  let activeTrackingCount = 0;
  let inQuarkCount = 0;
  let wantedCount = 0;
  const items = filtered.map(r => {
    const p = r.properties;
    if (p.activeTracking) activeTrackingCount += 1;
    if (p.watchStatus === 'available_in_quark') inQuarkCount += 1;
    if (p.watchStatus === 'candidate_wanted') wantedCount += 1;
    return {
      id: r.ref.id,
      ref: r.ref,
      name: p.name,
      mediaKind: p.mediaKind,
      watchStatus: p.watchStatus,
      qualitySpec: p.qualitySpec ?? null,
      quarkPath: p.quarkPath ?? null,
      candidateLink: p.candidateLink ?? null,
      missingEpisodesSummary: p.missingEpisodesSummary ?? null,
      activeTracking: Boolean(p.activeTracking),
      notes: p.notes ?? null,
      dedupeKey: p.dedupeKey,
      revision: r.revision,
    };
  });
  items.sort((a, b) => Number(b.activeTracking) - Number(a.activeTracking) || a.name.localeCompare(b.name));
  return { count: items.length, activeTrackingCount, inQuarkCount, wantedCount, items };
}

async function getPersonalLifeOverview(_input, { objects }) {
  const [
    schedules,
    tasks,
    dispatches,
    contacts,
    circles,
    pets,
    subscriptions,
    places,
    homeMaintenance,
    healthLogs,
    mediaItems,
    financeNotes,
  ] = await Promise.all([
    objects.queryAll({ type: 'PersonalScheduleEvent' }),
    objects.queryAll({ type: 'PersonalTask' }),
    objects.queryAll({ type: 'PersonalExternalDispatch' }),
    objects.queryAll({ type: 'PersonalContact' }),
    objects.queryAll({ type: 'PersonalCircle' }),
    objects.queryAll({ type: 'Pet' }),
    objects.queryAll({ type: 'PersonalSubscription' }),
    objects.queryAll({ type: 'PersonalPlace' }),
    objects.queryAll({ type: 'HomeAssetMaintenance' }),
    objects.queryAll({ type: 'PersonalHealthLog' }),
    objects.queryAll({ type: 'PersonalMediaItem' }),
    objects.queryAll({ type: 'PersonalFinanceNote' }),
  ]);

  return {
    counts: {
      schedules: schedules.length,
      tasks: tasks.length,
      dispatches: dispatches.length,
      contacts: contacts.length,
      circles: circles.length,
      pets: pets.length,
      subscriptions: subscriptions.length,
      places: places.length,
      homeMaintenance: homeMaintenance.length,
      healthLogs: healthLogs.length,
      mediaItems: mediaItems.length,
      financeNotes: financeNotes.length,
    },
    activeSubscriptionsNeedingAttention: subscriptions.filter(
      s => !s.properties.muted && ['cancel_pending', 'payment_failed'].includes(s.properties.status),
    ).length,
    openHomeMaintenanceCount: homeMaintenance.filter(
      h => !['completed'].includes(h.properties.status),
    ).length,
    activeMediaTrackingCount: mediaItems.filter(m => m.properties.activeTracking === true).length,
    pendingApprovalDispatches: dispatches.filter(d => d.properties.status === 'pending_approval').length,
  };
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
    case 'self_notify': {
      // Strictly locked to Sonic's own Feishu DM via bot identity so phone/desktop receives native push!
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
    ['UpsertPersonalContact', upsertPersonalContact],
    ['UpsertPersonalCircle', upsertPersonalCircle],
    ['UpsertPet', upsertPet],
    ['UpsertPersonalSubscription', upsertPersonalSubscription],
    ['UpdatePersonalSubscriptionStatus', updatePersonalSubscriptionStatus],
    ['CanUpdatePersonalSubscriptionStatus', canUpdatePersonalSubscriptionStatus],
    ['UpsertPersonalPlace', upsertPersonalPlace],
    ['UpsertHomeAssetMaintenance', upsertHomeAssetMaintenance],
    ['RecordPersonalHealthLog', recordPersonalHealthLog],
    ['UpsertPersonalMediaItem', upsertPersonalMediaItem],
    ['UpdatePersonalMediaStatus', updatePersonalMediaStatus],
    ['CanUpdatePersonalMediaStatus', canUpdatePersonalMediaStatus],
    ['RecordPersonalFinanceNote', recordPersonalFinanceNote],
    ['ListPersonalSchedules', listPersonalSchedules],
    ['ListPersonalTasks', listPersonalTasks],
    ['ListPersonalExternalDispatches', listPersonalExternalDispatches],
    ['ListPersonalSubscriptions', listPersonalSubscriptions],
    ['ListPersonalMediaItems', listPersonalMediaItems],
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
