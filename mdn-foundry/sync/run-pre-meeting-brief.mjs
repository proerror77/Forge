#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { briefEvidenceText } from '../implementation.mjs';
import { buildAugmentedEnv, desensitizeIntakeText } from './collect-comm-intake.mjs';
import { organizationNames } from './organization-names.mjs';

const execFileAsync = promisify(execFile);
const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const GATEWAY = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
const CHECKPOINT_PATH = join(HOME, 'state', 'meeting-deck-prep-checkpoint.json');
const CRM_TASKLIST_GUID = (() => {
  const direct = String(process.env.MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID ?? '').trim();
  if (direct) return direct;
  const envPath = join(HOME, 'env');
  if (existsSync(envPath)) {
    const m = readFileSync(envPath, 'utf8').match(/^MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID=(.+)$/m);
    if (m) return m[1].trim().replace(/^["']|["']$/g, '');
  }
  return '';
})();
const tokens = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8'));
const token = tokens.tokens.operator.token;

const argv = process.argv.slice(2);
const MODE = argv.includes('--apply') ? 'apply' : 'dry-run';
const orgFlagIdx = argv.indexOf('--org');
const EXPLICIT_ORG_ID = orgFlagIdx >= 0 ? argv[orgFlagIdx + 1] : null;
const confirmFlagIdx = argv.indexOf('--confirm-deck');
const CONFIRM_ORG_ID = confirmFlagIdx >= 0 ? argv[confirmFlagIdx + 1] : null;
const topicFlagIdx = argv.indexOf('--topic');
const EXPLICIT_TOPIC = topicFlagIdx >= 0 ? argv[topicFlagIdx + 1] : '';

async function gwPost(path, body) {
  const res = await fetch(`${GATEWAY}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

async function queryAll(type) {
  const items = [];
  let cursor;
  for (let i = 0; i < 30; i += 1) {
    const res = await gwPost('/ontology/query', { query: cursor ? { type, cursor } : { type } });
    if (Array.isArray(res.items)) items.push(...res.items);
    const next = res.nextCursor ?? res.cursor;
    if (!next || next === cursor) break;
    cursor = next;
  }
  return items;
}

function loadCheckpoint() {
  try {
    if (existsSync(CHECKPOINT_PATH)) return JSON.parse(readFileSync(CHECKPOINT_PATH, 'utf8'));
  } catch {
    // ignore
  }
  return { askedMeetings: {} };
}

function saveCheckpoint(cp) {
  mkdirSync(dirname(CHECKPOINT_PATH), { recursive: true });
  writeFileSync(CHECKPOINT_PATH, JSON.stringify({ ...cp, updatedAt: new Date().toISOString() }, null, 2) + '\n', 'utf8');
}

function matchOrganizationByText(text, orgs) {
  const lower = String(text || '').toLowerCase();
  if (!lower) return null;
  for (const org of orgs) {
    if (['internal', 'vendor'].includes(org.properties.orgRole)) continue;
    const names = organizationNames(org.properties)
      .map(s => String(s || '').trim())
      .filter(s => s.length >= 2);
    if (names.some(n => lower.includes(n.toLowerCase()))) return org;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Mode 1: --org <orgId> -> Instant 1-page client background brief (read-only)
// ---------------------------------------------------------------------------
if (EXPLICIT_ORG_ID) {
  const brief = await gwPost('/ontology/functions', {
    function: 'GeneratePreMeetingBrief',
    input: { organization: { type: 'Organization', id: EXPLICIT_ORG_ID } },
  });
  console.log(JSON.stringify({ status: 'ok', mode: 'on-demand-brief', brief }, null, 2));
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Mode 2: --confirm-deck <orgId> [--topic "..."] [--apply]
// User confirmed: YES, build a tailored Pitch Deck / presentation for this client!
// Creates: (1) Feishu work task, (2) MDNCompany WorkItem, (3) SalesCollateralRequest (-> P2 workflow)
// ---------------------------------------------------------------------------
if (CONFIRM_ORG_ID) {
  const brief = await gwPost('/ontology/functions', {
    function: 'GeneratePreMeetingBrief',
    input: { organization: { type: 'Organization', id: CONFIRM_ORG_ID } },
  });
  const orgName = brief.organization?.name || CONFIRM_ORG_ID;
  const opp = brief.focusOpportunity;
  const dayKey = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const shortHash = createHash('sha256').update(`${CONFIRM_ORG_ID}|${EXPLICIT_TOPIC}|${dayKey}`).digest('hex').slice(0, 10);
  const reqKey = `deck-${dayKey}-${shortHash}`;
  const dueIso = new Date(Date.now() + 2 * 86400_000).toISOString();
  const painPoints = [
    EXPLICIT_TOPIC ? `会议/需求主题：${EXPLICIT_TOPIC}` : '',
    opp?.nextAction ? `商机下一步：${opp.nextAction}` : '',
    ...(brief.recentEvidence ?? []).slice(0, 3).map(e => `${e.name}：${briefEvidenceText(e)}`),
  ].filter(Boolean).join('\n').slice(0, 3500) || `为 ${orgName} 定制会议演示简报与 Operation Front 方案 Pitch Deck`;

  const plan = {
    organizationId: CONFIRM_ORG_ID,
    organizationName: orgName,
    opportunityId: opp?.id ?? null,
    collateralRequestKey: reqKey,
    feishuWorkTaskSummary: `[简报制作] ${orgName} — 定制会议简报 / Pitch Deck`,
    workItemId: `wi-${reqKey}`,
    dueAt: dueIso,
  };

  if (MODE !== 'apply') {
    console.log(JSON.stringify({ status: 'ok', mode: 'dry-run-confirm-deck', plan, backgroundMarkdown: brief.markdown }, null, 2));
    process.exit(0);
  }

  // 1. Trigger P2 SalesCollateralRequest -> automatically invokes GenerateTailoredPitchDeckWorkflow
  const colRes = await gwPost('/ontology/actions', {
    action: 'RequestSalesCollateral',
    requestId: `req-confirm-col-${reqKey}`,
    input: {
      requestKey: reqKey,
      name: `${orgName} — 会议定制简报 / Pitch Deck${EXPLICIT_TOPIC ? `（${EXPLICIT_TOPIC}）` : ''}`.slice(0, 500),
      collateralKind: 'pitch_deck',
      targetIndustry: brief.organization?.industry || '企业级 AI 研发转型',
      painPointsSummary: desensitizeIntakeText(painPoints, 3500, orgName),
      language: 'zh',
      deliveryChannel: 'feishu_mail',
      ownerPerson: { type: 'Person', id: 'person-sonic' },
      organization: { type: 'Organization', id: CONFIRM_ORG_ID },
      ...(opp?.id ? { opportunity: { type: 'Opportunity', id: opp.id } } : {}),
      templateAsset: { type: 'Asset', id: 'asset-sales-pitch-deck-v12' },
    },
  });

  // 2. Create MDNCompany WorkItem for tracking deck preparation
  const wiRes = await gwPost('/ontology/actions', {
    action: 'RecordWorkItem',
    requestId: `req-confirm-wi-${reqKey}`,
    input: {
      id: `wi-${reqKey}`,
      name: `[简报制作] ${orgName} 定制 Pitch Deck / 会议简报`,
      status: 'in_progress',
      project: { type: 'Project', id: 'proj-eigos' },
      ownerPerson: { type: 'Person', id: 'person-sonic' },
      description: desensitizeIntakeText(
        `已确认提前为 ${orgName} 制作定制会议简报/Pitch Deck（关联需求单 ${colRes.id}），生成后进入待审阅 Scenario 核验。`,
        1800,
      ),
      dueCondition: `会前完成定制简报评审与发送准备（${dueIso.slice(0, 10)}）`,
      sourceSystem: 'mdn_meeting_deck_prep',
      sourceId: reqKey,
      confirmationState: 'confirmed',
    },
  }).catch(err => ({ warning: err.message }));

  // 3. Create Feishu work task (Tier-1 self task record)
  const taskDedupe = `deck-work-${reqKey}`.slice(0, 64);
  const taskRes = await gwPost('/ontology/actions', {
    action: 'RequestSelfExternalAction',
    requestId: `req-confirm-task-${reqKey}`,
    input: {
      dedupeKey: taskDedupe,
      name: `[飞书工作记录] ${orgName} 定制简报 / Pitch Deck 制作`,
      connector: 'feishu_task',
      operation: 'task_create',
      targetSummary: `飞书工作记录：${orgName} 定制 Pitch Deck 制作`,
      payloadJson: JSON.stringify({
        summary: `[简报制作] ${orgName} — 定制会议简报 / Pitch Deck`,
        description: `关联本体需求单：${colRes.id}\n工作项：wi-${reqKey}\n\n${brief.markdown.slice(0, 2400)}`,
        dueAt: dueIso,
        tasklistKind: 'crm',
        ...(CRM_TASKLIST_GUID ? { tasklistId: CRM_TASKLIST_GUID } : {}),
      }),
      ownerPerson: { type: 'Person', id: 'person-sonic' },
      organization: { type: 'Organization', id: CONFIRM_ORG_ID },
      ...(opp?.id ? { opportunity: { type: 'Opportunity', id: opp.id } } : {}),
      dataScope: 'company_internal',
    },
  });

  console.log(JSON.stringify({
    status: 'ok',
    mode: 'apply-confirm-deck',
    collateralRequest: colRes,
    workItem: wiRes,
    feishuWorkTaskDispatch: taskRes,
  }, null, 2));
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Mode 3 (Scheduled Default): Scan 1–7 days ahead for upcoming client meetings
// Ask Sonic in advance: "Do you need a tailored Pitch Deck / presentation for this meeting?"
// ---------------------------------------------------------------------------
const cp = loadCheckpoint();
const env = buildAugmentedEnv(process.env);
const nowMs = Date.now();
const lookaheadEndMs = nowMs + 7 * 86400_000;

const [orgs, schedules, existingColReqs, existingDecisions] = await Promise.all([
  queryAll('Organization'),
  queryAll('ScheduleEvent').catch(() => []),
  queryAll('SalesCollateralRequest').catch(() => []),
  queryAll('Decision').catch(() => []),
]);

// Also pull upcoming 7-day Feishu primary calendar events directly so meetings not yet in ScheduleEvent are caught too!
let feishuAgenda = [];
try {
  const startIso = new Date(nowMs).toISOString();
  const endIso = new Date(lookaheadEndMs).toISOString();
  const { stdout } = await execFileAsync(
    'lark-cli',
    ['calendar', '+agenda', '--start', startIso, '--end', endIso, '--as', 'user', '--format', 'json'],
    { env, timeout: 45_000, maxBuffer: 8 * 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout.trim());
  feishuAgenda = Array.isArray(parsed?.data) ? parsed.data : [];
} catch {
  // Non-fatal; proceed with MDNCompany ScheduleEvent records
}

// Normalize upcoming meetings (2h to 7d ahead) from both ScheduleEvent & Feishu Calendar
const candidateMeetings = [];
const seenKeys = new Set();

for (const sc of schedules) {
  const p = sc.properties;
  if (!['client_meeting', 'sales_demo', 'delivery_review', 'partner_sync'].includes(p.eventKind)) continue;
  if (['cancelled', 'completed'].includes(p.status)) continue;
  const startMs = Date.parse(p.startAt || 0);
  if (!Number.isFinite(startMs) || startMs < nowMs + 2 * 3600_000 || startMs > lookaheadEndMs) continue;
  const linkedOrgRes = await gwPost('/ontology/query', {
    query: { type: 'Organization', from: { object: sc.ref, link: 'organization' } },
  }).catch(() => ({ items: [] }));
  const org = linkedOrgRes.items?.[0] ?? matchOrganizationByText(p.name, orgs);
  if (!org) continue;
  const key = `sched:${sc.ref.id}`;
  if (seenKeys.has(key)) continue;
  seenKeys.add(key);
  candidateMeetings.push({
    key,
    title: p.name,
    startAt: p.startAt,
    hoursAhead: Math.round((startMs - nowMs) / 3600_000),
    org,
    scheduleRef: sc.ref,
  });
}

const DORMANT_REMINDER_RE = /转观察|零回应|暂停|停滞|取消|已关闭|到期提醒|复盘提醒/i;
for (const ev of feishuAgenda) {
  const title = String(ev?.summary || '').trim();
  const startRaw = ev?.start_time?.datetime || ev?.start_time?.date || '';
  const startMs = Date.parse(startRaw);
  if (!title || DORMANT_REMINDER_RE.test(title) || !Number.isFinite(startMs) || startMs < nowMs + 2 * 3600_000 || startMs > lookaheadEndMs) continue;
  const org = matchOrganizationByText(`${title} ${ev?.description || ''}`, orgs);
  if (!org) continue;
  const key = `cal:${ev.event_id || createHash('sha256').update(`${title}|${startRaw}`).digest('hex').slice(0, 14)}`;
  if (seenKeys.has(key)) continue;
  seenKeys.add(key);
  candidateMeetings.push({
    key,
    title,
    startAt: new Date(startMs).toISOString(),
    hoursAhead: Math.round((startMs - nowMs) / 3600_000),
    org,
    scheduleRef: null,
  });
}

// Track orgs that already have an active/proposed SalesCollateralRequest in the last 14 days
const recentColOrgIds = new Set();
for (const c of existingColReqs) {
  const ts = Date.parse(c.properties.occurredAt || c.properties.recordedAt || 0);
  if (nowMs - ts > 14 * 86400_000) continue;
  const oRes = await gwPost('/ontology/query', {
    query: { type: 'Organization', from: { object: c.ref, link: 'organization' } },
  }).catch(() => ({ items: [] }));
  if (oRes.items?.[0]?.ref?.id) recentColOrgIds.add(oRes.items[0].ref.id);
}

const existingDecisionIds = new Set(existingDecisions.map(d => d.ref.id));
const promptsCreated = [];

for (const mtg of candidateMeetings) {
  if (cp.askedMeetings[mtg.key]) continue;
  const alreadyHasDeck = recentColOrgIds.has(mtg.org.ref.id);
  const brief = await gwPost('/ontology/functions', {
    function: 'GeneratePreMeetingBrief',
    input: {
      organization: mtg.org.ref,
      ...(mtg.scheduleRef ? { scheduleEvent: mtg.scheduleRef } : {}),
    },
  });

  const decKey = createHash('sha256').update(mtg.key).digest('hex').slice(0, 14);
  const decId = `dec-deckprep-${decKey}`;
  const startLabel = mtg.startAt.slice(0, 16).replace('T', ' ');
  const question = `即将于 ${startLabel}（约 ${mtg.hoursAhead} 小时后）与「${mtg.org.properties.name}」进行会议「${mtg.title}」。${alreadyHasDeck ? '（近 14 天已有定制物料记录，请确认是否需要更新版本）' : '是否需要提前制作定制简报 / Pitch Deck，并建立对应的飞书工作记录与交付任务？'}`;
  const confirmCmd = `~/.mdn-company/runtime/mdn-company-ctl.sh confirm-deck-prep ${mtg.org.ref.id} --apply`;

  if (MODE === 'apply') {
    if (!existingDecisionIds.has(decId)) {
      await gwPost('/ontology/actions', {
        action: 'RecordDecision',
        requestId: `req-${decId}`,
        input: {
          id: decId,
          name: `[简报制作确认] ${mtg.org.properties.name}｜${mtg.title}`.slice(0, 400),
          question: desensitizeIntakeText(question, 1800, question),
          affectedScope: `会前 1-7 天定制 Pitch Deck 筹备与飞书工作记录（${mtg.org.properties.name}）`,
          optionsSummary: `方案1（需要做简报）：执行 ${confirmCmd}，自动建飞书工作记录任务 + WorkItem + 触发 P2 生成定制 Pitch Deck；方案2（不需要）：关闭本确认项，沿用现有通用材料。`,
          project: { type: 'Project', id: 'proj-eigos' },
          deciderPerson: { type: 'Person', id: 'person-sonic' },
          sourceSystem: 'mdn_meeting_deck_prep',
          sourceId: mtg.key,
          confirmationState: 'provisional',
        },
      });
    }

    const dedupeKey = `askdeck-${decKey}`;
    await gwPost('/ontology/actions', {
      action: 'RequestSelfExternalAction',
      requestId: `req-${dedupeKey}`,
      input: {
        dedupeKey,
        name: `[会前简报确认] 是否为「${mtg.org.properties.name}」提前制作定制 Pitch Deck？`,
        connector: 'feishu_task',
        operation: 'task_create',
        targetSummary: `会前简报制作确认：${mtg.org.properties.name}`,
        payloadJson: JSON.stringify({
          summary: `[是否需做简报] ${mtg.org.properties.name}（${startLabel}｜${mtg.title}）`,
          description: `${question}\n\n如确认需要提前制作简报/Pitch Deck 并建飞书工作记录，请回复或执行：\n${confirmCmd}\n\n---\n${brief.markdown.slice(0, 2200)}`,
          dueAt: new Date(Math.max(nowMs + 4 * 3600_000, Date.parse(mtg.startAt) - 24 * 3600_000)).toISOString(),
          tasklistKind: 'crm',
          ...(CRM_TASKLIST_GUID ? { tasklistId: CRM_TASKLIST_GUID } : {}),
        }),
        ownerPerson: { type: 'Person', id: 'person-sonic' },
        organization: mtg.org.ref,
        ...(mtg.scheduleRef ? { scheduleEvent: mtg.scheduleRef } : {}),
        dataScope: 'company_internal',
      },
    });
    cp.askedMeetings[mtg.key] = { decId, orgId: mtg.org.ref.id, askedAt: new Date().toISOString() };
  }

  promptsCreated.push({
    key: mtg.key,
    orgId: mtg.org.ref.id,
    orgName: mtg.org.properties.name,
    title: mtg.title,
    startAt: mtg.startAt,
    hoursAhead: mtg.hoursAhead,
    alreadyHasDeck,
    decisionId: decId,
    confirmCmd,
  });
}

if (MODE === 'apply') saveCheckpoint(cp);

console.log(JSON.stringify({
  status: 'ok',
  mode: MODE,
  scannedScheduleEvents: schedules.length,
  scannedFeishuAgenda: feishuAgenda.length,
  upcomingClientMeetingsFound: candidateMeetings.length,
  deckPrepPromptsCount: promptsCreated.length,
  items: promptsCreated,
}, null, 2));
