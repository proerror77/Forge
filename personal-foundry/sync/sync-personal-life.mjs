#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_PERSONAL_GATEWAY_URL = 'http://127.0.0.1:4781';
export const DEFAULT_COMPANY_GATEWAY_URL = 'http://127.0.0.1:4780';

const NOISE_CHAT_RE =
  /交流群|互助群|创作者社区|实践交流|开发者.*群|技术交流|插件.*群|用户群|粉丝群|API\s*[|｜]|直连\s*[|｜]\s*API|中转|专享券|福利群|外卖|茉友社|前滩店群|领券|折扣群|促销|招聘|孵化器/i;

const FAKE_CIRCLE_NAME_RE =
  /^(?:泰拳搭子|狗友|好友|朋友|微信好友引荐群|引荐群|MMA\s*训练与格斗观赛|格斗观赛|个人爱好|兴趣圈)$/i;

const DAILY_HABIT_TASK_RE =
  /每天|每日|上限|不超\d+杯|养成习惯/;

const XML_SNIPPET_RE = /<\?xml|<msg>|local_id=\d+\)/i;

const VALID_RELATIONSHIPS = new Set([
  'self', 'partner', 'family', 'close_friend', 'friend', 'pet_buddy', 'hobby_buddy', 'service_provider', 'acquaintance',
]);
const VALID_CONNECTION_TYPES = new Set([
  'partner', 'family', 'introduced_by', 'close_friend', 'friend', 'hobby_buddy', 'pet_buddy', 'coach_student', 'service_for', 'same_circle', 'colleague_past',
]);
const VALID_CIRCLE_CATS = new Set([
  'muay_thai_fitness', 'dog_walking', 'camping_outdoor', 'skiing_surf_dive', 'social_dining', 'investing_hobby', 'home_community', 'other',
]);
const VALID_CIRCLE_ROLES = new Set(['owner', 'organizer', 'coach', 'member']);
const VALID_PARTICIPANT_ROLES = new Set(['host', 'companion', 'coach', 'vendor', 'invited']);
const VALID_SCHED_KINDS = new Set([
  'personal_booking', 'personal_appointment', 'personal_travel', 'personal_activity', 'family_event',
]);

function sha256Hex(val) {
  return createHash('sha256').update(String(val)).digest('hex');
}

function makeSlugKey(prefix, raw) {
  const hash = sha256Hex(String(raw ?? '').trim().toLowerCase()).slice(0, 16);
  return `${prefix}-${hash}`;
}

function compact(obj) {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => {
      if (v === undefined || v === null) return false;
      if (typeof v === 'string' && v.trim().length === 0) return false;
      if (Array.isArray(v) && v.length === 0) return false;
      return true;
    }),
  );
}

function desensitize(raw, maxLen = 800) {
  if (!raw) return null;
  let s = String(raw)
    .replace(/\b1[3-9]\d{9}\b/g, '[手机已脱敏]')
    .replace(/\b\d{17}[\dXx]\b/g, '[证件号已脱敏]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/g, '[密钥已脱敏]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return null;
  if (s.length > maxLen) s = `${s.slice(0, maxLen - 1)}…`;
  return s;
}

export function formatBeijingIso(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return null;
  const shifted = new Date(d.getTime() + 480 * 60_000);
  const pad = n => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}+08:00`;
}

export function normalizeIso(raw, fallbackIso = null) {
  if (!raw) return fallbackIso;
  const str = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return `${str}T09:00:00+08:00`;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(str)) {
    const t = str.replace(' ', 'T');
    return `${t.length === 16 ? t + ':00' : t}+08:00`;
  }
  const ms = Date.parse(str);
  if (Number.isFinite(ms)) return formatBeijingIso(ms);
  return fallbackIso;
}

function parseEnvFile(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const rawLine of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[k] = v;
  }
  return out;
}

function resolveLlmConfig(companyHomeDir) {
  const compEnv = parseEnvFile(join(companyHomeDir, 'env'));
  const hermesEnv = parseEnvFile(join(homedir(), '.hermes', '.env'));
  const model = (process.env.MDN_AIP_MODEL || compEnv.MDN_AIP_MODEL || 'deepseek-flash').trim();
  const baseUrl = (process.env.MDN_AIP_BASE_URL || compEnv.MDN_AIP_BASE_URL || 'https://api.deepseek.com/v1').trim().replace(/\/+$/, '');
  const apiKey = (process.env.MDN_AIP_API_KEY || compEnv.MDN_AIP_API_KEY || process.env.DEEPSEEK_API_KEY || hermesEnv.DEEPSEEK_API_KEY || '').trim();
  return { model, baseUrl, apiKey };
}

function resolveToken(homeDir, explicit, envKey) {
  if (explicit?.trim()) return explicit.trim();
  if (process.env[envKey]?.trim()) return process.env[envKey].trim();
  const p = join(homeDir, 'tokens.json');
  if (existsSync(p)) {
    const doc = JSON.parse(readFileSync(p, 'utf8'));
    const tok = doc?.tokens?.operator?.token ?? doc?.tokens?.['schedule-sync']?.token ?? null;
    if (typeof tok === 'string' && tok.length >= 16) return tok;
  }
  return null;
}

function createGatewayClient(gatewayUrl, token) {
  const base = gatewayUrl.replace(/\/+$/, '');
  async function call(path, body) {
    const res = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }
  return {
    call,
    async queryAll(type, where) {
      const items = [];
      let cursor;
      for (let i = 0; i < 20; i += 1) {
        const res = await call('/ontology/query', { query: { type, ...(where ? { where } : {}), limit: 100, ...(cursor ? { cursor } : {}) } });
        if (res.status !== 200) throw new Error(`query(${type}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
        const batch = res.data?.items ?? [];
        items.push(...batch);
        cursor = res.data?.nextCursor ?? null;
        if (!cursor || batch.length < 100) break;
      }
      return items;
    },
    async applyAction(action, requestId, input) {
      const res = await call('/ontology/actions', { action, requestId, input });
      if (res.status !== 200) {
        throw new Error(`action(${action}, ${requestId}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      }
      return res.data;
    },
    async evaluateFunction(fn, input = {}) {
      const res = await call('/ontology/functions', { function: fn, input });
      if (res.status !== 200) throw new Error(`function(${fn}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      return res.data;
    },
  };
}

async function runCmd(cmd, args, timeoutMs = 45_000) {
  const home = homedir();
  const extraPaths = [
    join(home, '.local', 'bin'),
    join(home, '.nvm', 'versions', 'node', 'v24.11.1', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  const merged = [...new Set([...(process.env.PATH ?? '').split(':').filter(Boolean), ...extraPaths])].join(':');
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, PATH: merged, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' },
    });
    return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (err) {
    return { ok: false, stdout: err?.stdout ?? '', stderr: err?.stderr ?? String(err) };
  }
}

function parseJsonBestEffort(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  try { return JSON.parse(s); } catch {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
    }
    const c = s.indexOf('[');
    const d = s.lastIndexOf(']');
    if (c >= 0 && d > c) {
      try { return JSON.parse(s.slice(c, d + 1)); } catch { return null; }
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// 1. Lightweight Source Readers (kept outside Personal CRM Ontology!)
//    Subscriptions & Quark Tracker remain dedicated operational tasks/ledgers,
//    NOT bloated CRM classes; only high-level preferences feed Sonic's profile.
// ---------------------------------------------------------------------------

function mapLegacySubStatus(raw) {
  const map = {
    keep: 'active',
    active: 'active',
    watch: 'watch',
    cancel_pending: 'cancel_pending',
    payment_failed: 'payment_failed',
    paused: 'paused',
    cancelled: 'cancelled',
    resolved: 'resolved',
    done: 'resolved',
  };
  return map[String(raw ?? 'active').toLowerCase()] ?? 'watch';
}

export async function parseSubscriptionsLedger(ledgerPath) {
  if (!ledgerPath || !existsSync(ledgerPath)) return [];
  const doc = JSON.parse(await readFile(ledgerPath, 'utf8'));
  const mutePatterns = Array.isArray(doc.mail_mute_patterns) ? doc.mail_mute_patterns : [];
  const out = [];
  for (const it of doc.items ?? []) {
    const rawId = String(it.id || it.service || '').trim();
    if (!rawId) continue;
    const service = String(it.service ?? rawId).trim();
    const matchedMute = mutePatterns.find(mp => {
      const p = String(mp.pattern ?? '').toLowerCase();
      return (p.includes('bybit') && service.toLowerCase().includes('bybit')) ||
        (p.includes('cursor') && service.toLowerCase().includes('cursor'));
    });
    const priority = ['P0', 'P1', 'P2'].includes(it.priority) ? it.priority : 'normal';
    out.push({
      id: rawId,
      name: service.slice(0, 180),
      status: mapLegacySubStatus(it.status),
      amountText: it.amount ? String(it.amount).slice(0, 200) : undefined,
      billingCycle: it.cycle ? String(it.cycle).slice(0, 120) : undefined,
      nextDueText: (it.due_date || it.next_due) ? String(it.due_date || it.next_due).slice(0, 200) : undefined,
      priority,
      muted: Boolean(it.muted),
      mutePattern: matchedMute?.pattern ? String(matchedMute.pattern).slice(0, 200) : undefined,
      why: it.why ? desensitize(it.why, 800) : undefined,
      recommendedAction: it.action ? desensitize(it.action, 500) : undefined,
    });
  }
  for (const mp of mutePatterns) {
    const pat = String(mp.pattern ?? '').trim();
    if (!pat) continue;
    if (pat.toLowerCase().includes('cursor') && !out.some(x => x.id === 'cursor-muted')) {
      out.push({
        id: 'cursor-muted',
        name: 'Cursor 订阅（已静音扣款提醒）',
        status: 'resolved',
        priority: 'normal',
        muted: true,
        mutePattern: pat,
        why: desensitize(mp.reason ?? '用户确认 Cursor 扣款不再提醒', 400),
      });
    }
  }
  return out;
}

export async function parseQuarkMediaSources(showsJsonPath, watchlistMdPath) {
  const items = [];
  const seen = new Set();

  if (showsJsonPath && existsSync(showsJsonPath)) {
    const doc = JSON.parse(await readFile(showsJsonPath, 'utf8'));
    const shows = Array.isArray(doc) ? doc : (doc.shows ?? []);
    for (const s of shows) {
      const name = String(s?.name ?? s?.title ?? '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const isActive = s.active !== false;
      const noteText = String(s.note ?? '');
      const isVariety = /综艺|真人秀|单口季|一饭封神/.test(noteText + ' ' + name);
      const isKorean = /韩剧|韩国/.test(noteText);
      items.push({
        name,
        mediaKind: isVariety ? 'variety' : (isKorean ? 'korean_drama' : 'tv_series'),
        activeTracking: isActive,
        watchStatus: isActive ? 'tracking' : (/删|弃/.test(noteText) ? 'dropped' : 'completed'),
      });
    }
  }

  if (watchlistMdPath && existsSync(watchlistMdPath)) {
    const md = await readFile(watchlistMdPath, 'utf8');
    let curKind = 'movie';
    let curStatus = 'candidate_wanted';
    for (const rawLine of md.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith('## ')) {
        if (line.includes('电影')) curKind = 'movie';
        else if (line.includes('综艺')) curKind = 'variety';
        else if (line.includes('韩剧')) curKind = 'korean_drama';
        else if (line.includes('动漫') || line.includes('动画')) curKind = 'anime';
        else if (line.includes('纪录')) curKind = 'documentary';
        else curKind = 'tv_series';
        curStatus = 'candidate_wanted';
        continue;
      }
      if (line.startsWith('### ')) {
        curStatus = line.includes('已入库') ? 'available_in_quark' : 'candidate_wanted';
        continue;
      }
      if (!line.startsWith('|') || line.startsWith('|---') || line.startsWith('| 电影') || line.startsWith('| 节目') || line.startsWith('| 剧名')) {
        continue;
      }
      const cols = line.split('|').map(c => c.trim()).filter(Boolean);
      if (cols.length < 2) continue;
      const title = cols[0].replace(/\*\*/g, '').trim();
      if (!title || title.length < 2) continue;
      const key = `${curKind}:${title.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ name: title, mediaKind: curKind, activeTracking: false, watchStatus: curStatus });
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// 2. Read-Only Collectors: WeChat Personal Conversations + Feishu Calendar/Tasks
// ---------------------------------------------------------------------------

async function loadCompanyExclusionNames(companyGatewayUrl, companyToken) {
  if (!companyToken) return { orgNames: [], personNames: [] };
  try {
    const client = createGatewayClient(companyGatewayUrl, companyToken);
    const [orgs, people] = await Promise.all([
      client.queryAll('Organization'),
      client.queryAll('Person'),
    ]);
    const orgNames = [];
    for (const o of orgs) {
      if (o.properties?.name) orgNames.push(o.properties.name);
      for (const a of o.properties?.aliases ?? []) orgNames.push(a);
    }
    const personNames = people.map(p => p.properties?.name).filter(Boolean);
    return { orgNames: [...new Set(orgNames)], personNames: [...new Set(personNames)] };
  } catch {
    return { orgNames: [], personNames: [] };
  }
}

async function collectPersonalWeChatThreads(days, maxChats = 45, msgsPerChat = 20) {
  const sessionsRes = await runCmd('wx', ['sessions', '--limit', '150', '--json'], 30_000);
  if (!sessionsRes.ok) return { status: 'error', error: sessionsRes.stderr.slice(0, 200), threads: [] };
  const parsed = parseJsonBestEffort(sessionsRes.stdout);
  const rawSessions = Array.isArray(parsed) ? parsed : (parsed?.sessions ?? parsed?.data ?? []);

  const cutoffMs = Date.now() - days * 86_400_000;
  const threads = [];

  for (const s of rawSessions) {
    if (threads.length >= maxChats) break;
    const username = String(s?.username ?? '');
    const chatType = String(s?.chat_type ?? '');
    const chatTitle = String(s?.chat ?? username).trim();
    if (!username || !chatTitle) continue;
    if (username.startsWith('gh_') || username.startsWith('brand') || username.startsWith('@placeholder') ||
        username === 'notifymessage' || username === 'weixin' || username === 'filehelper' || username.endsWith('@openim')) {
      continue;
    }
    if (chatType === 'official_account' || chatType === 'system') continue;
    if (NOISE_CHAT_RE.test(chatTitle)) continue;

    const tsSec = Number(s?.timestamp ?? 0);
    if (tsSec > 0 && tsSec * 1000 < cutoffMs) continue;

    const histRes = await runCmd('wx', ['history', username, '--limit', String(msgsPerChat), '--json'], 20_000);
    if (!histRes.ok) continue;
    const hParsed = parseJsonBestEffort(histRes.stdout);
    const msgs = Array.isArray(hParsed) ? hParsed : (hParsed?.messages ?? hParsed?.data ?? []);
    const cleanLines = [];
    let latestIso = null;
    for (const m of msgs) {
      const tStr = String(m?.time ?? m?.create_time ?? '');
      const tIso = normalizeIso(tStr);
      if (tIso && Date.parse(tIso) < cutoffMs) continue;
      if (tIso && (!latestIso || tIso > latestIso)) latestIso = tIso;
      const txt = String(m?.content ?? m?.text ?? '').replace(/\s+/g, ' ').trim();
      if (!txt || XML_SNIPPET_RE.test(txt) || txt.startsWith('[图片]') || txt.startsWith('[表情]') || txt.startsWith('[视频]')) {
        continue;
      }
      const sender = String(m?.sender_name ?? m?.sender ?? (m?.is_self ? '我' : '对方')).trim();
      cleanLines.push(`[${tStr || ''}] ${sender}: ${desensitize(txt, 220)}`);
    }
    if (cleanLines.length === 0) continue;

    threads.push({
      sourceChannel: 'wechat',
      chatId: username,
      chatTitle,
      isGroup: Boolean(s?.is_group || chatType === 'group' || username.endsWith('@chatroom')),
      latestAt: latestIso ?? formatBeijingIso(new Date()),
      transcript: cleanLines.slice(-msgsPerChat).join('\n').slice(0, 2600),
    });
  }
  return { status: 'ok', threads };
}

async function collectFeishuCalendarAndTasks(nowDate) {
  const startIso = formatBeijingIso(nowDate.getTime() - 14 * 86_400_000);
  const endIso = formatBeijingIso(nowDate.getTime() + 60 * 86_400_000);
  const [calRes, taskRes] = await Promise.all([
    runCmd('lark-cli', ['calendar', '+agenda', '--start', startIso, '--end', endIso, '--as', 'user', '--format', 'json'], 45_000),
    runCmd('lark-cli', ['task', '+get-my-tasks', '--complete=false', '--as', 'user', '--format', 'json'], 45_000),
  ]);
  const calData = calRes.ok ? parseJsonBestEffort(calRes.stdout) : null;
  const rawCal = Array.isArray(calData?.data) ? calData.data : (calData?.data?.items ?? []);
  const calendarEvents = rawCal.map(e => ({
    eventId: String(e?.event_id ?? ''),
    summary: String(e?.summary ?? ''),
    startAt: normalizeIso(e?.start_time?.datetime ?? e?.start_time?.date),
    endAt: normalizeIso(e?.end_time?.datetime ?? e?.end_time?.date),
    description: desensitize(e?.description ?? '', 360) ?? '',
  }));

  const taskData = taskRes.ok ? parseJsonBestEffort(taskRes.stdout) : null;
  const rawTasks = taskData?.data?.items ?? [];
  const openTasks = rawTasks.map(t => ({
    taskId: String(t?.guid ?? ''),
    summary: String(t?.summary ?? ''),
    dueAt: normalizeIso(t?.due_at),
  }));

  return { calendarEvents, openTasks };
}

// ---------------------------------------------------------------------------
// 3. LLM-Native Personal CRM & Relationship Graph Extractor (PersonalLife 0.3.0)
// ---------------------------------------------------------------------------

const PERSONAL_CRM_SYSTEM_PROMPT = [
  '你是 Sonic 的个人 CRM 与私人行程本体（PersonalLife 0.4.0）知识图谱构建引擎。',
  '核心职责只有三件事：',
  '1) 维护个人 CRM（人物档案 PersonalContact + 真实微信群/俱乐部圈子 PersonalCircle）',
  '2) 记住人与人之间、人与圈子之间、人与行程之间的【带属性关系图谱】（PersonalContactConnection / PersonalContactCircle / PersonalScheduleParticipant）',
  '3) 维护统一私人行程（PersonalScheduleEvent，含结构化 EventVenue 场馆属性）与真正一次性的个人待办（PersonalTask）',
  '',
  '【建模纪律：严分 Class 与 StructType Attribute】',
  '- 严禁把公司商务/客户/售前/货代/交付/招聘（见 companyExclusionNames，以及明显因商业项目/货代合作被朋友引荐的商业客户）混入个人本体！朋友引荐客户时，只保留朋友本人，不把商业客户建进个人 CRM！',
  '- 【selfProfile.lifestyle（LifestyleProfile 结构化属性包）】：把 Sonic 自己的个人规则、宠物日常照护、场所偏好、运动爱好按字段结构化写入：',
  '  * personalRules：个人底线与习惯（如饮酒上限不超3杯等）',
  '  * petCare：宠物日常照护规则、保健品、遛狗路线',
  '  * spotPrefs：偏好的餐厅/露台/酒吧/营地特征（如可带狗、可抽烟露台、泰国菜等）',
  '  * hobbies：泰拳/MMA、滑雪、露营、潜水等运动爱好',
  '- 【circles】：只抽取真实存在的微信群聊（isGroup=true 且非噪音）或真实实体俱乐部/拳馆/营地社群！绝不把“泰拳搭子”“狗友”“好友引荐”等抽象标签当成 Circle（这些放进联系人的 tags）！',
  '- 【contacts】：只抽取真实互动过的个人联系人（家人、伴侣、好友、狗友、泰拳/露营/滑雪友、阿姨/维修师傅/教练等服务对接人），不要抽取无意义的纯表情路人。若对方有明显偏好/习惯，也可填可选 lifestyle 结构化字段。',
  '- 【connections（重中之重！）】：务必从对话和群聊中抽取人与人之间的关系（Sonic 与联系人、联系人与联系人之间谁引荐谁/家人/伴侣/同圈拳友/狗友/教练/服务关系），context 写明背景（≤80字）。',
  '- 【schedules】：统一收纳所有带具体时间点的私人活动（聚会、赛事、演唱会、约练泰拳/MMA、正骨理疗、露营旅行、师傅上门修地暖、体检）。地点同时提供 location 简要文本与结构化 venue（placeName / area / address / dogFriendly / smokingAllowed / venueNotes）；所有同行人/教练/师傅放 participants 数组（支持多人！）。',
  '  * 同一个事件若在飞书日历和微信中同时出现（例如 ONE 174 冠军赛），合并成【1条】，若最新对话显示已取消，status 必须为 "cancelled"！',
  '- 【tasks】：只抽取真正具备“完成/取消”终点的一次性个人待办（如续办狗证、买狗保险、预约体检、办卡等）。不要把每日习惯（如每天喂保健品）当成 Task；若关联行程已取消则不要抽取。',
  '- 严禁编造对话中未出现的事实；严禁输出手机号、身份证号、银行卡号或密钥。',
  '',
  '【输出严格 JSON Schema】',
  '{',
  '  "selfProfile": {',
  '    "tags": ["泰拳", "养狗", "露营", "滑雪", "追剧"],',
  '    "preferences": "汇总摘要（中文≤300字或null）",',
  '    "lifestyle": {',
  '      "personalRules": "个人底线与习惯规则或null",',
  '      "petCare": "宠物照护/保健品/遛狗路线或null",',
  '      "spotPrefs": "场所与餐饮偏好或null",',
  '      "hobbies": "运动与兴趣爱好或null"',
  '    }',
  '  },',
  '  "circles": [{',
  '    "key": "简短英文slug",',
  '    "name": "真实群聊或俱乐部名",',
  '    "category": "muay_thai_fitness|dog_walking|camping_outdoor|skiing_surf_dive|social_dining|investing_hobby|home_community|other",',
  '    "chatRef": "原微信群chatId或null",',
  '    "description": "群聊定位与常组织活动摘要",',
  '    "activeStatus": "active|occasional|archived"',
  '  }],',
  '  "contacts": [{',
  '    "key": "简短英文slug",',
  '    "name": "称呼或备注名",',
  '    "relationship": "partner|family|close_friend|friend|pet_buddy|hobby_buddy|service_provider|acquaintance",',
  '    "tags": ["泰拳", "狗友"],',
  '    "aliases": ["别名或群内昵称"],',
  '    "wechatHandle": "原私聊名或chatId或null",',
  '    "interactionSummary": "近期互动摘要（中文≤120字）",',
  '    "preferences": "对方偏好/特点/关键备忘或null",',
  '    "lifestyle": { "personalRules": null, "petCare": null, "spotPrefs": null, "hobbies": null },',
  '    "lastContactedAt": "ISO+08:00或null",',
  '    "circleMemberships": [{ "circleKey": "circle的key", "role": "owner|organizer|coach|member", "note": "可选简短说明或null" }]',
  '  }],',
  '  "connections": [{',
  '    "fromKey": "self-sonic或某contact的key",',
  '    "toKey": "另一contact的key",',
  '    "relationType": "partner|family|introduced_by|close_friend|friend|hobby_buddy|pet_buddy|coach_student|service_for|same_circle|colleague_past",',
  '    "context": "关系背景或认识来源（中文≤80字）"',
  '  }],',
  '  "schedules": [{',
  '    "key": "简短英文slug",',
  '    "name": "纯私人行程标题（严禁带[公司]前缀）",',
  '    "eventKind": "personal_booking|personal_appointment|personal_travel|personal_activity|family_event",',
  '    "startAt": "ISO+08:00",',
  '    "endAt": "ISO+08:00或null",',
  '    "location": "地点简要文本或null",',
  '    "venue": { "placeName": "场馆/地点名", "area": "商圈或区域或null", "address": "详细地址或入口或null", "dogFriendly": false, "smokingAllowed": false, "venueNotes": "可选说明或null" },',
  '    "notes": "备注/预算/取消原因或null",',
  '    "externalCalendarEventId": "若来自飞书日历填原eventId否则null",',
  '    "status": "tentative|confirmed|synced|cancelled",',
  '    "participants": [{ "contactKey": "contact的key", "role": "host|companion|coach|vendor|invited" }],',
  '    "circleKey": "关联circle的key或null"',
  '  }],',
  '  "tasks": [{',
  '    "key": "简短英文slug",',
  '    "name": "纯一次性个人待办标题",',
  '    "dueAt": "ISO+08:00或null",',
  '    "notes": "备注或null",',
  '    "externalTaskId": "若来自飞书待办填原taskId否则null",',
  '    "contactKeys": ["关联contact的key"],',
  '    "scheduleKey": "若绑定某私人行程填schedule的key否则null"',
  '  }]',
  '}',
  '只返回合法 JSON 对象，不含 Markdown 代码块。无内容的数组返回 []。',
].join('\n');

async function extractBatchWithDeepSeek(payload, llmConfig) {
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const res = await fetch(`${llmConfig.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${llmConfig.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: llmConfig.model,
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: PERSONAL_CRM_SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify(payload) },
          ],
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) {
        throw new Error(`DeepSeek HTTP ${res.status}: ${(await res.text()).slice(0, 240)}`);
      }
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content ?? '{}';
      return parseJsonBestEffort(content) ?? {};
    } catch (err) {
      lastErr = err;
      if (attempt === 2) throw lastErr;
    }
  }
  return {};
}

function canonicalEventFingerprint(name, startAtIso) {
  const raw = String(name ?? '').trim().toLowerCase();
  if (/one\s*174/i.test(raw)) return 'event:one174';
  if (/任贤齐/.test(raw)) return 'event:renxianqi-concert';
  if (/一月一露.*元旦|元旦.*一月一露|烧竹塔/.test(raw)) return 'event:yiyueyilu-newyear';
  const cleaned = raw.replace(/[（(][^）)]*[）)]/g, '').replace(/[\s·\-—_，,。.!！?？]/g, '');
  const day = startAtIso ? startAtIso.slice(0, 10) : 'nodate';
  return `${cleaned}|${day}`;
}

function isAnonymousEmojiOnlyName(name) {
  const s = String(name ?? '').trim();
  if (!s) return true;
  // Strip emojis, whitespace, punctuation; if nothing alphanumeric or CJK remains, skip noise!
  const core = s.replace(/[^\p{L}\p{N}]/gu, '');
  return core.length === 0;
}

function sanitizeLifestyle(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = compact({
    personalRules: desensitize(raw.personalRules, 1100),
    petCare: desensitize(raw.petCare, 1100),
    mediaTaste: desensitize(raw.mediaTaste, 1100),
    spotPrefs: desensitize(raw.spotPrefs, 1100),
    hobbies: desensitize(raw.hobbies, 1100),
  });
  return Object.keys(out).length > 0 ? out : null;
}

function mergeLifestyleBuffers(target, src) {
  if (!src) return;
  for (const field of ['personalRules', 'petCare', 'mediaTaste', 'spotPrefs', 'hobbies']) {
    const val = src[field];
    if (!val) continue;
    if (!target[field]) target[field] = [val];
    else if (!target[field].includes(val)) target[field].push(val);
  }
}

function finalizeLifestyleBuffer(buf) {
  const out = {};
  for (const field of ['personalRules', 'petCare', 'mediaTaste', 'spotPrefs', 'hobbies']) {
    if (buf[field]?.length) {
      out[field] = buf[field].join('；').slice(0, 1180);
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizeVenue(raw, fallbackLocation) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const placeName = desensitize(r.placeName || fallbackLocation, 190);
  if (!placeName) return null;
  const out = compact({
    placeName,
    area: desensitize(r.area, 110),
    address: desensitize(r.address, 380),
    venueNotes: desensitize(r.venueNotes, 580),
  });
  if (typeof r.dogFriendly === 'boolean') out.dogFriendly = r.dogFriendly;
  if (typeof r.smokingAllowed === 'boolean') out.smokingAllowed = r.smokingAllowed;
  return out;
}

function mergeExtractions(batches) {
  const selfTags = new Set();
  const selfPrefChunks = [];
  const selfLifestyleBuf = {};

  const circles = [];
  const circleKeyMap = new Map(); // raw key / norm name -> canonical circle item

  const contacts = [];
  const contactKeyMap = new Map(); // raw key / norm name -> canonical contact item

  const connections = [];
  const seenConns = new Set();

  const schedules = [];
  const scheduleByFp = new Map();
  const scheduleKeyMap = new Map();

  const tasks = [];
  const seenTasks = new Set();

  for (const b of batches) {
    if (!b || typeof b !== 'object') continue;

    // 1. Self profile attributes (structured LifestyleProfile + summary)
    if (b.selfProfile && typeof b.selfProfile === 'object') {
      for (const t of Array.isArray(b.selfProfile.tags) ? b.selfProfile.tags : []) {
        const clean = desensitize(t, 40);
        if (clean) selfTags.add(clean);
      }
      const pref = desensitize(b.selfProfile.preferences, 600);
      if (pref && !selfPrefChunks.includes(pref)) selfPrefChunks.push(pref);
      mergeLifestyleBuffers(selfLifestyleBuf, sanitizeLifestyle(b.selfProfile.lifestyle));
    }

    // 2. Real Circles ONLY (reject abstract tags!)
    for (const c of Array.isArray(b.circles) ? b.circles : []) {
      if (!c?.name || /^\[(?:公司|company)\]/i.test(String(c.name))) continue;
      const cleanName = desensitize(c.name, 140);
      if (!cleanName || FAKE_CIRCLE_NAME_RE.test(cleanName)) continue;
      const norm = (c.chatRef && String(c.chatRef).includes('@chatroom'))
        ? String(c.chatRef).trim().toLowerCase()
        : cleanName.toLowerCase();
      let canonical = circleKeyMap.get(norm);
      if (!canonical) {
        canonical = {
          key: c.key || makeSlugKey('cir', norm),
          name: cleanName,
          category: VALID_CIRCLE_CATS.has(c.category) ? c.category : 'other',
          chatRef: c.chatRef ? String(c.chatRef).slice(0, 120) : undefined,
          description: desensitize(c.description, 600) ?? undefined,
          activeStatus: ['active', 'occasional', 'archived'].includes(c.activeStatus) ? c.activeStatus : 'active',
        };
        circles.push(canonical);
        circleKeyMap.set(norm, canonical);
      } else if (!canonical.chatRef && c.chatRef) {
        canonical.chatRef = String(c.chatRef).slice(0, 120);
      }
      if (c.key) circleKeyMap.set(String(c.key), canonical);
      circleKeyMap.set(cleanName.toLowerCase(), canonical);
    }

    // 3. Contacts (Personal CRM)
    for (const c of Array.isArray(b.contacts) ? b.contacts : []) {
      if (!c?.name || /^\[(?:公司|company)\]/i.test(String(c.name))) continue;
      const cleanName = desensitize(c.name, 120);
      if (!cleanName || isAnonymousEmojiOnlyName(cleanName)) continue;
      if (c.relationship === 'self' || /^sonic$/i.test(cleanName)) {
        if (c.preferences) {
          const p = desensitize(c.preferences, 400);
          if (p && !selfPrefChunks.includes(p)) selfPrefChunks.push(p);
        }
        continue;
      }
      const norm = cleanName.toLowerCase();
      let canonical = contactKeyMap.get(norm) ?? (c.wechatHandle ? contactKeyMap.get(`wx:${String(c.wechatHandle).toLowerCase()}`) : null);
      if (!canonical) {
        canonical = {
          key: c.key || makeSlugKey('con', norm),
          name: cleanName,
          relationship: VALID_RELATIONSHIPS.has(c.relationship) ? c.relationship : 'friend',
          tags: new Set((Array.isArray(c.tags) ? c.tags : []).map(t => desensitize(t, 40)).filter(Boolean)),
          aliases: new Set((Array.isArray(c.aliases) ? c.aliases : []).map(a => desensitize(a, 60)).filter(Boolean)),
          wechatHandle: c.wechatHandle ? desensitize(c.wechatHandle, 120) : undefined,
          interactionSummary: desensitize(c.interactionSummary, 600) ?? undefined,
          preferences: desensitize(c.preferences, 400) ?? undefined,
          lifestyleBuf: {},
          lastContactedAt: normalizeIso(c.lastContactedAt) ?? undefined,
          circleMemberships: [],
        };
        mergeLifestyleBuffers(canonical.lifestyleBuf, sanitizeLifestyle(c.lifestyle));
        contacts.push(canonical);
        contactKeyMap.set(norm, canonical);
      } else {
        for (const t of Array.isArray(c.tags) ? c.tags : []) {
          const ct = desensitize(t, 40);
          if (ct) canonical.tags.add(ct);
        }
        for (const a of Array.isArray(c.aliases) ? c.aliases : []) {
          const ca = desensitize(a, 60);
          if (ca) canonical.aliases.add(ca);
        }
        if (!canonical.wechatHandle && c.wechatHandle) canonical.wechatHandle = desensitize(c.wechatHandle, 120);
        if (!canonical.preferences && c.preferences) canonical.preferences = desensitize(c.preferences, 400);
        mergeLifestyleBuffers(canonical.lifestyleBuf, sanitizeLifestyle(c.lifestyle));
        if (c.lastContactedAt && (!canonical.lastContactedAt || normalizeIso(c.lastContactedAt) > canonical.lastContactedAt)) {
          canonical.lastContactedAt = normalizeIso(c.lastContactedAt);
        }
      }
      // Attach circle memberships resolved in this batch
      for (const cm of Array.isArray(c.circleMemberships) ? c.circleMemberships : []) {
        const cir = circleKeyMap.get(String(cm?.circleKey ?? '')) ?? circleKeyMap.get(String(cm?.circleKey ?? '').toLowerCase());
        if (cir && !canonical.circleMemberships.some(x => x.circleKey === cir.key)) {
          canonical.circleMemberships.push({
            circleKey: cir.key,
            role: VALID_CIRCLE_ROLES.has(cm?.role) ? cm.role : 'member',
            note: desensitize(cm?.note, 160) ?? undefined,
          });
        }
      }
      if (c.key) contactKeyMap.set(String(c.key), canonical);
      contactKeyMap.set(norm, canonical);
      if (canonical.wechatHandle) contactKeyMap.set(`wx:${canonical.wechatHandle.toLowerCase()}`, canonical);
    }

    // 4. Connections (Person <-> Person)
    for (const cn of Array.isArray(b.connections) ? b.connections : []) {
      if (!cn?.fromKey || !cn?.toKey) continue;
      const fromKey = String(cn.fromKey).trim() === 'self-sonic'
        ? 'self-sonic'
        : (contactKeyMap.get(String(cn.fromKey))?.key ?? contactKeyMap.get(String(cn.fromKey).toLowerCase())?.key);
      const toKey = String(cn.toKey).trim() === 'self-sonic'
        ? 'self-sonic'
        : (contactKeyMap.get(String(cn.toKey))?.key ?? contactKeyMap.get(String(cn.toKey).toLowerCase())?.key);
      if (!fromKey || !toKey || fromKey === toKey) continue;
      const relType = VALID_CONNECTION_TYPES.has(cn.relationType) ? cn.relationType : 'friend';
      const dedup = `${fromKey}|${toKey}`;
      if (seenConns.has(dedup)) continue;
      seenConns.add(dedup);
      connections.push({
        fromKey,
        toKey,
        relationType: relType,
        context: desensitize(cn.context, 240) ?? undefined,
      });
    }

    // 5. Unified Deduplicated Schedules (with Many-to-Many Participants!)
    for (const sc of Array.isArray(b.schedules) ? b.schedules : []) {
      if (!sc?.name || /^\[(?:公司|company)\]/i.test(String(sc.name))) continue;
      const startAt = normalizeIso(sc.startAt);
      if (!startAt) continue;
      const fp = canonicalEventFingerprint(sc.name, startAt);
      const resolvedParts = [];
      for (const p of Array.isArray(sc.participants) ? sc.participants : []) {
        const c = contactKeyMap.get(String(p?.contactKey ?? '')) ?? contactKeyMap.get(String(p?.contactKey ?? '').toLowerCase());
        if (c) {
          resolvedParts.push({
            contactKey: c.key,
            role: VALID_PARTICIPANT_ROLES.has(p?.role) ? p.role : 'companion',
          });
        }
      }
      const resolvedCircle = sc.circleKey
        ? (circleKeyMap.get(String(sc.circleKey)) ?? circleKeyMap.get(String(sc.circleKey).toLowerCase()))
        : null;

      const resolvedVenue = sanitizeVenue(sc.venue, sc.location);
      let canonical = scheduleByFp.get(fp);
      if (!canonical) {
        canonical = {
          key: sc.key || makeSlugKey('ev', fp),
          fp,
          name: desensitize(sc.name, 140),
          eventKind: VALID_SCHED_KINDS.has(sc.eventKind) ? sc.eventKind : 'personal_activity',
          startAt,
          endAt: normalizeIso(sc.endAt) ?? undefined,
          location: desensitize(sc.location || resolvedVenue?.placeName, 160) ?? undefined,
          venue: resolvedVenue ?? undefined,
          notes: desensitize(sc.notes, 600) ?? undefined,
          externalCalendarEventId: sc.externalCalendarEventId ? String(sc.externalCalendarEventId).slice(0, 180) : undefined,
          status: ['tentative', 'confirmed', 'synced', 'cancelled'].includes(sc.status) ? sc.status : 'confirmed',
          participants: resolvedParts,
          circleKey: resolvedCircle?.key ?? undefined,
        };
        schedules.push(canonical);
        scheduleByFp.set(fp, canonical);
      } else {
        // Cancelled always wins over tentative/confirmed/synced!
        if (sc.status === 'cancelled') {
          canonical.status = 'cancelled';
          if (sc.notes && (!canonical.notes || !canonical.notes.includes(sc.notes))) {
            canonical.notes = desensitize(`${canonical.notes ? canonical.notes + ' | ' : ''}${sc.notes}`, 600);
          }
        }
        if (!canonical.externalCalendarEventId && sc.externalCalendarEventId) {
          canonical.externalCalendarEventId = String(sc.externalCalendarEventId).slice(0, 180);
        }
        if (!canonical.location && (sc.location || resolvedVenue?.placeName)) {
          canonical.location = desensitize(sc.location || resolvedVenue?.placeName, 160);
        }
        if (resolvedVenue) {
          canonical.venue = compact({ ...(canonical.venue ?? {}), ...resolvedVenue });
        }
        if (!canonical.circleKey && resolvedCircle) canonical.circleKey = resolvedCircle.key;
        for (const rp of resolvedParts) {
          if (!canonical.participants.some(x => x.contactKey === rp.contactKey)) {
            canonical.participants.push(rp);
          }
        }
      }
      if (sc.key) scheduleKeyMap.set(String(sc.key), canonical);
    }

    // 6. Actionable One-Off Tasks ONLY
    for (const tk of Array.isArray(b.tasks) ? b.tasks : []) {
      if (!tk?.name || /^\[(?:公司|company)\]/i.test(String(tk.name))) continue;
      const cleanName = desensitize(tk.name, 180);
      if (!cleanName || DAILY_HABIT_TASK_RE.test(cleanName)) continue;
      // Skip stale ticket tasks for already-cancelled ONE 174!
      const linkedSched = tk.scheduleKey ? scheduleKeyMap.get(String(tk.scheduleKey)) : null;
      if (linkedSched?.status === 'cancelled') continue;
      if (/one\s*174.*票|买.*one\s*174/i.test(cleanName) && scheduleByFp.get('event:one174')?.status === 'cancelled') {
        continue;
      }
      const norm = cleanName.toLowerCase();
      if (seenTasks.has(norm)) continue;
      seenTasks.add(norm);
      const contactKeys = (Array.isArray(tk.contactKeys) ? tk.contactKeys : [])
        .map(k => (contactKeyMap.get(String(k)) ?? contactKeyMap.get(String(k).toLowerCase()))?.key)
        .filter(Boolean);
      tasks.push({
        key: tk.key || makeSlugKey('tk', norm),
        name: cleanName,
        dueAt: normalizeIso(tk.dueAt) ?? undefined,
        notes: desensitize(tk.notes, 500) ?? undefined,
        externalTaskId: tk.externalTaskId ? String(tk.externalTaskId).slice(0, 180) : undefined,
        contactKeys: [...new Set(contactKeys)],
        scheduleKey: linkedSched?.key ?? undefined,
      });
    }
  }

  // Finalize Set -> Array & Struct buffers on contacts
  const finalizedContacts = contacts.map(({ lifestyleBuf, ...c }) => ({
    ...c,
    tags: [...c.tags].slice(0, 15),
    aliases: [...c.aliases].slice(0, 10),
    lifestyle: finalizeLifestyleBuffer(lifestyleBuf) ?? undefined,
  }));

  return {
    selfProfile: {
      tags: [...selfTags].slice(0, 20),
      preferences: selfPrefChunks.join('；').slice(0, 2000) || null,
      lifestyle: finalizeLifestyleBuffer(selfLifestyleBuf) ?? {},
    },
    circles,
    contacts: finalizedContacts,
    connections,
    schedules,
    tasks,
  };
}

// ---------------------------------------------------------------------------
// 4. Main Sync Pipeline -> PersonalLife 0.3.0 (Lean 4-Class Personal CRM!)
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const home = homedir();
  const opts = {
    mode: 'dry-run',
    days: 30,
    maxChats: 45,
    msgsPerChat: 20,
    personalHomeDir: resolve(process.env.MDN_PERSONAL_HOME ?? join(home, '.mdn-personal')),
    personalGatewayUrl: process.env.PERSONAL_GATEWAY_URL ?? DEFAULT_PERSONAL_GATEWAY_URL,
    personalToken: null,
    companyHomeDir: resolve(process.env.MDN_COMPANY_HOME ?? join(home, '.mdn-company')),
    companyGatewayUrl: process.env.MDN_GATEWAY_URL ?? DEFAULT_COMPANY_GATEWAY_URL,
    companyToken: null,
    showsJsonPath: join(home, 'tools', 'quark-tracker', 'shows.json'),
    watchlistMdPath: join(home, 'tools', 'quark-tracker', 'watchlist.md'),
    skipWechat: false,
    skipFeishu: false,
    injectedFile: null,
    nowIso: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') opts.mode = 'dry-run';
    else if (a === '--apply') opts.mode = 'apply';
    else if (a === '--days') opts.days = Math.max(1, Math.min(90, Number(argv[++i] ?? 30)));
    else if (a === '--max-chats') opts.maxChats = Math.max(1, Math.min(100, Number(argv[++i] ?? 45)));
    else if (a === '--personal-home') opts.personalHomeDir = resolve(argv[++i] ?? '');
    else if (a === '--personal-gateway-url') opts.personalGatewayUrl = String(argv[++i] ?? DEFAULT_PERSONAL_GATEWAY_URL).trim();
    else if (a === '--personal-token') opts.personalToken = String(argv[++i] ?? '').trim();
    else if (a === '--company-home') opts.companyHomeDir = resolve(argv[++i] ?? '');
    else if (a === '--company-gateway-url') opts.companyGatewayUrl = String(argv[++i] ?? DEFAULT_COMPANY_GATEWAY_URL).trim();
    else if (a === '--company-token') opts.companyToken = String(argv[++i] ?? '').trim();
    else if (a === '--shows-json') opts.showsJsonPath = resolve(argv[++i] ?? '');
    else if (a === '--watchlist-md') opts.watchlistMdPath = resolve(argv[++i] ?? '');
    else if (a === '--skip-wechat') opts.skipWechat = true;
    else if (a === '--skip-feishu') opts.skipFeishu = true;
    else if (a === '--injected-file') opts.injectedFile = resolve(argv[++i] ?? '');
    else if (a === '--now') opts.nowIso = String(argv[++i] ?? '').trim();
    else throw new Error(`未知参数: ${a}`);
  }
  return opts;
}

export async function runPersonalLifeSync(opts) {
  const nowDate = opts.nowIso ? new Date(opts.nowIso) : new Date();
  const nowIso = formatBeijingIso(nowDate);
  const personalToken = resolveToken(opts.personalHomeDir, opts.personalToken, 'PERSONAL_OPERATOR_TOKEN');
  if (!personalToken) throw new Error(`缺少 PersonalLife 令牌（检查 ${join(opts.personalHomeDir, 'tokens.json')}）`);
  const personalClient = createGatewayClient(opts.personalGatewayUrl, personalToken);

  const companyToken = resolveToken(opts.companyHomeDir, opts.companyToken, 'MDN_OPERATOR_TOKEN');
  const companyExclusion = await loadCompanyExclusionNames(opts.companyGatewayUrl, companyToken);

  // Read lightweight Quark tracker summary ONLY as Sonic's personal media preference attribute (NOT 84 objects!)
  const mediaList = await parseQuarkMediaSources(opts.showsJsonPath, opts.watchlistMdPath);
  const activeShowCount = mediaList.filter(m => m.activeTracking).length;
  const mediaPrefLine = mediaList.length > 0
    ? `夸克追剧偏好（自动化运维任务）：在追 ${activeShowCount} 部、总片单 ${mediaList.length} 部，偏好 4K 剧集/韩剧/电影/综艺`
    : null;

  // Collect personal WeChat + Feishu Calendar/Tasks (or injected fixture for Gate 12)
  let wechatThreads = [];
  let feishuData = { calendarEvents: [], openTasks: [] };
  if (opts.injectedFile) {
    const inj = JSON.parse(await readFile(opts.injectedFile, 'utf8'));
    wechatThreads = inj.wechatThreads ?? [];
    feishuData = { calendarEvents: inj.calendarEvents ?? [], openTasks: inj.openTasks ?? [] };
  } else {
    const [wxRes, fsRes] = await Promise.all([
      opts.skipWechat ? Promise.resolve({ status: 'skipped', threads: [] }) : collectPersonalWeChatThreads(opts.days, opts.maxChats, opts.msgsPerChat),
      opts.skipFeishu ? Promise.resolve({ calendarEvents: [], openTasks: [] }) : collectFeishuCalendarAndTasks(nowDate),
    ]);
    wechatThreads = wxRes.threads ?? [];
    feishuData = fsRes;
  }

  // LLM Extraction in chunks of 6 threads (2x concurrency for faster & timeout-safe extraction)
  const llmConfig = resolveLlmConfig(opts.companyHomeDir);
  const batchOutputs = [];
  if (llmConfig.apiKey && (wechatThreads.length > 0 || feishuData.calendarEvents.length > 0 || feishuData.openTasks.length > 0)) {
    const chunkSize = 6;
    const threadChunks = [];
    for (let i = 0; i < wechatThreads.length; i += chunkSize) {
      threadChunks.push(wechatThreads.slice(i, i + chunkSize));
    }
    if (threadChunks.length === 0) threadChunks.push([]);

    const concurrency = 2;
    for (let i = 0; i < threadChunks.length; i += concurrency) {
      const slice = threadChunks.slice(i, i + concurrency);
      const results = await Promise.all(
        slice.map((threads, offset) => {
          const idx = i + offset;
          const batchPayload = {
            currentTimeBeijing: nowIso,
            companyExclusionNames: companyExclusion,
            wechatThreads: threads,
            ...(idx === 0 ? { feishuCalendarEvents: feishuData.calendarEvents, feishuOpenTasks: feishuData.openTasks } : {}),
          };
          return extractBatchWithDeepSeek(batchPayload, llmConfig);
        }),
      );
      batchOutputs.push(...results);
    }
  }
  const graph = mergeExtractions(batchOutputs);

  const summary = {
    status: 'ok',
    mode: opts.mode,
    ontology: 'PersonalLife',
    version: '0.4.0',
    gatewayUrl: opts.personalGatewayUrl,
    collected: {
      wechatThreads: wechatThreads.length,
      feishuCalendarEvents: feishuData.calendarEvents.length,
      feishuOpenTasks: feishuData.openTasks.length,
      llmBatches: batchOutputs.length,
    },
    extractedCounts: {
      circles: graph.circles.length,
      contacts: graph.contacts.length,
      connections: graph.connections.length,
      schedules: graph.schedules.length,
      tasks: graph.tasks.length,
    },
    written: {
      selfProfile: 0,
      circles: 0,
      contacts: 0,
      connections: 0,
      schedules: 0,
      tasks: 0,
    },
    errors: [],
  };

  if (opts.mode === 'dry-run') {
    summary.preview = {
      selfProfile: {
        tags: graph.selfProfile.tags,
        preferences: [graph.selfProfile.preferences, mediaPrefLine].filter(Boolean).join('；'),
      },
      circles: graph.circles.map(x => `${x.name} (${x.category})`),
      contacts: graph.contacts.map(x => `${x.name} [${x.relationship}] tags=${JSON.stringify(x.tags)}`),
      connections: graph.connections.map(x => `${x.fromKey} --(${x.relationType}: ${x.context ?? ''})--> ${x.toKey}`),
      schedules: graph.schedules.map(x => `${x.name} [${x.status}] (${x.startAt}) participants=${x.participants.length}`),
      tasks: graph.tasks.map(x => x.name),
    };
    return summary;
  }

  // Commit in dependency order: Self -> Circles -> Contacts (with circle memberships) -> Connections -> Schedules (with participants) -> Tasks
  const circleRefByKey = new Map();
  const contactRefByKey = new Map();
  const scheduleRefByKey = new Map();

  async function safeApply(bucket, action, reqKey, input, mapTarget, logicalKey) {
    try {
      const cleaned = compact(input);
      const payloadHash = sha256Hex(JSON.stringify(cleaned)).slice(0, 10);
      const refObj = await personalClient.applyAction(action, `plife3-${reqKey}-${payloadHash}`.slice(0, 120), cleaned);
      summary.written[bucket] += 1;
      if (mapTarget && logicalKey) mapTarget.set(String(logicalKey), refObj);
      return refObj;
    } catch (err) {
      summary.errors.push({ bucket, action, name: input.name ?? reqKey, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  // 4.0 Sonic's Self Profile (isSelf = true) — structured LifestyleProfile StructType holds habits, pet care & media taste!
  const selfTagsMerged = [...new Set([...graph.selfProfile.tags, ...(mediaList.length > 0 ? ['追剧'] : [])])].slice(0, 20);
  const selfLifestyle = compact({
    ...(graph.selfProfile.lifestyle ?? {}),
    ...(mediaPrefLine ? { mediaTaste: mediaPrefLine } : {}),
  });
  const selfPrefsMerged = [graph.selfProfile.preferences, mediaPrefLine].filter(Boolean).join('；').slice(0, 2400);
  const selfRef = await safeApply('selfProfile', 'UpsertPersonalContact', 'self-sonic', {
    dedupeKey: 'self-sonic',
    name: 'Sonic（本人）',
    isSelf: true,
    relationship: 'self',
    tags: selfTagsMerged,
    preferences: selfPrefsMerged || undefined,
    lifestyle: Object.keys(selfLifestyle).length > 0 ? selfLifestyle : undefined,
    notes: '个人 CRM 核心主档案（本人）；生活习惯、宠物照护、场所与夸克追剧偏好全部结构化收纳于 LifestyleProfile 属性包',
    sourceChannel: 'manual',
  }, contactRefByKey, 'self-sonic');

  // 4.1 Real Circles ONLY
  for (const c of graph.circles) {
    const dk = makeSlugKey('cir', c.chatRef || c.name);
    await safeApply('circles', 'UpsertPersonalCircle', dk, {
      dedupeKey: dk,
      name: c.name,
      category: c.category,
      channel: 'wechat',
      chatRef: c.chatRef,
      description: c.description,
      activeStatus: c.activeStatus,
    }, circleRefByKey, c.key);
  }

  // 4.2 Personal CRM Contacts + Circle Memberships (with edge properties!)
  for (const c of graph.contacts) {
    const dk = makeSlugKey('con', c.wechatHandle || c.name);
    const circleMemberships = c.circleMemberships
      .map(m => {
        const cirRef = circleRefByKey.get(m.circleKey);
        return cirRef ? compact({ circle: cirRef, role: m.role, note: m.note }) : null;
      })
      .filter(Boolean);
    await safeApply('contacts', 'UpsertPersonalContact', dk, {
      dedupeKey: dk,
      name: c.name,
      isSelf: false,
      relationship: c.relationship,
      tags: c.tags,
      aliases: c.aliases,
      wechatHandle: c.wechatHandle,
      interactionSummary: c.interactionSummary,
      preferences: c.preferences,
      lifestyle: c.lifestyle,
      lastContactedAt: c.lastContactedAt,
      sourceChannel: 'wechat',
      circleMemberships: circleMemberships.length > 0 ? circleMemberships : undefined,
    }, contactRefByKey, c.key);
  }

  // 4.3 Person <-> Person Connections (Link Properties!)
  const writtenConnPairs = new Set();
  for (const cn of graph.connections) {
    const fromRef = contactRefByKey.get(cn.fromKey);
    const toRef = contactRefByKey.get(cn.toKey);
    if (!fromRef || !toRef || fromRef.id === toRef.id) continue;
    const pairKey = `${fromRef.id}->${toRef.id}`;
    if (writtenConnPairs.has(pairKey)) continue;
    writtenConnPairs.add(pairKey);
    await safeApply('connections', 'LinkPersonalContacts', makeSlugKey('rel', pairKey), {
      fromContact: fromRef,
      toContact: toRef,
      relationType: cn.relationType,
      context: cn.context,
    });
  }

  // Also ensure every core close contact without an explicit self-edge has a baseline edge from Sonic's Self Profile!
  if (selfRef) {
    const relToConnType = {
      partner: 'partner',
      family: 'family',
      close_friend: 'close_friend',
      friend: 'friend',
      pet_buddy: 'pet_buddy',
      hobby_buddy: 'hobby_buddy',
      service_provider: 'service_for',
    };
    for (const c of graph.contacts) {
      const targetRef = contactRefByKey.get(c.key);
      const mappedType = relToConnType[c.relationship];
      if (!targetRef || !mappedType) continue;
      const fwd = `${selfRef.id}->${targetRef.id}`;
      const rev = `${targetRef.id}->${selfRef.id}`;
      if (writtenConnPairs.has(fwd) || writtenConnPairs.has(rev)) continue;
      writtenConnPairs.add(fwd);
      await safeApply('connections', 'LinkPersonalContacts', makeSlugKey('rel', fwd), {
        fromContact: selfRef,
        toContact: targetRef,
        relationType: mappedType,
        context: desensitize(c.interactionSummary || `个人联系人（${c.relationship}）`, 140),
      });
    }
  }

  // 4.4 Unified Deduplicated Schedules (with Many-to-Many Participants + Circle!)
  for (const sc of graph.schedules) {
    const endAt = sc.endAt && Date.parse(sc.endAt) > Date.parse(sc.startAt) ? sc.endAt : undefined;
    const dk = makeSlugKey('priv', sc.fp);
    const hasCalId = Boolean(sc.externalCalendarEventId);
    const participants = sc.participants
      .map(p => {
        const cRef = contactRefByKey.get(p.contactKey);
        return cRef ? { contact: cRef, role: p.role } : null;
      })
      .filter(Boolean);
    const circleRef = sc.circleKey ? circleRefByKey.get(sc.circleKey) : undefined;
    await safeApply('schedules', 'RecordPersonalSchedule', dk, {
      dedupeKey: dk,
      name: sc.name,
      eventKind: sc.eventKind,
      startAt: sc.startAt,
      endAt,
      location: sc.location,
      venue: sc.venue,
      notes: sc.notes,
      sourceChannel: hasCalId ? 'feishu_calendar' : 'wechat',
      status: sc.status,
      externalCalendarProvider: hasCalId ? 'feishu_primary' : undefined,
      externalCalendarEventId: sc.externalCalendarEventId,
      calendarSyncState: sc.status === 'cancelled' ? 'cancelled' : (hasCalId ? 'synced' : 'skipped'),
      participants: participants.length > 0 ? participants : undefined,
      circle: circleRef,
    }, scheduleRefByKey, sc.key);
  }

  // 4.5 Actionable One-Off Personal Tasks ONLY (linked to Contacts + ScheduleEvent)
  for (const tk of graph.tasks) {
    const dk = makeSlugKey('ptk', tk.externalTaskId || tk.name);
    const contacts = tk.contactKeys.map(k => contactRefByKey.get(k)).filter(Boolean);
    const scheduleEvent = tk.scheduleKey ? scheduleRefByKey.get(tk.scheduleKey) : undefined;
    await safeApply('tasks', 'RecordPersonalTask', dk, {
      dedupeKey: dk,
      name: tk.name,
      dueAt: tk.dueAt,
      notes: tk.notes,
      externalTaskId: tk.externalTaskId,
      contacts: contacts.length > 0 ? contacts : undefined,
      scheduleEvent,
    });
  }

  summary.overview = await personalClient.evaluateFunction('GetPersonalLifeOverview', {});

  const statePath = join(opts.personalHomeDir, 'state', 'personal-life-sync-checkpoint.json');
  await mkdir(dirname(statePath), { recursive: true, mode: 0o700 });
  const tmp = `${statePath}.tmp.${process.pid}`;
  await writeFile(tmp, JSON.stringify({ lastRunAt: nowIso, written: summary.written, overview: summary.overview }, null, 2) + '\n', { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, statePath);

  return summary;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runPersonalLifeSync(parseArgs(process.argv.slice(2)))
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(err => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      process.exit(1);
    });
}
