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

const XML_SNIPPET_RE = /<\?xml|<msg>|local_id=\d+\)/i;

const VALID_RELATIONSHIPS = new Set([
  'family', 'partner', 'close_friend', 'friend', 'pet_buddy', 'hobby_buddy', 'service_provider', 'acquaintance',
]);
const VALID_CIRCLE_CATS = new Set([
  'muay_thai_fitness', 'dog_walking', 'camping_outdoor', 'skiing_surf_dive', 'social_dining', 'investing_hobby', 'home_community', 'other',
]);
const VALID_PET_SPECIES = new Set(['dog', 'cat', 'other']);
const VALID_PET_STATUS = new Set(['healthy', 'vaccine_due', 'license_due', 'grooming_due', 'vet_followup']);
const VALID_PLACE_KINDS = new Set([
  'restaurant', 'bar_cafe', 'campground', 'gym_dojo', 'park_dog_walk', 'clinic_therapy', 'travel_spot', 'venue', 'other',
]);
const VALID_PLACE_STATUS = new Set(['wishlist', 'visited', 'regular_favorite', 'avoid']);
const VALID_HOME_KINDS = new Set(['heating_hvac', 'smart_home', 'appliance', 'property_repair', 'vehicle', 'other']);
const VALID_HOME_STATUS = new Set(['open', 'scheduled', 'waiting_vendor', 'completed', 'monitoring']);
const VALID_HEALTH_KINDS = new Set(['bone_setting_therapy', 'muay_thai_training', 'medical_checkup', 'recovery_note', 'sleep_nutrition', 'other']);
const VALID_HEALTH_STATUS = new Set(['planned', 'completed', 'followup_needed']);
const VALID_FINANCE_KINDS = new Set(['income_expense', 'ai_spend', 'trading_observation', 'budget_reminder', 'asset_note']);
const VALID_SCHED_KINDS = new Set(['personal_booking', 'personal_appointment', 'personal_travel', 'personal_activity', 'family_event']);
const VALID_CHANNELS = new Set([
  'wechat', 'feishu_im', 'feishu_mail', 'gmail', 'sms', 'phone_notif', 'feishu_calendar', 'hermes_migration', 'quark_tracker', 'manual',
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
// 1. Deterministic Importers: subs-ledger.json & quark-tracker (shows.json + watchlist.md)
// ---------------------------------------------------------------------------

function inferSubscriptionCategory(service = '', id = '') {
  const s = `${service} ${id}`.toLowerCase();
  if (/openai|chatgpt|grok|anthropic|claude|google\s*ai|openrouter|cursor|perplexity|elevenlabs|飞书\s*ai/.test(s)) return 'ai_tool';
  if (/dmit|vps|aliyun|阿里云|vercel|cloudflare|aws/.test(s)) return 'cloud_vps';
  if (/icloud|apple/.test(s)) return 'apple_icloud';
  if (/saily|esim|移动|联通|电信/.test(s)) return 'telecom_esim';
  if (/x\s*developer|x\s*api|twitter/.test(s)) return 'social_api';
  if (/card|拒付|binance|infini|bybit/.test(s)) return 'payment_card';
  if (/notion|figma|feishu|飞书/.test(s)) return 'productivity';
  if (/netflix|spotify|quark|夸克|youtube/.test(s)) return 'entertainment';
  return 'other';
}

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
    const dedupeKey = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(rawId)
      ? `sub-${rawId}`
      : makeSlugKey('sub', rawId);
    const service = String(it.service ?? rawId).trim();
    const matchedMute = mutePatterns.find(mp => {
      const p = String(mp.pattern ?? '').toLowerCase();
      return (p.includes('bybit') && service.toLowerCase().includes('bybit')) ||
        (p.includes('cursor') && service.toLowerCase().includes('cursor'));
    });
    const priority = ['P0', 'P1', 'P2'].includes(it.priority) ? it.priority : 'normal';
    out.push({
      dedupeKey,
      name: service.slice(0, 180),
      serviceCategory: inferSubscriptionCategory(service, rawId),
      status: mapLegacySubStatus(it.status),
      amountText: it.amount ? String(it.amount).slice(0, 200) : undefined,
      billingCycle: it.cycle ? String(it.cycle).slice(0, 120) : undefined,
      nextDueText: (it.due_date || it.next_due) ? String(it.due_date || it.next_due).slice(0, 200) : undefined,
      lastPaidNote: it.last_ok ? String(it.last_ok).slice(0, 300) : undefined,
      paymentMethod: (it.payment || it.pay_via) ? String(it.payment || it.pay_via).slice(0, 200) : undefined,
      priority,
      muted: Boolean(it.muted),
      mutePattern: matchedMute?.pattern ? String(matchedMute.pattern).slice(0, 200) : undefined,
      why: it.why ? desensitize(it.why, 1200) : undefined,
      recommendedAction: it.action ? desensitize(it.action, 600) : undefined,
      evidenceNote: it.evidence ? desensitize(it.evidence, 600) : undefined,
      notes: it.note ? desensitize(it.note, 600) : undefined,
    });
  }
  // Register standalone muted patterns (e.g., cursor) if not present in items
  for (const mp of mutePatterns) {
    const pat = String(mp.pattern ?? '').trim();
    if (!pat) continue;
    const keyHint = pat.toLowerCase().includes('cursor') ? 'sub-cursor-muted' : null;
    if (keyHint && !out.some(x => x.dedupeKey === keyHint)) {
      out.push({
        dedupeKey: keyHint,
        name: 'Cursor 订阅（已静音扣款提醒）',
        serviceCategory: 'ai_tool',
        status: 'resolved',
        priority: 'normal',
        muted: true,
        mutePattern: pat,
        why: desensitize(mp.reason ?? '用户确认 Cursor 扣款不再提醒', 500),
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
      const dedupeKey = makeSlugKey('med-show', name);
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const isActive = s.active !== false;
      const noteText = String(s.note ?? '');
      const isVariety = /综艺|真人秀|单口季|一饭封神/.test(noteText + ' ' + name);
      const isKorean = /韩剧|韩国/.test(noteText);
      const mediaKind = isVariety ? 'variety' : (isKorean ? 'korean_drama' : 'tv_series');
      const watchStatus = !isActive
        ? (/删|弃/.test(noteText) ? 'dropped' : 'completed')
        : 'tracking';
      const linkMatch = noteText.match(/https?:\/\/pan\.quark\.cn\/s\/[A-Za-z0-9]+|pan\.quark\.cn\/s\/[A-Za-z0-9]+/);
      const qualMatch = noteText.match(/4K(?:\s*DV(?:&HDR)?)?|2160p|1080[pP]/i);
      items.push({
        dedupeKey,
        name: name.slice(0, 160),
        mediaKind,
        watchStatus,
        qualitySpec: qualMatch ? qualMatch[0] : undefined,
        quarkPath: s.folder || s.quark_dir ? String(s.folder || s.quark_dir).slice(0, 260) : undefined,
        candidateLink: linkMatch ? (linkMatch[0].startsWith('http') ? linkMatch[0] : `https://${linkMatch[0]}`) : undefined,
        activeTracking: isActive,
        notes: desensitize(noteText, 1200),
      });
    }
  }

  if (watchlistMdPath && existsSync(watchlistMdPath)) {
    const md = await readFile(watchlistMdPath, 'utf8');
    let curKind = 'movie';
    let curStatus = 'candidate_wanted';
    let curQual = null;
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
        curQual = null;
        continue;
      }
      if (line.startsWith('### ')) {
        if (line.includes('已入库')) curStatus = 'available_in_quark';
        else curStatus = 'candidate_wanted';
        if (line.includes('4K')) curQual = '4K';
        else if (line.includes('1080P')) curQual = '1080P';
        else curQual = null;
        continue;
      }
      if (!line.startsWith('|') || line.startsWith('|---') || line.startsWith('| 电影') || line.startsWith('| 节目') || line.startsWith('| 剧名')) {
        continue;
      }
      const cols = line.split('|').map(c => c.trim()).filter(Boolean);
      if (cols.length < 2) continue;
      const title = cols[0].replace(/\*\*/g, '').trim();
      const val = cols[1].replace(/`/g, '').trim();
      if (!title || title.length < 2) continue;
      const dedupeKey = makeSlugKey('med-wl', `${curKind}:${title}`);
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const isUrl = /^https?:\/\//i.test(val);
      items.push({
        dedupeKey,
        name: title.slice(0, 160),
        mediaKind: curKind,
        watchStatus: curStatus,
        qualitySpec: curQual ?? (val.match(/2160p|4K|1080p/i)?.[0] ?? undefined),
        quarkPath: !isUrl ? val.slice(0, 260) : undefined,
        candidateLink: isUrl ? val.split(/\s+/)[0].slice(0, 260) : undefined,
        activeTracking: false,
        notes: `来源 watchlist.md（${curKind} / ${curStatus}）`,
      });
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
      let txt = String(m?.content ?? m?.text ?? '').replace(/\s+/g, ' ').trim();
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
// 3. LLM-Native Personal Life Graph Extractor (DeepSeek 4.1 Flash)
// ---------------------------------------------------------------------------

const PERSONAL_EXTRACTOR_SYSTEM_PROMPT = [
  '你是 Sonic 的独立个人生活本体（PersonalLife 0.2.0）知识图谱构建引擎。',
  '你的唯一职责：从给定的真实微信私人会话/生活群聊、飞书日历事件与待办中，抽取【纯个人生活域】的结构化对象与关系，严禁把公司商务/客户/商机/交付项目混入个人本体！',
  '',
  '【铁律：公司 vs 私人硬隔离】',
  '- 输入中提供 companyExclusionNames（公司本体 MDNCompany 的客户组织与商业联系人名单）。',
  '- 凡是围绕 ManDoNothing / Operation Front / 客户售前/报价/SOW/试点交付/招聘面试/CRM 跟进（如【Manner】【南非车机】【美设国际物流】【滴滴出行】【Walter】【TableCheck】【Kevin】等）的对话、日程或待办，一律【跳过不抽取】！',
  '- 但如果是纯私人生活关系（家人、伴侣、朋友、狗友、泰拳/露营/滑雪群、生活服务、正骨健康、宠物照护、餐厅/露营地收藏、居家地暖/物业维保、个人财务/家庭收支/AI个人开销/交易观察、个人订阅），则准确抽取！',
  '- 严禁编造对话中未出现的事实；所有字段值严禁包含手机号、身份证号、银行卡号或密码。',
  '',
  '【输出严格 JSON Schema】',
  '{',
  '  "circles": [{ "key": "简短英文slug", "name": "群/圈子名", "category": "muay_thai_fitness|dog_walking|camping_outdoor|skiing_surf_dive|social_dining|investing_hobby|home_community|other", "chatRef": "chatId或null", "description": "定位摘要", "activeStatus": "active|occasional|archived" }],',
  '  "contacts": [{ "key": "简短英文slug", "name": "称呼/备注名", "relationship": "family|partner|close_friend|friend|pet_buddy|hobby_buddy|service_provider|acquaintance", "aliases": ["别名"], "wechatHandle": "原聊天名或id", "interactionSummary": "近期互动摘要(中文≤120字)", "preferences": "偏好或备忘或null", "lastContactedAt": "ISO+08:00或null", "circleKeys": ["关联circle的key"] }],',
  '  "pets": [{ "key": "简短英文slug", "name": "宠物名(未知可用Sonic的狗狗)", "species": "dog|cat|other", "breed": "品种或null", "careStatus": "healthy|vaccine_due|license_due|grooming_due|vet_followup", "licenseNote": "狗证/疫苗说明或null", "routineNote": "遛狗公园/路线习惯或null", "notes": "其他备注或null" }],',
  '  "places": [{ "key": "简短英文slug", "name": "地点/餐厅/场馆/营地名", "placeKind": "restaurant|bar_cafe|campground|gym_dojo|park_dog_walk|clinic_therapy|travel_spot|venue|other", "area": "区域如前滩/长宁/静安或null", "address": "详细地址或null", "visitStatus": "wishlist|visited|regular_favorite|avoid", "notes": "亮点或推荐背景", "recommendedByContactKey": "推荐人contact key或null" }],',
  '  "homeMaintenance": [{ "key": "简短英文slug", "name": "维保事项名", "assetKind": "heating_hvac|smart_home|appliance|property_repair|vehicle|other", "status": "open|scheduled|waiting_vendor|completed|monitoring", "vendorName": "物业/师傅/厂商或null", "scheduledAt": "ISO+08:00或null", "locationArea": "位置或null", "notes": "详情", "contactKey": "联系人key或null" }],',
  '  "healthLogs": [{ "key": "简短英文slug", "name": "理疗/训练/健康记录名", "healthKind": "bone_setting_therapy|muay_thai_training|medical_checkup|recovery_note|sleep_nutrition|other", "occurredAt": "ISO+08:00", "status": "planned|completed|followup_needed", "bodyFocus": "部位或项目或null", "notes": "详情", "companionContactKey": "同行人key或null", "placeKey": "场馆key或null" }],',
  '  "financeNotes": [{ "key": "简短英文slug", "name": "个人财务/开销/交易观察标题", "financeKind": "income_expense|ai_spend|trading_observation|budget_reminder|asset_note", "occurredAt": "ISO+08:00", "amountText": "金额描述如700-800 USD/月或null", "currency": "USD|CNY|null", "sentimentOrAction": "结论或动作", "notes": "详情", "contactKey": "关联亲友key或null" }],',
  '  "schedules": [{ "key": "简短英文slug", "name": "纯私人日程标题(不要带[公司]前缀)", "eventKind": "personal_booking|personal_appointment|personal_travel|personal_activity|family_event", "startAt": "ISO+08:00", "endAt": "ISO+08:00或null", "location": "地点或null", "notes": "备注", "externalCalendarEventId": "若来自飞书日历填原eventId否则null", "status": "confirmed|synced|completed|cancelled", "companionContactKey": "key或null", "placeKey": "key或null" }],',
  '  "tasks": [{ "key": "简短英文slug", "name": "纯个人待办标题", "dueAt": "ISO+08:00或null", "notes": "备注", "externalTaskId": "若来自飞书待办填原taskId否则null", "contactKey": "key或null" }]',
  '}',
  '只返回合法 JSON 对象，不含 Markdown 代码块。无内容的数组返回 []。',
].join('\n');

async function extractBatchWithDeepSeek(payload, llmConfig) {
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
        { role: 'system', content: PERSONAL_EXTRACTOR_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(payload) },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) {
    throw new Error(`DeepSeek HTTP ${res.status}: ${(await res.text()).slice(0, 240)}`);
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content ?? '{}';
  return parseJsonBestEffort(content) ?? {};
}

function mergeExtractions(batches) {
  const keys = ['circles', 'contacts', 'pets', 'places', 'homeMaintenance', 'healthLogs', 'financeNotes', 'schedules', 'tasks'];
  const merged = Object.fromEntries(keys.map(k => [k, []]));
  const seenByBucket = Object.fromEntries(keys.map(k => [k, new Set()]));
  for (const b of batches) {
    for (const k of keys) {
      for (const item of Array.isArray(b?.[k]) ? b[k] : []) {
        if (!item || typeof item !== 'object' || !item.name) continue;
        if (/^\[(?:公司|company)\]/i.test(String(item.name))) continue;
        const norm = String(item.name).trim().toLowerCase();
        if (seenByBucket[k].has(norm)) continue;
        seenByBucket[k].add(norm);
        merged[k].push(item);
      }
    }
  }
  return merged;
}

// ---------------------------------------------------------------------------
// 4. Main Sync Pipeline -> PersonalLife 0.2.0 (ZERO Writes to MDNCompany!)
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
    subsLedgerPath: join(home, '.hermes', 'state', 'subs-ledger.json'),
    showsJsonPath: join(home, 'tools', 'quark-tracker', 'shows.json'),
    watchlistMdPath: join(home, 'tools', 'quark-tracker', 'watchlist.md'),
    skipWechat: false,
    skipFeishu: false,
    skipSubs: false,
    skipMedia: false,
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
    else if (a === '--subs-ledger') opts.subsLedgerPath = resolve(argv[++i] ?? '');
    else if (a === '--shows-json') opts.showsJsonPath = resolve(argv[++i] ?? '');
    else if (a === '--watchlist-md') opts.watchlistMdPath = resolve(argv[++i] ?? '');
    else if (a === '--skip-wechat') opts.skipWechat = true;
    else if (a === '--skip-feishu') opts.skipFeishu = true;
    else if (a === '--skip-subs') opts.skipSubs = true;
    else if (a === '--skip-media') opts.skipMedia = true;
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

  // 1. Deterministic imports: subscriptions + media
  const [subscriptions, mediaItems] = await Promise.all([
    opts.skipSubs ? Promise.resolve([]) : parseSubscriptionsLedger(opts.subsLedgerPath),
    opts.skipMedia ? Promise.resolve([]) : parseQuarkMediaSources(opts.showsJsonPath, opts.watchlistMdPath),
  ]);

  // 2. Collect personal WeChat + Feishu Calendar/Tasks (or injected fixture for Gate 12)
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

  // 3. LLM Extraction (chunked batches of 10 threads for speed & accuracy)
  const llmConfig = resolveLlmConfig(opts.companyHomeDir);
  const batchOutputs = [];
  if (llmConfig.apiKey && (wechatThreads.length > 0 || feishuData.calendarEvents.length > 0 || feishuData.openTasks.length > 0)) {
    const chunkSize = 10;
    const threadChunks = [];
    for (let i = 0; i < wechatThreads.length; i += chunkSize) {
      threadChunks.push(wechatThreads.slice(i, i + chunkSize));
    }
    if (threadChunks.length === 0) threadChunks.push([]);

    for (let idx = 0; idx < threadChunks.length; idx += 1) {
      const batchPayload = {
        currentTimeBeijing: nowIso,
        companyExclusionNames: companyExclusion,
        wechatThreads: threadChunks[idx],
        ...(idx === 0 ? { feishuCalendarEvents: feishuData.calendarEvents, feishuOpenTasks: feishuData.openTasks } : {}),
      };
      const extracted = await extractBatchWithDeepSeek(batchPayload, llmConfig);
      batchOutputs.push(extracted);
    }
  }
  const graph = mergeExtractions(batchOutputs);

  const summary = {
    status: 'ok',
    mode: opts.mode,
    ontology: 'PersonalLife',
    gatewayUrl: opts.personalGatewayUrl,
    collected: {
      wechatThreads: wechatThreads.length,
      feishuCalendarEvents: feishuData.calendarEvents.length,
      feishuOpenTasks: feishuData.openTasks.length,
      subscriptionsParsed: subscriptions.length,
      mediaItemsParsed: mediaItems.length,
      llmBatches: batchOutputs.length,
    },
    extractedCounts: {
      circles: graph.circles.length,
      contacts: graph.contacts.length,
      pets: graph.pets.length,
      places: graph.places.length,
      homeMaintenance: graph.homeMaintenance.length,
      healthLogs: graph.healthLogs.length,
      financeNotes: graph.financeNotes.length,
      schedules: graph.schedules.length,
      tasks: graph.tasks.length,
      subscriptions: subscriptions.length,
      mediaItems: mediaItems.length,
    },
    written: {
      circles: 0,
      contacts: 0,
      pets: 0,
      subscriptions: 0,
      places: 0,
      homeMaintenance: 0,
      healthLogs: 0,
      mediaItems: 0,
      financeNotes: 0,
      schedules: 0,
      tasks: 0,
    },
    errors: [],
  };

  if (opts.mode === 'dry-run') {
    summary.preview = {
      circles: graph.circles.map(x => `${x.name} (${x.category})`),
      contacts: graph.contacts.map(x => `${x.name} (${x.relationship})`),
      pets: graph.pets.map(x => `${x.name} (${x.species})`),
      places: graph.places.map(x => `${x.name} [${x.placeKind}/${x.visitStatus}]`),
      homeMaintenance: graph.homeMaintenance.map(x => `${x.name} [${x.status}]`),
      healthLogs: graph.healthLogs.map(x => `${x.name} [${x.healthKind}]`),
      financeNotes: graph.financeNotes.map(x => `${x.name} [${x.financeKind}]`),
      schedules: graph.schedules.map(x => `${x.name} (${x.startAt})`),
      tasks: graph.tasks.map(x => x.name),
    };
    return summary;
  }

  // 4. Commit cleanly to PersonalLife 0.2.0 in dependency order (circles -> contacts -> pets/subs/places -> rest!)
  const circleRefByKey = new Map();
  const contactRefByKey = new Map();
  const placeRefByKey = new Map();
  const subRefByKey = new Map();

  async function safeApply(bucket, action, reqKey, input, mapTarget, logicalKey) {
    try {
      const cleaned = compact(input);
      const payloadHash = sha256Hex(JSON.stringify(cleaned)).slice(0, 10);
      const refObj = await personalClient.applyAction(action, `plife-${reqKey}-${payloadHash}`.slice(0, 120), cleaned);
      summary.written[bucket] += 1;
      if (mapTarget && logicalKey) mapTarget.set(String(logicalKey), refObj);
      return refObj;
    } catch (err) {
      summary.errors.push({ bucket, action, name: input.name, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  // 4.1 Circles
  for (const c of graph.circles) {
    const dk = makeSlugKey('cir', c.chatRef || c.name);
    await safeApply('circles', 'UpsertPersonalCircle', dk, {
      dedupeKey: dk,
      name: desensitize(c.name, 140),
      category: VALID_CIRCLE_CATS.has(c.category) ? c.category : 'other',
      channel: 'wechat',
      chatRef: c.chatRef ? String(c.chatRef).slice(0, 120) : undefined,
      description: desensitize(c.description, 600),
      activeStatus: ['active', 'occasional', 'archived'].includes(c.activeStatus) ? c.activeStatus : 'active',
    }, circleRefByKey, c.key || c.name);
  }

  // 4.2 Contacts (linked to circles)
  for (const c of graph.contacts) {
    const dk = makeSlugKey('con', c.wechatHandle || c.name);
    const linkedCircles = (Array.isArray(c.circleKeys) ? c.circleKeys : [])
      .map(k => circleRefByKey.get(String(k)))
      .filter(Boolean);
    await safeApply('contacts', 'UpsertPersonalContact', dk, {
      dedupeKey: dk,
      name: desensitize(c.name, 120),
      relationship: VALID_RELATIONSHIPS.has(c.relationship) ? c.relationship : 'friend',
      aliases: Array.isArray(c.aliases) ? c.aliases.map(a => desensitize(a, 60)).filter(Boolean).slice(0, 10) : undefined,
      wechatHandle: c.wechatHandle ? desensitize(c.wechatHandle, 120) : undefined,
      interactionSummary: desensitize(c.interactionSummary, 600),
      preferences: desensitize(c.preferences, 400),
      lastContactedAt: normalizeIso(c.lastContactedAt),
      sourceChannel: 'wechat',
      circles: linkedCircles.length > 0 ? linkedCircles : undefined,
    }, contactRefByKey, c.key || c.name);
  }

  // 4.3 Pets
  for (const p of graph.pets) {
    const dk = makeSlugKey('pet', p.name);
    await safeApply('pets', 'UpsertPet', dk, {
      dedupeKey: dk,
      name: desensitize(p.name, 100),
      species: VALID_PET_SPECIES.has(p.species) ? p.species : 'dog',
      breed: desensitize(p.breed, 80),
      careStatus: VALID_PET_STATUS.has(p.careStatus) ? p.careStatus : 'healthy',
      licenseNote: desensitize(p.licenseNote, 240),
      routineNote: desensitize(p.routineNote, 500),
      notes: desensitize(p.notes, 500),
    });
  }

  // 4.4 Subscriptions (deterministic from subs-ledger.json)
  for (const sub of subscriptions) {
    await safeApply('subscriptions', 'UpsertPersonalSubscription', sub.dedupeKey, sub, subRefByKey, sub.dedupeKey);
  }

  // 4.5 Places (linked to recommender contact)
  for (const pl of graph.places) {
    const dk = makeSlugKey('plc', pl.name);
    await safeApply('places', 'UpsertPersonalPlace', dk, {
      dedupeKey: dk,
      name: desensitize(pl.name, 140),
      placeKind: VALID_PLACE_KINDS.has(pl.placeKind) ? pl.placeKind : 'other',
      area: desensitize(pl.area, 100),
      address: desensitize(pl.address, 240),
      visitStatus: VALID_PLACE_STATUS.has(pl.visitStatus) ? pl.visitStatus : 'wishlist',
      notes: desensitize(pl.notes, 600),
      sourceChannel: 'wechat',
      recommendedBy: pl.recommendedByContactKey ? contactRefByKey.get(String(pl.recommendedByContactKey)) : undefined,
    }, placeRefByKey, pl.key || pl.name);
  }

  // 4.6 Home Asset Maintenance
  for (const hm of graph.homeMaintenance) {
    const dk = makeSlugKey('hom', hm.name);
    await safeApply('homeMaintenance', 'UpsertHomeAssetMaintenance', dk, {
      dedupeKey: dk,
      name: desensitize(hm.name, 140),
      assetKind: VALID_HOME_KINDS.has(hm.assetKind) ? hm.assetKind : 'other',
      status: VALID_HOME_STATUS.has(hm.status) ? hm.status : 'open',
      vendorName: desensitize(hm.vendorName, 120),
      scheduledAt: normalizeIso(hm.scheduledAt),
      locationArea: desensitize(hm.locationArea, 120),
      notes: desensitize(hm.notes, 600),
      sourceChannel: 'wechat',
      contact: hm.contactKey ? contactRefByKey.get(String(hm.contactKey)) : undefined,
    });
  }

  // 4.7 Health Logs
  for (const hl of graph.healthLogs) {
    const occ = normalizeIso(hl.occurredAt, nowIso);
    const dk = makeSlugKey('hlt', `${hl.name}|${occ.slice(0, 10)}`);
    await safeApply('healthLogs', 'RecordPersonalHealthLog', dk, {
      dedupeKey: dk,
      name: desensitize(hl.name, 140),
      healthKind: VALID_HEALTH_KINDS.has(hl.healthKind) ? hl.healthKind : 'other',
      occurredAt: occ,
      status: VALID_HEALTH_STATUS.has(hl.status) ? hl.status : 'completed',
      bodyFocus: desensitize(hl.bodyFocus, 120),
      notes: desensitize(hl.notes, 600),
      sourceChannel: 'wechat',
      companion: hl.companionContactKey ? contactRefByKey.get(String(hl.companionContactKey)) : undefined,
      place: hl.placeKey ? placeRefByKey.get(String(hl.placeKey)) : undefined,
    });
  }

  // 4.8 Media Items (deterministic from shows.json + watchlist.md)
  for (const mi of mediaItems) {
    await safeApply('mediaItems', 'UpsertPersonalMediaItem', mi.dedupeKey, mi);
  }

  // 4.9 Finance Notes
  for (const fn of graph.financeNotes) {
    const occ = normalizeIso(fn.occurredAt, nowIso);
    const dk = makeSlugKey('fin', `${fn.name}|${occ.slice(0, 10)}`);
    await safeApply('financeNotes', 'RecordPersonalFinanceNote', dk, {
      dedupeKey: dk,
      name: desensitize(fn.name, 140),
      financeKind: VALID_FINANCE_KINDS.has(fn.financeKind) ? fn.financeKind : 'asset_note',
      occurredAt: occ,
      amountText: desensitize(fn.amountText, 120),
      currency: fn.currency ? String(fn.currency).slice(0, 20) : undefined,
      sentimentOrAction: desensitize(fn.sentimentOrAction, 240),
      notes: desensitize(fn.notes, 600),
      sourceChannel: 'wechat',
      contact: fn.contactKey ? contactRefByKey.get(String(fn.contactKey)) : undefined,
    });
  }

  // 4.10 Personal Schedules (historical/existing calendar backfill; no redundant external calendar write!)
  for (const sc of graph.schedules) {
    const startAt = normalizeIso(sc.startAt);
    if (!startAt) continue;
    const endAt = normalizeIso(sc.endAt);
    const safeEnd = endAt && Date.parse(endAt) > Date.parse(startAt) ? endAt : undefined;
    const dk = makeSlugKey('priv', `${sc.name}|${startAt.slice(0, 13)}`);
    const hasCalId = Boolean(sc.externalCalendarEventId);
    const validStatus = ['tentative', 'confirmed', 'synced', 'cancelled'].includes(sc.status)
      ? sc.status
      : (hasCalId ? 'synced' : 'confirmed');
    await safeApply('schedules', 'RecordPersonalSchedule', dk, {
      dedupeKey: dk,
      name: desensitize(sc.name, 140),
      eventKind: VALID_SCHED_KINDS.has(sc.eventKind) ? sc.eventKind : 'personal_activity',
      startAt,
      endAt: safeEnd,
      location: desensitize(sc.location, 160),
      notes: desensitize(sc.notes, 600),
      sourceChannel: hasCalId ? 'feishu_calendar' : 'wechat',
      status: validStatus,
      externalCalendarProvider: hasCalId ? 'feishu_primary' : undefined,
      externalCalendarEventId: hasCalId ? String(sc.externalCalendarEventId).slice(0, 180) : undefined,
      calendarSyncState: hasCalId ? 'synced' : 'skipped',
      companion: sc.companionContactKey ? contactRefByKey.get(String(sc.companionContactKey)) : undefined,
      place: sc.placeKey ? placeRefByKey.get(String(sc.placeKey)) : undefined,
    });
  }

  // 4.11 Personal Tasks
  for (const tk of graph.tasks) {
    const dk = makeSlugKey('ptk', tk.externalTaskId || tk.name);
    await safeApply('tasks', 'RecordPersonalTask', dk, {
      dedupeKey: dk,
      name: desensitize(tk.name, 180),
      dueAt: normalizeIso(tk.dueAt),
      notes: desensitize(tk.notes, 500),
      externalTaskId: tk.externalTaskId ? String(tk.externalTaskId).slice(0, 180) : undefined,
      contact: tk.contactKey ? contactRefByKey.get(String(tk.contactKey)) : undefined,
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
