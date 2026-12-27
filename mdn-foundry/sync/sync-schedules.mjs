#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { DEFAULT_OWNER_PERSON_ID, scanSensitiveLeakage } from './sync-crm-state.mjs';
import {
  DEFAULT_GWS_BRIDGE_PATH,
  DEFAULT_HERMES_ENV_PATH,
  ONTOLOGY_KEY_RE,
  desensitizeIntakeText,
} from './collect-comm-intake.mjs';
import { organizationNames } from './organization-names.mjs';
import { buildCalendarIndex, calendarIdentity, calendarIdentityKey, calendarScheduleId, cleanReference, matchScheduleRelationships } from './schedule-identity.mjs';

const execFileAsync = promisify(execFile);

export const VALID_SCHEDULE_CHANNELS = Object.freeze([
  'wechat',
  'feishu_im',
  'feishu_mail',
  'gmail',
  'sms',
  'phone_notif',
]);

export const COMPANY_EVENT_KINDS = new Set([
  'client_meeting',
  'sales_demo',
  'delivery_review',
  'partner_sync',
  'internal_meeting',
  'travel_business',
  'milestone_deadline',
]);

export const PERSONAL_EVENT_KINDS = new Set([
  'personal_booking',
  'personal_appointment',
  'personal_travel',
  'personal_activity',
  'family_event',
]);

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:4780';
export const DEFAULT_PERSONAL_GATEWAY_URL = 'http://127.0.0.1:4781';
export const DEFAULT_WINDOW_HOURS = 8;
export const DEFAULT_CALENDAR_ID = 'primary';
export const DEFAULT_AGENDA_LOOKAHEAD_DAYS = 30;

const FEISHU_HERMES_DM_CHAT_ID = 'oc_579313884fab0a8426964119b82c9016';

// Pure structural/spam noise exclusion ONLY — NO positive keyword allowlist on real human chats/emails/SMS!
// All semantic judgment (create / cancel / reschedule / ignore & company vs personal) is delegated directly to the LLM.
export const HARD_NOISE_RE =
  /(验证码|拒收请回复|退订|促销|优惠券|双十一|会员日|广告|支付成功|Cursor.*扣款|扣款失败|登录提醒|安全提醒|账单通知|消费提醒|续费提醒|营销|抽奖|红包|助力|砍一刀|unsubscribe|verification\s*code|one-time\s*password|\bOTP\b)/i;

const XML_SNIPPET_RE = /<\?xml|<msg>|local_id=\d+\)/i;

const PUBLIC_COMMUNITY_GROUP_RE =
  /交流群|互助群|创作者社区|实践交流|开发者.*群|技术交流|插件.*群|用户群|粉丝群|API\s*[|｜]|直连\s*[|｜]\s*API|中转/i;

const WECHAT_SYSTEM_CHATS = new Set([
  'brandservicesessionholder',
  'notifymessage',
  '服务通知',
  '订阅号',
  '服务号',
  '微信团队',
  '文件传输助手',
  '微信支付',
  '腾讯新闻',
  '折叠',
  '微信运动',
]);

const OFFICIAL_ACCOUNT_SERVICE_RE =
  /(点评|美团|饿了么|航旅|航空|铁路|12306|携程|去哪儿|酒店|医院|挂号|体检|票务|大麦|猫眼|演出|餐厅|咖啡|快递|顺丰|预约|预订)/i;

// Used ONLY by the emergency offline deterministic fallback (`--classifier rules`)
const PERSONAL_BOOKING_HINT_RE =
  /大众点评|美团|饿了么|餐厅|订座|桌位|火锅|日料|咖啡|医院|门诊|挂号|体检|牙科|健身|泰拳|Muay\s*Thai|理发|剪头发|电影|演唱会|演出|球赛|ONE\s*\d+|冠军赛|家人|聚餐|同学聚会|私人|取件|顺丰|快递/i;

const COMPANY_BUSINESS_HINT_RE =
  /客户|商机|报价|SOW|试点|方案|演示|demo|交付|验收|评审|立项|合同|签约|合作|渠道|伙伴|投资|融资|工作坊|workshop|ManDoNothing|Operation\s*Front|Foundry|Ontology|项目|对账|复盘|周会|例会|面试|出差/i;

const CASUAL_UNCONFIRMED_RE =
  /哪天(?:有空|去见|约一下|聊聊)|改天(?:再聊|约|吃)|有空(?:再说|聊聊|约)|回头再定|先看看再说|有个客户要聊聊/i;

// ---------------------------------------------------------------------------
// Formatting, Hashing & Config Helpers
// ---------------------------------------------------------------------------

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function compact(obj) {
  return Object.fromEntries(
    Object.entries(obj).filter(([, value]) => {
      if (value === undefined || value === null) return false;
      if (typeof value === 'string' && value.trim().length === 0) return false;
      return true;
    }),
  );
}

export function formatBeijingIso(dateInput) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return null;
  const shifted = new Date(date.getTime() + 480 * 60_000);
  const pad = n => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}+08:00`;
}

export function formatBeijingWallClock(dateInput) {
  const iso = formatBeijingIso(dateInput);
  return iso ? iso.slice(0, 16).replace('T', ' ') : '';
}

export function normalizeBeijingIso(raw) {
  if (!raw) return null;
  const str = String(raw).trim();
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(str)) {
    const parsed = Date.parse(str);
    if (!Number.isFinite(parsed)) return null;
    return formatBeijingIso(parsed);
  }
  const localMatch = str.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
  if (localMatch) {
    const iso = `${localMatch[1]}T${localMatch[2]}:${localMatch[3] ?? '00'}+08:00`;
    const parsed = Date.parse(iso);
    return Number.isFinite(parsed) ? formatBeijingIso(parsed) : null;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const iso = `${str}T09:00:00+08:00`;
    const parsed = Date.parse(iso);
    return Number.isFinite(parsed) ? formatBeijingIso(parsed) : null;
  }
  const parsed = Date.parse(str);
  if (Number.isFinite(parsed)) {
    return formatBeijingIso(parsed);
  }
  return null;
}

export function normalizeTitleForDedupe(rawTitle) {
  return String(rawTitle ?? '')
    .replace(/^\[(?:公司|私人|个人|company|private)\]\s*/i, '')
    .toLowerCase()
    .replace(/[\s\-_—–:：,，.。()（）【】[\]「」『』/|｜]+/g, '')
    .trim();
}

export function makeScheduleDedupeKey(scope, title, startAt) {
  const scopeTag = scope === 'personal' ? 'priv' : 'comp';
  const startIso = normalizeBeijingIso(startAt) ?? String(startAt ?? '');
  const bucket = startIso.slice(0, 16);
  const normTitle = normalizeTitleForDedupe(title);
  let salt = 0;
  for (;;) {
    const seed = salt === 0
      ? `${scopeTag}|${bucket}|${normTitle}`
      : `${scopeTag}|${bucket}|${normTitle}#${salt}`;
    const digest = sha256Hex(seed).slice(0, 20);
    const key = `${scopeTag}-${digest}`;
    if (ONTOLOGY_KEY_RE.test(key) && scanSensitiveLeakage(key).length === 0) {
      return key;
    }
    salt += 1;
  }
}

function readEnvMap(filePath) {
  const out = {};
  try {
    if (!existsSync(filePath)) return out;
    const raw = readFileSync(filePath, 'utf8');
    for (const lineRaw of raw.split(/\r?\n/)) {
      const line = lineRaw.trim();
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
  } catch {
    // Ignore unreadable env file
  }
  return out;
}

export function resolveLlmConfig(homeDir) {
  const homeEnv = readEnvMap(join(homeDir, 'env'));
  const hermesEnv = readEnvMap(DEFAULT_HERMES_ENV_PATH);
  const provider = (process.env.MDN_AIP_PROVIDER || homeEnv.MDN_AIP_PROVIDER || 'deepseek').trim() || 'deepseek';
  const model = (
    process.env.MDN_AIP_MODEL ||
    homeEnv.MDN_AIP_MODEL ||
    process.env.MDN_DEEPSEEK_MODEL ||
    'deepseek-flash'
  ).trim() || 'deepseek-flash';
  const baseUrl = (
    process.env.MDN_AIP_BASE_URL ||
    homeEnv.MDN_AIP_BASE_URL ||
    process.env.MDN_DEEPSEEK_BASE_URL ||
    'https://api.deepseek.com/v1'
  ).trim().replace(/\/+$/, '');
  const apiKey = (
    process.env.MDN_AIP_API_KEY ||
    homeEnv.MDN_AIP_API_KEY ||
    process.env.DEEPSEEK_API_KEY ||
    homeEnv.DEEPSEEK_API_KEY ||
    hermesEnv.DEEPSEEK_API_KEY ||
    ''
  ).trim();
  return { provider, model, baseUrl, apiKey };
}

async function resolveGatewayToken(homeDir, explicitToken) {
  if (explicitToken && explicitToken.trim()) return explicitToken.trim();
  if (process.env.MDN_SCHEDULE_SYNC_TOKEN?.trim()) return process.env.MDN_SCHEDULE_SYNC_TOKEN.trim();
  if (process.env.MDN_OPERATOR_TOKEN?.trim()) return process.env.MDN_OPERATOR_TOKEN.trim();
  const tokensPath = join(homeDir, 'tokens.json');
  if (existsSync(tokensPath)) {
    const doc = JSON.parse(await readFile(tokensPath, 'utf8'));
    const tok = doc?.tokens?.operator?.token ?? doc?.tokens?.['crm-sync']?.token ?? null;
    if (typeof tok === 'string' && tok.length >= 16) return tok;
  }
  if (process.env.MDN_CRM_SYNC_TOKEN?.trim()) return process.env.MDN_CRM_SYNC_TOKEN.trim();
  throw new Error(`无法解析 MDNCompany Gateway 令牌（检查 ${tokensPath} 或通过 --token 指定）`);
}

async function resolvePersonalGatewayToken(personalHomeDir, explicitToken) {
  if (explicitToken && explicitToken.trim()) return explicitToken.trim();
  if (process.env.PERSONAL_SCHEDULE_SYNC_TOKEN?.trim()) return process.env.PERSONAL_SCHEDULE_SYNC_TOKEN.trim();
  if (process.env.PERSONAL_OPERATOR_TOKEN?.trim()) return process.env.PERSONAL_OPERATOR_TOKEN.trim();
  const tokensPath = join(personalHomeDir, 'tokens.json');
  if (existsSync(tokensPath)) {
    const doc = JSON.parse(await readFile(tokensPath, 'utf8'));
    const tok = doc?.tokens?.['schedule-sync']?.token ?? doc?.tokens?.operator?.token ?? null;
    if (typeof tok === 'string' && tok.length >= 16) return tok;
  }
  return null;
}

async function atomicWritePrivateJson(filePath, data) {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await chmod(tmpPath, 0o600);
  await rename(tmpPath, filePath);
  await chmod(filePath, 0o600);
}

async function runCmd(cmd, args, { timeoutMs = 90_000, env = process.env } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...env,
        LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
        LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
      },
    });
    return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (err) {
    return {
      ok: false,
      stdout: err?.stdout ?? '',
      stderr: err?.stderr ?? (err instanceof Error ? err.message : String(err)),
      code: err?.code ?? 1,
    };
  }
}

function parseJsonSafe(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// 6-Channel Thread-Aware Collectors (Zero Positive Keyword Filtering!)
// All clean human threads, emails & non-OTP SMS go directly to the LLM for semantic judgment.
// ---------------------------------------------------------------------------

async function collectFeishuIm(startDate, endDate) {
  const res = await runCmd(
    'lark-cli',
    [
      'im',
      '+messages-search',
      '--start',
      formatBeijingIso(startDate),
      '--end',
      formatBeijingIso(endDate),
      '--as',
      'user',
      '--format',
      'json',
    ],
    { timeoutMs: 120_000 },
  );
  if (!res.ok) {
    return { status: 'error', error: res.stderr.slice(0, 200), total: 0, items: [] };
  }
  const parsed = parseJsonSafe(res.stdout);
  const messages = parsed?.data?.messages ?? [];

  // Group clean user messages chronologically by chat_id (NO positive keyword filter!)
  const threads = new Map();
  let keptMsgCount = 0;
  for (const m of messages) {
    if (m?.sender?.sender_type !== 'user') continue;
    if (m?.chat_id === FEISHU_HERMES_DM_CHAT_ID) continue;
    const chatName = String(m?.chat_name ?? '').trim();
    if (chatName && PUBLIC_COMMUNITY_GROUP_RE.test(chatName)) continue;
    const txt = String(m?.content ?? '').trim();
    if (!txt || XML_SNIPPET_RE.test(txt)) continue;
    const senderName = String(m?.sender?.name ?? '未知').trim();
    const kind = m?.chat_type === 'group' || m?.chat_type === 'topic' ? '群聊' : '单聊';
    const chatKey = String(m?.chat_id || chatName || senderName);
    const tsIso = normalizeBeijingIso(m?.create_time) ?? formatBeijingIso(endDate);
    if (!threads.has(chatKey)) {
      threads.set(chatKey, {
        chatTitle: chatName || senderName,
        chatKind: kind,
        latestAt: tsIso,
        lines: [],
      });
    }
    const bucket = threads.get(chatKey);
    if (tsIso > bucket.latestAt) bucket.latestAt = tsIso;
    bucket.lines.push({
      ts: tsIso,
      sender: senderName,
      text: txt.slice(0, 260),
    });
    keptMsgCount += 1;
  }

  const items = [];
  for (const bucket of threads.values()) {
    bucket.lines.sort((a, b) => a.ts.localeCompare(b.ts));
    const recent = bucket.lines.slice(-25);
    const formatted = recent
      .map(l => `[${l.ts.slice(5, 16).replace('T', ' ')}] ${l.sender}: ${l.text}`)
      .join('\n');
    items.push({
      channel: 'feishu_im',
      chatTitle: bucket.chatTitle.slice(0, 80),
      sender: recent[recent.length - 1]?.sender ?? bucket.chatTitle,
      chatKind: bucket.chatKind,
      occurredAt: bucket.latestAt,
      messageCount: recent.length,
      text: formatted.slice(0, 2200),
    });
  }
  return { status: 'ok', total: messages.length, keptMessages: keptMsgCount, items: items.slice(0, 25) };
}

async function collectFeishuMail() {
  const res = await runCmd(
    'lark-cli',
    ['mail', '+triage', '--is-unread', '--max', '20', '--as', 'user', '--format', 'json'],
    { timeoutMs: 90_000 },
  );
  if (!res.ok) {
    return { status: 'error', error: res.stderr.slice(0, 200), total: 0, items: [] };
  }
  const parsed = parseJsonSafe(res.stdout);
  const messages = parsed?.messages ?? parsed?.data?.messages ?? [];
  const items = [];
  for (const m of messages.slice(0, 20)) {
    const subj = String(m?.subject ?? m?.title ?? '').trim();
    const snippet = String(m?.snippet ?? m?.summary ?? '').trim();
    const combined = `${subj}${snippet ? ' — ' + snippet : ''}`.trim();
    if (!combined || HARD_NOISE_RE.test(combined)) continue;
    const frmObj = m?.from ?? m?.sender ?? '';
    const frm = typeof frmObj === 'object' && frmObj !== null
      ? (frmObj.name || frmObj.address || '发件人')
      : String(frmObj || '发件人');
    items.push({
      channel: 'feishu_mail',
      chatTitle: subj.slice(0, 100) || '飞书邮件',
      sender: String(frm).slice(0, 60),
      chatKind: '邮件',
      occurredAt: normalizeBeijingIso(m?.internal_date ?? m?.date) ?? formatBeijingIso(new Date()),
      text: combined.slice(0, 400),
    });
  }
  return { status: 'ok', total: messages.length, items: items.slice(0, 20) };
}

async function collectGmail(hours) {
  if (!existsSync(DEFAULT_GWS_BRIDGE_PATH)) {
    return { status: 'skipped_unavailable', total: 0, items: [] };
  }
  const days = Math.max(1, Math.ceil(hours / 24));
  const query = `is:unread newer_than:${days}d -category:promotions`;
  const listRes = await runCmd(
    'python3',
    [
      DEFAULT_GWS_BRIDGE_PATH,
      'gmail',
      'users',
      'messages',
      'list',
      '--params',
      JSON.stringify({ userId: 'me', q: query, maxResults: 12 }),
    ],
    { timeoutMs: 90_000 },
  );
  if (!listRes.ok) {
    return { status: 'error', error: listRes.stderr.slice(0, 200), total: 0, items: [] };
  }
  const listParsed = parseJsonSafe(listRes.stdout);
  const msgRefs = listParsed?.messages ?? [];
  const items = [];
  for (const refItem of msgRefs.slice(0, 10)) {
    const detailRes = await runCmd(
      'python3',
      [
        DEFAULT_GWS_BRIDGE_PATH,
        'gmail',
        'users',
        'messages',
        'get',
        '--params',
        JSON.stringify({
          userId: 'me',
          id: refItem.id,
          format: 'metadata',
          metadataHeaders: ['From', 'Subject', 'Date'],
        }),
      ],
      { timeoutMs: 45_000 },
    );
    if (!detailRes.ok) continue;
    const detail = parseJsonSafe(detailRes.stdout);
    const headers = {};
    for (const h of detail?.payload?.headers ?? []) {
      headers[h.name] = h.value;
    }
    const subj = String(headers.Subject ?? '').trim();
    const snippet = String(detail?.snippet ?? '').trim();
    const combined = `${subj}${snippet ? ' — ' + snippet : ''}`.trim();
    if (!combined || HARD_NOISE_RE.test(combined)) continue;
    items.push({
      channel: 'gmail',
      chatTitle: subj.slice(0, 100) || 'Gmail',
      sender: String(headers.From ?? '发件人').slice(0, 80),
      chatKind: '邮件',
      occurredAt: normalizeBeijingIso(headers.Date) ?? formatBeijingIso(new Date()),
      text: combined.slice(0, 400),
    });
  }
  return { status: 'ok', total: msgRefs.length, items };
}

function parseWxHistoryMessages(stdout) {
  const blocks = stdout.split(/\n(?=- content:)/);
  const out = [];
  for (const block of blocks) {
    const cm = block.match(/^- content:\s*(.*)/);
    if (!cm) continue;
    let content = cm[1].trim();
    if (content === '|-' || content === '|') {
      // Multi-line YAML block content
      const lines = block.split('\n').slice(1);
      const bodyLines = [];
      for (const l of lines) {
        if (/^\s{2}[a-z_]+:/.test(l)) break;
        bodyLines.push(l.trim());
      }
      content = bodyLines.join(' ').trim();
    } else {
      content = content.replace(/^'+|'+$/g, '').trim();
    }
    if (!content || content === '-') continue;
    const sender = block.match(/\n\s+sender:\s*(.*)/)?.[1]?.trim()?.replace(/^'+|'+$/g, '') ?? '';
    const time = block.match(/\n\s+time:\s*(.*)/)?.[1]?.trim()?.replace(/^'+|'+$/g, '') ?? '';
    const type = block.match(/\n\s+type:\s*(.*)/)?.[1]?.trim() ?? '';
    out.push({ content, sender, time, type });
  }
  return out;
}

async function collectWeChat(startDate, endDate) {
  const sessRes = await runCmd('wx', ['sessions'], { timeoutMs: 60_000 });
  if (!sessRes.ok || !sessRes.stdout.includes('status: ok')) {
    return { status: 'skipped_unavailable', total: 0, items: [] };
  }
  const startSec = Math.floor(startDate.getTime() / 1000);
  const endSec = Math.ceil(endDate.getTime() / 1000);
  const blocks = sessRes.stdout.split('\n- chat:').slice(1);
  const active = [];
  for (const block of blocks) {
    const name = block.split('\n')[0].trim();
    const userMatch = block.match(/\n\s+username:\s*(.+)/);
    const tsMatch = block.match(/\n\s+timestamp:\s*(\d+)/);
    if (!userMatch || !tsMatch) continue;
    const ts = Number(tsMatch[1]);
    if (ts >= startSec && ts <= endSec) {
      active.push({ name, username: userMatch[1].trim(), ts });
    }
  }

  const sinceStr = formatBeijingWallClock(startDate);
  const untilStr = formatBeijingWallClock(endDate);
  const items = [];
  let total = 0;
  let keptMessages = 0;

  for (const chat of active) {
    if (WECHAT_SYSTEM_CHATS.has(chat.name) || WECHAT_SYSTEM_CHATS.has(chat.username)) continue;
    if (chat.username.startsWith('gh_') && !OFFICIAL_ACCOUNT_SERVICE_RE.test(chat.name)) continue;
    if (PUBLIC_COMMUNITY_GROUP_RE.test(chat.name)) continue;

    const histRes = await runCmd(
      'wx',
      ['history', chat.username, '--since', sinceStr, '--until', untilStr],
      { timeoutMs: 60_000 },
    );
    if (!histRes.ok) continue;

    const parsedMsgs = parseWxHistoryMessages(histRes.stdout);
    const cleanLines = [];
    for (const m of parsedMsgs) {
      total += 1;
      if (XML_SNIPPET_RE.test(m.content)) continue;
      if (m.type && ['图片', '表情', '视频', '语音'].includes(m.type) && m.content.startsWith('[')) continue;
      const who = ['sonic shih', 'Sonic', 'sonic'].includes(m.sender) ? '我' : (m.sender || '对方');
      const timeLabel = m.time ? m.time.slice(5, 16) : '';
      cleanLines.push({
        time: m.time,
        who,
        line: `${timeLabel ? `[${timeLabel}] ` : ''}${who}: ${m.content.slice(0, 260)}`,
      });
    }
    if (!cleanLines.length) continue;

    // Keep complete conversation context (latest 30 messages per chat, NO positive keyword allowlist!)
    const recent = cleanLines.slice(-30);
    keptMessages += recent.length;
    const latestTime = recent[recent.length - 1]?.time;
    items.push({
      channel: 'wechat',
      chatTitle: chat.name.slice(0, 60),
      sender: recent[recent.length - 1]?.who ?? '对方',
      chatKind: chat.username.endsWith('@chatroom') ? '群聊' : '单聊',
      occurredAt: normalizeBeijingIso(latestTime) ?? formatBeijingIso(chat.ts * 1000),
      messageCount: recent.length,
      text: recent.map(r => r.line).join('\n').slice(0, 2400),
    });
  }
  return { status: 'ok', total, keptMessages, items: items.slice(0, 30) };
}

async function detectAdbDevice() {
  const res = await runCmd('adb', ['devices'], { timeoutMs: 20_000 });
  if (!res.ok) return null;
  const devices = res.stdout
    .split(/\r?\n/)
    .filter(line => line.includes('\tdevice'))
    .map(line => line.split('\t')[0].trim())
    .filter(Boolean);
  const tailscale = devices.find(d => d.startsWith('100.'));
  return tailscale ?? devices[0] ?? null;
}

async function collectAndroidSms(startDate, adbDevice) {
  if (!adbDevice) {
    return { status: 'skipped_offline', total: 0, items: [] };
  }
  const sinceMs = Math.floor(startDate.getTime());
  const queryCmd =
    `content query --uri content://sms/inbox --projection address:date:body --where "date > ${sinceMs}" --sort 'date DESC'`;
  const res = await runCmd('adb', ['-s', adbDevice, 'shell', queryCmd], { timeoutMs: 60_000 });
  if (!res.ok) {
    return { status: 'error', error: res.stderr.slice(0, 200), total: 0, items: [] };
  }
  const items = [];
  let total = 0;
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.startsWith('Row:')) continue;
    total += 1;
    const addr = line.match(/address=([^,]+)/)?.[1]?.trim() ?? '短信';
    const dateMs = Number(line.match(/date=(\d+)/)?.[1] ?? 0);
    const body = line.match(/body=(.*)$/)?.[1]?.trim() ?? '';
    if (!body || HARD_NOISE_RE.test(body)) continue;
    // Send ALL non-OTP/non-spam SMS directly to LLM (no positive keyword allowlist!)
    items.push({
      channel: 'sms',
      chatTitle: `短信 ${addr.slice(0, 24)}`,
      sender: addr.slice(0, 24),
      chatKind: '短信',
      occurredAt: dateMs > 0 ? formatBeijingIso(dateMs) : formatBeijingIso(new Date()),
      text: body.slice(0, 360),
    });
  }
  return { status: 'ok', total, items: items.slice(0, 30) };
}

async function collectAndroidNotifications(adbDevice) {
  if (!adbDevice) {
    return { status: 'skipped_offline', total: 0, items: [] };
  }
  const res = await runCmd('adb', ['-s', adbDevice, 'shell', 'dumpsys notification --noredact'], {
    timeoutMs: 60_000,
  });
  if (!res.ok) {
    return { status: 'error', error: res.stderr.slice(0, 200), total: 0, items: [] };
  }
  // Extract clean human-readable android.title / android.text / android.bigText from active notifications
  const records = res.stdout.split(/NotificationRecord\(/).slice(1);
  const seen = new Set();
  const items = [];
  const SKIP_PKGS = /^(?:android|com\.android\.systemui|com\.miui\.securitycenter|com\.google\.android\.gms|com\.xiaomi\.xmsf)$/;
  for (const rec of records) {
    const pkg = rec.match(/pkg=([^\s]+)/)?.[1] ?? '';
    if (!pkg || SKIP_PKGS.test(pkg)) continue;
    const title = rec.match(/android\.title=String \(([^)]*)\)/)?.[1]?.trim() ?? '';
    const text =
      rec.match(/android\.bigText=String \(([^)]*)\)/)?.[1]?.trim() ??
      rec.match(/android\.text=String \(([^)]*)\)/)?.[1]?.trim() ??
      '';
    const combined = `${title}${text ? ': ' + text : ''}`.replace(/\s+/g, ' ').trim();
    if (combined.length < 4 || HARD_NOISE_RE.test(combined)) continue;
    const dedupe = `${pkg}|${combined}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    items.push({
      channel: 'phone_notif',
      chatTitle: `手机通知 (${pkg.split('.').slice(-1)[0]})`,
      sender: pkg,
      chatKind: '通知',
      occurredAt: formatBeijingIso(new Date()),
      text: combined.slice(0, 260),
    });
    if (items.length >= 20) break;
  }
  return { status: 'ok', total: records.length, items };
}

// ---------------------------------------------------------------------------
// Feishu Primary Calendar Read-Only Baseline Adapter
// ALL calendar writes (+create / +update / +delete) MUST flow through governed
// Foundry Actions -> transactional action_effects -> indexer FeishuConnectorEffect!
// ---------------------------------------------------------------------------

export async function fetchFeishuAgenda(nowDate, daysAhead = DEFAULT_AGENDA_LOOKAHEAD_DAYS, calendarId = DEFAULT_CALENDAR_ID) {
  const startOfToday = new Date(nowDate.getTime());
  const todayIsoDate = formatBeijingIso(startOfToday).slice(0, 10);
  const startIso = `${todayIsoDate}T00:00:00+08:00`;
  const endDate = new Date(Date.parse(startIso) + daysAhead * 86_400_000);
  const endIso = formatBeijingIso(endDate);

  const res = await runCmd(
    'lark-cli',
    [
      'calendar',
      '+agenda',
      '--calendar-id', calendarId,
      '--start',
      startIso,
      '--end',
      endIso,
      '--as',
      'user',
      '--format',
      'json',
    ],
    { timeoutMs: 60_000 },
  );
  if (!res.ok) {
    return { status: 'error', error: res.stderr.slice(0, 200), events: [] };
  }
  const parsed = parseJsonSafe(res.stdout);
  const rawEvents = Array.isArray(parsed?.data) ? parsed.data : (parsed?.data?.items ?? parsed?.data?.events ?? parsed?.items);
  if (parsed?.ok === false || parsed?.error || (parsed?.code != null && Number(parsed.code) !== 0) || !Array.isArray(rawEvents)) {
    return { status: 'error', error: '飞书日历快照无有效事件列表', events: [] };
  }
  const events = rawEvents.map(ev => ({
    eventId: calendarIdentity(ev).eventId,
    calendarId: calendarIdentity(ev).calendarId || (calendarId !== DEFAULT_CALENDAR_ID ? calendarId : ''),
    summary: String(ev?.summary ?? ''),
    description: String(ev?.description ?? ''),
    startAt: normalizeBeijingIso(ev?.start_time?.datetime ?? ev?.start_time?.date ?? ev?.start_time),
    endAt: normalizeBeijingIso(ev?.end_time?.datetime ?? ev?.end_time?.date ?? ev?.end_time),
    status: String(ev?.status ?? '').toLowerCase(),
    visibility: ev?.visibility,
    // 不把参与人信息带出快照。缺少组织者或参与人清单时，不能证明是本人独占的单次活动。
    ownedSingleEvent: Boolean(ev?.calendar_id && ev.organizer_calendar_id === ev.calendar_id &&
      ev.is_organizer !== false && Array.isArray(ev.attendees) && ev.attendees.length === 0 &&
      !ev.has_more_attendees && !ev.recurrence && !ev.recurring_event_id && !ev.is_exception &&
      !ev.is_deleted && !ev.deleted && !ev.is_cancelled && !ev.is_recurring && ['default', 'private'].includes(ev.visibility)),
    isAllDay: Boolean(ev?.start_time?.date && !ev?.start_time?.datetime),
  }));
  const partial = [parsed, parsed?.data].some(page => page?.has_more === true || page?.page_token);
  return { status: 'ok', events, partial };
}

export function findMatchingFeishuEvent(candidate, agendaEvents, dedupeKey) {
  const candStartMs = Date.parse(candidate.startAt);
  const candNorm = normalizeTitleForDedupe(candidate.title);
  for (const ev of agendaEvents) {
    if (dedupeKey && ev.description && ev.description.includes(dedupeKey)) {
      return ev;
    }
    const evStartMs = ev.startAt ? Date.parse(ev.startAt) : NaN;
    if (!Number.isFinite(candStartMs) || !Number.isFinite(evStartMs)) continue;
    const diffMin = Math.abs(candStartMs - evStartMs) / 60_000;
    if (diffMin > 90) continue;
    const evNorm = normalizeTitleForDedupe(ev.summary);
    if (!candNorm || !evNorm) continue;
    if (candNorm === evNorm || candNorm.includes(evNorm) || evNorm.includes(candNorm)) {
      return ev;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// MDNCompany Ontology Gateway Client (Company Schedules ONLY!)
// ---------------------------------------------------------------------------

/**
 * 一条公司行程取消/改期要提交的 MDN 动作，按顺序执行。
 * - 已关联且未结束的行程：改期只请求日历更新（RequestScheduleEventReschedule）——时间以日历为准，
 *   新时间等日历同步回来后才显示；取消先把状态改为 cancelled，再照旧发送 calendar_delete。
 * - 未关联（或已结束）的行程：照旧直接发送日历更新或删除。
 * - skipCalendarWrite 时不发送任何日历写入。
 */
export function planScheduleMutationActions(mut, linkedRow, opts = {}) {
  const isCancel = mut.operation === 'cancel';
  const linked = Boolean(linkedRow) && !['completed', 'cancelled'].includes(linkedRow.status);
  const planned = [];

  if (linked && !isCancel) {
    if (opts.skipCalendarWrite) return planned;
    const input = compact({
      scheduleEvent: linkedRow.ref,
      startAt: mut.startAt,
      endAt: mut.endAt,
      reason: mut.reason || '会话中识别到改期',
      ownerPerson: linkedRow.ownerPersonRef ?? { type: 'Person', id: DEFAULT_OWNER_PERSON_ID },
      calendarId: opts.calendarId || undefined,
      summary: mut.calendarSummary ? String(mut.calendarSummary).slice(0, 200) : undefined,
      description: mut.notes ? `${mut.notes}\n\n*自动改期原因：${mut.reason}*`.slice(0, 4000) : undefined,
    });
    planned.push({
      action: 'RequestScheduleEventReschedule',
      requestId: `sched-resched-${linkedRow.id}-${sha256Hex(JSON.stringify([linkedRow.revision, input])).slice(0, 16)}`,
      input,
    });
    return planned;
  }

  if (linked && isCancel) {
    planned.push({
      action: 'UpdateScheduleEventStatus',
      requestId: `sched-cancel-${linkedRow.id}-${linkedRow.revision}`,
      input: { scheduleEvent: linkedRow.ref, expectedRevision: linkedRow.revision, status: 'cancelled' },
    });
  }
  if (opts.skipCalendarWrite) return planned;

  const mutHash = sha256Hex(`${mut.operation}|${mut.targetCalendarEventId}|${mut.startAt ?? ''}`).slice(0, 16);
  const dispatchDedupe = isCancel ? `cal-del-${mutHash}` : `cal-upd-${mutHash}`;
  const payload = isCancel
    ? { calendarId: opts.calendarId, eventId: mut.targetCalendarEventId }
    : compact({
        calendarId: opts.calendarId,
        eventId: mut.targetCalendarEventId,
        summary: mut.calendarSummary,
        startAt: mut.startAt,
        endAt: mut.endAt,
        description: mut.notes ? `${mut.notes}\n\n*自动改期原因：${mut.reason}*` : undefined,
      });
  planned.push({
    action: 'RequestSelfExternalAction',
    requestId: `sched-mut-${dispatchDedupe}`,
    input: compact({
      dedupeKey: dispatchDedupe,
      name: `${isCancel ? '取消' : '改期'}飞书公司日程：${mut.title}`.slice(0, 120),
      connector: 'feishu_calendar',
      operation: isCancel ? 'calendar_delete' : 'calendar_update',
      targetSummary: `${mut.targetSummary} (${mut.targetCalendarEventId})`.slice(0, 200),
      payloadJson: JSON.stringify(payload),
      ownerPerson: { type: 'Person', id: DEFAULT_OWNER_PERSON_ID },
      dataScope: linkedRow?.dataScope ?? 'company_internal',
      scheduleEvent: linkedRow?.ref,
      sourceSystem: mut.sourceChannel,
      sourceId: mut.targetCalendarEventId,
      occurredAt: mut.startAt ?? formatBeijingIso(opts.nowDate ?? new Date()),
      confirmationState: 'confirmed',
    }),
  });
  return planned;
}

function createOntologyClient(gatewayUrl, token) {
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
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data };
  }

  async function queryAll(type, where) {
    const items = [];
    let cursor = undefined;
    for (let page = 0; page < 20; page += 1) {
      const res = await call('/ontology/query', {
        query: {
          type,
          ...(where ? { where } : {}),
          limit: 100,
          ...(cursor ? { cursor } : {}),
        },
      });
      if (res.status === 403) return { forbidden: true, items: [] };
      if (res.status !== 200) {
        throw new Error(`Ontology query(${type}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      }
      const batch = res.data?.items ?? [];
      items.push(...batch);
      cursor = res.data?.nextCursor ?? null;
      if (!cursor) return { forbidden: false, items };
    }
    throw new Error(`Ontology query(${type}) exceeded the pagination limit`);
  }

  async function evaluateFunction(fnName, input = {}) {
    const res = await call('/ontology/functions', { function: fnName, input });
    if (res.status !== 200) {
      throw new Error(`Ontology function(${fnName}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  async function applyAction(action, requestId, input) {
    const res = await call('/ontology/actions', { action, requestId, input });
    if (res.status !== 200) {
      throw new Error(`Ontology action(${action}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
    }
    return res.data;
  }

  async function service(operation, body) {
    const result = await call(`/ontology/services/${operation}`, body);
    if (result.status !== 200) throw new Error(`${operation} HTTP ${result.status}: ${JSON.stringify(result.data)}`);
    return result.data;
  }

  async function indexSchedule(row) {
    const observedAt = new Date().toISOString();
    // Indexing 流从 offset=1 连续消费；一次可重放的来源快照占一个流。
    const snapshot = createHash('sha256').update(JSON.stringify([row, observedAt])).digest('hex');
    const submitted = await service('submit_index', {
      source: 'ScheduleEventSource', stream: `schedule-intake:${snapshot}`, offset: 1, mode: 'batch',
      observedAt, rows: [row], deleted: [],
    });
    for (const deadline = Date.now() + 60_000; Date.now() < deadline; await delay(200)) {
      const status = await service('index_status', { id: submitted.id });
      if (status.state === 'applied') return service('read_object', { object: { type: 'ScheduleEvent', id: row.id } });
      if (['failed', 'canceled'].includes(status.state)) {
        throw new Error(`日程摄入 ${submitted.id} ${status.state}: ${status.error ?? ''}`);
      }
    }
    throw new Error(`等待日程摄入 ${submitted.id} 超时`);
  }

  return { call, queryAll, evaluateFunction, applyAction, service, indexSchedule };
}

async function loadCompanyContext(client) {
  const [orgsRes, oppsRes, projsRes, commsRes, schedulesRes] = await Promise.all([
    client.queryAll('Organization'),
    client.queryAll('Opportunity'),
    client.queryAll('Project'),
    client.queryAll('Commitment'),
    client.queryAll('ScheduleEvent'),
  ]);
  if ([orgsRes, oppsRes, projsRes, commsRes, schedulesRes].some(item => item.forbidden)) {
    throw new Error('公司日程同步缺少完整对象读取权限');
  }
  const existingSchedulesRes = await client.evaluateFunction('ListUpcomingCompanySchedules', {
    includeCancelled: true,
  });

  const organizations = (orgsRes.items ?? [])
    .filter(o => !['superseded', 'revoked'].includes(o.properties.confirmationState))
    .map(o => ({
    id: o.ref.id,
    name: o.properties.name,
    orgRole: o.properties.orgRole,
    names: organizationNames(o.properties),
  }));
  const opportunities = (oppsRes.items ?? [])
    .filter(o => !['won', 'lost'].includes(o.properties.stage))
    .map(o => ({
      id: o.ref.id,
      name: o.properties.name,
      stage: o.properties.stage,
      nextAction: o.properties.nextAction ?? null,
    }));
  const opportunitiesByOrg = new Map();
  for (const opportunity of opportunities) {
    const { status, data } = await client.call('/ontology/query', {
      query: { type: 'Organization', from: { object: { type: 'Opportunity', id: opportunity.id }, link: 'organization' } },
    });
    if (status !== 200) throw new Error(`公司商机关联读取 HTTP ${status}`);
    if (data.items.length !== 1) continue;
    const id = cleanReference(data.items[0].ref.id);
    const ids = opportunitiesByOrg.get(id) ?? [];
    ids.push(opportunity.id);
    opportunitiesByOrg.set(id, ids);
  }
  const projects = (projsRes.items ?? []).map(p => ({
    id: p.ref.id,
    name: p.properties.name,
    kind: p.properties.kind,
    deliveryStage: p.properties.deliveryStage ?? null,
  }));
  const commitments = (commsRes.items ?? [])
    .filter(c => c.properties.state !== 'fulfilled')
    .map(c => ({
      id: c.ref.id,
      name: c.properties.name,
      state: c.properties.state,
      dueAt: c.properties.dueAt ?? null,
    }));

  const sourceSchedules = new Map(schedulesRes.items.map(item => [item.ref.id, item.properties]));
  return {
    organizations,
    opportunities,
    opportunitiesByOrg,
    organizationsSource: orgsRes.items,
    projects,
    commitments,
    existingSchedules: (existingSchedulesRes?.items ?? []).map(item => ({
      ...item,
      sourceProperties: sourceSchedules.get(item.id) ?? {},
    })),
    orgById: new Map(organizations.map(o => [o.id, o])),
    oppById: new Map(opportunities.map(o => [o.id, o])),
    projById: new Map(projects.map(p => [p.id, p])),
    commById: new Map(commitments.map(c => [c.id, c])),
  };
}

// ---------------------------------------------------------------------------
// Independent PersonalLife Ontology Context Loader (Port 4781, personal_v010)
// Physically isolated from MDNCompany PostgreSQL!
// ---------------------------------------------------------------------------

async function loadPersonalContext(personalClient) {
  if (!personalClient) {
    return { available: false, existingSchedules: [] };
  }
  try {
    const res = await personalClient.evaluateFunction('ListEvents', {
      includeCancelled: true,
    });
    if (!Array.isArray(res?.items) || res.count !== res.items.length) {
      throw new Error('个人日程清单不完整');
    }
    return {
      available: true,
      existingSchedules: res.items.map(ev => ({
        ...ev,
        name: ev.title,
        startAt: ev.window?.startAt ?? ev.startAt ?? null,
        endAt: ev.window?.endAt ?? ev.endAt ?? null,
        location: ev.locationText ?? ev.venue?.placeName ?? null,
      })),
    };
  } catch (err) {
    return {
      available: false,
      error: err instanceof Error ? err.message : String(err),
      existingSchedules: [],
    };
  }
}

// ---------------------------------------------------------------------------
// LLM-Native Full-Lifecycle Schedule Intelligence (Create / Cancel / Reschedule)
// ---------------------------------------------------------------------------

const SCHEDULE_EXTRACTOR_SYSTEM_PROMPT = [
  '你是 Sonic（ManDoNothing / Operation Front 创始人）的跨渠道全生命周期行程决策引擎。',
  '你会收到：',
  '  A) 未来 30 天已存在的飞书日历基线（existingFeishuCalendarBaseline，含精确 eventId、summary、startAt、description）；',
  '  B) 公司本体上下文（organizations / opportunities / projects / commitments）；',
  '  C) 来自 6 个渠道（微信、飞书消息、飞书邮件、Gmail、手机短信、手机通知）的完整对话与消息记录（未经关键词截断，由你直接做语义判断）。',
  '',
  '你需要同时完成三类行程操作判断（operation 字段）：',
  '1. "create"（新建行程）：',
  '   - 仅当对话/邮件/短信明确敲定了真实行程（明确日期时间或明确预订确认：客户会议、演示、交付评审、签约、出差航班高铁、餐厅订座、医院挂号/体检、训练、赛事演出等）才输出。',
  '   - 宁缺毋滥：泛泛闲聊（“改天约饭”“哪天去见谁”“有空聊聊”）、验证码、广告促销、公开交流群闲聊、无日期承诺 -> 绝不新建！',
  '   - 已存在于 existingFeishuCalendarBaseline 中的同一行程 -> 不要重复 create。',
  '2. "cancel"（取消既有日历行程）：',
  '   - 仔细交叉比对每一段对话/邮件/短信与 existingFeishuCalendarBaseline 中的每一条既有行程！',
  '   - 只要对话或通知明确表示某条既定日历行程已经取消、停办、不打了、不去了、退票、撤回（哪怕聊天里没有重复完整英文标题或具体日期，但结合地点、赛事/活动性质与上下文能唯一对应到 existingFeishuCalendarBaseline 中的某条 eventId——例如日历中有「ONE 174 上海（ONE 冠军赛）」且聊天提到“不在上海打了……反正这场比赛取消了”），必须果断输出 operation="cancel" 与精确的 targetCalendarEventId！',
  '   - targetCalendarEventId 必须严格复制自 existingFeishuCalendarBaseline，绝不可编造。',
  '3. "reschedule"（改期/变更既有日历行程）：',
  '   - 当对话或通知明确把 existingFeishuCalendarBaseline 中某条既有行程改到了新的明确日期/时间/地点时，输出 operation="reschedule"、精确 targetCalendarEventId 以及新的 startAt / endAt（均带 +08:00）。',
  '',
  '【公私严格物理分流（scope 字段）】',
  '- "company"：ManDoNothing 公司业务行程（客户会议、产品 Demo、售前沟通、交付评审、伙伴同步、内部会议、商务出差、里程碑截止）。仅可从给定的 companyOntologyContext 中绑定真实存在的 organizationId / opportunityId / projectId / commitmentId。',
  '- "personal"：纯私人生活行程（私人聚餐订座、演出/搏击赛事、医院体检、个人航班高铁酒店、健身/泰拳、家庭/朋友约定）。私人行程严禁绑定任何公司 ID，且将被系统物理隔离在本地，绝不进入公司本体。',
  '',
  '【格式约束】',
  '- 所有 startAt / endAt 必须是带 +08:00 时区的 ISO-8601 字符串（如 "2026-12-01T15:00:00+08:00"）；operation="cancel" 时 startAt/endAt 可留 null。',
  '- title 不要自带 `[公司]` 或 `[私人]` 前缀，也不要塞入日期时间。',
  '- notes 与 reason 必须脱敏（严禁出现手机号、邮箱、身份证号、密钥）。',
  '- 若当前消息中无任何需要新建、取消或改期的真实行程，直接输出 {"events":[]}。',
  '- 仅输出严格合法 JSON：',
  '  {"events":[{"operation":"create"|"cancel"|"reschedule","targetCalendarEventId":null,"scope":"company"|"personal"|"ignore","title":"...","eventKind":"client_meeting"|"sales_demo"|"delivery_review"|"partner_sync"|"internal_meeting"|"travel_business"|"milestone_deadline"|"personal_booking"|"personal_appointment"|"personal_travel"|"personal_activity","startAt":"YYYY-MM-DDTHH:MM:SS+08:00"|null,"endAt":"YYYY-MM-DDTHH:MM:SS+08:00"|null,"location":null,"notes":"...","sourceChannel":"wechat"|"feishu_im"|"feishu_mail"|"gmail"|"sms"|"phone_notif","organizationId":null,"opportunityId":null,"projectId":null,"commitmentId":null,"confidence":90,"reason":"..."}]}',
].join('\n');

export async function classifyCandidatesWithDeepSeek({
  candidates,
  companyContext,
  feishuAgenda,
  nowDate,
  llmConfig,
}) {
  if (!candidates.length) {
    return { mode: 'deepseek', model: llmConfig.model, events: [] };
  }
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const bjNow = formatBeijingIso(nowDate);
  const bjWeekday = weekdays[new Date(nowDate.getTime() + 480 * 60_000).getUTCDay()];

  const userPayload = {
    currentTimeBeijing: `${bjNow} (${bjWeekday})`,
    existingFeishuCalendarBaseline: feishuAgenda.slice(0, 50).map(e => ({
      eventId: e.eventId,
      startAt: e.startAt,
      endAt: e.endAt,
      summary: e.summary,
      description: e.description ? e.description.slice(0, 260) : '',
    })),
    companyOntologyContext: {
      organizations: companyContext.organizations.slice(0, 60),
      opportunities: companyContext.opportunities.slice(0, 40),
      projects: companyContext.projects.slice(0, 30),
      commitments: companyContext.commitments.slice(0, 30),
    },
    channelConversations: candidates.slice(0, 60).map((c, idx) => ({
      idx,
      channel: c.channel,
      chatTitle: c.chatTitle,
      sender: c.sender,
      chatKind: c.chatKind,
      occurredAt: c.occurredAt,
      text: c.text,
    })),
  };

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
        { role: 'system', content: SCHEDULE_EXTRACTOR_SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(userPayload) },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`DeepSeek schedule extractor HTTP ${res.status}: ${errText.slice(0, 300)}`);
  }
  const payload = await res.json();
  const content = payload?.choices?.[0]?.message?.content ?? '';
  const parsed = parseJsonSafe(content);
  if (!parsed || !Array.isArray(parsed.events)) {
    throw new Error(`DeepSeek schedule extractor returned invalid JSON: ${content.slice(0, 300)}`);
  }
  return { mode: 'deepseek', model: llmConfig.model, events: parsed.events };
}

function parseExplicitDateTimeFromText(text, nowDate) {
  const bjNow = new Date(nowDate.getTime() + 480 * 60_000);
  const year = bjNow.getUTCFullYear();
  const pad = n => String(n).padStart(2, '0');

  let m = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s*(?:T|\s+)?(\d{1,2}):(\d{2})/);
  if (m) {
    return `${m[1]}-${pad(m[2])}-${pad(m[3])}T${pad(m[4])}:${m[5]}:00+08:00`;
  }
  m = text.match(/(\d{1,2})\s*[月/]\s*(\d{1,2})\s*[日号]?\s*(上午|下午|中午|晚上|傍晚)?\s*(\d{1,2})\s*(?:[:点时]\s*(\d{1,2})?)/);
  if (m) {
    let hour = Number(m[4]);
    const minute = Number(m[5] ?? 0);
    if ((m[3] === '下午' || m[3] === '晚上' || m[3] === '傍晚') && hour < 12) hour += 12;
    return `${year}-${pad(m[1])}-${pad(m[2])}T${pad(hour)}:${pad(minute)}:00+08:00`;
  }
  m = text.match(/(今天|今晚|明天|后天)\s*(上午|下午|中午|晚上|傍晚)?\s*(\d{1,2})\s*(?:[:点时]\s*(\d{1,2})?)/);
  if (m) {
    const dayOffset = m[1] === '明天' ? 1 : m[1] === '后天' ? 2 : 0;
    const base = new Date(bjNow.getTime() + dayOffset * 86_400_000);
    let hour = Number(m[3]);
    const minute = Number(m[4] ?? 0);
    if ((m[1] === '今晚' || m[2] === '下午' || m[2] === '晚上' || m[2] === '傍晚') && hour < 12) {
      hour += 12;
    }
    return `${base.getUTCFullYear()}-${pad(base.getUTCMonth() + 1)}-${pad(base.getUTCDate())}T${pad(hour)}:${pad(minute)}:00+08:00`;
  }
  return null;
}

export function classifyCandidatesWithRules({ candidates, companyContext, nowDate }) {
  const events = [];
  for (const c of candidates) {
    const combined = `${c.chatTitle ?? ''} ${c.text ?? ''}`;
    if (HARD_NOISE_RE.test(combined) || CASUAL_UNCONFIRMED_RE.test(combined)) continue;
    const startAt = parseExplicitDateTimeFromText(combined, nowDate);
    if (!startAt) continue;
    const endAt = formatBeijingIso(Date.parse(startAt) + 3600_000);

    const orgMatches = companyContext.organizations.filter(org => org.orgRole !== 'internal' &&
      (org.names ?? organizationNames(org)).some(name => name.trim().length >= 2 && combined.toLowerCase().includes(name.trim().toLowerCase())));
    const matchedOrg = orgMatches.length === 1 ? orgMatches[0] : null;
    const oppMatches = matchedOrg ? companyContext.opportunities.filter(o => o.name.includes(matchedOrg.name)) : [];
    const matchedOpp = oppMatches.length === 1 ? oppMatches[0] : null;
    let matchedProj = null;
    for (const proj of companyContext.projects) {
      if (proj.name.length >= 2 && combined.includes(proj.name)) {
        matchedProj = proj;
        break;
      }
    }

    const isPersonal = !matchedOrg && !matchedProj && PERSONAL_BOOKING_HINT_RE.test(combined);
    const isCompany = Boolean(orgMatches.length || matchedProj || (!isPersonal && COMPANY_BUSINESS_HINT_RE.test(combined)));
    if (!isPersonal && !isCompany) continue;

    if (isCompany) {
      const eventKind = /demo|演示|方案/i.test(combined)
        ? 'sales_demo'
        : /交付|验收|评审/i.test(combined)
          ? 'delivery_review'
          : /航班|高铁|出差|酒店/i.test(combined)
            ? 'travel_business'
            : /周会|内部|例会/i.test(combined)
              ? 'internal_meeting'
              : 'client_meeting';
      const title = matchedOrg
        ? `${matchedOrg.name} 业务沟通`
        : desensitizeIntakeText(c.chatTitle || c.text, 40, '公司业务日程');
      events.push({
        operation: 'create',
        targetCalendarEventId: null,
        scope: 'company',
        title,
        eventKind,
        startAt,
        endAt,
        location: null,
        notes: desensitizeIntakeText(c.text, 180, '来自跨渠道沟通的已确认公司日程'),
        sourceChannel: c.channel,
        organizationId: matchedOrg?.id ?? null,
        opportunityId: matchedOpp?.id ?? null,
        relationshipIssues: [
          ...(orgMatches.length > 1 ? [{ field: 'matchedOrganizationId', reason: 'ambiguous_organization', candidateIds: orgMatches.map(item => item.id).sort() }] : []),
          ...(oppMatches.length > 1 ? [{ field: 'matchedOpportunityId', reason: 'ambiguous_opportunity', candidateIds: oppMatches.map(item => item.id).sort() }] : []),
        ],
        projectId: matchedProj?.id ?? null,
        commitmentId: null,
        confidence: matchedOrg ? 88 : 76,
        reason: matchedOrg ? `规则匹配已建档组织 ${matchedOrg.name} 及明确时间` : '规则匹配公司业务关键词及明确时间',
      });
    } else {
      const title = desensitizeIntakeText(
        c.chatTitle && !/^短信|^手机通知/.test(c.chatTitle) ? c.chatTitle : c.text.slice(0, 32),
        40,
        '私人预约行程',
      );
      events.push({
        operation: 'create',
        targetCalendarEventId: null,
        scope: 'personal',
        title,
        eventKind: /航班|高铁|酒店/.test(combined) ? 'personal_travel' : 'personal_booking',
        startAt,
        endAt,
        location: null,
        notes: desensitizeIntakeText(c.text, 180, '私人预订或生活行程'),
        sourceChannel: c.channel,
        organizationId: null,
        opportunityId: null,
        projectId: null,
        commitmentId: null,
        confidence: 82,
        reason: '规则匹配私人预订/生活场景及明确时间',
      });
    }
  }
  return { mode: 'rules', model: 'deterministic-rules', events };
}

// ---------------------------------------------------------------------------
// Sanitization & Partitioning (Create / Cancel / Reschedule × Company / Personal)
// ---------------------------------------------------------------------------

function privateCalendarKeys(agenda, personal = []) {
  const ids = new Set();
  for (const row of personal) {
    if (row.externalCalendarEventId && row.calendarProvider !== 'google_primary') ids.add(row.externalCalendarEventId.trim());
    for (const sync of row.externalSyncs ?? []) {
      if (sync.connector === 'feishu_calendar' && sync.status === 'dispatched' && sync.externalResourceId) {
        ids.add(sync.externalResourceId.trim());
      }
    }
  }
  return new Set(agenda.filter(event =>
    /^\s*\[(?:私人|个人|private)\]/i.test(event.summary) ||
    /PersonalLife ID|个人隔离键|Personal Life ref:/.test(event.description) ||
    (calendarIdentity(event).provider === 'feishu_primary' && ids.has(event.eventId))
  ).map(event => calendarIdentityKey(calendarIdentity(event))));
}

export function sanitizeAndSplitExtractedEvents(rawEvents, companyContext, agendaEvents = [],
  privateKeys = privateCalendarKeys(agendaEvents)) {
  const companyEvents = [];
  const personalEvents = [];
  const companyMutations = [];
  const personalMutations = [];
  const ignoredEvents = [];
  const seenDedupeKeys = new Set();
  const seenMutationTargets = new Set();
  const agendaById = new Map();
  for (const event of agendaEvents ?? []) {
    const candidates = agendaById.get(event.eventId) ?? new Map();
    candidates.set(calendarIdentityKey(calendarIdentity(event)), event);
    agendaById.set(event.eventId, candidates);
  }

  for (const item of rawEvents ?? []) {
    if (!item || typeof item !== 'object') continue;
    const operation = String(item.operation ?? 'create').trim().toLowerCase();
    const scope = String(item.scope ?? 'ignore').trim().toLowerCase();
    if (scope !== 'company' && scope !== 'personal') {
      ignoredEvents.push({ reason: item.reason ?? 'scope=ignore', title: item.title ?? '' });
      continue;
    }
    const confidence = Number(item.confidence ?? 0);
    const minConfidence = operation === 'cancel' || operation === 'reschedule' ? 75 : 65;
    if (!Number.isFinite(confidence) || confidence < minConfidence) {
      ignoredEvents.push({ reason: `low_confidence(${confidence})`, title: item.title ?? '' });
      continue;
    }

    const sourceChannel = VALID_SCHEDULE_CHANNELS.includes(item.sourceChannel) ? item.sourceChannel : 'wechat';
    const reason = desensitizeIntakeText(item.reason ?? '', 240) ?? '';
    const notes = item.notes ? desensitizeIntakeText(String(item.notes), 500) : null;
    const location = item.location ? desensitizeIntakeText(String(item.location), 160) : null;

    // Handle CANCEL or RESCHEDULE mutations against an exact existing Feishu Calendar eventId
    if (operation === 'cancel' || operation === 'reschedule') {
      const targetId = String(item.targetCalendarEventId ?? '').trim();
      const targets = agendaById.get(targetId);
      if (targets?.size > 1) {
        ignoredEvents.push({ reason: 'ambiguous_calendar_event_id', targetCalendarEventId: targetId,
          calendarIds: [...targets.values()].map(event => event.calendarId).sort() });
        continue;
      }
      const targetEvent = targets?.values().next().value;
      if (!targetEvent) {
        ignoredEvents.push({ reason: `unknown_targetCalendarEventId(${targetId})`, title: item.title ?? '' });
        continue;
      }
      if (/^\s*\[(?:私人|个人|private)\]/i.test(item.title)) {
        privateKeys.add(calendarIdentityKey(calendarIdentity(targetEvent)));
      }
      const rawTitle = String(item.title || targetEvent.summary || '')
        .replace(/^\[(?:公司|私人|个人|company|private)\]\s*/i, '')
        .trim();
      const title = desensitizeIntakeText(rawTitle, 120) || desensitizeIntakeText(targetEvent.summary, 120) || '既有行程';

      let startAt = null;
      let endAt = null;
      if (operation === 'reschedule') {
        startAt = normalizeBeijingIso(item.startAt);
        if (!startAt) {
          ignoredEvents.push({ reason: 'reschedule_invalid_startAt', title });
          continue;
        }
        endAt = normalizeBeijingIso(item.endAt);
        if (!endAt || Date.parse(endAt) <= Date.parse(startAt)) {
          endAt = formatBeijingIso(Date.parse(startAt) + 3600_000);
        }
      }

      // 同一目标的不同改期不能提前合并；保留所有冲突，写入前统一拦截。
      const mutKey = JSON.stringify([scope, operation, targetEvent.calendarId, targetId,
        ...(scope === 'personal' && operation === 'reschedule' ? [startAt, endAt, location] : [])]);
      if (seenMutationTargets.has(mutKey)) continue;
      seenMutationTargets.add(mutKey);
      const mutation = {
        operation,
        scope,
        targetCalendarEventId: targetId,
        targetCalendarId: targetEvent.calendarId,
        targetSummary: targetEvent.summary,
        targetStartAt: targetEvent.startAt,
        ...(scope === 'personal' ? { targetEndAt: targetEvent.endAt } : {}),
        title,
        calendarSummary: scope === 'company' ? `[公司] ${title}` : `[私人] ${title}`,
        startAt,
        endAt,
        location,
        notes,
        sourceChannel,
        confidence,
        reason,
      };
      if (scope === 'company') companyMutations.push(mutation);
      else personalMutations.push(mutation);
      continue;
    }

    if (operation !== 'create') {
      ignoredEvents.push({ reason: `unknown_operation(${operation})`, title: item.title ?? '' });
      continue;
    }

    const startAt = normalizeBeijingIso(item.startAt);
    if (!startAt) {
      ignoredEvents.push({ reason: 'invalid_startAt', title: item.title ?? '' });
      continue;
    }
    let endAt = normalizeBeijingIso(item.endAt);
    if (!endAt || Date.parse(endAt) <= Date.parse(startAt)) {
      endAt = formatBeijingIso(Date.parse(startAt) + 3600_000);
    }

    const rawTitle = String(item.title ?? '')
      .replace(/^\[(?:公司|私人|个人|company|private)\]\s*/i, '')
      .trim();
    const title = desensitizeIntakeText(rawTitle, 120);
    if (!title || title.length < 2) {
      ignoredEvents.push({ reason: 'empty_title', title: rawTitle });
      continue;
    }

    const dedupeKey = makeScheduleDedupeKey(scope, title, startAt);
    if (seenDedupeKeys.has(dedupeKey)) continue;
    seenDedupeKeys.add(dedupeKey);

    if (scope === 'company') {
      if (/^\s*\[(?:私人|个人|private)\]/i.test(item.title)) {
        ignoredEvents.push({ reason: 'calendar_domain_conflict' });
        continue;
      }
      const eventKind = COMPANY_EVENT_KINDS.has(item.eventKind) ? item.eventKind : 'client_meeting';
      const match = matchScheduleRelationships(`${title} ${notes ?? ''}`, companyContext.organizationsSource, companyContext.opportunitiesByOrg);
      const organizationId = match.organizationId ?? null;
      const opportunityId = match.opportunityId ?? null;
      const projectId = item.projectId && companyContext.projById.has(item.projectId)
        ? item.projectId
        : null;
      const commitmentId = item.commitmentId && companyContext.commById.has(item.commitmentId)
        ? item.commitmentId
        : null;

      companyEvents.push({
        operation: 'create',
        scope: 'company',
        dedupeKey,
        title,
        calendarSummary: `[公司] ${title}`,
        eventKind,
        startAt,
        endAt,
        location,
        notes,
        sourceChannel,
        organizationId,
        opportunityId,
        projectId,
        commitmentId,
        relationshipIssues: match.issues,
        confidence,
        reason,
      });
    } else {
      // HARD PRIVACY ISOLATION: strip all company IDs for personal events
      const personalEventKind = PERSONAL_EVENT_KINDS.has(item.eventKind) ? item.eventKind : 'personal_booking';
      personalEvents.push({
        operation: 'create',
        scope: 'personal',
        dedupeKey,
        title,
        calendarSummary: `[私人] ${title}`,
        eventKind: personalEventKind,
        startAt,
        endAt,
        location,
        notes,
        sourceChannel,
        confidence,
        reason,
      });
    }
  }

  // 先统一核对两域的完整目标身份。冲突时不向公司传递私人标题、原因、事件 ID 或待审批动作。
  const key = intent => calendarIdentityKey(calendarIdentity({
    eventId: intent.targetCalendarEventId, calendarId: intent.targetCalendarId,
  }));
  const companyTargets = new Set(companyMutations.map(key));
  for (const intent of personalMutations) privateKeys.add(key(intent));
  const permitted = (intent, blocked) => {
    if (!blocked.has(key(intent))) return true;
    ignoredEvents.push({ reason: 'calendar_domain_conflict' });
    return false;
  };
  return { companyEvents, personalEvents, ignoredEvents,
    companyMutations: companyMutations.filter(intent => permitted(intent, privateKeys)),
    personalMutations: personalMutations.filter(intent => permitted(intent, companyTargets)),
  };
}

function buildCompanyCalendarDescription(ev, scheduleEventId, companyContext) {
  const lines = [
    `**类型**：公司业务行程（${ev.eventKind}）`,
    `**MDNCompany ID**：\`${scheduleEventId}\``,
  ];
  if (ev.organizationId) {
    const org = companyContext.orgById.get(ev.organizationId);
    lines.push(`**关联组织**：${org ? org.name : ev.organizationId}（\`${ev.organizationId}\`）`);
  }
  if (ev.opportunityId) {
    const opp = companyContext.oppById.get(ev.opportunityId);
    lines.push(`**关联商机**：${opp ? opp.name : ev.opportunityId}（\`${ev.opportunityId}\`）`);
  }
  if (ev.projectId) {
    const proj = companyContext.projById.get(ev.projectId);
    lines.push(`**关联项目**：${proj ? proj.name : ev.projectId}（\`${ev.projectId}\`）`);
  }
  if (ev.commitmentId) {
    const comm = companyContext.commById.get(ev.commitmentId);
    lines.push(`**关联承诺**：${comm ? comm.name : ev.commitmentId}（\`${ev.commitmentId}\`）`);
  }
  if (ev.location) lines.push(`**地点**：${ev.location}`);
  if (ev.notes) lines.push(`\n**摘要**：${ev.notes}`);
  lines.push(`\n---\n*来源渠道：${ev.sourceChannel}｜去重键：\`${ev.dedupeKey}\`*`);
  return lines.join('\n');
}

function buildPersonalCalendarDescription(ev) {
  const lines = [
    '**类型**：私人行程（独立个人本体 PersonalLife 物理隔离）',
    `**PersonalLife ID**：\`${ev.id}\``,
  ];
  if (ev.locationText) lines.push(`**地点**：${ev.locationText}`);
  if (ev.notes) lines.push(`\n**说明**：${ev.notes}`);
  lines.push(`\n---\n*来源渠道：${ev.sourceChannel}｜个人隔离键：\`${ev.dedupeKey}\`*`);
  return lines.join('\n');
}

function ownCalendar(calendarId) {
  return calendarId === DEFAULT_CALENDAR_ID ||
    (Boolean(calendarId) && calendarId === process.env.MDN_OWN_FEISHU_CALENDAR_ID?.trim());
}

// 只读回刚落账的这一个对象，不能用分类模型、旧列表或自行递增的版本生成同步证明。
async function readPersonalEvent(client, ref) {
  if (ref?.type !== 'Event' || !ref.id) throw new Error('个人日程动作没有返回 Event');
  const row = await client.service('read_object', { object: ref });
  const p = row?.properties;
  if (row?.ref?.type !== 'Event' || row.ref.id !== ref.id || p?.id !== ref.id ||
      !Number.isSafeInteger(row.revision) || row.revision < 1 || p.accessScope !== 'PRIVATE' ||
      (p.calendarProvider && p.calendarProvider !== 'feishu_primary')) {
    throw new Error('个人日程来源、权限或版本不符');
  }
  return row;
}

export function buildPersonalCalendarPayload(row, operation, calendarId, eventId = '', before, target) {
  const p = row.properties;
  const create = operation === 'calendar_create';
  const cancel = operation === 'calendar_delete';
  if ((!create && !cancel && operation !== 'calendar_update') || !ownCalendar(calendarId) ||
      p.accessScope !== 'PRIVATE' || p.calendarSyncState !== 'pending' ||
      (create ? p.externalCalendarEventId || eventId || (p.calendarProvider && p.calendarProvider !== 'feishu_primary')
        : !eventId || p.externalCalendarEventId !== eventId || p.calendarProvider !== 'feishu_primary') ||
      (cancel ? p.status !== 'cancelled' : p.status !== 'confirmed' || p.timeStatus !== 'confirmed') ||
      !(Date.parse(p.window?.endAt) > Date.parse(p.window?.startAt))) {
    throw new Error('个人日程状态或目标不符，禁止派发');
  }
  if (!create && (before?.revision !== row.revision - 1 || before.ref.id !== row.ref.id ||
      target?.eventId !== eventId || target.calendarId !== calendarId ||
      !personalTargetIsExact(target, calendarId, before.properties))) {
    throw new Error('缺少变更前的个人日程投影');
  }
  const { startAt, endAt } = p.window;
  return {
    _personalPlan: {
      ...(!create && { previous: {
        revision: before.revision, startAt: target.startAt, endAt: target.endAt,
        locationText: before.properties.locationText ?? null, notes: before.properties.notes ?? null,
        visibility: target.visibility, allDay: target.isAllDay,
      } }),
      id: row.ref.id, revision: row.revision, calendarId, eventId, provider: p.calendarProvider ?? null,
      startAt, endAt,
      ...(create && { accessScope: p.accessScope, sourceChannel: p.sourceChannel ?? null }),
    },
    calendarId,
    ...(!create && { eventId }),
    ...(!cancel && { summary: `[私人] ${p.title}`, startAt, endAt, description: buildPersonalCalendarDescription(p) }),
  };
}

function personalTargetIsExact(event, calendarId, source) {
  return event?.eventId && event.ownedSingleEvent && ownCalendar(event.calendarId) &&
    (calendarId === DEFAULT_CALENDAR_ID || calendarId === event.calendarId) &&
    event.status === 'confirmed' && source?.accessScope === 'PRIVATE' && source.status === 'confirmed' &&
    source.timeStatus === 'confirmed' && source.dedupeKey && source.id && source.sourceChannel &&
    !/^\s*\[(?:公司|company)\]/i.test(source.title) &&
    event.summary === `[私人] ${source.title}` && event.description === buildPersonalCalendarDescription(source) &&
    Date.parse(event.startAt) === Date.parse(source.window?.startAt) &&
    Date.parse(event.endAt) === Date.parse(source.window?.endAt) && Date.parse(event.endAt) > Date.parse(event.startAt);
}

// ---------------------------------------------------------------------------
// Main Orchestration Pipeline (100% Action + Transactional Effect Driven)
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const homeDir = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const personalHomeDir = resolve(process.env.MDN_PERSONAL_HOME ?? join(homedir(), '.mdn-personal'));
  const opts = {
    mode: 'dry-run',
    hours: DEFAULT_WINDOW_HOURS,
    channels: [...VALID_SCHEDULE_CHANNELS],
    homeDir,
    gatewayUrl: process.env.MDN_GATEWAY_URL ?? DEFAULT_GATEWAY_URL,
    token: null,
    personalHomeDir,
    personalGatewayUrl: process.env.PERSONAL_GATEWAY_URL ?? DEFAULT_PERSONAL_GATEWAY_URL,
    personalToken: null,
    checkpointPath: null,
    calendarId: DEFAULT_CALENDAR_ID,
    lookaheadDays: DEFAULT_AGENDA_LOOKAHEAD_DAYS,
    skipCalendarWrite: false,
    classifier: 'auto',
    nowIso: null,
    candidatesFile: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.mode = 'dry-run';
    else if (arg === '--apply') opts.mode = 'apply';
    else if (arg === '--hours') opts.hours = Math.max(1, Math.min(168, Number(argv[++i] ?? DEFAULT_WINDOW_HOURS)));
    else if (arg === '--lookahead-days') {
      opts.lookaheadDays = Math.max(1, Math.min(90, Number(argv[++i] ?? DEFAULT_AGENDA_LOOKAHEAD_DAYS)));
    } else if (arg === '--channels') {
      const list = String(argv[++i] ?? '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      opts.channels = list.filter(ch => VALID_SCHEDULE_CHANNELS.includes(ch));
    } else if (arg === '--home') opts.homeDir = resolve(argv[++i] ?? '');
    else if (arg === '--gateway-url') opts.gatewayUrl = String(argv[++i] ?? DEFAULT_GATEWAY_URL).trim();
    else if (arg === '--token') opts.token = String(argv[++i] ?? '').trim();
    else if (arg === '--personal-home') opts.personalHomeDir = resolve(argv[++i] ?? '');
    else if (arg === '--personal-gateway-url') {
      opts.personalGatewayUrl = String(argv[++i] ?? DEFAULT_PERSONAL_GATEWAY_URL).trim();
    } else if (arg === '--personal-token') opts.personalToken = String(argv[++i] ?? '').trim();
    else if (arg === '--checkpoint') opts.checkpointPath = resolve(argv[++i] ?? '');
    else if (arg === '--calendar-id') opts.calendarId = String(argv[++i] ?? DEFAULT_CALENDAR_ID).trim();
    else if (arg === '--skip-calendar-write') opts.skipCalendarWrite = true;
    else if (arg === '--classifier') opts.classifier = String(argv[++i] ?? 'auto').trim();
    else if (arg === '--now') opts.nowIso = String(argv[++i] ?? '').trim();
    else if (arg === '--candidates-file') opts.candidatesFile = resolve(argv[++i] ?? '');
    else throw new Error(`未知参数: ${arg}`);
  }
  opts.checkpointPath = opts.checkpointPath ?? join(opts.homeDir, 'state', 'schedule-sync-checkpoint.json');
  return opts;
}

function matchCompanyCalendar(candidate, agendaEvents, calendarId) {
  const eligible = agendaEvents.filter(event => event.eventId && event.calendarId && event.status !== 'cancelled' &&
    (calendarId === DEFAULT_CALENDAR_ID || event.calendarId === calendarId));
  const marked = eligible.filter(event => event.description.includes(`去重键：\`${candidate.dedupeKey}\``));
  const matches = marked.length ? marked : eligible.filter(event => findMatchingFeishuEvent(candidate, [event], null));
  const unique = new Map(matches.map(event => [calendarIdentityKey(calendarIdentity(event)), event]));
  if (unique.size > 1 || (unique.size === 1 && matches.some(event =>
    JSON.stringify(event) !== JSON.stringify(unique.values().next().value)))) return {
    issue: { reason: 'ambiguous_calendar_match', candidates: [...unique.keys()].sort().map(key => JSON.parse(key)) },
  };
  return { event: unique.values().next().value };
}

async function recordCompanySchedule(client, candidate, id, existing, matched) {
  if (existing && !matched) return { ref: existing.ref, properties: existing.sourceProperties, revision: existing.revision };
  if (existing && existing.sourceProperties.externalCalendarEventId) {
    return { ref: existing.ref, properties: existing.sourceProperties, revision: existing.revision };
  }
  if (scanSensitiveLeakage([candidate.title, candidate.location, candidate.notes].filter(Boolean).join(' ')).length) {
    throw new Error('公司日程包含未脱敏敏感信息');
  }
  return client.indexSchedule(compact({
    id, name: candidate.title, eventKind: candidate.eventKind, status: existing?.status ?? 'confirmed',
    startAt: candidate.startAt, endAt: candidate.endAt, sourceChannel: candidate.sourceChannel,
    location: candidate.location, agendaSummary: candidate.notes, dataScope: 'company_internal',
    calendarSyncState: existing?.calendarSyncState ?? 'pending', dedupeKey: existing?.dedupeKey ?? candidate.dedupeKey,
    ownerPersonId: existing?.sourceProperties.ownerPersonId || DEFAULT_OWNER_PERSON_ID,
    matchedOrganizationId: candidate.organizationId ?? existing?.sourceProperties.matchedOrganizationId,
    matchedOpportunityId: candidate.opportunityId ?? existing?.sourceProperties.matchedOpportunityId,
    relationshipReview: candidate.relationshipIssues?.length ? JSON.stringify(candidate.relationshipIssues) : undefined,
    sourceSystem: existing?.sourceProperties.sourceSystem ?? candidate.sourceChannel,
    sourceId: existing?.sourceProperties.sourceId ?? candidate.dedupeKey,
    sourceVersion: createHash('sha256').update(JSON.stringify(candidate)).digest('hex'),
    occurredAt: candidate.startAt, confirmationState: 'provisional',
  }));
}

async function applyCompanySchedule(client, recorded, candidate, match, companyContext, opts) {
  const { ref: scheduleEvent, properties, revision } = recorded;
  const identity = match && calendarIdentity(match);
  const calendar = identity && properties.status !== 'completed' && properties.status !== 'cancelled' &&
    (!properties.externalCalendarEventId || !properties.externalCalendarId)
    ? { calendarId: identity.calendarId, eventId: identity.eventId } : undefined;
  const project = candidate.projectId ? { type: 'Project', id: candidate.projectId } : undefined;
  const commitment = candidate.commitmentId ? { type: 'Commitment', id: candidate.commitmentId } : undefined;
  if (calendar || project || commitment) {
    const key = createHash('sha256').update(JSON.stringify([scheduleEvent.id, revision, calendar, project, commitment])).digest('hex');
    await client.applyAction('RecordScheduleObservation', `schedule-observe-${key}`, compact({
      scheduleEvent, expectedRevision: revision, calendar, project, commitment,
    }));
  }
  if (calendar) return {
    calendarAction: properties.calendarSyncState === 'synced' ? 'already_synced' : 'linked_existing_feishu_event',
    externalCalendarEventId: calendar.eventId,
  };
  if (properties.status === 'cancelled' || properties.status === 'completed' || properties.calendarSyncState === 'synced') {
    return { calendarAction: 'already_synced', externalCalendarEventId: properties.externalCalendarEventId ?? null };
  }
  if (properties.externalCalendarEventId) {
    return { calendarAction: 'pending_review', externalCalendarEventId: properties.externalCalendarEventId, issue: { reason: 'calendar_binding_unverified' } };
  }
  if (opts.skipCalendarWrite) return { calendarAction: 'skipped_calendar_write' };

  const dispatchDedupe = `cal-create-${properties.dedupeKey ?? candidate.dedupeKey}`;
  const prior = await client.queryAll('ExternalDispatch', { dedupeKey: dispatchDedupe });
  if (prior.forbidden) throw new Error('无法确认已有日历派发');
  if (prior.items.length > 1) throw new Error('同一去重键存在多个日历派发，待确认');
  if (prior.items.length) {
    const [item] = prior.items;
    if (item.properties.status === 'failed') return {
      calendarAction: 'pending_review', dispatchId: item.ref.id, issue: { reason: 'calendar_dispatch_failed' },
    };
    return { calendarAction: 'calendar_dispatch_exists', dispatchId: item.ref.id };
  }
  const dispatch = await client.applyAction(
    'RequestSelfExternalAction',
    `sched-act-${dispatchDedupe}`,
    compact({
      dedupeKey: dispatchDedupe,
      name: `创建飞书公司日程：${candidate.title}`.slice(0, 120),
      connector: 'feishu_calendar',
      operation: 'calendar_create',
      targetSummary: `${candidate.calendarSummary} (${candidate.startAt} ~ ${candidate.endAt})`.slice(0, 200),
      payloadJson: JSON.stringify({
        calendarId: opts.calendarId,
        summary: candidate.calendarSummary,
        startAt: candidate.startAt,
        endAt: candidate.endAt,
        description: buildCompanyCalendarDescription({ ...candidate, dedupeKey: properties.dedupeKey }, scheduleEvent.id, companyContext),
      }),
      ownerPerson: { type: 'Person', id: properties.ownerPersonId || DEFAULT_OWNER_PERSON_ID },
      dataScope: properties.dataScope ?? 'company_internal',
      organization: candidate.organizationId ? { type: 'Organization', id: candidate.organizationId } : undefined,
      opportunity: candidate.opportunityId ? { type: 'Opportunity', id: candidate.opportunityId } : undefined,
      project,
      scheduleEvent,
      sourceSystem: candidate.sourceChannel,
      sourceId: properties.dedupeKey,
      occurredAt: candidate.startAt,
      confirmationState: 'confirmed',
    }),
  );
  return { calendarAction: 'dispatched_feishu_create_action', dispatchId: dispatch.id };
}

export async function runScheduleSync(opts) {
  opts = { ...opts, calendarId: opts.calendarId ?? DEFAULT_CALENDAR_ID };
  const nowDate = opts.nowIso ? new Date(opts.nowIso) : new Date();
  const startDate = new Date(nowDate.getTime() - opts.hours * 3600_000);
  const lookaheadDays = opts.lookaheadDays ?? DEFAULT_AGENDA_LOOKAHEAD_DAYS;
  const personalHomeDir = opts.personalHomeDir ?? resolve(process.env.MDN_PERSONAL_HOME ?? join(homedir(), '.mdn-personal'));
  const personalGatewayUrl = opts.personalGatewayUrl ?? process.env.PERSONAL_GATEWAY_URL ?? DEFAULT_PERSONAL_GATEWAY_URL;

  const [token, personalToken] = await Promise.all([
    resolveGatewayToken(opts.homeDir, opts.token),
    resolvePersonalGatewayToken(personalHomeDir, opts.personalToken),
  ]);
  const ontologyClient = createOntologyClient(opts.gatewayUrl, token);
  const personalClient = personalToken ? createOntologyClient(personalGatewayUrl, personalToken) : null;

  // 1. Load live company Ontology context + 30-day Feishu Primary Calendar baseline + PersonalLife Ontology context
  const [companyContext, feishuAgendaRes, personalContext] = await Promise.all([
    loadCompanyContext(ontologyClient),
    fetchFeishuAgenda(nowDate, lookaheadDays, opts.calendarId),
    loadPersonalContext(personalClient),
  ]);
  const agendaEvents = [...(feishuAgendaRes.events ?? [])];

  // 2. Collect ALL clean threads from 6 channels (zero positive keyword allowlist — LLM decides!)
  const channelStats = {};
  let rawCandidates = [];

  if (opts.candidatesFile) {
    const loaded = JSON.parse(await readFile(opts.candidatesFile, 'utf8'));
    rawCandidates = Array.isArray(loaded) ? loaded : (loaded.candidates ?? []);
    channelStats.injected = { status: 'ok', total: rawCandidates.length, threads: rawCandidates.length };
  } else {
    const wantsAndroid = opts.channels.includes('sms') || opts.channels.includes('phone_notif');
    const adbDevice = wantsAndroid ? await detectAdbDevice() : null;

    const collectors = {
      wechat: () => collectWeChat(startDate, nowDate),
      feishu_im: () => collectFeishuIm(startDate, nowDate),
      feishu_mail: () => collectFeishuMail(),
      gmail: () => collectGmail(opts.hours),
      sms: () => collectAndroidSms(startDate, adbDevice),
      phone_notif: () => collectAndroidNotifications(adbDevice),
    };

    const settled = await Promise.all(
      opts.channels.map(async ch => [ch, await collectors[ch]()]),
    );
    for (const [ch, result] of settled) {
      channelStats[ch] = {
        status: result.status,
        total: result.total ?? 0,
        threads: (result.items ?? []).length,
        ...(result.keptMessages !== undefined ? { keptMessages: result.keptMessages } : {}),
        ...(result.error ? { error: result.error } : {}),
      };
      rawCandidates.push(...(result.items ?? []));
    }
  }

  // 3. Semantic judgment directly by DeepSeek 4.1 Flash (create / cancel / reschedule × company / personal)
  const llmConfig = resolveLlmConfig(opts.homeDir);
  let classification = { mode: 'none', model: null, events: [], fallbackReason: null };
  if (rawCandidates.length > 0) {
    const useDeepSeek =
      opts.classifier === 'deepseek' ||
      (opts.classifier === 'auto' && Boolean(llmConfig.apiKey));
    if (useDeepSeek) {
      try {
        classification = await classifyCandidatesWithDeepSeek({
          candidates: rawCandidates,
          companyContext,
          feishuAgenda: agendaEvents,
          nowDate,
          llmConfig,
        });
      } catch (err) {
        if (opts.classifier === 'deepseek') throw err;
        classification = {
          ...classifyCandidatesWithRules({ candidates: rawCandidates, companyContext, nowDate }),
          fallbackReason: err instanceof Error ? err.message : String(err),
        };
      }
    } else {
      classification = classifyCandidatesWithRules({ candidates: rawCandidates, companyContext, nowDate });
    }
  }

  // 4. Sanitize & strictly partition create vs cancel/reschedule × company vs personal
  const privateKeys = privateCalendarKeys(agendaEvents, personalContext.existingSchedules);
  const {
    companyEvents,
    personalEvents,
    companyMutations,
    personalMutations,
    ignoredEvents,
  } = sanitizeAndSplitExtractedEvents(classification.events, companyContext, agendaEvents, privateKeys);

  // 5A. 新建或匹配公司日程。来源 Indexing 成功后才允许提交日历 Action。
  const companyResults = [];
  const calendarIndex = buildCalendarIndex(companyContext.existingSchedules, agendaEvents);
  const processedScheduleIds = new Set();
  const byDedupe = new Map();
  for (const row of companyContext.existingSchedules) {
    const rows = byDedupe.get(row.dedupeKey) ?? [];
    rows.push(row);
    byDedupe.set(row.dedupeKey, rows);
  }
  const existingScheduleByCalId = new Map();
  for (const event of agendaEvents) {
    if (!event.calendarId || !event.eventId) continue;
    const identity = calendarIdentity(event);
    existingScheduleByCalId.set(calendarIdentityKey(identity), calendarIndex.resolve(identity, event.description));
  }

  for (const ev of companyEvents) {
    const prior = byDedupe.get(ev.dedupeKey) ?? [];
    const matching = matchCompanyCalendar(ev, agendaEvents, opts.calendarId);
    const { event } = matching;
    const identity = event && calendarIdentity(event);
    const calendar = identity && calendarIndex.resolve(identity, event.description);
    const existing = prior[0] ?? calendar?.row;
    const previousIdentity = existing?.externalCalendarEventId ? calendarIdentity(existing) : null;
    if ([identity, previousIdentity].some(id => id && privateKeys.has(calendarIdentityKey(id)))) {
      ignoredEvents.push({ reason: 'calendar_domain_conflict' });
      continue;
    }
    const bindingConflict = identity && previousIdentity &&
      (previousIdentity.eventId !== identity.eventId || previousIdentity.provider !== identity.provider ||
        (previousIdentity.calendarId && previousIdentity.calendarId !== identity.calendarId));
    const issue = matching.issue ?? calendar?.issue ?? (bindingConflict ? { reason: 'calendar_binding_conflict', ...identity } : undefined) ??
      (prior.length > 1 || (prior[0] && calendar?.row && prior[0].id !== calendar.row.id) || calendarIndex.blocked.has(existing?.id)
        ? { reason: 'ambiguous_schedule_identity', scheduleIds: [...new Set([...prior.map(row => row.id), calendar?.row?.id].filter(Boolean))].sort() }
        : feishuAgendaRes.status !== 'ok' ? { reason: 'calendar_snapshot_unavailable' } : undefined);
    const id = existing?.id ?? (identity ? calendarScheduleId(identity) : `evt-${ev.dedupeKey}`.slice(0, 80));
    for (const item of [...prior, calendar?.row].filter(Boolean)) processedScheduleIds.add(item.id);
    if (issue) {
      companyResults.push({ operation: 'create', scheduleEventId: existing?.id, dedupeKey: ev.dedupeKey, calendarAction: 'pending_review', issue });
      continue;
    }
    const result = {
      operation: 'create', scheduleEventId: id, calendarSummary: ev.calendarSummary, startAt: ev.startAt, endAt: ev.endAt,
      organizationId: ev.organizationId, opportunityId: ev.opportunityId, projectId: ev.projectId, commitmentId: ev.commitmentId,
      dedupeKey: ev.dedupeKey, externalCalendarEventId: identity?.eventId ?? existing?.externalCalendarEventId ?? null,
    };
    if (opts.mode === 'dry-run') {
      companyResults.push({
        ...result,
        action: existing ? 'already_in_ontology' : 'would_record_company_schedule',
        calendarAction: event ? 'already_on_feishu_calendar' : 'would_dispatch_feishu_create_action',
      });
      continue;
    }
    if (companyResults.some(item => item.scheduleEventId === id)) continue;
    const recorded = await recordCompanySchedule(ontologyClient, ev, id, existing, event);
    processedScheduleIds.add(id);
    const applied = await applyCompanySchedule(ontologyClient, recorded, ev, event, companyContext, opts);
    if (identity && applied.externalCalendarEventId === identity.eventId) {
      const updated = await ontologyClient.service('read_object', { object: recorded.ref });
      existingScheduleByCalId.set(calendarIdentityKey(identity), {
        row: { ...updated.properties, ref: updated.ref, revision: updated.revision },
      });
    }
    companyResults.push({
      ...result, action: existing ? 'enriched_existing_company_schedule' : 'recorded_company_schedule', ...applied,
    });
  }

  // 5B. Process COMPANY Mutations (Cancel / Reschedule) via RequestSelfExternalAction
  const companyMutationResults = [];
  for (const mut of companyMutations) {
    const identity = calendarIdentity({ eventId: mut.targetCalendarEventId, calendarId: mut.targetCalendarId });
    const binding = existingScheduleByCalId.get(calendarIdentityKey(identity));
    if (binding?.issue || !identity.calendarId || feishuAgendaRes.status !== 'ok') {
      const issue = binding?.issue ?? { reason: 'calendar_identity_unverified' };
      companyMutationResults.push({ operation: mut.operation, targetCalendarEventId: identity.eventId, calendarAction: 'pending_review', issue });
      continue;
    }
    const linkedRow = binding?.row ?? null;
    if (linkedRow) processedScheduleIds.add(linkedRow.id);
    if (opts.mode === 'dry-run') {
      companyMutationResults.push({
        operation: mut.operation,
        targetCalendarEventId: mut.targetCalendarEventId,
        targetSummary: mut.targetSummary,
        linkedScheduleEventId: linkedRow?.id ?? null,
        newStartAt: mut.startAt,
        newEndAt: mut.endAt,
        reason: mut.reason,
        calendarAction:
          mut.operation === 'cancel'
            ? 'would_dispatch_feishu_delete_action'
            : 'would_dispatch_feishu_update_action',
      });
      continue;
    }

    let ontologyAction = 'no_linked_ontology_record';
    let calendarAction = 'skipped_calendar_write';
    let dispatchId = null;
    const plannedActions = planScheduleMutationActions(mut, linkedRow, {
      calendarId: identity.calendarId || opts.calendarId,
      skipCalendarWrite: opts.skipCalendarWrite,
      nowDate,
    });
    for (const planned of plannedActions) {
      const result = await ontologyClient.applyAction(planned.action, planned.requestId, planned.input);
      if (planned.action === 'UpdateScheduleEventStatus') {
        ontologyAction = 'marked_ontology_cancelled';
      } else if (planned.action === 'RequestScheduleEventReschedule') {
        ontologyAction = 'requested_calendar_reschedule';
        dispatchId = result?.id ?? null;
        calendarAction = 'dispatched_calendar_reschedule';
      } else {
        dispatchId = result?.id ?? null;
        calendarAction = mut.operation === 'cancel' ? 'dispatched_feishu_delete_action' : 'dispatched_feishu_update_action';
      }
    }

    companyMutationResults.push({
      operation: mut.operation,
      targetCalendarEventId: mut.targetCalendarEventId,
      targetSummary: mut.targetSummary,
      linkedScheduleEventId: linkedRow?.id ?? null,
      dispatchId,
      calendarAction,
      ontologyAction,
      newStartAt: mut.startAt,
      newEndAt: mut.endAt,
      reason: mut.reason,
    });
  }

  // 5C. 补登已有待同步日程，复用同一匹配、绑定与派发路径。
  const backlogSynced = [];
  for (const row of companyContext.existingSchedules) {
    if (row.calendarSyncState !== 'pending' || row.status === 'cancelled' || processedScheduleIds.has(row.id)) continue;
    const candidate = {
      dedupeKey: row.dedupeKey, title: row.name, calendarSummary: `[公司] ${row.name}`, eventKind: row.eventKind,
      startAt: normalizeBeijingIso(row.startAt) ?? row.startAt, endAt: normalizeBeijingIso(row.endAt) ?? row.endAt,
      location: row.location, notes: row.agendaSummary, sourceChannel: row.sourceChannel,
      organizationId: row.organizationId, opportunityId: row.opportunityId, projectId: row.projectId, commitmentId: row.commitmentId,
    };
    const matching = matchCompanyCalendar(candidate, agendaEvents, opts.calendarId);
    if ([matching.event, row].some(item => item && privateKeys.has(calendarIdentityKey(calendarIdentity(item))))) {
      ignoredEvents.push({ reason: 'calendar_domain_conflict' });
      continue;
    }
    const matched = matching.event && calendarIndex.resolve(calendarIdentity(matching.event), matching.event.description);
    const issue = matching.issue ?? matched?.issue ??
      (calendarIndex.blocked.has(row.id) || (matched?.row && matched.row.id !== row.id) || byDedupe.get(row.dedupeKey)?.length > 1
        ? { reason: 'ambiguous_schedule_identity', scheduleIds: [row.id, matched?.row?.id].filter(Boolean).sort() }
        : feishuAgendaRes.status !== 'ok' ? { reason: 'calendar_snapshot_unavailable' } : undefined);
    if (issue) {
      backlogSynced.push({ scheduleEventId: row.id, calendarAction: 'pending_review', issue });
      continue;
    }
    const result = opts.mode === 'dry-run'
      ? { calendarAction: matching.event ? 'would_link_existing' : 'would_dispatch_feishu_create_action' }
      : await applyCompanySchedule(ontologyClient, { ref: row.ref, properties: row.sourceProperties, revision: row.revision },
        candidate, matching.event, companyContext, opts);
    backlogSynced.push({ scheduleEventId: row.id, calendarSummary: candidate.calendarSummary, ...result });
  }

  // 6A. Process PERSONAL Creates -> Strictly Independent PersonalLife Ontology (Port 4781, personal_v010)
  //     HARD PRIVACY INVARIANT: ZERO calls to ontologyClient / MDNCompany PostgreSQL!
  if (opts.mode === 'apply' && (personalEvents.length > 0 || personalMutations.length > 0) && !personalClient) {
    throw new Error(
      `存在 ${personalEvents.length + personalMutations.length} 条私人行程/变更，但独立个人本体 PersonalLife (${personalGatewayUrl}) 令牌未就绪（检查 ${join(personalHomeDir, 'tokens.json')}）`,
    );
  }

  if (opts.mode === 'apply' && (personalEvents.length || personalMutations.length) &&
      (!personalContext.available || !ownCalendar(opts.calendarId) ||
       feishuAgendaRes.status !== 'ok' || feishuAgendaRes.partial)) {
    throw new Error('个人日程或本人日历快照不完整，禁止派发');
  }

  const personalResults = [];
  const personalByDedupe = new Map(personalContext.existingSchedules.map(e => [e.dedupeKey, e]));
  const personalOwners = id => personalContext.existingSchedules.filter(e =>
    e.externalCalendarEventId?.trim() === id || e.externalSyncs?.some(sync =>
      sync.connector === 'feishu_calendar' && sync.status === 'dispatched' && sync.externalResourceId?.trim() === id));

  for (const ev of personalEvents) {
    const existingPersonal = personalByDedupe.get(ev.dedupeKey) ?? null;
    const matches = agendaEvents.filter(item => findMatchingFeishuEvent(ev, [item], ev.dedupeKey));
    const matchedCal = matches[0];
    const personalScheduleId = `psched-${ev.dedupeKey}`.slice(0, 80);

    if (opts.mode === 'dry-run') {
      personalResults.push({
        operation: 'create',
        action: existingPersonal ? 'already_in_personal_ontology' : 'would_record_personal_schedule',
        calendarAction: matchedCal
          ? 'already_on_feishu_calendar'
          : 'would_dispatch_personal_feishu_create_action',
        personalScheduleId,
        calendarSummary: ev.calendarSummary,
        startAt: ev.startAt,
        endAt: ev.endAt,
        dedupeKey: ev.dedupeKey,
        isolatedFromMdnCompany: true,
      });
      continue;
    }

    const owners = matchedCal ? personalOwners(matchedCal.eventId) : [];
    if ((existingPersonal && (existingPersonal.accessScope !== 'PRIVATE' ||
          (existingPersonal.calendarProvider && existingPersonal.calendarProvider !== 'feishu_primary') ||
          (existingPersonal.externalCalendarEventId && existingPersonal.externalCalendarEventId !== matchedCal?.eventId))) ||
        (matchedCal && (matches.length !== 1 || owners.length !== 1 || owners[0].id !== existingPersonal?.id ||
          companyContext.existingSchedules.some(e => e.externalCalendarEventId === matchedCal.eventId) ||
          !personalTargetIsExact(matchedCal, opts.calendarId, existingPersonal)))) {
      personalResults.push({ operation: 'create', calendarAction: 'pending_review', isolatedFromMdnCompany: true });
      continue;
    }
    const pschedRef = existingPersonal?.ref ?? await personalClient.applyAction(
      'ScheduleEvent',
      `psched-rec-${ev.dedupeKey}`,
      compact({
        dedupeKey: ev.dedupeKey,
        title: ev.title,
        eventKind: ev.eventKind,
        window: {
          startAt: ev.startAt,
          endAt: ev.endAt,
          timezone: 'Asia/Shanghai',
        },
        locationText: ev.location,
        notes: ev.notes,
        sourceChannel: ev.sourceChannel,
        status: 'confirmed',
        accessScope: 'PRIVATE',
      }),
    );

    const current = await readPersonalEvent(personalClient, pschedRef);
    const currentPersonal = current.properties;
    const calendarEventId = currentPersonal.externalCalendarEventId ?? matchedCal?.eventId ?? null;
    let calendarAction = 'already_synced';
    let dispatchId = null;

    if (currentPersonal.status !== 'confirmed' ||
        (existingPersonal && current.revision !== existingPersonal.revision) ||
        currentPersonal.dedupeKey !== ev.dedupeKey || currentPersonal.title !== ev.title ||
        currentPersonal.window?.startAt !== ev.startAt || currentPersonal.window?.endAt !== ev.endAt ||
        (calendarEventId && (calendarEventId !== matchedCal?.eventId ||
          !personalTargetIsExact(matchedCal, opts.calendarId, currentPersonal))) ||
        (currentPersonal.calendarSyncState === 'synced' && !currentPersonal.externalCalendarEventId)) {
      calendarAction = 'pending_review';
    } else if (currentPersonal.calendarSyncState !== 'synced') {
      if (currentPersonal.calendarSyncState !== 'pending') {
        calendarAction = 'pending_review';
      } else if (calendarEventId) {
        calendarAction = 'linked_existing_feishu_event';
        await personalClient.applyAction(
          'MarkEventExternalSynced',
          `psched-sync-${ev.dedupeKey}-${current.revision}`,
          {
            event: pschedRef,
            expectedRevision: current.revision,
            calendarProvider: 'feishu_primary',
            externalCalendarEventId: calendarEventId,
            calendarSyncState: 'synced',
          },
        );
      } else if (!opts.skipCalendarWrite) {
        const dispatchDedupe = `pcal-create-${ev.dedupeKey}`;
        const dispatchRef = await personalClient.applyAction(
          'RequestSelfSync',
          `psched-act-${dispatchDedupe}`,
          compact({
            syncRecordId: dispatchDedupe,
            title: `创建飞书私人日程：${ev.title}`.slice(0, 120),
            connector: 'feishu_calendar',
            operation: 'calendar_create',
            targetSummary: `${ev.calendarSummary} (${ev.startAt} ~ ${ev.endAt})`.slice(0, 200),
            payloadJson: JSON.stringify(buildPersonalCalendarPayload(current, 'calendar_create', opts.calendarId)),
            accessScope: 'PRIVATE',
            event: pschedRef,
          }),
        );
        dispatchId = dispatchRef.id;
        calendarAction = 'dispatched_personal_feishu_create_action';
      } else {
        calendarAction = 'skipped_calendar_write';
      }
    }

    personalResults.push({
      operation: 'create',
      action: existingPersonal ? 'reused_personal_schedule' : 'recorded_personal_schedule',
      calendarAction,
      personalScheduleId: pschedRef.id,
      dispatchId,
      calendarSummary: ev.calendarSummary,
      externalCalendarEventId: calendarEventId,
      startAt: ev.startAt,
      endAt: ev.endAt,
      dedupeKey: ev.dedupeKey,
      isolatedFromMdnCompany: true,
    });
  }

  // 6B. Process PERSONAL Mutations (Cancel / Reschedule) via PersonalLife Actions ONLY!
  //     HARD PRIVACY INVARIANT: ZERO calls to MDNCompany PostgreSQL!
  const personalMutationResults = [];
  for (const mut of personalMutations) {
    const owners = personalOwners(mut.targetCalendarEventId);
    const linkedPersonal = owners[0];
    const targets = agendaEvents.filter(e => e.eventId === mut.targetCalendarEventId);
    const target = targets[0];
    const pending = { operation: mut.operation, targetCalendarEventId: mut.targetCalendarEventId,
      calendarAction: 'pending_review', isolatedFromMdnCompany: true };
    // 分类只表明意图，不能赋予归属。失联时不按标题或时间创造一条新绑定。
    if (targets.length !== 1 || owners.length !== 1 ||
        personalMutations.some(other => other !== mut && other.targetCalendarEventId === target.eventId) ||
        companyContext.existingSchedules.some(e => e.externalCalendarEventId === target.eventId) ||
        !personalTargetIsExact(target, opts.calendarId, linkedPersonal) ||
        linkedPersonal.calendarProvider !== 'feishu_primary' || linkedPersonal.calendarSyncState !== 'synced' ||
        linkedPersonal.externalCalendarEventId !== target.eventId) {
      personalMutationResults.push(pending);
      continue;
    }
    const pschedRef = linkedPersonal.ref;
    const before = await readPersonalEvent(personalClient, pschedRef);
    const original = before.properties;
    if (before.revision !== linkedPersonal.revision || original.calendarSyncState !== 'synced' ||
        original.calendarProvider !== 'feishu_primary' || original.externalCalendarEventId !== target.eventId ||
        !personalTargetIsExact(target, opts.calendarId, original)) {
      personalMutationResults.push(pending);
      continue;
    }
    if (mut.operation === 'reschedule' && Date.parse(mut.startAt) === Date.parse(original.window.startAt) &&
        Date.parse(mut.endAt) === Date.parse(original.window.endAt) &&
        (mut.location == null || mut.location === original.locationText)) {
      personalMutationResults.push({ ...pending, calendarAction: 'already_synced', linkedPersonalScheduleId: pschedRef.id });
      continue;
    }
    if (opts.mode === 'dry-run') {
      personalMutationResults.push({
        operation: mut.operation,
        targetCalendarEventId: mut.targetCalendarEventId,
        targetSummary: mut.targetSummary,
        linkedPersonalScheduleId: linkedPersonal?.id ?? null,
        targetStartAt: mut.targetStartAt,
        newStartAt: mut.startAt,
        newEndAt: mut.endAt,
        reason: mut.reason,
        calendarAction:
          mut.operation === 'cancel'
            ? 'would_dispatch_personal_feishu_delete_action'
            : 'would_dispatch_personal_feishu_update_action',
        isolatedFromMdnCompany: true,
      });
      continue;
    }

    let personalOntologyAction;
    if (mut.operation === 'cancel') {
      await personalClient.applyAction(
        'CancelEvent',
        `psched-cancel-${linkedPersonal.id}-${linkedPersonal.revision}`,
        {
          event: linkedPersonal.ref,
          expectedRevision: linkedPersonal.revision,
          reason: desensitizeIntakeText(mut.reason ?? '外部对话确认取消', 600),
        },
      );
      personalOntologyAction = 'marked_personal_ontology_cancelled';
    } else {
      await personalClient.applyAction(
        'RescheduleEvent',
        `psched-resched-${linkedPersonal.id}-${linkedPersonal.revision}-${mut.startAt}`,
        compact({
          event: linkedPersonal.ref,
          expectedRevision: linkedPersonal.revision,
          window: {
            startAt: mut.startAt,
            endAt: mut.endAt,
            timezone: 'Asia/Shanghai',
          },
          locationText: mut.location ?? linkedPersonal.location ?? undefined,
          reason: desensitizeIntakeText(mut.reason ?? '外部对话确认改期', 600),
        }),
      );
      personalOntologyAction = 'updated_personal_ontology_schedule';
    }

    let calendarAction = 'skipped_calendar_write';
    let dispatchId = null;
    if (!opts.skipCalendarWrite) {
      const current = await readPersonalEvent(personalClient, pschedRef);
      const isCancel = mut.operation === 'cancel';
      if (current.revision <= linkedPersonal.revision ||
          Date.parse(current.properties.window?.startAt) !== Date.parse(isCancel ? mut.targetStartAt : mut.startAt) ||
          Date.parse(current.properties.window?.endAt) !== Date.parse(isCancel ? mut.targetEndAt : mut.endAt)) {
        throw new Error('个人日程变更尚未落账或已被覆盖');
      }
      const operation = isCancel ? 'calendar_delete' : 'calendar_update';
      const payload = buildPersonalCalendarPayload(current, operation, target.calendarId, target.eventId, before, target);
      const mutHash = sha256Hex(JSON.stringify([operation, payload._personalPlan])).slice(0, 20);
      const dispatchDedupe = isCancel ? `pcal-del-${mutHash}` : `pcal-upd-${mutHash}`;
      const dispatchRef = await personalClient.applyAction(
        'RequestSelfSync',
        `psched-mut-${dispatchDedupe}`,
        compact({
          syncRecordId: dispatchDedupe,
          title: `${isCancel ? '取消' : '改期'}飞书私人日程：${mut.title}`.slice(0, 120),
          connector: 'feishu_calendar',
          operation,
          targetSummary: `${mut.targetSummary} (${mut.targetCalendarEventId})`.slice(0, 200),
          payloadJson: JSON.stringify(payload),
          accessScope: 'PRIVATE',
          event: pschedRef,
        }),
      );
      dispatchId = dispatchRef.id;
      calendarAction = isCancel
        ? 'dispatched_personal_feishu_delete_action'
        : 'dispatched_personal_feishu_update_action';
    }

    personalMutationResults.push({
      operation: mut.operation,
      targetCalendarEventId: mut.targetCalendarEventId,
      targetSummary: mut.targetSummary,
      linkedPersonalScheduleId: pschedRef?.id ?? null,
      dispatchId,
      calendarAction,
      personalOntologyAction,
      newStartAt: mut.startAt,
      newEndAt: mut.endAt,
      reason: mut.reason,
      isolatedFromMdnCompany: true,
    });
  }

  const summary = {
    status: 'ok',
    mode: opts.mode,
    executionArchitecture: 'dual_ontology_action_and_transactional_effects',
    window: {
      startAt: formatBeijingIso(startDate),
      endAt: formatBeijingIso(nowDate),
      hours: opts.hours,
      agendaLookaheadDays: lookaheadDays,
    },
    channels: channelStats,
    feishuAgendaBaselineCount: feishuAgendaRes.events?.length ?? 0,
    conversationsCollected: rawCandidates.length,
    classifier: {
      mode: classification.mode,
      model: classification.model,
      ...(classification.fallbackReason ? { fallbackReason: classification.fallbackReason } : {}),
    },
    company: {
      ontology: 'MDNCompany',
      gatewayUrl: opts.gatewayUrl,
      count: companyResults.length,
      mutationsCount: companyMutationResults.length,
      backlogSyncedCount: backlogSynced.length,
      items: companyResults,
      mutations: companyMutationResults,
      backlogSynced,
    },
    personal: {
      ontology: 'PersonalLife',
      gatewayUrl: personalGatewayUrl,
      available: personalContext.available,
      count: personalResults.length,
      mutationsCount: personalMutationResults.length,
      neverEnteredMdnCompanyOntology: true,
      items: personalResults,
      mutations: personalMutationResults,
    },
    ignoredCount: ignoredEvents.length,
  };

  if (opts.mode === 'apply') {
    await atomicWritePrivateJson(opts.checkpointPath, {
      lastRunAt: formatBeijingIso(nowDate),
      executionArchitecture: 'dual_ontology_action_and_transactional_effects',
      channels: channelStats,
      companyCount: companyResults.length,
      companyMutationsCount: companyMutationResults.length,
      personalCount: personalResults.length,
      personalMutationsCount: personalMutationResults.length,
      ignoredCount: ignoredEvents.length,
      classifierMode: classification.mode,
    });
  }

  return summary;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  runScheduleSync(opts)
    .then(result => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch(err => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      process.exit(1);
    });
}
