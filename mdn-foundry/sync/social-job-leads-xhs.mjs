/**
 * Channel B: Xiaohongshu (`xhs` CLI) AI Recruiting & B2B Opportunity Collector
 * WITH Antigravity `gemini-4-neon-xhigh` Multimodal Vision Extraction.
 *
 * STRICT SAFETY & COMPLIANCE INVARIANTS:
 *   - Uses ONLY read-only `xhs` CLI subcommands (`search`, `read`, `comments`).
 *   - NEVER invokes any write command (`comment`, `reply`, `post`, `like`, `follow`, etc.).
 *   - Conservative human pacing: bounded max queries & notes, randomized 2-5s polite delay between reads.
 *   - FAIL-CLOSED IMMEDIATELY on any auth, CAPTCHA, verification, IP block, 429, or risk-control error.
 *   - NEVER implements or invokes any CAPTCHA solver, anti-bot bypass, login-wall bypass, or stealth evasion.
 *   - NEVER logs, prints, or exposes the Antigravity proxy API key.
 *   - Note: `xhs` CLI does not support web DM; all outreach stays in Tier-2 human-approved drafts.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function requestSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export const DEFAULT_XHS_BIN = process.env.XHS_BIN?.trim() || '/Users/proerror/.local/bin/xhs';
export const DEFAULT_XHS_QUERIES = [
  'AI 创业 招聘',
  'AI native 招聘',
  'Founding Engineer 招聘',
  'AI 出海 招聘',
  'Agent 创业 招聘',
  'AI 初创 团队 招人',
  'Forward Deployed Engineer 招聘',
  'AI 产品 早期 招聘',
];

const shanghaiDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function xhsShanghaiDate(dateInput = new Date()) {
  return shanghaiDate.format(new Date(dateInput));
}

export function selectXhsDailyRotationQueries(dateInput) {
  const offset = Number(xhsShanghaiDate(dateInput).slice(-2)) % 2 ? 0 : 4;
  const queries = DEFAULT_XHS_QUERIES.slice(offset, offset + 4);
  if (queries.length !== 4) throw new Error('小红书轮换词配置错误');
  return queries;
}

export function resolveXhsSourceAgentQueries({ dateInput, queries, maxQueries = 4 } = {}) {
  const cap = Number.isInteger(maxQueries) ? Math.min(5, Math.max(1, maxQueries)) : 4;
  return (queries ?? selectXhsDailyRotationQueries(dateInput)).slice(0, cap);
}

// xhs_cli 的 api_error 可能在外层 JSON 字符串内再嵌一层 ASCII 转义的 JSON。
function decodeXhsError(value) {
  return String(value ?? '').replace(/\\{1,2}u([a-f\d]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\"/g, '"');
}

const XHS_CODE_RE = /"code"\s*:\s*"?(-100|30001[1235])\b/;
function xhsRiskCode(text) {
  return XHS_CODE_RE.exec(text)?.[1] ?? /\b(30001[1235])\b/.exec(text)?.[1] ?? /^(-100)\b/.exec(text.trim())?.[1];
}

export function classifyFailClosedWireCode(reason) {
  const text = decodeXhsError(reason);
  const code = xhsRiskCode(text);
  if (code === '-100') return 'not_authenticated';
  if (code === '300015') return 'captcha_required';
  if (code) return 'rate_limited_risk';
  if (/captcha|verification_required|verify.?slider|need.?verify|安全验证|人机验证|滑块|\b461\b/i.test(text)) return 'captcha_required';
  if (/not_authenticated|session.?expired|no.?cookie|请先?登录|未登录|登录已过期/i.test(text)) return 'not_authenticated';
  return 'rate_limited_risk';
}

export function resolveDefaultXhsQueries(envValue = process.env.MDN_XHS_QUERIES) {
  if (typeof envValue === 'string' && envValue.trim()) {
    const parsed = envValue
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsed.length > 0) return parsed;
  }
  return [...DEFAULT_XHS_QUERIES];
}

export const VALID_COMPANY_CATEGORIES = [
  'ai_native_startup',
  'ai_startup',
  'big_tech',
  'research_lab',
  'traditional_enterprise',
  'agency_or_recruiter',
  'unknown',
];

export const VALID_COMPANY_STAGES = [
  'pre_seed_or_indie',
  'seed_or_angel',
  'series_a_b',
  'growth',
  'public_or_giant',
  'unknown',
];

const EXCLUDED_LARGE_ORG_CATEGORIES = new Set([
  'big_tech',
  'research_lab',
  'traditional_enterprise',
]);

export const DEFAULT_VISION_BASE_URL =
  process.env.MDN_SOCIAL_VISION_BASE_URL?.trim() || 'http://127.0.0.1:8317/v1';
export const DEFAULT_VISION_MODEL =
  process.env.MDN_SOCIAL_VISION_MODEL?.trim() || 'gemini-4-neon-xhigh';
export const DEFAULT_PROXY_CONFIG_PATH = join(homedir(), '.cli-proxy-api', 'config.yaml');

export const MAX_QUERIES_HARD_CAP = 8;
export const MAX_NOTES_PER_QUERY_DEFAULT = 6;
export const MAX_NOTES_PER_QUERY_HARD_CAP = 20;
export const MAX_IMAGES_PER_NOTE_DEFAULT = 4;
export const MAX_IMAGES_PER_NOTE_HARD_CAP = 4;
export const MAX_SINGLE_IMAGE_RAW_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_ENCODED_IMAGE_BYTES = 4 * 1024 * 1024;
export const MIN_POLITE_DELAY_MS = 2000;
export const MAX_POLITE_DELAY_MS = 5000;
export const DEFAULT_WINDOW_DAYS = 14;

const FAIL_CLOSED_ERROR_CODES = new Set([
  'not_authenticated',
  'verification_required',
  'ip_blocked',
  'signature_error',
  'rate_limited',
  'risk_control',
  'captcha_required',
]);

const FAIL_CLOSED_TEXT_RE =
  /risk_control|signature_error|not_authenticated|verification_required|ip_blocked|session.?expired|no.?cookie|captcha|verify.?slider|need.?verify|rate.?limit|too many requests|\b429\b|\b461\b|\b471\b|访问受限|安全验证|人机验证|滑块|风控|访问频次异常|账号异常|频次过[高快]|操作(?:太|过于)频繁|请先?登录|未登录|登录已过期|异常访问/i;

// Obvious spam, training bootcamps, paid courses, and clickbait pre-filters
const SPAM_OR_BOOTCAMP_PATTERNS = [
  { reason: 'training_bootcamp', re: /训练营|培训班|速成班|实训营|高薪就业班|转行班|保就业|包就业|零基础学|0基础学|零基础转行|0基础转行/u },
  { reason: 'paid_course_or_lead_magnet', re: /免费领(?:取)?资料|评论区(?:扣|回复)\s*(?:666|111|资料|领取)|私信领(?:取)?(?:课|资料|合集)|资料包免费|教程合集|卖课|付费社群|副业变现|月入过万|副业接单教学/u },
  { reason: 'interview_prep_content', re: /面试题汇总|八股文|面试真题|面经合集|简历模板免费|保姆级教程|手把手教你/u },
  { reason: 'clickbait_general', re: /普通人如何用AI赚钱|AI副业|躺赚|副业搞钱|变现指南/u },
];

const JOB_SEEKER_SELF_POST_RE =
  /(?:求内推|求捞|找工作(?:求助|好难)|求职日记|待业第?\d+|投了\d+份简历|被拒了|求各位大佬捞|本人求职|求一份.*工作|找实习中|26届求职|25届求职)/u;

const HIRING_OR_B2B_SIGNAL_RE =
  /招聘|招人|诚聘|急招|热招|扩招|社招|校招|直招|内推|寻|招募|外包|合作|接单|甲方|项目外包|技术合作|顾问|架构师|工程师|研发|开发|岗位|JD|投递|简历|邮箱|Base|薪资|年薪|\d+\s*[-~]\s*\d+\s*[Kk]|Founding|Forward\s*Deployed|Product\s*Engineer|Growth\s*Engineer|全栈|早期成员|合伙人|FDE|Agent|智能体/i;

const COMPANY_B2B_PATTERNS = [
  /AI\s*外包/i,
  /外包(?:合作|需求|项目|团队|开发)/u,
  /承接.{0,12}(?:AI|项目)|个人外包|找.{0,8}外包/u,
  /项目合作|技术合作|商务合作|长期合作|寻(?:找)?(?:AI|开发|技术)?团队/u,
  /企业\s*AI\s*(?:落地|转型|导入|定制|咨询|顾问|改造)/i,
  /AI\s*(?:咨询|顾问|解决方案|代理|服务商|定制开发|工作流定制|系统定制)/i,
  /甲方(?:需求|找|寻)|有预算.*找.*(?:团队|开发|做)/u,
  /\b(?:FDE|Forward\s*Deployed|B2B|Agency|Consulting|POC|SOW)\b/i,
  /招(?:募)?(?:AI)?(?:合作伙伴|技术合伙人|开发团队|供应商|外协)/u,
];

const PERSONAL_AI_ROLE_PATTERNS = [
  /(?:AI|Agent|智能体|大模型|LLM|应用)\s*(?:工程师|架构师|开发|研发|负责人|总监|专家|CTO|顾问)/i,
  /招聘|诚聘|急招|热招|直招|社招|内推|岗(?:位)?|全职|兼职|远程办公|Base|月薪|年薪|\d+\s*[-~]\s*\d+\s*[Kk]/i,
  /简历(?:投递|请发|发送|直投)|投递邮箱|JD/i,
];

const AI_TECH_RE =
  /AI|Agent|智能体|大模型|LLM|RAG|MCP|AIGC|Coze|Dify|LangGraph|Claude|GPT|工作流|Workflow|提示词|Prompt|多智能体|Harness|Founding\s*Engineer|Forward\s*Deployed|FDE|AI[\s-]*native|出海.*(?:SaaS|工具|产品|创业)/i;

const INTERN_OR_CAMPUS_RE =
  /实习生|暑期实习|日常实习|寒假实习|科研实习|校招|校园招聘|应届生|秋招|春招|2[5678]届|管培生|\bintern\b|\binternship\b|\bcampus\b/i;

const EXPERIENCED_OR_FULLTIME_RE =
  /社招|全职|正式岗|资深|高级|专家|架构师|负责人|总监|合伙人|技术带头人|Founding\s*Engineer|Forward\s*Deployed|\bFDE\b|Staff\s*Engineer|Principal|Tech\s*Lead|\bCTO\b|\bVP\b|外包|甲方|项目合作/i;

const RESEARCH_LAB_RE =
  /上海人工智能实验室|Shanghai\s*AI\s*Lab|智源研究院|\bBAAI\b|中科院|中国科学院|研究所|课题组|大学实验室|高校实验室|鹏城实验室|之江实验室/i;

const BIG_TECH_RE =
  /(?<![前原])(?:阿里云|阿里巴巴|淘宝|天猫|蚂蚁集团|字节跳动|抖音|飞书|火山引擎|腾讯|微信事业群|百度|华为|美团|京东|拼多多|网易|小米|快手|滴滴|携程|微软|Microsoft|Google|Meta|Amazon|AWS|Apple|NVIDIA|英伟达|Oracle|IBM)/i;

const TRADITIONAL_ENTERPRISE_RE =
  /(?<![前原])(?:博世|Bosch|西门子|Siemens|宝马|奔驰|大众汽车|比亚迪|上汽|广汽|中国平安|招商银行|工商银行|建设银行|农业银行|国有银行|国企|央企|中国移动|中国电信|中国联通|埃森哲|德勤|普华永道|麦肯锡)/i;

const AGENCY_RE = /猎头|\bRPO\b|劳务派遣|人力外包|代招|猎聘顾问/i;

const AI_NATIVE_STARTUP_CUE_RE =
  /AI[\s-]*native|Founding\s*Engineer|Forward\s*Deployed|\bFDE\b|AI\s*出海|出海\s*(?:AI|SaaS|产品|应用|工具|团队)|Product\s*Engineer|Growth\s*Engineer|创始人直招|老板直招|CTO直招|CEO直招|早期团队|核心早期成员|从\s*0\s*到\s*1|0-?1|奇绩创坛|MiraclePlus|\bY\s*Combinator\b|\bYC\b|天使轮|种子轮|Pre-?A|\bSeed\b|Series\s*[AB]|独立开发|小而美|期权|股权激励|前(?:阿里|字节|腾讯|华为|百度|美团|大厂|谷歌|微软|Meta|OpenAI).{0,12}(?:创业|创立|联合创始|CTO|CEO)/i;

const AI_STARTUP_CUE_RE =
  /(?:AI|Agent|智能体|大模型|LLM|AIGC|具身智能).{0,8}(?:创业|初创)|(?:创业|初创)(?:公司|团队).{0,16}(?:AI|Agent|大模型|LLM|智能体)/i;

const EX_BIG_TECH_FOUNDER_RE =
  /前(?:阿里|字节|腾讯|华为|百度|美团|大厂|谷歌|微软|Meta|OpenAI).{0,12}(?:创业|创立|联合创始|CTO|CEO|合伙人)|(?:创业|初创)(?:公司|团队)/i;

/**
 * Deterministic startup/intern/big-tech signal inference used for `--skip-vision` fallback
 * or when a Vision payload omits any of the 4 startup-targeting fields.
 */
export function inferStartupAndFilterSignals({
  title = '',
  desc = '',
  extraText = '',
  companyName = '',
  positionTitle = '',
  query = '',
} = {}) {
  const combined = `${title}\n${companyName}\n${positionTitle}\n${desc}\n${extraText}`;
  const isPositionInternOnly =
    Boolean(positionTitle) &&
    INTERN_OR_CAMPUS_RE.test(positionTitle) &&
    !EXPERIENCED_OR_FULLTIME_RE.test(positionTitle);
  const isInternOrCampusOnly =
    isPositionInternOnly || (INTERN_OR_CAMPUS_RE.test(combined) && !EXPERIENCED_OR_FULLTIME_RE.test(combined));

  const explicitStartupFounder = EX_BIG_TECH_FOUNDER_RE.test(combined);

  let companyCategory = 'unknown';
  if (!explicitStartupFounder && RESEARCH_LAB_RE.test(combined)) {
    companyCategory = 'research_lab';
  } else if (!explicitStartupFounder && BIG_TECH_RE.test(combined)) {
    companyCategory = 'big_tech';
  } else if (!explicitStartupFounder && TRADITIONAL_ENTERPRISE_RE.test(combined)) {
    companyCategory = 'traditional_enterprise';
  } else if (AI_NATIVE_STARTUP_CUE_RE.test(combined)) {
    companyCategory = 'ai_native_startup';
  } else if (AI_STARTUP_CUE_RE.test(combined)) {
    companyCategory = 'ai_startup';
  } else if (AGENCY_RE.test(combined)) {
    companyCategory = 'agency_or_recruiter';
  } else if (/创业|初创|AI native|Founding|出海|早期/i.test(query) && /团队|直招|早期|初创|创业|出海/i.test(combined)) {
    companyCategory = 'ai_native_startup';
  }

  let companyStage = 'unknown';
  if (EXCLUDED_LARGE_ORG_CATEGORIES.has(companyCategory)) {
    companyStage = 'public_or_giant';
  } else if (/种子轮|天使轮|Pre-?A|\bseed\b|\bangel\b|奇绩创坛|MiraclePlus|\bYC\b/i.test(combined)) {
    companyStage = 'seed_or_angel';
  } else if (/A\+?\s*轮|B\+?\s*轮|Series\s*[AB]\b/i.test(combined)) {
    companyStage = 'series_a_b';
  } else if (/C\+?\s*轮|D\+?\s*轮|Pre-?IPO|独角兽|Series\s*[CD]\b/i.test(combined)) {
    companyStage = 'growth';
  } else if (/独立开发|自举|bootstrapped|pre-?seed|创始团队|早期团队|从\s*0\s*到\s*1|0-?1/i.test(combined)) {
    companyStage = 'pre_seed_or_indie';
  }

  const isAiNativeOrStartup =
    companyCategory === 'ai_native_startup' || companyCategory === 'ai_startup';

  return {
    companyCategory,
    companyStage,
    isAiNativeOrStartup,
    isInternOrCampusOnly,
  };
}

const PLACEHOLDER_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'test.com',
  'domain.com',
  'xxx.com',
  'email.com',
  'yourcompany.com',
  'company.com',
]);

const IMAGE_EXT_SUFFIX_RE = /\.(?:png|jpe?g|webp|gif|svg|heic|bmp|ico)$/i;

/**
 * Compute randomized polite human delay in [MIN_POLITE_DELAY_MS, MAX_POLITE_DELAY_MS] (2-5s).
 */
export function computePoliteDelayMs(randomFn = Math.random) {
  const r = Math.min(0.999999, Math.max(0, Number(randomFn())));
  return MIN_POLITE_DELAY_MS + Math.floor(r * (MAX_POLITE_DELAY_MS - MIN_POLITE_DELAY_MS + 1));
}

/**
 * Parse first api-key cleanly from ~/.cli-proxy-api/config.yaml without logging or printing secrets.
 */
export function readProxyApiKeyFromYaml(configPath = DEFAULT_PROXY_CONFIG_PATH) {
  if (!configPath || !existsSync(configPath)) return null;
  try {
    const raw = readFileSync(configPath, 'utf8');
    const blockMatch = raw.match(/^api-keys:\s*\n((?:[ \t]+(?:#.*|-\s*[^\n]+)\n?)+)/m);
    if (!blockMatch) return null;
    for (const line of blockMatch[1].split('\n')) {
      const m = line.match(/^\s*-\s*["']?([^"'\s#]+)["']?/);
      if (m && m[1]) return m[1].trim();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve Antigravity VLM endpoint, model, and API key cleanly (never exposing the key in return logs).
 */
export function resolveVisionConfig({
  visionBaseUrl = null,
  visionModel = null,
  visionApiKey = null,
  proxyConfigPath = DEFAULT_PROXY_CONFIG_PATH,
} = {}) {
  const baseUrl = String(
    visionBaseUrl || process.env.MDN_SOCIAL_VISION_BASE_URL || DEFAULT_VISION_BASE_URL,
  )
    .trim()
    .replace(/\/+$/, '');
  const model = String(
    visionModel || process.env.MDN_SOCIAL_VISION_MODEL || DEFAULT_VISION_MODEL,
  ).trim();
  const apiKey =
    (typeof visionApiKey === 'string' && visionApiKey.trim()) ||
    process.env.MDN_SOCIAL_VISION_API_KEY?.trim() ||
    readProxyApiKeyFromYaml(proxyConfigPath) ||
    null;

  return {
    baseUrl,
    chatCompletionsUrl: baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`,
    model,
    apiKey,
    hasApiKey: Boolean(apiKey),
  };
}

/**
 * Detect fail-closed auth / CAPTCHA / rate-limit / risk-control condition from xhs CLI output or error.
 */
export function detectXhsFailClosed({ ok, errorCode, errorMessage, stdout, stderr, exitCode, errorSource } = {}) {
  if (errorSource === 'vision') return { failClosed: false, code: null, reason: null };
  const code = String(errorCode ?? '').trim().toLowerCase();
  if (code && FAIL_CLOSED_ERROR_CODES.has(code)) {
    return {
      failClosed: true,
      code,
      reason: `${code}: ${String(errorMessage || 'xhs fail-closed error').slice(0, 200)}`,
    };
  }

  // 成功时 stdout 是用户内容，不从正文或评论推断风控。
  const combined = [code, errorMessage, stderr, !ok || exitCode ? stdout : ''].map(decodeXhsError).join(' ');
  if (xhsRiskCode(combined) || FAIL_CLOSED_TEXT_RE.test(combined)) {
    return {
      failClosed: true,
      code: code || 'risk_or_rate_limit',
      reason: classifyFailClosedWireCode(combined),
    };
  }

  return { failClosed: false, code: null, reason: null };
}

/**
 * Normalize & de-obfuscate common email obfuscation patterns in Xiaohongshu text / image text.
 */
export function deobfuscateEmailText(rawText) {
  let text = String(rawText ?? '').normalize('NFKC');
  text = text.replace(
    /([A-Za-z0-9._%+-]+)\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|【\s*at\s*】|（\s*at\s*）|\s+at\s+|艾特|＠)\s*([A-Za-z0-9.-]+)/gi,
    '$1@$2',
  );
  text = text.replace(
    /([A-Za-z0-9._%+-]{2,})\s*[#＃]\s*([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:com|cn|ai|io|net|org|co|tech|dev|me|edu|gov|hk|sg|jp|uk|us|xyz|top|cc))\b/gi,
    '$1@$2',
  );
  text = text.replace(
    /(@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|【\s*dot\s*】|（\s*dot\s*）)\s*([A-Za-z]{2,12})/gi,
    '$1.$2',
  );
  text = text.replace(
    /([A-Za-z0-9._%+-]{2,})\s*@\s*([A-Za-z0-9-]+(?:\s*\.\s*[A-Za-z0-9-]+)*\s*\.\s*(?:com|cn|ai|io|net|org|co|tech|dev|me|edu|gov|hk|sg|jp|uk|us|xyz|top|cc))\b/gi,
    (_m, local, dom) => `${local}@${dom.replace(/\s+/g, '')}`,
  );
  return text;
}

export function normalizeSingleEmail(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const contacts = extractContactsFromText(raw);
  return contacts.emails[0] ?? null;
}

/**
 * Extract emails (with de-obfuscation) and WeChat mentions/handles from text.
 */
export function extractContactsFromText(rawText) {
  const normalized = deobfuscateEmailText(rawText);
  const rawMatches = normalized.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,12}/g) ?? [];
  const emails = [];
  const seenEmails = new Set();

  for (const candidate of rawMatches) {
    const email = candidate.replace(/^\.+|\.+$/g, '').toLowerCase();
    const parts = email.split('@');
    if (parts.length !== 2) continue;
    const [local, domain] = parts;
    if (!local || local.length < 2 || !domain || !domain.includes('.')) continue;
    if (PLACEHOLDER_EMAIL_DOMAINS.has(domain)) continue;
    if (IMAGE_EXT_SUFFIX_RE.test(email)) continue;
    if (/^(?:xxx|test|yourname|name|example)$/.test(local) && domain === 'qq.com') continue;
    if (!seenEmails.has(email)) {
      seenEmails.add(email);
      emails.push(email);
    }
  }

  const textStr = String(rawText ?? '');
  const wechatHandles = [];
  const seenWx = new Set();
  const wxRe =
    /(?:微信号|微信|加[微vV]|(?<![A-Za-z])(?:vx|wx|wechat)(?![A-Za-z]))\s*[:：\-—]?\s*([A-Za-z][A-Za-z0-9_-]{5,24})/gi;
  let m;
  while ((m = wxRe.exec(textStr)) !== null) {
    const handle = m[1].trim();
    if (/^(?:https?|mailto|agent|prompt|claude|python|cursor|github|resume)$/i.test(handle)) continue;
    if (!seenWx.has(handle)) {
      seenWx.add(handle);
      wechatHandles.push(handle);
    }
  }

  const wechatMentioned =
    wechatHandles.length > 0 ||
    /微信号|加微信|加\s*[vV]|(?<![A-Za-z])(?:vx|wx|wechat)(?![A-Za-z])|绿泡泡|地球号/iu.test(textStr);

  return { emails, wechatHandles, wechatMentioned };
}

/**
 * Check if a Xiaohongshu note is obvious spam / bootcamp / training / clickbait / job-seeker self-post.
 */
export function checkXhsSpamOrNonLead({ title = '', desc = '', extraText = '', tags = [] } = {}) {
  const combined = `${title}\n${desc}\n${extraText}\n${tags.join(' ')}`;

  for (const rule of SPAM_OR_BOOTCAMP_PATTERNS) {
    if (rule.re.test(combined)) {
      return { filtered: true, reason: rule.reason };
    }
  }

  if (
    JOB_SEEKER_SELF_POST_RE.test(`${title}\n${desc}`) &&
    !/我们(?:在|正在)?招|诚聘|急招|热招|团队招|甲方/u.test(combined)
  ) {
    return { filtered: true, reason: 'job_seeker_self_post' };
  }

  if (!HIRING_OR_B2B_SIGNAL_RE.test(combined)) {
    return { filtered: true, reason: 'no_hiring_or_b2b_signal' };
  }

  if (!AI_TECH_RE.test(combined)) {
    return { filtered: true, reason: 'not_ai_relevant' };
  }

  return { filtered: false, reason: null };
}

/**
 * Deterministic fallback classifier when `--skip-vision` is used.
 */
export function classifyXhsLead({ title = '', desc = '', extraText = '', query = '' } = {}) {
  const combined = `${title}\n${desc}\n${extraText}`;
  let b2bScore = 0;
  let roleScore = 0;

  for (const re of COMPANY_B2B_PATTERNS) {
    if (re.test(combined)) b2bScore += 2;
  }
  if (/外包|合作/.test(query)) b2bScore += 1;

  for (const re of PERSONAL_AI_ROLE_PATTERNS) {
    if (re.test(combined)) roleScore += 1;
  }
  if (/招聘|工程师|架构师/.test(query)) roleScore += 1;

  const isCompanyB2b = b2bScore >= 2 && b2bScore >= roleScore;
  const leadType = isCompanyB2b ? 'company_b2b' : 'personal_ai_role';
  const confidence = Math.min(0.95, Number((0.6 + Math.max(b2bScore, roleScore) * 0.06).toFixed(2)));
  return { leadType, confidence };
}

/**
 * Extract WB_DFT (with fallback) image URLs from Xiaohongshu note image_list (hard-capped at 4).
 */
export function extractNoteImageUrls(noteCard, maxImages = MAX_IMAGES_PER_NOTE_DEFAULT) {
  const cap = Math.min(MAX_IMAGES_PER_NOTE_HARD_CAP, Math.max(0, Number(maxImages) || 0));
  const list = Array.isArray(noteCard?.image_list) ? noteCard.image_list : [];
  const urls = [];
  const seen = new Set();

  for (const img of list) {
    if (urls.length >= cap) break;
    if (!img || typeof img !== 'object') continue;
    let url = '';
    if (Array.isArray(img.info_list)) {
      const wbDft = img.info_list.find((entry) => entry?.image_scene === 'WB_DFT' && entry?.url);
      if (wbDft?.url) url = wbDft.url;
    }
    if (!url) {
      url = img.url_default || img.url_pre || img.url || '';
    }
    if (typeof url === 'string' && /^https?:\/\//i.test(url) && !seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  }
  return urls;
}

function guessMimeFromUrlOrHeader(url, contentType = '') {
  const ct = String(contentType).toLowerCase();
  if (ct.includes('png')) return 'image/png';
  if (ct.includes('jpeg') || ct.includes('jpg')) return 'image/jpeg';
  if (ct.includes('webp')) return 'image/webp';
  try {
    const ext = extname(new URL(url).pathname).toLowerCase();
    if (ext === '.png') return 'image/png';
    if (ext === '.webp') return 'image/webp';
  } catch {}
  return 'image/jpeg';
}

/**
 * Download up to 4 WB_DFT carousel images, safely resize/transcode oversized/webp assets via macOS `sips`
 * when available, and return OpenAI-compatible `data:<mime>;base64,...` URLs.
 */
export async function prepareCarouselImagesForVision(
  imageUrls,
  {
    maxImages = MAX_IMAGES_PER_NOTE_DEFAULT,
    fetchImpl = fetch,
    signal,
    requireComplete = false,
    canEnrich = () => true,
    execFileImpl = execFileAsync,
    platform = process.platform,
    sipsBin = '/usr/bin/sips',
  } = {},
) {
  const cap = Math.min(MAX_IMAGES_PER_NOTE_HARD_CAP, Math.max(0, Number(maxImages) || 0));
  const urls = Array.isArray(imageUrls) ? imageUrls.slice(0, cap) : [];
  if (urls.length === 0) return { dataUrls: [], warnings: [] };

  const warnings = [];
  const dataUrls = [];
  let totalBytes = 0;
  let tempDir = null;

  try {
    const canSips = platform === 'darwin' && existsSync(sipsBin);
    for (let idx = 0; idx < urls.length; idx += 1) {
      if (!canEnrich()) break;
      const url = urls[idx];
      try {
        const res = await fetchImpl(url, {
          method: 'GET',
          redirect: 'follow',
          signal: requestSignal(signal, 15_000),
          headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
        });
        if (!res.ok) {
          if (requireComplete && [429, 461, 471].includes(res.status)) {
            throw Object.assign(new Error('HTTP ' + res.status), { errorSource: 'xhs' });
          }
          warnings.push(`Image #${idx + 1} download HTTP ${res.status}`);
          continue;
        }
        let buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0 || buf.length > MAX_SINGLE_IMAGE_RAW_BYTES) {
          warnings.push(`Skipped empty/oversized image #${idx + 1} (${buf.length} bytes)`);
          continue;
        }

        let mime = guessMimeFromUrlOrHeader(url, res.headers?.get?.('content-type') || '');

        // Transcode webp or resize large images to crisp max-1400px JPEG for universal VLM fidelity & size safety
        if (canSips && (mime === 'image/webp' || buf.length > 500 * 1024)) {
          try {
            if (!tempDir) tempDir = await mkdtemp(join(tmpdir(), 'mdn-xhs-vlm-'));
            const inPath = join(tempDir, `in-${idx}${mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg'}`);
            const outPath = join(tempDir, `out-${idx}.jpg`);
            await writeFile(inPath, buf);
            await execFileImpl(
              sipsBin,
              ['-Z', '1400', '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', inPath, '--out', outPath],
              { timeout: 15_000, signal },
            );
            const converted = await readFile(outPath);
            if (converted.length > 0 && converted.length <= MAX_SINGLE_IMAGE_RAW_BYTES) {
              buf = converted;
              mime = 'image/jpeg';
            }
          } catch {
            signal?.throwIfAborted();
            // Keep original bytes if sips cannot process this format
          }
        }

        if (totalBytes + buf.length > MAX_TOTAL_ENCODED_IMAGE_BYTES) {
          warnings.push(`Capped image payload at ${dataUrls.length} image(s) to respect size budget`);
          break;
        }

        totalBytes += buf.length;
        dataUrls.push(`data:${mime};base64,${buf.toString('base64')}`);
      } catch (err) {
        signal?.throwIfAborted();
        if (requireComplete && detectXhsFailClosed({ errorCode: err?.code, errorMessage: String(err) }).failClosed) throw err;
        warnings.push(`Image #${idx + 1} fetch error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { dataUrls, warnings };
}

/**
 * Parse strict JSON returned by the multimodal VLM (tolerant of markdown fences).
 */
export function parseVisionJsonResponse(rawContent) {
  let text = String(rawContent ?? '').trim();
  if (!text) throw new Error('Empty Vision model response');

  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) text = fenceMatch[1].trim();

  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    text = text.slice(firstBrace, lastBrace + 1);
  }
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Vision model response must be a JSON object');
  }
  return parsed;
}

function cleanNullableString(val, maxLen = 200) {
  if (val === null || val === undefined) return null;
  const s = String(val).replace(/\s+/g, ' ').trim();
  if (!s || /^(?:null|none|n\/a|unknown|未知|无)$/i.test(s)) return null;
  return s.slice(0, maxLen);
}

function normalizeIsoOrNull(val) {
  if (!val || typeof val !== 'string') return null;
  const ms = Date.parse(val.trim());
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export const VISION_EXTRACTION_SYSTEM_PROMPT = [
  'You are an enterprise AI recruiting & B2B lead intelligence analyst for ManDoNothing (Operation Front) and Sonic.',
  'Carefully inspect the Xiaohongshu note text, top comments, AND ALL attached carousel images (which often contain JD posters, company names, funding stage, team size, recruiter titles, salaries, and obfuscated emails/WeChat IDs).',
  'Our primary recruiting focus is AI-native startups & early/growth AI startups (alongside enterprise B2B AI consulting/FDE/outsourcing demand for ManDoNothing).',
  'CRITICAL TARGETING RULE: Detect AI-native startup signals EVEN WHEN the post NEVER literally writes "AI公司" or "人工智能公司"!',
  'AI-native startup signals include: small founding/early team (e.g. 5-80 people), Pre-seed/Angel/Seed/Series A-B funding (YC, MiraclePlus/奇绩创坛, top VC, or profitable indie/bootstrapped), overseas/global AI SaaS/consumer/devtool/vertical workflow product, LLM/Agent/AI-workflow embedded in the core product or engineering workflow, roles like Founding Engineer / Full-stack Product Engineer / Forward Deployed Engineer (FDE) / Growth Engineer / AI Product Engineer / Agent Engineer / Founding CTO, or founder/CEO/CTO direct hiring ("创始人直招/老板直招/核心早期成员/期权/从0到1") — including ex-big-tech founders ("前阿里/前字节CTO创业") who are running a startup, NOT big tech.',
  'Also accurately classify and flag:',
  '- Intern-only or campus-recruiting-only posts (isInternOrCampusOnly=true, e.g. 实习生/暑期实习/日常实习/科研实习/校招/校园招聘/应届生专场 with no experienced full-time role).',
  '- Traditional big-tech giants, academic/public research labs, and traditional enterprises (e.g. 阿里云/腾讯/字节/华为/大厂通用社招, 上海人工智能实验室/BAAI/高校课题组, 博世/银行/传统车企/国企).',
  'Distinguish genuine hiring / B2B AI consulting / AI outsourcing / technical partnership demand from training bootcamps, paid courses, clickbait, or job-seeker self-promotion posts.',
  'De-obfuscate any email addresses (e.g. "[at]", "#", "艾特", spaces around @ or .) into a real valid email address string.',
  'Return STRICT JSON ONLY with this exact schema (no markdown explanation outside JSON):',
  '{',
  '  "isRelevant": boolean,',
  '  "leadType": "company_b2b" | "personal_ai_role" | "irrelevant",',
  '  "companyCategory": "ai_native_startup" | "ai_startup" | "big_tech" | "research_lab" | "traditional_enterprise" | "agency_or_recruiter" | "unknown",',
  '  "companyStage": "pre_seed_or_indie" | "seed_or_angel" | "series_a_b" | "growth" | "public_or_giant" | "unknown",',
  '  "isAiNativeOrStartup": boolean,',
  '  "isInternOrCampusOnly": boolean,',
  '  "sourceTimestamp": "ISO-8601 string or null",',
  '  "companyName": "string or null",',
  '  "contactName": "string or null",',
  '  "contactTitle": "string or null",',
  '  "contactEmail": "de-obfuscated real email string or null",',
  '  "contactWechat": "WeChat ID string or null",',
  '  "positionTitle": "exact role or B2B project need string or null",',
  '  "location": "string or null",',
  '  "salaryOrBudget": "string or null",',
  '  "summary": "concise Chinese summary (<= 160 chars)",',
  '  "confidence": 0.0 to 1.0',
  '}',
  'Rules:',
  '- Set isRelevant=false and leadType="irrelevant" for bootcamps, tutorials, ads, news commentary, or job-seeker self-posts ("求内推/求捞/找工作求助").',
  '- Set leadType="company_b2b" when the poster is looking for an AI agency, outsourcing/development team, enterprise AI consulting/FDE vendor, or technical project partner.',
  '- Set leadType="personal_ai_role" when hiring an AI Agent engineer, Founding Engineer, Full-stack Product Engineer, FDE, Growth Engineer, AI architect, AI tech lead, CTO, or advisor (keep isRelevant=true even for big_tech or intern-only hiring posts and mark companyCategory / isInternOrCampusOnly accurately so downstream filters can track exclusions cleanly).',
  '- Set companyCategory="ai_native_startup" when the company is an early/growth startup building an AI-native product or workflow (e.g. overseas AI SaaS/consumer/devtool, Founding Engineer / Product Engineer / FDE / founder direct hiring) even if it never literally writes "AI公司".',
  '- Set companyCategory="ai_startup" for explicit AI / Agent / LLM / AIGC / robotics startups.',
  '- Set isAiNativeOrStartup=true when companyCategory is "ai_native_startup" or "ai_startup" (or clear early AI-native startup signals). Set false for big_tech, research_lab, and traditional_enterprise.',
  '- Set isInternOrCampusOnly=true when the post ONLY recruits interns or campus/new-grad candidates (实习生/暑期实习/校招/应届生). Set false if it recruits experienced full-time engineers, founding engineers, tech leads, or B2B partners.',
  '- Never invent emails, company names, funding stages, or salaries not grounded in the text, comments, or images.',
].join('\n');

/**
 * Build OpenAI-compatible multimodal chat/completions payload for gemini-4-neon-xhigh.
 */
export function buildVisionChatRequest({
  model = DEFAULT_VISION_MODEL,
  note,
  topComments = [],
  imageDataUrls = [],
  query = '',
} = {}) {
  const commentsBlock =
    topComments.length > 0
      ? topComments
          .slice(0, 10)
          .map((c, idx) => `${idx + 1}. ${c.nickname || 'User'}: ${c.content}`)
          .join('\n')
      : '(none)';

  const textContext = [
    `Search Query: ${query}`,
    `Note ID: ${note.noteId || ''}`,
    `Note URL: ${note.noteUrl || ''}`,
    `Publish Timestamp (xhs metadata): ${note.publishedAt || 'unknown'}`,
    `Author: ${note.author || 'unknown'}`,
    `IP Location: ${note.ipLocation || 'unknown'}`,
    `Tags: ${(note.tags || []).join(', ') || '(none)'}`,
    `Title: ${note.title || ''}`,
    `Body:\n${note.desc || '(empty)'}`,
    `Top Comments:\n${commentsBlock}`,
    `Attached Carousel Images: ${imageDataUrls.length}`,
  ].join('\n');

  const userContent = [{ type: 'text', text: textContext }];
  for (const dataUrl of imageDataUrls.slice(0, MAX_IMAGES_PER_NOTE_HARD_CAP)) {
    userContent.push({
      type: 'image_url',
      image_url: { url: dataUrl },
    });
  }

  return {
    model,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: VISION_EXTRACTION_SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
  };
}

/**
 * Call local Antigravity proxy (`http://127.0.0.1:8317/v1/chat/completions`) with `gemini-4-neon-xhigh`.
 */
export async function extractXhsLeadWithVision(options) {
  try {
    return await requestVisionExtraction(options);
  } catch (cause) {
    throw Object.assign(new Error('视觉服务请求失败', { cause }), { errorSource: 'vision' });
  }
}

async function requestVisionExtraction({
  note,
  topComments = [],
  imageDataUrls = [],
  query = '',
  visionConfig = resolveVisionConfig(),
  fetchImpl = fetch,
  signal,
  timeoutMs = 120_000,
} = {}) {
  if (!visionConfig?.apiKey) {
    throw new Error(
      'Missing Vision proxy API key (set MDN_SOCIAL_VISION_API_KEY or configure api-keys in ~/.cli-proxy-api/config.yaml)',
    );
  }

  const body = buildVisionChatRequest({
    model: visionConfig.model,
    note,
    topComments,
    imageDataUrls,
    query,
  });

  const res = await fetchImpl(visionConfig.chatCompletionsUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${visionConfig.apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: requestSignal(signal, timeoutMs),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`Vision API HTTP ${res.status} (${visionConfig.model}): ${rawText.slice(0, 200)}`);
  }

  const envelope = JSON.parse(rawText);
  const content = envelope?.choices?.[0]?.message?.content;
  const contentStr = Array.isArray(content)
    ? content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('\n')
    : String(content ?? '');

  const parsed = parseVisionJsonResponse(contentStr);
  return normalizeVisionExtraction(parsed, { note, topComments, query });
}

/**
 * Normalize & validate VLM structured extraction output into guaranteed first-class fields.
 */
export function normalizeVisionExtraction(raw, { note = {}, topComments = [], query = '' } = {}) {
  const leadTypeRaw = String(raw?.leadType ?? 'irrelevant').trim().toLowerCase();
  const leadType = ['company_b2b', 'personal_ai_role', 'irrelevant'].includes(leadTypeRaw)
    ? leadTypeRaw
    : 'irrelevant';
  const isRelevant = Boolean(raw?.isRelevant) && leadType !== 'irrelevant';

  const commentText = topComments.map((c) => `${c.nickname || ''}: ${c.content || ''}`).join('\n');
  const textFallbackContacts = extractContactsFromText(`${note.title || ''}\n${note.desc || ''}\n${commentText}`);

  const contactEmail =
    normalizeSingleEmail(raw?.contactEmail) ||
    textFallbackContacts.emails[0] ||
    null;

  const rawWechat = cleanNullableString(raw?.contactWechat, 80);
  const contactWechat =
    (rawWechat && !/^(?:私信|评论|见评论区|有|无)$/u.test(rawWechat) ? rawWechat : null) ||
    textFallbackContacts.wechatHandles[0] ||
    null;

  // Prefer exact xhs metadata timestamp when valid; else VLM-extracted ISO timestamp
  const sourceTimestamp =
    normalizeIsoOrNull(note.publishedAt) ||
    normalizeIsoOrNull(raw?.sourceTimestamp) ||
    null;

  const companyName = cleanNullableString(raw?.companyName, 120);
  const positionTitle = cleanNullableString(raw?.positionTitle, 120) || cleanNullableString(note.title, 120);

  const fallbackSignals = inferStartupAndFilterSignals({
    title: note.title || '',
    desc: note.desc || '',
    extraText: commentText,
    companyName: companyName || '',
    positionTitle: positionTitle || '',
    query,
  });

  const rawCategory = String(raw?.companyCategory ?? '').trim().toLowerCase();
  const companyCategory = VALID_COMPANY_CATEGORIES.includes(rawCategory)
    ? rawCategory
    : fallbackSignals.companyCategory;

  const rawStage = String(raw?.companyStage ?? '').trim().toLowerCase();
  const companyStage = VALID_COMPANY_STAGES.includes(rawStage)
    ? rawStage
    : fallbackSignals.companyStage;

  let isAiNativeOrStartup;
  if (companyCategory === 'ai_native_startup' || companyCategory === 'ai_startup') {
    isAiNativeOrStartup = true;
  } else if (EXCLUDED_LARGE_ORG_CATEGORIES.has(companyCategory)) {
    isAiNativeOrStartup = false;
  } else if (typeof raw?.isAiNativeOrStartup === 'boolean') {
    isAiNativeOrStartup = raw.isAiNativeOrStartup;
  } else {
    isAiNativeOrStartup = fallbackSignals.isAiNativeOrStartup;
  }

  const isInternOrCampusOnly =
    typeof raw?.isInternOrCampusOnly === 'boolean'
      ? raw.isInternOrCampusOnly
      : fallbackSignals.isInternOrCampusOnly;

  const confNum = Number(raw?.confidence);
  const confidence = Number.isFinite(confNum)
    ? Math.max(0, Math.min(1, confNum > 1 ? confNum / 100 : confNum))
    : isRelevant
      ? 0.75
      : 0.2;

  return {
    isRelevant,
    leadType,
    companyCategory,
    companyStage,
    isAiNativeOrStartup,
    isInternOrCampusOnly,
    sourceTimestamp,
    companyName,
    contactName: cleanNullableString(raw?.contactName, 80) || cleanNullableString(note.author, 80),
    contactTitle: cleanNullableString(raw?.contactTitle, 80),
    contactEmail,
    contactWechat,
    positionTitle,
    location: cleanNullableString(raw?.location, 80) || cleanNullableString(note.ipLocation, 80),
    salaryOrBudget: cleanNullableString(raw?.salaryOrBudget, 80),
    summary: cleanNullableString(raw?.summary, 280) || cleanNullableString(note.title || note.desc, 200) || '小红书 AI 线索',
    confidence: Number(confidence.toFixed(2)),
  };
}

/**
 * Default runner invoking local `xhs` CLI strictly for read-only subcommands.
 */
async function defaultRunXhsCli(args, {
  xhsBin = DEFAULT_XHS_BIN, timeoutMs = 30_000, signal, killGraceMs = 1_000, onChildClosePending,
} = {}) {
  if (!['search', 'read', 'comments', 'status'].includes(args[0])) {
    throw new Error('拒绝非只读命令');
  }
  signal?.throwIfAborted();
  const child = spawn(xhsBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let failure;
  let killTimer;
  function terminate() {
    if (killTimer || child.exitCode !== null || child.signalCode !== null) return;
    failure = '小红书命令中止';
    child.kill('SIGTERM');
    const grace = Number.isInteger(killGraceMs) ? Math.max(0, Math.min(1_000, killGraceMs)) : 1_000;
    killTimer = setTimeout(() => child.kill('SIGKILL'), grace);
  }
  function collect(stream) {
    let bytes = 0;
    const chunks = [];
    stream.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) terminate();
      else chunks.push(chunk);
    });
    stream.on('error', terminate);
    return () => Buffer.concat(chunks).toString('utf8');
  }
  const stdoutText = collect(child.stdout);
  const stderrText = collect(child.stderr);
  // spawn 失败也会先发 error 再发 close，不能用遇到 error 就拒绝的 events.once。
  child.on('error', () => { failure = '小红书命令执行失败'; });
  const closed = new Promise(resolve => child.once('close', resolve));
  onChildClosePending?.(closed);
  signal?.addEventListener('abort', terminate, { once: true });
  const timer = setTimeout(terminate, timeoutMs);
  const exitCode = await closed;
  clearTimeout(timer);
  clearTimeout(killTimer);
  signal?.removeEventListener('abort', terminate);
  signal?.throwIfAborted();

  const stdout = stdoutText();
  const stderr = stderrText();
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    failure ??= '小红书返回格式无效';
  }
  return {
    exitCode: exitCode ?? 1, errorSource: 'xhs',
    ok: !failure && exitCode === 0 && parsed?.ok !== false,
    data: parsed?.data ?? parsed,
    errorCode: parsed?.error?.code ?? null,
    errorMessage: parsed?.error?.message ?? failure ?? null,
    stdout, stderr,
  };
}

function unwrapSearchItems(data) {
  const rawItems = Array.isArray(data?.items) ? data.items : [];
  const out = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const card = item.note_card && typeof item.note_card === 'object' ? item.note_card : item;
    const noteId = String(item.id || card.note_id || item.note_id || '').trim();
    if (!noteId) continue;
    out.push({
      noteId,
      xsecToken: String(item.xsec_token || card.xsec_token || '').trim(),
      title: String(card.display_title || card.title || '').trim(),
      author: String(card.user?.nickname || card.author || '').trim(),
      likedCount: Number(card.interact_info?.liked_count ?? card.liked ?? 0) || 0,
      noteType: card.type === 'video' ? 'video' : 'image',
    });
  }
  return out;
}

function unwrapNoteDetail(data, requestedId) {
  const entry = Array.isArray(data?.items) ? data.items[0] : data;
  if (!entry || typeof entry !== 'object') return null;
  const card = 'note_card' in entry ? entry.note_card : entry;
  if (!card || typeof card !== 'object') return null;
  const ids = [entry.id, entry.note_id, entry.noteId, card.id, card.note_id, card.noteId]
    .filter(id => id != null).map(id => String(id).trim());
  if (!ids.length || ids.some(id => !id || id !== requestedId)) return null;
  const noteId = ids[0];
  const title = [card.title, card.display_title].find(value => typeof value === 'string' && value.trim())?.trim() ?? '';
  const desc = typeof card.desc === 'string' ? card.desc.trim() : '';
  if (!title && !desc && !extractNoteImageUrls(card, 1).length) return null;
  const timeVal = Number(card.time || entry.time || 0);
  const publishedAt = timeVal > 0
    ? new Date(timeVal > 1e12 ? timeVal : timeVal * 1000).toJSON()
    : normalizeIsoOrNull(card.publishedAt || entry.publishedAt);

  return {
    noteId, noteUrl: `https://www.xiaohongshu.com/explore/${noteId}`, title, desc,
    author: String(card.user?.nickname || card.author || '').trim(),
    authorId: String(card.user?.user_id || '').trim(),
    ipLocation: String(card.ip_location || '').trim(),
    publishedAt,
    tags: Array.isArray(card.tag_list)
      ? card.tag_list.map((t) => String(t?.name || '')).filter(Boolean)
      : Array.isArray(card.tags)
        ? card.tags.map(String)
        : [],
    interactInfo: card.interact_info ?? {},
    imageList: Array.isArray(card.image_list) ? card.image_list : [],
    rawCard: card,
  };
}

function unwrapTopComments(data, maxComments = 10) {
  const list = Array.isArray(data?.comments) ? data.comments : [];
  return list.slice(0, maxComments).map((c) => ({
    id: String(c.id || ''),
    nickname: String(c.user_info?.nickname || c.nickname || '').trim(),
    userId: String(c.user_info?.user_id || '').trim(),
    content: String(c.content || '').trim(),
    likeCount: Number(c.like_count || 0) || 0,
  }));
}

/**
 * Main Channel B collector entrypoint with Antigravity `gemini-4-neon-xhigh` multimodal extraction
 * and strict `--window-days` recency filtering.
 */
export async function collectXhsLeads({
  queries = resolveDefaultXhsQueries(),
  maxNotesPerQuery = MAX_NOTES_PER_QUERY_DEFAULT,
  maxImagesPerNote = MAX_IMAGES_PER_NOTE_DEFAULT,
  windowDays = DEFAULT_WINDOW_DAYS,
  referenceDate = new Date(),
  includeBigTech = false,
  includeInterns = false,
  skipVision = false,
  visionBaseUrl = null,
  visionModel = null,
  visionApiKey = null,
  proxyConfigPath = DEFAULT_PROXY_CONFIG_PATH,
  visionMockData = null,
  xhsBin = DEFAULT_XHS_BIN,
  runXhsCli = defaultRunXhsCli,
  killGraceMs,
  onChildClosePending,
  onQueryStart,
  imageLoader = prepareCarouselImagesForVision,
  visionExtractor = extractXhsLeadWithVision,
  fetchImpl = fetch,
  sleepFn = delay,
  randomFn = Math.random,
  signal,
  deadlineAtMs,
  requireComplete = false,
} = {}) {
  if (deadlineAtMs != null) {
    const remaining = deadlineAtMs - Date.now();
    if (remaining <= 0) throw new DOMException('采集超时', 'TimeoutError');
    signal = requestSignal(signal, remaining);
  }
  signal?.throwIfAborted();

  async function runReadOnly(args) {
    signal?.throwIfAborted();
    const result = await runXhsCli(args, { xhsBin, signal, killGraceMs, onChildClosePending });
    signal?.throwIfAborted();
    if (requireComplete && !detectXhsFailClosed(result).failClosed &&
        (!result.ok || (args[0] === 'search' && !Array.isArray(result.data?.items)))) {
      throw Object.assign(new Error('小红书读取不完整'), { reasonCode: 'xhs_incomplete', errorSource: 'xhs' });
    }
    return result;
  }

  const refDate = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  if (requireComplete && !Number.isFinite(refDate.getTime())) throw new Error('采集参考日期无效');
  const cutoffMs = refDate.getTime() - Math.max(1, Number(windowDays) || DEFAULT_WINDOW_DAYS) * 86_400_000;

  const boundedQueries = (Array.isArray(queries) ? queries : resolveDefaultXhsQueries())
    .map((q) => String(q ?? '').trim())
    .filter(Boolean)
    .slice(0, MAX_QUERIES_HARD_CAP);

  const boundedMaxNotes = Math.min(
    MAX_NOTES_PER_QUERY_HARD_CAP,
    Math.max(1, Number(maxNotesPerQuery) || MAX_NOTES_PER_QUERY_DEFAULT),
  );
  const boundedMaxImages = Math.min(
    MAX_IMAGES_PER_NOTE_HARD_CAP,
    Math.max(0, Number(maxImagesPerNote) ?? MAX_IMAGES_PER_NOTE_DEFAULT),
  );

  const visionConfig = resolveVisionConfig({
    visionBaseUrl,
    visionModel,
    visionApiKey,
    proxyConfigPath,
  });

  const warnings = [];
  const leads = [];
  const filteredOut = [];
  const staleExcluded = [];
  const internExcluded = [];
  const bigTechExcluded = [];
  const seenNoteIds = new Set();

  let failClosed = false;
  let stoppedReason = null;
  let queriesExecuted = 0;
  let notesScanned = 0;
  let notesRead = 0;
  let skippedUnavailableNotes = 0;
  let commentsFetched = 0;
  let visionCalls = 0;
  let visionImagesSent = 0;
  let visionEmailHits = 0;
  let hasMadeRequest = false;

  const remainingMs = () => deadlineAtMs == null ? Infinity : deadlineAtMs - Date.now();
  let budgetExhausted = false;
  function canEnrich() {
    if (!budgetExhausted && remainingMs() < 25_000) {
      budgetExhausted = true;
      warnings.push('剩余时间不足，跳过评论和视觉识别，仅提取正文');
    }
    return !budgetExhausted;
  }

  async function politePause() {
    if (!hasMadeRequest) {
      hasMadeRequest = true;
      return;
    }
    const ms = computePoliteDelayMs(randomFn);
    await sleepFn(ms, undefined, { signal });
  }

  for (const query of boundedQueries) {
    if (failClosed) break;

    await politePause();
    queriesExecuted += 1;
    onQueryStart?.(queriesExecuted);
    const searchRes = await runReadOnly(['search', query, '--json']);
    const searchGuard = detectXhsFailClosed(searchRes);
    if (searchGuard.failClosed) {
      failClosed = true;
      stoppedReason = searchGuard.reason;
      warnings.push(`XHS fail-closed stop during search("${query}"): ${searchGuard.reason}`);
      break;
    }
    if (!searchRes.ok) {
      warnings.push(`XHS search("${query}") failed: ${searchRes.errorMessage || 'unknown_error'}`);
      continue;
    }

    const items = unwrapSearchItems(searchRes.data);
    let readForQuery = 0;

    for (const item of items) {
      if (failClosed) break;
      if (readForQuery >= boundedMaxNotes) break;
      if (seenNoteIds.has(item.noteId)) continue;
      seenNoteIds.add(item.noteId);
      notesScanned += 1;

      const titleSpam = SPAM_OR_BOOTCAMP_PATTERNS.find((rule) => rule.re.test(item.title));
      if (titleSpam) {
        filteredOut.push({ noteId: item.noteId, title: item.title, query, reason: `title:${titleSpam.reason}` });
        continue;
      }

      await politePause();
      const readArgs = ['read', item.noteId, '--json'];
      if (item.xsecToken) readArgs.splice(2, 0, '--xsec-token', item.xsecToken);
      const readRes = await runReadOnly(readArgs);
      notesRead += 1;
      readForQuery += 1;

      const readGuard = detectXhsFailClosed(readRes);
      if (readGuard.failClosed) {
        failClosed = true;
        stoppedReason = readGuard.reason;
        warnings.push(`XHS fail-closed stop during read(${item.noteId}): ${readGuard.reason}`);
        break;
      }
      if (!readRes.ok) {
        warnings.push(`XHS read(${item.noteId}) failed: ${readRes.errorMessage || 'unknown_error'}`);
        continue;
      }

      const detail = unwrapNoteDetail(readRes.data, item.noteId);
      if (!detail || (requireComplete && (!detail.publishedAt || Date.parse(detail.publishedAt) > refDate.getTime()))) {
        skippedUnavailableNotes++;
        continue;
      }
      const noteObj = requireComplete ? detail : {
        ...detail, title: detail.title || item.title, author: detail.author || item.author,
      };

      // Early strict recency gate using xhs publish timestamp BEFORE spending Vision tokens or comments call!
      if (noteObj.publishedAt) {
        const pubMs = Date.parse(noteObj.publishedAt);
        if (Number.isFinite(pubMs) && pubMs < cutoffMs) {
          staleExcluded.push({
            noteId: noteObj.noteId,
            title: noteObj.title,
            sourceTimestamp: noteObj.publishedAt,
            reason: `older_than_${windowDays}d`,
          });
          continue;
        }
      }

      const preTextSpam = SPAM_OR_BOOTCAMP_PATTERNS.find((rule) => rule.re.test(`${noteObj.title}\n${noteObj.desc}`));
      if (preTextSpam) {
        filteredOut.push({ noteId: noteObj.noteId, title: noteObj.title, query, reason: preTextSpam.reason });
        continue;
      }

      // Fetch top comments when note has comments
      const commentCount = Number(noteObj.interactInfo?.comment_count || 0) || 0;
      let topComments = [];
      // 礼貌等待本身可能耗尽可选步骤的预算。
      const fetchComments = commentCount > 0 && canEnrich();
      if (fetchComments) await politePause();
      if (fetchComments && canEnrich()) {
        const commentArgs = ['comments', noteObj.noteId, '--json'];
        if (item.xsecToken) commentArgs.splice(2, 0, '--xsec-token', item.xsecToken);
        const commentRes = await runReadOnly(commentArgs);
        commentsFetched += 1;

        const commentGuard = detectXhsFailClosed(commentRes);
        if (commentGuard.failClosed) {
          failClosed = true;
          stoppedReason = commentGuard.reason;
          warnings.push(`XHS fail-closed stop during comments(${noteObj.noteId}): ${commentGuard.reason}`);
          break;
        } else if (commentRes.ok) {
          topComments = unwrapTopComments(commentRes.data, 10);
        }
      }

      const imageUrls = extractNoteImageUrls(noteObj.rawCard, boundedMaxImages);
      const commentText = topComments.map((c) => `${c.nickname}: ${c.content}`).join('\n');
      const textOnlyContacts = extractContactsFromText(`${noteObj.title}\n${noteObj.desc}\n${commentText}`);

      let extracted = null;
      let imagesSent = 0;
      let usedVisionModel = null;

      if (visionMockData && canEnrich()) {
        const mockEntry = visionMockData[noteObj.noteId] ?? visionMockData.default ?? null;
        if (mockEntry) {
          extracted = normalizeVisionExtraction(mockEntry, { note: noteObj, topComments, query });
          usedVisionModel = `${visionConfig.model}:mock`;
          visionCalls += 1;
          imagesSent = imageUrls.length;
          visionImagesSent += imagesSent;
        }
      } else if (!skipVision && canEnrich()) {
        let imgRes;
        try {
          imgRes = await imageLoader(imageUrls, { maxImages: boundedMaxImages, fetchImpl, signal, requireComplete, canEnrich });
          for (const w of imgRes.warnings ?? []) warnings.push(`XHS img(${noteObj.noteId}): ${w}`);
        } catch (err) {
          signal?.throwIfAborted();
          if (requireComplete && detectXhsFailClosed({ errorCode: err?.code, errorMessage: String(err) }).failClosed) {
            throw Object.assign(new Error(String(err)), { errorSource: 'xhs', code: err?.code });
          }
          warnings.push('小红书图片读取失败，仅提取正文');
        }
        if (imgRes && canEnrich()) {
          imagesSent = imgRes.dataUrls.length;
          visionImagesSent += imagesSent;
          visionCalls += 1;
          try {
            const rawExtracted = await visionExtractor({
              note: noteObj, topComments, imageDataUrls: imgRes.dataUrls, query, visionConfig, fetchImpl, signal,
              timeoutMs: Math.min(45_000, Math.max(5_000, remainingMs() - 15_000)),
            });
            extracted = normalizeVisionExtraction(rawExtracted, { note: noteObj, topComments, query });
            usedVisionModel = visionConfig.model;
          } catch {
            signal?.throwIfAborted();
            // 视觉服务的 429/5xx 不代表小红书风控，降级时不记录响应原文。
            warnings.push('视觉服务请求失败，仅提取正文');
          }
        }
      }

      // Deterministic fallback ONLY if `--skip-vision` or Vision call failed
      if (!extracted) {
        const spamCheck = checkXhsSpamOrNonLead({
          title: noteObj.title,
          desc: noteObj.desc,
          extraText: commentText,
          tags: noteObj.tags,
        });
        if (spamCheck.filtered) {
          filteredOut.push({ noteId: noteObj.noteId, title: noteObj.title, query, reason: spamCheck.reason });
          continue;
        }
        const cls = classifyXhsLead({ title: noteObj.title, desc: noteObj.desc, extraText: commentText, query });
        extracted = normalizeVisionExtraction(
          {
            isRelevant: true,
            leadType: cls.leadType,
            sourceTimestamp: noteObj.publishedAt,
            companyName: null,
            contactName: noteObj.author || null,
            contactTitle: null,
            contactEmail: textOnlyContacts.emails[0] || null,
            contactWechat: textOnlyContacts.wechatHandles[0] || null,
            positionTitle: noteObj.title,
            location: noteObj.ipLocation || null,
            salaryOrBudget: null,
            summary: (noteObj.title || noteObj.desc).slice(0, 160),
            confidence: cls.confidence,
          },
          { note: noteObj, topComments, query },
        );
        usedVisionModel = skipVision ? 'skipped_text_only' : 'fallback_text_only';
      }

      if (!extracted.isRelevant || extracted.leadType === 'irrelevant') {
        filteredOut.push({
          noteId: noteObj.noteId,
          title: noteObj.title,
          query,
          reason: `vision_irrelevant:${extracted.summary.slice(0, 60)}`,
        });
        continue;
      }

      // Post-Vision recency check (handles cases where publish date came from image poster text)
      const effectiveTimestamp = extracted.sourceTimestamp || noteObj.publishedAt;
      if (effectiveTimestamp) {
        const tsMs = Date.parse(effectiveTimestamp);
        if (Number.isFinite(tsMs) && tsMs < cutoffMs) {
          staleExcluded.push({
            noteId: noteObj.noteId,
            title: noteObj.title,
            sourceTimestamp: effectiveTimestamp,
            reason: `older_than_${windowDays}d`,
          });
          continue;
        }
      }

      // Default filter 1: exclude intern-only / campus-recruiting-only posts unless --include-interns
      if (extracted.isInternOrCampusOnly && !includeInterns) {
        internExcluded.push({
          noteId: noteObj.noteId,
          title: noteObj.title,
          companyName: extracted.companyName,
          companyCategory: extracted.companyCategory,
          positionTitle: extracted.positionTitle,
          query,
          reason: 'intern_or_campus_only',
        });
        continue;
      }

      // Default filter 2: exclude big_tech / research_lab / traditional_enterprise (or public_or_giant non-startup)
      // unless --include-big-tech is passed OR it is a clear company_b2b consulting/procurement need for ManDoNothing!
      const isExcludedLargeOrg =
        !extracted.isAiNativeOrStartup &&
        extracted.leadType !== 'company_b2b' &&
        (EXCLUDED_LARGE_ORG_CATEGORIES.has(extracted.companyCategory) ||
          (extracted.companyCategory === 'unknown' && extracted.companyStage === 'public_or_giant'));
      if (isExcludedLargeOrg && !includeBigTech) {
        bigTechExcluded.push({
          noteId: noteObj.noteId,
          title: noteObj.title,
          companyName: extracted.companyName,
          companyCategory: extracted.companyCategory,
          companyStage: extracted.companyStage,
          positionTitle: extracted.positionTitle,
          query,
          reason: `excluded_category:${extracted.companyCategory}`,
        });
        continue;
      }

      const emailFromVisionImage = Boolean(
        extracted.contactEmail && !textOnlyContacts.emails.includes(extracted.contactEmail),
      );
      if (emailFromVisionImage) visionEmailHits += 1;

      leads.push({
        // First-class top-level structured fields
        sourceTimestamp: effectiveTimestamp,
        sourceChannel: 'xiaohongshu',
        sourceUrl: noteObj.noteUrl,
        companyName: extracted.companyName,
        companyCategory: extracted.companyCategory,
        companyStage: extracted.companyStage,
        isAiNativeOrStartup: extracted.isAiNativeOrStartup,
        isInternOrCampusOnly: extracted.isInternOrCampusOnly,
        contactName: extracted.contactName,
        contactTitle: extracted.contactTitle,
        contactEmail: extracted.contactEmail,
        contactWechat: extracted.contactWechat,
        positionTitle: extracted.positionTitle,
        leadType: extracted.leadType,
        intentSignal: extracted.leadType === 'company_b2b' ? 'xhs_b2b_inquiry' : 'xhs_ai_hiring',
        location: extracted.location,
        salaryOrBudget: extracted.salaryOrBudget,
        summary: extracted.summary,
        confidence: extracted.confidence,
        // Channel provenance metadata
        noteId: noteObj.noteId,
        query,
        title: noteObj.title,
        author: noteObj.author,
        visionModel: usedVisionModel,
        imagesSentToVision: imagesSent,
        emailFromVisionImage,
        wechatMentioned: Boolean(extracted.contactWechat || textOnlyContacts.wechatMentioned),
        likedCount: Number(noteObj.interactInfo?.liked_count ?? item.likedCount ?? 0) || 0,
      });
    }
  }

  signal?.throwIfAborted();
  if (requireComplete && !failClosed && notesRead > 0 && skippedUnavailableNotes === notesRead) {
    throw Object.assign(new Error('笔记全部不可用'), { reasonCode: 'xhs_incomplete', errorSource: 'xhs' });
  }
  // Sort: AI-native startups & AI startups prioritized first (alongside B2B) -> email/WeChat -> company_b2b -> recency -> confidence
  const startupPriority = (l) => {
    if (l.companyCategory === 'ai_native_startup') return 3;
    if (l.companyCategory === 'ai_startup' || l.isAiNativeOrStartup) return 2;
    if (l.leadType === 'company_b2b') return 2;
    return 0;
  };
  leads.sort((a, b) => {
    const spDiff = startupPriority(b) - startupPriority(a);
    if (spDiff !== 0) return spDiff;
    const aHasContact = a.contactEmail ? 2 : a.contactWechat ? 1 : 0;
    const bHasContact = b.contactEmail ? 2 : b.contactWechat ? 1 : 0;
    if (bHasContact !== aHasContact) return bHasContact - aHasContact;
    if (a.leadType !== b.leadType) return a.leadType === 'company_b2b' ? -1 : 1;
    if (a.sourceTimestamp && b.sourceTimestamp && a.sourceTimestamp !== b.sourceTimestamp) {
      return b.sourceTimestamp.localeCompare(a.sourceTimestamp);
    }
    return (b.confidence ?? 0) - (a.confidence ?? 0);
  });

  const timestamps = leads.map((l) => l.sourceTimestamp).filter(Boolean).sort();

  return {
    channel: 'xiaohongshu',
    readOnly: true,
    xhsDmSupportedByCli: false,
    visionModel: skipVision ? 'skipped_text_only' : visionConfig.model,
    visionBaseUrl: visionConfig.baseUrl,
    windowDays,
    includeBigTech: Boolean(includeBigTech),
    includeInterns: Boolean(includeInterns),
    failClosed,
    stoppedReason,
    queries: boundedQueries,
    counts: {
      queriesExecuted,
      notesScanned,
      notesRead,
      skippedUnavailableNotes,
      commentsFetched,
      visionCalls,
      visionImagesSent,
      visionEmailHits,
      qualifiedLeads: leads.length,
      aiNativeOrStartupLeads: leads.filter((l) => l.isAiNativeOrStartup).length,
      company_b2b: leads.filter((l) => l.leadType === 'company_b2b').length,
      personal_ai_role: leads.filter((l) => l.leadType === 'personal_ai_role').length,
      withEmail: leads.filter((l) => Boolean(l.contactEmail)).length,
      withWechat: leads.filter((l) => Boolean(l.contactWechat)).length,
      filteredOut: filteredOut.length,
      excludedStaleCount: staleExcluded.length,
      excludedInternCount: internExcluded.length,
      excludedBigTechCount: bigTechExcluded.length,
    },
    oldestIncludedAt: timestamps[0] ?? null,
    newestIncludedAt: timestamps[timestamps.length - 1] ?? null,
    leads,
    filteredOut,
    staleExcluded,
    internExcluded,
    bigTechExcluded,
    warnings,
  };
}
