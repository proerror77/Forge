import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const SELF_FEISHU_USER_ID = 'ou_4b8ba6507b5ea5139fd994fe470d47e0';
export const SELF_FEISHU_CHAT_ID = 'oc_579313884fab0a8426964119b82c9016';

export const COMMITMENT_TERMINAL = new Set(['fulfilled', 'waived', 'cancelled']);
export const TASK_TERMINAL = new Set(['done', 'dropped']);
export const EVENT_TERMINAL = new Set(['completed', 'cancelled']);
export const EXTERNAL_SYNC_TERMINAL = new Set(['dispatched', 'failed', 'rejected', 'cancelled']);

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
const actorId = context => context?.principal?.clientId ?? context?.principal?.owner ?? 'personal-operator';
const SCENARIO_EVAL_TIMESTAMP = '2026-01-01T00:00:00.000Z';
const scenarioEvalClock = new AsyncLocalStorage();
const nowIso = context =>
  context?.scenarioEvaluation || scenarioEvalClock.getStore()
    ? SCENARIO_EVAL_TIMESTAMP
    : new Date().toISOString();

function sha256Short(val, len = 20) {
  return createHash('sha256').update(String(val)).digest('hex').slice(0, len);
}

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

function withCreateTimestamps(fields, context) {
  const ts = nowIso(context);
  return compact({ ...fields, recordedAt: fields.recordedAt ?? ts, updatedAt: fields.updatedAt ?? ts });
}

function withUpdatedAt(fields, context) {
  return compact({ ...fields, updatedAt: nowIso(context) });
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

function slugKey(raw, fallbackPrefix = 'item') {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (cleaned && /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(cleaned)) {
    return cleaned;
  }
  return `${fallbackPrefix}-${sha256Short(raw, 20)}`;
}

function makeId(prefix, dedupeKey) {
  const cleaned = slugKey(dedupeKey, prefix.replace(/-$/, ''));
  const candidate = cleaned.startsWith(prefix) ? cleaned : `${prefix}${cleaned}`;
  return candidate.slice(0, 120);
}

function assertNotCompanyPrefixed(label) {
  const clean = String(label ?? '').trim();
  if (!clean) throw new Error('标题或名称不能为空');
  if (/^\[(?:公司|company)\]/i.test(clean)) {
    throw new Error('个人本体严禁直接写入 [公司] 前缀的商业日程或工单，公司权威业务须归档至 MDNCompany');
  }
  return clean;
}

async function ensureLink(graph, linkType, navName, fromRef, toRef, linkProps = undefined) {
  if (!toRef) return;
  await graph.read(toRef);
  const existing = await graph.readLinks(fromRef, navName);
  const hit = existing.find(e => (e.target.ref?.id ?? e.target.id) === toRef.id);
  if (hit) {
    if (linkProps) {
      const nextProps = compact({ ...(hit.properties ?? {}), ...linkProps });
      if (JSON.stringify(hit.properties ?? {}) !== JSON.stringify(nextProps)) {
        await graph.unlink({ type: linkType, from: fromRef, to: toRef });
        await graph.link({ type: linkType, from: fromRef, to: toRef, properties: nextProps });
      }
    }
    return;
  }
  await graph.link(compact({ type: linkType, from: fromRef, to: toRef, properties: linkProps ? compact(linkProps) : undefined }));
}

async function ensureSingleTargetLink(graph, linkType, navName, fromRef, toRef, linkProps = undefined) {
  if (!toRef) return;
  await graph.read(toRef);
  const existing = await graph.follow(fromRef, navName);
  if (existing.length === 1 && existing[0].ref.id === toRef.id && !linkProps) return;
  for (const old of existing) {
    await graph.unlink({ type: linkType, from: fromRef, to: old.ref });
  }
  await graph.link(compact({ type: linkType, from: fromRef, to: toRef, properties: linkProps ? compact(linkProps) : undefined }));
}

function parseAndValidateExternalPayload(connector, operation, payloadJson, expectedTier, accessScope = 'PRIVATE') {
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
      throw new Error('self_notify 仅允许向本人账号发送提醒，涉他发送须走 StageExternalSync(operation="im_send") 审批');
    }
    if (targetChat && targetChat !== allowedChat) {
      throw new Error('self_notify 仅允许向本人私聊窗口发送提醒，涉他发送须走 StageExternalSync(operation="im_send") 审批');
    }
    if (!parsed.text && !parsed.markdown) {
      throw new Error('self_notify 必须提供 text 或 markdown 内容');
    }
  }
  if (expectedTier === 'tier1_auto') {
    if (!TIER1_SELF_OPERATIONS.has(operation)) {
      throw new Error(`操作 ${operation} 属于 Tier 2 涉他动作，必须走 StageExternalSync 人工审批`);
    }
    if (hasExternalAttendees) {
      throw new Error('Tier 1 本人自同步禁止携带外部参会人邀请，涉他邀请必须走 StageExternalSync(operation="calendar_invite")');
    }
    // Privacy policy check: PRIVATE scope must never send raw chat transcripts to shared/enterprise docs
    if (accessScope === 'PRIVATE' && connector === 'feishu_docs') {
      throw new Error('访问策略拦截：PRIVATE 私人记录禁止自动导出为企业飞书文档');
    }
  } else if (expectedTier === 'tier2_hitl') {
    if (!TIER2_HITL_OPERATIONS.has(operation)) {
      throw new Error(`操作 ${operation} 属于 Tier 1 本人自同步，请直接调用 RequestSelfSync`);
    }
  }
  return parsed;
}

function resolveEffectHandlerName(connector) {
  return String(connector).startsWith('gws_') ? 'GwsConnectorEffect' : 'FeishuConnectorEffect';
}

function buildPersonalCallbackMeta(syncRecordId) {
  const homeDir = process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal');
  const gatewayUrl =
    process.env.PERSONAL_PUBLIC_URL ||
    process.env.PUBLIC_URL ||
    'http://127.0.0.1:4781';
  return { syncRecordId, homeDir, gatewayUrl };
}

// ===========================================================================
// 0. DataSource Normalizers (for Foundry Indexing / Stream Ingestion)
// ===========================================================================

async function normalizeContactIdentitySource({ rows = [] }) {
  return { normalizedCount: Array.isArray(rows) ? rows.length : 0 };
}

async function normalizeInteractionSource({ rows = [] }) {
  return { normalizedCount: Array.isArray(rows) ? rows.length : 0 };
}

async function normalizeEvidenceSource({ rows = [] }) {
  return { normalizedCount: Array.isArray(rows) ? rows.length : 0 };
}

// ===========================================================================
// 1. Module 1 Actions & Queries: People & Relationships
// ===========================================================================

function resolvePersonIdentityImpl(
  {
    dedupeKey,
    name,
    isSelf = false,
    aliases,
    summary,
    accessScope = 'PRIVATE',
    identityRefs = [],
    matchBasis = 'exact_handle',
  },
  context,
) {
  const cleanName = assertNotCompanyPrefixed(name);
  const fallbackId = isSelf ? 'person-self' : makeId('person-', dedupeKey);

  return context.edit(ref('Person', fallbackId), async graph => {
    // Check if any supplied ContactIdentity is already verified against an existing Person
    let targetPerson = null;
    for (const identRef of identityRefs) {
      await graph.read(identRef);
      const linkedPeople = await graph.follow(identRef, 'person');
      if (linkedPeople.length > 0) {
        if (targetPerson && targetPerson.ref.id !== linkedPeople[0].ref.id) {
          throw new Error(
            `跨平台身份冲突：提供的账号分别指向不同自然人 (${targetPerson.ref.id} vs ${linkedPeople[0].ref.id})，拒绝自动合并`,
          );
        }
        targetPerson = linkedPeople[0];
      }
    }

    if (!targetPerson) {
      const [byId] = await graph.queryAll({ type: 'Person', where: { id: fallbackId } });
      if (byId) targetPerson = byId;
      else {
        const [byDedupe] = await graph.queryAll({ type: 'Person', where: { dedupeKey } });
        if (byDedupe) targetPerson = byDedupe;
      }
    }

    const personRef = targetPerson ? targetPerson.ref : ref('Person', fallbackId);
    const mergedAliases = targetPerson
      ? [...new Set([...(targetPerson.properties.aliases ?? []), ...(aliases ?? [])])]
      : aliases;

    if (!targetPerson) {
      await graph.create(
        personRef,
        withCreateTimestamps(
          {
            id: personRef.id,
            name: cleanName,
            dedupeKey: isSelf ? 'self-owner' : dedupeKey,
            isSelf: Boolean(isSelf),
            aliases: mergedAliases,
            summary,
            accessScope,
          },
          context,
        ),
      );
    } else {
      await graph.edit(
        personRef,
        targetPerson.revision,
        withUpdatedAt(
          {
            name: cleanName,
            aliases: mergedAliases,
            summary: summary ?? targetPerson.properties.summary,
            accessScope: accessScope ?? targetPerson.properties.accessScope,
          },
          context,
        ),
      );
    }

    const ts = nowIso(context);
    for (const identRef of identityRefs) {
      const identObj = await graph.read(identRef);
      if (identObj.properties.resolutionStatus !== 'verified') {
        await graph.edit(
          identRef,
          identObj.revision,
          withUpdatedAt({ resolutionStatus: 'verified' }, context),
        );
      }
      await ensureLink(graph, 'PersonHasIdentity', 'identities', personRef, identRef, {
        verifiedAt: ts,
        matchBasis,
      });
    }

    return personRef;
  });
}

function establishRelationshipImpl(
  {
    subject,
    counterparty,
    relationshipType,
    contextScope,
    status = 'active',
    basisKind,
    effectiveFrom,
    effectiveTo,
    notes,
    accessScope = 'PRIVATE',
    evidenceRefs = [],
  },
  context,
) {
  const cleanContext = String(contextScope ?? '').trim();
  if (!cleanContext) throw new Error('Relationship 必须指定明确的 contextScope 语境');
  const dedupeKey = slugKey(`${subject.id}-${counterparty.id}-${relationshipType}-${cleanContext}`, 'rel');
  const relId = makeId('rel-', dedupeKey);
  const relRef = ref('Relationship', relId);

  return context.edit(relRef, async graph => {
    const subjObj = await graph.read(subject);
    const counterObj = await graph.read(counterparty);
    const title = `${subjObj.properties.name} ↔ ${counterObj.properties.name} [${relationshipType}@${cleanContext}]`.slice(0, 240);

    const [prior] = await graph.queryAll({ type: 'Relationship', where: { id: relId } });
    if (!prior) {
      await graph.create(
        relRef,
        withCreateTimestamps(
          {
            id: relId,
            title,
            dedupeKey,
            relationshipType,
            contextScope: cleanContext,
            status,
            basisKind,
            effectiveFrom,
            effectiveTo,
            notes,
            accessScope,
          },
          context,
        ),
      );
    } else {
      await graph.edit(
        relRef,
        prior.revision,
        withUpdatedAt(
          {
            title,
            status,
            basisKind,
            effectiveFrom: effectiveFrom ?? prior.properties.effectiveFrom,
            effectiveTo: effectiveTo ?? prior.properties.effectiveTo,
            notes: notes ?? prior.properties.notes,
            accessScope: accessScope ?? prior.properties.accessScope,
          },
          context,
        ),
      );
    }

    await ensureSingleTargetLink(graph, 'RelationshipSubject', 'subject', relRef, subject);
    await ensureSingleTargetLink(graph, 'RelationshipCounterparty', 'counterparty', relRef, counterparty);
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'RelationshipSupportedByEvidence', 'evidence', relRef, evRef, {
        supportRole: 'relationship_basis',
      });
    }
    return relRef;
  });
}

function statePreferenceImpl(
  {
    holder,
    polarity,
    subjectKind,
    subjectKey,
    applicableContext,
    statement,
    accessScope = 'PRIVATE',
    evidenceRefs = [],
  },
  context,
) {
  const normKey = slugKey(subjectKey, 'prefkey');
  const normCtx = slugKey(applicableContext, 'ctx');
  const dedupeKey = slugKey(`${holder.id}-${subjectKind}-${normKey}-${polarity}-${normCtx}`, 'pref');
  const prefId = makeId('pref-', dedupeKey);
  const prefRef = ref('Preference', prefId);

  return context.edit(prefRef, async graph => {
    await graph.read(holder);
    // Supersede conflicting active preferences on same (holder, subjectKind, subjectKey)
    const existingPrefs = await graph.follow(holder, 'preferences');
    for (const old of existingPrefs) {
      if (
        old.ref.id !== prefId &&
        old.properties.subjectKind === subjectKind &&
        slugKey(old.properties.subjectKey, 'prefkey') === normKey &&
        old.properties.status === 'active' &&
        old.properties.polarity !== polarity
      ) {
        await graph.edit(old.ref, old.revision, withUpdatedAt({ status: 'superseded' }, context));
      }
    }

    const title = `[${polarity}] ${subjectKind}:${subjectKey}`.slice(0, 240);
    const [prior] = await graph.queryAll({ type: 'Preference', where: { id: prefId } });
    if (!prior) {
      await graph.create(
        prefRef,
        withCreateTimestamps(
          {
            id: prefId,
            title,
            dedupeKey,
            polarity,
            subjectKind,
            subjectKey,
            applicableContext,
            statement,
            basisKind: 'stated',
            status: 'active',
            accessScope,
          },
          context,
        ),
      );
    } else {
      await graph.edit(
        prefRef,
        prior.revision,
        withUpdatedAt(
          {
            title,
            applicableContext,
            statement,
            basisKind: 'stated',
            status: 'active',
            accessScope,
          },
          context,
        ),
      );
    }

    await ensureLink(graph, 'PersonHoldsPreference', 'preferences', holder, prefRef);
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'PreferenceSupportedByEvidence', 'evidence', prefRef, evRef, {
        supportRole: 'user_statement',
      });
    }
    return prefRef;
  });
}

function proposeInferredPreferenceImpl(
  {
    holder,
    polarity,
    subjectKind,
    subjectKey,
    applicableContext,
    statement,
    accessScope = 'PRIVATE',
    evidenceRefs = [],
  },
  context,
) {
  if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0) {
    throw new Error('系统推断偏好必须至少关联一条可追溯 Evidence');
  }
  const normKey = slugKey(subjectKey, 'prefkey');
  const normCtx = slugKey(applicableContext, 'ctx');
  const dedupeKey = slugKey(`${holder.id}-${subjectKind}-${normKey}-${polarity}-${normCtx}`, 'pref');
  const prefId = makeId('pref-', dedupeKey);
  const prefRef = ref('Preference', prefId);

  return context.edit(prefRef, async graph => {
    await graph.read(holder);
    const [prior] = await graph.queryAll({ type: 'Preference', where: { id: prefId } });
    if (prior) {
      // Respect user's prior explicit rejection or active statement!
      if (prior.properties.status === 'rejected' || prior.properties.basisKind === 'stated') {
        for (const evRef of evidenceRefs) {
          await ensureLink(graph, 'PreferenceSupportedByEvidence', 'evidence', prefRef, evRef, {
            supportRole: 'additional_observation',
          });
        }
        return prefRef;
      }
      await graph.edit(
        prefRef,
        prior.revision,
        withUpdatedAt({ applicableContext, statement }, context),
      );
    } else {
      const title = `[candidate:${polarity}] ${subjectKind}:${subjectKey}`.slice(0, 240);
      await graph.create(
        prefRef,
        withCreateTimestamps(
          {
            id: prefId,
            title,
            dedupeKey,
            polarity,
            subjectKind,
            subjectKey,
            applicableContext,
            statement,
            basisKind: 'inferred',
            status: 'candidate',
            accessScope,
          },
          context,
        ),
      );
    }

    await ensureLink(graph, 'PersonHoldsPreference', 'preferences', holder, prefRef);
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'PreferenceSupportedByEvidence', 'evidence', prefRef, evRef, {
        supportRole: 'behavioral_inference',
      });
    }
    return prefRef;
  });
}

function reviewCandidatePreferenceImpl(
  { preference, expectedRevision, decision, updatedStatement },
  context,
) {
  return context.edit(preference, async graph => {
    const row = await graph.read(preference);
    const nextStatus =
      decision === 'accept'
        ? 'active'
        : decision === 'reject'
          ? 'rejected'
          : 'superseded';
    const cleanTitle = row.properties.title.replace(/^\[candidate:/, '[');
    await graph.edit(
      preference,
      expectedRevision,
      withUpdatedAt(
        {
          title: nextStatus === 'active' ? cleanTitle : row.properties.title,
          status: nextStatus,
          statement: updatedStatement ?? row.properties.statement,
        },
        context,
      ),
    );
    return preference;
  });
}

async function getPersonContext({ personId }, { objects }) {
  const person = await objects.read(ref('Person', personId));
  const [identities, inboundRels, outboundRels, matterLinks, fromThem, toThem, eventLinks] = await Promise.all([
    objects.follow(person.ref, 'identities'),
    objects.follow(person.ref, 'inboundRelationships'),
    objects.follow(person.ref, 'outboundRelationships'),
    objects.readLinks(person.ref, 'matters'),
    objects.follow(person.ref, 'commitmentsPromisedBy'),
    objects.follow(person.ref, 'commitmentsPromisedTo'),
    objects.readLinks(person.ref, 'events'),
  ]);

  const allRels = [...inboundRels, ...outboundRels];
  const uniqueRels = [...new Map(allRels.map(r => [r.ref.id, r])).values()];
  const matters = matterLinks.map(ml => ({
    ...ml.target.properties,
    linkRole: ml.properties ?? {},
  }));
  const events = eventLinks.map(el => ({
    ...el.target.properties,
    participation: el.properties ?? {},
  }));

  return {
    person: { ...person.properties, revision: person.revision },
    identities: identities.map(i => i.properties),
    relationships: uniqueRels.map(r => r.properties),
    matters,
    commitmentsFromThem: fromThem.map(c => c.properties),
    commitmentsToThem: toThem.map(c => c.properties),
    events,
  };
}

async function listPeopleAndRelationships({ includeCandidates = true } = {}, { objects }) {
  const [people, relationships, preferences] = await Promise.all([
    objects.queryAll({ type: 'Person' }),
    objects.queryAll({ type: 'Relationship' }),
    objects.queryAll({ type: 'Preference' }),
  ]);

  const filteredRels = includeCandidates
    ? relationships
    : relationships.filter(r => r.properties.status === 'active');
  const filteredPrefs = includeCandidates
    ? preferences
    : preferences.filter(p => p.properties.status === 'active');

  return {
    peopleCount: people.length,
    people: people.map(p => ({ ...p.properties, revision: p.revision })),
    relationships: filteredRels.map(r => ({ ...r.properties, revision: r.revision })),
    preferences: filteredPrefs.map(p => ({ ...p.properties, revision: p.revision })),
  };
}

// ===========================================================================
// 2. Module 2 Actions & Queries: Matters & Decisions
// ===========================================================================

function upsertMatterImpl(
  {
    dedupeKey,
    title,
    matterKind,
    purpose,
    personalRole,
    status = 'active',
    externalProjectRef,
    currentSummary,
    blockingSummary,
    dueAt,
    accessScope = 'PRIVATE',
    participants = [],
  },
  context,
) {
  const cleanTitle = assertNotCompanyPrefixed(title);
  const matterId = makeId('matter-', dedupeKey);
  const matterRef = ref('Matter', matterId);
  const isOpen = !['completed', 'archived'].includes(status);

  return context.edit(matterRef, async graph => {
    const [prior] = await graph.queryAll({ type: 'Matter', where: { id: matterId } });
    if (!prior) {
      await graph.create(
        matterRef,
        withCreateTimestamps(
          {
            id: matterId,
            title: cleanTitle,
            dedupeKey,
            matterKind,
            purpose,
            personalRole,
            status,
            isOpen,
            externalProjectRef,
            currentSummary,
            blockingSummary,
            dueAt,
            accessScope,
          },
          context,
        ),
      );
    } else {
      await graph.edit(
        matterRef,
        prior.revision,
        withUpdatedAt(
          {
            title: cleanTitle,
            matterKind,
            purpose,
            personalRole,
            status,
            isOpen,
            externalProjectRef: externalProjectRef ?? prior.properties.externalProjectRef,
            currentSummary: currentSummary ?? prior.properties.currentSummary,
            blockingSummary: blockingSummary ?? prior.properties.blockingSummary,
            dueAt: dueAt ?? prior.properties.dueAt,
            accessScope: accessScope ?? prior.properties.accessScope,
          },
          context,
        ),
      );
    }

    const ts = nowIso(context);
    for (const part of participants) {
      await ensureLink(graph, 'PersonParticipatesInMatter', 'matters', part.person, matterRef, {
        role: part.role,
        responsibility: part.responsibility,
        active: part.active ?? true,
        joinedAt: ts,
      });
    }
    return matterRef;
  });
}

function recordInteractionImpl(
  {
    dedupeKey,
    title,
    channel,
    sessionKey,
    occurredWindow,
    sourceRef,
    participantSummary,
    summary,
    topicTags,
    accessScope = 'PRIVATE',
    participantRefs = [],
    matterRefs = [],
  },
  context,
) {
  const interId = makeId('inter-', dedupeKey);
  const interRef = ref('Interaction', interId);

  return context.edit(interRef, async graph => {
    const [prior] = await graph.queryAll({ type: 'Interaction', where: { id: interId } });
    if (!prior) {
      await graph.create(
        interRef,
        withCreateTimestamps(
          {
            id: interId,
            title,
            dedupeKey,
            channel,
            sessionKey,
            occurredWindow,
            sourceRef,
            participantSummary,
            summary,
            topicTags,
            accessScope,
          },
          context,
        ),
      );
    } else {
      await graph.edit(
        interRef,
        prior.revision,
        withUpdatedAt(
          {
            title,
            occurredWindow,
            sourceRef,
            participantSummary: participantSummary ?? prior.properties.participantSummary,
            summary,
            topicTags: topicTags ?? prior.properties.topicTags,
          },
          context,
        ),
      );
    }

    for (const pRef of participantRefs) {
      await ensureLink(graph, 'InteractionInvolvesPerson', 'participants', interRef, pRef, {
        participationRole: pRef.id === 'person-self' ? 'self' : 'interlocutor',
      });
    }
    for (const mRef of matterRefs) {
      await ensureLink(graph, 'InteractionConcernsMatter', 'matters', interRef, mRef);
    }
    return interRef;
  });
}

function bindInteractionContextImpl(
  { interaction, participantRefs = [], matterRefs = [], evidenceRefs = [] },
  context,
) {
  return context.edit(interaction, async graph => {
    await graph.read(interaction);
    for (const pRef of participantRefs) {
      await ensureLink(graph, 'InteractionInvolvesPerson', 'participants', interaction, pRef, {
        participationRole: pRef.id === 'person-self' ? 'self' : 'interlocutor',
      });
    }
    for (const mRef of matterRefs) {
      await ensureLink(graph, 'InteractionConcernsMatter', 'matters', interaction, mRef);
    }
    for (const evRef of evidenceRefs) {
      await ensureSingleTargetLink(graph, 'EvidenceFromInteraction', 'interaction', evRef, interaction);
    }
    return interaction;
  });
}

function recordDecisionImpl(
  {
    dedupeKey,
    matter,
    title,
    decisionStatement,
    rationale,
    basisKind = 'stated',
    decidedAt,
    accessScope = 'PRIVATE',
    evidenceRefs = [],
    supersedesDecision,
  },
  context,
) {
  if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0) {
    throw new Error('记录已采纳决定（Decision）必须关联至少一条拍板依据 Evidence');
  }
  const decId = makeId('dec-', dedupeKey);
  const decRef = ref('Decision', decId);

  return context.edit(decRef, async graph => {
    await graph.read(matter);
    const ts = decidedAt ?? nowIso(context);
    const [prior] = await graph.queryAll({ type: 'Decision', where: { id: decId } });
    if (!prior) {
      await graph.create(
        decRef,
        withCreateTimestamps(
          {
            id: decId,
            title,
            dedupeKey,
            decisionStatement,
            rationale,
            status: 'adopted',
            basisKind,
            decidedAt: ts,
            accessScope,
          },
          context,
        ),
      );
    } else {
      await graph.edit(
        decRef,
        prior.revision,
        withUpdatedAt(
          {
            title,
            decisionStatement,
            rationale,
            basisKind,
            decidedAt: ts,
          },
          context,
        ),
      );
    }

    await ensureSingleTargetLink(graph, 'DecisionConcernsMatter', 'matter', decRef, matter);
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'DecisionSupportedByEvidence', 'evidence', decRef, evRef, {
        supportRole: 'adoption_basis',
      });
    }
    if (supersedesDecision && supersedesDecision.id !== decId) {
      const oldDec = await graph.read(supersedesDecision);
      if (oldDec.properties.status === 'adopted') {
        await graph.edit(
          supersedesDecision,
          oldDec.revision,
          withUpdatedAt({ status: 'superseded' }, context),
        );
      }
      await ensureSingleTargetLink(graph, 'DecisionSupersedesDecision', 'supersedes', decRef, supersedesDecision);
    }
    return decRef;
  });
}

function retractEvidenceImpl({ evidence, expectedRevision, status, reason }, context) {
  return context.edit(evidence, async graph => {
    const row = await graph.read(evidence);
    await graph.edit(
      evidence,
      expectedRevision,
      withUpdatedAt(
        {
          status,
          excerpt: `${row.properties.excerpt} [${status}: ${reason}]`.slice(0, 8000),
        },
        context,
      ),
    );
    return evidence;
  });
}

async function getActiveMattersPortfolio({ includeClosed = false } = {}, { objects }) {
  const allMatters = await objects.queryAll({ type: 'Matter' });
  const selected = includeClosed ? allMatters : allMatters.filter(m => Boolean(m.properties.isOpen));

  const enriched = await Promise.all(
    selected.map(async m => {
      const [partLinks, decisions, commitments, tasks, events] = await Promise.all([
        objects.readLinks(m.ref, 'participants'),
        objects.follow(m.ref, 'decisions'),
        objects.follow(m.ref, 'commitments'),
        objects.follow(m.ref, 'tasks'),
        objects.follow(m.ref, 'events'),
      ]);

      const participants = partLinks.map(pl => ({
        id: pl.target.ref.id,
        name: pl.target.properties.name,
        ...(pl.properties ?? {}),
      }));

      const waitingOnOthers = await Promise.all(
        commitments
          .filter(c => c.properties.isOpen && c.properties.direction === 'to_self')
          .map(async c => {
            const [promisor] = await objects.follow(c.ref, 'promisedBy');
            return {
              commitmentId: c.ref.id,
              title: c.properties.title,
              deliverable: c.properties.deliverable,
              dueAt: c.properties.dueAt ?? null,
              waitingOnPerson: promisor ? promisor.properties.name : 'unknown',
            };
          }),
      );

      const myOpenCommitments = commitments
        .filter(c => c.properties.isOpen && c.properties.direction === 'by_self')
        .map(c => c.properties);

      return {
        ...m.properties,
        revision: m.revision,
        participants,
        adoptedDecisions: decisions
          .filter(d => d.properties.status === 'adopted')
          .map(d => d.properties),
        openTasks: tasks.filter(t => t.properties.isOpen).map(t => t.properties),
        waitingOnOthers,
        myOpenCommitments,
        upcomingEvents: events
          .filter(ev => !EVENT_TERMINAL.has(ev.properties.status))
          .map(ev => ev.properties),
      };
    }),
  );

  return {
    count: enriched.length,
    matters: enriched,
  };
}

async function inspectEvidenceImpact({ evidenceId }, { objects }) {
  const ev = await objects.read(ref('Evidence', evidenceId));
  const [rels, prefs, decs, comms, events] = await Promise.all([
    objects.follow(ev.ref, 'supportedRelationships'),
    objects.follow(ev.ref, 'supportedPreferences'),
    objects.follow(ev.ref, 'supportedDecisions'),
    objects.follow(ev.ref, 'supportedCommitments'),
    objects.follow(ev.ref, 'supportedEvents'),
  ]);
  return {
    evidence: { ...ev.properties, revision: ev.revision },
    supportedRelationships: rels.map(r => r.properties),
    supportedPreferences: prefs.map(p => p.properties),
    supportedDecisions: decs.map(d => d.properties),
    supportedCommitments: comms.map(c => c.properties),
    supportedEvents: events.map(e => e.properties),
  };
}

// ===========================================================================
// 3. Module 3 Actions & Queries: Commitments & Activities
// ===========================================================================

function makeCommitmentImpl(
  {
    dedupeKey,
    promisedBy,
    promisedTo,
    title,
    deliverable,
    fulfillmentCriteria,
    status = 'active',
    basisKind = 'observed',
    dueAt,
    accessScope = 'PRIVATE',
    matter,
    evidenceRefs = [],
  },
  context,
) {
  if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0) {
    throw new Error('建立承诺（MakeCommitment）必须关联至少一条成立依据 Evidence');
  }
  const cleanTitle = assertNotCompanyPrefixed(title);
  const commId = makeId('comm-', dedupeKey);
  const commRef = ref('Commitment', commId);

  return context.edit(commRef, async graph => {
    const promisor = await graph.read(promisedBy);
    const promisee = await graph.read(promisedTo);
    const direction = promisor.properties.isSelf
      ? 'by_self'
      : promisee.properties.isSelf
        ? 'to_self'
        : 'third_party';
    const ts = nowIso(context);

    const [prior] = await graph.queryAll({ type: 'Commitment', where: { id: commId } });
    if (!prior) {
      await graph.create(
        commRef,
        withCreateTimestamps(
          {
            id: commId,
            title: cleanTitle,
            dedupeKey,
            direction,
            deliverable,
            fulfillmentCriteria,
            status,
            isOpen: !COMMITMENT_TERMINAL.has(status),
            basisKind,
            dueAt,
            confirmedAt: status === 'active' ? ts : undefined,
            accessScope,
          },
          context,
        ),
      );
    } else {
      await graph.edit(
        commRef,
        prior.revision,
        withUpdatedAt(
          {
            title: cleanTitle,
            deliverable,
            fulfillmentCriteria,
            dueAt: dueAt ?? prior.properties.dueAt,
            accessScope: accessScope ?? prior.properties.accessScope,
          },
          context,
        ),
      );
    }

    await ensureSingleTargetLink(graph, 'CommitmentPromisedBy', 'promisedBy', commRef, promisedBy);
    await ensureSingleTargetLink(graph, 'CommitmentPromisedTo', 'promisedTo', commRef, promisedTo);
    if (matter) {
      await ensureSingleTargetLink(graph, 'CommitmentConcernsMatter', 'matter', commRef, matter);
    }
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'CommitmentSupportedByEvidence', 'evidence', commRef, evRef, {
        supportRole: 'establishment',
      });
    }
    return commRef;
  });
}

function activateCommitmentImpl({ commitment, expectedRevision, dueAt, evidenceRefs = [] }, context) {
  return context.edit(commitment, async graph => {
    const row = await graph.read(commitment);
    const ts = nowIso(context);
    await graph.edit(
      commitment,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'active',
          isOpen: true,
          confirmedAt: ts,
          dueAt: dueAt ?? row.properties.dueAt,
        },
        context,
      ),
    );
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'CommitmentSupportedByEvidence', 'evidence', commitment, evRef, {
        supportRole: 'confirmation',
      });
    }
    return commitment;
  });
}

function fulfillCommitmentImpl(
  { commitment, expectedRevision, fulfillmentSummary, fulfilledAt, evidenceRefs = [] },
  context,
) {
  if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0) {
    throw new Error('履行承诺（FulfillCommitment）必须提供实际履约证据 Evidence，不能仅凭任务完成口头结案');
  }
  return context.edit(commitment, async graph => {
    await graph.read(commitment);
    const ts = fulfilledAt ?? nowIso(context);
    await graph.edit(
      commitment,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'fulfilled',
          isOpen: false,
          fulfilledAt: ts,
          fulfillmentSummary,
        },
        context,
      ),
    );
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'CommitmentSupportedByEvidence', 'evidence', commitment, evRef, {
        supportRole: 'fulfillment',
      });
    }
    return commitment;
  });
}

function cancelCommitmentImpl(
  { commitment, expectedRevision, terminalStatus, reason, evidenceRefs = [] },
  context,
) {
  return context.edit(commitment, async graph => {
    await graph.read(commitment);
    await graph.edit(
      commitment,
      expectedRevision,
      withUpdatedAt(
        {
          status: terminalStatus,
          isOpen: false,
          fulfillmentSummary: reason,
        },
        context,
      ),
    );
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'CommitmentSupportedByEvidence', 'evidence', commitment, evRef, {
        supportRole: terminalStatus,
      });
    }
    return commitment;
  });
}

function createTaskImpl(
  {
    dedupeKey,
    title,
    description,
    status = 'todo',
    priority = 'normal',
    dueAt,
    sourceChannel = 'manual',
    accessScope = 'PRIVATE',
    matter,
    preparedEvent,
    supportedCommitments = [],
  },
  context,
) {
  const cleanTitle = assertNotCompanyPrefixed(title);
  const taskId = makeId('task-', dedupeKey);
  const taskRef = ref('Task', taskId);

  return context.edit(taskRef, async graph => {
    const [prior] = await graph.queryAll({ type: 'Task', where: { id: taskId } });
    if (prior && TASK_TERMINAL.has(prior.properties.status)) {
      return taskRef;
    }
    if (!prior) {
      await graph.create(
        taskRef,
        withCreateTimestamps(
          {
            id: taskId,
            title: cleanTitle,
            dedupeKey,
            description,
            status,
            isOpen: !TASK_TERMINAL.has(status),
            priority,
            dueAt,
            sourceChannel,
            accessScope,
          },
          context,
        ),
      );
    } else {
      await graph.edit(
        taskRef,
        prior.revision,
        withUpdatedAt(
          {
            title: cleanTitle,
            description: description ?? prior.properties.description,
            priority: priority ?? prior.properties.priority,
            dueAt: dueAt ?? prior.properties.dueAt,
            accessScope: accessScope ?? prior.properties.accessScope,
          },
          context,
        ),
      );
    }

    if (matter) {
      await ensureSingleTargetLink(graph, 'TaskForMatter', 'matter', taskRef, matter);
    }
    if (preparedEvent) {
      await ensureSingleTargetLink(graph, 'TaskPreparesEvent', 'preparedEvent', taskRef, preparedEvent);
    }
    for (const item of supportedCommitments) {
      await ensureLink(graph, 'TaskSupportsCommitment', 'supportedCommitments', taskRef, item.commitment, {
        contributionNote: item.contributionNote,
      });
    }
    return taskRef;
  });
}

function startTaskImpl({ task, expectedRevision }, context) {
  return context.edit(task, async graph => {
    await graph.read(task);
    await graph.edit(
      task,
      expectedRevision,
      withUpdatedAt({ status: 'in_progress', isOpen: true }, context),
    );
    return task;
  });
}

function completeTaskImpl({ task, expectedRevision, completionNotes }, context) {
  return context.edit(task, async graph => {
    const row = await graph.read(task);
    const ts = nowIso(context);
    const nextDesc = completionNotes
      ? `${row.properties.description ? row.properties.description + '\n' : ''}[完成备注] ${completionNotes}`
      : row.properties.description;
    // Deliberately does NOT auto-fulfill any linked Commitment!
    await graph.edit(
      task,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'done',
          isOpen: false,
          completedAt: ts,
          description: nextDesc,
        },
        context,
      ),
    );
    return task;
  });
}

function dropTaskImpl({ task, expectedRevision, reason }, context) {
  return context.edit(task, async graph => {
    const row = await graph.read(task);
    const nextDesc = reason
      ? `${row.properties.description ? row.properties.description + '\n' : ''}[已放弃] ${reason}`
      : row.properties.description;
    await graph.edit(
      task,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'dropped',
          isOpen: false,
          description: nextDesc,
        },
        context,
      ),
    );
    return task;
  });
}

function scheduleEventImpl(
  {
    dedupeKey,
    title,
    eventKind,
    window,
    venue,
    locationText,
    status = 'confirmed',
    timeStatus,
    locationStatus,
    calendarSyncState = 'pending',
    calendarProvider,
    externalCalendarEventId,
    sourceChannel = 'manual',
    notes,
    accessScope = 'PRIVATE',
    matter,
    allocatedTask,
    participants = [],
    evidenceRefs = [],
  },
  context,
) {
  const cleanTitle = assertNotCompanyPrefixed(title);
  if (Date.parse(window.endAt) <= Date.parse(window.startAt)) {
    throw new Error('Event.window 结束时间必须晚于开始时间');
  }
  const evId = makeId('evt-', dedupeKey);
  const evRef = ref('Event', evId);
  const resolvedTimeStatus = timeStatus ?? (status === 'confirmed' ? 'confirmed' : 'tentative');
  const resolvedLocStatus =
    locationStatus ?? (venue?.placeName || locationText ? 'confirmed' : 'tbd');

  return context.edit(evRef, async graph => {
    const [prior] = await graph.queryAll({ type: 'Event', where: { id: evId } });
    if (prior && EVENT_TERMINAL.has(prior.properties.status)) {
      return evRef;
    }
    if (!prior) {
      await graph.create(
        evRef,
        withCreateTimestamps(
          {
            id: evId,
            title: cleanTitle,
            dedupeKey,
            eventKind,
            window: {
              startAt: window.startAt,
              endAt: window.endAt,
              timezone: window.timezone || 'Asia/Shanghai',
              ...(window.allDay !== undefined ? { allDay: Boolean(window.allDay) } : {}),
            },
            venue,
            locationText: locationText ?? venue?.placeName,
            status,
            timeStatus: resolvedTimeStatus,
            locationStatus: resolvedLocStatus,
            calendarSyncState,
            calendarProvider,
            externalCalendarEventId,
            rescheduleCount: 0,
            sourceChannel,
            notes,
            accessScope,
          },
          context,
        ),
      );
    } else {
      const windowChanged =
        prior.properties.window?.startAt !== window.startAt ||
        prior.properties.window?.endAt !== window.endAt;
      const nextSyncState =
        windowChanged && prior.properties.calendarSyncState === 'synced'
          ? 'pending'
          : (calendarSyncState ?? prior.properties.calendarSyncState);
      await graph.edit(
        evRef,
        prior.revision,
        withUpdatedAt(
          {
            title: cleanTitle,
            eventKind,
            window: {
              startAt: window.startAt,
              endAt: window.endAt,
              timezone: window.timezone || prior.properties.window?.timezone || 'Asia/Shanghai',
              ...(window.allDay !== undefined ? { allDay: Boolean(window.allDay) } : {}),
            },
            venue: venue ?? prior.properties.venue,
            locationText: locationText ?? venue?.placeName ?? prior.properties.locationText,
            timeStatus: timeStatus ?? prior.properties.timeStatus,
            locationStatus: locationStatus ?? prior.properties.locationStatus,
            calendarSyncState: nextSyncState,
            calendarProvider: calendarProvider ?? prior.properties.calendarProvider,
            externalCalendarEventId: externalCalendarEventId ?? prior.properties.externalCalendarEventId,
            rescheduleCount:
              (prior.properties.rescheduleCount ?? 0) + (windowChanged ? 1 : 0),
            notes: notes ?? prior.properties.notes,
            accessScope: accessScope ?? prior.properties.accessScope,
          },
          context,
        ),
      );
    }

    if (matter) {
      await ensureSingleTargetLink(graph, 'EventConcernsMatter', 'matter', evRef, matter);
    }
    if (allocatedTask) {
      await ensureSingleTargetLink(graph, 'EventAllocatesTaskTime', 'allocatedTask', evRef, allocatedTask);
    }
    for (const part of participants) {
      await ensureLink(graph, 'EventInvolvesPerson', 'participants', evRef, part.person, {
        attendanceStatus: part.attendanceStatus ?? 'confirmed',
        role: part.role ?? 'participant',
      });
    }
    for (const eRef of evidenceRefs) {
      await ensureLink(graph, 'EventSupportedByEvidence', 'evidence', evRef, eRef, {
        supportRole: status === 'confirmed' ? 'confirmation' : 'proposal',
      });
    }
    return evRef;
  });
}

function confirmEventImpl(
  { event, expectedRevision, venue, locationText, locationStatus, notes, evidenceRefs = [] },
  context,
) {
  return context.edit(event, async graph => {
    const row = await graph.read(event);
    const nextVenue = venue ?? row.properties.venue;
    const nextLocText = locationText ?? venue?.placeName ?? row.properties.locationText;
    const nextLocStatus =
      locationStatus ?? (nextVenue?.placeName || nextLocText ? 'confirmed' : row.properties.locationStatus);
    await graph.edit(
      event,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'confirmed',
          timeStatus: 'confirmed',
          venue: nextVenue,
          locationText: nextLocText,
          locationStatus: nextLocStatus,
          notes: notes ?? row.properties.notes,
        },
        context,
      ),
    );
    for (const eRef of evidenceRefs) {
      await ensureLink(graph, 'EventSupportedByEvidence', 'evidence', event, eRef, {
        supportRole: 'confirmation',
      });
    }
    return event;
  });
}

function rescheduleEventImpl(
  {
    event,
    expectedRevision,
    window,
    timeStatus = 'confirmed',
    venue,
    locationText,
    locationStatus,
    reason,
    evidenceRefs = [],
  },
  context,
) {
  if (Date.parse(window.endAt) <= Date.parse(window.startAt)) {
    throw new Error('RescheduleEvent 新时间窗口结束时间必须晚于开始时间');
  }
  return context.edit(event, async graph => {
    const row = await graph.read(event);
    if (EVENT_TERMINAL.has(row.properties.status)) {
      throw new Error(`活动 ${event.id} 已处于终态 (${row.properties.status})，不可改期`);
    }
    const nextNotes = reason
      ? `${row.properties.notes ? row.properties.notes + ' | ' : ''}改期原因：${reason}`
      : row.properties.notes;
    const nextSyncState =
      row.properties.calendarSyncState === 'synced' ? 'pending' : row.properties.calendarSyncState;

    await graph.edit(
      event,
      expectedRevision,
      withUpdatedAt(
        {
          window: {
            startAt: window.startAt,
            endAt: window.endAt,
            timezone: window.timezone || row.properties.window?.timezone || 'Asia/Shanghai',
            ...(window.allDay !== undefined ? { allDay: Boolean(window.allDay) } : {}),
          },
          timeStatus,
          venue: venue ?? row.properties.venue,
          locationText: locationText ?? venue?.placeName ?? row.properties.locationText,
          locationStatus: locationStatus ?? row.properties.locationStatus,
          calendarSyncState: nextSyncState,
          rescheduleCount: (row.properties.rescheduleCount ?? 0) + 1,
          notes: nextNotes,
        },
        context,
      ),
    );
    for (const eRef of evidenceRefs) {
      await ensureLink(graph, 'EventSupportedByEvidence', 'evidence', event, eRef, {
        supportRole: 'reschedule',
      });
    }
    return event;
  });
}

function cancelEventImpl(
  { event, expectedRevision, reason, dropPreparationTasks = true, evidenceRefs = [] },
  context,
) {
  return context.edit(event, async graph => {
    const row = await graph.read(event);
    const nextNotes = `${row.properties.notes ? row.properties.notes + ' | ' : ''}已取消：${reason}`;
    await graph.edit(
      event,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'cancelled',
          calendarSyncState: row.properties.externalCalendarEventId ? 'pending' : 'cancelled',
          notes: nextNotes,
        },
        context,
      ),
    );

    // STRICT BLAST-RADIUS ISOLATION:
    // Only drop open preparation tasks explicitly attached via TaskPreparesEvent!
    // Never touch unrelated Tasks or Commitments from the same conversation/Interaction!
    if (dropPreparationTasks) {
      const prepTasks = await graph.follow(event, 'preparationTasks');
      for (const prep of prepTasks) {
        if (!TASK_TERMINAL.has(prep.properties.status)) {
          await graph.edit(
            prep.ref,
            prep.revision,
            withUpdatedAt(
              {
                status: 'dropped',
                isOpen: false,
                description: `${prep.properties.description ? prep.properties.description + '\n' : ''}[因关联活动 ${row.properties.title} 取消而自动终止] ${reason}`,
              },
              context,
            ),
          );
        }
      }
    }

    for (const eRef of evidenceRefs) {
      await ensureLink(graph, 'EventSupportedByEvidence', 'evidence', event, eRef, {
        supportRole: 'cancellation',
      });
    }
    return event;
  });
}

function completeEventImpl({ event, expectedRevision, notes }, context) {
  return context.edit(event, async graph => {
    const row = await graph.read(event);
    await graph.edit(
      event,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'completed',
          notes: notes ?? row.properties.notes,
        },
        context,
      ),
    );
    return event;
  });
}

function markEventExternalSyncedImpl(
  { event, expectedRevision, calendarProvider, externalCalendarEventId, calendarSyncState },
  context,
) {
  return context.edit(event, async graph => {
    const row = await graph.read(event);
    await graph.edit(
      event,
      expectedRevision,
      withUpdatedAt(
        {
          calendarProvider: calendarProvider ?? row.properties.calendarProvider,
          externalCalendarEventId: externalCalendarEventId ?? row.properties.externalCalendarEventId,
          calendarSyncState,
        },
        context,
      ),
    );
    return event;
  });
}

// ===========================================================================
// 4. Supporting External Sync & Governance Actions (Foundry Outbox Effects)
// ===========================================================================

function requestSelfSyncImpl(
  {
    syncRecordId,
    title,
    connector,
    operation,
    targetSummary,
    payloadJson,
    rationale,
    accessScope = 'PRIVATE',
    event,
    task,
  },
  context,
) {
  const cleanTitle = assertNotCompanyPrefixed(title);
  const parsedPayload = parseAndValidateExternalPayload(
    connector,
    operation,
    payloadJson,
    'tier1_auto',
    accessScope,
  );
  const recId = makeId('psync-', syncRecordId);
  const recRef = ref('ExternalSyncRecord', recId);
  const effectHandler = resolveEffectHandlerName(connector);

  return context.edit(recRef, async graph => {
    if (event) await graph.read(event);
    if (task) await graph.read(task);
    const [prior] = await graph.queryAll({ type: 'ExternalSyncRecord', where: { id: recId } });
    if (prior) return recRef;

    await graph.create(
      recRef,
      withCreateTimestamps(
        {
          id: recId,
          title: cleanTitle,
          dedupeKey: syncRecordId,
          connector,
          operation,
          governanceTier: 'tier1_auto',
          status: 'queued',
          targetSummary: String(targetSummary).trim(),
          payloadJson: JSON.stringify(parsedPayload),
          rationale,
          requestedBy: actorId(context),
          accessScope,
        },
        context,
      ),
    );

    if (event) {
      await ensureLink(graph, 'EventHasExternalSync', 'externalSyncRecords', event, recRef);
    }
    if (task) {
      await ensureLink(graph, 'TaskHasExternalSync', 'externalSyncRecords', task, recRef);
    }

    if (typeof context.deferEffect === 'function' && !context.scenarioEvaluation) {
      context.deferEffect({
        name: `psync_${recId}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64),
        handler: effectHandler,
        payload: {
          syncRecordId: recId,
          connector,
          operation,
          governanceTier: 'tier1_auto',
          args: parsedPayload,
          callback: buildPersonalCallbackMeta(recId),
        },
      });
    }
    return recRef;
  });
}

function stageExternalSyncImpl(
  {
    syncRecordId,
    title,
    connector,
    operation,
    targetSummary,
    payloadJson,
    rationale,
    accessScope = 'PRIVATE',
    event,
    task,
  },
  context,
) {
  const cleanTitle = assertNotCompanyPrefixed(title);
  const parsedPayload = parseAndValidateExternalPayload(
    connector,
    operation,
    payloadJson,
    'tier2_hitl',
    accessScope,
  );
  const recId = makeId('psync-', syncRecordId);
  const recRef = ref('ExternalSyncRecord', recId);

  return context.edit(recRef, async graph => {
    if (event) await graph.read(event);
    if (task) await graph.read(task);
    const [prior] = await graph.queryAll({ type: 'ExternalSyncRecord', where: { id: recId } });
    if (prior) return recRef;

    await graph.create(
      recRef,
      withCreateTimestamps(
        {
          id: recId,
          title: cleanTitle,
          dedupeKey: syncRecordId,
          connector,
          operation,
          governanceTier: 'tier2_hitl',
          status: 'pending_approval',
          targetSummary: String(targetSummary).trim(),
          payloadJson: JSON.stringify(parsedPayload),
          rationale,
          requestedBy: actorId(context),
          accessScope,
        },
        context,
      ),
    );

    if (event) {
      await ensureLink(graph, 'EventHasExternalSync', 'externalSyncRecords', event, recRef);
    }
    if (task) {
      await ensureLink(graph, 'TaskHasExternalSync', 'externalSyncRecords', task, recRef);
    }
    return recRef;
  });
}

function approveExternalSyncImpl({ syncRecord, expectedRevision, reviewNotes }, context) {
  return context.edit(syncRecord, async graph => {
    const row = await graph.read(syncRecord);
    if (row.properties.status !== 'pending_approval') {
      throw new Error('仅 pending_approval 状态的外部动作单可审批通过');
    }
    const ts = nowIso(context);
    await graph.edit(
      syncRecord,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'approved',
          reviewedBy: actorId(context),
          reviewedAt: ts,
          reviewNotes: reviewNotes ?? `Approved by ${actorId(context)}`,
        },
        context,
      ),
    );
    return syncRecord;
  });
}

function rejectExternalSyncImpl({ syncRecord, expectedRevision, reviewNotes }, context) {
  return context.edit(syncRecord, async graph => {
    const row = await graph.read(syncRecord);
    if (row.properties.status !== 'pending_approval' && row.properties.status !== 'draft') {
      throw new Error('仅 pending_approval 或 draft 状态的外部动作单可驳回');
    }
    const ts = nowIso(context);
    await graph.edit(
      syncRecord,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'rejected',
          reviewedBy: actorId(context),
          reviewedAt: ts,
          reviewNotes: reviewNotes ?? `Rejected by ${actorId(context)}`,
        },
        context,
      ),
    );
    return syncRecord;
  });
}

function executeApprovedExternalSyncImpl({ syncRecord, expectedRevision }, context) {
  return context.edit(syncRecord, async graph => {
    const row = await graph.read(syncRecord);
    if (row.properties.status !== 'approved') {
      throw new Error('外部动作单尚未获批准（须为 approved 状态）');
    }
    const parsedPayload = JSON.parse(row.properties.payloadJson);
    const effectHandler = resolveEffectHandlerName(row.properties.connector);

    await graph.edit(syncRecord, expectedRevision, withUpdatedAt({ status: 'queued' }, context));

    if (typeof context.deferEffect === 'function' && !context.scenarioEvaluation) {
      context.deferEffect({
        name: `psync_${row.ref.id}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64),
        handler: effectHandler,
        payload: {
          syncRecordId: row.ref.id,
          connector: row.properties.connector,
          operation: row.properties.operation,
          governanceTier: row.properties.governanceTier,
          args: parsedPayload,
          callback: buildPersonalCallbackMeta(row.ref.id),
        },
      });
    }
    return syncRecord;
  });
}

function recordExternalSyncReceiptImpl(
  { syncRecord, expectedRevision, outcome, externalResourceId, externalUrl, errorMessage },
  context,
) {
  return context.edit(syncRecord, async graph => {
    const row = await graph.read(syncRecord);
    if (row.properties.status !== 'queued') return syncRecord;
    const ts = nowIso(context);
    await graph.edit(
      syncRecord,
      expectedRevision,
      withUpdatedAt(
        {
          status: outcome,
          dispatchedAt: ts,
          externalResourceId,
          externalUrl,
          errorMessage,
        },
        context,
      ),
    );

    const [linkedEvent] = await graph.follow(syncRecord, 'event');
    if (linkedEvent && outcome === 'dispatched') {
      const op = row.properties.operation;
      const provider = row.properties.connector === 'gws_calendar' ? 'google_primary' : 'feishu_primary';
      if ((op === 'calendar_create' || op === 'calendar_invite' || op === 'calendar_update') && externalResourceId) {
        await graph.edit(
          linkedEvent.ref,
          linkedEvent.revision,
          withUpdatedAt(
            {
              calendarProvider: provider,
              externalCalendarEventId: externalResourceId,
              calendarSyncState: 'synced',
            },
            context,
          ),
        );
      } else if (op === 'calendar_delete') {
        await graph.edit(
          linkedEvent.ref,
          linkedEvent.revision,
          withUpdatedAt(
            {
              calendarSyncState: 'cancelled',
              ...(EVENT_TERMINAL.has(linkedEvent.properties.status) ? {} : { status: 'cancelled' }),
            },
            context,
          ),
        );
      }
    }

    const [linkedTask] = await graph.follow(syncRecord, 'task');
    if (linkedTask && outcome === 'dispatched') {
      const op = row.properties.operation;
      if (op === 'task_create' && externalResourceId) {
        await graph.edit(
          linkedTask.ref,
          linkedTask.revision,
          withUpdatedAt({ externalTaskId: externalResourceId }, context),
        );
      } else if (op === 'task_complete' && !TASK_TERMINAL.has(linkedTask.properties.status)) {
        await graph.edit(
          linkedTask.ref,
          linkedTask.revision,
          withUpdatedAt({ status: 'done', isOpen: false, completedAt: ts }, context),
        );
      }
    }
    return syncRecord;
  });
}

// ===========================================================================
// 5. Module 3 Domain Queries (Conflict Check, Active Recall, Impact & Briefing)
// ===========================================================================

async function checkScheduleConflicts({ startAt, endAt, excludeEventId }, { objects }) {
  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new Error('无效的时间窗口');
  }
  const allEvents = await objects.queryAll({ type: 'Event' });
  const conflicts = allEvents
    .filter(ev => {
      if (excludeEventId && ev.ref.id === excludeEventId) return false;
      if (ev.properties.status === 'cancelled') return false;
      const w = ev.properties.window;
      if (!w?.startAt || !w?.endAt) return false;
      const evStart = Date.parse(w.startAt);
      const evEnd = Date.parse(w.endAt);
      return evStart < endMs && evEnd > startMs;
    })
    .map(ev => ({
      id: ev.ref.id,
      title: ev.properties.title,
      status: ev.properties.status,
      timeStatus: ev.properties.timeStatus,
      window: ev.properties.window,
      accessScope: ev.properties.accessScope,
    }));

  return {
    hasConflict: conflicts.length > 0,
    conflicts,
  };
}

async function matchActiveEventsAndCommitments({ personId, matterId } = {}, { objects }) {
  let events = (await objects.queryAll({ type: 'Event' })).filter(
    ev => !EVENT_TERMINAL.has(ev.properties.status),
  );
  let commitments = (await objects.queryAll({ type: 'Commitment' })).filter(c =>
    Boolean(c.properties.isOpen),
  );

  if (personId) {
    const personRef = ref('Person', personId);
    const [personEvents, promisedByThem, promisedToThem] = await Promise.all([
      objects.follow(personRef, 'events'),
      objects.follow(personRef, 'commitmentsPromisedBy'),
      objects.follow(personRef, 'commitmentsPromisedTo'),
    ]);
    const evIds = new Set(personEvents.map(e => e.ref.id));
    const commIds = new Set([...promisedByThem, ...promisedToThem].map(c => c.ref.id));
    events = events.filter(e => evIds.has(e.ref.id));
    commitments = commitments.filter(c => commIds.has(c.ref.id));
  }

  if (matterId) {
    const matterRef = ref('Matter', matterId);
    const [matterEvents, matterComms] = await Promise.all([
      objects.follow(matterRef, 'events'),
      objects.follow(matterRef, 'commitments'),
    ]);
    const evIds = new Set(matterEvents.map(e => e.ref.id));
    const commIds = new Set(matterComms.map(c => c.ref.id));
    events = events.filter(e => evIds.has(e.ref.id));
    commitments = commitments.filter(c => commIds.has(c.ref.id));
  }

  return {
    activeEvents: events.map(e => ({ ...e.properties, revision: e.revision, ref: e.ref })),
    activeCommitments: commitments.map(c => ({ ...c.properties, revision: c.revision, ref: c.ref })),
  };
}

async function analyzeEventContextAndImpact({ eventId }, { objects }) {
  const ev = await objects.read(ref('Event', eventId));
  const [participants, matters, prepTasks, evEvidence] = await Promise.all([
    objects.follow(ev.ref, 'participants'),
    objects.follow(ev.ref, 'matter'),
    objects.follow(ev.ref, 'preparationTasks'),
    objects.follow(ev.ref, 'evidence'),
  ]);

  const participantsWithRelationships = await Promise.all(
    participants.map(async p => {
      const rels = await objects.follow(p.ref, 'inboundRelationships');
      return {
        personId: p.ref.id,
        name: p.properties.name,
        isSelf: p.properties.isSelf,
        relationships: rels.map(r => ({
          relationshipType: r.properties.relationshipType,
          contextScope: r.properties.contextScope,
          status: r.properties.status,
        })),
      };
    }),
  );

  const matter = matters[0] ? matters[0].properties : null;
  // Find independent commitments originating from the same Interaction(s) that are NOT tied to this Event
  const interactionIds = new Set();
  for (const eRow of evEvidence) {
    const inters = await objects.follow(eRow.ref, 'interaction');
    for (const it of inters) interactionIds.add(it.ref.id);
  }
  const independentCommitmentsPreserved = [];
  for (const interId of interactionIds) {
    const interEvidences = await objects.follow(ref('Interaction', interId), 'extractedEvidence');
    for (const ie of interEvidences) {
      const comms = await objects.follow(ie.ref, 'supportedCommitments');
      for (const c of comms) {
        if (!independentCommitmentsPreserved.some(x => x.id === c.ref.id)) {
          independentCommitmentsPreserved.push(c.properties);
        }
      }
    }
  }

  let inferredNature = ev.properties.accessScope === 'WORK' ? 'work_business' : 'personal_social';
  if (matter && ['client_engagement', 'product_initiative', 'engineering_workstream'].includes(matter.matterKind)) {
    inferredNature = `business_matter:${matter.matterKind}`;
  } else if (ev.properties.accessScope === 'PRIVATE') {
    inferredNature = 'private_personal';
  }

  return {
    event: { ...ev.properties, revision: ev.revision },
    participantsWithRelationships,
    inferredNature,
    matter,
    preparationTasksAffected: prepTasks.map(t => ({ ...t.properties, revision: t.revision })),
    independentCommitmentsPreserved,
  };
}

async function listOpenCommitmentsLedger({ direction, asOfTime, includeClosed = false } = {}, { objects }) {
  const refMs = Date.parse(asOfTime ?? new Date().toISOString());
  const all = await objects.queryAll({ type: 'Commitment' });
  const filtered = all.filter(c => {
    if (!includeClosed && !c.properties.isOpen) return false;
    if (direction && c.properties.direction !== direction) return false;
    return true;
  });

  const items = await Promise.all(
    filtered.map(async c => {
      const [promisedBy, promisedTo, matters, tasks, evidence] = await Promise.all([
        objects.follow(c.ref, 'promisedBy'),
        objects.follow(c.ref, 'promisedTo'),
        objects.follow(c.ref, 'matter'),
        objects.follow(c.ref, 'supportingTasks'),
        objects.follow(c.ref, 'evidence'),
      ]);
      const dueMs = c.properties.dueAt ? Date.parse(c.properties.dueAt) : null;
      const isOverdue = Boolean(c.properties.isOpen && dueMs && Number.isFinite(dueMs) && dueMs < refMs);
      return {
        ...c.properties,
        revision: c.revision,
        ref: c.ref,
        isOverdue,
        promisedByName: promisedBy[0]?.properties.name ?? null,
        promisedToName: promisedTo[0]?.properties.name ?? null,
        matterTitle: matters[0]?.properties.title ?? null,
        supportingTasks: tasks.map(t => ({
          id: t.ref.id,
          title: t.properties.title,
          status: t.properties.status,
        })),
        evidenceExcerpts: evidence.map(e => ({
          id: e.ref.id,
          excerpt: e.properties.excerpt,
          sourceRef: e.properties.sourceRef,
        })),
      };
    }),
  );

  items.sort((a, b) => String(a.dueAt ?? '9999').localeCompare(String(b.dueAt ?? '9999')));
  return { count: items.length, items };
}

async function listEvents({ includeCancelled = false, startAfter, startBefore } = {}, { objects }) {
  const rows = await objects.queryAll({ type: 'Event' });
  const afterMs = startAfter ? Date.parse(startAfter) : null;
  const beforeMs = startBefore ? Date.parse(startBefore) : null;

  const filtered = rows.filter(r => {
    if (!includeCancelled && r.properties.status === 'cancelled') return false;
    const startMs = Date.parse(r.properties.window?.startAt ?? '');
    if (afterMs && Number.isFinite(startMs) && startMs < afterMs) return false;
    if (beforeMs && Number.isFinite(startMs) && startMs > beforeMs) return false;
    return true;
  });

  const items = await Promise.all(
    filtered.map(async r => {
      const [participants, matters] = await Promise.all([
        objects.follow(r.ref, 'participants'),
        objects.follow(r.ref, 'matter'),
      ]);
      return {
        ...r.properties,
        startAt: r.properties.window?.startAt ?? null,
        endAt: r.properties.window?.endAt ?? null,
        revision: r.revision,
        ref: r.ref,
        participantNames: participants.map(p => p.properties.name),
        matterTitle: matters[0]?.properties.title ?? null,
      };
    }),
  );

  items.sort((a, b) => String(a.startAt ?? '').localeCompare(String(b.startAt ?? '')));
  return { count: items.length, items };
}

async function listTasks({ includeClosed = false } = {}, { objects }) {
  const rows = await objects.queryAll({ type: 'Task' });
  const filtered = includeClosed ? rows : rows.filter(r => Boolean(r.properties.isOpen));
  const items = await Promise.all(
    filtered.map(async r => {
      const [comms, prepEvent, blocks, matter] = await Promise.all([
        objects.follow(r.ref, 'supportedCommitments'),
        objects.follow(r.ref, 'preparedEvent'),
        objects.follow(r.ref, 'scheduledBlocks'),
        objects.follow(r.ref, 'matter'),
      ]);
      return {
        ...r.properties,
        revision: r.revision,
        ref: r.ref,
        matterTitle: matter[0]?.properties.title ?? null,
        preparedEventId: prepEvent[0]?.ref.id ?? null,
        supportedCommitmentIds: comms.map(c => c.ref.id),
        scheduledWindows: blocks.map(b => b.properties.window),
      };
    }),
  );
  return { count: items.length, items };
}

async function listExternalSyncRecords({ status } = {}, { objects }) {
  const rows = await objects.queryAll({ type: 'ExternalSyncRecord' });
  const filtered = status ? rows.filter(r => r.properties.status === status) : rows;
  return {
    count: filtered.length,
    dispatchedCount: filtered.filter(r => r.properties.status === 'dispatched').length,
    items: filtered.map(r => ({ ...r.properties, revision: r.revision, ref: r.ref })),
  };
}

async function getPersonalDailyBriefing({ referenceTime } = {}, { objects }) {
  const refIso = referenceTime ?? new Date().toISOString();
  const refMs = Date.parse(refIso);
  const shanghaiDatePrefix = new Date(refMs + 8 * 3600_000).toISOString().slice(0, 10);

  const [eventsRes, commsRes, tasksRes, mattersRes, prefs] = await Promise.all([
    listEvents({ includeCancelled: false }, { objects }),
    listOpenCommitmentsLedger({ asOfTime: refIso, includeClosed: false }, { objects }),
    listTasks({ includeClosed: false }, { objects }),
    getActiveMattersPortfolio({ includeClosed: false }, { objects }),
    objects.queryAll({ type: 'Preference' }),
  ]);

  const todayEvents = eventsRes.items.filter(ev => {
    const startSh = ev.startAt
      ? new Date(Date.parse(ev.startAt) + 8 * 3600_000).toISOString().slice(0, 10)
      : '';
    return startSh === shanghaiDatePrefix;
  });

  const upcomingEvents = eventsRes.items.filter(ev => {
    const startMs = Date.parse(ev.startAt ?? '');
    return Number.isFinite(startMs) && startMs >= refMs - 3600_000 && startMs <= refMs + 7 * 86400_000;
  });

  return {
    referenceTime: refIso,
    todayEvents,
    upcomingEvents,
    myDueCommitments: commsRes.items.filter(c => c.direction === 'by_self'),
    waitingOnOthersCommitments: commsRes.items.filter(c => c.direction === 'to_self'),
    openTasks: tasksRes.items,
    activeMatters: mattersRes.matters,
    candidatePreferencesCount: prefs.filter(p => p.properties.status === 'candidate').length,
  };
}

// ===========================================================================
// 6. Hidden Schedule-Sync Compatibility Bridges (maps onto Event & ExternalSyncRecord)
// ===========================================================================

async function listPersonalSchedulesBridge({ includeCancelled = false } = {}, ctx) {
  const res = await listEvents({ includeCancelled }, ctx);
  return {
    count: res.count,
    items: res.items.map(ev => ({
      id: ev.id,
      ref: ev.ref,
      revision: ev.revision,
      dedupeKey: ev.dedupeKey,
      name: ev.title,
      title: ev.title,
      eventKind: ev.eventKind,
      startAt: ev.window?.startAt ?? null,
      endAt: ev.window?.endAt ?? null,
      location: ev.locationText ?? ev.venue?.placeName ?? null,
      notes: ev.notes ?? null,
      status: ev.status,
      calendarSyncState: ev.calendarSyncState,
      externalCalendarEventId: ev.externalCalendarEventId ?? null,
      sourceChannel: ev.sourceChannel ?? 'wechat',
    })),
  };
}

function recordPersonalScheduleBridgeImpl(
  {
    dedupeKey,
    name,
    eventKind,
    startAt,
    endAt,
    location,
    notes,
    sourceChannel = 'wechat',
    status = 'confirmed',
    externalCalendarProvider,
    externalCalendarEventId,
    calendarSyncState,
  },
  context,
) {
  const mappedStatus =
    status === 'tentative' ? 'proposed' : status === 'synced' ? 'confirmed' : status;
  const resolvedEndAt =
    endAt && Date.parse(endAt) > Date.parse(startAt)
      ? endAt
      : new Date(Date.parse(startAt) + 3600_000).toISOString();
  return scheduleEventImpl(
    {
      dedupeKey,
      title: name,
      eventKind,
      window: { startAt, endAt: resolvedEndAt, timezone: 'Asia/Shanghai' },
      locationText: location,
      status: mappedStatus,
      timeStatus: mappedStatus === 'confirmed' ? 'confirmed' : 'tentative',
      locationStatus: location ? 'confirmed' : 'tbd',
      calendarSyncState:
        calendarSyncState ?? (status === 'synced' ? 'synced' : mappedStatus === 'cancelled' ? 'cancelled' : 'pending'),
      calendarProvider: externalCalendarProvider,
      externalCalendarEventId,
      sourceChannel,
      notes,
      accessScope: 'PRIVATE',
    },
    context,
  );
}

function markPersonalScheduleSyncedBridgeImpl(
  {
    scheduleEvent,
    expectedRevision,
    externalCalendarProvider,
    externalCalendarEventId,
    calendarSyncState,
  },
  context,
) {
  return markEventExternalSyncedImpl(
    {
      event: scheduleEvent,
      expectedRevision,
      calendarProvider: externalCalendarProvider,
      externalCalendarEventId,
      calendarSyncState,
    },
    context,
  );
}

function updatePersonalScheduleStatusBridgeImpl(
  { scheduleEvent, expectedRevision, status, notes },
  context,
) {
  if (status === 'cancelled') {
    return cancelEventImpl(
      {
        event: scheduleEvent,
        expectedRevision,
        reason: notes ?? '外部取消同步',
      },
      context,
    );
  }
  if (status === 'completed') {
    return completeEventImpl({ event: scheduleEvent, expectedRevision, notes }, context);
  }
  return confirmEventImpl({ event: scheduleEvent, expectedRevision, notes }, context);
}

function requestPersonalSelfActionBridgeImpl(
  { dedupeKey, name, connector, operation, targetSummary, payloadJson, scheduleEvent, personalTask },
  context,
) {
  return requestSelfSyncImpl(
    {
      syncRecordId: dedupeKey,
      title: name,
      connector,
      operation,
      targetSummary,
      payloadJson,
      accessScope: 'PRIVATE',
      event: scheduleEvent,
      task: personalTask,
    },
    context,
  );
}

// ===========================================================================
// 7. Native Transactional Outbox Effect Handlers (Feishu + Google Workspace)
// ===========================================================================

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
      try {
        return JSON.parse(s.slice(a, b + 1));
      } catch {
        return {};
      }
    }
    return {};
  }
}

function resolvePersonalCallbackToken(homeDir) {
  if (process.env.PERSONAL_EFFECT_CALLBACK_TOKEN?.trim()) {
    return process.env.PERSONAL_EFFECT_CALLBACK_TOKEN.trim();
  }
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

async function reportSyncReceipt(
  callbackMeta,
  { outcome, externalResourceId, externalUrl, errorMessage },
  signal,
) {
  if (!callbackMeta || process.env.MDN_EFFECT_CALLBACK_SKIP === '1') return;
  const gatewayUrl = (process.env.PERSONAL_EFFECT_CALLBACK_URL || callbackMeta.gatewayUrl || '').replace(
    /\/+$/,
    '',
  );
  const token = resolvePersonalCallbackToken(callbackMeta.homeDir);
  if (!gatewayUrl || !token) return;
  try {
    const queryRes = await fetch(`${gatewayUrl}/ontology/query`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: { type: 'ExternalSyncRecord', where: { id: callbackMeta.syncRecordId } },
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
        action: 'RecordExternalSyncReceipt',
        requestId: `peff-rcpt-${callbackMeta.syncRecordId}-${row.revision}`,
        input: compact({
          syncRecord: { type: 'ExternalSyncRecord', id: callbackMeta.syncRecordId },
          expectedRevision: row.revision,
          outcome,
          externalResourceId: externalResourceId ? String(externalResourceId).slice(0, 180) : undefined,
          externalUrl: externalUrl ? String(externalUrl).slice(0, 500) : undefined,
          errorMessage: errorMessage ? String(errorMessage).slice(0, 1800) : undefined,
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
        'calendar',
        '+create',
        '--as',
        'user',
        '--calendar-id',
        calId,
        '--summary',
        String(args.summary ?? ''),
        '--start',
        String(args.startAt ?? args.start ?? ''),
        '--end',
        String(args.endAt ?? args.end ?? ''),
      ];
      if (args.description) cliArgs.push('--description', String(args.description));
      if (operation === 'calendar_invite' && Array.isArray(args.attendeeIds) && args.attendeeIds.length > 0) {
        cliArgs.push('--attendee-ids', args.attendeeIds.join(','));
      }
      cliArgs.push('--format', 'json');
      break;
    }
    case 'calendar_update': {
      cliArgs = [
        'calendar',
        '+update',
        '--as',
        'user',
        '--calendar-id',
        calId,
        '--event-id',
        String(args.eventId ?? ''),
      ];
      if (args.summary) cliArgs.push('--summary', String(args.summary));
      if (args.startAt && args.endAt) {
        cliArgs.push('--start', String(args.startAt), '--end', String(args.endAt));
      }
      if (args.description) cliArgs.push('--description', String(args.description));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'calendar_delete': {
      cliArgs = [
        'calendar',
        '+delete',
        '--as',
        'user',
        '--calendar-id',
        calId,
        '--event-id',
        String(args.eventId ?? ''),
        '--yes',
        '--format',
        'json',
      ];
      break;
    }
    case 'task_create': {
      cliArgs = [
        'task',
        '+create',
        '--as',
        'user',
        '--summary',
        String(args.summary ?? ''),
        '--idempotency-key',
        String(idempotencyKey ?? '').slice(0, 48),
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
        'mail',
        operation === 'mail_send' ? '+send' : '+draft-create',
        '--as',
        'user',
        '--subject',
        String(args.subject ?? ''),
        '--body',
        String(args.body ?? ''),
      ];
      const toList = Array.isArray(args.to) ? args.to : args.to ? [args.to] : [];
      for (const addr of toList) cliArgs.push('--to', String(addr));
      const ccList = Array.isArray(args.cc) ? args.cc : args.cc ? [args.cc] : [];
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
        'drive',
        '+member-add',
        '--as',
        'user',
        '--token',
        String(args.token ?? ''),
        '--member-id',
        String(args.memberId ?? ''),
        '--perm',
        String(args.perm ?? 'view'),
        '--format',
        'json',
      ];
      break;
    }
    default:
      throw new Error(`Personal FeishuConnectorEffect 不支持的操作: ${operation}`);
  }

  try {
    const { stdout } = await execFileAsync('lark-cli', cliArgs, {
      env,
      timeout: 40_000,
      signal,
      maxBuffer: 8 * 1024 * 1024,
    });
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
    await reportSyncReceipt(
      callback,
      {
        outcome: 'dispatched',
        externalResourceId: String(resourceId),
        externalUrl: parsed?.data?.url ?? parsed?.data?.document?.url,
      },
      signal,
    );
    return 'completed';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await reportSyncReceipt(
      callback,
      {
        outcome: 'failed',
        errorMessage: `Personal Feishu ${operation} failed: ${msg.slice(0, 300)}`,
      },
      signal,
    );
    throw err;
  }
}

function buildRawRfc2822Email({ to, cc, subject, body }) {
  const toLine = Array.isArray(to) ? to.join(', ') : String(to ?? '');
  const ccLine =
    Array.isArray(cc) && cc.length > 0 ? cc.join(', ') : typeof cc === 'string' && cc ? cc : '';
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
        ...(operation === 'calendar_invite' &&
        Array.isArray(args.attendees) &&
        args.attendees.length > 0
          ? { attendees: args.attendees.map(email => (typeof email === 'string' ? { email } : email)) }
          : {}),
      };
      cliArgs = [
        bridgePath,
        'calendar',
        'events',
        'insert',
        '--params',
        JSON.stringify({ calendarId: args.calendarId || 'primary' }),
        '--json',
        JSON.stringify(eventBody),
      ];
      break;
    }
    case 'calendar_update': {
      const patchBody = compact({
        summary: args.summary,
        description: args.description,
        location: args.location,
        ...(args.startAt
          ? { start: { dateTime: String(args.startAt), timeZone: 'Asia/Shanghai' } }
          : {}),
        ...(args.endAt
          ? { end: { dateTime: String(args.endAt), timeZone: 'Asia/Shanghai' } }
          : {}),
      });
      cliArgs = [
        bridgePath,
        'calendar',
        'events',
        'patch',
        '--params',
        JSON.stringify({
          calendarId: args.calendarId || 'primary',
          eventId: String(args.eventId ?? ''),
        }),
        '--json',
        JSON.stringify(patchBody),
      ];
      break;
    }
    case 'calendar_delete':
      cliArgs = [
        bridgePath,
        'calendar',
        'events',
        'delete',
        '--params',
        JSON.stringify({
          calendarId: args.calendarId || 'primary',
          eventId: String(args.eventId ?? ''),
        }),
      ];
      break;
    case 'mail_draft': {
      const raw = buildRawRfc2822Email(args);
      cliArgs = [
        bridgePath,
        'gmail',
        'users',
        'drafts',
        'create',
        '--params',
        JSON.stringify({ userId: 'me' }),
        '--json',
        JSON.stringify({ message: { raw } }),
      ];
      break;
    }
    case 'mail_send': {
      const raw = buildRawRfc2822Email(args);
      cliArgs = [
        bridgePath,
        'gmail',
        'users',
        'messages',
        'send',
        '--params',
        JSON.stringify({ userId: 'me' }),
        '--json',
        JSON.stringify({ raw }),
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
        bridgePath,
        'drive',
        'permissions',
        'create',
        '--params',
        JSON.stringify({ fileId: String(args.fileId ?? '') }),
        '--json',
        JSON.stringify({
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
    const { stdout } = await execFileAsync('python3', cliArgs, {
      env,
      timeout: 40_000,
      signal,
      maxBuffer: 8 * 1024 * 1024,
    });
    const parsed = parseJsonBestEffort(stdout);
    const resourceId =
      parsed?.id ??
      parsed?.message?.id ??
      parsed?.eventId ??
      args.eventId ??
      args.fileId ??
      `p-gws:${operation}:${String(idempotencyKey ?? '').slice(0, 16)}`;
    await reportSyncReceipt(
      callback,
      {
        outcome: 'dispatched',
        externalResourceId: String(resourceId),
      },
      signal,
    );
    return 'completed';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await reportSyncReceipt(
      callback,
      {
        outcome: 'failed',
        errorMessage: `Personal GWS ${operation} failed: ${msg.slice(0, 300)}`,
      },
      signal,
    );
    throw err;
  }
}

export function register() {
  const evalEntries = [
    // DataSource Normalizers
    ['NormalizeContactIdentitySource', normalizeContactIdentitySource],
    ['NormalizeInteractionSource', normalizeInteractionSource],
    ['NormalizeEvidenceSource', normalizeEvidenceSource],

    // Module 1: People & Relationships
    ['GetPersonContext', getPersonContext],
    ['ListPeopleAndRelationships', listPeopleAndRelationships],
    ['ResolvePersonIdentityImpl', resolvePersonIdentityImpl],
    ['EstablishRelationshipImpl', establishRelationshipImpl],
    ['StatePreferenceImpl', statePreferenceImpl],
    ['ProposeInferredPreferenceImpl', proposeInferredPreferenceImpl],
    ['ReviewCandidatePreferenceImpl', reviewCandidatePreferenceImpl],

    // Module 2: Matters & Decisions
    ['GetActiveMattersPortfolio', getActiveMattersPortfolio],
    ['InspectEvidenceImpact', inspectEvidenceImpact],
    ['UpsertMatterImpl', upsertMatterImpl],
    ['RecordInteractionImpl', recordInteractionImpl],
    ['BindInteractionContextImpl', bindInteractionContextImpl],
    ['RecordDecisionImpl', recordDecisionImpl],
    ['RetractEvidenceImpl', retractEvidenceImpl],

    // Module 3: Commitments & Activities
    ['CheckScheduleConflicts', checkScheduleConflicts],
    ['MatchActiveEventsAndCommitments', matchActiveEventsAndCommitments],
    ['AnalyzeEventContextAndImpact', analyzeEventContextAndImpact],
    ['ListOpenCommitmentsLedger', listOpenCommitmentsLedger],
    ['ListEvents', listEvents],
    ['ListTasks', listTasks],
    ['ListExternalSyncRecords', listExternalSyncRecords],
    ['GetPersonalDailyBriefing', getPersonalDailyBriefing],
    ['MakeCommitmentImpl', makeCommitmentImpl],
    ['ActivateCommitmentImpl', activateCommitmentImpl],
    ['FulfillCommitmentImpl', fulfillCommitmentImpl],
    ['CancelCommitmentImpl', cancelCommitmentImpl],
    ['CreateTaskImpl', createTaskImpl],
    ['StartTaskImpl', startTaskImpl],
    ['CompleteTaskImpl', completeTaskImpl],
    ['DropTaskImpl', dropTaskImpl],
    ['ScheduleEventImpl', scheduleEventImpl],
    ['ConfirmEventImpl', confirmEventImpl],
    ['RescheduleEventImpl', rescheduleEventImpl],
    ['CancelEventImpl', cancelEventImpl],
    ['CompleteEventImpl', completeEventImpl],
    ['MarkEventExternalSyncedImpl', markEventExternalSyncedImpl],

    // Supporting Sync & Governance
    ['RequestSelfSyncImpl', requestSelfSyncImpl],
    ['StageExternalSyncImpl', stageExternalSyncImpl],
    ['ApproveExternalSyncImpl', approveExternalSyncImpl],
    ['RejectExternalSyncImpl', rejectExternalSyncImpl],
    ['ExecuteApprovedExternalSyncImpl', executeApprovedExternalSyncImpl],
    ['RecordExternalSyncReceiptImpl', recordExternalSyncReceiptImpl],

    // Hidden Compatibility Bridges
    ['ListPersonalSchedules', listPersonalSchedulesBridge],
    ['RecordPersonalScheduleBridgeImpl', recordPersonalScheduleBridgeImpl],
    ['MarkPersonalScheduleSyncedBridgeImpl', markPersonalScheduleSyncedBridgeImpl],
    ['UpdatePersonalScheduleStatusBridgeImpl', updatePersonalScheduleStatusBridgeImpl],
    ['RequestPersonalSelfActionBridgeImpl', requestPersonalSelfActionBridgeImpl],
  ].map(([name, fn]) => [name, withScenarioEvaluation(fn)]);

  const makeStreamSourceProjection = objectType => ({
    async assertCurrent() {},
    async apply(objects, source, input, result) {
      const rows = Array.isArray(result?.rows)
        ? result.rows
        : Array.isArray(input?.rows)
          ? input.rows
          : [];
      const observedAt = new Date().toISOString();
      const batch = rows
        .filter(r => r && typeof r.id === 'string')
        .map(r => ({ ref: { type: objectType, id: r.id }, properties: r }));
      if (batch.length > 0) {
        await objects.ingestBatch(batch, source, observedAt);
      }
      const firstRef = batch[0]?.ref ?? { type: objectType, id: `${source}-empty` };
      return { receipt: firstRef, objects: batch.map(b => b.ref) };
    },
  });

  return {
    sources: new Map([
      ['ContactIdentityStreamSource', makeStreamSourceProjection('ContactIdentity')],
      ['InteractionStreamSource', makeStreamSourceProjection('Interaction')],
      ['EvidenceStreamSource', makeStreamSourceProjection('Evidence')],
    ]),
    effects: new Map([
      ['FeishuConnectorEffect', executeFeishuConnectorEffect],
      ['GwsConnectorEffect', executeGwsConnectorEffect],
    ]),
    handlers: new Map(evalEntries),
  };
}
