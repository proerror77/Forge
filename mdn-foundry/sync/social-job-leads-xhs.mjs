/**
 * Channel B: Xiaohongshu (`xhs` CLI) AI Recruiting & B2B Opportunity Collector WITH macOS Vision OCR.
 *
 * STRICT SAFETY & COMPLIANCE INVARIANTS:
 *   - Uses ONLY read-only `xhs` CLI subcommands (`search`, `read`, `comments`).
 *   - NEVER invokes any write command (`comment`, `reply`, `post`, `like`, `follow`, etc.).
 *   - Conservative human pacing: bounded max queries & notes, randomized 2-5s polite delay between reads.
 *   - FAIL-CLOSED IMMEDIATELY on any auth, CAPTCHA, verification, IP block, 429, or risk-control error.
 *   - NEVER implements or invokes any CAPTCHA solver, anti-bot bypass, login-wall bypass, or stealth evasion.
 *   - Note: `xhs` CLI does not support web DM; all outreach stays in Tier-2 human-approved drafts.
 */
import { execFile } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_XHS_BIN = process.env.XHS_BIN?.trim() || '/Users/proerror/.local/bin/xhs';
export const DEFAULT_XHS_QUERIES = [
  'AI Agent 招聘',
  'AI Agent 工程师 招聘',
  'AI 外包 合作',
  'AI 应用 架构师 招聘',
];
export const MAX_QUERIES_HARD_CAP = 8;
export const MAX_NOTES_PER_QUERY_DEFAULT = 8;
export const MAX_NOTES_PER_QUERY_HARD_CAP = 20;
export const MAX_IMAGES_PER_NOTE_DEFAULT = 5;
export const MAX_IMAGES_PER_NOTE_HARD_CAP = 9;
export const MIN_POLITE_DELAY_MS = 2000;
export const MAX_POLITE_DELAY_MS = 5000;

const OCR_SWIFT_SCRIPT_PATH = fileURLToPath(new URL('./social-job-leads-ocr.swift', import.meta.url));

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
  /not_authenticated|verification_required|ip_blocked|session.?expired|no.?cookie|captcha|verify.?slider|need.?verify|rate.?limit|too many requests|\b429\b|\b461\b|\b471\b|访问受限|安全验证|人机验证|滑块|风控|频次过[高快]|操作(?:太|过于)频繁|请先?登录|未登录|登录已过期|异常访问/i;

// Obvious spam, training bootcamps, paid courses, and clickbait filters
const SPAM_OR_BOOTCAMP_PATTERNS = [
  { reason: 'training_bootcamp', re: /训练营|培训班|速成班|实训营|高薪就业班|转行班|保就业|包就业|零基础学|0基础学|零基础转行|0基础转行/u },
  { reason: 'paid_course_or_lead_magnet', re: /免费领(?:取)?资料|评论区(?:扣|回复)\s*(?:666|111|资料|领取)|私信领(?:取)?(?:课|资料|合集)|资料包免费|教程合集|卖课|付费社群|副业变现|月入过万|副业接单教学/u },
  { reason: 'interview_prep_content', re: /面试题汇总|八股文|面试真题|面经合集|简历模板免费|保姆级教程|手把手教你/u },
  { reason: 'clickbait_general', re: /普通人如何用AI赚钱|AI副业|躺赚|副业搞钱|变现指南/u },
];

// Job-seeker self-promotion posts (not hiring / not B2B buyers)
const JOB_SEEKER_SELF_POST_RE =
  /(?:求内推|求捞|找工作(?:求助|好难)|求职日记|待业第?\d+|投了\d+份简历|被拒了|求各位大佬捞|本人求职|求一份.*工作|找实习中|26届求职|25届求职)/u;

// Signals indicating real hiring or B2B project / consulting demand
const HIRING_OR_B2B_SIGNAL_RE =
  /招聘|诚聘|急招|热招|扩招|社招|校招|直招|内推|寻|招募|外包|合作|接单|甲方|项目外包|技术合作|顾问|架构师|工程师|研发|开发|岗位|JD|投递|简历|邮箱|Base|薪资|年薪|\d+\s*[-~]\s*\d+\s*[Kk]|FDE|Agent|智能体/i;

// B2B / agency / outsourcing / enterprise AI build classification signals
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

// Personal AI engineer / architect / advisor role classification signals
const PERSONAL_AI_ROLE_PATTERNS = [
  /(?:AI|Agent|智能体|大模型|LLM|应用)\s*(?:工程师|架构师|开发|研发|负责人|总监|专家|CTO|顾问)/i,
  /招聘|诚聘|急招|热招|直招|社招|内推|岗(?:位)?|全职|兼职|远程办公|Base|月薪|年薪|\d+\s*[-~]\s*\d+\s*[Kk]/i,
  /简历(?:投递|请发|发送|直投)|投递邮箱|JD/i,
];

const AI_TECH_RE =
  /AI|Agent|智能体|大模型|LLM|RAG|MCP|AIGC|Coze|Dify|LangGraph|Claude|GPT|工作流|Workflow|提示词|Prompt|多智能体|Harness/i;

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
 * Detect fail-closed auth / CAPTCHA / rate-limit / risk-control condition from xhs CLI output or error.
 */
export function detectXhsFailClosed({ ok, errorCode, errorMessage, stdout, stderr, exitCode } = {}) {
  const code = String(errorCode ?? '').trim().toLowerCase();
  if (code && FAIL_CLOSED_ERROR_CODES.has(code)) {
    return {
      failClosed: true,
      code,
      reason: `${code}: ${String(errorMessage || 'xhs fail-closed error').slice(0, 200)}`,
    };
  }

  const combined = `${errorCode ?? ''} ${errorMessage ?? ''} ${stderr ?? ''} ${stdout ?? ''}`;
  const match = combined.match(FAIL_CLOSED_TEXT_RE);
  if (match && (ok === false || (exitCode !== undefined && exitCode !== 0) || !ok)) {
    return {
      failClosed: true,
      code: code || 'risk_or_rate_limit',
      reason: `Matched fail-closed signal (${match[0]}): ${String(errorMessage || stderr || stdout).slice(0, 200)}`,
    };
  }

  return { failClosed: false, code: null, reason: null };
}

/**
 * Normalize & de-obfuscate common email obfuscation patterns in Xiaohongshu text / OCR output.
 */
export function deobfuscateEmailText(rawText) {
  let text = String(rawText ?? '').normalize('NFKC');
  // Replace bracketed / spoken "@" obfuscations
  text = text.replace(
    /([A-Za-z0-9._%+-]+)\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|【\s*at\s*】|（\s*at\s*）|\s+at\s+|艾特|＠)\s*([A-Za-z0-9.-]+)/gi,
    '$1@$2',
  );
  // Replace "#" or "＃" between local-part and domain ending in common TLD
  text = text.replace(
    /([A-Za-z0-9._%+-]{2,})\s*[#＃]\s*([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:com|cn|ai|io|net|org|co|tech|dev|me|edu|gov|hk|sg|jp|uk|us|xyz|top|cc))\b/gi,
    '$1@$2',
  );
  // Replace bracketed "[dot]" / "(dot)" inside email-like sequences
  text = text.replace(
    /(@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|【\s*dot\s*】|（\s*dot\s*）)\s*([A-Za-z]{2,12})/gi,
    '$1.$2',
  );
  // Repair spaces around "@" and "." caused by OCR or anti-spam spacing (only when followed by real TLD)
  text = text.replace(
    /([A-Za-z0-9._%+-]{2,})\s*@\s*([A-Za-z0-9-]+(?:\s*\.\s*[A-Za-z0-9-]+)*\s*\.\s*(?:com|cn|ai|io|net|org|co|tech|dev|me|edu|gov|hk|sg|jp|uk|us|xyz|top|cc))\b/gi,
    (_m, local, dom) => `${local}@${dom.replace(/\s+/g, '')}`,
  );
  return text;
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
  const wxRe = /(?:微信号|微信|加[微vV]|(?<![A-Za-z])(?:vx|wx|wechat)(?![A-Za-z]))\s*[:：\-—]?\s*([A-Za-z][A-Za-z0-9_-]{5,24})/gi;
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
export function checkXhsSpamOrNonLead({ title = '', desc = '', ocrText = '', tags = [] } = {}) {
  const combined = `${title}\n${desc}\n${ocrText}\n${tags.join(' ')}`;

  for (const rule of SPAM_OR_BOOTCAMP_PATTERNS) {
    if (rule.re.test(combined)) {
      return { filtered: true, reason: rule.reason };
    }
  }

  if (JOB_SEEKER_SELF_POST_RE.test(`${title}\n${desc}`) && !/我们(?:在|正在)?招|诚聘|急招|热招|团队招|甲方/u.test(combined)) {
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
 * Extract company/team name and role/need type from Xiaohongshu note + OCR text.
 */
export function extractXhsLeadEntities({ title = '', desc = '', ocrText = '', author = '', emails = [] } = {}) {
  const combined = `${title}\n${desc}\n${ocrText}`;

  // 1. Company / team name extraction heuristics
  let companyName = '';
  const companyPatterns = [
    /(?:公司|团队|企业|机构|品牌|实验室|工作室)\s*[:：]\s*([^\n，。,；;（）()]{2,30})/u,
    /【([^】]{2,24}(?:科技|智能|AI|网络|数据|软件|实验室|Lab|Studio|Tech|集团|咨询|团队))】/i,
    /([\u4e00-\u9fa5A-Za-z0-9]{2,18}(?:科技有限公司|智能科技有限公司|网络科技有限公司|人工智能|科技|智能|Lab|Labs|AI))/u,
  ];
  for (const re of companyPatterns) {
    const m = combined.match(re);
    if (m && m[1]) {
      const candidate = m[1].trim().replace(/^[「『【\[]|[」』】\]]$/g, '');
      if (candidate.length >= 2 && !/^(?:我们公司|本公司|创业公司|AI公司|科技公司|互联网公司)$/i.test(candidate)) {
        companyName = candidate;
        break;
      }
    }
  }

  // Fallback to non-public corporate email domain if found
  if (!companyName && emails.length > 0) {
    const publicDomains = new Set([
      'gmail.com', 'qq.com', 'foxmail.com', '163.com', '126.com', 'outlook.com',
      'hotmail.com', 'icloud.com', 'sina.com', 'yahoo.com', 'proton.me', 'feishu.cn',
    ]);
    for (const email of emails) {
      const domain = email.split('@')[1] || '';
      if (domain && !publicDomains.has(domain)) {
        companyName = domain;
        break;
      }
    }
  }
  if (!companyName && author) {
    companyName = `${author} (XHS)`;
  }

  // 2. Role / need summary extraction
  const rolePatterns = [
    /(?:招聘|诚聘|急招|热招|岗位|职位)\s*[:：]?\s*([^\n，。,；;]{2,36})/u,
    /((?:AI\s*Agent|AI\s*应用|大模型|LLM|智能体|企业\s*AI|AIGC)[^\n，。,；;]{0,24}(?:工程师|架构师|负责人|专家|开发|顾问|外包|合作|团队))/i,
  ];
  let roleOrNeed = '';
  for (const re of rolePatterns) {
    const m = combined.match(re);
    if (m && m[1]) {
      roleOrNeed = m[1].trim().slice(0, 80);
      break;
    }
  }
  if (!roleOrNeed) {
    roleOrNeed = String(title || desc).trim().slice(0, 80);
  }

  // 3. Location / salary hints
  const locMatch = combined.match(/(?:Base|坐标|地点|城市)\s*[:：]?\s*(上海|北京|深圳|杭州|广州|成都|苏州|南京|武汉|远程|Remote|香港|新加坡|出海)/i);
  const salMatch = combined.match(/(\d{1,3}\s*[-~]\s*\d{1,3}\s*[KkWw万](?:[·*]\d+薪)?)/);

  return {
    companyName: companyName || 'Unknown XHS Team',
    roleOrNeed,
    locationHint: locMatch ? locMatch[1] : null,
    salaryHint: salMatch ? salMatch[1] : null,
  };
}

/**
 * Classify Xiaohongshu lead into `company_b2b` or `personal_ai_role`.
 */
export function classifyXhsLead({ title = '', desc = '', ocrText = '', query = '' } = {}) {
  const combined = `${title}\n${desc}\n${ocrText}`;
  let b2bScore = 0;
  let roleScore = 0;
  const matchedB2b = [];
  const matchedRole = [];

  for (const re of COMPANY_B2B_PATTERNS) {
    if (re.test(combined)) {
      b2bScore += 2;
      matchedB2b.push(re.source);
    }
  }
  if (/外包|合作/.test(query)) b2bScore += 1;

  for (const re of PERSONAL_AI_ROLE_PATTERNS) {
    if (re.test(combined)) {
      roleScore += 1;
      matchedRole.push(re.source);
    }
  }
  if (/招聘|工程师|架构师/.test(query)) roleScore += 1;

  // Strong B2B triggers override generic hiring mentions
  const isCompanyB2b = b2bScore >= 2 && b2bScore >= roleScore;
  const leadTrack = isCompanyB2b ? 'company_b2b' : 'personal_ai_role';
  const confidence = Math.min(95, 65 + Math.max(b2bScore, roleScore) * 7);

  return {
    leadTrack,
    confidence,
    reason: isCompanyB2b
      ? `Classified as company_b2b (score ${b2bScore} vs ${roleScore}): ${matchedB2b.slice(0, 3).join(', ')}`
      : `Classified as personal_ai_role (score ${roleScore} vs ${b2bScore}): ${matchedRole.slice(0, 3).join(', ')}`,
  };
}

/**
 * Extract WB_DFT (with fallback) image URLs from Xiaohongshu note image_list.
 */
export function extractNoteImageUrls(noteCard, maxImages = MAX_IMAGES_PER_NOTE_DEFAULT) {
  const list = Array.isArray(noteCard?.image_list) ? noteCard.image_list : [];
  const urls = [];
  const seen = new Set();

  for (const img of list) {
    if (urls.length >= maxImages) break;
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

function guessImageExt(url, contentType = '') {
  const ct = String(contentType).toLowerCase();
  if (ct.includes('png')) return '.png';
  if (ct.includes('webp')) return '.webp';
  if (ct.includes('jpeg') || ct.includes('jpg')) return '.jpg';
  try {
    const ext = extname(new URL(url).pathname).toLowerCase();
    if (['.jpg', '.jpeg', '.png', '.webp', '.heic'].includes(ext)) return ext;
  } catch {}
  return '.jpg';
}

let cachedOcrBinaryPath = null;
let exitCleanupRegistered = false;

async function resolveOcrCommand({
  swiftBin = '/usr/bin/swift',
  swiftcBin = '/usr/bin/swiftc',
  execFileImpl = execFileAsync,
} = {}) {
  // Compile once per process into tmpdir for ~50x faster repeated macOS Vision OCR calls
  if (cachedOcrBinaryPath && existsSync(cachedOcrBinaryPath)) {
    return { bin: cachedOcrBinaryPath, prefixArgs: [] };
  }
  if (existsSync(swiftcBin)) {
    const binPath = join(tmpdir(), `mdn-social-job-leads-ocr-${process.pid}`);
    try {
      await execFileImpl(swiftcBin, ['-O', OCR_SWIFT_SCRIPT_PATH, '-o', binPath], { timeout: 60_000 });
      if (existsSync(binPath)) {
        cachedOcrBinaryPath = binPath;
        if (!exitCleanupRegistered) {
          exitCleanupRegistered = true;
          process.once('exit', () => {
            try {
              if (cachedOcrBinaryPath && existsSync(cachedOcrBinaryPath)) unlinkSync(cachedOcrBinaryPath);
            } catch {}
          });
        }
        return { bin: binPath, prefixArgs: [] };
      }
    } catch {
      // Fallback cleanly to `swift` interpreter
    }
  }
  return { bin: swiftBin, prefixArgs: [OCR_SWIFT_SCRIPT_PATH] };
}

/**
 * Run macOS native Vision OCR on a batch of downloaded image URLs.
 * Gracefully degrades on non-macOS or when swift is unavailable.
 */
export async function runMacOsVisionOcrOnImageUrls(
  imageUrls,
  {
    skipOcr = false,
    fetchImpl = fetch,
    execFileImpl = execFileAsync,
    platform = process.platform,
    swiftBin = '/usr/bin/swift',
    maxImages = MAX_IMAGES_PER_NOTE_DEFAULT,
    timeoutMs = 45_000,
  } = {},
) {
  const urls = Array.isArray(imageUrls) ? imageUrls.slice(0, maxImages) : [];
  if (skipOcr || urls.length === 0) {
    return { available: !skipOcr, skipped: skipOcr, imagesProcessed: 0, texts: [], joinedText: '', warnings: [] };
  }

  if (platform !== 'darwin' || !existsSync(swiftBin) || !existsSync(OCR_SWIFT_SCRIPT_PATH)) {
    return {
      available: false,
      skipped: false,
      imagesProcessed: 0,
      texts: [],
      joinedText: '',
      warnings: ['macOS Vision OCR unavailable on this host; falling back to text-only extraction'],
    };
  }

  const warnings = [];
  const tempDir = await mkdtemp(join(tmpdir(), 'mdn-xhs-ocr-'));
  try {
    const localPaths = [];
    for (let idx = 0; idx < urls.length; idx += 1) {
      const url = urls[idx];
      try {
        const res = await fetchImpl(url, {
          method: 'GET',
          redirect: 'follow',
          signal: AbortSignal.timeout(15_000),
          headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
        });
        if (!res.ok) {
          warnings.push(`Image download HTTP ${res.status} for image #${idx + 1}`);
          continue;
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0 || buf.length > 15 * 1024 * 1024) {
          warnings.push(`Skipped empty/oversized image #${idx + 1} (${buf.length} bytes)`);
          continue;
        }
        const ext = guessImageExt(url, res.headers?.get?.('content-type') || '');
        const filePath = join(tempDir, `img-${idx}${ext}`);
        await writeFile(filePath, buf);
        localPaths.push(filePath);
      } catch (err) {
        warnings.push(`Image download failed (#${idx + 1}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (localPaths.length === 0) {
      return { available: true, skipped: false, imagesProcessed: 0, texts: [], joinedText: '', warnings };
    }

    const ocrCmd = await resolveOcrCommand({ swiftBin, execFileImpl });
    const { stdout } = await execFileImpl(ocrCmd.bin, [...ocrCmd.prefixArgs, ...localPaths], {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
    const parsed = JSON.parse(String(stdout || '{}'));
    const items = Array.isArray(parsed.results) ? parsed.results : [];
    const texts = [];
    for (const item of items) {
      if (item.error) {
        warnings.push(`Vision OCR error: ${String(item.error).slice(0, 120)}`);
      }
      if (typeof item.text === 'string' && item.text.trim()) {
        texts.push(item.text.trim());
      }
    }

    return {
      available: true,
      skipped: false,
      imagesProcessed: localPaths.length,
      texts,
      joinedText: texts.join('\n---\n'),
      warnings,
    };
  } catch (err) {
    warnings.push(`macOS Vision OCR invocation failed: ${err instanceof Error ? err.message : String(err)}`);
    return { available: false, skipped: false, imagesProcessed: 0, texts: [], joinedText: '', warnings };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Default runner invoking local `xhs` CLI strictly for read-only subcommands.
 */
async function defaultRunXhsCli(args, { xhsBin = DEFAULT_XHS_BIN, timeoutMs = 30_000 } = {}) {
  const ALLOWED_SUBCOMMANDS = new Set(['search', 'read', 'comments', 'status']);
  if (!ALLOWED_SUBCOMMANDS.has(args[0])) {
    throw new Error(`Refused non-read-only xhs subcommand: ${args[0]}`);
  }
  try {
    const { stdout, stderr } = await execFileAsync(xhsBin, args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    const parsed = JSON.parse(String(stdout || '{}'));
    return {
      exitCode: 0,
      ok: parsed?.ok !== false,
      data: parsed?.data ?? parsed,
      errorCode: parsed?.error?.code ?? null,
      errorMessage: parsed?.error?.message ?? null,
      stdout: String(stdout || ''),
      stderr: String(stderr || ''),
    };
  } catch (err) {
    const stdout = String(err?.stdout || '');
    const stderr = String(err?.stderr || err?.message || '');
    let parsed = null;
    try {
      parsed = stdout ? JSON.parse(stdout) : null;
    } catch {}
    return {
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      ok: false,
      data: parsed?.data ?? null,
      errorCode: parsed?.error?.code ?? null,
      errorMessage: parsed?.error?.message ?? (err instanceof Error ? err.message : String(err)),
      stdout,
      stderr,
    };
  }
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

function unwrapNoteDetail(data) {
  if (!data || typeof data !== 'object') return null;
  if (Array.isArray(data.items) && data.items[0]) {
    const entry = data.items[0];
    const card = entry.note_card && typeof entry.note_card === 'object' ? entry.note_card : entry;
    return {
      noteId: String(entry.id || card.note_id || '').trim(),
      title: String(card.title || card.display_title || '').trim(),
      desc: String(card.desc || '').trim(),
      author: String(card.user?.nickname || '').trim(),
      authorId: String(card.user?.user_id || '').trim(),
      ipLocation: String(card.ip_location || '').trim(),
      timeMs: Number(card.time || card.last_update_time || 0) || null,
      tags: Array.isArray(card.tag_list) ? card.tag_list.map((t) => String(t?.name || '')).filter(Boolean) : [],
      interactInfo: card.interact_info ?? {},
      imageList: Array.isArray(card.image_list) ? card.image_list : [],
      rawCard: card,
    };
  }
  return {
    noteId: String(data.note_id || data.id || '').trim(),
    title: String(data.title || '').trim(),
    desc: String(data.desc || '').trim(),
    author: String(data.author || data.user?.nickname || '').trim(),
    authorId: String(data.user?.user_id || '').trim(),
    ipLocation: String(data.ip_location || '').trim(),
    timeMs: Number(data.time || 0) || null,
    tags: Array.isArray(data.tags) ? data.tags : [],
    interactInfo: data.interact_info ?? {},
    imageList: Array.isArray(data.image_list) ? data.image_list : [],
    rawCard: data,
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
 * Main Channel B collector entrypoint.
 */
export async function collectXhsLeads({
  queries = DEFAULT_XHS_QUERIES,
  maxNotesPerQuery = MAX_NOTES_PER_QUERY_DEFAULT,
  maxImagesPerNote = MAX_IMAGES_PER_NOTE_DEFAULT,
  skipOcr = false,
  xhsBin = DEFAULT_XHS_BIN,
  runXhsCli = defaultRunXhsCli,
  ocrRunner = runMacOsVisionOcrOnImageUrls,
  sleepFn = delay,
  randomFn = Math.random,
} = {}) {
  const boundedQueries = (Array.isArray(queries) ? queries : DEFAULT_XHS_QUERIES)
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

  const warnings = [];
  const leads = [];
  const filteredOut = [];
  const seenNoteIds = new Set();

  let failClosed = false;
  let stoppedReason = null;
  let queriesExecuted = 0;
  let notesScanned = 0;
  let notesRead = 0;
  let commentsFetched = 0;
  let ocrImagesProcessed = 0;
  let ocrEmailHitCount = 0;
  let hasMadeRequest = false;

  async function politePause() {
    if (!hasMadeRequest) {
      hasMadeRequest = true;
      return;
    }
    const ms = computePoliteDelayMs(randomFn);
    await sleepFn(ms);
  }

  for (const query of boundedQueries) {
    if (failClosed) break;

    await politePause();
    queriesExecuted += 1;
    const searchRes = await runXhsCli(['search', query, '--json'], { xhsBin });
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

      // Fast title-level bootcamp/clickbait pre-filter before consuming a `read` request
      const titleSpam = SPAM_OR_BOOTCAMP_PATTERNS.find((rule) => rule.re.test(item.title));
      if (titleSpam) {
        filteredOut.push({ noteId: item.noteId, title: item.title, query, reason: `title:${titleSpam.reason}` });
        continue;
      }

      // Read full note detail
      await politePause();
      const readArgs = ['read', item.noteId, '--json'];
      if (item.xsecToken) readArgs.splice(2, 0, '--xsec-token', item.xsecToken);
      const readRes = await runXhsCli(readArgs, { xhsBin });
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

      const detail = unwrapNoteDetail(readRes.data);
      if (!detail) continue;

      const title = detail.title || item.title;
      const desc = detail.desc || '';
      const author = detail.author || item.author;
      const imageUrls = extractNoteImageUrls(detail.rawCard, boundedMaxImages);

      // Run OCR on WB_DFT images (if enabled and note isn't already obvious spam)
      const preTextSpam = SPAM_OR_BOOTCAMP_PATTERNS.find((rule) => rule.re.test(`${title}\n${desc}`));
      if (preTextSpam) {
        filteredOut.push({ noteId: item.noteId, title, query, reason: preTextSpam.reason });
        continue;
      }

      let ocrResult = { available: !skipOcr, skipped: skipOcr, imagesProcessed: 0, texts: [], joinedText: '', warnings: [] };
      if (!skipOcr && imageUrls.length > 0) {
        ocrResult = await ocrRunner(imageUrls, { skipOcr, maxImages: boundedMaxImages });
        ocrImagesProcessed += ocrResult.imagesProcessed || 0;
        if (Array.isArray(ocrResult.warnings)) {
          for (const w of ocrResult.warnings) warnings.push(`OCR(${item.noteId}): ${w}`);
        }
      }

      // Check relevance & spam after combining title + desc + OCR
      const spamCheck = checkXhsSpamOrNonLead({
        title,
        desc,
        ocrText: ocrResult.joinedText,
        tags: detail.tags,
      });
      if (spamCheck.filtered) {
        filteredOut.push({ noteId: item.noteId, title, query, reason: spamCheck.reason });
        continue;
      }

      // Extract contacts from text and OCR separately so we know OCR hit provenance
      const textContacts = extractContactsFromText(`${title}\n${desc}`);
      const ocrContacts = extractContactsFromText(ocrResult.joinedText);

      // Fetch top comments when note has comments and we want author-pinned contacts/details
      const commentCount = Number(detail.interactInfo?.comment_count || 0) || 0;
      let topComments = [];
      let commentContacts = { emails: [], wechatHandles: [], wechatMentioned: false };
      const shouldFetchComments = commentCount > 0 && (textContacts.emails.length + ocrContacts.emails.length === 0 || commentCount >= 2);
      if (shouldFetchComments && !failClosed) {
        await politePause();
        const commentArgs = ['comments', item.noteId, '--json'];
        if (item.xsecToken) commentArgs.splice(2, 0, '--xsec-token', item.xsecToken);
        const commentRes = await runXhsCli(commentArgs, { xhsBin });
        commentsFetched += 1;

        const commentGuard = detectXhsFailClosed(commentRes);
        if (commentGuard.failClosed) {
          failClosed = true;
          stoppedReason = commentGuard.reason;
          warnings.push(`XHS fail-closed stop during comments(${item.noteId}): ${commentGuard.reason}`);
          // Still record the note we already read before breaking!
        } else if (commentRes.ok) {
          topComments = unwrapTopComments(commentRes.data, 10);
          // Prioritize author's own comments for contact details, plus all top comments
          const commentText = topComments.map((c) => `${c.nickname}: ${c.content}`).join('\n');
          commentContacts = extractContactsFromText(commentText);
        }
      }

      const emailSources = new Map();
      for (const e of textContacts.emails) emailSources.set(e, new Set([...(emailSources.get(e) ?? []), 'text']));
      for (const e of ocrContacts.emails) emailSources.set(e, new Set([...(emailSources.get(e) ?? []), 'ocr']));
      for (const e of commentContacts.emails) emailSources.set(e, new Set([...(emailSources.get(e) ?? []), 'comments']));

      const allEmails = [...emailSources.keys()];
      const emailsFromOcr = ocrContacts.emails;
      if (emailsFromOcr.length > 0) ocrEmailHitCount += emailsFromOcr.length;

      const allWechatHandles = [
        ...new Set([...textContacts.wechatHandles, ...ocrContacts.wechatHandles, ...commentContacts.wechatHandles]),
      ];
      const wechatMentioned =
        textContacts.wechatMentioned || ocrContacts.wechatMentioned || commentContacts.wechatMentioned;

      const entities = extractXhsLeadEntities({
        title,
        desc,
        ocrText: ocrResult.joinedText,
        author,
        emails: allEmails,
      });
      const classification = classifyXhsLead({
        title,
        desc,
        ocrText: ocrResult.joinedText,
        query,
      });

      const publishedAt =
        detail.timeMs && Number.isFinite(detail.timeMs)
          ? new Date(detail.timeMs > 1e12 ? detail.timeMs : detail.timeMs * 1000).toISOString()
          : null;

      leads.push({
        sourceChannel: 'xiaohongshu',
        noteId: item.noteId,
        noteUrl: `https://www.xiaohongshu.com/explore/${item.noteId}`,
        query,
        title,
        author,
        ipLocation: detail.ipLocation || null,
        publishedAt,
        company: entities.companyName,
        roleOrNeed: entities.roleOrNeed,
        locationHint: entities.locationHint,
        salaryHint: entities.salaryHint,
        leadTrack: classification.leadTrack,
        confidence: classification.confidence,
        classificationReason: classification.reason,
        extractedEmails: allEmails,
        emailsFromOcr,
        emailSources: Object.fromEntries([...emailSources.entries()].map(([k, v]) => [k, [...v]])),
        wechatMentioned,
        wechatHandles: allWechatHandles,
        imageCount: imageUrls.length,
        ocrImagesProcessed: ocrResult.imagesProcessed || 0,
        ocrExtractedTextSnippet: ocrResult.joinedText.slice(0, 320),
        descSnippet: desc.slice(0, 320),
        topCommentsCount: topComments.length,
        tags: detail.tags.slice(0, 10),
        likedCount: Number(detail.interactInfo?.liked_count ?? item.likedCount ?? 0) || 0,
      });
    }
  }

  // Sort: emails found first (especially B2B), then OCR hits, then confidence
  leads.sort((a, b) => {
    const aHasEmail = a.extractedEmails.length > 0 ? 1 : 0;
    const bHasEmail = b.extractedEmails.length > 0 ? 1 : 0;
    if (bHasEmail !== aHasEmail) return bHasEmail - aHasEmail;
    if (a.leadTrack !== b.leadTrack) return a.leadTrack === 'company_b2b' ? -1 : 1;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return a.noteId.localeCompare(b.noteId);
  });

  return {
    channel: 'xiaohongshu',
    readOnly: true,
    xhsDmSupportedByCli: false,
    failClosed,
    stoppedReason,
    queries: boundedQueries,
    counts: {
      queriesExecuted,
      notesScanned,
      notesRead,
      commentsFetched,
      ocrImagesProcessed,
      ocrEmailHitCount,
      qualifiedLeads: leads.length,
      company_b2b: leads.filter((l) => l.leadTrack === 'company_b2b').length,
      personal_ai_role: leads.filter((l) => l.leadTrack === 'personal_ai_role').length,
      withEmail: leads.filter((l) => l.extractedEmails.length > 0).length,
      filteredOut: filteredOut.length,
    },
    leads,
    filteredOut,
    warnings,
  };
}
