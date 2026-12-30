#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import timers from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  DEFAULT_OWNER_PERSON_ID,
  assertNoSensitiveLeakage,
  sanitizeText,
  scanSensitiveLeakage,
} from './pii-sanitizer.mjs';
import { recognizePrivateImages, routePersonalFacts, deliverPersonalFacts, makeProductionPersonalClient, removePrivateScheduleFragments } from './personal-intake-action.mjs';
import { readFreshUnifiedChannelSnapshot, withChannelBusLock, withoutWechatPreviews, writeUnifiedChannelSnapshot } from './unified-channel-bus.mjs';
import {
  computeWechatContentHash,
  createWechatFtsFallback,
  discoverWechatFtsStorage,
  querySqliteReadOnly,
  extractUnknownShardsFromStderr,
  extractMessageUnixTs,
  extractWechatMessageStableId,
  getLatestMessageUnixTs,
  isSessionStaleAfterMerge,
  loadWechatOfficialAccountUsernames,
  mergeWechatHistoryWithFts,
  shouldTriggerWechatFtsFallback,
  toUnixSeconds,
} from './wechat-fts-fallback.mjs';
import { loadArchiveSuppression } from './comm-archive-suppression.mjs';
import { organizationNames } from './organization-names.mjs';

const execFileAsync = promisify(execFile);

export const VALID_CHANNELS = ['wechat', 'feishu_im', 'feishu_mail', 'gmail'];

export function buildUnifiedChannelStatus(selectedChannels, channelErrors = {}) {
  const selected = new Set(
    Array.isArray(selectedChannels) || selectedChannels instanceof Set ? selectedChannels : [],
  );
  const errors = channelErrors && typeof channelErrors === 'object' ? channelErrors : {};
  const status = {};
  for (const ch of VALID_CHANNELS) {
    if (!selected.has(ch)) {
      status[ch] = 'skipped';
    } else if (errors[ch]) {
      status[ch] = 'error';
    } else {
      status[ch] = 'ok';
    }
  }
  return status;
}
export const VALID_RELATIONSHIP_CLASSES = new Set([
  'existing_client',
  'lead',
  'vendor_partner',
  'delivery_issue',
  'ads',
  'personal',
  'service',
  'internal',
  'ambiguous',
  'unknown',
]);
export const VALID_CLASSIFIER_MODES = new Set([
  'deterministic_rule',
  'override_rule',
  'jev_structured',
  'manual',
]);
export const NON_BUSINESS_CLASSES = new Set(['ads', 'personal', 'service', 'internal']);
export const TERMINAL_OPP_STAGES = new Set(['won', 'lost']);
export const ONTOLOGY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:4780';
export const DEFAULT_WINDOW_HOURS = 48;
export const DEFAULT_OVERRIDES_PATH = join(homedir(), '.hermes', 'state', 'crm-triage-overrides.json');
export const DEFAULT_KNOWN_CONTACTS_PATH = join(homedir(), '.hermes', 'state', 'crm-known-contacts.json');
export const DEFAULT_GWS_BRIDGE_PATH = join(
  homedir(),
  '.hermes',
  'skills',
  'productivity',
  'google-workspace',
  'scripts',
  'gws_bridge.py',
);
export const DEFAULT_HERMES_ENV_PATH = join(homedir(), '.hermes', '.env');
export const JEV_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';

const FEISHU_SELF_OPEN_ID = process.env.MDN_SELF_FEISHU_USER_ID || '';
const FEISHU_HERMES_DM_CHAT_ID = process.env.MDN_FEISHU_HERMES_DM_CHAT_ID || '';
// The daemon adapter accepts at most 100 scoped search results per chat.
const WECHAT_TOP_N_MSG = 100;
const WECHAT_WINDOW_LIMIT = 2000;
const WECHAT_SESSION_LIMIT = 800;
const FEISHU_TOP_N_MSG = 8;
const GMAIL_FETCH_CONCURRENCY = 2;
const GMAIL_METADATA_HEADERS = [
  'From',
  'To',
  'Cc',
  'Subject',
  'Auto-Submitted',
  'List-Id',
  'List-Unsubscribe',
  'Precedence',
];
const MAX_FEISHU_PAGES = 100;
const MAX_MAIL_PAGES = 50;
const MAX_QUERY_PAGES = 100;

const WECHAT_SYSTEM_NAMES = [
  '服务通知',
  'notifymessage',
  '订阅号',
  '服务号',
  '微信团队',
  '文件传输助手',
  '微信支付',
  '腾讯新闻',
  '折叠',
  '微信运动',
  '朋友推荐消息',
  '新的朋友',
  '群聊助手',
  '腾讯客服',
  '微信收款助手',
  '微信安全中心',
  '折叠的群聊',
  '折叠置顶聊天',
];

export const WECHAT_SYSTEM_USERNAMES = Object.freeze(
  new Set([
    'weixin',
    'filehelper',
    'notifymessage',
    'fmessage',
    'newsapp',
    'mphelper',
    'qqmail',
    'tmessage',
    'qmessage',
    'medianote',
    'floatbottle',
    'shakeapp',
    'lbsapp',
    'voipapp',
    'voicevoipapp',
    'officialaccounts',
    'notification_messages',
    'weixinguanhaozhushou',
    'weixinteam',
    'wxpay',
    'brandsessionholder',
    'brandservicesessionholder',
    'chatroom_session_box',
    'talkroom',
    'qcontact',
    'weibo',
    'qqsync',
    'masssendapp',
    'readerapp',
    'blogapp',
    'feedsapp',
    'facebookapp',
    'linkedinplugin',
    'voiceinputapp',
    'exmail_tool',
    'miniapp',
  ]),
);

export const WECHAT_SYSTEM_USERNAME_PREFIXES = Object.freeze([
  'gh_',
  'brand',
  '@placeholder',
  'appbrand',
]);

const WECHAT_NON_CONVERSATION_CHAT_TYPES = new Set([
  'official_account',
  'folded',
  'system',
  'service_account',
  'brand',
]);

export function isWechatSystemOrServiceAccount(sessionOrConv, { officialAccountUsernames = null } = {}) {
  if (!sessionOrConv || typeof sessionOrConv !== 'object') return false;
  const chatType = String(sessionOrConv.chat_type ?? '').trim().toLowerCase();
  if (WECHAT_NON_CONVERSATION_CHAT_TYPES.has(chatType)) return true;

  const candidateUsernames = [];
  if (sessionOrConv.username) candidateUsernames.push(String(sessionOrConv.username));
  if (sessionOrConv.rawSourceRef) candidateUsernames.push(String(sessionOrConv.rawSourceRef));
  if (typeof sessionOrConv.rawKey === 'string' && sessionOrConv.rawKey.startsWith('wx:')) {
    candidateUsernames.push(sessionOrConv.rawKey.slice(3));
  }
  if (Array.isArray(sessionOrConv.peerIds)) {
    for (const pid of sessionOrConv.peerIds) {
      if (pid) candidateUsernames.push(String(pid));
    }
  }

  for (const rawUser of candidateUsernames) {
    const trimmed = rawUser.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (WECHAT_SYSTEM_USERNAMES.has(lower)) return true;
    if (WECHAT_SYSTEM_USERNAME_PREFIXES.some(prefix => lower.startsWith(prefix))) return true;
    if (officialAccountUsernames instanceof Set && officialAccountUsernames.has(trimmed)) return true;
  }

  const displayNames = [sessionOrConv.chat, sessionOrConv.peerName]
    .map(v => String(v ?? '').trim())
    .filter(Boolean);
  for (const name of displayNames) {
    if (WECHAT_SYSTEM_NAMES.some(sys => name.includes(sys))) return true;
  }

  return false;
}

const INTERNAL_COLLEAGUE_EXACT_NAMES = new Set(['qi', 'qy', 'sheng']);
const EXCLUDED_CONTACT_NAMES = new Set(['魏蕙玲']);

const PUBLIC_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'qq.com',
  'foxmail.com',
  '163.com',
  '126.com',
  'yeah.net',
  'sina.com',
  'sina.cn',
  'sohu.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'yahoo.com',
  'proton.me',
  'protonmail.com',
  'feishu.cn',
  'larksuite.com',
  'mandonothing.com',
]);

const BULK_SENDER_RE =
  /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|postmaster|notifications?|newsletter|bounce|billing|receipts?|alerts?|automated|system|daemon|support[-_.]?bot)(?:[+._-]|@)/i;

const BULK_DOMAIN_RE =
  /(?:^|\.)(?:cursor\.com|cursor\.sh|alipay\.com|aliyun\.com|alibabacloud\.com|stripe\.com|github\.com|gitlab\.com|vercel\.com|cloudflare\.com|amazonaws\.com|accounts\.google\.com|mailchimp\.com|sendgrid\.net|hubspotmail\.com|substack\.com|feishu\.cn|larksuite\.com|apple\.com|tencent\.com)$/i;

const BULK_SUBJECT_RE =
  /newsletter|webinar|delivery status notification|automatic reply|out of office|undeliverable|unsubscribe|verify your|verification code|security alert|billing statement|payment receipt|invoice available|未送达|退信|自动回复|验证码|登录验证码|首次登录|Passkey|链接\s*\d+\s*分钟内有效|安全提醒|登录提醒|账单通知|扣费通知|消费提醒|续费提醒|云监控告警|到期提醒|订阅确认/i;

const AUTH_VERIFICATION_NOISE_RE =
  /(?:首次登录|Passkey|链接\s*\d+\s*分钟内有效|验证码|登录验证码|一次性密码|one-time\s*(?:password|code)|verification\s*(?:code|link)|magic\s*link|sign-?in\s*link|安全登录确认)/i;

const BROADCAST_NEWS_DIGEST_RE =
  /(?:【(?:AI\s*行业速览|行业速览|每日早报|AI\s*早报|AI\s*日报|科技早报|行业日报|每日资讯|每周精选)】|今日\s*AI\s*资讯)/i;

const THIRD_PARTY_DEV_QA_GROUP_RE =
  /(?:飞书开发者互助交流群|开放平台[^\n]{0,12}交流群|开发者互助[^\n]{0,8}群|@开放平台智能助手|SDK\s*交流群)/i;

const SHORT_ACK_ONLY_RE =
  /^(?:好的|好呀|好哒|好滴|好嘞|好|可以|可以可以|可以的|收到|收到啦|知道了|明白|了解了|没问题|行|行的|行吧|嗯|嗯嗯|哦|哦哦|哈哈|哈哈哈|谢谢|多谢|感谢|辛苦了|ok|okay|got\s*it|thanks|thx|sure|yep|yes|no|nah|cool|nice|great|roger|noted)+$/iu;

const AUTO_ACK_RE = /we (?:have )?received your (?:email|request)|您的邮件已收到|系统自动回复/i;

const MAIL_QUOTE_RE =
  /^(?:\s*>.*|\s*On .+wrote:\s*|\s*From:\s.+|\s*发件人[：:].+|\s*-{2,}.*(?:Original Message|原始邮件).*|\s*_{5,}\s*)$/im;

const SUPPLIER_ANNOUNCEMENT_RE =
  /限流|维护公告|服务通知|停机维护|系统升级公告|接口升级|API\s*变更|版本下线|费率调整|配额调整|平台公告|服务变更通知|rate\s*limit\s*(?:notice|policy)|maintenance\s*(?:window|notice)|service\s*(?:announcement|notice|disruption)|deprecation\s*notice/i;

const DELIVERY_FAULT_RE =
  /故障|报错|不可用|崩溃|线上异常|生产异常|生产故障|服务中断|接口超时|无法访问|无法登录|500\s*错误|502|503|504|outage|incident|production\s*(?:bug|issue|down)|critical\s*error|service\s*down/i;

const SALES_INTENT_RE =
  /报价|SOW|试点|方案|联调|需求|演示|合同|推进|立项|预算|排期|签约|续约|二期|Phase\s*\d|POC|评估|报价单|合作方案|商务推进|AI\s*转型|Agent|Ontology|工作坊|workshop|proposal|quote|pricing|pilot|contract|statement\s*of\s*work|follow[- ]?up|next\s*step|下一步|约时间|约见|拉会|当面沟通|元旦后|公司介绍|产品介绍|能力介绍|案例介绍|企业介绍|业务介绍|介绍材料|介绍文档|公司\s*Profile|一页简历|创始人介绍|企业微信|企微|再出一份|项目进展|推广|估值|出让|pitch\s*deck|\bBP\b|\bPPT\b|\bdeck\b|company\s*intro|capability\s*sheet|ManDoNothing|Operation\s*Front|商业计划书/i;

const AD_PITCH_RE =
  /卖酒|卖茶|代开发票|低价贷款|微商|限时优惠|免费领取|刷单|招商加盟|群发推广|促销活动|优惠券|promotional\s*offer|limited[- ]time\s*discount|cold\s*outreach/i;

const PERSONAL_CASUAL_RE =
  /周末吃饭|约饭|聚餐|生日快乐|旅游攻略|打球|电影票|快递到了|外卖|剪头发|理发|物业费/i;

const VENDOR_PURCHASE_RE =
  /我方采购|采购单|供应商报价|发票已开|请安排付款|报销单|渠道分成结算/i;

const NON_LIFESTYLE_COMMUNITY_GROUP_TITLE_RE =
  /交流群|互助群|(?:创作者|项目管理|开发者|技术|用户|产品|开源|行业)社区|实践交流|开发者.*群|技术交流|插件.*群|用户群|粉丝群|客服|孵化器|API\s*[|｜]|直连\s*[|｜]\s*API|中转/i;

const HARD_PUBLIC_COMMUNITY_GROUP_TITLE_RE =
  /(?:创作者社区|项目管理社区|开发者互助交流群|开发者交流群|技术交流群|实践交流群|用户交流群|粉丝群|行业交流群)/i;

const LIFESTYLE_GROUP_TITLE_RE =
  /泰拳|Muay\s*Thai|露营|滑雪|陆冲|野餐|美食|门店群|福利群|团购|家人群|家庭群|一家人|家族群|亲戚群|老家群|爸妈群|羽毛球|篮球群?|足球群?|网球群?|高尔夫|跑步群?|跑团|骑行群?|徒步群?|登山群?|潜水群?|冲浪群?|健身群?|瑜伽群?|约饭|干饭|聚餐群?|吃喝玩乐|剧本杀|麻将群?|桌游群?|宠物群?|猫奴|遛狗|同学群|校友群|老乡群|业主群|物业群|小区群|邻居群|家长群|班群|宝妈群|拼车群|拼单群|代购群|二手闲置/i;

const FAMILY_OR_LEISURE_GROUP_TITLE_RE = LIFESTYLE_GROUP_TITLE_RE;

const WORK_OR_CLIENT_GROUP_OVERRIDE_RE = /(?:对接群|交付群|项目群|商务群|客户群|试点群|合作群|实施群|\bFDE\b|project)/iu;

const DIRECT_FAMILY_PEER_RE =
  /^(?:爸(?: Father)?|爸爸|老爸|父親|父亲|媽(?: Mother)?|妈妈|老妈|老媽|母親|母亲|老婆|老公|媳妇|媳婦|爷爷|爺爺|奶奶|外公|外婆|姥姥|姥爷|姥爺)$/iu;

const STRONG_WECHAT_GROUP_SALES_RE =
  /报价单?|(?<![A-Za-z])SOW(?![A-Za-z])|合同|立项|采购|签约|商务合作|试点方案|statement\s*of\s*work/i;

const CORP_SUFFIX_RE =
  /(?:信息技术|科技发展|网络科技|智能科技|国际物流|物流|科技|信息|集团|股份|控股)?有限公司$|\b(?:international|technology|technologies|holdings?|group|limited|ltd|inc|corp|corporation|llc|co)\b\.?/gi;

const CORP_SHORT_SUFFIX_RE = /(?:国际物流|信息技术|智能科技|网络科技|科技发展|物流|科技|集团|控股)$/;

const TOPIC_BUCKETS = [
  { key: 'pilot-sow', re: /SOW|试点|pilot|POC|Phase\s*\d|二期/i, nextAction: '跟进试点范围与 SOW 方案确认' },
  { key: 'pricing-quote', re: /报价|pricing|quote|预算|合同|签约|续约/i, nextAction: '跟进报价单与合同条款确认' },
  { key: 'solution-demo', re: /方案|演示|demo|工作坊|workshop|proposal|需求|评估/i, nextAction: '跟进方案评审与演示排期' },
  { key: 'integration', re: /联调|对接|接入|部署|排期|立项/i, nextAction: '跟进技术联调与推进排期' },
  { key: 'delivery-issue', re: DELIVERY_FAULT_RE, nextAction: null },
  { key: 'followup', re: /推进|下一步|next\s*step|follow[- ]?up|约时间|拉会/i, nextAction: '跟进客户最新反馈并确认下一步推进节点' },
];

// ---------------------------------------------------------------------------
// Utility & Hashing Helpers
// ---------------------------------------------------------------------------

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function compareStrings(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function compareIsoTimestampsAsc(tsA, tsB) {
  const sa = String(tsA ?? '').trim();
  const sb = String(tsB ?? '').trim();
  const msA = sa ? Date.parse(sa) : NaN;
  const msB = sb ? Date.parse(sb) : NaN;
  const validA = Number.isFinite(msA);
  const validB = Number.isFinite(msB);
  if (validA && validB) {
    return msA - msB;
  }
  if (!validA && validB) return -1;
  if (validA && !validB) return 1;
  return compareStrings(sa, sb);
}

function extractRawContentComparable(rawContent) {
  if (typeof rawContent === 'string') return rawContent;
  if (rawContent && typeof rawContent === 'object') return stableJson(rawContent);
  return String(rawContent ?? '');
}

function extractMessageId(m) {
  const primary = typeof m?.id === 'string' || typeof m?.id === 'number' ? String(m.id).trim() : '';
  if (primary) return primary;
  const msgId =
    typeof m?.message_id === 'string' || typeof m?.message_id === 'number'
      ? String(m.message_id).trim()
      : '';
  if (msgId) return msgId;
  const srvId =
    typeof m?.server_id === 'string' || typeof m?.server_id === 'number'
      ? String(m.server_id).trim()
      : '';
  if (srvId && srvId !== '0') return `wx-srv:${srvId}`;
  return '';
}

export function sortConversationMessages(messages, fallbackIso = '') {
  const rawList = Array.isArray(messages) ? messages : [];
  const decorated = rawList
    .filter(m => m && typeof m === 'object')
    .map(m => {
      const occurredAt = fallbackIso
        ? normalizeIsoTimestamp(m.occurredAt, fallbackIso)
        : String(m.occurredAt ?? '');
      const id = extractMessageId(m);
      const text = String(m.text ?? '');
      return { msg: m, occurredAt, id, text };
    });
  decorated.sort(
    (a, b) =>
      compareIsoTimestampsAsc(a.occurredAt, b.occurredAt) ||
      compareStrings(a.id, b.id) ||
      compareStrings(a.text, b.text),
  );
  const seenIds = new Map();
  const deduped = [];
  for (const entry of decorated) {
    if (entry.id) {
      const isTimestampFallbackId = /^\d{10,13}$/.test(entry.id);
      if (isTimestampFallbackId) {
        const compositeKey = `${entry.id}\0${entry.occurredAt}\0${entry.text}`;
        if (seenIds.has(compositeKey)) continue;
        seenIds.set(compositeKey, true);
      } else {
        if (seenIds.has(entry.id)) continue;
        seenIds.set(entry.id, true);
      }
    }
    deduped.push(entry.msg);
  }
  return deduped;
}

export function computeStableLatestRef(conv) {
  const sortedMsgs = sortConversationMessages(conv?.messages);
  const latestMsg = sortedMsgs[sortedMsgs.length - 1];
  const rawId = extractMessageId(latestMsg);
  if (rawId && rawId !== 'msg' && rawId !== 'summary') {
    return rawId;
  }
  return (
    'fallback|' +
    sha256Hex(
      stableJson({
        occurredAt: String(latestMsg?.occurredAt ?? conv?.occurredAt ?? ''),
        direction: String(latestMsg?.direction ?? conv?.direction ?? ''),
        text: String(latestMsg?.text ?? conv?.subject ?? ''),
      }),
    ).slice(0, 16)
  );
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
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

function safeHashHex(seed, length = 16, prefix = '') {
  let salt = 0;
  for (;;) {
    const raw = salt === 0 ? seed : `${seed}#s${salt}`;
    const hex = sha256Hex(raw).slice(0, length);
    const candidate = `${prefix}${hex}`;
    if (scanSensitiveLeakage(candidate).length === 0) {
      return candidate;
    }
    salt += 1;
  }
}

export function makePeerFingerprint(channel, identity) {
  const normalized = `${channel}|${String(identity || 'unknown').trim().toLowerCase()}`;
  return safeHashHex(normalized, 16, 'peer-');
}

export function makeSafeSourceId(channel, rawThreadRef, latestRef) {
  const chPrefix = String(channel || 'comm').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const partA = safeHashHex(`${channel}|thread|${rawThreadRef || 'default'}`, 12);
  const partB = safeHashHex(`${channel}|msg|${latestRef || rawThreadRef || 'default'}`, 12);
  const candidate = `${chPrefix}-${partA}-${partB}`;
  if (scanSensitiveLeakage(candidate).length === 0) return candidate;
  return safeHashHex(`${channel}|${rawThreadRef}|${latestRef}|safe`, 24, `${chPrefix}-`);
}

export function makeSafeKey(parts, fallbackPrefix = 'intake') {
  const tokens = parts
    .map(p =>
      String(p ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[-._]+|[-._]+$/g, ''),
    )
    .filter(Boolean);
  const base = tokens.join('-').replace(/-{2,}/g, '-');
  const suffix = safeHashHex(parts.map(String).join('|'), 10);
  let candidate = base ? `${base.slice(0, 66)}-${suffix}` : `${fallbackPrefix}-${suffix}`;
  candidate = candidate.replace(/^[^A-Za-z0-9]+/, '');
  if (!candidate || !/^[A-Za-z0-9]/.test(candidate)) {
    candidate = `${fallbackPrefix}-${suffix}`;
  }
  candidate = candidate.slice(0, 80);
  if (!ONTOLOGY_KEY_RE.test(candidate) || scanSensitiveLeakage(candidate).length > 0) {
    return safeHashHex(parts.map(String).join('|'), 16, `${fallbackPrefix}-`);
  }
  return candidate;
}

const INTERMEDIARY_ROLE_RE =
  /中间人|介绍人|中介|居间|引荐|渠道伙伴|渠道介绍|broker|introducer|intermediary/i;

const HIGH_SIGNAL_SUMMARY_CUE_RE =
  /一页简历|创始人|产品介绍|公司介绍|能力介绍|资料|企业微信|企微|\bBP\b|估值|出让|报价|方案|试点|\bSOW\b|合同|约.*时间|当面沟通|碰面|下周|PPT/i;

export function isIntermediaryPerson(person) {
  const props = person?.properties ?? person ?? {};
  return INTERMEDIARY_ROLE_RE.test(`${props.roleTitle ?? ''} ${props.notes ?? ''}`);
}

export function isAutoBindableOrg(org) {
  if (!org) return false;
  const props = org.properties ?? org;
  if (props.orgRole === 'internal') return false;
  if (props.customerStatus === 'churned') return false;
  return true;
}

export function buildConversationSummarySeed(sortedMsgs, subject, { maxMessages = 6 } = {}) {
  const texts = (Array.isArray(sortedMsgs) ? sortedMsgs : [])
    .map(m => String(m?.text ?? '').trim())
    .filter(Boolean);
  if (texts.length === 0) return subject;
  const deduped = [];
  for (const t of texts) {
    if (deduped.length === 0 || deduped[deduped.length - 1] !== t) {
      deduped.push(t);
    }
  }
  if (deduped.length <= maxMessages) return deduped.join('；');
  const tailStart = deduped.length - maxMessages;
  const earlierHighSignal = deduped
    .slice(0, tailStart)
    .filter(t => HIGH_SIGNAL_SUMMARY_CUE_RE.test(t))
    .slice(-2);
  return [...earlierHighSignal, ...deduped.slice(tailStart)].join('；');
}

export function buildIngestRequestId(channel, sourceId, projectKey) {
  const digest = createHash('sha256')
    .update(JSON.stringify([channel, sourceId, projectKey]))
    .digest('hex');
  return `comm-intake-${digest}`;
}

export function normalizeIsoTimestamp(raw, fallbackIso = new Date().toISOString()) {
  if (raw === undefined || raw === null || raw === '') return fallbackIso;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e11 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? fallbackIso : d.toISOString();
  }
  const str = String(raw).trim();
  if (!str) return fallbackIso;
  if (/^\d{10,13}$/.test(str)) {
    const num = Number(str);
    const ms = num > 1e11 ? num : num * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? fallbackIso : d.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(str)) {
    return str;
  }
  const parsed = Date.parse(str);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString();
  }
  return fallbackIso;
}

function formatOffsetIso(date, offsetMinutes = 480) {
  const shifted = new Date(date.getTime() + offsetMinutes * 60_000);
  const pad = n => String(n).padStart(2, '0');
  const y = shifted.getUTCFullYear();
  const m = pad(shifted.getUTCMonth() + 1);
  const d = pad(shifted.getUTCDate());
  const hh = pad(shifted.getUTCHours());
  const mm = pad(shifted.getUTCMinutes());
  const ss = pad(shifted.getUTCSeconds());
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

// ---------------------------------------------------------------------------
// Strict Layer 4 PII Desensitization & Invariant Guard
// ---------------------------------------------------------------------------

export function normalizeRichMessageTags(value) {
  if (value === undefined || value === null) return '';
  return String(value)
    .replace(/<file\b[^>]*\bname=["']([^"']+)["'][^>]*\/?>/gi, ' [文件: $1] ')
    .replace(/<file\b[^>]*\/?>/gi, ' [文件] ')
    .replace(/<img\b[^>]*\/?>/gi, ' [图片] ')
    .replace(/<media\b[^>]*\/?>/gi, ' [视频] ')
    .replace(/<audio\b[^>]*\/?>/gi, ' [语音] ')
    .replace(/<folder\b[^>]*\bname=["']([^"']+)["'][^>]*\/?>/gi, ' [文件夹: $1] ')
    .replace(/<folder\b[^>]*\/?>/gi, ' [文件夹] ')
    .replace(/<at(?:\s+[^>]*)?>([\s\S]*?)<\/at>/gi, '$1')
    .replace(/<a\s+[^>]*>([\s\S]*?)<\/a>/gi, '$1')
    .replace(/<\/?(?:p|div|br|span|b|i|u|strong|em|figure)\b[^>]*>/gi, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function desensitizeIntakeText(value, maxLength = 240, fallback = undefined) {
  if (value === undefined || value === null) return fallback;
  let text = String(value);
  // Strip quoted email threads before sanitization
  const quoteIdx = text.search(MAIL_QUOTE_RE);
  if (quoteIdx > 0) {
    text = text.slice(0, quoteIdx);
  }
  // Normalize Feishu/IM rich XML tags (<file>, <img>, <media>, <audio>, <at>) before URL/phone regexes
  text = normalizeRichMessageTags(text);
  // Strip URLs (including query params, authuser emails, tokens)
  text = text.replace(/https?:\/\/[^\s<>)"']+/gi, '[链接已脱敏]');
  // Strip angle-bracketed emails or message IDs like <foo@bar.com>
  text = text.replace(/<[^>\s]+@[^>\s]+>/g, '[邮箱已脱敏]');
  // Strip WeChat / Feishu / phone / email tokens
  text = text.replace(/微信(?:号)?\s*[:：]?\s*[A-Za-z0-9._-]{4,}/gi, '微信[已脱敏]');
  text = text.replace(/\bwxid_[A-Za-z0-9_-]+/gi, '[wxid已脱敏]');
  text = text.replace(/\bou_[A-Za-z0-9_-]+/g, '[feishu_open_id已脱敏]');
  text = text.replace(/\boc_[A-Za-z0-9_-]+/g, '[feishu_chat_id已脱敏]');
  text = text.replace(/[A-Za-z0-9_-]+@chatroom/gi, '[chatroom已脱敏]');
  text = text.replace(/\+?\d{1,3}[-\s]\d{3,4}[-\s]\d{4,}/g, '[电话已脱敏]');
  text = text.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[手机号已脱敏]');
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[邮箱已脱敏]');
  // Strip inline bearer/api keys or secret tokens
  text = text.replace(/\b(?:sk|pk|mdn|ghp|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/gi, '[凭证已脱敏]');
  text = text.replace(/[\r\n\t]+/g, ' ');
  const cleaned = sanitizeText(text, maxLength);
  return cleaned ?? fallback;
}

export function validateIntakeInputInvariants(input, opportunityOwnerMap = null) {
  if (!input || typeof input !== 'object') {
    throw new Error('CommunicationIntake payload must be an object');
  }
  if (!VALID_CHANNELS.includes(input.channel)) {
    throw new Error(`Invalid channel: ${input.channel}`);
  }
  if (!VALID_RELATIONSHIP_CLASSES.has(input.relationshipClass)) {
    throw new Error(`Invalid relationshipClass: ${input.relationshipClass}`);
  }
  if (!VALID_CLASSIFIER_MODES.has(input.classifierMode)) {
    throw new Error(`Invalid classifierMode: ${input.classifierMode}`);
  }
  if (!ONTOLOGY_KEY_RE.test(input.projectKey)) {
    throw new Error(`Invalid projectKey format (must match ${ONTOLOGY_KEY_RE}): ${input.projectKey}`);
  }
  if (!ONTOLOGY_KEY_RE.test(input.peerFingerprint) || !/^peer-[0-9a-f]{16}$/.test(input.peerFingerprint)) {
    throw new Error(`Invalid peerFingerprint format: ${input.peerFingerprint}`);
  }
  if (typeof input.confidence !== 'number' || !Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 100) {
    throw new Error(`Invalid confidence: ${input.confidence}`);
  }
  if (input.matchedOpportunity) {
    if (!input.matchedOrganization) {
      throw new Error('Invariant violation: matchedOpportunity requires matchedOrganization');
    }
    if (opportunityOwnerMap && opportunityOwnerMap.has(input.matchedOpportunity.id)) {
      const ownerOrgId = opportunityOwnerMap.get(input.matchedOpportunity.id);
      if (ownerOrgId !== input.matchedOrganization.id) {
        throw new Error(
          `Invariant violation: matchedOpportunity ${input.matchedOpportunity.id} belongs to ${ownerOrgId}, not ${input.matchedOrganization.id}`,
        );
      }
    }
  }
  const hasRev = input.targetOpportunityRevision !== undefined;
  const hasOppAndAction = Boolean(input.matchedOpportunity && input.proposedNextAction);
  if (hasRev !== hasOppAndAction) {
    throw new Error(
      'Invariant violation: targetOpportunityRevision MUST be present iff BOTH matchedOpportunity AND proposedNextAction are present',
    );
  }
  if (hasRev && (!Number.isInteger(input.targetOpportunityRevision) || input.targetOpportunityRevision < 1)) {
    throw new Error(`Invalid targetOpportunityRevision: ${input.targetOpportunityRevision}`);
  }
  assertNoSensitiveLeakage(input, `IngestCommunicationIntake:${input.sourceId}`);
  return input;
}

// ---------------------------------------------------------------------------
// Environment PATH Expansion & Process Execution (LaunchAgent Safe)
// ---------------------------------------------------------------------------

export function buildAugmentedEnv(baseEnv = process.env) {
  const home = homedir();
  const candidates = [
    join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.hermes', 'node', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.volta', 'bin'),
  ];

  // Dynamically discover nvm node versions (newest first) without shell globbing
  const nvmDir = join(home, '.nvm', 'versions', 'node');
  if (existsSync(nvmDir)) {
    try {
      const entries = readdirSync(nvmDir)
        .filter(name => !name.startsWith('.'))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const ver of entries) {
        candidates.push(join(nvmDir, ver, 'bin'));
      }
    } catch {
      // Ignore unreadable nvm directory
    }
  }

  const currentParts = String(baseEnv.PATH ?? '')
    .split(':')
    .filter(Boolean);
  const seen = new Set();
  const ordered = [];
  for (const dir of candidates) {
    if (seen.has(dir)) continue;
    try {
      if (existsSync(dir) && statSync(dir).isDirectory()) {
        ordered.push(dir);
        seen.add(dir);
      }
    } catch {
      // Skip inaccessible dir
    }
  }
  for (const dir of currentParts) {
    if (seen.has(dir)) continue;
    ordered.push(dir);
    seen.add(dir);
  }

  return {
    ...baseEnv,
    PATH: ordered.join(':'),
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
    LARK_CLI_NO_PROXY_WARN: '1',
  };
}

async function execCommandJsonWithStderr(cmd, args, { env, timeoutMs = 90_000, retries = 1 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const { stdout, stderr } = await execFileAsync(cmd, args, {
        encoding: 'utf8',
        maxBuffer: 25 * 1024 * 1024,
        timeout: timeoutMs,
        env,
      });
      const text = String(stdout ?? '').trim();
      if (!text) throw new Error(`${cmd} returned empty output`);
      return { parsed: JSON.parse(text), stderr: String(stderr ?? '') };
    } catch (error) {
      lastError = error;
      const rawErr = `${String(error?.stderr ?? '')}\n${String(error?.message ?? error)}`;
      const isNonRetryableCliUsage =
        error?.code === 'ENOENT' ||
        /unknown (?:option|flag|argument)|unrecognized|invalid option|未支持的命令|unsupported command/i.test(rawErr);
      if (isNonRetryableCliUsage) {
        break;
      }
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
  }
  const rawStderr = lastError?.stderr ? String(lastError.stderr) : '';
  const stderrSnippet = rawStderr.trim().slice(0, 180);
  const msg = lastError instanceof Error ? lastError.message : String(lastError);
  const detail = stderrSnippet ? `${stderrSnippet} (${msg})` : msg;
  const err = new Error(`${cmd} ${args.slice(0, 2).join(' ')} failed: ${desensitizeIntakeText(detail, 220) ?? 'error'}`);
  err.stderr = rawStderr;
  if (lastError?.code !== undefined) err.code = lastError.code;
  throw err;
}

async function execCommandJson(cmd, args, opts = {}) {
  const { parsed } = await execCommandJsonWithStderr(cmd, args, opts);
  return parsed;
}

// ---------------------------------------------------------------------------
// Email Parsing Helpers (Addresses, MIME, HTML Stripping, Quoted Replies)
// ---------------------------------------------------------------------------

function extractEmailsAndNames(headerValues) {
  const emails = new Set();
  const names = [];
  for (const raw of headerValues) {
    if (!raw || typeof raw !== 'string') continue;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const angle = trimmed.match(/^(.*?)<([^<>\s]+@[^<>\s]+)>/);
      if (angle) {
        const displayName = angle[1].replace(/^["'\s]+|["'\s]+$/g, '').trim();
        const email = angle[2].trim().toLowerCase();
        emails.add(email);
        if (displayName) names.push(displayName);
      } else {
        const bare = trimmed.match(/([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)/);
        if (bare) {
          emails.add(bare[1].trim().toLowerCase());
        } else {
          names.push(trimmed.replace(/^["'\s]+|["'\s]+$/g, ''));
        }
      }
    }
  }
  return { emails: [...emails].sort(), names: [...new Set(names)].filter(Boolean) };
}

function extractDomainsFromEmails(emails) {
  const domains = new Set();
  for (const email of emails) {
    const at = email.lastIndexOf('@');
    if (at <= 0) continue;
    const domain = email.slice(at + 1).toLowerCase().trim();
    if (domain && !PUBLIC_EMAIL_DOMAINS.has(domain)) {
      domains.add(domain);
    }
  }
  return [...domains].sort();
}

function decodeHtmlEntities(html) {
  return html
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

function stripAuthoredEmailBody(body) {
  if (!body || typeof body !== 'string') return '';
  const cut = body.split(MAIL_QUOTE_RE, 1)[0] ?? '';
  return cut.replace(/\s+/g, ' ').trim().slice(0, 1200);
}

function decodeBase64Url(data) {
  const normalized = String(data).replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64').toString('utf8');
}

export function extractGmailBody(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const stack = [payload];
  let htmlFallback = null;
  while (stack.length > 0) {
    const part = stack.pop();
    if (!part || typeof part !== 'object' || part.filename) continue;
    const mime = String(part.mimeType ?? '').toLowerCase();
    const data = part.body?.data;
    if (data && (mime === 'text/plain' || mime === 'text/html')) {
      const decoded = decodeBase64Url(data);
      if (mime === 'text/plain') {
        return stripAuthoredEmailBody(decoded);
      }
      htmlFallback = decoded;
    }
    if (mime.startsWith('multipart/') && Array.isArray(part.parts)) {
      for (let i = part.parts.length - 1; i >= 0; i -= 1) {
        stack.push(part.parts[i]);
      }
    }
  }
  if (htmlFallback) {
    let cleaned = htmlFallback.split(/<blockquote\b|<div[^>]*\bgmail_quote\b/i, 1)[0] ?? '';
    cleaned = cleaned.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    cleaned = decodeHtmlEntities(cleaned.replace(/<[^>]+>/g, ' '));
    return stripAuthoredEmailBody(cleaned);
  }
  return '';
}

function isBulkEmail({ senders = [], subject = '', headers = {}, body = '' }) {
  if (senders.some(s => BULK_SENDER_RE.test(s))) return true;
  if (
    senders.some(s => {
      const domain = s.split('@')[1] ?? '';
      return BULK_DOMAIN_RE.test(domain);
    })
  ) {
    return true;
  }
  if (BULK_SUBJECT_RE.test(subject)) return true;
  if (headers['list-id'] || headers['list-unsubscribe']) return true;
  const prec = String(headers.precedence ?? '').toLowerCase();
  if (prec === 'bulk' || prec === 'list' || prec === 'junk') return true;
  const autoSub = String(headers['auto-submitted'] ?? 'no')
    .split(';', 1)[0]
    .trim()
    .toLowerCase();
  if (autoSub && autoSub !== 'no') {
    if (autoSub !== 'auto-generated' || !SALES_INTENT_RE.test(body) || AUTO_ACK_RE.test(body)) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// 4 Real Channel Collectors (Isolated, Zero Raw Shell Injection)
// ---------------------------------------------------------------------------

function recordWxUnknownShards(meta, unknownShardSet) {
  if (!meta || typeof meta !== 'object') return;
  if (Array.isArray(meta.unknown_shards)) {
    for (const shard of meta.unknown_shards) {
      const clean = String(shard ?? '').trim();
      if (clean) unknownShardSet.add(clean);
    }
  }
}

function recordWxUnknownShardsFromStderr(stderrText, unknownShardSet) {
  for (const shard of extractUnknownShardsFromStderr(stderrText)) {
    unknownShardSet.add(shard);
  }
}

// Search returns display names, not sender ids. Resolve self once from the same
// read-only contact cache. Never infer outbound from an unfamiliar peer name.
async function loadDaemonSearchOwner(options = {}) {
  const storage = discoverWechatFtsStorage(options);
  const { selfBaseUsername: username, contactDbPath, ftsDbPath } = storage;
  if (!username || !contactDbPath || !ftsDbPath ||
      resolve(contactDbPath) !== resolve(dirname(ftsDbPath), '../contact/contact.db')) return null;
  if (!options.ftsDbPath && (options.cacheDir || !process.env.WX_FTS_DB_PATH)) {
    const root = resolve(dirname(ftsDbPath), '../../..');
    const accounts = readdirSync(root).filter(name => !name.startsWith('.') &&
      existsSync(join(root, name, 'db_storage', 'message', 'message_fts.db')));
    if (accounts.length !== 1) return null;
  }
  const contacts = await querySqliteReadOnly(contactDbPath,
    'SELECT username, remark, nick_name FROM contact', [], options);
  const names = row => [row.remark, row.nick_name].map(n => String(n ?? '').trim()).filter(Boolean);
  const owner = contacts.find(row => row.username === username);
  if (!owner) return null;
  const ownerNames = new Set(names(owner));
  const ambiguous = new Set();
  for (const row of contacts) {
    if (row.username === username) continue;
    for (const name of names(row)) if (ownerNames.has(name)) ambiguous.add(name);
  }
  return ownerNames.size ? { username, ownerNames, ambiguous, ftsDbPath, contactDbPath } : null;
}

function isDaemonReadableText(row, personalDm) {
  if (typeof row.content !== 'string' || !row.content.trim()) return false;
  if (row.type_code === 1) return true;
  // Only the index's readable title/link, never serialized app-message payloads.
  if (row.type_code !== 49 || row.type_id !== 'appmsg') return false;
  const unsafe = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd]|<[^>]*>|&lt;|^\{|^\[\s*[{"\[]|^data:|[a-z0-9+/]{160,}={0,2}/i;
  if (!personalDm || !row.content.includes('\u0008')) return !unsafe.test(row.content.trim());
  // The search index can separate a title and optional detail with one U+0008.
  // Validate the fields and the joined form, but retain the exact indexed text
  // for identity and overlap with the local FTS result.
  const fields = row.content.split('\u0008');
  if (fields.length !== 2 || !fields[0].trim()) return false;
  return [...fields, fields.join('')].every(field =>
    !/[\x0b\x0c\x7f-\x9f]/.test(field) && !unsafe.test(field.trim()));
}

function daemonTextMessages(rows, { user, isGroup, personalDm, cutoffTs, endTs, owner, stats }) {
  const messages = [];
  for (const row of rows) {
    if (row?.username !== user || row.source !== 'message_fts' || row.fromSessionSummary ||
        row.previewOnly || !isDaemonReadableText(row, personalDm && !isGroup) || !Number.isSafeInteger(row.timestamp) ||
        row.timestamp < cutoffTs || row.timestamp > endTs) continue;
    const sender = typeof row.sender === 'string' ? row.sender.trim() : '';
    const peer = !isGroup && sender === String(row.chat ?? '').trim();
    const self = owner.ownerNames.has(sender);
    if (!sender || sender === '我' || owner.ambiguous.has(sender) ||
        (isGroup ? self : peer === self)) {
      stats.ambiguousSenders++;
      continue;
    }
    // A group display name is not a stable member identifier.
    const senderId = self ? owner.username : isGroup ? '' : user;
    const fingerprint = JSON.stringify([user, row.timestamp, self, senderId || sender, row.content]);
    messages.push({
      id: 'wx-search:' + computeWechatContentHash(fingerprint),
      timestamp: row.timestamp, content: row.content, sender, sender_id: senderId, is_self: self,
    });
  }
  return messages;
}

// A complete tail is not proof of a complete window. In a direct chat the
// direction identifies the speaker. Pair observations one-to-one, retaining
// native IDs and never allowing one "OK" to absorb another second's reply.
// Keep the generic matcher's formatting and minute-only display tolerance.
function mergePersonalWindow(existing, additions, limit) {
  const slots = new Map();
  const direction = m => Boolean(m.is_self || m.direction === 'outbound' ||
    String(m.sender ?? m.from ?? '').trim() === '我');
  const key = (row, minute) => {
    const ts = extractMessageUnixTs(row);
    return [direction(row), minute ? 'minute' : 'second', minute ? Math.floor(ts / 60) : ts].join(':');
  };
  for (const message of existing) {
    const minute = toUnixSeconds(message.timestamp ?? message.create_time) === null &&
      /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(String(message.time ?? '').trim());
    const k = key(message, minute);
    if (!slots.has(k)) slots.set(k, []);
    slots.get(k).push(message);
  }
  const seen = new Set();
  const novel = [];
  // Deterministic pairing when the index returns several equal replies in
  // the same second. Reordering a query must not change the retained IDs.
  const ordered = [...additions].sort((a, b) =>
    extractMessageUnixTs(a) - extractMessageUnixTs(b) ||
    compareStrings(extractWechatMessageStableId(a), extractWechatMessageStableId(b)));
  for (const candidate of ordered) {
    const id = extractWechatMessageStableId(candidate);
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const matched = [false, true].some(minute => {
      const bucket = slots.get(key(candidate, minute));
      if (!bucket?.length) return false;
      const index = bucket.findIndex(m => mergeWechatHistoryWithFts([m], [candidate]).ftsRecoveredCount === 0);
      if (index < 0) return false;
      bucket.splice(index, 1);
      return true;
    });
    if (!matched) novel.push(candidate);
  }
  const { messages } = mergeWechatHistoryWithFts([...existing, ...novel], [], { limit });
  const added = new Set(novel);
  return { messages, ftsRecoveredCount: messages.filter(row => added.has(row)).length };
}

// The generic FTS overlap matcher tolerates small time and formatting differences.
// Apply it only to plausible senders so a second person's "OK" survives.
function mergeDaemonText(existing, additions, limit) {
  const novel = additions.filter(candidate => {
    const possibleMatches = existing.filter(message => {
      const name = String(message.sender ?? message.sender_name ?? message.from ?? '').trim();
      const id = String(message.sender_id ?? message.from_id ?? '').trim();
      const outbound = message.is_self || message.direction === 'outbound' || name === '我';
      if (outbound) return candidate.is_self;
      if (candidate.is_self && (message.direction === 'inbound' || message.is_self === false)) return false;
      if (id && candidate.sender_id) return id === candidate.sender_id;
      return !name || name === candidate.sender;
    });
    return mergeWechatHistoryWithFts(possibleMatches, [candidate]).ftsRecoveredCount > 0;
  });
  const { messages } = mergeWechatHistoryWithFts([...existing, ...novel], [], { limit });
  return { messages, ftsRecoveredCount: messages.filter(row => novel.includes(row)).length };
}

// Reuse only an unambiguous direct-message search ID from this account's last
// shared snapshot. No display-name-only match, historical import or body replay.
function retainDaemonSearchIds(conversations, cachePath, ownerFingerprint) {
  const snapshot = readFreshUnifiedChannelSnapshot({ cachePath, minWindowHours: 0, channel: 'wechat' });
  if (snapshot?.source !== 'mdn-company-comm-intake' || !['ok', 'partial'].includes(snapshot.channelStatus?.wechat) ||
      snapshot.channelMeta?.wechat?.daemonSearch?.ownerFingerprint !== ownerFingerprint ||
      !Array.isArray(snapshot.channels?.wechat)) return;
  for (const conv of conversations) {
    if (conv.isGroup) continue;
    const peers = snapshot.channels.wechat.filter(prev => prev?.channel === 'wechat' &&
      !prev.isGroup && prev.rawKey === conv.rawKey && prev.rawSourceRef === conv.rawSourceRef);
    if (peers.length !== 1 || !Array.isArray(peers[0].messages)) continue;
    const previous = peers[0].messages;
    for (const msg of conv.messages) {
      if (!msg.senderId || msg.fromSessionSummary || msg.id.startsWith('wx-search:')) continue;
      const same = other => other?.senderId === msg.senderId && other.direction === msg.direction &&
        other.occurredAt === msg.occurredAt && other.text === msg.text;
      const matches = previous.filter(same);
      if (matches.length !== 1 || !/^wx-search:[a-f0-9]{16}$/.test(matches[0].id) ||
          conv.messages.filter(same).length !== 1 || conv.messages.some(m => m.id === matches[0].id)) continue;
      msg.id = matches[0].id;
    }
  }
}

function extractWechatAttachmentDescriptor(m) {
  if (!m || typeof m !== 'object') return null;
  const rawType = String(m.type ?? m.msg_type ?? m.media_type ?? '').trim();
  const rawContent = String(m.content ?? m.text ?? '').trim();
  const fileName = String(m.file_name ?? m.filename ?? m.fileName ?? m.title ?? '').trim();
  const attachmentId = String(m.attachment_id ?? m.attachmentId ?? '').trim();
  const xmlTitleMatch = rawContent.match(/<title>(?:<!\[CDATA\[)?([^<\]]+?)(?:\]\]>)?<\/title>/iu);
  const xmlTitle = xmlTitleMatch ? xmlTitleMatch[1].trim() : '';

  let kind = null;
  if (/^(?:图片|圖片|image|photo)$/iu.test(rawType) || /^\[(?:图片|圖片|image)\]$/iu.test(rawContent)) {
    kind = 'image';
  } else if (/^(?:文件|file|pdf|document|attachment)$/iu.test(rawType) || /\.pdf$/iu.test(fileName || xmlTitle)) {
    kind = /\.pdf$/iu.test(fileName || xmlTitle) ? 'pdf' : 'file';
  } else if (/^(?:小程序|链接|連結|link|miniprogram|appmsg|卡片)$/iu.test(rawType) || /<appmsg\b/iu.test(rawContent)) {
    kind = 'appmsg';
  } else if (attachmentId || fileName) {
    kind = 'attachment';
  }
  if (!kind) return null;

  const label = fileName || xmlTitle || '';
  const summary =
    kind === 'image'
      ? label ? `[图片附件: ${label}]` : '[图片附件]'
      : kind === 'pdf'
        ? label ? `[PDF附件: ${label}]` : '[PDF附件]'
        : kind === 'file'
          ? label ? `[文件附件: ${label}]` : '[文件附件]'
          : kind === 'appmsg'
            ? label ? `[卡片附件: ${label}]` : '[卡片附件]'
            : label ? `[附件: ${label}]` : '[附件]';

  return {
    kind,
    ...(label ? { fileName: label } : {}),
    ...(attachmentId ? { attachmentId } : {}),
    summary,
  };
}

function wechatMessageTimeMs(message) {
  for (const value of [message?.timestamp, message?.create_time, message?.occurredAt, message?.time]) {
    const sec = toUnixSeconds(value);
    if (sec === null) continue;
    // Keep millisecond precision for time fences and ordering. Time-only
    // display strings without an offset follow the reader's Beijing timezone.
    if (typeof value === 'number') return value > 1e11 ? value : value * 1000;
    if (/^\d{13}$/.test(value)) return Number(value);
    if (/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return Date.parse(value);
    return sec * 1000;
  }
  return null;
}

export async function collectWechatChannel({
  startMs,
  nowIso,
  env,
  personalFrom,
  unifiedCachePath,
  wxBin: explicitWxBin,
  execJson,
  execWithStderr,
  ftsOptions,
  ftsFallback: explicitFtsFallback,
  recognizeImages = recognizePrivateImages,
  overrides = {},
  maxMsgsPerChat = WECHAT_WINDOW_LIMIT,
  onWechatTrace,
} = {}) {
  const localImages=[]; let pendingImages=0; const imageBudget={count:0};
  const warnings = [];
  const runtimeEnv = env ?? process.env;
  const wxBin = explicitWxBin || runtimeEnv.MDN_WX_BIN || process.env.MDN_WX_BIN || 'wx';
  const cacheOnly = runtimeEnv.MDN_WECHAT_FTS_CACHE_ONLY === '1' || process.env.MDN_WECHAT_FTS_CACHE_ONLY === '1';
  const daemonSearch = cacheOnly && runtimeEnv.MDN_WECHAT_DAEMON_SEARCH === '1' &&
    basename(wxBin) === 'wx-collector-daemon-only'
    ? { attempted: 0, failed: 0, recoveredThreads: 0, recoveredMessages: 0, ambiguousSenders: 0 } : null;
  const hasCustomExec = typeof execWithStderr === 'function' || typeof execJson === 'function';
  const runWxJson = async (cmd, args, opts) => {
    if (typeof execWithStderr === 'function') {
      const res = await execWithStderr(cmd, args, opts);
      if (res && typeof res === 'object' && ('parsed' in res || 'data' in res)) {
        return { parsed: res.parsed ?? res.data, stderr: String(res.stderr ?? '') };
      }
      return { parsed: res, stderr: '' };
    }
    if (typeof execJson === 'function') {
      const parsed = await execJson(cmd, args, opts);
      const stderr = parsed && typeof parsed === 'object' && typeof parsed.__stderr === 'string' ? parsed.__stderr : '';
      return { parsed, stderr };
    }
    return execCommandJsonWithStderr(cmd, args, opts);
  };

  // Re-read a larger prefix rather than advancing a seconds-only cursor:
  // --after would lose rows sharing the last second of a page. Limit extra
  // work for the entire capture, even when many readers ignore -n.
  let extraCalls = 0;
  const expansionDeadline = Date.now() + 90_000;
  const canExpand = (delay = 0) => extraCalls < 16 && expansionDeadline - Date.now() >= 1000 + delay;
  async function expand(args) {
    const remaining = expansionDeadline - Date.now();
    if (!canExpand()) throw new Error('WeChat page budget exhausted');
    extraCalls++;
    return runWxJson(wxBin, args, { env, timeoutMs: Math.min(15000, remaining), retries: 0 });
  }
  let sourceErrors = 0;
  const countSourceErrors = meta => {
    const errors = Number(meta?.source_errors);
    if (Number.isSafeInteger(errors) && errors > 0) sourceErrors += errors;
    else if (meta?.status === 'partial') sourceErrors++;
  };
  const unknownShardSet = new Set();
  let useWithMeta = true;
  let parsed;
  let sessionsStderr = '';
  try {
    const sessRes = await runWxJson(wxBin, ['--with-meta', 'sessions', '-n', '200', '--json'], {
      env,
      timeoutMs: 90_000,
      retries: 0,
    });
    parsed = sessRes.parsed;
    sessionsStderr = sessRes.stderr;
  } catch (metaErr) {
    const errText = `${String(metaErr?.stderr ?? '')}\n${String(metaErr?.message ?? metaErr)}`;
    recordWxUnknownShardsFromStderr(errText, unknownShardSet);
    if (
      metaErr?.code !== 'ENOENT' &&
      /unknown (?:option|flag|argument)|unrecognized|invalid option|未支持的命令|unsupported|--with-meta/i.test(errText)
    ) {
      useWithMeta = false;
      const fallbackRes = await runWxJson(wxBin, ['sessions', '--json', '-n', '200'], {
        env,
        timeoutMs: 90_000,
        retries: 2,
      });
      parsed = fallbackRes.parsed;
      sessionsStderr = fallbackRes.stderr;
    } else {
      throw metaErr;
    }
  }

  recordWxUnknownShards(parsed?.meta, unknownShardSet);
  recordWxUnknownShardsFromStderr(sessionsStderr, unknownShardSet);
  let sessions = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.sessions) ? parsed.sessions : null;
  if (!sessions || parsed?.error) {
    throw new Error('wx sessions returned unexpected JSON shape');
  }

  let sessionsLimited = false;
  for (let n = 200; sessions.length >= n && !sessions.some(s => {
    const ts = toUnixSeconds(s?.timestamp);
    return ts && ts * 1000 < startMs;
  });) {
    if (n >= WECHAT_SESSION_LIMIT) { sessionsLimited = true; break; }
    n *= 2;
    try {
      const page = await expand([...(useWithMeta ? ['--with-meta'] : []), 'sessions', '-n', String(n), '--json']);
      const rows = Array.isArray(page.parsed) ? page.parsed : page.parsed?.sessions;
      countSourceErrors(page.parsed?.meta);
      recordWxUnknownShards(page.parsed?.meta, unknownShardSet);
      recordWxUnknownShardsFromStderr(page.stderr, unknownShardSet);
      if (page.parsed?.error || !Array.isArray(rows) || rows.length <= sessions.length) {
        sessionsLimited = true;
        break;
      }
      const names = new Set(rows.map(s => s?.username));
      if (!sessions.every(s => s?.username && names.has(s.username))) {
        sessionsLimited = true;
        break;
      }
      sessions = rows;
    } catch {
      sessionsLimited = true;
      break;
    }
  }

  const allowHostDefaultFts =
    !hasCustomExec || Boolean(process.env.WX_CLI_CACHE_DIR || process.env.WX_FTS_DB_PATH);


  // When `wx` falls back to plain `sessions --json` (without `--with-meta`), `wx` omits
  // `chat_type: "official_account"`. Read-only lookup of `(verify_flag & 8) != 0` in `contact.db`
  // prevents non-`gh_` official/service accounts from leaking as private chats without calling wx-cli decrypt.
  const officialAccountUsernames =
    !useWithMeta && (ftsOptions || allowHostDefaultFts)
      ? await loadWechatOfficialAccountUsernames(ftsOptions ?? {})
      : null;

  const cutoffTs = Math.max(0, Math.floor(Number(startMs || 0) / 1000));
  const endMs = Date.parse(nowIso);
  const endTs = Math.floor(endMs / 1000);
  // Filter before dedupe, ranking, OCR and routing. An old history row must not
  // inherit the timestamp of today's session preview, or suppress a live search.
  let undatedMessages = 0;
  const limitDiagnostics = [];
  let newerSessionCount = 0;
  let ignoredPreviews = 0;
  const firstPageSize = Math.min(maxMsgsPerChat, WECHAT_TOP_N_MSG);
  // The FTS helper over-fetches by 4x (at least 60). Request a sentinel
  // beyond the window cap so the merge cannot hide a truncated source.
  const ftsLimit = Math.ceil((maxMsgsPerChat + 1) / 4);
  const ftsFetchLimit = Math.max(60, ftsLimit * 4);
  countSourceErrors(parsed?.meta);
  const inWindow = message => {
    if (message?.fromSessionSummary || message?.previewOnly) { ignoredPreviews++; return false; }
    const ms = wechatMessageTimeMs(message);
    if (ms === null) undatedMessages++;
    return ms !== null && ms >= (startMs ?? 0) && ms <= endMs;
  };
  const staleChats = [];
  const lagDiagnostics = [];
  let ftsFallbackUsed = false;
  let ftsRecoveredThreads = 0;
  let ftsRecoveredMessages = 0;
  let ftsLatestTs = null;

  const hasScopeRules = Object.values(overrides).some(rule => rule?.wechatScope);
  const scoped = Boolean(daemonSearch) || hasScopeRules;
  let identityHolds = 0;
  const wrongThread = (row, user) => [row?.username, row?.chat_username, row?.session_username]
    .some(value => value !== undefined && value !== user);
  const histories = [];
  for (const s of sessions) {
    if (!s || typeof s !== 'object') continue;
    if (isWechatSystemOrServiceAccount(s, { officialAccountUsernames })) continue;
    const chatName = String(s.chat ?? '');
    // A display name can resolve to another account or to a private group.
    if (scoped && (typeof s.username !== 'string' || !/^\S+$/u.test(s.username))) {
      identityHolds++;
      continue;
    }
    const user = String(s.username || s.chat || '').trim();
    if (!user) continue;

    const sessionTsIso = s.timestamp ? normalizeIsoTimestamp(s.timestamp, nowIso) : nowIso;
    const sessionMs = Date.parse(sessionTsIso);
    if (s.timestamp && Number.isFinite(sessionMs) && sessionMs < startMs) continue;

    const sessionTsFromList = toUnixSeconds(s.timestamp) ?? 0;
    let captured = [];
    let hMeta = null;
    let histStderr = '';
    let historyFailed = false;
    let historyLimited = false;

    try {
      let historyRes;
      const buildHistoryArgs = (target, size = firstPageSize) =>
        useWithMeta
          ? ['--with-meta', 'history', target, '-n', String(size), '--json']
          : ['history', target, '--json', '-n', String(size)];
      try {
        historyRes = await runWxJson(wxBin, buildHistoryArgs(user), {
          env,
          timeoutMs: 45_000,
          retries: 0,
        });
      } catch (primaryErr) {
        const primaryErrText = `${String(primaryErr?.stderr ?? '')}\n${String(primaryErr?.message ?? primaryErr)}`;
        recordWxUnknownShardsFromStderr(primaryErrText, unknownShardSet);
        if (primaryErrText) histStderr = primaryErrText;
        if (!scoped && chatName.trim() && chatName !== user) {
          historyRes = await runWxJson(wxBin, buildHistoryArgs(chatName), {
            env,
            timeoutMs: 45_000,
            retries: 0,
          });
        } else {
          throw primaryErr;
        }
      }
      const historyJson = historyRes.parsed;
      histStderr = historyRes.stderr || histStderr;
      hMeta = historyJson?.meta ?? null;
      recordWxUnknownShards(hMeta, unknownShardSet);
      recordWxUnknownShardsFromStderr(histStderr, unknownShardSet);
      const arr = Array.isArray(historyJson)
        ? historyJson
        : historyJson?.messages ?? historyJson?.history ?? historyJson?.data;
      if (!Array.isArray(arr) || historyJson?.error) throw new Error('Invalid WeChat history response');
      countSourceErrors(hMeta);
      let rawArr = arr.filter(m => m && typeof m === 'object');
      if (wrongThread(historyJson, user) || wrongThread(hMeta, user) || rawArr.some(m => wrongThread(m, user))) {
        identityHolds++;
        continue;
      }
      let previousSize = rawArr.length;
      for (let n = firstPageSize; previousSize >= n && !rawArr.some(m => {
        const ms = wechatMessageTimeMs(m);
        return ms !== null && ms < startMs;
      });) {
        if (n >= maxMsgsPerChat || s.username !== user) { historyLimited = true; break; }
        n = Math.min(n * 4, maxMsgsPerChat);
        try {
          const { parsed: next, stderr } = await expand(buildHistoryArgs(user, n));
          recordWxUnknownShards(next?.meta, unknownShardSet);
          recordWxUnknownShardsFromStderr(stderr, unknownShardSet);
          countSourceErrors(next?.meta);
          const rows = Array.isArray(next) ? next : next?.messages ?? next?.history ?? next?.data;
          if (next?.error || !Array.isArray(rows) || rows.length <= previousSize ||
              wrongThread(next, user) || wrongThread(next?.meta, user) || rows.some(row => wrongThread(row, user))) {
            historyLimited = true;
            break;
          }
          // A fresh prefix may have shifted while we read it. Retain both
          // pages until the stable-ID and timestamp checks below.
          rawArr = [...rawArr, ...rows.filter(m => m && typeof m === 'object')];
          previousSize = rows.length;
        } catch {
          historyLimited = true;
          break;
        }
      }
      const sortedRawWechat = rawArr
        .filter(inWindow)
        .map(m => {
          const text = String(m.content ?? m.text ?? '');
          const senderStr = String(m.sender ?? m.from ?? '');
          const senderKey = String(m.sender_id ?? m.from_id ?? senderStr).trim().toLowerCase();
          const direction =
            m.is_self || m.direction === 'outbound' || senderStr.trim() === '我' ? 'outbound' : 'inbound';
          return {
            m,
            ts: new Date(wechatMessageTimeMs(m)).toISOString(),
            id: extractWechatMessageStableId(m),
            contentHash: computeWechatContentHash(text),
            direction,
            senderKey,
            text,
          };
        })
        .sort(
          (a, b) =>
            compareIsoTimestampsAsc(a.ts, b.ts) ||
            compareStrings(a.id, b.id) ||
            compareStrings(a.direction, b.direction) ||
            compareStrings(a.senderKey, b.senderKey) ||
            compareStrings(a.contentHash, b.contentHash) ||
            compareStrings(a.text, b.text),
        );
      const seenWechatRawIds = new Set();
      const seenWechatRawContentKeys = new Set();
      const dedupedRawWechat = [];
      for (const entry of sortedRawWechat) {
        if (entry.id) {
          if (seenWechatRawIds.has(entry.id)) continue;
          seenWechatRawIds.add(entry.id);
        } else if (entry.text.trim()) {
          const contentKey = `${entry.ts}\0${entry.direction}\0${entry.senderKey}\0${entry.contentHash}`;
          if (seenWechatRawContentKeys.has(contentKey)) continue;
          seenWechatRawContentKeys.add(contentKey);
        }
        dedupedRawWechat.push(entry.m);
      }
      if (dedupedRawWechat.length > maxMsgsPerChat) historyLimited = true;
      captured = dedupedRawWechat.slice(-maxMsgsPerChat);
      if (Number.isFinite(personalFrom) && overrides['wx:' + user]?.wechatScope !== 'mixed') {
        try {
          const pictures=await recognizeImages({username:user,name:chatName||user},captured,imageBudget,personalFrom,Date.parse(nowIso),wxBin);
          localImages.push(...pictures.events);
          pendingImages+=pictures.pending;
        } catch { pendingImages++; }
      }
    } catch (histErr) {
      const errText = `${String(histErr?.stderr ?? '')}\n${String(histErr?.message ?? histErr)}`;
      recordWxUnknownShardsFromStderr(errText, unknownShardSet);
      if (errText) histStderr = `${histStderr}\n${errText}`.trim();
      historyFailed = true;
    }

    const sessionTimes = [sessionTsFromList, toUnixSeconds(hMeta?.session_last_timestamp) ?? 0];
    const newerSession = sessionTimes.some(ts => ts > endTs);
    if (newerSession) newerSessionCount++;
    const sessionTs = Math.max(0, ...sessionTimes.filter(ts => ts <= endTs));
    const reportedTs = toUnixSeconds(hMeta?.chat_latest_timestamp);
    const latestHistoryTs = getLatestMessageUnixTs(captured) ||
      (reportedTs && reportedTs <= endTs ? reportedTs : 0);

    // Cross-check both bounded readers for explicitly routed personal DMs
    // even when the session tail agrees. Never broaden the mixed/group path.
    const checkWindow = Boolean(daemonSearch && overrides['wx:' + user]?.wechatScope === 'personal' &&
      s.username === user && !s.is_group && !user.endsWith('@chatroom') && (newerSession || sessionTs >= cutoffTs));
    const triggerFts = checkWindow || newerSession || historyLimited || historyFailed ||
      hMeta?.status === 'partial' || Number(hMeta?.source_errors) > 0 ||
      (s.last_msg_type && sessionTs > getLatestMessageUnixTs(captured)) || shouldTriggerWechatFtsFallback({
      unknownShards: [...unknownShardSet],
      stderr: histStderr,
      sessionTs,
      latestHistoryTs,
      historyMessageCount: captured.length,
      cutoffTs,
    });
    histories.push({
      s, user, chatName, captured, sessionTsIso, sessionTs, latestHistoryTs, hMeta, historyFailed, historyLimited, newerSession, triggerFts, checkWindow,
    });
  }

  // The scheduled reader must establish a single local cache owner before
  // using the cached FTS rows as well as the display-name search fallback.
  const daemonOwner = daemonSearch && histories.length && (ftsOptions || allowHostDefaultFts)
    ? await loadDaemonSearchOwner(ftsOptions).catch(() => null) : null;
  const allowCache = !daemonSearch || Boolean(daemonOwner);
  // Pin both reads to the verified cache. Reopening the helper on retry
  // clears its per-run failed discovery state without refreshing any files.
  const openFts = () => explicitFtsFallback ?? (ftsOptions || allowHostDefaultFts
    ? createWechatFtsFallback({
        ...ftsOptions, ...(cacheOnly ? { autoRefresh: false } : {}),
        ...(daemonOwner ? { ftsDbPath: daemonOwner.ftsDbPath, contactDbPath: daemonOwner.contactDbPath,
          selfBaseUsername: daemonOwner.username } : {}),
      })
    : null);
  const activeFts = openFts();
  let retriedCache = false;
  if (daemonOwner) daemonSearch.ownerFingerprint = makePeerFingerprint('wechat-owner', daemonOwner.username);
  const batch = histories.filter(h => h.triggerFts);
  if (allowCache && batch.length && activeFts?.querySessionBatch) {
    try {
      const requests = batch.map(h => ({
        sessionUsername: h.user, chatTitle: h.chatName || h.user, wxMessages: h.captured,
      }));
      const readBatch = reader => reader.querySessionBatch(requests, { cutoffTs, limit: ftsLimit });
      let results = await readBatch(activeFts);
      if (daemonOwner && Date.now() < expansionDeadline && Array.isArray(results) &&
          results.length === batch.length && results.every(row => row?.ok === false &&
            ['fts_db_query_failed', 'fts_session_query_failed'].includes(row.reason))) {
        await new Promise(resolve => setTimeout(resolve, 350));
        const owner = await loadDaemonSearchOwner(ftsOptions).catch(() => null);
        if (owner?.username === daemonOwner.username && owner.ftsDbPath === daemonOwner.ftsDbPath &&
            owner.contactDbPath === daemonOwner.contactDbPath) {
          retriedCache = true;
          results = await readBatch(openFts());
        }
      }
      // A truncated positional batch cannot be assigned safely to peers.
      if (Array.isArray(results) && results.length === batch.length) {
        for (const [i, history] of batch.entries()) history.ftsResult = results[i];
      }
    } catch {
      // Missing results are counted as failures below. Retain independent
      // history and keep the bounded daemon search available.
    }
  }

  const conversations = [];
  let ftsFailures = 0;
  for (const history of histories) {
    const { s, user, chatName, captured, sessionTsIso, sessionTs, latestHistoryTs, hMeta, historyFailed, triggerFts } = history;
    const mixed = overrides['wx:' + user]?.wechatScope === 'mixed';
    const diagnosticPeer = mixed ? {} : { peerFingerprint: makePeerFingerprint('wechat', 'wx:' + user) };
    // Isolated replay hook only. Never persist row identifiers or bodies in
    // shared channel metadata. An observer cannot change the message objects.
    const trace = hasCustomExec && !mixed && typeof onWechatTrace === 'function' ? (stage, rows) => {
      for (const row of rows) {
        if (!row || wrongThread(row, user)) continue;
        const atMs = wechatMessageTimeMs(row);
        const text = String(row.content ?? row.text ?? '').trim();
        onWechatTrace({ stage, atMs, fingerprint: sha256Hex(JSON.stringify([user, atMs, text])) });
      }
    } : null;
    trace?.('history', captured);
    const msgs = [];
    let finalCaptured = captured;
    let ftsFailed = false;
    let searchAtLimit = false;
    let cacheAtLimit = false;
    if (triggerFts && activeFts) {
      let ftsRes = history.ftsResult;
      if (allowCache && !activeFts.querySessionBatch) {
        try {
          ftsRes = await activeFts.querySessionMessages(user, {
            cutoffTs, limit: ftsLimit, chatTitle: chatName || user, wxMessages: captured,
          });
        } catch {
          ftsRes = null;
        }
      }
      // Some legacy group FTS providers use username for the sender.
      // Explicit thread fields must always match the selected conversation.
      if (wrongThread(ftsRes, user) || (Array.isArray(ftsRes?.messages) && ftsRes.messages.some(m =>
        [m?.chat_username, m?.session_username].some(id => id !== undefined && id !== user) ||
        ((hasScopeRules || (!s.is_group && !user.endsWith('@chatroom'))) && wrongThread(m, user))))) {
        identityHolds++;
        continue;
      }
      ftsFailed = !ftsRes?.ok;
      if (ftsFailed) ftsFailures++;
      if (ftsRes?.used) {
        ftsFallbackUsed = true;
      }
      if (ftsRes?.ok && Array.isArray(ftsRes.messages) && ftsRes.messages.length > 0) {
        cacheAtLimit = ftsRes.messages.length >= ftsFetchLimit;
        trace?.('index', ftsRes.messages);
        const indexed = ftsRes.messages.filter(inWindow);
        trace?.('indexAccepted', indexed);
        const merged = history.checkWindow
          ? mergePersonalWindow(captured, indexed, maxMsgsPerChat)
          : mergeWechatHistoryWithFts(captured, indexed, { limit: maxMsgsPerChat, cutoffTs });
        finalCaptured = merged.messages;
      }
    }

    // Preserve the original tail recovery budget. Proactive cross-checks
    // share the global expansion deadline and call cap with history paging.
    const behind = history.newerSession || (sessionTs >= cutoffTs && sessionTs > getLatestMessageUnixTs(finalCaptured));
    if (daemonSearch && s.username === user && (behind || history.checkWindow)) {
      const limit = Math.min(WECHAT_TOP_N_MSG, maxMsgsPerChat);
      const beforeSearch = new Set(finalCaptured);
      try {
        if (!daemonOwner || !Number.isFinite(endTs) || cutoffTs <= 0) throw new Error('No verified search context');
        daemonSearch.attempted++;
        const since = formatOffsetIso(new Date(cutoffTs * 1000)).slice(0, 10);
        const args = ['--with-meta', 'search', '', '--in', user, '--since', since, '-n', String(limit), '--json'];
        const searchPage = async (owner, retry) => {
          const { parsed: result, stderr } = behind && !retry
            ? await runWxJson(wxBin, args, { env, timeoutMs: 10_000, retries: 0 })
            : await expand(args);
          countSourceErrors(result?.meta);
          recordWxUnknownShards(result?.meta, unknownShardSet);
          recordWxUnknownShardsFromStderr(stderr, unknownShardSet);
          if (result?.error || result?.meta?.source !== 'message_fts' || !Array.isArray(result.results) || wrongThread(result, user)) {
            throw new Error('Invalid WeChat daemon search response');
          }
          searchAtLimit ||= result.results.length >= limit;
          const rows = result.results.slice(0, limit).filter(row => row && !wrongThread(row, user));
          trace?.(retry ? 'searchRetry' : 'search', rows);
          const additions = daemonTextMessages(rows, {
            user, isGroup: Boolean(s.is_group || user.endsWith('@chatroom')), cutoffTs: Math.ceil(startMs / 1000), endTs,
            owner, stats: daemonSearch, personalDm: history.checkWindow,
          });
          trace?.(retry ? 'searchRetryAccepted' : 'searchAccepted', additions);
          const merge = history.checkWindow ? mergePersonalWindow : mergeDaemonText;
          finalCaptured = merge(finalCaptured, additions, maxMsgsPerChat).messages;
          ftsFallbackUsed = true;
          return result.meta.status !== 'partial' && !(Number(result.meta.source_errors) > 0);
        };
        const complete = await searchPage(daemonOwner, false);
        // A session update may precede its searchable body. Recheck once,
        // using the same bounded query and retaining a successful first page.
        const delay = 350;
        if (complete && history.checkWindow && !history.newerSession &&
            /^(文本|文字|text)$/i.test(s.last_msg_type) && toUnixSeconds(s.timestamp) === sessionTs &&
            sessionTs >= Math.ceil(startMs / 1000) && sessionTs > getLatestMessageUnixTs(finalCaptured) &&
            canExpand(delay)) {
          await new Promise(resolve => setTimeout(resolve, delay));
          const owner = await loadDaemonSearchOwner(ftsOptions);
          if (owner?.username !== daemonOwner.username || owner.ftsDbPath !== daemonOwner.ftsDbPath ||
              owner.contactDbPath !== daemonOwner.contactDbPath) {
            throw new Error('WeChat cache owner changed before retry');
          }
          if (canExpand()) {
            daemonSearch.tailRetries = (daemonSearch.tailRetries ?? 0) + 1;
            await searchPage(owner, true);
            if (getLatestMessageUnixTs(finalCaptured) >= sessionTs) {
              daemonSearch.tailCaughtUp = (daemonSearch.tailCaughtUp ?? 0) + 1;
            }
          }
        }
      } catch (err) {
        recordWxUnknownShardsFromStderr(String(err?.stderr ?? ''), unknownShardSet);
        daemonSearch.failed++;
      }
      const recoveredCount = finalCaptured.filter(row => !beforeSearch.has(row)).length;
      if (recoveredCount) {
        daemonSearch.recoveredThreads++;
        daemonSearch.recoveredMessages += recoveredCount;
      }
    }
    if (history.historyLimited || cacheAtLimit || searchAtLimit || finalCaptured.length >= maxMsgsPerChat) {
      limitDiagnostics.push({
        ...diagnosticPeer,
        history: history.historyLimited, cache: cacheAtLimit, search: searchAtLimit,
        merged: finalCaptured.length >= maxMsgsPerChat,
      });
    }
    trace?.('merged', finalCaptured);
    const recovered = finalCaptured.filter(row => !captured.includes(row));
    const threadRecoveredByFts = recovered.length;
    if (threadRecoveredByFts) {
      ftsRecoveredThreads++;
      ftsRecoveredMessages += threadRecoveredByFts;
      ftsLatestTs = getLatestMessageUnixTs(recovered, ftsLatestTs) || ftsLatestTs;
    }

    if (historyFailed && threadRecoveredByFts === 0) {
      warnings.push(mixed ? 'wechat history unavailable for isolated conversation'
        : `wechat history unavailable for ${desensitizeIntakeText(chatName || 'session', 40)}`);
    }

    const seenWechatFinalIds = new Set();
    const seenWechatFinalContentKeys = new Set();
    for (const m of finalCaptured) {
      if (!m || typeof m !== 'object') continue;
      const rawText = String(m?.content ?? m?.text ?? '').trim();
      const attachment = extractWechatAttachmentDescriptor(m);
      const isRawXmlOnly = Boolean(attachment) && /^<\?xml|^<msg\b/iu.test(rawText);
      const text = (!rawText || isRawXmlOnly) ? (attachment?.summary ?? '') : rawText;
      if (!text) continue;
      const timeMs = wechatMessageTimeMs(m);
      const tsSec = Math.floor(timeMs / 1000);
      const occurredAt = new Date(timeMs).toISOString();
      const contentHash = computeWechatContentHash(text);
      const stableId = extractWechatMessageStableId(m);
      const senderStr = String(m.sender ?? m.from ?? '');
      const senderIdStr = String(m.sender_id ?? m.from_id ?? '');
      const isOutbound = Boolean(
        m.is_self || m.direction === 'outbound' || senderStr.trim() === '我',
      );
      const direction = isOutbound ? 'outbound' : 'inbound';
      const senderKey = (senderIdStr || senderStr).trim().toLowerCase();
      const finalId =
        stableId || `wx:${tsSec ?? 0}:${computeWechatContentHash(`${direction}\0${senderKey}\0${text}`)}`;
      if (seenWechatFinalIds.has(finalId)) continue;
      seenWechatFinalIds.add(finalId);
      if (!stableId) {
        const contentKey = `${occurredAt}\0${direction}\0${senderStr.trim()}\0${contentHash}`;
        if (seenWechatFinalContentKeys.has(contentKey)) continue;
        seenWechatFinalContentKeys.add(contentKey);
      }
      msgs.push({
        id: finalId,
        sender: senderStr,
        senderId: senderIdStr,
        text,
        occurredAt,
        direction,
        ...(attachment ? { attachments: [attachment] } : {}),
      });
    }
    msgs.sort(
      (a, b) =>
        compareIsoTimestampsAsc(a.occurredAt, b.occurredAt) ||
        compareStrings(a.id, b.id) ||
        compareStrings(a.text, b.text),
    );

    trace?.('final', msgs);
    // A shard watermark does not establish that an in-window body was read.
    // Keep old timestamps for lag diagnostics without treating empty history as current.
    const effectiveLatestTs = getLatestMessageUnixTs(msgs, latestHistoryTs < cutoffTs ? latestHistoryTs : 0);
    const metaStatus = String(hMeta?.status ?? '').trim();
    const previewOnly = msgs.length === 0 && Boolean(s.summary);
    // The terminal session event can be a system notice or media. It is
    // still a coverage gap, but does not prove that a text body was lost.
    const tailKind = /^(系统|system)$/i.test(s.last_msg_type) ? 'system'
      : /^(图片|圖片|视频|視頻|语音|語音|表情|文件|file|pdf|链接|連結|link|小程序|miniprogram|appmsg|image|video|voice|sticker)$/i.test(s.last_msg_type) ? 'media'
      : /^(文本|文字|text)$/i.test(s.last_msg_type) ? 'text' : null;
    const stillStale = (tailKind && sessionTs > effectiveLatestTs) || previewOnly ||
      (historyFailed && threadRecoveredByFts === 0) || isSessionStaleAfterMerge({
      sessionTs,
      effectiveLatestTs,
      metaStatus: history.newerSession && !sessionTs && tailKind ? '' : metaStatus,
      messageCount: msgs.length,
      cutoffTs,
    });
    // 逐会话核对只保留指纹和采集指标。读取器原始状态可能包含私密信息。
    if (stillStale) {
      const status = historyFailed ? 'history_unavailable'
        : previewOnly ? 'preview_only'
        : /unknown_shard/i.test(metaStatus) ? 'possibly_stale_unknown_shards'
        : 'possibly_stale';
      lagDiagnostics.push({
        ...diagnosticPeer,
        status,
        ...(tailKind ? { tailKind } : {}),
        sessionLastAt: sessionTs > 0 ? normalizeIsoTimestamp(sessionTs, null) : null,
        historyLatestAt: latestHistoryTs > 0 ? normalizeIsoTimestamp(latestHistoryTs, null) : null,
        chatLatestAt: effectiveLatestTs > 0 ? normalizeIsoTimestamp(effectiveLatestTs, null) : null,
        lagSeconds: sessionTs > 0 && effectiveLatestTs > 0 ? Math.max(0, sessionTs - effectiveLatestTs) : null,
        historyFailed,
        ftsAttempted: Boolean(triggerFts && activeFts),
        ftsFailed,
        ftsRecoveredMessages: threadRecoveredByFts,
        previewOnly,
      });
      if (!mixed && staleChats.length < 20) {
        staleChats.push(compact({
          chat: chatName || user,
          username: user,
          status,
          chatLatestAt: effectiveLatestTs > 0 ? normalizeIsoTimestamp(effectiveLatestTs, null) : undefined,
          sessionLastAt: sessionTs > 0 ? normalizeIsoTimestamp(sessionTs, null) : undefined,
        }));
      }
    }

    if (previewOnly) {
      msgs.push({
        id: String(s.timestamp ?? 'summary'),
        sender: chatName,
        senderId: user,
        text: String(s.summary).slice(0, 300),
        fromSessionSummary: true,
        occurredAt: sessionTsIso,
        direction: 'inbound',
      });
    }
    if (msgs.length === 0) continue;

    const latestOccurredAt = msgs[msgs.length - 1]?.occurredAt ?? sessionTsIso;
    conversations.push({
      channel: 'wechat',
      rawKey: `wx:${user}`,
      rawSourceRef: user,
      occurredAt: latestOccurredAt,
      direction: msgs.some(m => m.direction === 'inbound') ? 'inbound' : 'outbound',
      peerName: chatName || user,
      peerIds: [user],
      peerDomains: [],
      subject: chatName || '微信会话',
      messages: msgs,
      automated: false,
      isGroup: Boolean(s.is_group || user.endsWith('@chatroom')),
    });
  }

  if (daemonOwner && unifiedCachePath !== undefined) {
    retainDaemonSearchIds(conversations, unifiedCachePath, daemonSearch.ownerFingerprint);
  }
  const unknownShards = [...unknownShardSet].sort();
  if (unknownShards.length > 0) {
    if (ftsFallbackUsed && ftsRecoveredMessages > 0) {
      warnings.push(
        `wx reported unknown_shards [${unknownShards.join(', ')}]; recovered ${ftsRecoveredMessages} message(s) across ${ftsRecoveredThreads} thread(s) via read-only message_fts.db fallback, coverage remains partial`,
      );
    } else {
      warnings.push(
        `wx reported unknown_shards [${unknownShards.join(', ')}]; WeChat history coverage remains partial`,
      );
    }
  }
  const staleChatCount = lagDiagnostics.length;
  if (staleChatCount > 0) {
    warnings.push(`wx reported ${staleChatCount} stale chat(s) behind session.db after FTS merge`);
  }

  const limitedChatCount = limitDiagnostics.length;
  if (sessionsLimited) warnings.push('WeChat session list truncated before the window boundary');
  if (sourceErrors) warnings.push('WeChat reader reported partial source coverage');
  if (ignoredPreviews) warnings.push('WeChat reader returned previews without message bodies');
  if (limitedChatCount) warnings.push(`WeChat results reached the per-chat limit in ${limitedChatCount} session(s); coverage may be partial`);
  if (undatedMessages) warnings.push(`Skipped ${undatedMessages} WeChat message(s) without a valid timestamp`);
  if (identityHolds) warnings.push(`WeChat thread identity unavailable or mismatched for ${identityHolds} session(s)`);
  if (ftsFailures > 0) warnings.push(`WeChat FTS read unavailable for ${ftsFailures} session(s)`);
  if (daemonSearch?.failed) warnings.push(`WeChat daemon search unavailable for ${daemonSearch.failed} session(s)`);
  if (daemonSearch?.ambiguousSenders) warnings.push(`Skipped ${daemonSearch.ambiguousSenders} ambiguous WeChat sender(s)`);
  const stale = sessionsLimited || sourceErrors > 0 || ignoredPreviews > 0 || limitedChatCount > 0 || undatedMessages > 0 || identityHolds > 0 ||
    staleChatCount > 0 || unknownShards.length > 0 || ftsFailures > 0 ||
    Boolean(daemonSearch?.failed || daemonSearch?.ambiguousSenders);
  const meta = {
    stale,
    unknownShards,
    checkedChatCount: histories.length,
    ...(identityHolds ? { identityHolds } : {}),
    ...(sessionsLimited ? { sessionsLimited } : {}),
    ...(retriedCache ? { retriedCache } : {}),
    ...(newerSessionCount ? { newerSessionCount } : {}),
    ...(sourceErrors ? { sourceErrors } : {}),
    ...(ignoredPreviews ? { ignoredPreviews } : {}),
    ...(extraCalls ? { expansionCalls: extraCalls } : {}),
    ...(limitedChatCount ? { limitedChatCount, limitDiagnostics } : {}),
    ...(undatedMessages ? { undatedMessages } : {}),
    staleChatCount,
    staleChats,
    lagDiagnostics,
    ...(daemonSearch ? { daemonSearch } : {}),
    ftsFailureCount: ftsFailures,
    ftsFallbackUsed,
    ftsRecoveredThreads,
    ftsRecoveredMessages,
    ftsLatestTs,
    warnings: [...warnings],
  };

  return { items: conversations, warnings, localImages, pendingImages, meta };
}

export async function collectFeishuImChannel({ startDate, endDate, nowIso, env, execJson } = {}) {
  const warnings = [];
  const runJson = execJson ?? ((cmd, args, opts) => execCommandJson(cmd, args, opts));
  const selfOpenId = env?.MDN_SELF_FEISHU_USER_ID ?? FEISHU_SELF_OPEN_ID;
  const hermesDmChatId = env?.MDN_FEISHU_HERMES_DM_CHAT_ID ?? FEISHU_HERMES_DM_CHAT_ID;
  const startIso = formatOffsetIso(startDate, 480);
  const endIso = formatOffsetIso(endDate, 480);
  const baseArgs = [
    'im',
    '+messages-search',
    '--start',
    startIso,
    '--end',
    endIso,
    '--as',
    'user',
    '--format',
    'json',
    '--page-size',
    '50',
    '--no-reactions',
  ];

  const allMsgs = [];
  let pageToken = null;
  let truncated = false;
  const seenTokens = new Set();
  for (let page = 0; page < MAX_FEISHU_PAGES; page += 1) {
    const args = pageToken ? [...baseArgs, '--page-token', pageToken] : baseArgs;
    const parsed = await runJson('lark-cli', args, { env, timeoutMs: 180_000, retries: 1 });
    const data = parsed?.data;
    if (!parsed || parsed.ok === false || !data || typeof data !== 'object') {
      throw new Error('lark-cli im +messages-search returned error or invalid payload');
    }
    const items = Array.isArray(data.messages) ? data.messages : [];
    allMsgs.push(...items);
    const pagination = 'has_more' in data ? data : (parsed.meta ?? {});
    if (!pagination.has_more) break;
    pageToken = pagination.page_token;
    if (!pageToken || seenTokens.has(pageToken)) {
      throw new Error('lark-cli im +messages-search returned invalid pagination cursor');
    }
    if (page === MAX_FEISHU_PAGES - 1) {
      truncated = true;
      warnings.push(`feishu_im pagination truncated at MAX_FEISHU_PAGES=${MAX_FEISHU_PAGES}`);
      break;
    }
    seenTokens.add(pageToken);
  }

  const byChat = new Map();
  for (const m of allMsgs) {
    if (!m || typeof m !== 'object' || m.deleted) continue;
    const chatId = String(m.chat_id ?? '').trim();
    if (!chatId || (hermesDmChatId && chatId === hermesDmChatId)) continue;
    const sender = m.sender ?? {};
    const senderType = sender.sender_type;
    const senderId = String(sender.id ?? '');
    if (senderType && senderType !== 'user') continue;
    if (senderId.startsWith('cli_')) continue;
    if (!byChat.has(chatId)) byChat.set(chatId, []);
    byChat.get(chatId).push(m);
  }

  const conversations = [];
  const sortedChatEntries = [...byChat.entries()].sort((a, b) => compareStrings(a[0], b[0]));
  for (const [chatId, rawArr] of sortedChatEntries) {
    const sortedDecorated = rawArr
      .map(m => ({
        m,
        ts: normalizeIsoTimestamp(m.create_time, ''),
        id: String(m.message_id ?? m.id ?? '').trim(),
        contentKey: extractRawContentComparable(m.content),
      }))
      .sort(
        (a, b) =>
          compareIsoTimestampsAsc(a.ts, b.ts) ||
          compareStrings(a.id, b.id) ||
          compareStrings(a.contentKey, b.contentKey),
      );
    const seenMsgIds = new Set();
    const arr = [];
    for (const entry of sortedDecorated) {
      if (entry.id) {
        if (seenMsgIds.has(entry.id)) continue;
        seenMsgIds.add(entry.id);
      }
      arr.push(entry.m);
    }

    let chatName = '';
    for (const m of arr) {
      const candidateName = String(m.chat_name ?? '').trim();
      if (candidateName) {
        chatName = candidateName;
        break;
      }
    }

    const partnerSet = new Set();
    const peerIdSet = new Set([chatId]);
    for (const m of arr) {
      const s = m.sender ?? {};
      const sid = String(s.id ?? '').trim();
      const sname = String(s.name ?? '').trim();
      if (sid && sid !== selfOpenId) {
        peerIdSet.add(sid);
        if (sname) partnerSet.add(sname);
      }
    }
    const partners = [...partnerSet].sort();
    const peerIds = [...peerIdSet].sort();

    let displayName = chatName;
    if (!displayName) {
      displayName = partners[0] ? `飞书单聊·${partners[0]}` : '飞书单聊';
    } else if (partners.length > 0) {
      displayName = `${chatName}（${partners.slice(0, 4).join('、')}）`;
    }

    const recent = arr.slice(-FEISHU_TOP_N_MSG);
    const msgs = [];
    for (const m of recent) {
      const s = m.sender ?? {};
      const sid = String(s.id ?? '');
      const isSelf = Boolean(selfOpenId) && sid === selfOpenId;
      let content = m.content ?? '';
      if (typeof content === 'string') {
        try {
          const parsedContent = JSON.parse(content);
          if (parsedContent && typeof parsedContent.text === 'string') {
            content = parsedContent.text;
          }
        } catch {
          // Plain text content
        }
      } else if (content && typeof content === 'object' && typeof content.text === 'string') {
        content = content.text;
      }
      const text = normalizeRichMessageTags(content);
      if (!text) continue;
      msgs.push({
        id: String(m.message_id ?? m.id ?? m.create_time ?? ''),
        sender: String(s.name || (isSelf ? '我方' : '对方')),
        senderId: sid,
        text,
        occurredAt: normalizeIsoTimestamp(m.create_time, ''),
        direction: isSelf ? 'outbound' : 'inbound',
      });
    }
    if (msgs.length === 0) continue;
    msgs.sort(
      (a, b) =>
        compareIsoTimestampsAsc(a.occurredAt, b.occurredAt) ||
        compareStrings(a.id, b.id) ||
        compareStrings(a.text, b.text),
    );

    conversations.push({
      channel: 'feishu_im',
      rawKey: `fs:${chatId}`,
      rawSourceRef: chatId,
      occurredAt: msgs[msgs.length - 1].occurredAt || nowIso,
      direction: msgs.some(m => m.direction === 'inbound') ? 'inbound' : 'outbound',
      peerName: displayName,
      partnerNames: partners,
      peerIds,
      peerDomains: [],
      subject: chatName || partners[0] || '飞书会话',
      messages: msgs,
      automated: false,
      isGroup:
        arr.some(m => m?.chat_type === 'group' || m?.chat_type === 'topic') ||
        (Boolean(chatName) && !arr.every(m => m?.chat_type === 'p2p')),
    });
  }

  return { items: conversations, warnings, meta: { complete: !truncated, truncated } };
}

export async function collectFeishuMailChannel({ startDate, endDate, startMs, endMs, nowIso, env, execJson } = {}) {
  const warnings = [];
  let truncated = false;
  let missingMessageDetails = 0;
  const runJson = execJson ?? ((cmd, args, opts) => execCommandJson(cmd, args, opts));
  const filterJson = JSON.stringify({
    time_range: {
      start_time: formatOffsetIso(startDate, 480),
      end_time: formatOffsetIso(new Date(endDate.getTime() + 1000), 480),
    },
  });
  const listed = new Map();
  for (const [folder, direction] of [
    ['SENT', 'outbound'],
    ['INBOX', 'inbound'],
  ]) {
    let pageToken = null;
    const seenTokens = new Set();
    for (let page = 0; page < MAX_MAIL_PAGES; page += 1) {
      const args = [
        'mail',
        '+triage',
        '--as',
        'user',
        '--format',
        'json',
        '--max',
        '100',
        '--folder',
        folder,
        '--filter',
        filterJson,
        ...(pageToken ? ['--page-token', pageToken] : []),
      ];
      const resp = await runJson('lark-cli', args, { env, timeoutMs: 90_000, retries: 1 });
      if (!resp || resp.ok === false || resp.error) {
        throw new Error(`lark-cli mail +triage (${folder}) failed`);
      }
      const messages = Array.isArray(resp.messages)
        ? resp.messages
        : Array.isArray(resp.data?.messages)
          ? resp.data.messages
          : null;
      if (!messages) {
        throw new Error(`lark-cli mail +triage (${folder}) returned incomplete list`);
      }
      for (const item of messages) {
        if (item?.message_id && !listed.has(item.message_id)) {
          listed.set(item.message_id, direction);
        }
      }
      const hasMore = Boolean(resp.has_more ?? resp.data?.has_more);
      if (!hasMore) break;
      pageToken = resp.page_token ?? resp.data?.page_token;
      if (!pageToken || seenTokens.has(pageToken)) {
        throw new Error(`lark-cli mail +triage (${folder}) invalid pagination cursor`);
      }
      if (page === MAX_MAIL_PAGES - 1) {
        truncated = true;
        warnings.push(`feishu_mail (${folder}) pagination truncated at MAX_MAIL_PAGES=${MAX_MAIL_PAGES}`);
        break;
      }
      seenTokens.add(pageToken);
    }
  }

  const ids = [...listed.keys()].sort();
  const threadRecords = new Map();
  for (let offset = 0; offset < ids.length; offset += 20) {
    const batch = ids.slice(offset, offset + 20);
    const resp = await runJson(
      'lark-cli',
      ['mail', '+messages', '--as', 'user', '--html=false', '--format', 'json', '--message-ids', batch.join(',')],
      { env, timeoutMs: 90_000, retries: 1 },
    );
    const messages = resp?.data?.messages ?? resp?.messages ?? [];
    if (!Array.isArray(messages)) {
      throw new Error('lark-cli mail +messages returned invalid payload');
    }
    const returnedIds = new Set(messages.map(m => m?.message_id).filter(Boolean));
    for (const expectedId of batch) {
      if (!returnedIds.has(expectedId)) {
        missingMessageDetails += 1;
        warnings.push(`feishu_mail +messages missing detail for ${expectedId}`);
      }
    }
    for (const m of messages) {
      if (!m?.message_id) continue;
      const occurredAt = normalizeIsoTimestamp(m.internal_date, nowIso);
      const occurredMs = Date.parse(occurredAt);
      if (Number.isFinite(occurredMs) && (occurredMs < startMs || occurredMs > endMs + 1000)) {
        continue;
      }
      const direction = listed.get(m.message_id) ?? 'inbound';
      const fromAddr = m.head_from?.mail_address ? [String(m.head_from.mail_address)] : [];
      const fromName = String(m.head_from?.name ?? '').trim();
      const recipientList = [];
      const recipientNames = [];
      for (const field of ['to', 'cc']) {
        for (const a of m[field] ?? []) {
          if (a?.mail_address) recipientList.push(String(a.mail_address));
          if (a?.name && !(a.mail_address || '').endsWith('@mandonothing.com')) {
            recipientNames.push(String(a.name).trim());
          }
        }
      }
      const { emails: senders } = extractEmailsAndNames(fromAddr);
      const { emails: recipients } = extractEmailsAndNames(recipientList);
      const subject = String(m.subject ?? '').trim();
      const body = stripAuthoredEmailBody(m.body_plain_text ?? '');
      const automated = isBulkEmail({ senders, subject, body });
      const threadKey = String(m.thread_id || m.message_id);
      const externalEmails = direction === 'outbound'
        ? recipients.filter(e => !e.endsWith('@mandonothing.com'))
        : senders;
      const peerLabelRaw =
        (direction === 'outbound' ? recipientNames[0] : fromName) ||
        (externalEmails[0] ? externalEmails[0].split('@')[0] : '') ||
        subject ||
        '飞书邮件联系人';

      if (!threadRecords.has(threadKey)) threadRecords.set(threadKey, []);
      threadRecords.get(threadKey).push({
        id: String(m.message_id),
        occurredAt,
        direction,
        peerLabelRaw,
        peerEmails: [...senders, ...externalEmails],
        subject,
        automated,
        message: {
          id: String(m.message_id),
          sender: fromName || senders[0] || '发件人',
          senderId: senders[0] || '',
          text: `${subject ? `[主题] ${subject} ` : ''}${body}`.trim(),
          occurredAt,
          direction,
        },
      });
    }
  }

  const conversations = [];
  for (const [threadKey, rawRecs] of [...threadRecords.entries()].sort((a, b) => compareStrings(a[0], b[0]))) {
    rawRecs.sort(
      (a, b) =>
        compareIsoTimestampsAsc(a.occurredAt, b.occurredAt) ||
        compareStrings(a.id, b.id) ||
        compareStrings(a.message.text, b.message.text),
    );
    const seenIds = new Set();
    const recs = [];
    for (const rec of rawRecs) {
      if (rec.id && seenIds.has(rec.id)) continue;
      if (rec.id) seenIds.add(rec.id);
      recs.push(rec);
    }
    if (recs.length === 0) continue;
    const first = recs[0];
    const last = recs[recs.length - 1];
    const allPeerEmails = [...new Set(recs.flatMap(r => r.peerEmails).filter(Boolean))].sort();
    conversations.push({
      channel: 'feishu_mail',
      rawKey: `fmail:${threadKey}`,
      rawSourceRef: threadKey,
      occurredAt: last.occurredAt,
      direction: recs.some(r => r.direction === 'inbound') ? 'inbound' : 'outbound',
      peerName: first.peerLabelRaw,
      peerIds: allPeerEmails,
      peerDomains: extractDomainsFromEmails(allPeerEmails),
      subject: recs.find(r => r.subject)?.subject || '飞书邮件主题',
      messages: recs.map(r => r.message),
      automated: recs.every(r => r.automated),
    });
  }

  return {
    items: conversations,
    warnings,
    meta: {
      complete: !truncated && missingMessageDetails === 0,
      truncated,
      missingMessageDetails,
    },
  };
}

export async function collectGmailChannel({ startDate, endDate, startMs, endMs, nowIso, env, execJson } = {}) {
  const warnings = [];
  let truncated = false;
  let metadataFailures = 0;
  let fullBodyFailures = 0;
  const runJson = execJson ?? ((cmd, args, opts) => execCommandJson(cmd, args, opts));
  const bridge = process.env.MDN_GWS_BRIDGE || DEFAULT_GWS_BRIDGE_PATH;
  const gmailCall = (methodParts, params) =>
    runJson(
      'python3',
      [bridge, 'gmail', 'users', ...methodParts, '--params', JSON.stringify({ userId: 'me', ...params })],
      { env, timeoutMs: 90_000, retries: 2 },
    );

  const profile = await gmailCall(['getProfile'], {});
  const mailbox = String(profile?.emailAddress ?? '').trim().toLowerCase();
  if (!mailbox) {
    throw new Error('Gmail getProfile failed to confirm mailbox address');
  }

  const afterSec = Math.floor(startDate.getTime() / 1000) - 1;
  const beforeSec = Math.floor(endDate.getTime() / 1000) + 1;
  const gmailQueries = [
    `in:sent after:${afterSec} before:${beforeSec} -in:spam -in:trash -in:drafts`,
    `after:${afterSec} before:${beforeSec} -in:spam -in:trash -in:drafts -category:promotions -category:social -category:forums -from:notifications@github.com -from:noreply@github.com`,
  ];
  const fetchedIds = new Set();
  const messageIds = [];

  for (const query of gmailQueries) {
    let pageToken = null;
    const seenTokens = new Set();
    for (let page = 0; page < MAX_MAIL_PAGES; page += 1) {
      const resp = await gmailCall(['messages', 'list'], {
        q: query,
        maxResults: 100,
        ...(pageToken ? { pageToken } : {}),
      });
      const listItems = Array.isArray(resp?.messages)
        ? resp.messages
        : resp?.resultSizeEstimate === 0
          ? []
          : null;
      if (!listItems) {
        throw new Error('Gmail messages list returned incomplete payload');
      }

      for (const item of listItems) {
        const mid = String(item?.id ?? '');
        if (!mid || fetchedIds.has(mid)) continue;
        fetchedIds.add(mid);
        messageIds.push(mid);
      }

      pageToken = resp.nextPageToken;
      if (!pageToken) break;
      if (seenTokens.has(pageToken)) {
        throw new Error('Gmail messages list returned invalid pagination cursor');
      }
      if (page === MAX_MAIL_PAGES - 1) {
        truncated = true;
        warnings.push(`gmail pagination truncated at MAX_MAIL_PAGES=${MAX_MAIL_PAGES}`);
        break;
      }
      seenTokens.add(pageToken);
    }
  }

  // Phase 1: Metadata-first fetch in bounded batches (fault-tolerant per message so 1 bad message never kills Gmail,
  // while explicitly surfacing any failed/incomplete detail in meta.complete = false so receipts fail closed!)
  const metadataRaw = await mapInBatches(messageIds, GMAIL_FETCH_CONCURRENCY, async mid => {
    try {
      const msg = await gmailCall(['messages', 'get'], {
        id: mid,
        format: 'metadata',
        metadataHeaders: GMAIL_METADATA_HEADERS,
      });
      if (msg?.id !== mid || !msg?.payload) {
        metadataFailures += 1;
        warnings.push(`gmail metadata incomplete for ${mid}`);
        return null;
      }
      return msg;
    } catch (err) {
      metadataFailures += 1;
      warnings.push(`gmail metadata skipped (${mid}): ${err instanceof Error ? err.message.slice(0, 120) : 'error'}`);
      return null;
    }
  });
  const metadataMsgs = metadataRaw.filter(Boolean);

  const survivingIds = [];
  for (const msg of metadataMsgs) {
    const labels = new Set(msg.labelIds ?? []);
    if (labels.has('DRAFT') || labels.has('SPAM') || labels.has('TRASH') || labels.has('CHAT')) {
      continue;
    }
    const occurredAt = normalizeIsoTimestamp(msg.internalDate, nowIso);
    const occurredMs = Date.parse(occurredAt);
    if (Number.isFinite(occurredMs) && (occurredMs < startMs || occurredMs > endMs + 1000)) {
      continue;
    }
    const headers = {};
    for (const h of msg.payload.headers ?? []) {
      if (h?.name) headers[String(h.name).toLowerCase()] = String(h.value ?? '');
    }
    const subject = String(headers.subject ?? '').trim();
    const fromInfo = extractEmailsAndNames([headers.from ?? '']);
    if (!labels.has('SENT') && isBulkEmail({ senders: fromInfo.emails, subject, headers, body: '' })) {
      continue;
    }
    survivingIds.push(msg.id);
  }

  // Phase 2: Fetch full bodies ONLY for surviving non-bulk in-window emails (fault-tolerant per message)
  const fullRaw = await mapInBatches(survivingIds, GMAIL_FETCH_CONCURRENCY, async mid => {
    try {
      const msg = await gmailCall(['messages', 'get'], { id: mid, format: 'full' });
      if (msg?.id !== mid || !msg?.payload) {
        fullBodyFailures += 1;
        warnings.push(`gmail full body incomplete for ${mid}`);
        return null;
      }
      return msg;
    } catch (err) {
      fullBodyFailures += 1;
      warnings.push(`gmail full body skipped (${mid}): ${err instanceof Error ? err.message.slice(0, 120) : 'error'}`);
      return null;
    }
  });
  const fullMsgs = fullRaw.filter(Boolean);

  const threadRecords = new Map();
  for (const msg of fullMsgs) {
    const mid = String(msg.id);
    const labels = new Set(msg.labelIds ?? []);
    if (labels.has('DRAFT') || labels.has('SPAM') || labels.has('TRASH') || labels.has('CHAT')) {
      continue;
    }
    const occurredAt = normalizeIsoTimestamp(msg.internalDate, nowIso);
    const occurredMs = Date.parse(occurredAt);
    if (Number.isFinite(occurredMs) && (occurredMs < startMs || occurredMs > endMs + 1000)) {
      continue;
    }

    const headers = {};
    for (const h of msg.payload.headers ?? []) {
      if (h?.name) headers[String(h.name).toLowerCase()] = String(h.value ?? '');
    }
    const subject = String(headers.subject ?? '').trim();
    const body = extractGmailBody(msg.payload);
    const fromInfo = extractEmailsAndNames([headers.from ?? '']);
    const toInfo = extractEmailsAndNames([headers.to ?? '', headers.cc ?? '']);
    const direction = labels.has('SENT') ? 'outbound' : 'inbound';
    const externalEmails = direction === 'outbound'
      ? toInfo.emails.filter(e => e !== mailbox)
      : fromInfo.emails.filter(e => e !== mailbox);
    const automated = isBulkEmail({ senders: fromInfo.emails, subject, headers, body });
    const threadKey = String(msg.threadId || mid);
    const peerLabelRaw =
      (direction === 'inbound' ? fromInfo.names[0] : toInfo.names[0]) ||
      (externalEmails[0] ? externalEmails[0].split('@')[0] : '') ||
      subject ||
      'Gmail联系人';

    if (!threadRecords.has(threadKey)) threadRecords.set(threadKey, []);
    threadRecords.get(threadKey).push({
      id: mid,
      occurredAt,
      direction,
      peerLabelRaw,
      peerEmails: [...fromInfo.emails, ...externalEmails],
      subject,
      automated,
      message: {
        id: mid,
        sender: fromInfo.names[0] || fromInfo.emails[0] || '发件人',
        senderId: fromInfo.emails[0] || '',
        text: `${subject ? `[主题] ${subject} ` : ''}${body}`.trim(),
        occurredAt,
        direction,
      },
    });
  }

  const conversations = [];
  for (const [threadKey, rawRecs] of [...threadRecords.entries()].sort((a, b) => compareStrings(a[0], b[0]))) {
    rawRecs.sort(
      (a, b) =>
        compareIsoTimestampsAsc(a.occurredAt, b.occurredAt) ||
        compareStrings(a.id, b.id) ||
        compareStrings(a.message.text, b.message.text),
    );
    const seenIds = new Set();
    const recs = [];
    for (const rec of rawRecs) {
      if (rec.id && seenIds.has(rec.id)) continue;
      if (rec.id) seenIds.add(rec.id);
      recs.push(rec);
    }
    if (recs.length === 0) continue;
    const first = recs[0];
    const last = recs[recs.length - 1];
    const allPeerEmails = [...new Set(recs.flatMap(r => r.peerEmails).filter(Boolean))].sort();
    conversations.push({
      channel: 'gmail',
      rawKey: `gmail:${threadKey}`,
      rawSourceRef: threadKey,
      occurredAt: last.occurredAt,
      direction: recs.some(r => r.direction === 'inbound') ? 'inbound' : 'outbound',
      peerName: first.peerLabelRaw,
      peerIds: allPeerEmails,
      peerDomains: extractDomainsFromEmails(allPeerEmails),
      subject: recs.find(r => r.subject)?.subject || 'Gmail邮件主题',
      messages: recs.map(r => r.message),
      automated: recs.every(r => r.automated),
    });
  }

  return {
    items: conversations,
    warnings,
    meta: {
      complete: !truncated && metadataFailures === 0 && fullBodyFailures === 0 &&
        metadataMsgs.length === messageIds.length && fullMsgs.length === survivingIds.length,
      truncated,
      metadataFailures,
      fullBodyFailures,
      listedCount: messageIds.length,
      survivingCount: survivingIds.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Fixture Normalization (Zero External CLI Calls)
// ---------------------------------------------------------------------------

function normalizeFixtureConversation(raw, fallbackChannel, nowIso) {
  const channel = raw.channel ?? fallbackChannel;
  const messagesRaw = Array.isArray(raw.messages) && raw.messages.length > 0
    ? raw.messages
    : [
        {
          id: String(raw.messageId ?? raw.id ?? raw.sourceId ?? 'm1'),
          sender: String(raw.sender ?? raw.peerName ?? raw.fromName ?? ''),
          senderId: String(raw.senderId ?? raw.fromAddress ?? ''),
          text: String(raw.text ?? raw.body ?? raw.summary ?? raw.subject ?? '').trim(),
          occurredAt: normalizeIsoTimestamp(raw.occurredAt ?? raw.timestamp, nowIso),
          direction: raw.direction ?? 'inbound',
        },
      ];
  const messages = messagesRaw.map((m, idx) =>
    typeof m === 'string'
      ? {
          id: `m${idx + 1}`,
          sender: String(raw.peerName ?? ''),
          senderId: '',
          text: m,
          occurredAt: normalizeIsoTimestamp(raw.occurredAt ?? raw.timestamp, nowIso),
          direction: raw.direction ?? 'inbound',
        }
      : {
          ...(m.fromSessionSummary ? { fromSessionSummary: true } : {}),
          id: String(m.id ?? m.message_id ?? `m${idx + 1}`),
          sender: String(m.sender ?? m.from ?? raw.peerName ?? ''),
          senderId: String(m.senderId ?? m.sender_id ?? ''),
          text: String(m.text ?? m.content ?? m.body ?? '').trim(),
          occurredAt: normalizeIsoTimestamp(m.occurredAt ?? m.timestamp ?? raw.occurredAt, nowIso),
          direction: m.direction ?? (m.is_self ? 'outbound' : 'inbound'),
        },
  );

  const rawKey =
    raw.rawKey ??
    (channel === 'wechat'
      ? `wx:${raw.username ?? raw.peerId ?? raw.id ?? raw.peerName ?? 'unknown'}`
      : channel === 'feishu_im'
        ? `fs:${raw.chatId ?? raw.chat_id ?? raw.id ?? 'unknown'}`
        : channel === 'feishu_mail'
          ? `fmail:${raw.threadId ?? raw.thread_id ?? raw.messageId ?? raw.id ?? 'unknown'}`
          : `gmail:${raw.threadId ?? raw.thread_id ?? raw.messageId ?? raw.id ?? 'unknown'}`);

  const senderAddresses = Array.isArray(raw.senderAddresses)
    ? raw.senderAddresses
    : raw.fromAddress
      ? [raw.fromAddress]
      : raw.from
        ? extractEmailsAndNames([raw.from]).emails
        : [];
  const recipientAddresses = Array.isArray(raw.recipientAddresses)
    ? raw.recipientAddresses
    : raw.to
      ? extractEmailsAndNames([raw.to]).emails
      : [];
  const peerIds = [
    ...new Set([
      ...(Array.isArray(raw.peerIds) ? raw.peerIds : []),
      ...(raw.username ? [raw.username] : []),
      ...(raw.peerId ? [raw.peerId] : []),
      ...(raw.chatId ? [raw.chatId] : []),
      ...senderAddresses,
      ...recipientAddresses,
    ].filter(Boolean).map(String)),
  ];
  const peerDomains = [
    ...new Set([
      ...(Array.isArray(raw.peerDomains) ? raw.peerDomains : []),
      ...extractDomainsFromEmails([...senderAddresses, ...recipientAddresses]),
    ].filter(Boolean)),
  ];
  const subject = String(raw.subject ?? raw.chatName ?? raw.peerName ?? '').trim();
  const bodyJoined = messages.map(m => m.text).join(' ');
  const headers = raw.headers && typeof raw.headers === 'object' ? raw.headers : {};
  const automated =
    Boolean(raw.automated) ||
    ((channel === 'feishu_mail' || channel === 'gmail') &&
      isBulkEmail({ senders: senderAddresses, subject, headers, body: bodyJoined }));

  return {
    channel,
    rawKey,
    rawSourceRef: String(raw.rawSourceRef ?? raw.threadId ?? raw.chatId ?? raw.username ?? raw.id ?? rawKey),
    occurredAt: normalizeIsoTimestamp(raw.occurredAt ?? messages[messages.length - 1]?.occurredAt, nowIso),
    direction: raw.direction ?? (messages.some(m => m.direction === 'inbound') ? 'inbound' : 'outbound'),
    peerName: String(raw.peerName ?? raw.chatName ?? raw.fromName ?? subject ?? '外部联系人'),
    partnerNames: Array.isArray(raw.partnerNames) ? raw.partnerNames : [],
    peerIds,
    peerDomains,
    subject: subject || String(raw.peerName ?? '沟通记录'),
    messages,
    automated,
    isGroup: Boolean(
      raw.isGroup ||
        raw.is_group ||
        raw.chat_type === 'group' ||
        (channel === 'wechat' && String(raw.username ?? raw.peerId ?? '').endsWith('@chatroom')),
    ),
  };
}

// ---------------------------------------------------------------------------
// Layer 1: Overrides, Frozen Known Contacts & Hard-Excluded Rules
// ---------------------------------------------------------------------------

async function loadOptionalJson(filePath) {
  if (!filePath) return null;
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

// A damaged ownership file must not turn a private conversation back into a lead.
export async function loadTriageOverrides(filePath = DEFAULT_OVERRIDES_PATH) {
  if (filePath === null) return {};
  let entries;
  try {
    entries = JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    // A fresh installation has neither file. Once configured, the local .required
    // marker prevents a missing policy from silently restoring automatic routing.
    if (error.code === 'ENOENT' && filePath === DEFAULT_OVERRIDES_PATH) {
      try {
        statSync(filePath + '.required');
      } catch (markerError) {
        if (markerError.code === 'ENOENT') return {};
      }
    }
    throw new Error('unreadable_triage_overrides');
  }
  if (!entries || Array.isArray(entries) || typeof entries !== 'object') throw new Error('invalid_triage_overrides');
  for (const [key, rule] of Object.entries(entries)) {
    if (!key.startsWith('wx:')) continue;
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw new Error('invalid_wechat_override');
    if (!('wechatScope' in rule) && !('personalMessageHashes' in rule)) continue;
    if (!/^wx:[^\s]+$/u.test(key) || !['personal', 'mixed'].includes(rule.wechatScope)
      || ('personalMessageHashes' in rule && (!Array.isArray(rule.personalMessageHashes)
        || rule.personalMessageHashes.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))))) {
      throw new Error('invalid_wechat_override');
    }
  }
  return entries;
}

function normalizeNameForMatch(value) {
  let s = String(value ?? '').trim();
  if (/^A{2,}/i.test(s)) {
    s = s.replace(/^[A-Za-z]{1,6}[\s._-]*/, '');
  }
  return s.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
}

function mapLegacyRelToClass(rawRel, why = '') {
  const rel = String(rawRel ?? '').trim().toLowerCase();
  if (VALID_RELATIONSHIP_CLASSES.has(rel)) return rel;
  if (rel === 'known') {
    return /服务|客服|物业|律师|法务/i.test(why) ? 'service' : 'personal';
  }
  if (rel === 'spam' || rel === 'promo' || rel === 'marketing') return 'ads';
  if (rel === 'friend' || rel === 'family') return 'personal';
  if (rel === 'colleague' || rel === 'team') return 'internal';
  if (rel === 'vendor' || rel === 'partner' || rel === 'supplier') return 'vendor_partner';
  if (rel === 'client' || rel === 'customer') return 'existing_client';
  return 'ads';
}

function stripToCoreText(raw) {
  return String(raw ?? '')
    .replace(/[\s\p{P}\p{S}\p{Extended_Pictographic}\uFE0F\u200D]+/gu, '')
    .trim();
}

export function evaluatePreEscalationNoiseGuard(
  conv,
  { oppVal = null, deliveryVal = null, proposedNextAction = null, relationshipClass = null } = {},
) {
  const subject = String(conv?.subject ?? '').trim();
  const peerName = String(conv?.peerName ?? '').trim();
  const msgText = (conv?.messages ?? [])
    .map(m => String(m?.text ?? '').trim())
    .filter(Boolean)
    .join(' ');
  const bodyText = msgText || String(conv?.topicSummary ?? '').trim();
  const titleText = [subject, peerName].filter(Boolean).join(' ');
  const allText = `${titleText} ${bodyText}`.trim();
  const SELF_MEMO_PEER_RE =
    /^(?:飞书单聊[·\s-]*)?(?:文件传输助手|File\s*Transfer|我的笔记|个人备忘|个人笔记|随手记|备忘录)$/i;

  if (SELF_MEMO_PEER_RE.test(peerName) || SELF_MEMO_PEER_RE.test(subject)) {
    return {
      isNoise: true,
      triageState: 'archived_noise',
      reasonCode: 'self_memo_or_file_transfer_noise',
      classification: {
        relationshipClass: 'personal',
        sellerSide: false,
        actionableSales: false,
        confidence: 96,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageState: 'archived_noise',
        triageReason: '预升级零噪音门禁：个人笔记/文件传输备忘会话，直接归档为 archived_noise',
      },
    };
  }

  const hasInboundMessage =
    !Array.isArray(conv?.messages) ||
    conv.messages.length === 0 ||
    conv.messages.some(m => m?.direction === 'inbound');
  const isUnmatchedNonClientClass = ['unknown', 'personal', 'ambiguous', 'internal', 'service', ''].includes(
    String(relationshipClass ?? ''),
  );
  if (
    !hasInboundMessage &&
    conv?.direction === 'outbound' &&
    isUnmatchedNonClientClass &&
    !proposedNextAction &&
    (typeof oppVal !== 'number' || oppVal < 0.25) &&
    (typeof deliveryVal !== 'number' || deliveryVal < 0.20)
  ) {
    return {
      isNoise: true,
      triageState: 'archived_noise',
      reasonCode: 'self_memo_or_outbound_only_noise',
      classification: {
        relationshipClass: 'personal',
        sellerSide: false,
        actionableSales: false,
        confidence: 93,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageState: 'archived_noise',
        triageReason: '预升级零噪音门禁：无对端回复且未命中客户主体的单向发送/个人备忘，直接归档为 archived_noise',
      },
    };
  }

  if (AUTH_VERIFICATION_NOISE_RE.test(allText)) {
    return {
      isNoise: true,
      triageState: 'archived_noise',
      reasonCode: 'auth_login_verification_noise',
      classification: {
        relationshipClass: 'service',
        sellerSide: false,
        actionableSales: false,
        confidence: 95,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageState: 'archived_noise',
        triageReason: '预升级零噪音门禁：自动登录/Passkey/验证码通知，直接归档为 archived_noise',
      },
    };
  }

  if (BROADCAST_NEWS_DIGEST_RE.test(allText)) {
    return {
      isNoise: true,
      triageState: 'archived_noise',
      reasonCode: 'broadcast_news_digest_noise',
      classification: {
        relationshipClass: 'service',
        sellerSide: false,
        actionableSales: false,
        confidence: 94,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageState: 'archived_noise',
        triageReason: '预升级零噪音门禁：行业速览/早报等群发资讯广播，直接归档为 archived_noise',
      },
    };
  }

  if (THIRD_PARTY_DEV_QA_GROUP_RE.test(allText)) {
    return {
      isNoise: true,
      triageState: 'archived_noise',
      reasonCode: 'third_party_dev_qa_group_noise',
      classification: {
        relationshipClass: 'service',
        sellerSide: false,
        actionableSales: false,
        confidence: 94,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageState: 'archived_noise',
        triageReason: '预升级零噪音门禁：第三方开发者互助交流群问答，直接归档为 archived_noise',
      },
    };
  }

  const rawGroupPeerTitle =
    conv?.channel === 'feishu_im' &&
    subject &&
    peerName &&
    peerName.startsWith(`${subject}（`)
      ? subject
      : peerName;
  const groupTitleText = [subject, rawGroupPeerTitle].filter(Boolean).join(' ');
  const isExplicitOneToOne = conv?.isGroup === false || /^飞书单聊(?:·|$)/.test(peerName);
  const isGroupOrCommunityChat =
    conv?.isGroup === true ||
    ((conv?.channel === 'feishu_im' || conv?.channel === 'wechat') && !isExplicitOneToOne);
  if (isGroupOrCommunityChat && HARD_PUBLIC_COMMUNITY_GROUP_TITLE_RE.test(groupTitleText)) {
    return {
      isNoise: true,
      triageState: 'archived_noise',
      reasonCode: 'public_community_group_noise',
      classification: {
        relationshipClass: 'service',
        sellerSide: false,
        actionableSales: false,
        confidence: 95,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageState: 'archived_noise',
        triageReason: '预升级零噪音门禁：公开创作者/项目管理/社区交流群，直接归档为 archived_noise',
      },
    };
  }

  if (
    isGroupOrCommunityChat &&
    FAMILY_OR_LEISURE_GROUP_TITLE_RE.test(groupTitleText) &&
    !WORK_OR_CLIENT_GROUP_OVERRIDE_RE.test(groupTitleText)
  ) {
    return {
      isNoise: true,
      triageState: 'archived_noise',
      reasonCode: 'unmatched_community_or_lifestyle_group',
      classification: {
        relationshipClass: 'personal',
        sellerSide: false,
        actionableSales: false,
        confidence: 95,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageState: 'archived_noise',
        triageReason: '预升级零噪音门禁：家庭/亲友/运动休闲/生活社区群，直接归档为 archived_noise',
      },
    };
  }

  const hasCommercialKeyword = SALES_INTENT_RE.test(allText) || DELIVERY_FAULT_RE.test(allText);
  if (
    conv?.channel === 'wechat' &&
    conv?.isGroup !== true &&
    DIRECT_FAMILY_PEER_RE.test(peerName) &&
    !hasCommercialKeyword
  ) {
    return {
      isNoise: true,
      triageState: 'archived_noise',
      reasonCode: 'personal_family_contact_noise',
      classification: {
        relationshipClass: 'personal',
        sellerSide: false,
        actionableSales: false,
        confidence: 95,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageState: 'archived_noise',
        triageReason: '预升级零噪音门禁：直系亲属私人微信对话，非公司商务线索',
      },
    };
  }
  if (!hasCommercialKeyword && !proposedNextAction) {
    const distinctSubject =
      subject &&
      subject !== peerName &&
      !/^(?:飞书会话|wechat|feishu_im)$/i.test(subject) &&
      !(peerName && peerName.startsWith(`${subject}（`))
        ? subject
        : '';
    const effectiveText = distinctSubject ? `${distinctSubject} ${bodyText}`.trim() : bodyText.trim();
    const coreText = stripToCoreText(effectiveText);
    if (
      effectiveText.length > 0 &&
      (coreText.length === 0 || SHORT_ACK_ONLY_RE.test(coreText) || coreText.length <= 6)
    ) {
      return {
        isNoise: true,
        triageState: 'archived_noise',
        reasonCode: 'short_ack_or_emoji_noise',
        classification: {
          relationshipClass: 'personal',
          sellerSide: false,
          actionableSales: false,
          confidence: 92,
          classifierMode: 'deterministic_rule',
          proposedNextAction: undefined,
          triageState: 'archived_noise',
          triageReason: '预升级零噪音门禁：纯表情或极短无商业意图确认/寒暄消息，直接归档为 archived_noise',
        },
      };
    }
  }

  if (
    typeof oppVal === 'number' &&
    Number.isFinite(oppVal) &&
    typeof deliveryVal === 'number' &&
    Number.isFinite(deliveryVal)
  ) {
    // When Jev already read the full conversation and scored commercial/delivery signal < 0.18
    // on an unmatched/non-client contact with no actionable next step, do NOT let surface regex
    // keywords (like casual mentions of "方案" or "合同") override Jev and spam human approval cards.
    if (
      oppVal < 0.18 &&
      deliveryVal < 0.18 &&
      !proposedNextAction &&
      isUnmatchedNonClientClass
    ) {
      const normalizedRel =
        !relationshipClass || relationshipClass === 'unknown' || relationshipClass === 'ambiguous'
          ? 'personal'
          : relationshipClass;
      return {
        isNoise: true,
        triageState: 'archived_noise',
        reasonCode: 'low_signal_chatter_noise',
        classification: {
          relationshipClass: normalizedRel,
          sellerSide: false,
          actionableSales: false,
          confidence: 91,
          classifierMode: 'jev_structured',
          proposedNextAction: undefined,
          triageState: 'archived_noise',
          triageReason: `预升级零噪音门禁：未命中客户主体的低信号闲聊（opp=${oppVal.toFixed(2)}<0.18, delivery=${deliveryVal.toFixed(2)}<0.18），直接归档为 archived_noise`,
        },
      };
    }

    // For internal-only groups where Jev already read the full text and scored opp < 0.25 & delivery < 0.20,
    // casual colleague mentions of words like "合同" should not override Jev and spam approval cards.
    const hasExplicitCommercialAction =
      Boolean(proposedNextAction) ||
      (relationshipClass !== 'internal' && SALES_INTENT_RE.test(allText));
    if (
      oppVal < 0.25 &&
      deliveryVal < 0.20 &&
      !hasExplicitCommercialAction &&
      relationshipClass !== 'delivery_issue'
    ) {
      const normalizedRel =
        !relationshipClass || relationshipClass === 'unknown' || relationshipClass === 'ambiguous'
          ? 'personal'
          : relationshipClass;
      return {
        isNoise: true,
        triageState: 'archived_noise',
        reasonCode: 'low_signal_chatter_noise',
        classification: {
          relationshipClass: normalizedRel,
          sellerSide: false,
          actionableSales: false,
          confidence: 90,
          classifierMode: 'jev_structured',
          proposedNextAction: undefined,
          triageState: 'archived_noise',
          triageReason: `预升级零噪音门禁：低信号闲聊（opp=${oppVal.toFixed(2)}<0.25, delivery=${deliveryVal.toFixed(2)}<0.20 且无明确商务下一步），降级为 archived_noise`,
        },
      };
    }
  }

  return { isNoise: false, triageState: null, reasonCode: null, classification: null };
}

export function evaluateLayer1PreFilter(conv, { overrides = {}, knownContacts = {} } = {}) {
  // 1) Check manual overrides (exact rawKey or peerId match)
  const candidateOverrideKeys = [conv.rawKey];
  if (conv.channel === 'wechat') {
    for (const pid of conv.peerIds ?? []) candidateOverrideKeys.push(`wx:${pid}`);
  } else if (conv.channel === 'feishu_im') {
    for (const pid of conv.peerIds ?? []) candidateOverrideKeys.push(`fs:${pid}`);
  }
  for (const key of candidateOverrideKeys) {
    const ov = overrides?.[key];
    if (ov && typeof ov === 'object') {
      const rawRel = String(ov.rel ?? '').toLowerCase();
      if (rawRel === 'incrm') break; // Let Layer 2 live Foundry graph match it
      const mappedClass = mapLegacyRelToClass(ov.rel, ov.why);
      const isNonBusiness = NON_BUSINESS_CLASSES.has(mappedClass);
      return {
        matched: true,
        skipByDefault: isNonBusiness,
        reasonCode: 'override_rule',
        classification: {
          relationshipClass: mappedClass,
          sellerSide: !isNonBusiness && (mappedClass === 'lead' || mappedClass === 'existing_client'),
          actionableSales: !isNonBusiness && (mappedClass === 'lead' || mappedClass === 'existing_client'),
          confidence: 95,
          classifierMode: 'override_rule',
          triageReason: desensitizeIntakeText(`人工裁决规则命中：${ov.why || mappedClass}`, 220),
        },
      };
    }
  }

  // 1b) Hard-excluded WeChat system / official / service / folded accounts (defense-in-depth)
  if (conv.channel === 'wechat' && isWechatSystemOrServiceAccount(conv)) {
    return {
      matched: true,
      skipByDefault: true,
      reasonCode: 'wechat_system_or_service_account',
      classification: {
        relationshipClass: 'service',
        sellerSide: false,
        actionableSales: false,
        confidence: 95,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageState: 'archived_noise',
        triageReason: '硬规则过滤：微信系统号/服务号/公众号/折叠会话，非商务线索',
      },
    };
  }

  // 2) Check frozen known-contacts archive (by_wxid)
  const byWxid = knownContacts?.by_wxid && typeof knownContacts.by_wxid === 'object' ? knownContacts.by_wxid : knownContacts;
  if (conv.channel === 'wechat' && byWxid && typeof byWxid === 'object') {
    for (const pid of conv.peerIds ?? []) {
      const entry = byWxid[pid];
      if (entry && typeof entry === 'object' && entry.archive === true) {
        const mappedClass = mapLegacyRelToClass(entry.rel || 'known', entry.why || '');
        return {
          matched: true,
          skipByDefault: true,
          reasonCode: 'known_contacts_archived',
          classification: {
            relationshipClass: mappedClass,
            sellerSide: false,
            actionableSales: false,
            confidence: 95,
            classifierMode: 'override_rule',
            triageReason: desensitizeIntakeText(`已归档联系人快照命中：${entry.why || '非商务往来'}`, 220),
          },
        };
      }
    }
  }

  // 3) Hard-excluded internal colleagues & personal legal counsel
  const rawPeerCandidates = [
    conv.peerName,
    ...(conv.partnerNames ?? []),
    ...conv.messages.filter(m => m.direction === 'inbound').map(m => m.sender),
  ].filter(Boolean);

  for (const name of rawPeerCandidates) {
    const cleaned = String(name).replace(/^飞书单聊·/, '').trim();
    if (/^(?:文件传输助手|File\s*Transfer|我的笔记|个人备忘|个人笔记|随手记|备忘录)$/i.test(cleaned)) {
      return {
        matched: true,
        skipByDefault: true,
        reasonCode: 'self_memo_or_file_transfer_noise',
        classification: {
          relationshipClass: 'personal',
          sellerSide: false,
          actionableSales: false,
          confidence: 96,
          classifierMode: 'deterministic_rule',
          triageState: 'archived_noise',
          triageReason: '硬规则过滤：个人笔记/文件传输助手会话，非外部销售线索',
        },
      };
    }
    const norm = normalizeNameForMatch(cleaned);
    if (INTERNAL_COLLEAGUE_EXACT_NAMES.has(norm)) {
      return {
        matched: true,
        skipByDefault: true,
        reasonCode: 'hard_rule_internal_colleague',
        classification: {
          relationshipClass: 'internal',
          sellerSide: false,
          actionableSales: false,
          confidence: 95,
          classifierMode: 'deterministic_rule',
          triageReason: '硬规则过滤：内部同事日常沟通，非外部销售线索',
        },
      };
    }
    for (const excluded of EXCLUDED_CONTACT_NAMES) {
      if (cleaned.includes(excluded)) {
        return {
          matched: true,
          skipByDefault: true,
          reasonCode: 'hard_rule_excluded_contact',
          classification: {
            relationshipClass: 'service',
            sellerSide: false,
            actionableSales: false,
            confidence: 95,
            classifierMode: 'deterministic_rule',
            triageReason: '硬规则过滤：已排除法务/生活服务联系人，非销售线索',
          },
        };
      }
    }
  }

  // 4) Hard-excluded bulk / automated / verification / newsletter / billing notifications
  const allText = `${conv.subject ?? ''} ${conv.messages.map(m => m.text).join(' ')}`;
  const hasBulkSender = (conv.peerIds ?? []).some(id => {
    const lower = String(id).toLowerCase();
    if (!lower.includes('@')) return false;
    const domain = lower.split('@')[1] ?? '';
    return BULK_SENDER_RE.test(lower) || BULK_DOMAIN_RE.test(domain);
  });
  if (conv.automated || hasBulkSender || BULK_SUBJECT_RE.test(conv.subject ?? '')) {
    const isAd = /newsletter|webinar|unsubscribe|促销|优惠/i.test(allText);
    return {
      matched: true,
      skipByDefault: true,
      reasonCode: 'hard_rule_bulk_automated',
      classification: {
        relationshipClass: isAd ? 'ads' : 'service',
        sellerSide: false,
        actionableSales: false,
        confidence: 95,
        classifierMode: 'deterministic_rule',
        triageReason: '硬规则过滤：批量自动邮件/验证码/账单或平台系统通知',
      },
    };
  }

  const preEscalationNoise = evaluatePreEscalationNoiseGuard(conv);
  if (preEscalationNoise.isNoise) {
    return {
      matched: true,
      skipByDefault: true,
      reasonCode: preEscalationNoise.reasonCode,
      classification: preEscalationNoise.classification,
    };
  }

  return { matched: false, skipByDefault: false };
}

export function evaluateUnmatchedGroupPreFilter(conv, match = {}) {
  if (match?.matchedOrganization || match?.matchedOpportunity || match?.ambiguous) {
    return { matched: false, skipByDefault: false };
  }

  const rawPeerTitle =
    conv.channel === 'feishu_im' &&
    conv.subject &&
    typeof conv.peerName === 'string' &&
    conv.peerName.startsWith(`${conv.subject}（`)
      ? conv.subject
      : conv.peerName;
  const titleText = [conv.subject, rawPeerTitle].filter(Boolean).join(' ');
  const combinedText = `${titleText} ${(conv.messages ?? []).map(m => m.text).join(' ')}`;

  const isHardPublicCommunity = HARD_PUBLIC_COMMUNITY_GROUP_TITLE_RE.test(titleText);
  const matchesCommunityTitle = NON_LIFESTYLE_COMMUNITY_GROUP_TITLE_RE.test(titleText);
  const matchesLifestyleTitle = LIFESTYLE_GROUP_TITLE_RE.test(titleText);
  const hasWorkGroupOverride = WORK_OR_CLIENT_GROUP_OVERRIDE_RE.test(titleText);
  const matchesCommunityOrLifestyleTitle =
    isHardPublicCommunity ||
    matchesCommunityTitle ||
    (matchesLifestyleTitle && !hasWorkGroupOverride);
  if (!conv?.isGroup && !matchesCommunityOrLifestyleTitle) {
    return { matched: false, skipByDefault: false };
  }
  const isUnmatchedWechatNonSalesGroup =
    Boolean(conv?.isGroup) && conv.channel === 'wechat' && !STRONG_WECHAT_GROUP_SALES_RE.test(combinedText);

  if (!matchesCommunityOrLifestyleTitle && !isUnmatchedWechatNonSalesGroup) {
    return { matched: false, skipByDefault: false };
  }

  const isLifestyle = matchesLifestyleTitle && !matchesCommunityTitle && !isHardPublicCommunity;
  return {
    matched: true,
    skipByDefault: true,
    reasonCode: 'unmatched_community_or_lifestyle_group',
    classification: {
      relationshipClass: isLifestyle ? 'personal' : 'service',
      sellerSide: false,
      actionableSales: false,
      confidence: 90,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: matchesCommunityOrLifestyleTitle
        ? '硬规则过滤：未匹配建档组织的公开交流/生活/供应商群，非卖方商务线索'
        : '硬规则过滤：未匹配建档组织且无明确商务推进词的微信群聊，非卖方商务线索',
    },
  };
}

// ---------------------------------------------------------------------------
// Layer 2: Live Foundry Graph Entity Matching
// ---------------------------------------------------------------------------

function extractOrgSearchTokens(org) {
  const p = org.properties ?? org;
  const rawNames = organizationNames(p, { includeLegalName: true });

  const tokens = new Set();
  for (const raw of rawNames) {
    // Split multi-alias names separated by / or ｜ or （...）
    const parts = [raw, ...raw.split(/[/｜|]/g)];
    for (const part of parts) {
      const strippedParens = part.replace(/[（(][^）)]*[）)]/g, '').trim();
      const withoutLtd = strippedParens.replace(CORP_SUFFIX_RE, '').trim();
      const shortCore = withoutLtd.replace(CORP_SHORT_SUFFIX_RE, '').trim();
      const variants = [part, strippedParens, withoutLtd];
      if (/^[\u4e00-\u9fff]{2,}$/.test(shortCore)) {
        variants.push(shortCore);
      }
      for (const variant of variants) {
        const norm = normalizeNameForMatch(variant);
        if (!norm) continue;
        const hasCjk = /[\u4e00-\u9fff]/.test(norm);
        if ((hasCjk && norm.length >= 2) || (!hasCjk && norm.length >= 3)) {
          tokens.add(norm);
        }
      }
    }
  }
  return [...tokens];
}

function tokenMatchesText(token, haystackRaw, haystackNorm) {
  if (!token) return false;
  const hasCjk = /[\u4e00-\u9fff]/.test(token);
  if (hasCjk) {
    return haystackNorm.includes(token);
  }
  // ASCII/Latin token: require word boundary so "nova" doesn't match "innovation"
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(haystackRaw);
}

function pickBestActiveOpportunity(opportunities, searchRaw, searchNorm) {
  const active = opportunities.filter(opp => {
    const stage = (opp.properties ?? opp).stage;
    return !TERMINAL_OPP_STAGES.has(stage);
  });
  if (active.length === 0) return null;
  if (active.length === 1) return active[0];

  let best = null;
  let bestScore = 0;
  let tie = false;
  for (const opp of active) {
    const oppName = String((opp.properties ?? opp).name ?? '');
    const words = oppName
      .split(/[\s\-_/｜|（）()，,。.：:]+/)
      .map(w => normalizeNameForMatch(w))
      .filter(w => w.length >= 2);
    let score = 0;
    for (const w of words) {
      if (tokenMatchesText(w, searchRaw, searchNorm)) score += w.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = opp;
      tie = false;
    } else if (score > 0 && score === bestScore) {
      tie = true;
    }
  }
  return bestScore > 0 && !tie ? best : null;
}

export function matchFoundryEntity(conversation, graph) {
  const organizations = graph?.organizations ?? [];
  const persons = graph?.persons ?? [];
  const opportunities = graph?.opportunities ?? [];
  const personOrgIds = graph?.personOrgIds ?? new Map();
  const opportunityOrgIds = graph?.opportunityOrgIds ?? new Map();

  if (organizations.length === 0) {
    return {
      matchedOrganization: null,
      matchedOpportunity: null,
      matchedPerson: null,
      matchSource: 'no_graph',
      ambiguous: false,
      candidateOrgIds: [],
    };
  }

  const orgById = new Map();
  const orgTokens = new Map();
  for (const org of organizations) {
    const id = org.ref?.id ?? org.id;
    if (!id) continue;
    const confirmationState = (org.properties ?? org).confirmationState;
    if (confirmationState === 'superseded' || confirmationState === 'revoked') continue;
    orgById.set(id, org);
    orgTokens.set(id, extractOrgSearchTokens(org));
  }

  const oppsByOrgId = new Map();
  for (const opp of opportunities) {
    const oppId = opp.ref?.id ?? opp.id;
    const orgId =
      (opportunityOrgIds instanceof Map ? opportunityOrgIds.get(oppId) : opportunityOrgIds?.[oppId]) ??
      opp.organizationId ??
      opp.properties?.organizationId ??
      null;
    if (!orgId) continue;
    if (!oppsByOrgId.has(orgId)) oppsByOrgId.set(orgId, []);
    oppsByOrgId.get(orgId).push(opp);
  }

  const personById = new Map();
  for (const p of persons) {
    const pid = p.ref?.id ?? p.id;
    if (pid) personById.set(pid, p);
  }

  const peerHeaderRaw = [
    conversation.peerName,
    ...(conversation.partnerNames ?? []),
    conversation.subject,
    ...(conversation.peerDomains ?? []),
  ]
    .filter(Boolean)
    .join(' ');
  const peerHeaderNorm = normalizeNameForMatch(peerHeaderRaw);

  const fullTextRaw = `${peerHeaderRaw} ${(conversation.messages ?? []).map(m => m.text).join(' ')}`;
  const fullTextNorm = normalizeNameForMatch(fullTextRaw);

  // Tier-0: Authoritative Foundry Entity Resolution bindings (`entity_bindings` via `lookup_entity`)
  const entityBindings = graph?.entityBindings;
  if (entityBindings instanceof Map && entityBindings.size > 0) {
    const ch = String(conversation.channel ?? '').toLowerCase();
    const personKeys = [];
    for (const rawPid of conversation.peerIds ?? []) {
      const pid = String(rawPid ?? '').trim();
      if (!pid) continue;
      if (pid.includes('@') && !pid.endsWith('@chatroom')) personKeys.push(`email:${pid.toLowerCase()}`);
      else if (ch === 'wechat' || pid.startsWith('wxid_')) personKeys.push(`wechat:${pid}`);
      else if (ch === 'feishu_im') personKeys.push(`feishu_im:${pid}`);
    }
    const rawKey = String(conversation.rawKey ?? '').trim();
    if (rawKey.startsWith('wx:')) personKeys.push(`wechat:${rawKey.slice(3)}`);
    const peerNameLow = String(conversation.peerName ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (peerNameLow) personKeys.push(`peer:${peerNameLow}`);

    for (const k of personKeys) {
      const hit = entityBindings.get(`CrmPersonSource::${k}`);
      if (hit?.type === 'Person' && personById.has(hit.id)) {
        const matchedPerson = personById.get(hit.id);
        if (isIntermediaryPerson(matchedPerson)) continue;
        const linkedOrgIds = (personOrgIds instanceof Map ? personOrgIds.get(hit.id) : personOrgIds?.[hit.id]) ?? [];
        const validOrgIds = linkedOrgIds.filter(oid => isAutoBindableOrg(orgById.get(oid)));
        if (validOrgIds.length === 1) {
          const orgId = validOrgIds[0];
          const matchedOrganization = orgById.get(orgId);
          const matchedOpportunity = pickBestActiveOpportunity(oppsByOrgId.get(orgId) ?? [], fullTextRaw, fullTextNorm);
          return {
            matchedOrganization,
            matchedOpportunity,
            matchedPerson,
            matchSource: 'entity_resolution_person',
            ambiguous: false,
            candidateOrgIds: [orgId],
          };
        }
      }
    }

    const orgKeys = [];
    if (rawKey.startsWith('wx:') && rawKey.endsWith('@chatroom')) orgKeys.push(`wechat_chatroom:${rawKey.slice(3)}`);
    for (const dom of conversation.peerDomains ?? []) {
      const d = String(dom ?? '').trim().toLowerCase();
      if (d) orgKeys.push(`domain:${d}`);
    }
    if (peerNameLow) orgKeys.push(`alias:${peerNameLow}`);

    for (const k of orgKeys) {
      const hit = entityBindings.get(`CrmOrganizationSource::${k}`);
      if (hit?.type === 'Organization' && orgById.has(hit.id)) {
        const matchedOrganization = orgById.get(hit.id);
        const matchedOpportunity = pickBestActiveOpportunity(oppsByOrgId.get(hit.id) ?? [], fullTextRaw, fullTextNorm);
        return {
          matchedOrganization,
          matchedOpportunity,
          matchedPerson: null,
          matchSource: 'entity_resolution_org',
          ambiguous: false,
          candidateOrgIds: [hit.id],
        };
      }
    }
  }

  // Score organizations by evidence tier (header/domain > person_unique_org > body_mention > multi_org)
  const orgScores = new Map();
  const addScore = (orgId, tier, token, reason) => {
    const tokenLen = String(token ?? '').length;
    const prev = orgScores.get(orgId);
    if (!prev || tier > prev.tier || (tier === prev.tier && tokenLen > prev.tokenLen)) {
      orgScores.set(orgId, { tier, tokenLen, token: String(token ?? ''), reason });
    }
  };

  for (const [orgId, tokens] of orgTokens.entries()) {
    const org = orgById.get(orgId);
    const p = org.properties ?? org;
    if (p.orgRole === 'internal') continue; // Never match internal company ManDoNothing as external customer org

    for (const token of tokens) {
      // Check peerName / subject / email domain root
      if (tokenMatchesText(token, peerHeaderRaw, peerHeaderNorm)) {
        addScore(orgId, 100, token, 'org_header_or_domain');
      } else if (
        (conversation.peerDomains ?? []).some(dom => {
          const domRoot = normalizeNameForMatch(dom.split('.')[0]);
          return domRoot.length >= 3 && (token.includes(domRoot) || domRoot.includes(token));
        })
      ) {
        addScore(orgId, 95, token, 'org_email_domain');
      } else if (tokenMatchesText(token, fullTextRaw, fullTextNorm)) {
        addScore(orgId, 60, token, 'org_body_mention');
      }
    }
  }

  // Also check Person name match -> linked Organization(s)
  let matchedPerson = null;
  const peerPersonNorms = [
    conversation.peerName,
    ...(conversation.partnerNames ?? []),
    ...(conversation.messages ?? []).filter(m => m.direction === 'inbound').map(m => m.sender),
  ]
    .map(v => normalizeNameForMatch(String(v ?? '').replace(/^飞书单聊·/, '')))
    .filter(v => v.length >= 2);

  for (const person of persons) {
    const pid = person.ref?.id ?? person.id;
    const pname = normalizeNameForMatch((person.properties ?? person).name);
    if (!pid || !pname || pname.length < 2) continue;
    if (pid === DEFAULT_OWNER_PERSON_ID) continue;
    if (peerPersonNorms.includes(pname)) {
      matchedPerson = person;
      if (isIntermediaryPerson(person)) continue;
      const linkedOrgIds =
        (personOrgIds instanceof Map ? personOrgIds.get(pid) : personOrgIds?.[pid]) ??
        person.organizationIds ??
        [];
      const externalOrgIds = [...linkedOrgIds].filter(oid => isAutoBindableOrg(orgById.get(oid)));
      if (externalOrgIds.length === 1) {
        addScore(externalOrgIds[0], 90, pname, 'person_unique_org');
      } else if (externalOrgIds.length > 1) {
        for (const oid of externalOrgIds) {
          addScore(oid, 50, pname, 'person_multi_org_ambiguous');
        }
      }
    }
  }

  const ranked = [...orgScores.entries()].sort(
    (a, b) => b[1].tier - a[1].tier || b[1].tokenLen - a[1].tokenLen || a[0].localeCompare(b[0]),
  );
  if (ranked.length === 0) {
    return {
      matchedOrganization: null,
      matchedOpportunity: null,
      matchedPerson,
      matchSource: 'unmatched',
      ambiguous: false,
      candidateOrgIds: [],
    };
  }

  const [topOrgId, topMeta] = ranked[0];
  const sameTopTier = ranked.filter(([, meta]) => meta.tier === topMeta.tier);
  if (sameTopTier.length > 1) {
    // Allow a strict superstring token match (e.g. "滴滴出行" over "滴滴") to win unambiguously,
    // while disjoint co-mentioned organizations (e.g. "AlphaCorp" & "BetaCorp") remain ambiguous!
    const topIsStrictSuperstring =
      topMeta.token.length > 0 &&
      sameTopTier.slice(1).every(([, meta]) => meta.token.length > 0 && topMeta.token !== meta.token && topMeta.token.includes(meta.token));
    if (!topIsStrictSuperstring) {
      return {
        matchedOrganization: null,
        matchedOpportunity: null,
        matchedPerson,
        matchSource: 'ambiguous_tie',
        ambiguous: true,
        candidateOrgIds: sameTopTier.map(([id]) => id),
      };
    }
  }

  const matchedOrganization = orgById.get(topOrgId);
  const ownedOpps = oppsByOrgId.get(topOrgId) ?? [];
  const matchedOpportunity = pickBestActiveOpportunity(ownedOpps, fullTextRaw, fullTextNorm);

  return {
    matchedOrganization,
    matchedOpportunity,
    matchedPerson,
    matchSource: topMeta.reason,
    ambiguous: false,
    candidateOrgIds: ranked.slice(0, 3).map(([id]) => id),
  };
}

// ---------------------------------------------------------------------------
// Layer 3: Structured Classification (Deterministic Rules + Optional Jev)
// ---------------------------------------------------------------------------

function detectTopicBucket(text) {
  for (const bucket of TOPIC_BUCKETS) {
    if (bucket.re.test(text)) return bucket;
  }
  return { key: 'general', nextAction: null };
}

export function classifyConversationRules(conversation, matchResult = {}) {
  const preEscalationNoise = evaluatePreEscalationNoiseGuard(conversation);
  if (preEscalationNoise.isNoise) {
    return preEscalationNoise.classification;
  }

  const combinedText = `${conversation.subject ?? ''} ${(conversation.messages ?? []).map(m => m.text).join(' ')}`;
  const matchedOrg = matchResult?.matchedOrganization ?? null;
  const orgProps = matchedOrg ? (matchedOrg.properties ?? matchedOrg) : null;
  const matchedOpp = matchResult?.matchedOpportunity ?? null;
  const isAmbiguous = Boolean(matchResult?.ambiguous);

  // 1) Supplier / platform maintenance & rate-limit announcements -> service (non-seller)
  if (SUPPLIER_ANNOUNCEMENT_RE.test(combinedText)) {
    return {
      relationshipClass: 'service',
      sellerSide: false,
      actionableSales: false,
      confidence: 92,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: '命中供应商/平台限流或维护公告规则，自动归类为非卖方服务通知',
    };
  }

  // 2) Active-client delivery / production fault -> delivery_issue (escalated, NOT a sales lead)
  // Requires a matched organization in Foundry; NEVER emit delivery_issue when matchedOrganization is null.
  const isClientOrg = Boolean(
    matchedOrg &&
      orgProps &&
      (orgProps.orgRole === 'client' || orgProps.orgRole === 'mixed' || orgProps.customerStatus === 'signed'),
  );
  if (isClientOrg && DELIVERY_FAULT_RE.test(combinedText)) {
    return {
      relationshipClass: 'delivery_issue',
      sellerSide: false,
      actionableSales: false,
      confidence: 88,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: '已签约客户反馈交付/技术故障或异常，转交付会诊处理而非创建商机',
    };
  }

  // 3) Matched internal org
  if (orgProps?.orgRole === 'internal') {
    return {
      relationshipClass: 'internal',
      sellerSide: false,
      actionableSales: false,
      confidence: 95,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: '归属内部组织，归类为内部沟通',
    };
  }

  // 4) Cold ads / marketing spam (when not matched to an active client/prospect)
  if (!matchedOrg && AD_PITCH_RE.test(combinedText)) {
    return {
      relationshipClass: 'ads',
      sellerSide: false,
      actionableSales: false,
      confidence: 90,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: '命中单向推广/营销广告特征，自动归类为广告噪音',
    };
  }

  // 5) Vendor / partner orgs (unless dual-role mixed)
  if (orgProps && (orgProps.orgRole === 'vendor' || orgProps.orgRole === 'partner')) {
    return {
      relationshipClass: 'vendor_partner',
      sellerSide: false,
      actionableSales: false,
      confidence: 84,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: `匹配组织角色为 ${orgProps.orgRole}，归类为供应商/合作方往来`,
    };
  }

  if (!matchedOrg && VENDOR_PURCHASE_RE.test(combinedText)) {
    return {
      relationshipClass: 'vendor_partner',
      sellerSide: false,
      actionableSales: false,
      confidence: 80,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: '命中采购/付款/供应商往来特征，我方非卖方',
    };
  }

  const hasSalesIntent = SALES_INTENT_RE.test(combinedText);
  const bucket = detectTopicBucket(combinedText);

  // 6) Ambiguous multi-org candidate -> escalate to Decision
  if (isAmbiguous) {
    return {
      relationshipClass: 'ambiguous',
      sellerSide: hasSalesIntent,
      actionableSales: hasSalesIntent,
      confidence: 55,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: '匹配到多个候选组织存在归属歧义，需人工会诊确认归户',
    };
  }

  // 7) Matched client / prospect / mixed org
  if (orgProps && ['client', 'prospect', 'mixed'].includes(orgProps.orgRole)) {
    const isChurned = orgProps.customerStatus === 'churned';
    const relClass = orgProps.orgRole === 'client' || orgProps.customerStatus === 'signed' ? 'existing_client' : 'lead';
    if (isChurned && !hasSalesIntent) {
      return {
        relationshipClass: relClass,
        sellerSide: false,
        actionableSales: false,
        confidence: 78,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageReason: '已流失客户无明确复购/商机推进意向，自动归档',
      };
    }

    if (hasSalesIntent) {
      const orgLabel = desensitizeIntakeText(orgProps.name, 40) ?? '客户';
      const nextStepBase = bucket.nextAction ?? '跟进客户商务诉求并推进下一步方案确认';
      const proposedNextAction = desensitizeIntakeText(`${nextStepBase}（${orgLabel}）`, 200);
      return {
        relationshipClass: relClass,
        sellerSide: true,
        actionableSales: true,
        confidence: matchedOpp ? 90 : 86,
        classifierMode: 'deterministic_rule',
        proposedNextAction,
        triageReason: matchedOpp
          ? '匹配建档客户及活跃商机且命中报价/方案/推进意图，移交商机自动化'
          : '匹配建档客户且命中卖方商务/报价/试点意图，移交商机自动化',
      };
    }

    if (matchedOpp) {
      return {
        relationshipClass: relClass,
        sellerSide: true,
        actionableSales: false,
        confidence: 65,
        classifierMode: 'deterministic_rule',
        proposedNextAction: undefined,
        triageReason: '匹配到建档客户与活跃商机，但消息缺少明确商务推进动作，待会诊核验',
      };
    }

    return {
      relationshipClass: relClass,
      sellerSide: true,
      actionableSales: false,
      confidence: 60,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: '匹配建档客户常规沟通，未检测到明确商机动作',
    };
  }

  // 8) Unmatched peer with explicit sales / inquiry keywords -> lead without matchedOrganization (Automate escalates to Decision)
  if (hasSalesIntent) {
    return {
      relationshipClass: 'lead',
      sellerSide: true,
      actionableSales: true,
      confidence: 68,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: '检测到潜在卖方询价/方案/合作线索，但尚未匹配建档客户组织，需人工归户',
    };
  }

  // 9) Unmatched technical / fault chatter without sales intent -> service (NEVER delivery_issue without matchedOrganization)
  if (!matchedOrg && DELIVERY_FAULT_RE.test(combinedText)) {
    return {
      relationshipClass: 'service',
      sellerSide: false,
      actionableSales: false,
      confidence: 82,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: '未匹配建档客户组织的技术报错或异常讨论，降级为非卖方服务噪音而非客户交付故障',
    };
  }

  // 10) Personal / casual chat
  if (!matchedOrg && PERSONAL_CASUAL_RE.test(combinedText)) {
    return {
      relationshipClass: 'personal',
      sellerSide: false,
      actionableSales: false,
      confidence: 85,
      classifierMode: 'deterministic_rule',
      proposedNextAction: undefined,
      triageReason: '命中私人日常闲聊特征，非商务线索',
    };
  }

  // 11) Unmatched unknown / ambiguous
  return {
    relationshipClass: 'unknown',
    sellerSide: false,
    actionableSales: false,
    confidence: 50,
    classifierMode: 'deterministic_rule',
    proposedNextAction: undefined,
    triageReason: '未匹配建档实体且未命中明确商务或噪音规则，留待会诊确认',
  };
}

async function loadJevApiKey() {
  const fromEnv = process.env.TYPESAFE_API_KEY?.trim() || process.env.JEV_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    const content = await readFile(DEFAULT_HERMES_ENV_PATH, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('TYPESAFE_API_KEY=') || line.startsWith('JEV_API_KEY=')) {
        const val = line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '');
        if (val) return val;
      }
    }
  } catch {
    // Missing ~/.hermes/.env
  }
  return null;
}

async function classifyBatchWithJev(entries, apiKey) {
  const stateItems = [];
  const questions = {};
  const keyMap = new Map();

  for (const entry of entries) {
    const qk = sha256Hex(entry.conv.rawKey).slice(0, 24);
    keyMap.set(entry.conv.rawKey, qk);
    const safeLabel = desensitizeIntakeText(entry.conv.peerName, 60) ?? '联系人';
    const safeMsgs = (entry.conv.messages ?? [])
      .slice(-6)
      .map(m => desensitizeIntakeText(m.text, 200))
      .filter(Boolean);
    stateItems.push({
      id: qk,
      channel: entry.conv.channel,
      peer: safeLabel,
      matchedOrgRole: entry.match.matchedOrganization
        ? (entry.match.matchedOrganization.properties ?? entry.match.matchedOrganization).orgRole
        : null,
      messages: safeMsgs,
    });
    questions[`rel_${qk}`] = {
      type: 'choice',
      instructions: `会话「${safeLabel}」与我方（ManDoNothing）的关系属于哪一类？`,
      criteria: {
        existing_client: '已签约客户（商务推进、续约、增购或日常客户沟通）',
        lead: '潜在客户 / 新商机线索',
        vendor_partner: '供应商 / 渠道 / 合作方（我方采购或平级分工合作）',
        delivery_issue: '已签约客户反馈的交付故障、系统报错或生产问题',
        ads: '单向广告 / 营销推广 / 刷屏推销',
        personal: '私人朋友日常闲聊',
        service: '生活服务、平台公告、限流或维护通知',
        internal: '内部同事或团队沟通',
        ambiguous: '商务性质但归属或意图存在歧义',
        unknown: '信息不足无法判断',
      },
    };
    questions[`seller_${qk}`] = {
      type: 'noul',
      instructions: `会话「${safeLabel}」中我方（ManDoNothing）是否为卖方/服务提供方？`,
    };
    questions[`opp_${qk}`] = {
      type: 'noul',
      instructions: `会话「${safeLabel}」中是否存在可推进的具体商务/销售机会（报价、SOW、试点、方案、签约或明确下一步）？`,
    };
    questions[`delivery_${qk}`] = {
      type: 'noul',
      instructions: `会话「${safeLabel}」是否为已建档/已签约客户在报告我方交付系统的故障、报错或生产事故？（公开交流群或第三方工具问答不属于我方交付故障）`,
    };
  }

  let res = null;
  let lastFetchErr = null;
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    try {
      res = await fetch(JEV_ENDPOINT, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          state: JSON.stringify({ background: 'MDNCompany 跨渠道商务线索分类（已脱敏）', conversations: stateItems }),
          model: 'jev-latest',
          questions,
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (res.ok || res.status < 500) break;
      lastFetchErr = new Error(`Jev API HTTP ${res.status}`);
    } catch (err) {
      lastFetchErr = err;
    }
    if (attempt < 2) {
      await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  if (!res) {
    throw lastFetchErr ?? new Error('Jev API fetch failed');
  }
  if (!res.ok) {
    throw new Error(`Jev API HTTP ${res.status}`);
  }
  const resp = await res.json();
  const answers = resp?.answers;
  if (!answers || typeof answers !== 'object') {
    throw new Error('Jev API returned invalid answers envelope');
  }

  const results = new Map();
  const isValidUnitNumber = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

  for (const entry of entries) {
    const qk = keyMap.get(entry.conv.rawKey);
    const relAns = answers[`rel_${qk}`];
    const sellerVal = answers[`seller_${qk}`]?.noul;
    const oppVal = answers[`opp_${qk}`]?.noul;
    const deliveryVal = answers[`delivery_${qk}`]?.noul;
    const relChoice = relAns?.choice;
    const relConf = relAns?.confidence;

    if (
      !relAns ||
      !VALID_RELATIONSHIP_CLASSES.has(relChoice) ||
      !isValidUnitNumber(relConf) ||
      !isValidUnitNumber(sellerVal) ||
      !isValidUnitNumber(oppVal) ||
      !isValidUnitNumber(deliveryVal)
    ) {
      continue; // Invalid entry falls back to deterministic rule classifier
    }

    results.set(
      entry.conv.rawKey,
      resolveJevClassification(entry, { relChoice, relConf, sellerVal, oppVal, deliveryVal }),
    );
  }
  return results;
}

export function resolveJevClassification(entry, { relChoice, relConf, sellerVal, oppVal, deliveryVal }) {
  const matchedOrg = entry.match?.matchedOrganization ?? null;
  const orgProps = matchedOrg ? (matchedOrg.properties ?? matchedOrg) : null;
  const isKnownClientOrProspectOrg = Boolean(
    matchedOrg && !['internal', 'vendor', 'partner'].includes(orgProps?.orgRole),
  );

  let relationshipClass = relChoice;
  let sellerSide = sellerVal >= 0.5;
  let actionableSales = sellerSide && oppVal >= 0.55;
  let downgradedUnmatchedDelivery = false;

  if (deliveryVal >= 0.7 || relationshipClass === 'delivery_issue') {
    if (isKnownClientOrProspectOrg) {
      relationshipClass = 'delivery_issue';
      sellerSide = false;
      actionableSales = false;
    } else if (relationshipClass === 'delivery_issue') {
      // NEVER emit delivery_issue when matchedOrganization is null (or internal/vendor/partner)
      downgradedUnmatchedDelivery = true;
      if (sellerSide && actionableSales) {
        relationshipClass = 'ambiguous';
      } else {
        relationshipClass = 'service';
        sellerSide = false;
        actionableSales = false;
      }
    }
  }

  const confidence = Math.round(relConf * 1000) / 10;
  const combinedText = `${entry.conv?.subject ?? ''} ${(entry.conv?.messages ?? []).map(m => m.text).join(' ')}`;
  const bucket = detectTopicBucket(combinedText);
  const proposedNextAction =
    sellerSide && actionableSales && matchedOrg && ['client', 'prospect', 'mixed'].includes(orgProps?.orgRole)
      ? desensitizeIntakeText(
          `${bucket.nextAction ?? '跟进客户商务诉求并推进下一步方案确认'}（${desensitizeIntakeText(orgProps.name, 40) ?? '客户'}）`,
          200,
        )
      : undefined;

  const preEscalationNoise = evaluatePreEscalationNoiseGuard(entry.conv, {
    oppVal,
    deliveryVal,
    proposedNextAction,
    relationshipClass,
  });
  if (preEscalationNoise.isNoise) {
    return preEscalationNoise.classification;
  }

  const downgradeNote = downgradedUnmatchedDelivery ? '（未匹配建档组织，已将delivery_issue降级）' : '';
  return {
    relationshipClass,
    sellerSide,
    actionableSales,
    confidence,
    classifierMode: 'jev_structured',
    proposedNextAction,
    triageReason: `Jev结构化判定 rel=${relationshipClass}, seller=${sellerVal.toFixed(2)}, opp=${oppVal.toFixed(2)}, delivery=${deliveryVal.toFixed(2)}${downgradeNote}`,
  };
}

// ---------------------------------------------------------------------------
// Core Pure Planner: buildIntakePlan
// ---------------------------------------------------------------------------

function computeConversationDigest(conv) {
  const normalizedMsgs = sortConversationMessages(conv.messages).map(m => ({
    id: String(m.id ?? ''),
    occurredAt: String(m.occurredAt ?? ''),
    direction: String(m.direction ?? ''),
    text: String(m.text ?? ''),
  }));
  return sha256Hex(stableJson({ channel: conv.channel, subject: conv.subject ?? '', messages: normalizedMsgs }));
}

// 批采、未匹配时的历史身份和实时消息必须使用同一套加盐规则。
function deriveIntakeIdentity(conv, peerFingerprint, latestRef, matchedOrgId, matchedOppId, bucket) {
  let projectKey;
  if (matchedOppId) {
    projectKey = makeSafeKey([matchedOppId.replace(/^opp-/, 'opp')], 'opp');
  } else if (matchedOrgId) {
    projectKey = makeSafeKey([matchedOrgId.replace(/^org-/, 'org'), bucket.key], 'proj');
  } else {
    // Anchor unmatched thread projectKey to the stable thread identity (not volatile topic bucket)
    // so consecutive messages in the same chat never fragment across multiple projectKeys.
    projectKey = makeSafeKey([conv.channel.replace('_', '-'), 'thread', peerFingerprint.slice(5, 13)], 'intake');
  }

  // Deterministically pick a safe sourceId whose derived requestId, CommunicationIntake.id,
  // and Evidence.id digests never contain accidental 11-digit CN mobile substrings.
  for (let salt = 0; ; salt += 1) {
    const saltedLatestRef = salt === 0 ? latestRef : `${latestRef}#h${salt}`;
    const candidateSourceId = makeSafeSourceId(conv.channel, conv.rawSourceRef || conv.rawKey, saltedLatestRef);
    const candidateRequestId = buildIngestRequestId(conv.channel, candidateSourceId, projectKey);
    const intakeDigest = candidateRequestId.slice('comm-intake-'.length);
    const derivedIds = [candidateSourceId, candidateRequestId, `comm-in-${intakeDigest}`];
    if (matchedOrgId) {
      const evDigest = sha256Hex(JSON.stringify([conv.channel, candidateSourceId, matchedOrgId, projectKey]));
      derivedIds.push(`ev-sales-${evDigest}`);
    }
    if (derivedIds.every(val => scanSensitiveLeakage(val).length === 0)) {
      return { channel: conv.channel, projectKey, sourceId: candidateSourceId, requestId: candidateRequestId };
    }
  }
}

export function unmatchedIntakeIdentity(channel, rawKey, rawSourceRef, latestRef) {
  return deriveIntakeIdentity({ channel, rawKey, rawSourceRef }, makePeerFingerprint(channel, rawKey), latestRef);
}

export function buildIntakePayload(conv, match, classification, { ownerPersonId = DEFAULT_OWNER_PERSON_ID } = {}) {
  const sortedMsgs = sortConversationMessages(conv.messages);
  const normalizedConv = { ...conv, messages: sortedMsgs };
  const digest = computeConversationDigest(normalizedConv);
  const latestRef = computeStableLatestRef(normalizedConv);
  const peerFingerprint = makePeerFingerprint(conv.channel, conv.rawKey || conv.peerIds?.[0] || conv.peerName);

  const matchedOrg = match?.matchedOrganization ?? null;
  const matchedOrgId = matchedOrg ? (matchedOrg.ref?.id ?? matchedOrg.id) : null;
  const matchedOpp = matchedOrgId && match?.matchedOpportunity ? match.matchedOpportunity : null;
  const matchedOppId = matchedOpp ? (matchedOpp.ref?.id ?? matchedOpp.id) : null;
  const matchedOppRev = matchedOpp && Number.isInteger(matchedOpp.revision) && matchedOpp.revision >= 1
    ? matchedOpp.revision
    : null;

  const combinedRaw = `${conv.subject ?? ''} ${sortedMsgs.map(m => m.text).join(' ')}`;
  const bucket = detectTopicBucket(combinedRaw);

  // P1/P2 thread direction, reply state & collateral intent extraction
  const msgList = sortedMsgs;
  let lastOutboundAt;
  let lastInboundAt;
  for (const m of msgList) {
    const ts = normalizeIsoTimestamp(m.occurredAt, normalizeIsoTimestamp(conv.occurredAt));
    if (m.direction === 'outbound') {
      if (!lastOutboundAt || ts > lastOutboundAt) lastOutboundAt = ts;
    } else {
      if (!lastInboundAt || ts > lastInboundAt) lastInboundAt = ts;
    }
  }
  if (!lastOutboundAt && conv.direction === 'outbound') {
    lastOutboundAt = normalizeIsoTimestamp(conv.occurredAt);
  }
  if (!lastInboundAt && conv.direction === 'inbound') {
    lastInboundAt = normalizeIsoTimestamp(conv.occurredAt);
  }
  const threadDirection = lastOutboundAt && lastInboundAt
    ? 'bidirectional'
    : lastOutboundAt
      ? 'outbound'
      : 'inbound';
  const threadReplyState = lastOutboundAt
    ? (!lastInboundAt || Date.parse(lastOutboundAt) > Date.parse(lastInboundAt) ? 'awaiting_reply' : 'replied')
    : 'no_reply_needed';
  const safeThreadRef = makeSafeKey([conv.channel, conv.rawSourceRef || conv.rawKey || peerFingerprint], 'thr');
  const collateralIntent = /pitch\s*deck|BP\b|PPT|宣讲|演示稿|路演/i.test(combinedRaw)
    ? 'pitch_deck'
    : /公司介绍|产品介绍|能力介绍|一页简历|创始人简介|创始人介绍|简介|发.*资料|发一份介绍|capability\s*sheet|company\s*(?:intro|overview|profile)/i.test(combinedRaw)
      ? 'company_intro'
      : /案例|标杆|case\s*study|客户故事/i.test(combinedRaw)
        ? 'case_study'
        : /方案报价|试点方案|SOW|报价单|proposal|pilot\s*package/i.test(combinedRaw)
          ? 'proposal_quote'
          : 'none';

  const { projectKey, sourceId, requestId } = deriveIntakeIdentity(
    conv, peerFingerprint, latestRef, matchedOrgId, matchedOppId, bucket,
  );

  const peerLabel =
    desensitizeIntakeText(conv.peerName, 120) ??
    (matchedOrg ? desensitizeIntakeText((matchedOrg.properties ?? matchedOrg).name, 120) : undefined) ??
    '外部联系人';

  const rawTitle =
    conv.subject && conv.subject !== conv.peerName
      ? `${conv.subject}（${peerLabel}）`
      : `${peerLabel} · ${bucket.key === 'general' ? conv.channel : bucket.key}`;
  const name = desensitizeIntakeText(rawTitle, 160, '跨渠道沟通线索');

  const summarySeed = buildConversationSummarySeed(sortedMsgs, conv.subject);
  const topicSummary = desensitizeIntakeText(summarySeed, 600, '跨渠道沟通摘要（内容已脱敏）');

  const rawProposedNext = classification.proposedNextAction
    ? desensitizeIntakeText(classification.proposedNextAction, 240)
    : undefined;
  const triageReason = classification.triageReason
    ? desensitizeIntakeText(classification.triageReason, 240)
    : undefined;

  // Enforce strict invariant:
  // targetOpportunityRevision MUST be present IF AND ONLY IF BOTH matchedOpportunity AND proposedNextAction are present!
  let finalOppRef = matchedOppId && matchedOrgId ? { type: 'Opportunity', id: matchedOppId } : undefined;
  let finalNextAction = rawProposedNext;
  let finalTargetRev;
  if (finalOppRef && finalNextAction) {
    if (matchedOppRev !== null) {
      finalTargetRev = matchedOppRev;
    } else {
      // Without a verified positive integer revision, omit proposedNextAction so invariant holds cleanly
      finalNextAction = undefined;
    }
  }

  const confidence = Math.max(
    0,
    Math.min(100, Math.round(Number(classification.confidence ?? 50) * 10) / 10),
  );

  const input = compact({
    channel: conv.channel,
    sourceId,
    occurredAt: normalizeIsoTimestamp(conv.occurredAt),
    name,
    projectKey,
    peerLabel,
    peerFingerprint,
    topicSummary,
    relationshipClass: classification.relationshipClass,
    sellerSide: Boolean(classification.sellerSide),
    actionableSales: Boolean(classification.actionableSales),
    confidence,
    classifierMode: classification.classifierMode,
    ownerPerson: { type: 'Person', id: ownerPersonId },
    matchedOrganization: matchedOrgId ? { type: 'Organization', id: matchedOrgId } : undefined,
    matchedOpportunity: finalOppRef,
    proposedNextAction: finalNextAction,
    targetOpportunityRevision: finalTargetRev,
    triageReason,
    direction: threadDirection,
    threadRef: safeThreadRef,
    lastOutboundAt,
    lastInboundAt,
    replyState: threadReplyState,
    collateralIntent,
  });

  validateIntakeInputInvariants(input);

  const outreachMeta = {
    channel: input.channel,
    threadRef: safeThreadRef,
    name: `${peerLabel} · ${input.channel} · ${desensitizeIntakeText(conv.subject, 80, '商务跟进')}`.slice(0, 500),
    peerLabel,
    peerFingerprint,
    subject: desensitizeIntakeText(conv.subject, 200, name),
    direction: threadDirection,
    lastOutboundAt,
    lastInboundAt,
    lastMessageSummary: topicSummary,
    ownerPerson: { type: 'Person', id: ownerPersonId },
    organization: matchedOrgId ? { type: 'Organization', id: matchedOrgId } : undefined,
    opportunity: finalOppRef,
    occurredAt: input.occurredAt,
  };

  return {
    channel: input.channel,
    isGroup: Boolean(conv.isGroup),
    peerFingerprint,
    digest,
    requestId,
    input,
    outreachMeta,
    matchSource: match?.matchSource ?? 'unmatched',
    ambiguousMatch: Boolean(match?.ambiguous),
  };
}

export async function buildIntakePlan(options) {
  return planIntakes(options);
}

// 复核上下文只在本次采集内存中保留，按原始会话对象关联，不改公开计划或快照格式。
async function planIntakes({
  conversations = [],
  graph = {},
  checkpoint = null,
  overrides = {},
  knownContacts = {},
  includeNoise = false,
  classifier = 'auto',
  allowRemoteJev = false,
  ownerPersonId = DEFAULT_OWNER_PERSON_ID,
} = {}, records, archive) {
  const skippedCheckpoint = [];
  const skippedPreFilter = [];
  const preEvaluated = [];
  const needsClassifier = [];
  const classifierWarnings = [];
  const watermarkUpdatesByChannel = {};

  const recordWatermark = (conv, peerFingerprint, digest, sourceId, occurredAt, meta = null) => {
    const { channel } = conv;
    // 同一联系人可能有多个来源。合并进度之前就排除归档线程，避免覆盖有效水位。
    if (records && (archive.source(channel, sourceId) || archive.source(channel, records.get(conv).original.sourceId))) return;
    if (!watermarkUpdatesByChannel[channel]) watermarkUpdatesByChannel[channel] = {};
    watermarkUpdatesByChannel[channel][peerFingerprint] = {
      digest,
      sourceId,
      occurredAt,
      ...(meta?.relationshipClass ? { relationshipClass: meta.relationshipClass } : {}),
      ...(typeof meta?.actionableSales === 'boolean' ? { actionableSales: meta.actionableSales } : {}),
      updatedAt: new Date().toISOString(),
    };
  };

  for (const raw of conversations) {
    const conv = raw.channel === 'wechat' ? withoutWechatPreviews(raw) : raw;
    if (!conv) continue;
    const peerFingerprint = makePeerFingerprint(conv.channel, conv.rawKey || conv.peerIds?.[0] || conv.peerName);
    if (conv.channel === 'wechat' && overrides?.[conv.rawKey]?.wechatScope) {
      skippedPreFilter.push({
        channel: conv.channel, peerFingerprint, relationshipClass: 'personal', reason: 'wechat_owner_excluded',
      });
      continue;
    }
    const digest = computeConversationDigest(conv);
    const latestRef = computeStableLatestRef(conv);
    const sourceId = makeSafeSourceId(conv.channel, conv.rawSourceRef || conv.rawKey, latestRef);
    records?.set(conv, {
      raw, peerFingerprint, latestRef, original: deriveIntakeIdentity(conv, peerFingerprint, latestRef),
    });
    const prevChannelState = checkpoint?.channels?.[conv.channel];
    const prevFp = prevChannelState?.fingerprints?.[peerFingerprint];
    // 旧归档来源的摘要不能代表同一联系人下的其他线程已处理。
    const sameDigest = prevFp?.digest === digest && !(records && archive.source(conv.channel, prevFp.sourceId));
    if (sameDigest || prevFp?.sourceId === sourceId) {
      skippedCheckpoint.push({
        channel: conv.channel,
        peerFingerprint,
        sourceId: prevFp.sourceId || sourceId,
        ...(prevFp.relationshipClass ? { relationshipClass: prevFp.relationshipClass } : {}),
        ...(typeof prevFp.actionableSales === 'boolean' ? { actionableSales: prevFp.actionableSales } : {}),
        reason: sameDigest ? 'unchanged_digest' : 'unchanged_latest_ref',
      });
      if (records) records.get(conv).skipped = skippedCheckpoint.at(-1);
      continue;
    }

    if (
      graph?.existingIntakeSourceIds instanceof Set &&
      graph.existingIntakeSourceIds.has(`${conv.channel}:${sourceId}`)
    ) {
      skippedCheckpoint.push({
        channel: conv.channel,
        peerFingerprint,
        sourceId,
        reason: 'already_ingested',
      });
      if (records) records.get(conv).skipped = skippedCheckpoint.at(-1);
      recordWatermark(
        conv,
        peerFingerprint,
        digest,
        sourceId,
        normalizeIsoTimestamp(conv.occurredAt),
      );
      continue;
    }

    const layer1 = evaluateLayer1PreFilter(conv, { overrides, knownContacts });
    if (layer1.matched && layer1.skipByDefault && !includeNoise) {
      skippedPreFilter.push({
        channel: conv.channel,
        peerFingerprint,
        peerLabel: desensitizeIntakeText(conv.peerName, 80) ?? '已过滤来源',
        relationshipClass: layer1.classification.relationshipClass,
        reason: layer1.reasonCode,
      });
      recordWatermark(
        conv,
        peerFingerprint,
        digest,
        sourceId,
        normalizeIsoTimestamp(conv.occurredAt),
      );
      continue;
    }

    const match = matchFoundryEntity(conv, graph);
    if (layer1.matched) {
      preEvaluated.push({ conv, match, classification: layer1.classification });
      continue;
    }

    const groupPreFilter = evaluateUnmatchedGroupPreFilter(conv, match);
    if (groupPreFilter.matched) {
      if (groupPreFilter.skipByDefault && !includeNoise) {
        skippedPreFilter.push({
          channel: conv.channel,
          peerFingerprint,
          peerLabel: desensitizeIntakeText(conv.peerName, 80) ?? '已过滤来源',
          relationshipClass: groupPreFilter.classification.relationshipClass,
          reason: groupPreFilter.reasonCode,
        });
        recordWatermark(
          conv,
          peerFingerprint,
          digest,
          sourceId,
          normalizeIsoTimestamp(conv.occurredAt),
        );
        continue;
      }
      preEvaluated.push({ conv, match, classification: groupPreFilter.classification });
      continue;
    }

    needsClassifier.push({ conv, match });
  }

  let jevResults = new Map();
  if (needsClassifier.length > 0 && allowRemoteJev && (classifier === 'auto' || classifier === 'jev')) {
    const apiKey = await loadJevApiKey();
    if (apiKey) {
      try {
        jevResults = await classifyBatchWithJev(needsClassifier, apiKey);
      } catch (error) {
        classifierWarnings.push(
          `Jev structured classification failed, fell back to deterministic rules: ${desensitizeIntakeText(
            error instanceof Error ? error.message : String(error),
            160,
          )}`,
        );
      }
    } else if (classifier === 'jev') {
      classifierWarnings.push('TYPESAFE_API_KEY / JEV_API_KEY not found, fell back to deterministic rules');
    }
  }

  const planned = [];
  for (const item of preEvaluated) {
    const built = buildIntakePayload(item.conv, item.match, item.classification, { ownerPersonId });
    if (records) records.get(item.conv).built = built;
    planned.push(built);
    recordWatermark(item.conv, built.peerFingerprint, built.digest, built.input.sourceId, built.input.occurredAt, {
      relationshipClass: built.input.relationshipClass,
      actionableSales: Boolean(built.input.actionableSales),
    });
  }
  for (const item of needsClassifier) {
    const classification = jevResults.get(item.conv.rawKey) ?? classifyConversationRules(item.conv, item.match);
    const built = buildIntakePayload(item.conv, item.match, classification, { ownerPersonId });
    if (records) records.get(item.conv).built = built;
    planned.push(built);
    recordWatermark(item.conv, built.peerFingerprint, built.digest, built.input.sourceId, built.input.occurredAt, {
      relationshipClass: built.input.relationshipClass,
      actionableSales: Boolean(built.input.actionableSales),
    });
  }

  // Deterministic ordering by channel -> occurredAt -> sourceId
  planned.sort((a, b) =>
    a.channel.localeCompare(b.channel) ||
    a.input.occurredAt.localeCompare(b.input.occurredAt) ||
    a.input.sourceId.localeCompare(b.input.sourceId),
  );

  return {
    planned,
    skippedCheckpoint,
    skippedPreFilter,
    classifierWarnings,
    watermarkUpdatesByChannel,
  };
}

// ---------------------------------------------------------------------------
// Loopback Gateway Client & Token Resolution
// ---------------------------------------------------------------------------

export function assertLoopbackGatewayUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid --gateway URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') {
    throw new Error(`Gateway URL must strictly be loopback http://127.0.0.1 (got ${parsed.origin})`);
  }
  return parsed.origin;
}

async function resolveCrmSyncToken(explicitToken, companyHome) {
  if (explicitToken && explicitToken.trim()) return explicitToken.trim();
  const envToken = process.env.MDN_CRM_SYNC_TOKEN?.trim();
  if (envToken) return envToken;

  const homeDir = companyHome ?? (process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'));
  const homeTokensPath = resolve(join(homeDir, 'tokens.json'));
  const relTokensPath = resolve(fileURLToPath(new URL('../../tokens.json', import.meta.url)));
  const candidates = homeTokensPath === relTokensPath ? [homeTokensPath] : [homeTokensPath, relTokensPath];

  for (const candidate of candidates) {
    try {
      const doc = JSON.parse(await readFile(candidate, 'utf8'));
      const tok = doc?.tokens?.['crm-sync']?.token;
      if (typeof tok === 'string' && tok.trim().length > 0) return tok.trim();
    } catch {
      // Try next candidate
    }
  }
  return null;
}

// A slow metadata read should not discard the preceding channel capture.
// Only retry this GET once. All mutation paths keep their original semantics.
export async function readIntakeHealth(requestJson) {
  const read = () => requestJson('/health', undefined, 35_000);
  const { status, data } = await read().catch(error => {
    if (error?.name !== 'TimeoutError') throw error;
    return read();
  });
  if (status !== 200) throw new Error(`Gateway /health HTTP ${status}`);
  return data;
}

// 同一分页扫描共用截止时间。只有从首次读取起连续 502 才延长退避，覆盖本机网关重启。
const PAGE_RETRY_MS = [400, 3_600, 8_000, 14_000, 16_000];
export async function readIntakePage(read, budget, gatewayUrl = undefined) {
  let restarting = false;
  for (let attempt = 0; ; attempt++) {
    budget.throwIfAborted();
    const signal = AbortSignal.any([budget, AbortSignal.timeout(120_000)]);
    try {
      const result = await read(signal);
      signal.throwIfAborted();
      if (!attempt) restarting = gatewayUrl === DEFAULT_GATEWAY_URL && result.status === 502;
      if (restarting) {
        if (result.status !== 502 || attempt >= PAGE_RETRY_MS.length) return result;
      } else if (attempt || ![408, 429, 500, 502, 503, 504].includes(result.status)) return result;
    } catch (error) {
      budget.throwIfAborted();
      // Node fetch may surface a body timeout as AbortError after receiving the headers.
      if (attempt || (error?.name !== 'TimeoutError' && signal.reason?.name !== 'TimeoutError')) throw error;
    }
    await timers.setTimeout(PAGE_RETRY_MS[attempt], undefined, { signal: budget }).catch(error => {
      budget.throwIfAborted();
      throw error;
    });
  }
}

function createLoopbackGatewayClient(gatewayOrigin, token) {
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };

  async function requestJson(path, body, timeoutMs = 20_000, signal = AbortSignal.timeout(timeoutMs)) {
    const res = await fetch(`${gatewayOrigin}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return { status: res.status, data };
  }

  const health = () => readIntakeHealth(requestJson);

  function readGraph(path, body, budget = AbortSignal.timeout(270_000)) {
    return readIntakePage(signal => requestJson(path, body, undefined, signal), budget, gatewayOrigin);
  }

  async function queryAll(querySpec) {
    const budget = AbortSignal.timeout(270_000);
    const items = [], cursors = new Set(), ids = new Set();
    let cursor;
    for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
      const { status, data } = await readGraph('/ontology/query', {
        query: { ...querySpec, limit: 100, cursor },
      }, budget);
      if (status !== 200) {
        const err = new Error(`Gateway query ${querySpec.type} HTTP ${status}`);
        err.httpStatus = status;
        throw err;
      }
      if (!Array.isArray(data?.items) || data.truncated === true) {
        throw new Error(`Invalid Gateway page for ${querySpec.type}`);
      }
      for (const row of data.items) {
        const id = row?.ref?.id;
        if (typeof id !== 'string' || !id || ids.has(id) || !row.properties ||
            (row.ref.type && row.ref.type !== querySpec.type)) {
          throw new Error(`Invalid Gateway row for ${querySpec.type}`);
        }
        ids.add(id);
        items.push(row);
      }
      const next = data.nextCursor ?? data.cursor;
      if (next == null) {
        if (data.hasMore || data.has_more) throw new Error(`Incomplete Gateway pagination for ${querySpec.type}`);
        return items;
      }
      if (typeof next !== 'string' || !next || !data.items.length || cursors.has(next)) {
        throw new Error(`Incomplete Gateway pagination for ${querySpec.type}`);
      }
      cursors.add(next);
      cursor = next;
    }
    throw new Error(`Exceeded Gateway page limit for ${querySpec.type}`);
  }

  async function readLinks() {
    const { status, data } = await readGraph('/api/v2/ontologies/MDNCompany/sql/query', {
      query: `SELECT 'person' AS kind, from_id, to_id FROM "links"."PersonOrganization"
              UNION ALL SELECT 'opportunity' AS kind, from_id, to_id FROM "links"."OpportunityOrganization"`,
      timeoutMs: 30_000, maxRows: 10_000,
    });
    // Only an unsupported endpoint permits the older per-object traversal.
    if (status === 404 || status === 405 || status === 501) return null;
    if (status !== 200) throw new Error(`Gateway link query HTTP ${status}`);
    if (!Array.isArray(data?.rows) || data.truncated !== false || data.rowCount !== data.rows.length) {
      throw new Error('Incomplete Gateway link result');
    }
    return data.rows;
  }

  async function invokeIngestAction(requestId, input) {
    assertNoSensitiveLeakage(input, `IngestCommunicationIntake:${requestId}`);
    const { status, data } = await requestJson(
      '/ontology/actions',
      { action: 'IngestCommunicationIntake', requestId, input },
      30_000,
    );
    if (status !== 200) {
      const err = new Error(
        `IngestCommunicationIntake(${requestId}) HTTP ${status}: ${desensitizeIntakeText(JSON.stringify(data), 300)}`,
      );
      err.httpStatus = status;
      err.responseData = data;
      throw err;
    }
    return data;
  }

  async function invokeUpsertOutreachThread(requestId, input) {
    assertNoSensitiveLeakage(input, `UpsertOutreachThread:${requestId}`);
    const { status, data } = await requestJson(
      '/ontology/actions',
      { action: 'UpsertOutreachThread', requestId, input },
      30_000,
    );
    if (status !== 200) {
      const err = new Error(
        `UpsertOutreachThread(${requestId}) HTTP ${status}: ${desensitizeIntakeText(JSON.stringify(data), 300)}`,
      );
      err.httpStatus = status;
      err.responseData = data;
      throw err;
    }
    return data;
  }

  async function lookupEntity(source, externalId) {
    try {
      const { status, data } = await requestJson(
        '/ontology/services/lookup_entity',
        { source, externalId },
        10_000,
      );
      if (status === 200 && data?.bound && data?.ref?.type && data?.ref?.id) {
        return data;
      }
      return { bound: false };
    } catch {
      return { bound: false };
    }
  }

  return { health, queryAll, readLinks, invokeIngestAction, invokeUpsertOutreachThread, lookupEntity };
}

async function mapInBatches(items, batchSize, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += batchSize) {
    out.push(...(await Promise.all(items.slice(i, i + batchSize).map(fn))));
  }
  return out;
}

async function loadFoundryGraphFromGateway(client, archive) {
  const [organizations, persons, opportunities, existingIntakes] = await mapInBatches(
    ['Organization', 'Person', 'Opportunity', 'CommunicationIntake'], 2, type => client.queryAll({ type }),
  );

  const existingIntakeSourceIds = new Set();
  const existingIntakeMetaBySourceId = new Map();
  for (const intake of existingIntakes) {
    archive.existing(intake);
    const p = intake?.properties ?? {};
    const ch = p.channel;
    const sid = p.sourceId;
    if (typeof ch === 'string' && typeof sid === 'string' && ch && sid) {
      const key = `${ch}:${sid}`;
      existingIntakeSourceIds.add(key);
      existingIntakeMetaBySourceId.set(key, {
        relationshipClass: typeof p.relationshipClass === 'string' ? p.relationshipClass : 'unknown',
        actionableSales: p.actionableSales === true,
        triageState: typeof p.triageState === 'string' ? p.triageState : '',
      });
    }
  }

  const personOrgIds = new Map(), opportunityOrgIds = new Map();
  const links = organizations.length || opportunities.length ? await client.readLinks() : [];
  const orgIds = new Set(organizations.map(row => row.ref.id));
  const personIds = new Set(persons.map(row => row.ref.id));
  const oppIds = new Set(opportunities.map(row => row.ref.id));
  function addLink(kind, from, to) {
    if (!orgIds.has(to) || !(kind === 'person' ? personIds.has(from) :
        kind === 'opportunity' && oppIds.has(from))) throw new Error('Invalid Gateway link endpoints');
    if (kind === 'person') {
      const list = personOrgIds.get(from) ?? [];
      if (!list.includes(to)) list.push(to);
      personOrgIds.set(from, list);
    } else {
      if (opportunityOrgIds.has(from) && opportunityOrgIds.get(from) !== to)
        throw new Error('Conflicting Gateway opportunity links');
      opportunityOrgIds.set(from, to);
    }
  }
  if (links === null) {
    await mapInBatches(organizations, 2, async org => {
      const people = await client.queryAll({ type: 'Person', from: { object: org.ref, link: 'people' } });
      for (const person of people) addLink('person', person.ref.id, org.ref.id);
    });
    await mapInBatches(opportunities, 2, async opp => {
      const orgs = await client.queryAll({ type: 'Organization', from: { object: opp.ref, link: 'organization' } });
      for (const org of orgs) addLink('opportunity', opp.ref.id, org.ref.id);
    });
  } else {
    for (const row of links) addLink(row?.kind, row?.from_id, row?.to_id);
  }

  return {
    organizations,
    persons,
    opportunities,
    personOrgIds,
    opportunityOrgIds,
    existingIntakeSourceIds,
    existingIntakeMetaBySourceId,
  };
}

// ---------------------------------------------------------------------------
// Checkpoint Persistence (Atomic, Per-Channel Isolated, PII-Free)
// ---------------------------------------------------------------------------

export async function loadCheckpoint(checkpointPath) {
  if (!checkpointPath) return null;
  try {
    const raw = await readFile(checkpointPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function saveCheckpoint(checkpointPath, checkpointDoc) {
  if (!checkpointPath) return;
  assertNoSensitiveLeakage(checkpointDoc, 'comm_intake_checkpoint');
  await mkdir(dirname(checkpointPath), { recursive: true });
  const tmpPath = `${checkpointPath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, JSON.stringify(checkpointDoc, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await chmod(tmpPath, 0o600);
  await rename(tmpPath, checkpointPath);
}

// ---------------------------------------------------------------------------
// Top-Level Orchestrator: collectAndIngest
// ---------------------------------------------------------------------------

// Count rows after source merging and before the shared bus. The raw collector
// may include session summaries as placeholders, never evidence of a message.
function routeWechatMessages(items, overrides) {
  const conversations = [];
  const counts = { raw: 0, previews: 0, mixedHeld: 0, personalOnly: 0, other: 0, beyond100: 0 };
  for (const item of items) {
    const n = item.messages?.length ?? 0;
    counts.raw += n;
    const conv = withoutWechatPreviews(item);
    const bodies = conv?.messages?.length ?? 0;
    counts.previews += n - bodies;
    if (!conv) continue;
    const scope = overrides[conv.rawKey]?.wechatScope;
    if (scope === 'mixed') {
      counts.mixedHeld += bodies;
      continue;
    }
    if (scope === 'personal') counts.personalOnly += bodies;
    else counts.other += bodies;
    counts.beyond100 += Math.max(0, bodies - 100);
    conversations.push(conv);
  }
  return { conversations, counts };
}

function reconcileArchivedConversations(archive, records, graph, plan) {
  const suppressed = new Set();
  if (!records) return suppressed;
  const hidden = new Set();
  for (const [conv, { raw, peerFingerprint, latestRef, original, built, skipped }] of records) {
    // 预过滤、已入账或命中检查点时没有计划行，仍需核对新关联及原项目身份。
    const match = built?.input ?? matchFoundryEntity(conv, graph);
    const org = match.matchedOrganization;
    const opp = match.matchedOpportunity;
    let actual = built?.input ?? original;
    if (!built && org) {
      const text = [conv.subject ?? '', ...sortConversationMessages(conv.messages).map(m => m.text)].join(' ');
      actual = deriveIntakeIdentity(conv, peerFingerprint, latestRef,
        org.ref?.id ?? org.id, opp?.ref?.id ?? opp?.id, detectTopicBucket(text));
    }
    const direct = archive.planned(actual);
    if (!direct && !archive.planned(original)) continue;
    const signal = built?.input ?? { ...match, ...classifyConversationRules(conv, match) };
    archive.planned({ ...signal, ...(direct ? actual : original) });
    suppressed.add(raw);
    if (built) hidden.add(built);
    if (skipped) hidden.add(skipped);
  }
  plan.planned = plan.planned.filter(item => !hidden.has(item));
  plan.skippedCheckpoint = plan.skippedCheckpoint.filter(item => !hidden.has(item));
  return suppressed;
}

export async function collectAndIngest(options = {}) {
  const {
    mode = 'dry-run',
    gatewayUrl = DEFAULT_GATEWAY_URL,
    gatewayExplicit = false,
    token: explicitToken = null,
    checkpointPath = null,
    windowHours = DEFAULT_WINDOW_HOURS,
    channels = VALID_CHANNELS,
    classifier = 'auto',
    fixturePath = null,
    fixtureData = null,
    overridesPath = DEFAULT_OVERRIDES_PATH,
    knownContactsPath = DEFAULT_KNOWN_CONTACTS_PATH,
    includeNoise = false,
    ownerPersonId = DEFAULT_OWNER_PERSON_ID,
    personalRouteSince = null,
    wechatCollectorOptions = null,
    unifiedCachePath = null,
    publishUnifiedSnapshot = undefined,
    busLockPath = null,
    now = new Date(),
  } = options;

  const archive = loadArchiveSuppression(options.homeDir);
  const gatewayOrigin = assertLoopbackGatewayUrl(gatewayUrl || DEFAULT_GATEWAY_URL);
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const endMs = nowDate.getTime();
  const startMs = endMs - windowHours * 3600_000;
  const startDate = new Date(startMs);
  const env = buildAugmentedEnv(process.env);

  const [checkpoint, overrides, knownContacts] = await Promise.all([
    loadCheckpoint(checkpointPath),
    channels.includes('wechat') ? loadTriageOverrides(overridesPath) : loadOptionalJson(overridesPath),
    loadOptionalJson(knownContactsPath),
  ]);

  // Step 1: Collect from 4 channels (or inject fixture) with strict per-channel isolation
  const collectedByChannel = {};
  const personalEnabled=mode==='dry-run'&&!fixturePath&&!fixtureData&&Number.isFinite(Date.parse(personalRouteSince));
  const personalFrom=personalEnabled?Math.max(startMs,Date.parse(personalRouteSince)):NaN;
  let localImages=[], pendingImages=0;
  let wechatMeta = null;
  const channelMetaByChannel = {};
  const channelErrors = {};
  const channelWarnings = {};
  let fixtureGraph = null;

  if (fixturePath || fixtureData) {
    const loadedFixture = fixtureData ?? JSON.parse(await readFile(fixturePath, 'utf8'));
    if (loadedFixture.graph && typeof loadedFixture.graph === 'object') {
      fixtureGraph = loadedFixture.graph;
    }
    if (loadedFixture.channelErrors && typeof loadedFixture.channelErrors === 'object') {
      for (const [ch, errMsg] of Object.entries(loadedFixture.channelErrors)) {
        if (channels.includes(ch)) {
          channelErrors[ch] = desensitizeIntakeText(errMsg, 240) ?? 'fixture_channel_error';
        }
      }
    }
    if (loadedFixture.channelWarnings && typeof loadedFixture.channelWarnings === 'object') {
      for (const [ch, list] of Object.entries(loadedFixture.channelWarnings)) {
        if (channels.includes(ch) && Array.isArray(list)) {
          channelWarnings[ch] = list.map(w => desensitizeIntakeText(w, 200)).filter(Boolean);
        }
      }
    }

    for (const ch of channels) {
      if (channelErrors[ch]) {
        collectedByChannel[ch] = [];
        continue;
      }
      const rawItems = Array.isArray(loadedFixture.channels?.[ch])
        ? loadedFixture.channels[ch]
        : Array.isArray(loadedFixture.conversations)
          ? loadedFixture.conversations.filter(item => item.channel === ch)
          : [];
      collectedByChannel[ch] = rawItems.map(item => normalizeFixtureConversation(item, ch, nowIso));
    }
  } else {
    const collectorFns = {
      wechat: () =>
        collectWechatChannel({
          startMs,
          nowIso,
          env,
          personalFrom,
          unifiedCachePath,
          ...(wechatCollectorOptions ?? {}),
          overrides,
        }),
      feishu_im: () => collectFeishuImChannel({ startDate, endDate: nowDate, nowIso, env }),
      feishu_mail: () => collectFeishuMailChannel({ startDate, endDate: nowDate, startMs, endMs, nowIso, env }),
      gmail: () => collectGmailChannel({ startDate, endDate: nowDate, startMs, endMs, nowIso, env }),
    };

    const lockOpts = busLockPath ? { lockPath: busLockPath } : undefined;
    await withChannelBusLock('mdn-company-comm-intake', async () => {
      await Promise.all(
        channels.map(async ch => {
          try {
            const result = await collectorFns[ch]();
            collectedByChannel[ch] = result.items ?? [];
            if (ch === 'wechat') {
              localImages = result.localImages ?? [];
              pendingImages = result.pendingImages ?? 0;
              wechatMeta = result.meta ? {
                ...result.meta,
                staleChats: (result.meta.staleChats ?? []).map(sc => ({
                  chat: desensitizeIntakeText(sc.chat, 60) ?? 'session',
                  peerFingerprint: makePeerFingerprint('wechat', `wx:${sc.username || sc.chat}`),
                  status: sc.status ?? 'possibly_stale',
                  chatLatestAt: sc.chatLatestAt ?? null,
                  sessionLastAt: sc.sessionLastAt ?? null,
                })),
              } : null;
            } else if (result.meta && typeof result.meta === 'object') {
              channelMetaByChannel[ch] = { ...result.meta };
            }
            if (result.warnings?.length) {
              channelWarnings[ch] = result.warnings.map(w => desensitizeIntakeText(w, 200)).filter(Boolean);
            }
          } catch (error) {
            collectedByChannel[ch] = [];
            channelMetaByChannel[ch] = { complete: false };
            channelErrors[ch] = desensitizeIntakeText(
              error instanceof Error ? error.message : String(error),
              240,
              'channel_collection_error',
            );
          }
        }),
      );
    }, lockOpts);
  }

  if (collectedByChannel.wechat) {
    // Mixed conversations need message-level review before either automatic fan-out.
    const { conversations, counts } = routeWechatMessages(collectedByChannel.wechat, overrides);
    collectedByChannel.wechat = conversations;
    if (wechatMeta) {
      wechatMeta.messageCounts = { ...counts, published: counts.personalOnly + counts.other };
    }
  }
  const capturedConversations = channels.flatMap(ch => collectedByChannel[ch] ?? []);
  // Fan out before company matching/classification. No private payload in report.
  let personalRoute = null;
  archive.assertCurrent();
  if(personalEnabled){
    const routed=routePersonalFacts(capturedConversations,localImages,new Date(personalFrom).toISOString(),nowIso);
    try {
      const personalClient = (routed.personalEvents.length || routed.reschedules.length) ? await makeProductionPersonalClient():null;
      archive.assertCurrent();
      const counts=await deliverPersonalFacts(routed,{client:personalClient,now:endMs,calendarFrom:process.env.MDN_PERSONAL_CALENDAR_SINCE});
      personalRoute={...counts,pendingImages,status:counts.failed?'partial_error':'ok'};
    } catch { archive.assertCurrent(); personalRoute={status:'personal_action_unavailable',failed:routed.personalEvents.length,pending:routed.reschedules.length,pendingImages}; }
  }
  // Filter before entity lookups, classifier, checkpoint claims and the independent OutreachThread writer.
  const companyCandidates = capturedConversations.filter(conv =>
    conv.channel !== 'wechat' || !overrides[conv.rawKey]?.wechatScope);
  const allConversations = personalEnabled ? removePrivateScheduleFragments(companyCandidates) : companyCandidates;

  // Step 2: Resolve token & connect to live loopback Foundry Gateway for Layer 2 graph matching (and --apply writes)
  const resolvedToken = await resolveCrmSyncToken(explicitToken, options.homeDir);
  if (mode === 'apply' && !resolvedToken) {
    throw new Error('--apply requires --token, MDN_CRM_SYNC_TOKEN, or ~/.mdn-company/tokens.json (tokens["crm-sync"].token)');
  }

  let client = null;
  let gatewayConnected = false;
  let gatewayRelease = null;
  let graph = fixtureGraph ?? { organizations: [], persons: [], opportunities: [] };

  const shouldConnectGateway =
    mode === 'apply' ||
    Boolean(resolvedToken && (gatewayExplicit || explicitToken || (!fixturePath && !fixtureData)));

  if (shouldConnectGateway && resolvedToken) {
    const candidateClient = createLoopbackGatewayClient(gatewayOrigin, resolvedToken);
    try {
      const h = await candidateClient.health();
      client = candidateClient;
      gatewayConnected = true;
      gatewayRelease = h?.ontologyRelease ?? h?.definitionDigest ?? null;
      graph = await loadFoundryGraphFromGateway(client, archive);
      if (typeof client.lookupEntity === 'function' && allConversations.length > 0) {
        const probeKeys = new Map();
        for (const conv of allConversations) {
          const ch = String(conv.channel ?? '').toLowerCase();
          for (const rawPid of conv.peerIds ?? []) {
            const pid = String(rawPid ?? '').trim();
            if (!pid) continue;
            if (pid.includes('@') && !pid.endsWith('@chatroom')) {
              probeKeys.set(`CrmPersonSource::email:${pid.toLowerCase()}`, ['CrmPersonSource', `email:${pid.toLowerCase()}`]);
            } else if (ch === 'wechat' || pid.startsWith('wxid_')) {
              probeKeys.set(`CrmPersonSource::wechat:${pid}`, ['CrmPersonSource', `wechat:${pid}`]);
            } else if (ch === 'feishu_im') {
              probeKeys.set(`CrmPersonSource::feishu_im:${pid}`, ['CrmPersonSource', `feishu_im:${pid}`]);
            }
          }
          const rawKey = String(conv.rawKey ?? '').trim();
          if (rawKey.startsWith('wx:')) {
            if (rawKey.endsWith('@chatroom')) {
              probeKeys.set(`CrmOrganizationSource::wechat_chatroom:${rawKey.slice(3)}`, ['CrmOrganizationSource', `wechat_chatroom:${rawKey.slice(3)}`]);
            } else {
              probeKeys.set(`CrmPersonSource::wechat:${rawKey.slice(3)}`, ['CrmPersonSource', `wechat:${rawKey.slice(3)}`]);
            }
          }
          for (const dom of conv.peerDomains ?? []) {
            const d = String(dom ?? '').trim().toLowerCase();
            if (d) probeKeys.set(`CrmOrganizationSource::domain:${d}`, ['CrmOrganizationSource', `domain:${d}`]);
          }
          const pn = String(conv.peerName ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
          if (pn && pn.length >= 2) {
            probeKeys.set(`CrmPersonSource::peer:${pn}`, ['CrmPersonSource', `peer:${pn}`]);
            probeKeys.set(`CrmOrganizationSource::alias:${pn}`, ['CrmOrganizationSource', `alias:${pn}`]);
          }
        }
        const entityBindings = new Map();
        await mapInBatches([...probeKeys.entries()], 2, async ([cacheKey, [src, extId]]) => {
          const hit = await client.lookupEntity(src, extId);
          if (hit?.bound && hit.ref) entityBindings.set(cacheKey, hit.ref);
        });
        graph.entityBindings = entityBindings;
      }
    } catch (error) {
      if (archive.active || mode === 'apply' || gatewayExplicit) {
        throw error;
      }
      channelWarnings.gateway = [
        `Dry-run could not reach ${gatewayOrigin}; proceeding without live Foundry graph matching`,
      ];
    }
  }

  // Step 3: Build deterministic intake plan (Layers 1 -> 4)
  const records = archive.active ? new Map() : null;
  const plan = await planIntakes({
    conversations: allConversations,
    graph,
    checkpoint,
    overrides: overrides ?? {},
    knownContacts: knownContacts ?? {},
    includeNoise,
    classifier,
    allowRemoteJev: !fixturePath && !fixtureData,
    ownerPersonId,
  }, records, archive);

  archive.assertCurrent();

  // Step 3b: Publish unified raw-channel snapshot & semantic routing table for PersonalLife
  // so PersonalLife reuses fresh WeChat/Gmail captures without duplicate polling or lock contention.
  // Unselected channels MUST be recorded as 'skipped' (never 'ok'), and partial WeChat coverage MUST
  // be recorded as 'partial' (never 'ok') so no downstream consumer mistakes partial capture for complete success.
  let unifiedBusSnapshot = null;
  const wechatCoveragePartial = Boolean(
    wechatMeta &&
      (!(Number(wechatMeta.checkedChatCount) > 0) ||
        wechatMeta.stale ||
        (wechatMeta.unknownShards?.length ?? 0) > 0 ||
        (wechatMeta.staleChatCount ?? 0) > 0 ||
        (wechatMeta.staleChats?.length ?? 0) > 0 ||
        (wechatMeta.ftsFailureCount ?? 0) > 0),
  );
  const unifiedChannelStatus = buildUnifiedChannelStatus(channels, channelErrors);
  if (unifiedChannelStatus.wechat === 'ok' && wechatCoveragePartial) {
    unifiedChannelStatus.wechat = 'partial';
  }
  if (unifiedChannelStatus.gmail === 'ok' && channelMetaByChannel.gmail?.complete === false) {
    unifiedChannelStatus.gmail = 'partial';
  }
  const wechatSnapshotPublishable = ['ok', 'partial'].includes(unifiedChannelStatus.wechat);
  const shouldPublishUnifiedSnapshot =
    publishUnifiedSnapshot === true ||
    (publishUnifiedSnapshot !== false && (mode === 'apply' || Boolean(unifiedCachePath)));
  const effectiveUnifiedCachePath =
    unifiedCachePath || (options.homeDir ? join(options.homeDir, 'state', 'unified-channel-cache.json') : null);
  if (
    shouldPublishUnifiedSnapshot &&
    !fixturePath &&
    !fixtureData &&
    (wechatSnapshotPublishable || unifiedChannelStatus.gmail === 'ok')
  ) {
    try {
      const companyRoutedRawKeys = {};
      const COMPANY_CLAIMED = new Set([
        'existing_client',
        'lead',
        'delivery_issue',
        'internal',
        'vendor_partner',
        'ambiguous',
      ]);
      const PERSONAL_SKIP_REASONS = new Set([
        'unmatched_community_or_lifestyle_group',
        'personal_family_contact_noise',
        'known_contacts_archived',
      ]);
      const rawKeyByPeerFp = new Map();
      for (const conv of allConversations) {
        if (!['wechat', 'gmail'].includes(conv.channel)) continue;
        const fp = makePeerFingerprint(conv.channel, conv.rawKey || conv.peerIds?.[0] || conv.peerName);
        if (conv.rawKey && !rawKeyByPeerFp.has(`${conv.channel}:${fp}`)) {
          rawKeyByPeerFp.set(`${conv.channel}:${fp}`, conv.rawKey);
        }
      }

      const skippedPersonalFingerprints = new Set();
      for (const skipped of plan.skippedPreFilter ?? []) {
        if (!['wechat', 'gmail'].includes(skipped.channel)) continue;
        const fpKey = `${skipped.channel}:${skipped.peerFingerprint}`;
        if (skipped.relationshipClass === 'internal') {
          const actualRawKey = rawKeyByPeerFp.get(fpKey) ?? null;
          companyRoutedRawKeys[skipped.peerFingerprint] = {
            channel: skipped.channel,
            rawKey: actualRawKey || skipped.peerFingerprint,
            relationshipClass: 'internal',
            actionableSales: false,
          };
          if (actualRawKey) {
            companyRoutedRawKeys[actualRawKey] = {
              channel: skipped.channel,
              rawKey: actualRawKey,
              relationshipClass: 'internal',
              actionableSales: false,
            };
          }
          continue;
        }
        if (skipped.relationshipClass === 'personal' || PERSONAL_SKIP_REASONS.has(skipped.reason)) {
          skippedPersonalFingerprints.add(fpKey);
        }
      }

      const recordCompanyClaim = (channel, peerFingerprint, sourceId, relClass, actionableSales) => {
        const actualRawKey = rawKeyByPeerFp.get(`${channel}:${peerFingerprint}`) ?? null;
        const fallbackRawKey =
          channel === 'wechat' && sourceId
            ? `wx:${sourceId.replace(/^wechat-/, '')}`
            : sourceId || peerFingerprint;
        const routedRelClass = relClass === 'lead' && actionableSales ? 'sales_lead' : relClass;
        companyRoutedRawKeys[peerFingerprint] = {
          channel,
          rawKey: actualRawKey || fallbackRawKey,
          relationshipClass: relClass,
          actionableSales: Boolean(actionableSales),
        };
        if (actualRawKey) {
          companyRoutedRawKeys[actualRawKey] = {
            channel,
            rawKey: actualRawKey,
            relationshipClass: routedRelClass,
            actionableSales: Boolean(actionableSales),
          };
        }
      };

      for (const item of plan.planned) {
        if (COMPANY_CLAIMED.has(item.input.relationshipClass)) {
          recordCompanyClaim(
            item.channel,
            item.peerFingerprint,
            item.input.sourceId,
            item.input.relationshipClass,
            Boolean(item.input.actionableSales),
          );
        }
      }

      const existingMetaMap = graph?.existingIntakeMetaBySourceId;
      const getExistingMeta = (ch, sid) => {
        if (!sid || !existingMetaMap) return null;
        const key = `${ch}:${sid}`;
        return existingMetaMap instanceof Map ? (existingMetaMap.get(key) ?? null) : (existingMetaMap[key] ?? null);
      };
      for (const skipped of plan.skippedCheckpoint ?? []) {
        if (!['wechat', 'gmail'].includes(skipped.channel)) continue;
        const fpKey = `${skipped.channel}:${skipped.peerFingerprint}`;
        if (skippedPersonalFingerprints.has(fpKey)) continue;
        const existingMeta = getExistingMeta(skipped.channel, skipped.sourceId);
        const prevCheckpointFp = checkpoint?.channels?.[skipped.channel]?.fingerprints?.[skipped.peerFingerprint];
        const relClass =
          existingMeta?.relationshipClass ?? skipped.relationshipClass ?? prevCheckpointFp?.relationshipClass ?? null;
        const actionableSales = Boolean(
          existingMeta?.actionableSales ?? skipped.actionableSales ?? prevCheckpointFp?.actionableSales ?? false,
        );
        if (relClass && COMPANY_CLAIMED.has(relClass)) {
          recordCompanyClaim(
            skipped.channel,
            skipped.peerFingerprint,
            skipped.sourceId ?? prevCheckpointFp?.sourceId ?? null,
            relClass,
            actionableSales,
          );
        }
      }

      for (const conv of allConversations) {
        if (!['wechat', 'gmail'].includes(conv.channel)) continue;
        const fp = makePeerFingerprint(conv.channel, conv.rawKey || conv.peerIds?.[0] || conv.peerName);
        if (skippedPersonalFingerprints.has(`${conv.channel}:${fp}`)) continue;
        const m = matchFoundryEntity(conv, graph);
        const orgRole = m?.matchedOrganization
          ? (m.matchedOrganization.properties ?? m.matchedOrganization).orgRole
          : null;
        if (orgRole && ['client', 'prospect', 'mixed', 'internal', 'vendor', 'partner'].includes(orgRole)) {
          companyRoutedRawKeys[conv.rawKey] = {
            channel: conv.channel,
            rawKey: conv.rawKey,
            relationshipClass: orgRole === 'internal' ? 'internal' : orgRole === 'vendor' || orgRole === 'partner' ? 'vendor_partner' : 'existing_client',
            matchedOrgName: (m.matchedOrganization.properties ?? m.matchedOrganization).name ?? null,
          };
        }
      }
      unifiedBusSnapshot = writeUnifiedChannelSnapshot(
        {
          generatedAt: nowIso,
          windowHours,
          channelStatus: unifiedChannelStatus,
          ...(wechatMeta && wechatSnapshotPublishable
            ? { channelMeta: { wechat: wechatMeta } }
            : {}),
          companyRoutedRawKeys,
          channels: {
            wechat: wechatSnapshotPublishable ? collectedByChannel.wechat ?? [] : [],
            gmail: unifiedChannelStatus.gmail === 'ok' ? collectedByChannel.gmail ?? [] : [],
          },
        },
        effectiveUnifiedCachePath ? { cachePath: effectiveUnifiedCachePath } : undefined,
      );
    } catch (err) {
      channelWarnings.unified_bus = [
        `Unified channel snapshot warning: ${desensitizeIntakeText(err instanceof Error ? err.message : String(err), 140)}`,
      ];
    }
  }

  // 原始快照与路由使用完整计划。归档冲突须在任何公司写入、回填及检查点之前报告。
  const suppressed = reconcileArchivedConversations(archive, records, graph, plan);
  // Step 4: Execute IngestCommunicationIntake in --apply mode
  const executedIngests = [];
  const ingestErrors = [];
  const channelsWithIngestErrors = new Set();
  const failedPeerKeysByChannel = new Map();

  if (mode === 'apply') {
    for (const item of plan.planned) {
      archive.assertCurrent();
      try {
        const result = await client.invokeIngestAction(item.requestId, item.input);
        executedIngests.push({
          channel: item.channel,
          sourceId: item.input.sourceId,
          projectKey: item.input.projectKey,
          requestId: item.requestId,
          relationshipClass: item.input.relationshipClass,
          matchedOrganizationId: item.input.matchedOrganization?.id ?? null,
          matchedOpportunityId: item.input.matchedOpportunity?.id ?? null,
          resultRef: result,
        });
        // P1 + v0.5.1: Sync OutreachThread strictly for external 1:1 / email business threads (never group/internal/self-stub)
        const INVALID_OUTREACH_PEER_A = /^(?:Sonic|我|飞书单聊|飞书会话|未知|外部联系人)$/i;
        const INTERNAL_GROUP_PEER_A = /FDE✘|马渭刚|蒋臻|and \d+ more|交流群|互助群|社区/i;
        if (
          item.outreachMeta &&
          !item.isGroup &&
          !NON_BUSINESS_CLASSES.has(item.input.relationshipClass) &&
          !INVALID_OUTREACH_PEER_A.test(String(item.outreachMeta.peerLabel ?? '')) &&
          !INTERNAL_GROUP_PEER_A.test(String(item.outreachMeta.peerLabel ?? '')) &&
          (item.outreachMeta.direction === 'outbound' ||
            item.outreachMeta.direction === 'bidirectional' ||
            item.input.actionableSales)
        ) {
          const thrPayload = compact({
            ...item.outreachMeta,
            latestIntake: result?.type === 'CommunicationIntake' ? result : undefined,
          });
          const thrReqId = `outreach-sync-${sha256Hex(JSON.stringify([item.outreachMeta.channel, item.outreachMeta.threadRef, item.digest])).slice(0, 40)}`;
          archive.assertCurrent();
          await client.invokeUpsertOutreachThread(thrReqId, thrPayload).catch(err => {
            if (!channelWarnings[item.channel]) channelWarnings[item.channel] = [];
            channelWarnings[item.channel].push(
              `OutreachThread sync warning: ${desensitizeIntakeText(err instanceof Error ? err.message : String(err), 140)}`,
            );
          });
        }
      } catch (error) {
        archive.assertCurrent();
        const errMsg = error instanceof Error ? error.message : String(error);
        if (error?.httpStatus === 409 && /Request ID already used/i.test(errMsg)) {
          plan.skippedCheckpoint.push({
            channel: item.channel,
            peerFingerprint: item.peerFingerprint,
            sourceId: item.input.sourceId,
            reason: 'already_ingested_409',
          });
          continue;
        }
        channelsWithIngestErrors.add(item.channel);
        if (!failedPeerKeysByChannel.has(item.channel)) {
          failedPeerKeysByChannel.set(item.channel, new Set());
        }
        failedPeerKeysByChannel.get(item.channel).add(item.peerFingerprint);
        ingestErrors.push({
          channel: item.channel,
          sourceId: item.input.sourceId,
          requestId: item.requestId,
          message: desensitizeIntakeText(errMsg, 300),
        });
      }
    }

    // Step 4b: Guarantee ALL outbound/bidirectional external client/partner emails & 1:1 chats in window are tracked in OutreachThread
    // v0.5.0 strict guard: NEVER create OutreachThread for group chats, internal colleagues, vendors, self-labels, or generic placeholders.
    const syncedThreadKeys = new Set();
    const INVALID_PEER_RE = /^(?:Sonic|我|飞书单聊|飞书会话|未知|外部联系人)$/i;
    for (const conv of allConversations) {
      if (suppressed.has(conv) || conv.automated || conv.isGroup) continue;
      if (/FDE✘|马渭刚|蒋臻|and \d+ more/i.test(String(conv.peerName ?? ''))) continue;
      const msgs = Array.isArray(conv.messages) ? conv.messages : [];
      let lastOut;
      let lastIn;
      for (const m of msgs) {
        const ts = normalizeIsoTimestamp(m.occurredAt, normalizeIsoTimestamp(conv.occurredAt));
        const isSelfWechat = conv.channel === 'wechat' && /^sonic\b|sonic0923/i.test(String(m.sender ?? ''));
        if (m.direction === 'outbound' || isSelfWechat) {
          if (!lastOut || ts > lastOut) lastOut = ts;
        } else {
          if (!lastIn || ts > lastIn) lastIn = ts;
        }
      }
      if (!lastOut && conv.direction === 'outbound') lastOut = normalizeIsoTimestamp(conv.occurredAt);
      if (!lastIn && conv.direction === 'inbound' && msgs.length === 0) lastIn = normalizeIsoTimestamp(conv.occurredAt);
      if (!lastOut && !lastIn) continue;

      const match = matchFoundryEntity(conv, graph);
      const matchedOrg = match?.matchedOrganization ?? null;
      const orgRole = matchedOrg ? (matchedOrg.properties ?? matchedOrg).orgRole : null;
      if (orgRole && ['internal', 'vendor'].includes(orgRole)) continue;
      if (!lastOut && !matchedOrg) continue;
      if (!matchedOrg && !['feishu_mail', 'gmail'].includes(conv.channel)) continue;

      const peerFp = makePeerFingerprint(conv.channel, conv.rawKey || conv.peerIds?.[0] || conv.peerName);
      const safeThreadRef = makeSafeKey([conv.channel, conv.rawSourceRef || conv.rawKey || peerFp], 'thr');
      const dedupeTag = `${conv.channel}:${safeThreadRef}`;
      if (syncedThreadKeys.has(dedupeTag)) continue;
      syncedThreadKeys.add(dedupeTag);

      const rawPeerLabel = desensitizeIntakeText(conv.peerName, 120);
      const peerLabel =
        rawPeerLabel && !INVALID_PEER_RE.test(rawPeerLabel)
          ? rawPeerLabel
          : matchedOrg
            ? desensitizeIntakeText((matchedOrg.properties ?? matchedOrg).name, 120)
            : desensitizeIntakeText(conv.subject, 60, null);
      if (!peerLabel || INVALID_PEER_RE.test(peerLabel)) continue;
      const subj = desensitizeIntakeText(conv.subject, 200, `${peerLabel} 沟通跟进`);
      const summarySeed = buildConversationSummarySeed(msgs, conv.subject);
      const matchedOrgId = matchedOrg?.ref?.id ?? matchedOrg?.id;
      const matchedOppId = match?.matchedOpportunity?.ref?.id ?? match?.matchedOpportunity?.id;
      const thrPayload = compact({
        channel: conv.channel,
        threadRef: safeThreadRef,
        name: `${peerLabel} · ${conv.channel} · ${subj}`.slice(0, 500),
        peerLabel,
        peerFingerprint: peerFp,
        subject: subj,
        direction: lastOut && lastIn ? 'bidirectional' : lastOut ? 'outbound' : 'inbound',
        lastOutboundAt: lastOut,
        lastInboundAt: lastIn,
        lastMessageSummary: desensitizeIntakeText(summarySeed, 240, subj),
        ownerPerson: { type: 'Person', id: ownerPersonId },
        organization: matchedOrgId ? { type: 'Organization', id: matchedOrgId } : undefined,
        opportunity: matchedOppId && matchedOrgId ? { type: 'Opportunity', id: matchedOppId } : undefined,
        occurredAt: normalizeIsoTimestamp(conv.occurredAt),
      });
      const thrReqId = `outreach-backfill-${sha256Hex(JSON.stringify([conv.channel, safeThreadRef, lastOut ?? '', lastIn ?? ''])).slice(0, 40)}`;
      archive.assertCurrent();
      await client.invokeUpsertOutreachThread(thrReqId, thrPayload).catch(err => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/Request ID already used/i.test(msg)) {
          if (!channelWarnings[conv.channel]) channelWarnings[conv.channel] = [];
          channelWarnings[conv.channel].push(`OutreachThread backfill warning: ${desensitizeIntakeText(msg, 120)}`);
        }
      });
    }

    // Step 5: Atomically save checkpoint:
    // - Preserve previous channel state verbatim when source-level collection errored;
    // - When collection succeeded with partial item ingest errors, advance watermarks for
    //   all succeeded/pre-filtered items while excluding only the failed peer fingerprints
    //   so succeeded items never re-trigger HTTP 409 idempotency conflicts on the next run.
    if (checkpointPath) {
      const staleWechatPeers = new Set(
        [
          ...(wechatMeta?.lagDiagnostics ?? []).map(d => d?.peerFingerprint),
          ...(wechatMeta?.staleChats ?? []).map(s => s?.peerFingerprint),
        ].filter(Boolean),
      );
      const nextChannels = {};
      // Preserve any previously tracked channels untouched
      for (const [ch, prevState] of Object.entries(checkpoint?.channels ?? {})) {
        nextChannels[ch] = prevState;
      }
      for (const ch of channels) {
        if (channelErrors[ch]) {
          // Preserve previous watermark verbatim when channel collection errored
          if (checkpoint?.channels?.[ch]) {
            nextChannels[ch] = checkpoint.channels[ch];
          }
          continue;
        }
        const prevChannel = checkpoint?.channels?.[ch];
        const prevFingerprints = prevChannel?.fingerprints ?? {};
        const failedPeers = failedPeerKeysByChannel.get(ch);
        const mergedFingerprints = { ...prevFingerprints };
        for (const [fp, entry] of Object.entries(plan.watermarkUpdatesByChannel[ch] ?? {})) {
          if (failedPeers?.has(fp) || archive.source(ch, entry.sourceId)) continue;
          // Never advance per-chat watermark for stale/incomplete WeChat sessions
          if (ch === 'wechat' && staleWechatPeers.has(fp)) continue;
          mergedFingerprints[fp] = entry;
        }
        const isPartialWechat = ch === 'wechat' && wechatCoveragePartial;
        const isIncompleteChannel = isPartialWechat || channelMetaByChannel[ch]?.complete === false;
        nextChannels[ch] = {
          lastCollectedAt:
            channelsWithIngestErrors.has(ch) || isIncompleteChannel
              ? prevChannel?.lastCollectedAt ?? null
              : nowIso,
          ...(ch === 'wechat'
            ? {
                coverageStatus: isPartialWechat ? 'partial' : 'complete',
                unknownShards: wechatMeta?.unknownShards ?? [],
                staleChatCount: wechatMeta?.staleChatCount ?? 0,
              }
            : {}),
          fingerprints: mergedFingerprints,
        };
      }
      const nextCheckpoint = {
        schemaVersion: 'mdn-comm-intake-checkpoint-v1',
        updatedAt: nowIso,
        channels: nextChannels,
      };
      archive.assertCurrent();
      await saveCheckpoint(checkpointPath, nextCheckpoint);
    }
  }

  archive.assertCurrent();
  const collectedCountsByChannel = {};
  const plannedCountsByChannel = {};
  for (const ch of channels) {
    collectedCountsByChannel[ch] = (collectedByChannel[ch] ?? []).length;
    plannedCountsByChannel[ch] = plan.planned.filter(item => item.channel === ch).length;
  }

  const incompleteChannels = channels.filter(
    ch =>
      Object.hasOwn(channelErrors, ch) ||
      channelMetaByChannel[ch]?.complete === false ||
      (ch === 'wechat' && (!wechatMeta || wechatCoveragePartial)),
  );
  const cloudCoveragePartial = channels.some(
    ch => ch !== 'wechat' && channelMetaByChannel[ch]?.complete === false,
  );
  const anyCoveragePartial = wechatCoveragePartial || cloudCoveragePartial;
  const hasErrors = Object.keys(channelErrors).length > 0 || ingestErrors.length > 0;
  const combinedChannelMeta = {
    ...channelMetaByChannel,
    ...(wechatMeta
      ? {
          wechat: {
            complete: !wechatCoveragePartial,
            stale: Boolean(wechatMeta.stale),
            // The snapshot is atomic. If it failed to publish, keep the
            // route counts but never claim the eligible bodies reached it.
            messageCounts: unifiedBusSnapshot ? wechatMeta.messageCounts
              : { ...wechatMeta.messageCounts, published: 0, beyond100: 0 },
            unknownShards: wechatMeta.unknownShards ?? [],
            checkedChatCount: wechatMeta.checkedChatCount,
            ...(wechatMeta.limitedChatCount ? { limitedChatCount: wechatMeta.limitedChatCount } : {}),
            ...(wechatMeta.undatedMessages ? { undatedMessages: wechatMeta.undatedMessages } : {}),
            ...(wechatMeta.identityHolds ? { identityHolds: wechatMeta.identityHolds } : {}),
            staleChatCount: wechatMeta.staleChatCount,
            staleChats: wechatMeta.staleChats,
            lagDiagnostics: wechatMeta.lagDiagnostics,
            ...(wechatMeta.daemonSearch ? { daemonSearch: wechatMeta.daemonSearch } : {}),
            ftsFailureCount: wechatMeta.ftsFailureCount,
            ftsFallbackUsed: Boolean(wechatMeta.ftsFallbackUsed),
            ftsRecoveredThreads: Number(wechatMeta.ftsRecoveredThreads ?? 0),
            ftsRecoveredMessages: Number(wechatMeta.ftsRecoveredMessages ?? 0),
            ftsLatestTs: wechatMeta.ftsLatestTs ?? null,
          },
        }
      : {}),
  };
  const report = {
    status: hasErrors ? 'partial_error' : anyCoveragePartial ? 'partial_coverage' : 'ok',
    coverageStatus: anyCoveragePartial ? 'partial' : 'complete',
    mode,
    collectedAt: nowIso,
    windowHours,
    channels,
    classifier,
    includeNoise,
    gatewayUrl: gatewayOrigin,
    gatewayConnected,
    gatewayRelease,
    checkpointPath: checkpointPath ?? null,
    collectedCountsByChannel,
    ...(incompleteChannels.length > 0 ? { incompleteChannels } : {}),
    plannedCount: plan.planned.length,
    plannedCountsByChannel,
    skippedCheckpoint: plan.skippedCheckpoint.length,
    skippedPreFilter: plan.skippedPreFilter.length,
    skippedPreFilterDetails: plan.skippedPreFilter,
    executedWrites: executedIngests.length,
    executedIngests,
    unifiedBusSnapshot,
    ...(Object.keys(combinedChannelMeta).length > 0 ? { channelMeta: combinedChannelMeta } : {}),
    personalRoute,
    channelErrors,
    channelWarnings,
    classifierWarnings: plan.classifierWarnings,
    ingestErrors,
    desensitizationPassed: true,
    ...(mode === 'dry-run'
      ? {
          plannedPayloads: plan.planned.map(item => ({
            requestId: item.requestId,
            matchSource: item.matchSource,
            ambiguousMatch: item.ambiguousMatch,
            input: item.input,
          })),
        }
      : {}),
  };

  assertNoSensitiveLeakage(report, 'comm_intake_final_report');
  return report;
}

// ---------------------------------------------------------------------------
// CLI Argument Parser & Entrypoint
// ---------------------------------------------------------------------------

export function parseCliArgs(argv) {
  let mode = 'dry-run';
  let gatewayUrl = process.env.MDN_GATEWAY_URL?.trim() || DEFAULT_GATEWAY_URL;
  let gatewayExplicit = Boolean(process.env.MDN_GATEWAY_URL?.trim());
  let token = process.env.MDN_CRM_SYNC_TOKEN?.trim() || null;
  let checkpointPath = null;
  let windowHours = DEFAULT_WINDOW_HOURS;
  let channels = [...VALID_CHANNELS];
  let classifier = 'auto';
  let fixturePath = null;
  let overridesPath = DEFAULT_OVERRIDES_PATH;
  let knownContactsPath = DEFAULT_KNOWN_CONTACTS_PATH;
  let includeNoise = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') mode = 'dry-run';
    else if (arg === '--apply') mode = 'apply';
    else if (arg === '--gateway') {
      gatewayUrl = String(argv[++i] ?? '').trim();
      gatewayExplicit = true;
    } else if (arg === '--token') {
      token = String(argv[++i] ?? '').trim();
    } else if (arg === '--checkpoint') {
      checkpointPath = resolve(argv[++i] ?? '');
    } else if (arg === '--window-hours') {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error('--window-hours must be a positive number');
      windowHours = n;
    } else if (arg === '--channels') {
      const list = String(argv[++i] ?? '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      if (list.length === 0) throw new Error('--channels must list at least one channel');
      for (const ch of list) {
        if (!VALID_CHANNELS.includes(ch)) {
          throw new Error(`Unknown channel '${ch}' (valid: ${VALID_CHANNELS.join(', ')})`);
        }
      }
      channels = [...new Set(list)];
    } else if (arg === '--classifier') {
      const val = String(argv[++i] ?? '').trim();
      if (!['auto', 'jev', 'rules'].includes(val)) {
        throw new Error(`Invalid --classifier '${val}' (valid: auto|jev|rules)`);
      }
      classifier = val;
    } else if (arg === '--fixture') {
      fixturePath = resolve(argv[++i] ?? '');
    } else if (arg === '--overrides') {
      overridesPath = resolve(argv[++i] ?? '');
    } else if (arg === '--known-contacts') {
      knownContactsPath = resolve(argv[++i] ?? '');
    } else if (arg === '--include-noise') {
      includeNoise = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    mode,
    gatewayUrl,
    gatewayExplicit,
    token,
    checkpointPath,
    windowHours,
    channels,
    classifier,
    fixturePath,
    overridesPath,
    knownContactsPath,
    includeNoise,
    help,
  };
}

function usageText() {
  return [
    'Usage: node mdn-foundry/sync/collect-comm-intake.mjs [options]',
    '',
    'Options:',
    '  --dry-run                  Collect, filter, match & classify without writing (default)',
    '  --apply                    Invoke IngestCommunicationIntake on loopback Gateway & update checkpoint',
    `  --gateway <url>            Loopback Gateway URL (env MDN_GATEWAY_URL, default ${DEFAULT_GATEWAY_URL})`,
    '  --token <token>            crm-sync Bearer token (env MDN_CRM_SYNC_TOKEN or ~/.mdn-company/tokens.json)',
    '  --checkpoint <path>        Per-channel watermark JSON file',
    `  --window-hours <N>         Lookback window in hours (default ${DEFAULT_WINDOW_HOURS})`,
    `  --channels <csv>           Channels to collect (default ${VALID_CHANNELS.join(',')})`,
    '  --classifier <auto|jev|rules>  Classification mode (default auto)',
    '  --fixture <path.json>      Inject pre-collected 4-channel fixture (zero external CLI calls)',
    `  --overrides <path>         Overrides JSON path (default ${DEFAULT_OVERRIDES_PATH})`,
    `  --known-contacts <path>    Frozen known-contacts JSON path (default ${DEFAULT_KNOWN_CONTACTS_PATH})`,
    '  --include-noise            Include pre-filtered noise in ingest plan so Automate archives them',
    '  -h, --help                 Show this help message',
  ].join('\n');
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(usageText());
      process.exit(0);
    }
    const report = await collectAndIngest(opts);
    console.log(JSON.stringify(report, null, 2));
    const allChannelsFailed =
      report.channels.length > 0 && Object.keys(report.channelErrors).length === report.channels.length;
    if (report.ingestErrors.length > 0 || allChannelsFailed) {
      process.exit(1);
    }
  } catch (error) {
    const safeMsg = desensitizeIntakeText(error instanceof Error ? error.message : String(error), 800, 'error');
    console.error(JSON.stringify({ status: 'error', error: safeMsg }));
    process.exit(1);
  }
}
