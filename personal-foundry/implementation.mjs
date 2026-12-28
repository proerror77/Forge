import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const SELF_FEISHU_USER_ID = 'ou_4b8ba6507b5ea5139fd994fe470d47e0';
export const SELF_FEISHU_CHAT_ID = 'oc_579313884fab0a8426964119b82c9016';

export const COMMITMENT_TERMINAL = new Set(['fulfilled', 'waived', 'cancelled']);
export const TASK_TERMINAL = new Set(['done', 'dropped']);
export const EVENT_TERMINAL = new Set(['completed', 'cancelled']);
export const MATTER_TERMINAL = new Set(['completed', 'archived']);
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

// A Function call runs at most FUNCTION_READ_CONCURRENCY object reads at once. Each read takes a pooled connection
// and a follow of a type with derived properties opens its own transaction, so handlers that fan out over every
// matter, commitment, event or task (and the daily briefing, which runs several of them at once) issued over a hundred
// reads together, exhausted the gateway's connection pool and failed with HTTP 500 (GetActiveMattersPortfolio,
// 2026-12-04). On a dedicated (transaction) connection the reads run one at a time.
const FUNCTION_READ_CONCURRENCY = 4;
const BOUNDED_READS = Symbol('boundedReads');
const BOUNDED_READ_METHODS = new Set([
  'read', 'readBatch', 'readLinks', 'follow', 'followBatch', 'query', 'queryAll', 'queryAmong', 'batchCheckLiveReadable',
]);

function boundedReads(objects) {
  if (!objects || typeof objects !== 'object' || objects[BOUNDED_READS]) return objects;
  const dedicated = objects.client !== undefined && objects.db?.pool !== undefined && objects.client !== objects.db.pool;
  const limit = dedicated ? 1 : FUNCTION_READ_CONCURRENCY;
  let active = 0;
  const waiting = [];
  const acquire = () => {
    if (active < limit) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise(resolve => waiting.push(resolve));
  };
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  };
  function wrap(reader) {
    const methods = new Map();
    return new Proxy(reader, {
      get(target, property) {
        if (property === BOUNDED_READS) return true;
        const value = Reflect.get(target, property, target);
        if (typeof value !== 'function') return value;
        // 范围受限的读取也要共用本次调用的连接并发上限。
        if (property === 'withAllowedScopes') return (...args) => wrap(value.apply(target, args));
        if (!BOUNDED_READ_METHODS.has(property)) return value.bind(target);
        if (!methods.has(property)) {
          methods.set(property, async (...args) => {
            await acquire();
            try {
              return await value.apply(target, args);
            } finally {
              release();
            }
          });
        }
        return methods.get(property);
      },
    });
  }
  return wrap(objects);
}

function withScenarioEvaluation(fn) {
  const wrapped = (input, callContext) => {
    const context = callContext?.objects ? { ...callContext, objects: boundedReads(callContext.objects) } : callContext;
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

// 按去重键重放时不一定会再次传入来源。写入对象或替换事项边前，
// 从变更的一端检查所有已存在的来源关系，避免两端归属不同事项。
async function assertLinkedMattersCompatible(graph, subject, matter) {
  if (!matter) return;
  const relations = subject.type === 'Decision'
    ? ['spawnedTasks', 'spawnedEvents', 'spawnedCommitments']
    : ['originDecision'];
  for (const relation of relations) {
    for (const linked of await graph.follow(subject, relation)) {
      const matters = await graph.follow(linked.ref, 'matter');
      if (matters.some(row => row.ref.id !== matter.id)) {
        throw new Error('来源 Decision 与执行对象所属事项冲突');
      }
    }
  }
}

// 来源决定是单一且不可偷偷替换的因果关系。共用同一段对话本身不构成授权，
// 上游须明确给出来源决定，此处再校验当前状态、事项和活跃证据。
async function bindExecutionLinks(graph, target, { originDecision, evidenceRefs = [], matter, supportRole }) {
  if (!originDecision && !evidenceRefs.length) return;
  const evidence = new Map();
  for (const ev of evidenceRefs) {
    if (evidence.has(ev.id)) continue;
    const row = await graph.read(ev);
    if (row.properties.status !== 'active') throw new Error('仅可关联有效的 Evidence');
    evidence.set(ev.id, ev);
  }
  const existing = await graph.follow(target, 'evidence');
  const known = new Set(existing.map(row => row.ref.id));
  if (originDecision) {
    const decision = await graph.read(originDecision);
    if (decision.properties.status !== 'adopted') throw new Error('来源 Decision 必须仍为已采纳状态');
    const origins = await graph.follow(target, 'originDecision');
    if (origins.some(row => row.ref.id !== originDecision.id)) {
      throw new Error('来源 Decision 与原有关系冲突');
    }
    const targetMatter = matter ?? (await graph.follow(target, 'matter'))[0]?.ref;
    const decisionMatter = (await graph.follow(originDecision, 'matter'))[0]?.ref;
    if (targetMatter && decisionMatter && targetMatter.id !== decisionMatter.id) {
      throw new Error('来源 Decision 与执行对象所属事项冲突');
    }
    if (!targetMatter || !decisionMatter) {
      const supporting = await graph.follow(originDecision, 'evidence');
      if (!supporting.some(row => row.properties.status === 'active' &&
        (known.has(row.ref.id) || evidence.has(row.ref.id)))) {
        throw new Error('关联来源 Decision 必须有相同事项或共同有效证据');
      }
    }
    if (!origins.length) {
      await graph.link({ type: `DecisionSpawns${target.type}`, from: originDecision, to: target });
    }
  }
  for (const ev of evidence.values()) {
    if (known.has(ev.id) && !supportRole) continue;
    await ensureLink(graph, `${target.type}SupportedByEvidence`, 'evidence', target, ev,
      supportRole ? { supportRole } : undefined);
  }
}

function bindExecutionContextImpl({ task, event, commitment, originDecision, evidenceRefs = [] }, context) {
  const targets = [task, event, commitment].filter(Boolean);
  if (targets.length !== 1) throw new Error('必须且只能指定一个 Task、Event 或 Commitment');
  if (!originDecision && !evidenceRefs.length) throw new Error('必须提供来源决定或证据');
  const [target] = targets;
  return context.edit(target, async graph => {
    await graph.read(target);
    await bindExecutionLinks(graph, target, { originDecision, evidenceRefs });
    return target;
  });
}

function parseAndValidateExternalPayload(
  connector,
  operation,
  payloadJson,
  expectedTier,
  accessScope = 'PRIVATE',
  rationale = undefined,
) {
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
  if (Object.hasOwn(parsed, '_personalSources') || Object.hasOwn(parsed, '_personalBefore')) throw new Error('Reserved personal source metadata');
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
  if (isTaskTransition(operation)) requireTaskGuid(parsed.taskId);
  if (operation === 'task_create' && parsed.assignee) {
    const allowedUser = process.env.PERSONAL_SELF_FEISHU_USER_ID || SELF_FEISHU_USER_ID;
    if (String(parsed.assignee).trim() !== allowedUser) {
      throw new Error('Tier 1 task_create 仅允许指派给本人账号');
    }
  }
  if (expectedTier === 'tier1_auto') {
    if (!TIER1_SELF_OPERATIONS.has(operation)) {
      throw new Error(`操作 ${operation} 属于 Tier 2 涉他动作，必须走 StageExternalSync 人工审批`);
    }
    if (hasExternalAttendees) {
      throw new Error('Tier 1 本人自同步禁止携带外部参会人邀请，涉他邀请必须走 StageExternalSync(operation="calendar_invite")');
    }
    // Privacy policy check: PRIVATE scope must never auto-export to enterprise/shared docs or shared drive
    if (accessScope === 'PRIVATE' && connector === 'feishu_docs') {
      throw new Error('访问策略拦截：PRIVATE 私人记录禁止自动导出为企业飞书文档');
    }
  } else if (expectedTier === 'tier2_hitl') {
    if (!TIER2_HITL_OPERATIONS.has(operation)) {
      throw new Error(`操作 ${operation} 属于 Tier 1 本人自同步，请直接调用 RequestSelfSync`);
    }
    if (accessScope === 'PRIVATE' && !String(rationale ?? '').trim()) {
      throw new Error('访问策略拦截：PRIVATE 私人记录发起 Tier 2 涉他外发/共享时必须填写明确 rationale 审批理由');
    }
  }
  return parsed;
}

// A rollback worker must never execute a v2 delivery as a legacy connector call.
// Foundry checks the stored handler name before invoking any provider.
function resolveEffectHandlerName(connector) {
  return String(connector).startsWith('gws_') ? 'GwsConnectorEffectV2' : 'FeishuConnectorEffectV2';
}

function buildPersonalCallbackMeta(syncRecordId) {
  const homeDir = process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal');
  const gatewayUrl =
    process.env.PERSONAL_PUBLIC_URL ||
    process.env.PUBLIC_URL ||
    'http://127.0.0.1:4781';
  return { syncRecordId, homeDir, gatewayUrl, receiptProtocol: 2 };
}

// ===========================================================================
// 0A. Declarative Action Submission Criteria Guards (Read-Only Predicates)
// ===========================================================================

async function checkObjectStatusIn({ target, allowedStatuses }, { objects }) {
  const row = await objects.read(target);
  const current = row.properties.status ?? row.properties.watchStatus ?? '';
  return Array.isArray(allowedStatuses) && allowedStatuses.includes(String(current));
}

async function checkPersonMergeAllowed({ sourcePerson, targetPerson }, { objects }) {
  if (!sourcePerson || !targetPerson || sourcePerson.id === targetPerson.id) return false;
  const [src, tgt] = await Promise.all([objects.read(sourcePerson), objects.read(targetPerson)]);
  if (src.properties.isSelf) return false;
  if (src.properties.recordStatus === 'merged' || tgt.properties.recordStatus === 'merged') return false;
  return true;
}

async function checkExternalSyncApprover({ syncRecord }, context) {
  const row = await context.objects.read(syncRecord);
  if (row.properties.status !== 'pending_approval') return false;
  return row.properties.requestedBy !== actorId(context);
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
  if (!isSelf && (fallbackId === 'person-self' || dedupeKey === 'self-owner')) {
    throw new Error('普通联系人不能使用本人锚点');
  }

  return context.edit(ref('Person', fallbackId), async graph => {
    // Check if any supplied ContactIdentity is already verified against an existing Person
    let targetPerson = null;
    for (const identRef of identityRefs) {
      const identity = (await graph.read(identRef)).properties;
      const selfAccount = identity.platform === 'feishu' && identity.accountScope === 'mdn_feishu' &&
        identity.externalId === SELF_FEISHU_USER_ID;
      if (identRef.id === 'cid-feishu-self' || identity.dedupeKey === 'feishu-mdn-self' || selfAccount) {
        if (!isSelf || identRef.id !== 'cid-feishu-self' || identity.id !== identRef.id ||
            identity.dedupeKey !== 'feishu-mdn-self' || !selfAccount || identity.resolutionStatus !== 'verified') {
          throw new Error('本人飞书身份来源或归属冲突');
        }
      }
      const linkedPeople = await graph.follow(identRef, 'person');
      if (linkedPeople.length > 1) throw new Error('同一身份归属多名自然人');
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
    // 必须先核实目标，再改姓名、访问范围或身份状态，避免把错绑的普通联系人改成本人。
    if ((personRef.id === 'person-self') !== isSelf ||
        (targetPerson && (targetPerson.properties.isSelf !== isSelf ||
          (targetPerson.properties.dedupeKey === 'self-owner') !== isSelf))) {
      throw new Error('自然人归属与本人锚点冲突');
    }
    if (isSelf) {
      const owners = await graph.queryAll({ type: 'Person', where: { isSelf: true } });
      if (owners.length !== (targetPerson ? 1 : 0) || (targetPerson &&
          (owners[0].ref.id !== personRef.id || targetPerson.properties.id !== personRef.id ||
           targetPerson.properties.mergedIntoPersonId ||
           (targetPerson.properties.recordStatus != null && targetPerson.properties.recordStatus !== 'active')))) {
        throw new Error('本人锚点不唯一或已合并');
      }
    }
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
            recordStatus: 'active',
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
            recordStatus: targetPerson.properties.recordStatus ?? 'active',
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
      // Never resurrect terminal (historical / rejected) relationships via upsert; preserve evidence only.
      if (prior.properties.status === 'historical' || prior.properties.status === 'rejected') {
        for (const evRef of evidenceRefs) {
          await ensureLink(graph, 'RelationshipSupportedByEvidence', 'evidence', relRef, evRef, {
            supportRole: 'additional_observation',
          });
        }
        return relRef;
      }
      // Never downgrade an already-active relationship back to candidate via an inferred/upsert pass.
      const effectiveStatus =
        prior.properties.status === 'active' && status === 'candidate'
          ? 'active'
          : status;
      await graph.edit(
        relRef,
        prior.revision,
        withUpdatedAt(
          {
            title,
            status: effectiveStatus,
            basisKind: prior.properties.status === 'active' && status === 'candidate'
              ? prior.properties.basisKind
              : basisKind,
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
    } else if (prior.properties.status === 'rejected' || prior.properties.status === 'superseded') {
      // Never silently resurrect terminal (rejected / superseded) preferences via StatePreference replay.
      for (const evRef of evidenceRefs) {
        await ensureLink(graph, 'PreferenceSupportedByEvidence', 'evidence', prefRef, evRef, {
          supportRole: 'user_statement',
        });
      }
      return prefRef;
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

function reviewCandidateRelationshipImpl(
  { relationship, expectedRevision, decision, updatedNotes, reviewNotes },
  context,
) {
  return context.edit(relationship, async graph => {
    const row = await graph.read(relationship);
    const nextStatus =
      decision === 'accept'
        ? 'active'
        : decision === 'reject'
          ? 'rejected'
          : 'historical';
    await graph.edit(
      relationship,
      expectedRevision,
      withUpdatedAt(
        {
          status: nextStatus,
          notes: updatedNotes ?? row.properties.notes,
          reviewNotes: reviewNotes ?? row.properties.reviewNotes ?? `Reviewed (${decision}) by ${actorId(context)}`,
        },
        context,
      ),
    );
    return relationship;
  });
}

function mergePersonImpl(
  { sourcePerson, sourceExpectedRevision, targetPerson, targetExpectedRevision, reason },
  context,
) {
  if (sourcePerson.id === targetPerson.id) {
    throw new Error('不能将同一自然人与自身合并');
  }
  return context.edit(targetPerson, async graph => {
    const [src, tgt] = await Promise.all([graph.read(sourcePerson), graph.read(targetPerson)]);
    if (src.properties.isSelf) {
      throw new Error('禁止将本人（isSelf）作为源节点合并归档');
    }
    if (src.properties.recordStatus === 'merged' || tgt.properties.recordStatus === 'merged') {
      throw new Error('源人物或目标人物已处于 merged 归档状态');
    }

    const mergedAliases = [
      ...new Set(
        [
          ...(tgt.properties.aliases ?? []),
          ...(src.properties.aliases ?? []),
          src.properties.name,
        ].filter(a => a && a !== tgt.properties.name),
      ),
    ];
    const mergedSummary = tgt.properties.summary
      ? src.properties.summary && !tgt.properties.summary.includes(src.properties.summary)
        ? `${tgt.properties.summary}；${src.properties.summary}`.slice(0, 2000)
        : tgt.properties.summary
      : src.properties.summary;

    // 1. Rebind ContactIdentities
    const srcIdentLinks = await graph.readLinks(sourcePerson, 'identities');
    for (const il of srcIdentLinks) {
      await graph.unlink({ type: 'PersonHasIdentity', from: sourcePerson, to: il.target.ref });
      await ensureLink(graph, 'PersonHasIdentity', 'identities', targetPerson, il.target.ref, {
        ...(il.properties ?? {}),
        matchBasis: 'manual_merge',
      });
    }

    // 2. Rebind Preferences
    const srcPrefs = await graph.follow(sourcePerson, 'preferences');
    for (const pr of srcPrefs) {
      await graph.unlink({ type: 'PersonHoldsPreference', from: sourcePerson, to: pr.ref });
      await ensureLink(graph, 'PersonHoldsPreference', 'preferences', targetPerson, pr.ref);
    }

    // 3. Rebind Relationships (inbound & outbound, avoiding self-loops)
    const srcInRels = await graph.follow(sourcePerson, 'inboundRelationships');
    for (const r of srcInRels) {
      const [subj] = await graph.follow(r.ref, 'subject');
      if (subj?.ref.id === targetPerson.id) continue;
      await ensureSingleTargetLink(graph, 'RelationshipCounterparty', 'counterparty', r.ref, targetPerson);
    }
    const srcOutRels = await graph.follow(sourcePerson, 'outboundRelationships');
    for (const r of srcOutRels) {
      const [cp] = await graph.follow(r.ref, 'counterparty');
      if (cp?.ref.id === targetPerson.id) continue;
      await ensureSingleTargetLink(graph, 'RelationshipSubject', 'subject', r.ref, targetPerson);
    }

    // 4. Rebind Matters, Interactions, Commitments, Events
    const srcMatters = await graph.readLinks(sourcePerson, 'matters');
    for (const ml of srcMatters) {
      await graph.unlink({ type: 'PersonParticipatesInMatter', from: sourcePerson, to: ml.target.ref });
      await ensureLink(graph, 'PersonParticipatesInMatter', 'matters', targetPerson, ml.target.ref, ml.properties);
    }
    const srcInters = await graph.readLinks(sourcePerson, 'interactions');
    for (const il of srcInters) {
      await graph.unlink({ type: 'InteractionInvolvesPerson', from: il.target.ref, to: sourcePerson });
      await ensureLink(graph, 'InteractionInvolvesPerson', 'participants', il.target.ref, targetPerson, il.properties);
    }
    const srcByComms = await graph.follow(sourcePerson, 'commitmentsPromisedBy');
    for (const c of srcByComms) {
      await ensureSingleTargetLink(graph, 'CommitmentPromisedBy', 'promisedBy', c.ref, targetPerson);
    }
    const srcToComms = await graph.follow(sourcePerson, 'commitmentsPromisedTo');
    for (const c of srcToComms) {
      await ensureSingleTargetLink(graph, 'CommitmentPromisedTo', 'promisedTo', c.ref, targetPerson);
    }
    const srcEvents = await graph.readLinks(sourcePerson, 'events');
    for (const el of srcEvents) {
      await graph.unlink({ type: 'EventInvolvesPerson', from: el.target.ref, to: sourcePerson });
      await ensureLink(graph, 'EventInvolvesPerson', 'participants', el.target.ref, targetPerson, el.properties);
    }

    // 5. Update target & archive source (preserving full bitemporal audit history)
    await graph.edit(
      targetPerson,
      targetExpectedRevision,
      withUpdatedAt(
        {
          aliases: mergedAliases.length > 0 ? mergedAliases : undefined,
          summary: mergedSummary,
          recordStatus: 'active',
        },
        context,
      ),
    );
    await graph.edit(
      sourcePerson,
      sourceExpectedRevision,
      withUpdatedAt(
        {
          recordStatus: 'merged',
          mergedIntoPersonId: targetPerson.id,
          summary: `${src.properties.summary ? src.properties.summary + ' | ' : ''}[已合并至 ${targetPerson.id}: ${reason}]`.slice(0, 2000),
        },
        context,
      ),
    );
    await ensureSingleTargetLink(graph, 'PersonMergedIntoPerson', 'mergedInto', sourcePerson, targetPerson, {
      mergedAt: nowIso(context),
      reason,
    });
    return targetPerson;
  });
}

function unlinkContactIdentityImpl(
  { person, identity, identityExpectedRevision, nextResolutionStatus = 'unresolved', reason },
  context,
) {
  return context.edit(identity, async graph => {
    await graph.read(person);
    const identObj = await graph.read(identity);
    const existing = await graph.readLinks(person, 'identities');
    if (existing.some(e => (e.target.ref?.id ?? e.target.id) === identity.id)) {
      await graph.unlink({ type: 'PersonHasIdentity', from: person, to: identity });
    }
    await graph.edit(
      identity,
      identityExpectedRevision,
      withUpdatedAt(
        {
          resolutionStatus: nextResolutionStatus,
          displayName: identObj.properties.displayName,
        },
        context,
      ),
    );
    void reason;
    return identity;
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

async function identityLinksForPeople(objects, people) {
  const ids = new Set();
  for (const row of people) {
    const id = row?.properties?.id;
    if (row?.ref?.type !== 'Person' || typeof id !== 'string' || !id.trim() || row.ref.id !== id || ids.has(id)) {
      throw new Error('身份关联的人员来源不完整');
    }
    ids.add(id);
  }
  const related = await readRelationships(objects, relationshipGroup(), 'Person', people, ['identities']);
  const assigned = new Set();
  return people.map(({ properties: { id: personId, identityCount } }) => {
    const targets = related.get(personId).identities;
    // 人物上的可见身份数和关联读取若有变化，不能把缺失的归属当成空列表。
    if (identityCount !== targets.length) throw new Error('身份关联数量不一致');
    const identities = targets.map(target => {
      const id = target?.properties?.id;
      if (target?.ref?.type !== 'ContactIdentity' || typeof id !== 'string' || !id.trim() ||
          target.ref.id !== id || assigned.has(id)) throw new Error('身份归属缺失或重复');
      assigned.add(id);
      return target.properties;
    });
    return { personId, identities };
  });
}

async function listPeopleAndRelationships({ includeCandidates = true, includeIdentityLinks = false } = {}, { objects }) {
  if (includeIdentityLinks) {
    // 沿用原逐人详情的函数权限，关联和字段权限由同一调用者的对象图核验。
    objects.access.function(objects.model, 'GetPersonContext');
    if (typeof objects.followBatch !== 'function') throw new Error('无法批量核验身份关联');
  }
  const [people, relationships, preferences] = await Promise.all([
    objects.queryAll({ type: 'Person' }),
    objects.queryAll({ type: 'Relationship' }),
    objects.queryAll({ type: 'Preference' }),
  ]);

  const activePeople = people.filter(p => p.properties.recordStatus !== 'merged');
  const filteredRels = includeCandidates
    ? relationships
    : relationships.filter(r => r.properties.status === 'active');
  const filteredPrefs = includeCandidates
    ? preferences
    : preferences.filter(p => p.properties.status === 'active');

  return {
    peopleCount: activePeople.length,
    people: activePeople.map(p => ({ ...p.properties, revision: p.revision })),
    relationships: filteredRels.map(r => ({ ...r.properties, revision: r.revision })),
    preferences: filteredPrefs.map(p => ({ ...p.properties, revision: p.revision })),
    ...(includeIdentityLinks ? { identityLinks: await identityLinksForPeople(objects, activePeople) } : {}),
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
    } else if (prior.properties.status === 'completed' || prior.properties.status === 'archived') {
      // Never resurrect terminal (completed / archived) matters via UpsertMatter replay.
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

function appendBoundedNote(existing, tag, addition, maxLen = 8000) {
  const cleanAdd = String(addition ?? '').trim();
  if (!cleanAdd) return existing;
  const line = `${tag} ${cleanAdd}`;
  const combined = existing ? `${String(existing).trim()}\n${line}` : line;
  return combined.slice(0, maxLen);
}

function archiveMatterImpl({ matter, expectedRevision, reason, notes }, context) {
  return context.edit(matter, async graph => {
    const row = await graph.read(matter);
    const noteText = [reason, notes].filter(v => typeof v === 'string' && v.trim()).join(' — ');
    const nextSummary = appendBoundedNote(row.properties.currentSummary, '[归档]', noteText);
    await graph.edit(
      matter,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'archived',
          isOpen: false,
          currentSummary: nextSummary,
        },
        context,
      ),
    );
    return matter;
  });
}

function completeMatterImpl({ matter, expectedRevision, completionSummary, notes }, context) {
  return context.edit(matter, async graph => {
    const row = await graph.read(matter);
    const noteText = [completionSummary, notes].filter(v => typeof v === 'string' && v.trim()).join(' — ');
    const nextSummary = appendBoundedNote(row.properties.currentSummary, '[完结]', noteText);
    await graph.edit(
      matter,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'completed',
          isOpen: false,
          currentSummary: nextSummary,
        },
        context,
      ),
    );
    return matter;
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
      await assertLinkedMattersCompatible(graph, decRef, matter);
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

function revokeDecisionImpl({ decision, expectedRevision, reason, evidenceRefs = [] }, context) {
  return context.edit(decision, async graph => {
    const row = await graph.read(decision);
    if (row.properties.status !== 'adopted') {
      throw new Error('仅 adopted 状态的决定可被撤销');
    }
    const ts = nowIso(context);
    await graph.edit(
      decision,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'revoked',
          revokedAt: ts,
          revocationReason: reason,
        },
        context,
      ),
    );
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'DecisionSupportedByEvidence', 'evidence', decision, evRef, {
        supportRole: 'revocation',
      });
    }
    return decision;
  });
}

function retractEvidenceImpl({ evidence, expectedRevision, status, reason }, context) {
  return context.edit(evidence, async graph => {
    await graph.read(evidence);
    const ts = nowIso(context);
    // Preserve excerpt & excerptHash immutably; record retraction metadata in dedicated fields
    await graph.edit(
      evidence,
      expectedRevision,
      withUpdatedAt(
        {
          status,
          retractionReason: reason,
          retractedAt: ts,
        },
        context,
      ),
    );
    return evidence;
  });
}

function reportRetractedEvidenceImpactImpl({ evidence }, context) {
  return context.edit(evidence, async graph => {
    const ev = await graph.read(evidence);
    if (ev.properties.status !== 'retracted') return evidence;

    const [rels, prefs, decs, comms, tasks, events, subs, mediaItems] = await Promise.all([
      graph.follow(evidence, 'supportedRelationships'),
      graph.follow(evidence, 'supportedPreferences'),
      graph.follow(evidence, 'supportedDecisions'),
      graph.follow(evidence, 'supportedCommitments'),
      graph.follow(evidence, 'supportedTasks'),
      graph.follow(evidence, 'supportedEvents'),
      graph.follow(evidence, 'supportedSubscriptions'),
      graph.follow(evidence, 'supportedMediaWatchItems'),
    ]);

    const affectedLines = [];
    for (const r of rels.filter(x => x.properties.status === 'active' || x.properties.status === 'candidate')) {
      affectedLines.push(`- [关系] ${r.properties.title} (${r.properties.status})`);
    }
    for (const p of prefs.filter(x => x.properties.status === 'active' || x.properties.status === 'candidate')) {
      affectedLines.push(`- [偏好] ${p.properties.title} (${p.properties.status})`);
    }
    for (const d of decs.filter(x => x.properties.status === 'adopted')) {
      affectedLines.push(`- [决定] ${d.properties.title}`);
    }
    for (const c of comms.filter(x => Boolean(x.properties.isOpen))) {
      affectedLines.push(`- [承诺] ${c.properties.title} (${c.properties.status})`);
    }
    for (const t of tasks.filter(x => Boolean(x.properties.isOpen))) {
      affectedLines.push(`- [任务] ${t.properties.title} (${t.properties.status})`);
    }
    for (const e of events.filter(x => !EVENT_TERMINAL.has(x.properties.status))) {
      affectedLines.push(`- [活动] ${e.properties.title} (${e.properties.status})`);
    }
    for (const s of subs.filter(x => !['cancelled', 'resolved'].includes(x.properties.status))) {
      affectedLines.push(`- [订阅] ${s.properties.serviceName} (${s.properties.status})`);
    }
    for (const m of mediaItems.filter(x => !['completed', 'dropped'].includes(x.properties.watchStatus))) {
      affectedLines.push(`- [追剧] ${m.properties.title} (${m.properties.watchStatus})`);
    }

    if (affectedLines.length === 0) return evidence;

    const syncKey = slugKey(`retract-impact-${ev.ref.id}`, 'retract');
    const recId = makeId('psync-', syncKey);
    const recRef = ref('ExternalSyncRecord', recId);
    const [prior] = await graph.queryAll({ type: 'ExternalSyncRecord', where: { id: recId } });
    if (prior) return evidence;

    const allowedUser = process.env.PERSONAL_SELF_FEISHU_USER_ID || SELF_FEISHU_USER_ID;
    const markdown = [
      `⚠️ **证据已撤回，以下活跃记录需复核**`,
      `- 证据：${ev.properties.title}（${ev.ref.id}）`,
      `- 撤回原因：${ev.properties.retractionReason ?? '未注明'}`,
      ``,
      `**受影响的活跃记录（${affectedLines.length} 项）**：`,
      ...affectedLines.slice(0, 15),
    ].join('\n');
    const payloadObj = { userId: allowedUser, markdown };

    await graph.create(
      recRef,
      withCreateTimestamps(
        {
          id: recId,
          title: `证据撤回复核提醒：${ev.properties.title}`.slice(0, 200),
          dedupeKey: syncKey,
          connector: 'feishu_im',
          operation: 'self_notify',
          governanceTier: 'tier1_auto',
          status: 'queued',
          targetSummary: `本人飞书自提醒：证据 ${ev.ref.id} 撤回影响 ${affectedLines.length} 项活跃记录`.slice(0, 240),
          payloadJson: JSON.stringify(payloadObj),
          rationale: ev.properties.retractionReason ?? 'Evidence retracted impact alert',
          requestedBy: actorId(context),
          accessScope: 'PRIVATE',
        },
        context,
      ),
    );

    if (typeof context.deferEffect === 'function' && !context.scenarioEvaluation) {
      context.deferEffect({
        name: `psync_${recId}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64),
        handler: 'FeishuConnectorEffectV2',
        payload: {
          syncRecordId: recId,
          connector: 'feishu_im',
          operation: 'self_notify',
          governanceTier: 'tier1_auto',
          args: payloadObj,
          callback: buildPersonalCallbackMeta(recId),
        },
      });
    }
    return evidence;
  });
}

// 每批按来源 ID 回填。不同层次使用各自的对象类型和可读范围，不能把同 ID 的关联混在一起。
const RELATION_SOURCE_BATCH_SIZE = 512;

async function relationshipOptions(objects, type, refs) {
  const scopes = objects.readScopesForTypes([type]);
  if (scopes.length === 1 && typeof objects.batchCheckLiveReadable !== 'function') return {};
  const remaining = new Map(refs.map(r => [r.id, r]));
  const sourceOwners = new Map();
  for (const scope of scopes) {
    const scoped = scopes.length === 1 ? objects : objects.withAllowedScopes([scope]);
    // 优先使用与 read 相同的可读性检查，已存在但无权读取的对象不能降级为另一来源。
    let visible;
    if (typeof scoped.batchCheckLiveReadable === 'function') {
      const readable = await scoped.batchCheckLiveReadable([...remaining.values()]);
      visible = [...remaining.keys()].filter(id => readable.has(JSON.stringify([type, id])));
    } else {
      const rows = await scoped.queryAmong({ type }, [...remaining.keys()]);
      visible = rows.map(r => r.ref.id);
    }
    for (const id of visible) {
      if (remaining.delete(id)) sourceOwners.set(id, scope);
    }
    if (!remaining.size) break;
  }
  if (remaining.size) throw new Error(type + ' 来源已变更，请重新查询');
  // 单范围由 followBatch 在读取关联时再次应用来源的行策略。
  return scopes.length === 1 ? {} : { sourcesVerified: true, sourceOwners };
}

// 范围受限的子图不经过外层引擎的在途登记。查询失败时等待同组读取结束，
// 各层共用第一次失败，避免后到的错误在等待期间覆盖原始原因。
function relationshipGroup() {
  let firstFailure;
  return async reads => {
    try {
      return await Promise.all(reads);
    } catch (error) {
      firstFailure ??= { error };
      await Promise.allSettled(reads);
      throw firstFailure.error;
    }
  };
}

// 原有独立查询保留失败即返回的行为，只有日简报会向这些分支传入同一组等待逻辑。
const joinNormally = reads => Promise.all(reads);

// 参与人属性已由引擎脱敏。只接受与本批可见目标逐项相符的边，不跨来源按人员 ID 合并。
function validParticipantBatch(group, bySource, edgesBySource) {
  if (!(bySource instanceof Map) || !(edgesBySource instanceof Map)
    || bySource.size !== group.length || edgesBySource.size !== group.length) return false;
  const record = value => value !== null && typeof value === 'object'
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
  for (const { id } of group) {
    const targets = bySource.get(id);
    const edges = edgesBySource.get(id);
    if (!Array.isArray(targets) || !Array.isArray(edges) || edges.length !== targets.length) return false;
    const seen = new Set();
    for (let i = 0; i < targets.length; i++) {
      const person = targets[i];
      const edge = edges[i];
      if (!record(person) || !record(person.ref) || person.ref.type !== 'Person'
        || typeof person.ref.id !== 'string' || !person.ref.id || seen.has(person.ref.id)
        || !Number.isSafeInteger(person.revision) || person.revision < 0 || !record(person.properties)
        || !record(edge) || !isDeepStrictEqual(edge.target, person)) return false;
      seen.add(person.ref.id);
      const props = edge.properties;
      if (!record(props) || Object.hasOwn(props, 'id') || Object.hasOwn(props, 'name')) return false;
      for (const key of ['role', 'responsibility', 'joinedAt', 'active']) {
        if (Object.hasOwn(props, key) && props[key] !== null
          && typeof props[key] !== (key === 'active' ? 'boolean' : 'string')) return false;
      }
    }
  }
  return true;
}

async function readRelationships(objects, joinReads, type, rows, links, edgeLink) {
  const refs = [...new Map(rows.map(r => [r.ref.id, r.ref])).values()];
  const related = new Map(refs.map(r => [r.id, {}]));
  const batch = typeof objects.followBatch === 'function';
  for (let i = 0; i < refs.length; i += RELATION_SOURCE_BATCH_SIZE) {
    const group = refs.slice(i, i + RELATION_SOURCE_BATCH_SIZE);
    const options = batch && await relationshipOptions(objects, type, group);
    let needDetails = batch && Boolean(edgeLink);
    await joinReads(links.map(async link => {
      if (!batch) {
        return joinReads(group.map(async r => {
          related.get(r.id)[link] = link === edgeLink ? await objects.readLinks(r, link) : await objects.follow(r, link);
        }));
      }
      const result = await objects.followBatch(
        group, link, type, type, link === edgeLink ? { ...options, includeLinkProperties: true } : options,
      );
      if (result.truncated !== false) throw new Error(type + ' 关联结果不完整：' + link);
      const { bySource } = result;
      if (link === 'identities' && (!(bySource instanceof Map) || bySource.size !== group.length)) {
        throw new Error('身份关联来源不完整');
      }
      if (link === edgeLink && 'edgesBySource' in result) {
        const { edgesBySource } = result;
        if (!validParticipantBatch(group, bySource, edgesBySource)) throw new Error('事项参与人关联结果不一致，请重新查询');
        for (const r of group) related.get(r.id)[link] = edgesBySource.get(r.id);
        needDetails = false;
        return;
      }
      for (const r of group) {
        const targets = bySource.get(r.id);
        if (!Array.isArray(targets)) throw new Error(type + ' 关联缺少来源：' + link);
        related.get(r.id)[link] = targets;
      }
    }));
    if (needDetails) {
      // 旧版或当前范围不支持批量边属性时，非空关联仍逐项核验可见目标。
      await joinReads(group.map(async r => {
        const entry = related.get(r.id);
        if (!entry[edgeLink].length) return;
        const edges = await objects.readLinks(r, edgeLink);
        if (!isDeepStrictEqual(edges.map(edge => edge.target), entry[edgeLink])) {
          throw new Error('事项参与人已变更，请重新查询');
        }
        entry[edgeLink] = edges;
      }));
    }
  }
  return related;
}

async function getActiveMattersPortfolio({ includeClosed = false } = {}, { objects }, joinReads = relationshipGroup()) {
  const allMatters = await objects.queryAll(
    includeClosed ? { type: 'Matter' } : { type: 'Matter', where: { isOpen: true } },
  );
  const selected = includeClosed
    ? allMatters
    : allMatters.filter(m => Boolean(m.properties.isOpen) && !MATTER_TERMINAL.has(m.properties.status));

  const related = await readRelationships(
    objects, joinReads, 'Matter', selected, ['participants', 'decisions', 'commitments', 'tasks', 'events'], 'participants',
  );
  const groups = selected.map(m => {
    const linked = related.get(m.ref.id);
    return {
      matter: m,
      linked,
      waiting: linked.commitments.filter(c => c.properties.isOpen && c.properties.direction === 'to_self'),
      adopted: linked.decisions.filter(d => d.properties.status === 'adopted'),
    };
  });
  const [promisors, spawned] = await joinReads([
    readRelationships(objects, joinReads, 'Commitment', groups.flatMap(g => g.waiting), ['promisedBy']),
    readRelationships(objects, joinReads, 'Decision', groups.flatMap(g => g.adopted), ['spawnedCommitments', 'spawnedTasks', 'spawnedEvents']),
  ]);
  const enriched = groups.map(({ matter: m, linked, waiting, adopted }) => {
    const participants = linked.participants.map(pl => ({
      id: pl.target.ref.id,
      name: pl.target.properties.name,
      ...(pl.properties ?? {}),
    }));
    const waitingOnOthers = waiting.map(c => {
      const [promisor] = promisors.get(c.ref.id).promisedBy;
      return {
        commitmentId: c.ref.id,
        title: c.properties.title,
        deliverable: c.properties.deliverable,
        dueAt: c.properties.dueAt ?? null,
        waitingOnPerson: promisor ? promisor.properties.name : 'unknown',
      };
    });
    const myOpenCommitments = linked.commitments
      .filter(c => c.properties.isOpen && c.properties.direction === 'by_self')
      .map(c => c.properties);
    const adoptedDecisions = adopted.map(d => {
      const children = spawned.get(d.ref.id);
      return {
        ...d.properties,
        spawnedCommitmentIds: children.spawnedCommitments.map(x => x.ref.id),
        spawnedTaskIds: children.spawnedTasks.map(x => x.ref.id),
        spawnedEventIds: children.spawnedEvents.map(x => x.ref.id),
      };
    });
    return {
      ...m.properties,
      revision: m.revision,
      participants,
      adoptedDecisions,
      openTasks: linked.tasks.filter(t => t.properties.isOpen).map(t => t.properties),
      waitingOnOthers,
      myOpenCommitments,
      upcomingEvents: linked.events
        .filter(ev => !EVENT_TERMINAL.has(ev.properties.status))
        .map(ev => ev.properties),
    };
  });

  return {
    count: enriched.length,
    matters: enriched,
  };
}

async function inspectEvidenceImpact({ evidenceId }, { objects }) {
  const ev = await objects.read(ref('Evidence', evidenceId));
  const [rels, prefs, decs, comms, tasks, events, subs, mediaItems] = await Promise.all([
    objects.follow(ev.ref, 'supportedRelationships'),
    objects.follow(ev.ref, 'supportedPreferences'),
    objects.follow(ev.ref, 'supportedDecisions'),
    objects.follow(ev.ref, 'supportedCommitments'),
    objects.follow(ev.ref, 'supportedTasks'),
    objects.follow(ev.ref, 'supportedEvents'),
    objects.follow(ev.ref, 'supportedSubscriptions'),
    objects.follow(ev.ref, 'supportedMediaWatchItems'),
  ]);
  return {
    evidence: { ...ev.properties, revision: ev.revision },
    supportedRelationships: rels.map(r => r.properties),
    supportedPreferences: prefs.map(p => p.properties),
    supportedDecisions: decs.map(d => d.properties),
    supportedCommitments: comms.map(c => c.properties),
    supportedTasks: tasks.map(t => t.properties),
    supportedEvents: events.map(e => e.properties),
    supportedSubscriptions: subs.map(s => s.properties),
    supportedMediaWatchItems: mediaItems.map(m => m.properties),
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
    originDecision,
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
      await assertLinkedMattersCompatible(graph, commRef, matter);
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
    await bindExecutionLinks(graph, commRef, {
      originDecision, evidenceRefs, matter, supportRole: 'establishment',
    });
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
  {
    commitment,
    expectedRevision,
    fulfillmentSummary,
    fulfilledAt,
    attestationMode,
    evidenceRefs = [],
  },
  context,
) {
  const cleanSummary = String(fulfillmentSummary ?? '').trim();
  if (!cleanSummary) {
    throw new Error('履行承诺（FulfillCommitment）必须提供非空的履约说明 fulfillmentSummary');
  }
  const hasExternalEvidence = Array.isArray(evidenceRefs) && evidenceRefs.length > 0;
  const resolvedMode = attestationMode ?? (hasExternalEvidence ? 'evidence_backed' : 'user_self_report');
  if (resolvedMode === 'evidence_backed' && !hasExternalEvidence) {
    throw new Error(
      'evidence_backed 模式履行承诺必须提供至少一条实际履约 Evidence；若为本人线下自述履约确认，请使用 attestationMode="user_self_report" 或省略 evidenceRefs',
    );
  }
  return context.edit(commitment, async graph => {
    const row = await graph.read(commitment);
    const ts = fulfilledAt ?? nowIso(context);
    await graph.edit(
      commitment,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'fulfilled',
          isOpen: false,
          fulfilledAt: ts,
          fulfillmentSummary: cleanSummary,
        },
        context,
      ),
    );
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'CommitmentSupportedByEvidence', 'evidence', commitment, evRef, {
        supportRole: 'fulfillment',
      });
    }
    if (resolvedMode === 'user_self_report') {
      const excerpt = `[本人自述履约确认] ${cleanSummary}`.slice(0, 8000);
      const excerptHash = createHash('sha256').update(excerpt).digest('hex');
      const evDedupe = slugKey(
        `self-attest-${String(commitment.id).slice(0, 60)}-${excerptHash.slice(0, 12)}`,
        'self-attest',
      );
      const evId = makeId('ev-', evDedupe);
      const evRef = ref('Evidence', evId);
      const [existingEv] = await graph.queryAll({ type: 'Evidence', where: { id: evId } });
      if (!existingEv) {
        await graph.create(
          evRef,
          withCreateTimestamps(
            {
              id: evId,
              title: `自述履约确认：${row.properties.title ?? commitment.id}`.slice(0, 240),
              dedupeKey: evDedupe,
              sourceRef: {
                sourceSystem: 'manual',
                externalId: `self-attestation:${commitment.id}:${excerptHash.slice(0, 12)}`.slice(0, 200),
                locator: `user_self_report://${actorId(context)}/${commitment.id}`.slice(0, 500),
                capturedAt: ts,
              },
              excerpt,
              excerptHash,
              observedAt: ts,
              status: 'active',
              accessScope: row.properties.accessScope ?? 'PRIVATE',
            },
            context,
          ),
        );
      }
      await ensureLink(graph, 'CommitmentSupportedByEvidence', 'evidence', commitment, evRef, {
        supportRole: 'self_attestation',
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

const FEISHU_TASK_GUID_IN_TEXT_RE =
  /(?:feishu:\/\/task\/|client\/todo\/(?:task|detail)\?[^\s]*?\bguid=|\bguid=)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i;

function createTaskImpl(
  {
    dedupeKey,
    title,
    description,
    status = 'todo',
    priority = 'normal',
    dueAt,
    externalTaskId,
    sourceChannel = 'manual',
    accessScope = 'PRIVATE',
    matter,
    originDecision,
    evidenceRefs = [],
    preparedEvent,
    supportedCommitments = [],
  },
  context,
) {
  const cleanTitle = assertNotCompanyPrefixed(title);
  const extractedFromDesc =
    !externalTaskId && sourceChannel === 'feishu_task' && typeof description === 'string'
      ? description.match(FEISHU_TASK_GUID_IN_TEXT_RE)?.[1]?.toLowerCase()
      : undefined;
  const cleanExternalTaskId = externalTaskId
    ? String(externalTaskId).trim()
    : extractedFromDesc;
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
            externalTaskId: cleanExternalTaskId,
            sourceChannel,
            accessScope,
          },
          context,
        ),
      );
    } else {
      await assertLinkedMattersCompatible(graph, taskRef, matter);
      await graph.edit(
        taskRef,
        prior.revision,
        withUpdatedAt(
          {
            title: cleanTitle,
            description: description ?? prior.properties.description,
            priority: priority ?? prior.properties.priority,
            dueAt: dueAt ?? prior.properties.dueAt,
            externalTaskId: cleanExternalTaskId ?? prior.properties.externalTaskId,
            accessScope: accessScope ?? prior.properties.accessScope,
          },
          context,
        ),
      );
    }

    if (matter) {
      await ensureSingleTargetLink(graph, 'TaskForMatter', 'matter', taskRef, matter);
    }
    await bindExecutionLinks(graph, taskRef, { originDecision, evidenceRefs, matter });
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

function batchArchiveTasksImpl(
  { items = [], terminalStatus = 'dropped', defaultReason },
  context,
) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('BatchArchiveTasks 至少需要提供 1 条待归档任务');
  }
  const seen = new Set();
  for (const entry of items) {
    const tid = entry?.task?.id;
    if (!tid || seen.has(tid)) {
      throw new Error(`BatchArchiveTasks 包含重复或无效的任务 ID: ${String(tid ?? '')}`);
    }
    seen.add(tid);
  }
  const primaryRef = items[0].task;
  return context.edit(primaryRef, async graph => {
    const ts = nowIso(context);
    const tag = terminalStatus === 'done' ? '[批量完成]' : '[批量归档]';
    for (const entry of items) {
      const row = await graph.read(entry.task);
      if (TASK_TERMINAL.has(row.properties.status)) {
        throw new Error(`任务 ${entry.task.id} 已处于终态 (${row.properties.status})，不可重复归档`);
      }
      const note = entry.reason ?? defaultReason;
      const nextDesc = appendBoundedNote(row.properties.description, tag, note);
      await graph.edit(
        entry.task,
        entry.expectedRevision,
        withUpdatedAt(
          {
            status: terminalStatus,
            isOpen: false,
            ...(terminalStatus === 'done' ? { completedAt: ts } : {}),
            description: nextDesc,
          },
          context,
        ),
      );
    }
    return primaryRef;
  });
}

const FLIGHT_CODE_RE = /\b([A-Z][A-Z0-9]\d{3,4})\b/g;
const FLIGHT_CONTEXT_RE =
  /航班|起飞|起飛|抵达|抵達|落地|浦东|浦東|虹桥|虹橋|香港国际机场|机场|機場|国泰|國泰|东航|東航|南航|国航|國航|吉祥|春秋|华航|華航|长荣|長榮|航站楼|航站樓|\bT[1-4]\b|电子客票|電子客票|机票|機票|值机|值機|登机|登機|flight|boarding|e-?ticket|\b(?:PVG|SHA|HKG|TPE|TSA|PEK|PKX|CAN|SZX|CTU|TFU|NRT|HND|SIN|BKK|KIX|ICN|MFM|KHH)\b/iu;
const IATA_ROUTE_RE = /\b([A-Z]{3})\s*(?:→|->|—|-|to)\s*([A-Z]{3})\b/u;

function normalizeFlightCode(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, '');
  return /^[A-Z][A-Z0-9]\d{3,4}$/.test(cleaned) ? cleaned : null;
}

function extractFlightIdentity(props = {}) {
  const explicit = normalizeFlightCode(props.flightNumber);
  if (explicit) {
    return {
      flightNumber: explicit,
      carrierCode: props.carrierCode || explicit.slice(0, 2),
      departureAirport: props.departureAirport ?? null,
      arrivalAirport: props.arrivalAirport ?? null,
    };
  }
  const combined = `${props.title ?? ''} ${props.locationText ?? ''} ${props.notes ?? ''}`;
  const isTravelKind = props.eventKind === 'personal_travel';
  if (!isTravelKind && !FLIGHT_CONTEXT_RE.test(combined)) return null;
  const matches = [...combined.toUpperCase().matchAll(FLIGHT_CODE_RE)].map(m => m[1]);
  // Filter out common non-flight patterns like T1/T2 or 2026 years (already excluded by leading letter)
  const code = matches.find(c => !/^V\d{3,4}$/.test(c));
  if (!code) return null;
  const route = combined.match(IATA_ROUTE_RE);
  return {
    flightNumber: code,
    carrierCode: props.carrierCode || code.slice(0, 2),
    departureAirport: props.departureAirport ?? (route ? route[1] : null),
    arrivalAirport: props.arrivalAirport ?? (route ? route[2] : null),
  };
}

async function hasMatchingFlightArrivalEvidence(graph, eventRef, row, flightNumber) {
  if (
    row.properties.arrivalVerificationState === 'verified_arrived' &&
    typeof row.properties.actualArrivalAt === 'string' &&
    Number.isFinite(Date.parse(row.properties.actualArrivalAt))
  ) {
    const activeCode = normalizeFlightCode(row.properties.flightNumber) ?? flightNumber;
    if (!flightNumber || activeCode === flightNumber) return true;
  }
  const linked = await graph.readLinks(eventRef, 'evidence').catch(() => []);
  return linked.some(edge => {
    const evProps = edge?.target?.properties;
    if (!evProps || evProps.status !== 'active') return false;
    const role = edge?.properties?.supportRole;
    if (role !== 'arrival_verification') return false;
    const text = `${evProps.title ?? ''} ${evProps.excerpt ?? ''}`.toUpperCase();
    return (!flightNumber || text.includes(flightNumber)) && /(ARRIVED|已抵达|已抵達|实际抵达|實際抵達|ATA)/i.test(text);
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
    basisKind = 'observed',
    timeStatus,
    locationStatus,
    calendarSyncState = 'pending',
    calendarProvider,
    externalCalendarEventId,
    sourceChannel = 'manual',
    sourceMessageId,
    sourceOccurredAt,
    flightNumber,
    carrierCode,
    departureAirport,
    arrivalAirport,
    notes,
    accessScope = 'PRIVATE',
    matter,
    originDecision,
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
  const initialRef = ref('Event', evId);
  const resolvedTimeStatus = timeStatus ?? (status === 'confirmed' ? 'confirmed' : 'tentative');
  const resolvedLocStatus =
    locationStatus ?? (venue?.placeName || locationText ? 'confirmed' : 'tbd');
  const flightInfo = extractFlightIdentity({
    title: cleanTitle,
    eventKind,
    locationText: locationText ?? venue?.placeName,
    notes,
    flightNumber,
    carrierCode,
    departureAirport,
    arrivalAirport,
  });

  return context.edit(initialRef, async graph => {
    let [prior] = await graph.queryAll({ type: 'Event', where: { id: evId } });
    // Stable sourceMessageId dedupe: replay of the exact same source message must bind to
    // the original Event (and never resurrect a terminal Event or spawn a duplicate).
    if (!prior && sourceMessageId) {
      const bySource = await graph.queryAll({ type: 'Event', where: { sourceMessageId } });
      if (bySource.length > 0) {
        prior = bySource.find(r => EVENT_TERMINAL.has(r.properties.status)) ?? bySource[0];
      }
    }
    if (!prior && externalCalendarEventId) {
      const byExternal = await graph.queryAll({ type: 'Event', where: { externalCalendarEventId } });
      if (byExternal.length > 0) {
        prior = byExternal.find(r => !EVENT_TERMINAL.has(r.properties.status)) ?? byExternal[0];
      }
    }
    const targetRef = prior?.ref ?? initialRef;
    if (prior && EVENT_TERMINAL.has(prior.properties.status)) {
      return targetRef;
    }
    if (!prior) {
      await graph.create(
        targetRef,
        withCreateTimestamps(
          {
            id: targetRef.id,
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
            basisKind,
            timeStatus: resolvedTimeStatus,
            locationStatus: resolvedLocStatus,
            calendarSyncState,
            calendarProvider,
            externalCalendarEventId,
            rescheduleCount: 0,
            sourceChannel,
            ...(sourceMessageId ? { sourceMessageId } : {}),
            ...(sourceOccurredAt ? { sourceOccurredAt } : {}),
            ...(flightInfo
              ? {
                  flightNumber: flightInfo.flightNumber,
                  carrierCode: flightInfo.carrierCode,
                  ...(flightInfo.departureAirport ? { departureAirport: flightInfo.departureAirport } : {}),
                  ...(flightInfo.arrivalAirport ? { arrivalAirport: flightInfo.arrivalAirport } : {}),
                  arrivalVerificationState: 'pending_verification',
                }
              : { arrivalVerificationState: 'not_applicable' }),
            notes,
            accessScope,
          },
          context,
        ),
      );
    } else {
      await assertLinkedMattersCompatible(graph, targetRef, matter);
      const windowChanged =
        prior.properties.window?.startAt !== window.startAt ||
        prior.properties.window?.endAt !== window.endAt;
      const flightChanged =
        Boolean(flightInfo?.flightNumber) &&
        prior.properties.flightNumber &&
        prior.properties.flightNumber !== flightInfo.flightNumber;
      const nextSyncState =
        (windowChanged || flightChanged) && prior.properties.calendarSyncState === 'synced'
          ? 'pending'
          : (calendarSyncState ?? prior.properties.calendarSyncState);
      await graph.edit(
        targetRef,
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
            basisKind: basisKind ?? prior.properties.basisKind ?? 'observed',
            timeStatus: timeStatus ?? prior.properties.timeStatus,
            locationStatus: locationStatus ?? prior.properties.locationStatus,
            calendarSyncState: nextSyncState,
            calendarProvider: calendarProvider ?? prior.properties.calendarProvider,
            externalCalendarEventId: externalCalendarEventId ?? prior.properties.externalCalendarEventId,
            sourceMessageId: sourceMessageId ?? prior.properties.sourceMessageId,
            sourceOccurredAt: sourceOccurredAt ?? prior.properties.sourceOccurredAt,
            ...(flightInfo
              ? {
                  flightNumber: flightInfo.flightNumber,
                  carrierCode: flightInfo.carrierCode,
                  departureAirport: flightInfo.departureAirport ?? prior.properties.departureAirport,
                  arrivalAirport: flightInfo.arrivalAirport ?? prior.properties.arrivalAirport,
                  arrivalVerificationState: flightChanged
                    ? 'rebound_pending_verification'
                    : (prior.properties.arrivalVerificationState ?? 'pending_verification'),
                }
              : {}),
            rescheduleCount:
              (prior.properties.rescheduleCount ?? 0) + (windowChanged || flightChanged ? 1 : 0),
            notes: notes ?? prior.properties.notes,
            accessScope: accessScope ?? prior.properties.accessScope,
          },
          context,
        ),
      );
    }

    if (matter) {
      await ensureSingleTargetLink(graph, 'EventConcernsMatter', 'matter', targetRef, matter);
    }
    await bindExecutionLinks(graph, targetRef, {
      originDecision, evidenceRefs, matter, supportRole: status === 'confirmed' ? 'confirmation' : 'proposal',
    });
    if (allocatedTask) {
      await ensureSingleTargetLink(graph, 'EventAllocatesTaskTime', 'allocatedTask', targetRef, allocatedTask);
    }
    for (const part of participants) {
      await ensureLink(graph, 'EventInvolvesPerson', 'participants', targetRef, part.person, {
        attendanceStatus: part.attendanceStatus ?? 'confirmed',
        role: part.role ?? 'participant',
      });
    }
    return targetRef;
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

// 跟原生 dueAt 一样，在受锁的对象写事务里读取数据库时钟。调用者只能把判断时间往前收紧。
async function eventClockMillis(graph) {
  if (!graph.client || graph.client === graph.db?.pool) throw new Error('缺少日程动作事务');
  const { rows } = await graph.db.query(
    'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms', [], graph.client,
  );
  const ms = Number(rows[0]?.ms);
  if (rows.length !== 1 || rows[0].ms == null || !Number.isSafeInteger(ms)) throw new Error('日程数据库时间无效');
  return ms;
}

function completeEventIfPastImpl(
  { event, expectedRevision, graceMinutes = 30, referenceTime, notes },
  context,
) {
  return context.edit(event, async graph => {
    const row = await graph.read(event);
    if (row.properties.status !== 'confirmed') {
      return event;
    }
    const end = row.properties.window?.endAt ?? '';
    // Date.parse 截去毫秒以下精度，向上取整，避免早于数据库触发边界。
    const endMs = Date.parse(end) + (/\.\d{3}\d*[1-9]\d*(?:Z|[+-])/.test(end) ? 1 : 0);
    const clockMs = context.scenarioEvaluation ? Date.parse(nowIso(context)) : await eventClockMillis(graph);
    const requested = referenceTime == null ? clockMs : Date.parse(referenceTime);
    const nowMs = context.scenarioEvaluation ? requested : Math.min(clockMs, requested);
    const cutoffMs = nowMs - Math.max(0, Number(graceMinutes ?? 30)) * 60_000;
    if (!Number.isFinite(endMs) || !Number.isFinite(nowMs) || endMs > cutoffMs) {
      // Future or ongoing event: intentionally left untouched.
      return event;
    }
    const flight = extractFlightIdentity(row.properties);
    if (flight) {
      const arrivalVerified = await hasMatchingFlightArrivalEvidence(graph, event, row, flight.flightNumber);
      if (!arrivalVerified) {
        const pendingMarker = `[待核航班抵达] ${flight.flightNumber}`;
        const alreadyMarked =
          row.properties.arrivalVerificationState === 'pending_verification' &&
          row.properties.flightNumber === flight.flightNumber &&
          String(row.properties.notes ?? '').includes(pendingMarker);
        if (alreadyMarked) {
          return event;
        }
        await graph.edit(
          event,
          expectedRevision,
          {
            status: 'confirmed',
            flightNumber: row.properties.flightNumber ?? flight.flightNumber,
            carrierCode: row.properties.carrierCode ?? flight.carrierCode,
            ...(flight.departureAirport && !row.properties.departureAirport ? { departureAirport: flight.departureAirport } : {}),
            ...(flight.arrivalAirport && !row.properties.arrivalAirport ? { arrivalAirport: flight.arrivalAirport } : {}),
            arrivalVerificationState: 'pending_verification',
            notes: appendBoundedNote(
              row.properties.notes,
              pendingMarker,
              `计划抵达时间（${row.properties.window?.endAt}）已过，尚无承运航班 ${flight.flightNumber} 实际抵达证据，保持 confirmed 待核（不按时间自动结案）`,
            ),
            updatedAt: new Date(clockMs).toISOString(),
          },
        );
        return event;
      }
      const verifiedNote = notes ?? `已核实承运航班 ${flight.flightNumber} 抵达证据，自动转为 completed`;
      await graph.edit(
        event,
        expectedRevision,
        {
          status: 'completed',
          arrivalVerificationState: 'verified_arrived',
          calendarSyncState: row.properties.externalCalendarEventId ? 'pending' : row.properties.calendarSyncState,
          notes: appendBoundedNote(row.properties.notes, '[航班抵达完结]', verifiedNote),
          updatedAt: new Date(clockMs).toISOString(),
        },
      );
      return event;
    }
    const autoNote = notes ?? `活动结束时间（${row.properties.window?.endAt}）已过，自动转为 completed`;
    await graph.edit(
      event,
      expectedRevision,
      {
        status: 'completed',
        notes: appendBoundedNote(row.properties.notes, '[自动完结]', autoNote),
        updatedAt: new Date(clockMs).toISOString(),
      },
    );
    return event;
  });
}

function verifyFlightArrivalImpl(
  {
    event,
    expectedRevision,
    flightNumber,
    departureDate,
    provider = 'variflight',
    flightStatus,
    origin,
    destination,
    actualDepartureAt,
    actualArrivalAt,
    estimatedArrivalAt,
    observedAt,
    evidenceSummary,
    evidenceRefs = [],
  },
  context,
) {
  const normalizedCode = normalizeFlightCode(flightNumber);
  if (!normalizedCode) {
    throw new Error(`VerifyFlightArrival 航班号格式无效: ${flightNumber}`);
  }
  return context.edit(event, async graph => {
    const row = await graph.read(event);
    if (EVENT_TERMINAL.has(row.properties.status)) {
      throw new Error(`活动 ${event.id} 已处于终态 (${row.properties.status})，如需修正航班请调用 CorrectEventFlight`);
    }
    const ts = observedAt && Number.isFinite(Date.parse(observedAt)) ? observedAt : nowIso(context);
    const activeFlight = extractFlightIdentity(row.properties);
    const flightMatches = !activeFlight || activeFlight.flightNumber === normalizedCode;
    const validAta = typeof actualArrivalAt === 'string' && Number.isFinite(Date.parse(actualArrivalAt));

    const summary =
      String(evidenceSummary ?? '').trim() ||
      `[${provider}] 航班 ${normalizedCode}${departureDate ? ` (${departureDate})` : ''}` +
        `${origin && destination ? ` ${origin}→${destination}` : ''} 状态=${flightStatus}` +
        `${actualDepartureAt ? ` ATD=${actualDepartureAt}` : ''}` +
        `${validAta ? ` ATA=${actualArrivalAt}` : estimatedArrivalAt ? ` ETA=${estimatedArrivalAt}` : ''}`;
    const excerptHash = createHash('sha256').update(summary).digest('hex');
    const evDedupe = `flt-${event.id.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 48)}-${normalizedCode}-${excerptHash.slice(0, 12)}`;
    const evId = makeId('ev-', evDedupe);
    const evRef = ref('Evidence', evId);
    const [existingEv] = await graph.queryAll({ type: 'Evidence', where: { id: evId } });
    if (!existingEv) {
      await graph.create(
        evRef,
        withCreateTimestamps(
          {
            id: evId,
            title: `航班动态核验：${normalizedCode} (${flightStatus})`.slice(0, 240),
            dedupeKey: evDedupe,
            sourceRef: {
              sourceSystem: provider === 'variflight' ? 'variflight' : 'flight_status',
              externalId: `${provider}:${normalizedCode}:${departureDate || ts.slice(0, 10)}:${excerptHash.slice(0, 12)}`.slice(0, 200),
              locator: `flight-status://${provider}/${normalizedCode}/${departureDate || ts.slice(0, 10)}`.slice(0, 500),
              capturedAt: ts,
            },
            excerpt: summary.slice(0, 4000),
            excerptHash,
            observedAt: ts,
            status: 'active',
            accessScope: row.properties.accessScope ?? 'PRIVATE',
          },
          context,
        ),
      );
    }
    await ensureLink(graph, 'EventSupportedByEvidence', 'evidence', event, evRef, {
      supportRole: 'arrival_verification',
    });
    for (const extraRef of evidenceRefs) {
      await ensureLink(graph, 'EventSupportedByEvidence', 'evidence', event, extraRef, {
        supportRole: 'arrival_verification',
      });
    }

    if (!flightMatches) {
      await graph.edit(
        event,
        expectedRevision,
        withUpdatedAt(
          {
            arrivalVerificationState: 'flight_disrupted',
            notes: appendBoundedNote(
              row.properties.notes,
              '[航班班次冲突待核]',
              `事件绑定班次 ${activeFlight.flightNumber} 与核验班次 ${normalizedCode} 不一致，禁止自动结案，请通过 CorrectEventFlight 原地改绑`,
            ),
          },
          context,
        ),
      );
      return event;
    }

    if (flightStatus === 'arrived' && validAta) {
      await graph.edit(
        event,
        expectedRevision,
        withUpdatedAt(
          {
            status: 'completed',
            flightNumber: normalizedCode,
            carrierCode: normalizedCode.slice(0, 2),
            departureAirport: origin ?? row.properties.departureAirport ?? activeFlight?.departureAirport,
            arrivalAirport: destination ?? row.properties.arrivalAirport ?? activeFlight?.arrivalAirport,
            arrivalVerificationState: 'verified_arrived',
            actualArrivalAt,
            calendarSyncState: row.properties.externalCalendarEventId ? 'pending' : row.properties.calendarSyncState,
            notes: appendBoundedNote(
              row.properties.notes,
              '[航班抵达核验完结]',
              `${summary}（已凭实际抵达证据自动完结）`,
            ),
          },
          context,
        ),
      );
      return event;
    }

    const nextVerificationState = ['cancelled', 'diverted', 'returned', 'delayed'].includes(flightStatus)
      ? 'flight_disrupted'
      : 'pending_verification';
    await graph.edit(
      event,
      expectedRevision,
      withUpdatedAt(
        {
          flightNumber: normalizedCode,
          carrierCode: normalizedCode.slice(0, 2),
          departureAirport: origin ?? row.properties.departureAirport ?? activeFlight?.departureAirport,
          arrivalAirport: destination ?? row.properties.arrivalAirport ?? activeFlight?.arrivalAirport,
          arrivalVerificationState: nextVerificationState,
          notes: appendBoundedNote(
            row.properties.notes,
            nextVerificationState === 'flight_disrupted' ? '[航班异常待核]' : '[航班未抵达待核]',
            `${summary}（未达完结条件，保持 ${row.properties.status}）`,
          ),
        },
        context,
      ),
    );
    return event;
  });
}

function correctEventFlightImpl(
  {
    event,
    expectedRevision,
    newFlightNumber,
    reason,
    title,
    window,
    departureAirport,
    arrivalAirport,
    locationText,
    arrivalVerified = false,
    actualArrivalAt,
    provider = 'variflight',
    evidenceSummary,
    evidenceRefs = [],
  },
  context,
) {
  const normalizedNew = normalizeFlightCode(newFlightNumber);
  if (!normalizedNew) {
    throw new Error(`CorrectEventFlight 新航班号格式无效: ${newFlightNumber}`);
  }
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason) {
    throw new Error('CorrectEventFlight 必须提供可审计的纠正原因 reason');
  }
  if (window && Date.parse(window.endAt) <= Date.parse(window.startAt)) {
    throw new Error('CorrectEventFlight 新时间窗口结束时间必须晚于开始时间');
  }
  const validAta = typeof actualArrivalAt === 'string' && Number.isFinite(Date.parse(actualArrivalAt));
  if (arrivalVerified && !validAta) {
    throw new Error('CorrectEventFlight 标记 arrivalVerified=true 时必须提供有效的 actualArrivalAt（ATA）');
  }
  return context.edit(event, async graph => {
    const row = await graph.read(event);
    if (row.properties.status === 'cancelled') {
      throw new Error(`活动 ${event.id} 已取消，不可执行航班纠正改绑`);
    }
    const ts = nowIso(context);
    const prevFlight = extractFlightIdentity(row.properties)?.flightNumber ?? '未绑定';
    const prevStatus = row.properties.status;
    const nextWindow = window
      ? {
          startAt: window.startAt,
          endAt: window.endAt,
          timezone: window.timezone || row.properties.window?.timezone || 'Asia/Shanghai',
          ...(window.allDay !== undefined ? { allDay: Boolean(window.allDay) } : {}),
        }
      : row.properties.window;
    const nextTitle = title
      ? assertNotCompanyPrefixed(title)
      : prevFlight !== '未绑定' && String(row.properties.title ?? '').includes(prevFlight)
        ? String(row.properties.title).replace(prevFlight, normalizedNew)
        : row.properties.title;
    const nextStatus = arrivalVerified ? 'completed' : 'confirmed';
    const nextVerificationState = arrivalVerified ? 'verified_arrived' : 'rebound_pending_verification';
    const nextCalendarSyncState =
      row.properties.externalCalendarEventId || row.properties.calendarSyncState === 'synced'
        ? 'pending'
        : row.properties.calendarSyncState;

    const customSummary = String(evidenceSummary ?? '').trim();
    const auditSummary =
      `[终态纠正/航班改绑] ${prevFlight} -> ${normalizedNew}（原状态：${prevStatus}，新状态：${nextStatus}）：` +
      (customSummary ? `${customSummary}；原因：${cleanReason}` : cleanReason) +
      (validAta ? `；核实抵达 ATA=${actualArrivalAt}（来源：${provider}）` : '');
    const excerptHash = createHash('sha256').update(auditSummary).digest('hex');
    const evDedupe = `fltfix-${event.id.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 44)}-${normalizedNew}-${excerptHash.slice(0, 12)}`;
    const evId = makeId('ev-', evDedupe);
    const evRef = ref('Evidence', evId);
    const [existingEv] = await graph.queryAll({ type: 'Evidence', where: { id: evId } });
    if (!existingEv) {
      await graph.create(
        evRef,
        withCreateTimestamps(
          {
            id: evId,
            title: `航班纠正改绑证据：${prevFlight} → ${normalizedNew}`.slice(0, 240),
            dedupeKey: evDedupe,
            sourceRef: {
              sourceSystem: provider === 'variflight' ? 'variflight' : 'flight_status',
              externalId: `flight-rebind:${event.id}:${normalizedNew}:${excerptHash.slice(0, 12)}`.slice(0, 200),
              locator: `flight-correction://${provider}/${event.id}/${normalizedNew}`.slice(0, 500),
              capturedAt: ts,
            },
            excerpt: auditSummary.slice(0, 4000),
            excerptHash,
            observedAt: ts,
            status: 'active',
            accessScope: row.properties.accessScope ?? 'PRIVATE',
          },
          context,
        ),
      );
    }

    await graph.edit(
      event,
      expectedRevision,
      withUpdatedAt(
        {
          title: nextTitle,
          eventKind: row.properties.eventKind === 'personal_appointment' ? 'personal_travel' : row.properties.eventKind,
          window: nextWindow,
          flightNumber: normalizedNew,
          carrierCode: normalizedNew.slice(0, 2),
          departureAirport: departureAirport ?? row.properties.departureAirport,
          arrivalAirport: arrivalAirport ?? row.properties.arrivalAirport,
          locationText: locationText ?? row.properties.locationText,
          status: nextStatus,
          arrivalVerificationState: nextVerificationState,
          actualArrivalAt: arrivalVerified ? actualArrivalAt : undefined,
          calendarSyncState: nextCalendarSyncState,
          rescheduleCount: (row.properties.rescheduleCount ?? 0) + 1,
          notes: appendBoundedNote(row.properties.notes, '[终态纠正/航班改绑]', auditSummary),
        },
        context,
      ),
    );
    await ensureLink(graph, 'EventSupportedByEvidence', 'evidence', event, evRef, {
      supportRole: arrivalVerified ? 'arrival_verification' : 'flight_rebind',
    });
    for (const extraRef of evidenceRefs) {
      await ensureLink(graph, 'EventSupportedByEvidence', 'evidence', event, extraRef, {
        supportRole: 'flight_rebind',
      });
    }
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

// 排单时固化原业务对象。快照仅在本体与执行器之间传递，不作为提供方参数。
class PersonalSourceDrift extends Error {
  constructor() {
    super('Personal source changed. Reconcile without sending or applying the old receipt');
    this.name = 'PersonalSourceDrift';
  }
}

function sourcePin(row) {
  const { ref, revision, properties: p } = row;
  if (!ref?.id || !Number.isSafeInteger(revision) || revision < 1 ||
      !['Event', 'Task'].includes(ref.type) || !p) throw new PersonalSourceDrift();
  const fields = ref.type === 'Event'
    ? [p.timeStatus, p.window?.startAt, p.window?.endAt, p.calendarProvider, p.externalCalendarEventId, p.calendarSyncState]
    : [p.isOpen, p.externalTaskId, p.dueAt, p.completedAt];
  const digest = sha256Short(JSON.stringify([
    p.status, p.accessScope, p.title, ...fields, p.sourceChannel, p.notes, p.description,
  ]), 64);
  return { type: ref.type, id: ref.id, revision, digest };
}

const isTaskTransition = operation => operation === 'task_complete' || operation === 'task_reopen';
const taskGuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function requireTaskGuid(value) {
  if (typeof value !== 'string' || !taskGuidPattern.test(value)) throw new PersonalSourceDrift();
  return value.toLowerCase();
}

function verifyReceiptTarget(operation, args, resourceId) {
  if (isTaskTransition(operation) && requireTaskGuid(resourceId) !== requireTaskGuid(args.taskId)) {
    throw new PersonalSourceDrift();
  }
  if (['calendar_update', 'calendar_delete'].includes(operation) &&
      (!resourceId || resourceId !== args.eventId)) throw new PersonalSourceDrift();
}

// A description can contain several imported task links. No precedence
// between conflicting GUIDs is safe for a completion.
function taskCompletionAnchor(p) {
  const direct = String(p.externalTaskId ?? '').trim().toLowerCase();
  const embedded = /(?:feishu:\/\/task\/|\bguid=)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?![0-9a-f-])/gi;
  const links = new Set(Array.from(String(p.description ?? '').matchAll(embedded), m => m[1].toLowerCase()));
  const descriptionGuid = links.values().next().value ?? null;
  if ((direct && !taskGuidPattern.test(direct)) || links.size > 1 || (direct && descriptionGuid && direct !== descriptionGuid) ||
      (!direct && !descriptionGuid)) throw new PersonalSourceDrift();
  return { taskId: direct || descriptionGuid, descriptionGuid };
}

function verifyCalendarWindow(p, now) {
  const end = Date.parse(p?.window?.endAt);
  if (!(end > Date.parse(p?.window?.startAt) && end > now - 2 * 3600_000)) throw new PersonalSourceDrift();
}

// Both the action transaction and the sending worker must see an unambiguous
// cancelled owner, including claims made through a previously dispatched sync.
async function verifyDeleteOwners(event, eventId, connector, query, follow) {
  // The planner trims historical IDs. Select possible matches, then compare
  // normalized IDs exactly so a padded owner cannot evade the same check.
  async function claims(type, property, where) {
    const rows = await query({ type, where, filter: { op: 'contains', property, value: eventId } });
    const ids = new Set();
    return rows.filter(row => {
      const id = row.properties?.[property];
      if (row.ref?.type !== type || !row.ref.id || ids.has(row.ref.id) ||
          typeof id !== 'string' || !id.includes(eventId)) throw new PersonalSourceDrift();
      ids.add(row.ref.id);
      return id.trim() === eventId;
    });
  }
  const owners = await claims('Event', 'externalCalendarEventId', {});
  const source = owners.find(o => o.ref.id === event.ref.id);
  if (source?.revision !== event.revision || owners.some(o => o.properties.status !== 'cancelled')) {
    throw new PersonalSourceDrift();
  }
  const records = await claims('ExternalSyncRecord', 'externalResourceId', { connector, status: 'dispatched' });
  for (const record of records) {
    const r = record.properties;
    if (r.connector !== connector || r.status !== 'dispatched' || !r.operation) throw new PersonalSourceDrift();
    if (r.operation === 'calendar_delete') continue;
    const linked = await follow(record.ref, 'event');
    if (linked.length !== 1 || linked[0].ref?.type !== 'Event' || !linked[0].ref.id ||
        linked[0].properties?.status !== 'cancelled') throw new PersonalSourceDrift();
  }
}

// 手动日程和普通日程共用 SelfSync，隔离标识只出现在本人飞书的投影上。
// 这里必须用本体原件重建全部字段，不能直接信任同步器提交的标题或说明。
const manualCalendarKey = /^pcal-(?:create|upd|del)-/;
// 单号可能经 makeId 规范化，必须与持久化的原始键一致。旧单没有来源时不能补造证明。
function verifyManualCalendarRecord(row, args) {
  const { id, dedupeKey, operation, connector, accessScope } = row.properties;
  if (!guardedCalendarOps.has(operation) ||
      (!manualCalendarKey.test(dedupeKey) && !manualCalendarKey.test(row.ref.id.replace(/^psync-/, '')))) return false;
  if (!manualCalendarKey.test(dedupeKey) || id !== row.ref.id || makeId('psync-', dedupeKey) !== id ||
      connector !== 'feishu_calendar' || accessScope !== 'PRIVATE' || !Array.isArray(args._personalSources) ||
      args._personalSources.length !== 1 || args._personalSources[0]?.type !== 'Event') {
    throw new PersonalSourceDrift();
  }
  return true;
}

function manualCalendarProjection(operation, args, event, connector, dedupeKey) {
  const p = event?.properties;
  const target = process.env.MDN_OWN_FEISHU_CALENDAR_ID?.trim();
  const prefix = { calendar_create: 'pcal-create-', calendar_update: 'pcal-upd-', calendar_delete: 'pcal-del-' };
  const allowed = ['calendarId', '_personalPlan', '_personalSources'];
  if (operation !== 'calendar_create') allowed.push('eventId', '_personalBefore');
  if (operation !== 'calendar_delete') allowed.push('summary', 'startAt', 'endAt', 'description');
  if (!p || !dedupeKey.startsWith(prefix[operation]) || p.id !== event.ref.id ||
      p.accessScope !== 'PRIVATE' || connector !== 'feishu_calendar' ||
      Object.keys(args).some(key => !allowed.includes(key)) ||
      !(args.calendarId === 'primary' || (target && args.calendarId === target)) ||
      (operation !== 'calendar_create' && (p.calendarProvider !== 'feishu_primary' ||
        p.externalCalendarEventId !== args.eventId))) throw new PersonalSourceDrift();
  if (operation !== 'calendar_create') {
    const prior = args._personalBefore;
    if (!prior || prior.revision !== event.revision - 1 || !/^[a-f0-9]{64}$/.test(prior.digest) ||
        !guardedWindow(prior.startAt, prior.endAt)) throw new PersonalSourceDrift();
  }
  if (operation === 'calendar_delete') return;
  if (p.status !== 'confirmed' || !p.title?.trim() || !p.dedupeKey || !p.sourceChannel ||
      /^\[(?:公司|company)\]/i.test(p.title.trim())) throw new PersonalSourceDrift();
  return manualEventText(p);
}

function manualEventText(p) {
  const lines = [
    '**类型**：私人行程（独立个人本体 PersonalLife 物理隔离）',
    `**PersonalLife ID**：\`${p.id}\``,
  ];
  if (p.locationText) lines.push(`**地点**：${p.locationText}`);
  if (p.notes) lines.push(`\n**说明**：${p.notes}`);
  lines.push(`\n---\n*来源渠道：${p.sourceChannel}｜个人隔离键：\`${p.dedupeKey}\`*`);
  return { summary: `[私人] ${p.title}`, description: lines.join('\n') };
}

// 只保留原窗口及投影摘要。旧标题、归属和来源从同一个 Event 重建，备注只允许追加本次动作原因。
function pinManualPrevious(operation, args, row, prior) {
  const p = row.properties;
  const deleting = operation === 'calendar_delete';
  const reason = deleting ? '已取消：' : '改期原因：';
  if (!prior || !Number.isSafeInteger(prior.revision) || prior.revision < 1 || prior.revision !== row.revision - 1 ||
      !guardedWindow(prior.startAt, prior.endAt) || typeof prior.allDay !== 'boolean' ||
      !['default', 'private'].includes(prior.visibility) ||
      (prior.locationText !== null && typeof prior.locationText !== 'string') ||
      (prior.notes !== null && typeof prior.notes !== 'string') ||
      ((p.notes ?? null) !== prior.notes && !p.notes?.startsWith((prior.notes ? prior.notes + ' | ' : '') + reason)) ||
      (deleting && ((p.locationText ?? null) !== prior.locationText ||
        Date.parse(prior.startAt) !== Date.parse(p.window?.startAt) || Date.parse(prior.endAt) !== Date.parse(p.window?.endAt)))) {
    throw new PersonalSourceDrift();
  }
  const old = manualEventText({ ...p, notes: prior.notes, locationText: prior.locationText });
  args._personalBefore = { revision: prior.revision, startAt: prior.startAt, endAt: prior.endAt,
    digest: sha256Short(JSON.stringify([old.summary, old.description, prior.visibility, prior.allDay]), 64) };
}

// A receipt can arrive from a prior deployment. A revision pin alone is not
// proof that the original operation was valid against that revision.
function verifyProjectionTarget(operation, args, event, task, connector, dedupeKey) {
  const manual = manualCalendarKey.test(dedupeKey) && guardedCalendarOps.has(operation)
    ? manualCalendarProjection(operation, args, event, connector, dedupeKey) : undefined;
  if (args.guard === 'shared-private-calendar-v1') return;
  if (operation === 'task_complete' || (operation === 'task_reopen' && task)) {
    const p = task?.properties;
    const expectedState = operation === 'task_complete'
      ? p?.status === 'done' && p.isOpen === false
      : ['todo', 'in_progress'].includes(p?.status) && p.isOpen === true;
    if (!expectedState || p.accessScope === 'WORK' ||
        taskCompletionAnchor(p).taskId !== requireTaskGuid(args.taskId)) throw new PersonalSourceDrift();
  }
  if (['calendar_create', 'calendar_update', 'calendar_delete'].includes(operation)) {
    const p = event?.properties;
    const provider = connector === 'gws_calendar' ? 'google_primary' : 'feishu_primary';
    if (!p || p.calendarSyncState !== 'pending' || p.accessScope === 'WORK' || !args.calendarId ||
        (p.calendarProvider && p.calendarProvider !== provider)) throw new PersonalSourceDrift();
    if (operation === 'calendar_create') {
      if (p.externalCalendarEventId || args.eventId || p.sourceChannel === connector) throw new PersonalSourceDrift();
    } else if (!args.eventId || String(p.externalCalendarEventId ?? '').trim() !== args.eventId) {
      throw new PersonalSourceDrift();
    }
    if (operation === 'calendar_delete') {
      if (p.status !== 'cancelled') throw new PersonalSourceDrift();
    } else if (
      (operation === 'calendar_update'
        ? !['confirmed', 'completed'].includes(p.status)
        : p.status !== 'confirmed') ||
      p.timeStatus !== 'confirmed' ||
      (manual ? manual.summary : p.title) !== args.summary ||
      p.window?.startAt !== args.startAt ||
      p.window?.endAt !== args.endAt ||
      (manual ? manual.description : p.notes?.trim() ? p.notes : undefined) !== args.description
    ) throw new PersonalSourceDrift();
  }
  if (operation === 'task_create') {
    const p = task?.properties;
    // Match the task planner's Feishu anchors, including imported links.
    const embedded = /(?:feishu:\/\/task\/|\bguid=)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
    if (!p || p.isOpen !== true || !['todo', 'in_progress'].includes(p.status) || p.externalTaskId ||
        p.completedAt || p.sourceChannel === 'feishu_task' || embedded.test(p.description ?? '')) {
      throw new PersonalSourceDrift();
    }
  }
}

// Compare the planner's observation before creating the durable source pins.
// A fresh pin alone could bless an old request against a different current row.
async function verifyPersonalPlan(operation, args, event, task, connector, scope, graph, now, dedupeKey) {
  const plan = args._personalPlan;
  if (operation === 'task_reopen') verifyProjectionTarget(operation, args, event, task, connector);
  const calendar = ['calendar_create', 'calendar_update', 'calendar_delete'].includes(operation);
  if (calendar && manualCalendarKey.test(dedupeKey) && (args.guard !== undefined || task)) throw new PersonalSourceDrift();
  if (args.guard === 'shared-private-calendar-v1' || (!calendar && !['task_create', 'task_complete'].includes(operation))) {
    if (plan !== undefined) throw new PersonalSourceDrift();
    return;
  }
  const row = calendar ? event : task;
  const p = row?.properties;
  if (!p || !plan || row.ref?.type !== (calendar ? 'Event' : 'Task') ||
      plan.id !== row.ref.id || !Number.isSafeInteger(plan.revision) || plan.revision !== row.revision ||
      scope !== (p.accessScope ?? 'PRIVATE') || scope === 'WORK') throw new PersonalSourceDrift();
  if (calendar && manualCalendarKey.test(dedupeKey) && operation !== 'calendar_create') {
    pinManualPrevious(operation, args, row, plan.previous);
  }
  verifyProjectionTarget(operation, args, event, task, connector, dedupeKey);
  if (calendar) {
    if (plan.provider !== (p.calendarProvider ?? null) || plan.calendarId !== args.calendarId ||
        plan.eventId !== (args.eventId ?? '') || plan.startAt !== p.window?.startAt || plan.endAt !== p.window?.endAt ||
        !(Date.parse(plan.endAt) > Date.parse(plan.startAt))) throw new PersonalSourceDrift();
    if (operation === 'calendar_create' || operation === 'calendar_delete') {
      verifyCalendarWindow(p, Date.parse(now));
    }
    if (operation === 'calendar_create' &&
        (plan.accessScope !== scope || plan.sourceChannel !== (p.sourceChannel ?? null))) throw new PersonalSourceDrift();
    if (operation === 'calendar_delete') {
      await verifyDeleteOwners(row, args.eventId, connector, query => graph.queryAll(query),
        (ref, link) => graph.follow(ref, link));
    }
  } else if (operation === 'task_complete') {
    if (plan.accessScope !== scope || plan.sourceChannel !== (p.sourceChannel ?? null) ||
        plan.externalTaskId !== (p.externalTaskId ?? null) ||
        plan.descriptionGuid !== taskCompletionAnchor(p).descriptionGuid) throw new PersonalSourceDrift();
  } else {
    const description = p.description?.slice(0, 1500);
    if (p.status !== plan.status || (p.sourceChannel ?? null) !== plan.sourceChannel ||
        plan.tasklistId !== (args.tasklistId ?? null) || plan.assignee !== (args.assignee ?? null) ||
        !p.title?.trim() || p.title.trim().slice(0, 200) !== args.summary ||
        (description?.trim() ? description : undefined) !== args.description ||
        (p.dueAt || undefined) !== args.dueAt) throw new PersonalSourceDrift();
  }
  delete args._personalPlan;
}

function protectSourcePins(operation, args, event, task) {
  if (event && (operation === 'calendar_create' || operation === 'calendar_invite')) {
    const p = event.properties;
    if (p.externalCalendarEventId || EVENT_TERMINAL.has(p.status) ||
        Date.parse(p.window?.startAt) !== Date.parse(args.startAt ?? args.start) ||
        Date.parse(p.window?.endAt) !== Date.parse(args.endAt ?? args.end)) throw new PersonalSourceDrift();
  }
  const pins = [event, task].filter(Boolean).map(sourcePin);
  if (pins.length) args._personalSources = pins;
}

async function verifySourceLinks(args, follow) {
  const sources = [];
  for (const [link, type] of [['event', 'Event'], ['task', 'Task']]) {
    const rows = await follow(link, type);
    if (!Array.isArray(rows) || rows.length > 1 || (rows.length && rows[0].ref?.type !== type)) {
      throw new PersonalSourceDrift();
    }
    sources.push(rows[0]);
  }
  if (!isDeepStrictEqual(args._personalSources ?? [], sources.filter(Boolean).map(sourcePin))) {
    throw new PersonalSourceDrift();
  }
  return sources;
}

async function rejectUnresolvedCreates(graph, linkedRef, connector, operation, guarded) {
  const creates = ['calendar_create', 'calendar_invite', 'task_create'];
  const syncs = await graph.follow(linkedRef, 'externalSyncRecords');
  for (const { properties: p } of syncs) {
    if (p.connector !== connector) continue;
    if (p.status === 'failed' && p.errorMessage === unknownDelivery) {
      throw new Error('Reconcile the previous unknown delivery before creating another');
    }
    // 改期会生成新的 syncRecordId。原单可能已经送达，只是未回执。
    if ((creates.includes(operation) && creates.includes(p.operation) &&
         ['queued', 'pending_approval', 'approved', 'failed'].includes(p.status)) ||
        (guarded && p.status === 'queued')) {
      throw new Error('Another create or guarded calendar action is unresolved');
    }
  }
}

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
    const linked=event ? await graph.read(event) : null;
    if(parsedPayload.guard==='shared-private-calendar-v1') {
      const p=linked?.properties;
      if(!p||p.accessScope!=='PRIVATE'||connector!=='feishu_calendar'||!guardedCalendarOps.has(operation)||
        !['confirmed','proposed'].includes(p.status))throw new Error('Guarded operation requires a live private Event');
      if(operation!=='calendar_create' && (p.calendarProvider!=='feishu_primary'||
        p.externalCalendarEventId!==parsedPayload.eventId||
        Date.parse(p.window?.startAt)!==Date.parse(parsedPayload.expectedStartAt)||
        Date.parse(p.window?.endAt)!==Date.parse(parsedPayload.expectedEndAt)))throw new Error('Guarded operation original event mismatch');
      if(operation==='calendar_create'&&(p.externalCalendarEventId||p.title!==parsedPayload.summary||
        Date.parse(p.window?.startAt)!==Date.parse(parsedPayload.startAt)||
        Date.parse(p.window?.endAt)!==Date.parse(parsedPayload.endAt)))throw new Error('Guarded create differs from the personal Event');
    }
    const linkedTask = task ? await graph.read(task) : null;
    const [prior] = await graph.queryAll({ type: 'ExternalSyncRecord', where: { id: recId } });
    if (prior) return recRef;
    for (const linkedRef of [event, task].filter(Boolean)) {
      await rejectUnresolvedCreates(graph, linkedRef, connector, operation, parsedPayload.guard === 'shared-private-calendar-v1');
    }
    await verifyPersonalPlan(operation, parsedPayload, linked, linkedTask, connector, accessScope, graph, nowIso(context), syncRecordId);
    protectSourcePins(operation, parsedPayload, linked, linkedTask);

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
    rationale,
  );
  const recId = makeId('psync-', syncRecordId);
  const recRef = ref('ExternalSyncRecord', recId);

  return context.edit(recRef, async graph => {
    const linked = event ? await graph.read(event) : null;
    const linkedTask = task ? await graph.read(task) : null;
    const [prior] = await graph.queryAll({ type: 'ExternalSyncRecord', where: { id: recId } });
    if (prior) return recRef;
    for (const linkedRef of [event, task].filter(Boolean)) {
      await rejectUnresolvedCreates(graph, linkedRef, connector, operation, false);
    }
    protectSourcePins(operation, parsedPayload, linked, linkedTask);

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
    const reviewer = actorId(context);
    if (row.properties.requestedBy === reviewer) {
      throw new Error('职责分离拦截：Tier 2 外部动作单审批人不得与发起人相同（请使用 reviewer 身份审批）');
    }
    const ts = nowIso(context);
    await graph.edit(
      syncRecord,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'approved',
          reviewedBy: reviewer,
          reviewedAt: ts,
          reviewNotes: reviewNotes ?? `Approved by ${reviewer}`,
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
    await verifySourceLinks(parsedPayload, link => graph.follow(syncRecord, link));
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
    const syncPayload=JSON.parse(row.properties.payloadJson || '{}');
    const { operation, connector } = row.properties;
    if (outcome === 'dispatched') {
      if (verifyManualCalendarRecord(row, syncPayload) &&
          (typeof externalResourceId !== 'string' || !externalResourceId || externalResourceId.trim() !== externalResourceId)) {
        throw new PersonalSourceDrift();
      }
      verifyReceiptTarget(operation, syncPayload, externalResourceId);
      if (isTaskTransition(operation) && row.properties.status === 'dispatched') {
        verifyReceiptTarget(operation, syncPayload, row.properties.externalResourceId);
      }
    }
    if (row.properties.status !== 'queued' && !(syncPayload.guard==='shared-private-calendar-v1'&&
      row.properties.status==='failed'&&outcome==='dispatched')) return syncRecord;
    const [linkedEvent, linkedTask] = await verifySourceLinks(syncPayload, link => graph.follow(syncRecord, link));
    if (outcome === 'dispatched') {
      verifyProjectionTarget(operation, syncPayload, linkedEvent, linkedTask, connector, row.properties.dedupeKey);
    }
    const ts = nowIso(context);
    await graph.edit(
      syncRecord,
      expectedRevision,
      withUpdatedAt(
        {
          status: outcome,
          ...(outcome === 'dispatched' ? { dispatchedAt: ts } : {}),
          externalResourceId,
          externalUrl,
          errorMessage,
        },
        context,
      ),
    );

    if (linkedEvent && outcome === 'dispatched') {
      const op = row.properties.operation;
      const provider = row.properties.connector === 'gws_calendar' ? 'google_primary' : 'feishu_primary';
      const payload=JSON.parse(row.properties.payloadJson || '{}');
      const guarded=payload.guard==='shared-private-calendar-v1';
      const before=linkedEvent.properties;
      if(guarded&&(before.accessScope!=='PRIVATE'||externalResourceId==null||
        (op==='calendar_create'&&before.externalCalendarEventId&&before.externalCalendarEventId!==externalResourceId)||
        (op!=='calendar_create'&&(before.externalCalendarEventId!==externalResourceId||
          Date.parse(before.window?.startAt)!==Date.parse(payload.expectedStartAt)||
          Date.parse(before.window?.endAt)!==Date.parse(payload.expectedEndAt))))) throw new Error('Ontology event changed during calendar sync');

      if ((op === 'calendar_create' || op === 'calendar_invite' || op === 'calendar_update') && externalResourceId) {
        await graph.edit(
          linkedEvent.ref,
          linkedEvent.revision,
          withUpdatedAt(
            {
              ...(guarded&&op==='calendar_update'?{window:{...before.window,startAt:payload.startAt,endAt:payload.endAt}}:{}),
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

// 用引擎的时区感知重叠查询缩小候选集，保留遮蔽或不完整窗口，再按各函数原有条件复核。
function eventCandidates({ includeCancelled = false, from, until } = {}) {
  const query = { type: 'Event' };
  if (!includeCancelled) query.filter = { op: 'ne', property: 'status', value: 'cancelled' };
  if (Number.isFinite(from) && Number.isFinite(until) && from < until &&
      from >= Date.parse('0001-01-01T00:00:00Z') && until <= Date.parse('9999-12-31T23:59:59.999Z')) {
    query.intervalOverlap = {
      start: 'window.startAt', end: 'window.endAt', includeUnknown: true,
      from: new Date(from).toISOString(), until: new Date(until).toISOString(),
    };
  }
  return query;
}

async function checkScheduleConflicts({ startAt, endAt, excludeEventId }, { objects }) {
  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new Error('无效的时间窗口');
  }
  const allEvents = await objects.queryAll(eventCandidates({ from: startMs, until: endMs }));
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
  let events = (await objects.queryAll({
    type: 'Event', filter: { op: 'not', predicate: { op: 'in', property: 'status', values: [...EVENT_TERMINAL] } },
  })).filter(
    ev => !EVENT_TERMINAL.has(ev.properties.status),
  );
  let commitments = (await objects.queryAll({ type: 'Commitment', where: { isOpen: true } })).filter(c =>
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

async function listOpenCommitmentsLedger({ direction, asOfTime, includeClosed = false } = {}, { objects }, joinReads = joinNormally) {
  const refMs = Date.parse(asOfTime ?? new Date().toISOString());
  const all = await objects.queryAll(
    includeClosed
      ? { type: 'Commitment', ...(direction ? { where: { direction } } : {}) }
      : { type: 'Commitment', where: { isOpen: true, ...(direction ? { direction } : {}) } },
  );
  const filtered = all.filter(c => {
    if (!includeClosed && (!c.properties.isOpen || COMMITMENT_TERMINAL.has(c.properties.status))) return false;
    if (direction && c.properties.direction !== direction) return false;
    return true;
  });

  const links = ['promisedBy', 'promisedTo', 'matter', 'supportingTasks', 'evidence'];
  const related = typeof objects.followBatch === 'function'
    ? await readRelationships(objects, joinReads, 'Commitment', filtered, links)
    : null;
  const items = await joinReads(
    filtered.map(async c => {
      // 旧引擎按承诺逐行发起读取，保留并发时的调用与报错顺序。
      const [promisedBy, promisedTo, matters, tasks, evidence] = related
        ? links.map(link => related.get(c.ref.id)[link])
        : await joinReads(links.map(link => objects.follow(c.ref, link)));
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

async function listEvents({ includeCancelled = false, startAfter, startBefore } = {}, { objects }, joinReads = relationshipGroup()) {
  const afterMs = startAfter ? Date.parse(startAfter) : null;
  const beforeMs = startBefore ? Date.parse(startBefore) : null;
  // startBefore 包含边界，重叠查询的上界不包含。沿用原函数对 0 和未提供边界的处理。
  const rows = await objects.queryAll(eventCandidates({
    includeCancelled, from: afterMs || null, until: beforeMs ? beforeMs + 1 : null,
  }));

  const filtered = rows.filter(r => {
    if (!includeCancelled && r.properties.status === 'cancelled') return false;
    const startMs = Date.parse(r.properties.window?.startAt ?? '');
    if (afterMs && Number.isFinite(startMs) && startMs < afterMs) return false;
    if (beforeMs && Number.isFinite(startMs) && startMs > beforeMs) return false;
    return true;
  });

  const related = await readRelationships(objects, joinReads, 'Event', filtered, ['participants', 'matter', 'externalSyncRecords']);
  const items = filtered.map(r => {
    const { participants, matter: matters, externalSyncRecords: syncRecs } = related.get(r.ref.id);
    return {
      ...r.properties,
      startAt: r.properties.window?.startAt ?? null,
      endAt: r.properties.window?.endAt ?? null,
      revision: r.revision,
      ref: r.ref,
      participantNames: participants.map(p => p.properties.name),
      matterTitle: matters[0]?.properties.title ?? null,
      externalSyncs: syncRecs.map(s => ({
        id: s.ref.id,
        connector: s.properties.connector,
        operation: s.properties.operation,
        status: s.properties.status,
        externalResourceId: s.properties.externalResourceId ?? null,
      })),
    };
  });

  items.sort((a, b) => String(a.startAt ?? '').localeCompare(String(b.startAt ?? '')));
  return { count: items.length, items };
}

async function listTasks({ includeClosed = false } = {}, { objects }, joinReads = joinNormally) {
  const rows = await objects.queryAll(
    includeClosed ? { type: 'Task' } : { type: 'Task', where: { isOpen: true } },
  );
  const filtered = includeClosed
    ? rows
    : rows.filter(r => Boolean(r.properties.isOpen) && !TASK_TERMINAL.has(r.properties.status));
  if (!filtered.length) return { count: 0, items: [] };

  const refs = filtered.map(r => r.ref);
  const batch = typeof objects.followBatch === 'function';
  const scopes = batch ? objects.readScopesForTypes(['Task']) : [];
  const sourceOwners = new Map();
  if (scopes.length > 1) {
    // 多个可读范围可有同 ID 的 Task。按 queryAll 的可见性优先级确认每个来源，
    // 防止批量扩展将个人任务和被其遮蔽的共享任务归到一起。
    const remaining = new Set(refs.map(ref => ref.id));
    for (const scope of scopes) {
      const scoped = objects.withAllowedScopes([scope]);
      const visible = await scoped.queryAmong({ type: 'Task' }, [...remaining]);
      for (const { ref } of visible) {
        if (remaining.delete(ref.id)) sourceOwners.set(ref.id, scope);
      }
      if (!remaining.size) break;
    }
    if (remaining.size) throw new Error('任务来源已变更，请重新查询');
  }
  async function related(link) {
    if (!batch) return joinReads(refs.map(ref => objects.follow(ref, link)));
    const { bySource, truncated } = await objects.followBatch(
      refs, link, 'Task', 'Task', sourceOwners.size ? { sourcesVerified: true, sourceOwners } : {},
    );
    if (truncated) throw new Error('任务关联结果被截断：' + link);
    return refs.map(ref => {
      const targets = bySource.get(ref.id);
      if (!Array.isArray(targets)) throw new Error('任务关联缺少来源：' + link);
      return targets;
    });
  }

  const [comms, prepEvent, blocks, matter, evidence, decisions] = await joinReads([
    related('supportedCommitments'),
    related('preparedEvent'),
    related('scheduledBlocks'),
    related('matter'),
    related('evidence'),
    related('originDecision'),
  ]);
  const items = filtered.map((r, i) => ({
    ...r.properties,
    revision: r.revision,
    ref: r.ref,
    matterTitle: matter[i][0]?.properties.title ?? null,
    evidenceIds: evidence[i].map(e => e.ref.id),
    originDecisionId: decisions[i][0]?.ref.id ?? null,
    preparedEventId: prepEvent[i][0]?.ref.id ?? null,
    supportedCommitmentIds: comms[i].map(c => c.ref.id),
    scheduledWindows: blocks[i].map(b => b.properties.window),
  }));
  return { count: items.length, items };
}

async function listExternalSyncRecords({ status } = {}, { objects }) {
  const rows = await objects.queryAll({ type: 'ExternalSyncRecord', ...(status ? { where: { status } } : {}) });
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

  // 八个分支均只读。维持原有并行顺序，所有内层读取都用同一组错误和结束边界。
  const joinReads = relationshipGroup();
  const [eventsRes, commsRes, tasksRes, mattersRes, prefs, rels, subsRes, mediaRes] = await joinReads([
    listEvents({ includeCancelled: false }, { objects }, joinReads),
    listOpenCommitmentsLedger({ asOfTime: refIso, includeClosed: false }, { objects }, joinReads),
    listTasks({ includeClosed: false }, { objects }, joinReads),
    getActiveMattersPortfolio({ includeClosed: false }, { objects }, joinReads),
    objects.queryAll({ type: 'Preference', where: { status: 'candidate' }, select: ['id', 'status'] }),
    objects.queryAll({ type: 'Relationship', where: { status: 'candidate' }, select: ['id', 'status'] }),
    listSubscriptions({ includeMuted: true }, { objects }, joinReads),
    listMediaWatchItems({ trackingOnly: true }, { objects }),
  ]);

  const activeEvents = eventsRes.items.filter(ev => !EVENT_TERMINAL.has(ev.status));
  const todayEvents = activeEvents.filter(ev => {
    const startSh = ev.startAt
      ? new Date(Date.parse(ev.startAt) + 8 * 3600_000).toISOString().slice(0, 10)
      : '';
    return startSh === shanghaiDatePrefix;
  });

  const upcomingEvents = activeEvents.filter(ev => {
    const startMs = Date.parse(ev.startAt ?? '');
    return Number.isFinite(startMs) && startMs >= refMs - 3600_000 && startMs <= refMs + 7 * 86400_000;
  });

  const tbdLocationUpcomingEvents = upcomingEvents.filter(ev => {
    const startMs = Date.parse(ev.startAt ?? '');
    return (
      ev.locationStatus === 'tbd' &&
      ev.eventKind !== 'work_block' &&
      Number.isFinite(startMs) &&
      startMs >= refMs &&
      startMs <= refMs + 48 * 3600_000
    );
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
    candidateRelationshipsCount: rels.filter(r => r.properties.status === 'candidate').length,
    tbdLocationUpcomingEvents,
    attentionSubscriptionsCount: subsRes.attentionCount,
    activeMediaTrackingCount: mediaRes.trackingCount,
  };
}

async function analyzeStaleBacklog(
  { referenceTime, staleDays = 14, overdueDays = 7, staleMatterDays = 30 } = {},
  { objects },
) {
  const refIso = referenceTime ?? new Date().toISOString();
  const refMs = Date.parse(refIso);
  const staleCutoffMs = refMs - staleDays * 86400_000;
  const overdueCutoffMs = refMs - overdueDays * 86400_000;
  const matterCutoffMs = refMs - staleMatterDays * 86400_000;

  const [tasks, events, matters] = await Promise.all([
    objects.queryAll({
      type: 'Task',
      where: { isOpen: true },
      select: ['id', 'title', 'status', 'isOpen', 'dueAt', 'updatedAt', 'recordedAt', 'sourceChannel'],
    }),
    objects.queryAll({
      type: 'Event',
      where: { status: 'confirmed' },
      select: ['id', 'title', 'status', 'window'],
    }),
    objects.queryAll({
      type: 'Matter',
      where: { isOpen: true },
      select: ['id', 'title', 'status', 'isOpen', 'matterKind', 'updatedAt', 'recordedAt'],
    }),
  ]);

  const overdueTasks = [];
  const undatedStaleTasks = [];
  for (const t of tasks) {
    if (!t.properties.isOpen || TASK_TERMINAL.has(t.properties.status)) continue;
    const dueMs = t.properties.dueAt ? Date.parse(t.properties.dueAt) : NaN;
    const touchedMs = Date.parse(t.properties.updatedAt ?? t.properties.recordedAt ?? '');
    if (Number.isFinite(dueMs)) {
      if (dueMs < overdueCutoffMs) {
        overdueTasks.push({
          id: t.ref.id,
          revision: t.revision,
          title: t.properties.title,
          status: t.properties.status,
          dueAt: t.properties.dueAt,
          overdueDays: Math.floor((refMs - dueMs) / 86400_000),
          sourceChannel: t.properties.sourceChannel ?? null,
        });
      }
    } else if (Number.isFinite(touchedMs) && touchedMs < staleCutoffMs) {
      undatedStaleTasks.push({
        id: t.ref.id,
        revision: t.revision,
        title: t.properties.title,
        status: t.properties.status,
        updatedAt: t.properties.updatedAt ?? t.properties.recordedAt,
        staleDays: Math.floor((refMs - touchedMs) / 86400_000),
        sourceChannel: t.properties.sourceChannel ?? null,
      });
    }
  }

  const pastConfirmedEvents = [];
  for (const ev of events) {
    if (ev.properties.status !== 'confirmed') continue;
    const endMs = Date.parse(ev.properties.window?.endAt ?? '');
    if (Number.isFinite(endMs) && endMs < refMs) {
      pastConfirmedEvents.push({
        id: ev.ref.id,
        revision: ev.revision,
        title: ev.properties.title,
        startAt: ev.properties.window?.startAt ?? null,
        endAt: ev.properties.window?.endAt ?? null,
        hoursPastEnd: Math.floor((refMs - endMs) / 3600_000),
      });
    }
  }

  const staleMatters = [];
  for (const m of matters) {
    if (!m.properties.isOpen || MATTER_TERMINAL.has(m.properties.status)) continue;
    const touchedMs = Date.parse(m.properties.updatedAt ?? m.properties.recordedAt ?? '');
    if (Number.isFinite(touchedMs) && touchedMs < matterCutoffMs) {
      staleMatters.push({
        id: m.ref.id,
        revision: m.revision,
        title: m.properties.title,
        status: m.properties.status,
        matterKind: m.properties.matterKind,
        updatedAt: m.properties.updatedAt ?? m.properties.recordedAt,
        staleDays: Math.floor((refMs - touchedMs) / 86400_000),
      });
    }
  }

  overdueTasks.sort((a, b) => b.overdueDays - a.overdueDays);
  undatedStaleTasks.sort((a, b) => b.staleDays - a.staleDays);
  pastConfirmedEvents.sort((a, b) => String(a.endAt ?? '').localeCompare(String(b.endAt ?? '')));
  staleMatters.sort((a, b) => b.staleDays - a.staleDays);

  return {
    referenceTime: refIso,
    thresholds: { staleDays, overdueDays, staleMatterDays },
    overdueTaskCount: overdueTasks.length,
    undatedStaleTaskCount: undatedStaleTasks.length,
    pastConfirmedEventCount: pastConfirmedEvents.length,
    staleMatterCount: staleMatters.length,
    overdueTasks,
    undatedStaleTasks,
    pastConfirmedEvents,
    staleMatters,
  };
}

// ===========================================================================
// 5B. Module 4 Actions & Queries: Life Operations (Subscriptions & MediaWatchItem)
// ===========================================================================

function upsertSubscriptionImpl(
  {
    dedupeKey,
    serviceName,
    status = 'active',
    priority = 'normal',
    amount,
    currency,
    nextDueAt,
    amountText,
    billingCycle,
    nextDueText,
    lastPaidText,
    paymentMethod,
    muted = false,
    mutePattern,
    muteReason,
    why,
    recommendedAction,
    basisKind = 'observed',
    accessScope = 'PRIVATE',
    matter,
    evidenceRefs = [],
  },
  context,
) {
  const cleanName = assertNotCompanyPrefixed(serviceName);
  const subId = makeId('sub-', dedupeKey);
  const subRef = ref('Subscription', subId);

  return context.edit(subRef, async graph => {
    const [prior] = await graph.queryAll({ type: 'Subscription', where: { id: subId } });
    if (!prior) {
      await graph.create(
        subRef,
        withCreateTimestamps(
          {
            id: subId,
            title: cleanName,
            dedupeKey,
            serviceName: cleanName,
            status,
            priority,
            ...(amount !== undefined ? { amount } : {}),
            ...(currency !== undefined ? { currency } : {}),
            ...(nextDueAt !== undefined ? { nextDueAt } : {}),
            amountText,
            billingCycle,
            nextDueText,
            lastPaidText,
            paymentMethod,
            muted: Boolean(muted),
            mutePattern,
            muteReason,
            why,
            recommendedAction,
            basisKind,
            accessScope,
          },
          context,
        ),
      );
    } else {
      // Never resurrect terminal (cancelled / resolved) subscriptions via UpsertSubscription replay.
      const priorIsTerminal = prior.properties.status === 'cancelled' || prior.properties.status === 'resolved';
      const effectiveStatus = priorIsTerminal ? prior.properties.status : status;
      const effectivePriority = priorIsTerminal ? prior.properties.priority : priority;
      await graph.edit(
        subRef,
        prior.revision,
        withUpdatedAt(
          {
            title: cleanName,
            serviceName: cleanName,
            status: effectiveStatus,
            priority: effectivePriority,
            ...((amount ?? prior.properties.amount) !== undefined ? { amount: amount ?? prior.properties.amount } : {}),
            ...((currency ?? prior.properties.currency) !== undefined ? { currency: currency ?? prior.properties.currency } : {}),
            ...((nextDueAt ?? prior.properties.nextDueAt) !== undefined ? { nextDueAt: nextDueAt ?? prior.properties.nextDueAt } : {}),
            amountText: amountText ?? prior.properties.amountText,
            billingCycle: billingCycle ?? prior.properties.billingCycle,
            nextDueText: nextDueText ?? prior.properties.nextDueText,
            lastPaidText: lastPaidText ?? prior.properties.lastPaidText,
            paymentMethod: paymentMethod ?? prior.properties.paymentMethod,
            muted: muted !== undefined ? Boolean(muted) : Boolean(prior.properties.muted),
            mutePattern: mutePattern ?? prior.properties.mutePattern,
            muteReason: muteReason ?? prior.properties.muteReason,
            why: why ?? prior.properties.why,
            recommendedAction: recommendedAction ?? prior.properties.recommendedAction,
            basisKind: basisKind ?? prior.properties.basisKind ?? 'observed',
            accessScope: accessScope ?? prior.properties.accessScope,
          },
          context,
        ),
      );
    }
    if (matter) {
      await ensureSingleTargetLink(graph, 'SubscriptionConcernsMatter', 'matter', subRef, matter);
    }
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'SubscriptionSupportedByEvidence', 'evidence', subRef, evRef, {
        supportRole: 'billing_notice',
      });
    }
    return subRef;
  });
}

function flagSubscriptionPaymentFailureImpl(
  { subscription, expectedRevision, failureDetail, recommendedAction, priority = 'P0', evidenceRefs = [] },
  context,
) {
  return context.edit(subscription, async graph => {
    const row = await graph.read(subscription);
    const nextWhy = row.properties.why
      ? `${row.properties.why} | [扣费失败] ${failureDetail}`.slice(0, 8000)
      : `[扣费失败] ${failureDetail}`.slice(0, 8000);
    await graph.edit(
      subscription,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'payment_failed',
          priority,
          why: nextWhy,
          recommendedAction: recommendedAction ?? row.properties.recommendedAction ?? '核查扣款卡片或手动续费',
        },
        context,
      ),
    );
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'SubscriptionSupportedByEvidence', 'evidence', subscription, evRef, {
        supportRole: 'payment_failed',
      });
    }
    return subscription;
  });
}

function requestSubscriptionCancellationImpl(
  { subscription, expectedRevision, reason, recommendedAction, priority = 'P1' },
  context,
) {
  return context.edit(subscription, async graph => {
    const row = await graph.read(subscription);
    const nextWhy = row.properties.why
      ? `${row.properties.why} | [待取消] ${reason}`.slice(0, 8000)
      : `[待取消] ${reason}`.slice(0, 8000);
    await graph.edit(
      subscription,
      expectedRevision,
      withUpdatedAt(
        {
          status: 'cancel_pending',
          priority,
          why: nextWhy,
          recommendedAction: recommendedAction ?? '前往服务商后台取消自动续费',
        },
        context,
      ),
    );
    return subscription;
  });
}

function muteSubscriptionAlertsImpl(
  { subscription, expectedRevision, muted, mutePattern, reason },
  context,
) {
  return context.edit(subscription, async graph => {
    const row = await graph.read(subscription);
    await graph.edit(
      subscription,
      expectedRevision,
      withUpdatedAt(
        {
          muted: Boolean(muted),
          mutePattern: mutePattern ?? row.properties.mutePattern,
          muteReason: reason ?? row.properties.muteReason,
        },
        context,
      ),
    );
    return subscription;
  });
}

function resolveSubscriptionImpl(
  { subscription, expectedRevision, nextStatus, resolutionNote, lastPaidText, muted, evidenceRefs = [] },
  context,
) {
  return context.edit(subscription, async graph => {
    const row = await graph.read(subscription);
    const nextWhy = row.properties.why
      ? `${row.properties.why} | [${nextStatus}] ${resolutionNote}`.slice(0, 8000)
      : `[${nextStatus}] ${resolutionNote}`.slice(0, 8000);
    await graph.edit(
      subscription,
      expectedRevision,
      withUpdatedAt(
        {
          status: nextStatus,
          priority: nextStatus === 'resolved' || nextStatus === 'cancelled' ? 'normal' : row.properties.priority,
          lastPaidText: lastPaidText ?? row.properties.lastPaidText,
          muted: muted !== undefined ? Boolean(muted) : row.properties.muted,
          why: nextWhy,
          recommendedAction: nextStatus === 'resolved' || nextStatus === 'cancelled' ? '无' : row.properties.recommendedAction,
        },
        context,
      ),
    );
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'SubscriptionSupportedByEvidence', 'evidence', subscription, evRef, {
        supportRole: 'payment_confirmed',
      });
    }
    return subscription;
  });
}

async function listSubscriptions(
  { status, includeMuted = true, attentionOnly = false } = {},
  { objects },
  joinReads = joinNormally,
) {
  const rows = await objects.queryAll({ type: 'Subscription' });
  const mutedPatterns = [
    ...new Set(
      rows
        .filter(r => r.properties.muted && r.properties.mutePattern)
        .map(r => String(r.properties.mutePattern)),
    ),
  ];
  const attentionRows = rows.filter(
    r =>
      !r.properties.muted &&
      (r.properties.status === 'cancel_pending' || r.properties.status === 'payment_failed'),
  );
  const filtered = rows.filter(r => {
    if (!includeMuted && r.properties.muted) return false;
    if (status && r.properties.status !== status) return false;
    if (attentionOnly) {
      if (r.properties.muted) return false;
      if (r.properties.status !== 'cancel_pending' && r.properties.status !== 'payment_failed') {
        return false;
      }
    }
    return true;
  });

  const related = typeof objects.followBatch === 'function'
    ? await readRelationships(objects, joinReads, 'Subscription', filtered, ['matter'])
    : null;
  const items = await joinReads(
    filtered.map(async r => {
      const matters = related ? related.get(r.ref.id).matter : await objects.follow(r.ref, 'matter');
      return {
        ...r.properties,
        revision: r.revision,
        ref: r.ref,
        matterTitle: matters[0]?.properties.title ?? null,
      };
    }),
  );

  const prioRank = p => (p === 'P0' ? 0 : p === 'P1' ? 1 : p === 'P2' ? 2 : 3);
  items.sort((a, b) => prioRank(a.priority) - prioRank(b.priority) || a.serviceName.localeCompare(b.serviceName));

  return {
    count: items.length,
    attentionCount: attentionRows.length,
    mutedPatterns,
    items,
  };
}

function upsertMediaWatchItemImpl(
  {
    dedupeKey,
    title,
    originalTitle,
    mediaKind = 'tv_series',
    watchStatus,
    isTracking,
    driveBasePath,
    trackedSeasons,
    currentProgress,
    notes,
    basisKind,
    accessScope = 'PRIVATE',
    relatedPreferenceRefs = [],
    evidenceRefs = [],
  },
  context,
) {
  const cleanTitle = assertNotCompanyPrefixed(title);
  const mediaId = makeId('media-', dedupeKey);
  const mediaRef = ref('MediaWatchItem', mediaId);
  const resolvedStatus = watchStatus ?? (isTracking === false ? 'paused' : 'tracking');
  const resolvedTracking = resolvedStatus === 'tracking';

  return context.edit(mediaRef, async graph => {
    const [prior] = await graph.queryAll({ type: 'MediaWatchItem', where: { id: mediaId } });
    if (!prior) {
      await graph.create(
        mediaRef,
        withCreateTimestamps(
          {
            id: mediaId,
            title: cleanTitle,
            dedupeKey,
            originalTitle,
            mediaKind,
            watchStatus: resolvedStatus,
            isTracking: resolvedTracking,
            driveBasePath,
            trackedSeasons,
            currentProgress,
            notes,
            ...(basisKind !== undefined ? { basisKind } : {}),
            accessScope,
          },
          context,
        ),
      );
    } else if (prior.properties.watchStatus === 'completed' || prior.properties.watchStatus === 'dropped') {
      // Never resurrect terminal (completed / dropped) media items via UpsertMediaWatchItem replay.
      for (const prefRef of relatedPreferenceRefs) {
        await ensureLink(graph, 'MediaWatchItemLinkedPreference', 'relatedPreferences', mediaRef, prefRef);
      }
      for (const evRef of evidenceRefs) {
        await ensureLink(graph, 'MediaWatchItemSupportedByEvidence', 'evidence', mediaRef, evRef, {
          supportRole: 'progress_update',
        });
      }
      return mediaRef;
    } else {
      await graph.edit(
        mediaRef,
        prior.revision,
        withUpdatedAt(
          {
            title: cleanTitle,
            originalTitle: originalTitle ?? prior.properties.originalTitle,
            mediaKind: mediaKind ?? prior.properties.mediaKind,
            watchStatus: resolvedStatus,
            isTracking: resolvedTracking,
            driveBasePath: driveBasePath ?? prior.properties.driveBasePath,
            trackedSeasons: trackedSeasons ?? prior.properties.trackedSeasons,
            currentProgress: currentProgress ?? prior.properties.currentProgress,
            notes: notes ?? prior.properties.notes,
            ...((basisKind ?? prior.properties.basisKind) !== undefined
              ? { basisKind: basisKind ?? prior.properties.basisKind }
              : {}),
            accessScope: accessScope ?? prior.properties.accessScope,
          },
          context,
        ),
      );
    }
    for (const prefRef of relatedPreferenceRefs) {
      await ensureLink(graph, 'MediaWatchItemLinkedPreference', 'relatedPreferences', mediaRef, prefRef);
    }
    for (const evRef of evidenceRefs) {
      await ensureLink(graph, 'MediaWatchItemSupportedByEvidence', 'evidence', mediaRef, evRef, {
        supportRole: 'discovery',
      });
    }
    return mediaRef;
  });
}

function updateMediaWatchStatusImpl(
  { mediaItem, expectedRevision, watchStatus, currentProgress, notes },
  context,
) {
  return context.edit(mediaItem, async graph => {
    const row = await graph.read(mediaItem);
    await graph.edit(
      mediaItem,
      expectedRevision,
      withUpdatedAt(
        {
          watchStatus,
          isTracking: watchStatus === 'tracking',
          currentProgress: currentProgress ?? row.properties.currentProgress,
          notes: notes ?? row.properties.notes,
        },
        context,
      ),
    );
    return mediaItem;
  });
}

async function listMediaWatchItems({ trackingOnly = false, watchStatus } = {}, { objects }) {
  const rows = await objects.queryAll({ type: 'MediaWatchItem' });
  const trackingCount = rows.filter(r => Boolean(r.properties.isTracking)).length;
  const filtered = rows.filter(r => {
    if (trackingOnly && !r.properties.isTracking) return false;
    if (watchStatus && r.properties.watchStatus !== watchStatus) return false;
    return true;
  });
  const items = filtered
    .map(r => ({ ...r.properties, revision: r.revision, ref: r.ref }))
    .sort((a, b) => Number(b.isTracking) - Number(a.isTracking) || a.title.localeCompare(b.title));
  return {
    count: items.length,
    trackingCount,
    items,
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

// 旧队列可能已经发出过请求。没有本地执行记录时禁止把它当成首次投递。
const unknownDelivery = 'DELIVERY_UNKNOWN: verify provider before any further delivery';
function receiptChannel(payload) {
  const { callback, syncRecordId, operation, connector, args, governanceTier } = payload;
  if (!syncRecordId || callback?.syncRecordId !== syncRecordId || callback.receiptProtocol !== 2 ||
      process.env.MDN_EFFECT_CALLBACK_SKIP === '1') throw new Error('Personal effect needs receipt reconciliation');
  const base = new URL(process.env.PERSONAL_EFFECT_CALLBACK_URL || callback.gatewayUrl);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) ||
      base.username || base.password) throw new Error('Expected local personal gateway');
  const token = resolvePersonalCallbackToken(callback.homeDir);
  if (!token) throw new Error('Missing personal receipt identity');
  const post = async (path, body, signal) => {
    const response = await fetch(new URL(path, base), {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      redirect: 'error', body: JSON.stringify(body), signal,
    });
    if (!response.ok) throw new Error('Personal gateway did not accept receipt operation');
    return response.json();
  };
  async function completePage(query, signal) {
    const page = await post('/ontology/query', { query }, signal);
    if (!Array.isArray(page?.items) || page.cursor != null || page.nextCursor != null || page.items.length > query.limit) {
      throw new PersonalSourceDrift();
    }
    return page.items;
  }
  let linkedEvent;
  async function read(signal) {
    const items = await completePage({ type: 'ExternalSyncRecord', where: { id: syncRecordId }, limit: 2 }, signal);
    const row = items[0];
    const p = row?.properties;
    if (items.length !== 1 || row.ref?.type !== 'ExternalSyncRecord' || row.ref.id !== syncRecordId ||
        !Number.isSafeInteger(row.revision) || row.revision < 1 || !p ||
        p.operation !== operation || p.connector !== connector || p.governanceTier !== governanceTier ||
        !isDeepStrictEqual(JSON.parse(p.payloadJson), args)) throw new Error('External sync identity mismatch');
    verifyManualCalendarRecord(row, args);
    if (p.status === 'queued' && args._personalSources) {
      const [event, task] = await verifySourceLinks(args, (link, type) =>
        completePage({ type, from: { object: row.ref, link }, limit: 2 }, signal));
      verifyProjectionTarget(operation, args, event, task, connector, p.dedupeKey);
      linkedEvent = event;
    }
    return row;
  }
  async function beforeSend(signal) {
    if (isTaskTransition(operation)) requireTaskGuid(args.taskId);
    if (args.guard === 'shared-private-calendar-v1') return;
    if (operation === 'calendar_delete') {
      if (!linkedEvent) throw new PersonalSourceDrift();
      await verifyDeleteOwners(linkedEvent, args.eventId, connector,
        query => completePage({ ...query, limit: 100 }, signal),
        (object, link) => completePage({ type: 'Event', from: { object, link }, limit: 2 }, signal));
    }
    if (operation === 'calendar_delete' || operation === 'calendar_create') {
      verifyCalendarWindow(linkedEvent?.properties, Date.now());
    }
  }
  async function settle(row, receipt) {
    // 传输取消不应阻止业务回执。仅对已经取得的结果补交，绝不重新请求提供方。
    const signal = AbortSignal.timeout(7000);
    if (row.properties.status === 'queued' && args._personalSources) row = await read(signal);
    if (row.properties.status === 'queued') {
      const revision = row.revision;
      await post('/ontology/actions', {
        action: 'RecordExternalSyncReceipt',
        requestId: `peff-rcpt-${syncRecordId}-${row.revision}`,
        input: { syncRecord: row.ref, expectedRevision: row.revision, ...receipt },
      }, signal);
      row = await read(signal);
      if (row.revision <= revision) throw new Error('No committed receipt revision');
    }
    if (row.properties.status !== receipt.outcome ||
        (receipt.outcome === 'dispatched' && row.properties.externalResourceId !== receipt.externalResourceId) ||
        (receipt.outcome === 'failed' && row.properties.errorMessage !== receipt.errorMessage)) {
      throw new Error('External receipt not committed');
    }
  }
  return { read, beforeSend, settle };
}

// 单机部署。跨进程重领同一单只能补交已知回执。占位后崩溃须由人工对账。
// 文件仅含绑定摘要及规范化结果，不存发送内容、令牌或原始错误。
async function reserveDelivery(payload, key, beforeSend, manualCalendar) {
  if (!key || typeof key !== 'string') throw new Error('Missing effect identity');
  const digest = value => createHash('sha256').update(value).digest('hex');
  const dir = join(payload.callback.homeDir, 'effect-receipts-v2');
  try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error('Unsafe delivery directory');
  const path = join(dir, digest(payload.syncRecordId));
  const binding = digest(JSON.stringify([payload.syncRecordId, payload.connector, payload.operation, key]));
  const calendarProof = resourceId => digest(JSON.stringify([binding, payload.args, resourceId]));
  const store = (file, value) => {
    const fd = openSync(file, 'wx', 0o600);
    try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
    const folder = openSync(dir, 'r');
    try { fsyncSync(folder); } finally { closeSync(folder); }
  };
  const previous = () => {
    if (!existsSync(path + '.receipt')) throw new Error('Delivery in progress or unknown. Reconcile without sending');
    const saved = JSON.parse(readFileSync(path + '.receipt', 'utf8'));
    if (saved.binding !== binding || JSON.parse(readFileSync(path, 'utf8')).binding !== binding ||
        !['dispatched', 'failed'].includes(saved.receipt?.outcome) ||
        (saved.receipt.outcome === 'failed' && saved.receipt.errorMessage !== unknownDelivery) ||
        (saved.receipt.outcome === 'dispatched' && (typeof saved.receipt.externalResourceId !== 'string' ||
          !saved.receipt.externalResourceId.trim()))) throw new Error('Delivery identity mismatch');
    if (saved.receipt.outcome === 'dispatched') {
      verifyReceiptTarget(payload.operation, payload.args, saved.receipt.externalResourceId);
      if (manualCalendar && saved.calendarProof !== calendarProof(saved.receipt.externalResourceId)) {
        throw new Error('Unverified manual calendar receipt. Reconcile without sending');
      }
      // Legacy successes could have echoed the request GUID with no provider proof.
      if (isTaskTransition(payload.operation) && saved.taskConfirmed !== true) {
        throw new Error('Unverified task receipt. Reconcile without sending');
      }
    }
    return { receipt: saved.receipt };
  };
  // Reconciliation never sends again. Check current ownership only when there
  // is no marker, before creating one, and keep the exclusive create as arbiter.
  if (existsSync(path) || existsSync(path + '.receipt')) return previous();
  await beforeSend();
  try {
    store(path, { binding });
    return { save: receipt => store(path + '.receipt', {
      binding, receipt,
      ...(manualCalendar && receipt.outcome === 'dispatched'
        ? { calendarProof: calendarProof(receipt.externalResourceId) } : {}),
      ...(isTaskTransition(payload.operation) && receipt.outcome === 'dispatched' ? { taskConfirmed: true } : {}),
    }) };
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    return previous();
  }
}

async function deliverOnce(payload, key, signal, send, checkCalendar) {
  const channel = receiptChannel(payload);
  const deadline = AbortSignal.timeout(5000);
  const check = signal ? AbortSignal.any([deadline, signal]) : deadline;
  async function preflight(fn) {
    try {
      const result = await fn(check);
      check.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof PersonalSourceDrift) throw error;
      signal?.throwIfAborted();
      throw Object.assign(new Error('Personal receipt preflight failed'), { retryable: true });
    }
  }
  const row = await preflight(channel.read);
  const manualCalendar = verifyManualCalendarRecord(row, payload.args);
  const entry = await reserveDelivery(payload, key, async () => {
    await preflight(channel.beforeSend);
    if (manualCalendar) {
      // 先核验飞书，再确认本体排队单没有变化。失败时尚未占位，更不会发出写命令。
      await checkCalendar();
      const recheck = AbortSignal.timeout(5000);
      const latest = await channel.read(signal ? AbortSignal.any([signal, recheck]) : recheck);
      if (latest.revision !== row.revision || latest.properties.status !== 'queued') throw new PersonalSourceDrift();
    }
  }, manualCalendar);
  let receipt = entry.receipt;
  if (!receipt) {
    if (row.properties.status !== 'queued') throw new Error('Sync record not queued');
    try {
      const { resourceId, url } = await send(manualCalendar);
      if (typeof resourceId !== 'string' || !resourceId.trim() || resourceId.length > 180) {
        throw new Error('Missing provider result');
      }
      verifyReceiptTarget(payload.operation, payload.args, resourceId);
      receipt = compact({ outcome: 'dispatched', externalResourceId: resourceId, externalUrl: url?.slice(0, 500) });
    } catch {
      // failed 描述本次执行。没有可验证的远端结果时，不声称对端未收到。
      receipt = { outcome: 'failed', errorMessage: unknownDelivery };
    }
    entry.save(receipt);
  }
  try {
    await channel.settle(row, receipt);
  } catch (error) {
    if (error instanceof PersonalSourceDrift) throw error;
    // 只有回执可重试。持久占位确保租约回收或进程重启也不会再次发出命令。
    throw Object.assign(new Error('Personal receipt pending reconciliation'), { retryable: true });
  }
  if (receipt.outcome === 'failed') throw new Error(unknownDelivery);
  return 'completed';
}

// Guarded personal calendar effects: exact provider target, no invitations, and readback.
const guardedCalendarOps = new Set(['calendar_create','calendar_update','calendar_delete']);
const guardedMillis = t => t?.datetime ? Date.parse(t.datetime) : Number(t?.timestamp)*1000;
const guardedSame = (row,start,end) => guardedMillis(row.start_time)===Date.parse(start) && guardedMillis(row.end_time)===Date.parse(end);
const guardedAbsent = r => r?.ok===false && r.error?.type==='api' && Number(r.error?.code)===193001;
const guardedWindow = (a,b) => Number.isFinite(Date.parse(a)) && Date.parse(b)>Date.parse(a);
const guardedRow = r => r?.data?.event ?? r?.data;
const guardedSnapshot = row => JSON.stringify([row.summary,row.description,row.visibility,row.free_busy_status,row.reminders]);

export async function applyGuardedPersonalCalendar(operation,args,idempotencyKey,run) {
  const id=args.calendarId;
  if (!guardedCalendarOps.has(operation) || args.guard!=='shared-private-calendar-v1' ||
      typeof id!=='string' || !/^[A-Za-z0-9_.@-]{10,180}$/.test(id) || id==='primary') throw new Error('Personal calendar not explicitly identified');
  const cal=await run(['calendar','calendars','get','--as','user','--calendar-id',id,'--format','json']);
  const calendar=cal?.data?.calendar ?? cal?.data;
  if(cal?.ok!==true || calendar?.calendar_id!==id || calendar?.role!=='owner' || calendar?.permissions!=='private' || calendar?.is_deleted===true)
    throw new Error('Calendar is not an owned private calendar');
  const target=eventId=>['--as','user','--calendar-id',id,'--event-id',eventId,'--format','json'];
  const own = (row,eventId)=>row?.event_id===eventId && row.organizer_calendar_id===id &&
    ['private','default'].includes(row.visibility) && !row.recurrence && !row.recurring_event_id && !row.is_exception;
  async function get(eventId){return run(['calendar','+get',...target(eventId)]);}
  if(operation==='calendar_create') {
    if(!guardedWindow(args.startAt,args.endAt) || !idempotencyKey || !/^(?:私人晚餐|私人航班 [A-Z][A-Z0-9]\d{3,4})$/u.test(args.summary))
      throw new Error('Invalid private date or event title');
    const minutes=1440;
    const time=t=>({timestamp:String(Math.floor(Date.parse(t)/1000)),timezone:'Asia/Shanghai'});
    const key=createHash('sha256').update(String(idempotencyKey)).digest('hex').slice(0,32);
    const windowStart=new Date(Date.parse(args.startAt)-1000).toISOString();
    const windowEnd=new Date(Date.parse(args.endAt)+1000).toISOString();
    const agenda=await run(['calendar','+agenda','--as','user','--calendar-id',id,'--start',windowStart,'--end',windowEnd,'--format','json']);
    const competing=Array.isArray(agenda?.data)?agenda.data:(agenda?.data?.items??agenda?.data?.events);
    if(agenda?.ok!==true||!Array.isArray(competing)||agenda.data?.has_more===true||agenda.data?.page_token)throw new Error('Cannot verify private calendar for duplicate events');
    const marker='Personal Life ref: '+key;
    const same=competing.filter(r=>guardedSame(r,args.startAt,args.endAt));
    const ownMatch=same.filter(r=>r.description===marker&&r.organizer_calendar_id===id);
    if(same.length>0&&!(same.length===1&&ownMatch.length===1))throw new Error('Same-time calendar event needs review');
    const body={summary:args.summary,description:marker,visibility:'private',free_busy_status:'free',
      reminders:[{minutes}],start_time:time(args.startAt),end_time:time(args.endAt)};
    const created=ownMatch.length===1?{ok:true,data:ownMatch[0]}:await run(['calendar','events','create','--as','user','--calendar-id',id,
      '--idempotency-key',key,'--data',JSON.stringify(body),'--format','json']);
    const eventId=guardedRow(created)?.event_id;
    if(created?.ok!==true||!eventId)throw new Error('No create receipt');
    const result=await get(eventId), row=guardedRow(result);
    if(result?.ok!==true||!own(row,eventId)||row.visibility!=='private'||row.summary!==args.summary||
      !guardedSame(row,args.startAt,args.endAt)||!row.reminders?.some(r=>Number(r.minutes)===minutes))
      throw new Error('Create readback mismatch');
    return {ok:true,data:{event_id:eventId}};
  }
  const eventId=args.eventId;
  if(typeof eventId!=='string'||!/^[A-Za-z0-9_.-]{8,180}$/.test(eventId)||!guardedWindow(args.expectedStartAt,args.expectedEndAt))
    throw new Error('Original private event not fully bound');
  const response=await get(eventId), before=guardedRow(response);
  if(operation==='calendar_delete'&&guardedAbsent(response))return {ok:true,data:{event_id:eventId}};
  if(response?.ok!==true||!own(before,eventId))throw new Error('Wrong or non-private original event');
  const attendees=await run(['calendar','+list-attendees',...target(eventId)]);
  if(attendees?.ok!==true||attendees.data?.has_more!==false||!Array.isArray(attendees.data?.attendees)||attendees.data.attendees.length)
    throw new Error('Cannot safely change an event with attendees');
  if(operation==='calendar_update'&&guardedWindow(args.startAt,args.endAt)&&guardedSame(before,args.startAt,args.endAt))
    return {ok:true,data:{event_id:eventId}};
  if(!guardedSame(before,args.expectedStartAt,args.expectedEndAt))throw new Error('Original event changed since routing');
  if(operation==='calendar_delete') {
    const result=await run(['calendar','+delete',...target(eventId),'--notify=false','--yes']);
    if(result?.ok!==true||!guardedAbsent(await get(eventId)))throw new Error('Delete not verified');
  } else {
    if(!guardedWindow(args.startAt,args.endAt))throw new Error('Invalid new event time');
    const result=await run(['calendar','+update',...target(eventId),'--start',args.startAt,'--end',args.endAt,'--notify=false']);
    const read=await get(eventId), after=guardedRow(read);
    if(result?.ok!==true||read?.ok!==true||!own(after,eventId)||!guardedSame(after,args.startAt,args.endAt)||
      guardedSnapshot(after)!==guardedSnapshot(before))throw new Error('Reschedule not verified');
  }
  return {ok:true,data:{event_id:eventId}};
}

export function buildPersonalFeishuTaskCliArgs(operation, args = {}, { idempotencyKey = '', env = process.env } = {}) {
  if (operation === 'task_create') {
    const cliArgs = [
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
    const assignee = String(
      args.assignee ?? env?.PERSONAL_SELF_FEISHU_USER_ID ?? SELF_FEISHU_USER_ID,
    ).trim();
    if (assignee) cliArgs.push('--assignee', assignee);
    const tasklistId = String(
      args.tasklistId ?? env?.MDN_PERSONAL_FEISHU_TASKLIST_GUID ?? '',
    ).trim();
    if (tasklistId) cliArgs.push('--tasklist-id', tasklistId);
    cliArgs.push('--format', 'json');
    return cliArgs;
  }
  if (operation === 'task_complete') {
    return ['task', '+complete', '--as', 'user', '--task-id', String(args.taskId ?? ''), '--format', 'json'];
  }
  if (operation === 'task_reopen') {
    return ['task', '+reopen', '--as', 'user', '--task-id', String(args.taskId ?? ''), '--format', 'json'];
  }
  throw new Error(`Unsupported personal Feishu task operation: ${operation}`);
}

// Shortcuts can return only status/completed_at. If either task identity or
// state is absent, do one read-only lookup. Never infer identity from argv.
function taskAcknowledgement(parsed, operation, expectedGuid) {
  if (parsed?.ok !== true || parsed.error || (parsed.code != null && Number(parsed.code) !== 0)) {
    throw new Error('Missing positive Feishu acknowledgement');
  }
  const done = operation === 'task_complete';
  let guid;
  let confirmed = false;
  for (const item of [parsed.data, parsed.data?.task]) {
    if (item === undefined) continue;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid task acknowledgement');
    for (const field of ['guid', 'task_guid']) {
      if (!Object.hasOwn(item, field)) continue;
      guid = requireTaskGuid(item[field]);
      if (guid !== expectedGuid) throw new Error('Feishu acknowledged another task');
    }
    if (Object.hasOwn(item, 'status')) {
      if (done ? item.status !== 'done' : !['todo', 'open'].includes(item.status)) {
        throw new Error('Feishu task state mismatch');
      }
      confirmed = true;
    }
    if (Object.hasOwn(item, 'completed_at')) {
      if (typeof item.completed_at !== 'string' && !Number.isSafeInteger(item.completed_at)) {
        throw new Error('Malformed Feishu completion time');
      }
      const value = String(item.completed_at);
      if (done ? !/^[1-9]\d{0,15}$/.test(value) : value !== '0') throw new Error('Feishu completion time mismatch');
      confirmed = true;
    }
  }
  return { guid, confirmed };
}

async function confirmTaskTransition(parsed, operation, taskId, run) {
  const expected = requireTaskGuid(taskId);
  let proof = taskAcknowledgement(parsed, operation, expected);
  if (!proof.guid || !proof.confirmed) {
    const readback = await run(['task', 'tasks', 'get', '--as', 'user',
      '--params', JSON.stringify({ task_guid: expected }), '--format', 'json']);
    proof = taskAcknowledgement(readback, operation, expected);
    const task = readback.data?.task;
    if (requireTaskGuid(task?.guid) !== expected || !proof.confirmed ||
        (!Object.hasOwn(task, 'status') && !Object.hasOwn(task, 'completed_at'))) {
      throw new Error('Unconfirmed Feishu task transition');
    }
  }
  return { resourceId: proof.guid };
}

async function checkManualCalendarTarget(operation, args, run) {
  const common = ['--as', 'user', '--calendar-id', args.calendarId, '--format', 'json'];
  const positive = value => value?.ok === true && !value.error && (value.code == null || Number(value.code) === 0);
  const cal = await run(['calendar', 'calendars', 'get', ...common]);
  const calendar = cal?.data?.calendar ?? cal?.data;
  const id = calendar?.calendar_id;
  if (!positive(cal) || !id || (id !== args.calendarId &&
      !(args.calendarId === 'primary' && id === process.env.MDN_OWN_FEISHU_CALENDAR_ID?.trim())) ||
      calendar.role !== 'owner' || calendar.permissions !== 'private' || calendar.is_deleted || calendar.deleted) {
    throw new PersonalSourceDrift();
  }
  // 新建同样要确认仍是本人的私有日历，此时没有可读取的既有事件。
  if (operation === 'calendar_create') return;
  const target = [...common, '--event-id', args.eventId];
  const previous = args._personalBefore;
  const list = await run(['calendar', '+list-attendees', ...target]);
  if (!positive(list) || list.data?.has_more !== false || list.data.page_token || list.data.next_page_token ||
      !Array.isArray(list.data.attendees) || list.data.attendees.length) throw new PersonalSourceDrift();
  const response = await run(['calendar', '+get', ...target]);
  const event = guardedRow(response);
  const day = t => t?.date && !t.datetime ? Date.parse(t.date + 'T09:00:00+08:00') : guardedMillis(t);
  const allDay = Boolean(event?.start_time?.date && !event.start_time.datetime);
  if (!positive(response) || response.data?.has_more || response.data?.items || response.data?.events ||
      response.data?.is_deleted || response.data?.deleted || response.data?.is_cancelled ||
      (response.data?.status !== undefined && response.data.status !== 'confirmed') ||
      event?.event_id !== args.eventId || event.calendar_id !== id ||
      event.organizer_calendar_id !== id || event.is_organizer === false || event.status !== 'confirmed' ||
      event.is_deleted || event.deleted || event.is_cancelled || event.recurrence || event.recurring_event_id ||
      event.is_exception || event.is_recurring || event.has_more_attendees || event.attendees?.length ||
      day(event.start_time) !== Date.parse(previous.startAt) || day(event.end_time) !== Date.parse(previous.endAt) ||
      sha256Short(JSON.stringify([event.summary, event.description, event.visibility, allDay]), 64) !== previous.digest) {
    throw new PersonalSourceDrift();
  }
}

async function executeFeishuConnectorEffect(payload, { idempotencyKey, signal }) {
  const { operation, args = {} } = payload ?? {};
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
    case 'task_create':
    case 'task_complete':
    case 'task_reopen':
      cliArgs = buildPersonalFeishuTaskCliArgs(operation, args, { idempotencyKey, env });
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

  const guarded=args.guard==='shared-private-calendar-v1';
  const run=async argv=>{
    try { return parseJsonBestEffort((await execFileAsync('lark-cli',argv,{env,timeout:40_000,signal,maxBuffer:8*1024*1024})).stdout); }
    catch(error) {
      const parsed=parseJsonBestEffort(error.stdout || error.stderr);
      if(guarded&&guardedAbsent(parsed))return parsed;
      throw error;
    }
  };
  return deliverOnce(payload, idempotencyKey, signal, async manualCalendar => {
    const parsed=guarded?await applyGuardedPersonalCalendar(operation,args,idempotencyKey,run):await run(cliArgs);
    if (parsed?.ok !== true || parsed.error || (parsed.code != null && Number(parsed.code) !== 0)) {
      throw new Error('Missing positive Feishu acknowledgement');
    }
    if (isTaskTransition(operation)) return confirmTaskTransition(parsed, operation, args.taskId, run);
    // 手动日程只能使用提供方明确返回的事件 ID。请求本身和其他资源的 ID 都不是回执。
    if (manualCalendar) {
      const data = parsed.data;
      const resourceId = data?.event?.event_id ?? data?.event_id;
      const ownId = process.env.MDN_OWN_FEISHU_CALENDAR_ID?.trim();
      const matchesCalendar = id => id === undefined || id === args.calendarId ||
        (args.calendarId === 'primary' && ownId && id === ownId);
      if (typeof resourceId !== 'string' || !resourceId || resourceId.trim() !== resourceId ||
          (data.event_id !== undefined && data.event_id !== resourceId) ||
          (data.event?.event_id !== undefined && data.event.event_id !== resourceId) ||
          (data.deleted !== undefined && data.deleted !== (operation === 'calendar_delete')) ||
          !matchesCalendar(data.calendar_id) || !matchesCalendar(data.event?.calendar_id)) {
        throw new Error('私人日程缺失确切提供方回执');
      }
      // 成功响应中的 ID 也可能只是请求回显。创建和改期须核实完整投影，删除须有明确删除结果。
      const event = data.event ?? data;
      const deleting = operation === 'calendar_delete';
      const states = [data.status, event.status].filter(status => status !== undefined);
      if (!event.event_id || !(event.calendar_id ?? data.calendar_id) ||
          states.some(status => deleting ? !['deleted', 'cancelled'].includes(status) : status !== 'confirmed') ||
          (deleting ? data.deleted !== true || event.deleted === false || data.is_deleted === false || event.is_deleted === false
            : event.status !== 'confirmed' || event.deleted || event.is_deleted || event.is_cancelled ||
              data.is_deleted || data.is_cancelled || event.summary !== args.summary || event.description !== args.description ||
              !guardedSame(event, args.startAt, args.endAt))) {
        throw new Error('私人日程提供方状态或内容与操作不一致');
      }
      return { resourceId, url: data.url };
    }
    const createdTaskGuid = parsed?.data?.task?.guid ?? parsed?.data?.guid ?? null;
    if (operation === 'task_create' && !createdTaskGuid) {
      throw new Error('Feishu task_create returned no task guid');
    }
    const resourceId =
      parsed?.data?.event?.event_id ??
      parsed?.data?.event_id ??
      createdTaskGuid ??
      parsed?.data?.draft_id ??
      parsed?.data?.message_id ??
      parsed?.data?.document?.document_id ??
      parsed?.data?.document_id ??
      parsed?.data?.token ??
      parsed?.data?.file_token ??
      (['calendar_update', 'calendar_delete'].includes(operation) ? args.eventId : undefined) ??
      (operation === 'drive_share' ? args.token : undefined);
    return { resourceId, url: parsed?.data?.url ?? parsed?.data?.document?.url };
  }, () => checkManualCalendarTarget(operation, args, run));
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
  const { operation, args = {} } = payload ?? {};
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

  return deliverOnce(payload, idempotencyKey, signal, async () => {
    const { stdout } = await execFileAsync('python3', cliArgs, {
      env,
      timeout: 40_000,
      signal,
      maxBuffer: 8 * 1024 * 1024,
    });
    const parsed = parseJsonBestEffort(stdout);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.ok === false || parsed.error ||
        (parsed.code != null && Number(parsed.code) !== 0) || !Object.keys(parsed).length) {
      throw new Error('Missing GWS acknowledgement');
    }
    const acknowledgedTarget = parsed.ok === true && operation === 'calendar_delete' ? args.eventId : undefined;
    return { resourceId: parsed.id ?? parsed.message?.id ?? parsed.eventId ?? acknowledgedTarget };
  });
}

// ---------------------------------------------------------------------------
// External OpenAI-compatible embeddings for semantic search (added 2026-12-04)
// ---------------------------------------------------------------------------
// embedTextExternal@1.0.0 is one vector space: text-embedding-v4 at 1024 dimensions, currently served by
// Alibaba Cloud Model Studio. MDN_EMBEDDING_BASE_URL and MDN_EMBEDDING_API_KEY in the installation env choose
// the OpenAI-compatible endpoint. Another model or dimension count is another vector space: register a new
// Function version (new implementation id) and build new semantic indexes for it. The engine lets only
// embedTextLocal read protected text, so CONFIDENTIAL or compartmented fields never reach this Function.
const EXTERNAL_EMBEDDING_MODEL = 'text-embedding-v4';
const EXTERNAL_EMBEDDING_DIMENSIONS = 1024;
const EXTERNAL_EMBEDDING_MAX_CHARS = 6000;
const EXTERNAL_EMBEDDING_CACHE_LIMIT = 512;
const EXTERNAL_EMBEDDING_IMPLEMENTATION_ID =
  `mdn-openai-compatible-embedding:${EXTERNAL_EMBEDDING_MODEL}:${EXTERNAL_EMBEDDING_DIMENSIONS}:v1`;
const externalEmbeddingCache = new Map();

export const EXTERNAL_EMBEDDING_DEFINITION = {
  apiName: 'embedTextExternal',
  description: "外部 OpenAI 兼容向量嵌入函数（text-embedding-v4，1024 维，当前由阿里云百炼北京提供）。只用于未受保护的文本；机密或带隔离区的字段不会发往外部（引擎只允许 embedTextLocal 读取受保护文本，个人本体未配置本地嵌入）。更换模型或维度需要发布新的函数版本并重建语义索引。",
  version: '1.0.0',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  returns: {
    type: 'array',
    items: { type: 'number' },
    minItems: EXTERNAL_EMBEDDING_DIMENSIONS,
    maxItems: EXTERNAL_EMBEDDING_DIMENSIONS,
  },
};

function externalEmbeddingConfig() {
  const baseUrl = String(process.env.MDN_EMBEDDING_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const apiKey = String(process.env.MDN_EMBEDDING_API_KEY ?? '').trim();
  const model = String(process.env.MDN_EMBEDDING_MODEL ?? EXTERNAL_EMBEDDING_MODEL).trim();
  const dimensions = Number(process.env.MDN_EMBEDDING_DIMENSIONS ?? EXTERNAL_EMBEDDING_DIMENSIONS);
  if (!baseUrl || !apiKey) {
    throw new Error('embedTextExternal needs MDN_EMBEDDING_BASE_URL and MDN_EMBEDDING_API_KEY in the installation env');
  }
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('MDN_EMBEDDING_BASE_URL is not a valid URL');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('MDN_EMBEDDING_BASE_URL must use https (plain http only on loopback)');
  }
  if (model !== EXTERNAL_EMBEDDING_MODEL || dimensions !== EXTERNAL_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `embedTextExternal@1.0.0 is pinned to ${EXTERNAL_EMBEDDING_MODEL} at ${EXTERNAL_EMBEDDING_DIMENSIONS} dimensions; ` +
        'another model needs a new Function version and new semantic indexes',
    );
  }
  return { endpoint: `${baseUrl}/embeddings`, apiKey, model, dimensions };
}

function externalEmbeddingPause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Embedding request aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Embedding request aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function embedTextExternal({ text }, context = {}) {
  const input = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, EXTERNAL_EMBEDDING_MAX_CHARS);
  if (!input) {
    // Whitespace has no meaning to embed; one fixed unit vector keeps such rows out of every result.
    const unit = new Array(EXTERNAL_EMBEDDING_DIMENSIONS).fill(0);
    unit[0] = 1;
    return unit;
  }
  const config = externalEmbeddingConfig();
  const cacheKey = createHash('sha256').update(`${config.model}\u0000${input}`).digest('hex');
  const cached = externalEmbeddingCache.get(cacheKey);
  if (cached) {
    externalEmbeddingCache.delete(cacheKey);
    externalEmbeddingCache.set(cacheKey, cached);
    return [...cached];
  }
  const timeout = AbortSignal.timeout(25_000);
  const signal = context?.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await externalEmbeddingPause(400 * 3 ** (attempt - 1), signal);
    let response;
    try {
      response = await fetch(config.endpoint, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: config.model,
          input: [input],
          dimensions: config.dimensions,
          encoding_format: 'float',
        }),
      });
    } catch (error) {
      if (signal.aborted) throw new Error('Embedding request aborted or timed out');
      lastError = new Error(`Embedding request failed: ${String(error?.message ?? error).slice(0, 200)}`);
      continue;
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = String(body?.error?.message ?? body?.message ?? response.statusText).slice(0, 200);
      lastError = new Error(`Embedding provider returned HTTP ${response.status}: ${detail}`);
      if (response.status === 429 || response.status >= 500) continue;
      throw lastError;
    }
    const vector = body?.data?.[0]?.embedding;
    if (!Array.isArray(vector) || vector.length !== config.dimensions || !vector.every(value => Number.isFinite(value))) {
      throw new Error(
        `Embedding provider returned ${Array.isArray(vector) ? vector.length : 'no'} values; expected ${config.dimensions}`,
      );
    }
    externalEmbeddingCache.set(cacheKey, vector);
    if (externalEmbeddingCache.size > EXTERNAL_EMBEDDING_CACHE_LIMIT) {
      externalEmbeddingCache.delete(externalEmbeddingCache.keys().next().value);
    }
    return [...vector];
  }
  throw lastError ?? new Error('Embedding request failed');
}

// ===========================================================================
// Pipeline row parser for the personal stream sources
// ===========================================================================
// ParsePersonalPipelineRow is a component Function since PersonalLife 1.3.1 (2026-12-04): the function host
// (~/.mdn-function-host) runs it as a WebAssembly component in its sandbox, so the parser of rows from
// external syncs sees only its row: no files, network or environment. Source and build:
// ~/.mdn-components/parse-personal-pipeline-row (its SHA-256 is the definition's implementation.sha256).

// ---------------------------------------------------------------------------
// Local zero-egress deterministic bilingual feature-hashing embeddings (v1.8.0)
// ---------------------------------------------------------------------------
const LOCAL_EMBEDDING_DIMENSIONS = 256;
const LOCAL_EMBEDDING_MAX_CHARS = 8000;
const LOCAL_EMBEDDING_IMPLEMENTATION_ID =
  `mdn-local-bilingual-hash-embedding:${LOCAL_EMBEDDING_DIMENSIONS}:v1`;

export const LOCAL_EMBEDDING_DEFINITION = {
  apiName: 'embedTextLocal',
  description:
    '本地零外发确定性双语（中英）语义特征哈希嵌入函数（256 维单位向量）。纯进程内计算、不访问网络或外部模型，供 PERSONAL_PRIVATE / PERSONAL_PII 受保护对象（Task、Event、Interaction、Evidence）建立本地语义检索索引。',
  version: '1.0.0',
  typeClasses: [
    { kind: 'embedding', name: 'local' },
    { kind: 'egress', name: 'none' },
  ],
  renderHints: {
    localEmbedding: true,
    egress: 'none',
  },
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  returns: {
    type: 'array',
    items: { type: 'number' },
    minItems: LOCAL_EMBEDDING_DIMENSIONS,
    maxItems: LOCAL_EMBEDDING_DIMENSIONS,
  },
};

function fnv1a32(str, seed = 2166136261) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

export async function embedTextLocal({ text }) {
  const input = String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, LOCAL_EMBEDDING_MAX_CHARS);
  const vec = new Float64Array(LOCAL_EMBEDDING_DIMENSIONS);
  if (!input) {
    vec[0] = 1;
    return Array.from(vec);
  }
  const addFeature = (token, weight) => {
    const h1 = fnv1a32(token, 2166136261);
    const h2 = fnv1a32(token, 374761393);
    const bucket1 = h1 % LOCAL_EMBEDDING_DIMENSIONS;
    const sign1 = (h1 & 0x80000000) ? -1 : 1;
    const bucket2 = h2 % LOCAL_EMBEDDING_DIMENSIONS;
    const sign2 = (h2 & 0x80000000) ? -1 : 1;
    vec[bucket1] += sign1 * weight;
    vec[bucket2] += sign2 * (weight * 0.5);
  };

  // Extract Latin/digit words + character trigrams
  const words = input.match(/[a-z0-9_]+/g) ?? [];
  for (const w of words) {
    addFeature(`w:${w}`, 2.0);
    if (w.length >= 3) {
      for (let i = 0; i <= w.length - 3; i += 1) {
        addFeature(`t:${w.slice(i, i + 3)}`, 0.75);
      }
    }
  }
  // Extract CJK unigrams + bigrams for Chinese semantic similarity
  const cjkRuns = input.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length; i += 1) {
      addFeature(`c1:${run[i]}`, 1.0);
      if (i + 1 < run.length) {
        addFeature(`c2:${run.slice(i, i + 2)}`, 2.2);
      }
      if (i + 2 < run.length) {
        addFeature(`c3:${run.slice(i, i + 3)}`, 1.4);
      }
    }
  }

  let normSq = 0;
  for (let i = 0; i < LOCAL_EMBEDDING_DIMENSIONS; i += 1) normSq += vec[i] * vec[i];
  if (normSq === 0) {
    vec[0] = 1;
    return Array.from(vec);
  }
  const invNorm = 1 / Math.sqrt(normSq);
  const out = new Array(LOCAL_EMBEDDING_DIMENSIONS);
  for (let i = 0; i < LOCAL_EMBEDDING_DIMENSIONS; i += 1) out[i] = vec[i] * invNorm;
  return out;
}

export function register() {
  const evalEntries = [
    // Declarative Submission Criteria Guards
    ['CheckObjectStatusIn', checkObjectStatusIn],
    ['CheckPersonMergeAllowed', checkPersonMergeAllowed],
    ['CheckExternalSyncApprover', checkExternalSyncApprover],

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
    ['ReviewCandidateRelationshipImpl', reviewCandidateRelationshipImpl],
    ['MergePersonImpl', mergePersonImpl],
    ['UnlinkContactIdentityImpl', unlinkContactIdentityImpl],

    // Module 2: Matters & Decisions
    ['GetActiveMattersPortfolio', getActiveMattersPortfolio],
    ['InspectEvidenceImpact', inspectEvidenceImpact],
    ['UpsertMatterImpl', upsertMatterImpl],
    ['ArchiveMatterImpl', archiveMatterImpl],
    ['CompleteMatterImpl', completeMatterImpl],
    ['RecordInteractionImpl', recordInteractionImpl],
    ['BindInteractionContextImpl', bindInteractionContextImpl],
    ['RecordDecisionImpl', recordDecisionImpl],
    ['RevokeDecisionImpl', revokeDecisionImpl],
    ['RetractEvidenceImpl', retractEvidenceImpl],
    ['ReportRetractedEvidenceImpactImpl', reportRetractedEvidenceImpactImpl],

    // Module 3: Commitments & Activities
    ['CheckScheduleConflicts', checkScheduleConflicts],
    ['MatchActiveEventsAndCommitments', matchActiveEventsAndCommitments],
    ['AnalyzeEventContextAndImpact', analyzeEventContextAndImpact],
    ['ListOpenCommitmentsLedger', listOpenCommitmentsLedger],
    ['ListEvents', listEvents],
    ['ListTasks', listTasks],
    ['ListExternalSyncRecords', listExternalSyncRecords],
    ['GetPersonalDailyBriefing', getPersonalDailyBriefing],
    ['AnalyzeStaleBacklog', analyzeStaleBacklog],
    ['MakeCommitmentImpl', makeCommitmentImpl],
    ['ActivateCommitmentImpl', activateCommitmentImpl],
    ['FulfillCommitmentImpl', fulfillCommitmentImpl],
    ['CancelCommitmentImpl', cancelCommitmentImpl],
    ['BindExecutionContextImpl', bindExecutionContextImpl],
    ['CreateTaskImpl', createTaskImpl],
    ['StartTaskImpl', startTaskImpl],
    ['CompleteTaskImpl', completeTaskImpl],
    ['DropTaskImpl', dropTaskImpl],
    ['BatchArchiveTasksImpl', batchArchiveTasksImpl],
    ['ScheduleEventImpl', scheduleEventImpl],
    ['ConfirmEventImpl', confirmEventImpl],
    ['RescheduleEventImpl', rescheduleEventImpl],
    ['CancelEventImpl', cancelEventImpl],
    ['CompleteEventImpl', completeEventImpl],
    ['CompleteEventIfPastImpl', completeEventIfPastImpl],
    ['VerifyFlightArrivalImpl', verifyFlightArrivalImpl],
    ['CorrectEventFlightImpl', correctEventFlightImpl],
    ['MarkEventExternalSyncedImpl', markEventExternalSyncedImpl],

    // Module 4: Life Operations (Subscriptions & MediaWatchItem)
    ['ListSubscriptions', listSubscriptions],
    ['ListMediaWatchItems', listMediaWatchItems],
    ['UpsertSubscriptionImpl', upsertSubscriptionImpl],
    ['FlagSubscriptionPaymentFailureImpl', flagSubscriptionPaymentFailureImpl],
    ['RequestSubscriptionCancellationImpl', requestSubscriptionCancellationImpl],
    ['MuteSubscriptionAlertsImpl', muteSubscriptionAlertsImpl],
    ['ResolveSubscriptionImpl', resolveSubscriptionImpl],
    ['UpsertMediaWatchItemImpl', upsertMediaWatchItemImpl],
    ['UpdateMediaWatchStatusImpl', updateMediaWatchStatusImpl],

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
    functions: [
      {
        definition: EXTERNAL_EMBEDDING_DEFINITION,
        implementationId: EXTERNAL_EMBEDDING_IMPLEMENTATION_ID,
        handler: withScenarioEvaluation(embedTextExternal),
      },
      {
        definition: LOCAL_EMBEDDING_DEFINITION,
        implementationId: LOCAL_EMBEDDING_IMPLEMENTATION_ID,
        handler: withScenarioEvaluation(embedTextLocal),
      },
    ],
    sources: new Map([
      ['ContactIdentityStreamSource', makeStreamSourceProjection('ContactIdentity')],
      ['InteractionStreamSource', makeStreamSourceProjection('Interaction')],
      ['EvidenceStreamSource', makeStreamSourceProjection('Evidence')],
    ]),
    effects: new Map([
      ['FeishuConnectorEffectV2', executeFeishuConnectorEffect],
      ['GwsConnectorEffectV2', executeGwsConnectorEffect],
    ]),
    handlers: new Map(evalEntries),
  };
}
