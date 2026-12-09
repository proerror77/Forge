/**
 * Channel A: Boss Zhipin 100% READ-ONLY Local Warm-Reply & High-ICP Collector.
 *
 * STRICT COMPLIANCE INVARIANT:
 *   - Reads ONLY local JSON/NDJSON/JSONL artifacts under `--boss-data-dir`
 *     (default: ~/Library/Application Support/boss-auto-zhipin/data).
 *   - ZERO network / HTTP requests to zhipin.com (never imports fetch/http).
 *   - ZERO writes or mutations to Boss Zhipin runtime files.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_BOSS_DATA_DIR = join(
  homedir(),
  'Library',
  'Application Support',
  'boss-auto-zhipin',
  'data',
);

// System UI banners injected into Boss Zhipin chat DOM (not recruiter replies)
const BOSS_SYSTEM_NOISE_RE =
  /你与该职位竞争者PK情况|超过竞争者.*查看详细分析|附件简历请求已发送|点击预览附件简历/u;

// Interactive UI button tails glued to incoming Boss prompts
const BOSS_UI_BUTTON_TAILS_RE =
  /(?:暂不考虑\s*可以接受|可以接受\s*暂不考虑|拒绝\s*同意|同意\s*拒绝|点击查看附件|复制微信号)/gu;

// Default outbound auto-greetings that do NOT imply two-way engagement by themselves
const DEFAULT_OUTBOUND_GREETING_RE =
  /^(?:\d{2}-\d{2}\s+\d{2}:\d{2}\s+)?(?:已读|送达)?\s*(?:你好，看过您的职位，觉得比较适合自己，希望有机会能和你相互进一步了解。谢谢|你好，我认真看过岗位描述，对这个方向有兴趣，方便继续沟通吗？)$/u;

// Explicit recruiter rejection phrases (evaluated ONLY on incoming recruiter text)
const REJECTION_PATTERNS = [
  /不好意思/u,
  /不太合适/u,
  /暂不匹配/u,
  /暂不完全匹配/u,
  /不够匹配/u,
  /不是很匹配/u,
  /不完全匹配/u,
  /暂时不适合/u,
  /暂不适合/u,
  /已招满/u,
  /暂不考虑/u,
  /暂停招聘/u,
  /岗位已关闭/u,
  /其他(?:背景|资质)的候选人/u,
  /祝您在BOSS直聘找到/u,
  /祝您早日找到/u,
  /很遗憾.*(?:匹配|合适|简历|职位|岗位|推进)/u,
];

// High-priority B2B / pricing / consulting / cooperation inquiry signals
const WARM_PRICING_OR_B2B_PATTERNS = [
  /收费/u,
  /报价/u,
  /多少钱/u,
  /费用/u,
  /预算/u,
  /合作/u,
  /外包/u,
  /方案/u,
  /工作室/u,
  /顾问/u,
  /咨询/u,
  /定制/u,
  /项目制/u,
  /接单/u,
  /交付什么结果/u,
  /花多少时间/u,
];

// High-priority resume / portfolio / email request signals
const WARM_RESUME_OR_EMAIL_PATTERNS = [
  /附件简历/u,
  /发(?:我|一下|一份)?简历/u,
  /要一份.*简历/u,
  /看(?:一下|看).*简历/u,
  /履历/u,
  /邮箱/u,
  /项目经历/u,
  /作品集/u,
  /\b(?:portfolio|resume|cv)\b/i,
  /对方已同意，您的附件简历已发送/u,
  /您的附件简历.*已发送给Boss/u,
];

// Shared WeChat / contact exchange signals
const WECHAT_EXCHANGE_RE =
  /微信号|交换微信|加微信|添加微信|微信上详聊|复制微信号|\bvx\b|\bwechat\b/iu;

// Executive / decision-maker title recognition
const EXECUTIVE_TITLE_RE =
  /(?:CEO|CTO|COO|CIO|VP|SVP|GM|创始人|联合创始人|合伙人|副总裁|副总经理|总经理|技术总监|研发总监|产品总监|招聘总监|人事总监|人力资源总监|总监|负责人|总监|HR\s*Director|Partner|Founder)/i;

// AI / Agent / Enterprise transformation relevance for ICP company aggregation
const AI_ROLE_RE =
  /AI|Agent|智能体|大模型|LLM|RAG|MCP|Coze|Dify|AIGC|算法|工作流|自动化|架构师|FDE|Forward\s*Deployed|Harness|转型|效能/i;

// Known JD pain-point extractors for supplementary B2B sales signals
const JD_PAIN_POINT_RULES = [
  { tag: 'Agent 0->1 落地与架构设计', re: /0[→到\-]1|Agent\s*架构|Agent\s*Loop|智能体.*落地/i },
  { tag: 'Workflow / MCP / Tool / Skill 编排', re: /MCP|Tool\s*Calling|Skill|Workflow|工作流|Dify|Coze/i },
  { tag: 'Agent Evaluation 与失败分析体系', re: /Evaluation|评测|评估体系|Failure\s*Analysis|可观测|质量/i },
  { tag: '企业级 RAG / 知识库 / Context 工程', re: /RAG|Context|Memory|知识库|检索增强|上下文/i },
  { tag: 'AI Coding / 研发效能改造', re: /AI\s*coding|效能|研发自动化|SDD|TDD|工程化|Harness/i },
  { tag: '企业 AI 转型与行业解决方案交付', re: /企业\s*AI|数字化转型|解决方案|FDE|客户落地|交付/i },
  { tag: '多智能体协作与复杂任务拆解', re: /Multi[- ]?Agent|多智能体|任务拆解|自主规划/i },
];

function cleanBossMessageText(raw) {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripBossUiBoilerplate(raw) {
  let text = cleanBossMessageText(raw);
  // Strip leading timestamp like "10-13 13:50 " or "09:25 "
  text = text.replace(/^(?:\d{2}-\d{2}\s+)?\d{2}:\d{2}\s+/, '');
  // Strip UI button choice tails ("暂不考虑可以接受", "拒绝 同意", etc.)
  text = text.replace(BOSS_UI_BUTTON_TAILS_RE, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

function isSystemNoiseMessage(text) {
  const cleaned = cleanBossMessageText(text);
  if (!cleaned) return true;
  if (BOSS_SYSTEM_NOISE_RE.test(cleaned)) return true;
  return false;
}

function extractWechatHandles(text) {
  const handles = new Set();
  const s = String(text ?? '');
  const patterns = [
    /(?:的微信号|微信号|微信|vx|wx|wechat)\s*[:：]?\s*([A-Za-z][A-Za-z0-9_-]{5,24})/gi,
    /([A-Za-z][A-Za-z0-9_-]{5,24})\s+[^\s]{1,12}的微信号/gi,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(s)) !== null) {
      const candidate = m[1].trim();
      if (!/^(?:https?|mailto|boss|zhipin)$/i.test(candidate)) {
        handles.add(candidate);
      }
    }
  }
  return [...handles];
}

function extractEmails(text) {
  const s = String(text ?? '');
  const found = s.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  return [...new Set(found.map((e) => e.toLowerCase()))];
}

/**
 * Parse recruiter metadata loosely from Boss Zhipin concatenated conversation title
 * e.g. "王明珠观缪AD", "陈先生潜链科技CEO", "徐怡菲上海耀素创始人助理".
 */
export function parseBossConversationTitle(title) {
  const clean = cleanBossMessageText(title);
  if (!clean) return { rawTitle: '', recruiterName: '', companyHint: '', recruiterTitleHint: '', isExecutive: false };

  // Extract trailing role title when recognizable
  const roleSuffixRe =
    /(创始人&CEO|联合创始人|创始人助理|创始人|合伙人|技术合伙人|副总裁\/副总经理\/VP|副总裁|副总经理|总经理|技术总监|研发总监|招聘总监|人事总监|人力资源总监|人才战略中心高级总监|高级总监|业务负责人|项目负责人|技术负责人|负责人|HR\s*Director|HR\s*Manager|HR\s*Recruiter|Resource\s*Coordinator|HRBP专员|HRBP|Hrbp|资深招聘专员|资深招聘|招聘经理|招聘主管|招聘专员|人事行政经理|人力资源部招聘专员|招聘HR|招聘者|人事|HR|CEO|CTO|COO|VP|GM|AD|总监|经理|主管|专员)$/i;
  let recruiterTitleHint = '';
  let remainder = clean;
  const roleMatch = clean.match(roleSuffixRe);
  if (roleMatch) {
    recruiterTitleHint = roleMatch[1].trim();
    remainder = clean.slice(0, clean.length - roleMatch[0].length).trim();
  }

  // Extract leading person name (e.g. "陈先生", "王女士", or 2-3 Chinese char name before city/company)
  let recruiterName = '';
  let companyHint = remainder;
  const honorificMatch = remainder.match(/^([\u4e00-\u9fa5]{1,2}(?:先生|女士))(.*)$/u);
  const twoCharCityMatch = remainder.match(
    /^([\u4e00-\u9fa5]{2})((?:上海|北京|深圳|杭州|广州|成都|苏州|南京|武汉|重庆|海南|安徽|浙江|江苏|广东|福建|天津|西安|厦门|合肥|青岛|香港|中国).{1,})$/u,
  );
  if (honorificMatch) {
    recruiterName = honorificMatch[1];
    companyHint = honorificMatch[2].trim();
  } else if (twoCharCityMatch) {
    recruiterName = twoCharCityMatch[1];
    companyHint = twoCharCityMatch[2].trim();
  } else {
    const cnNameMatch = remainder.match(/^([\u4e00-\u9fa5]{2,3})(.{2,})$/u);
    if (cnNameMatch) {
      recruiterName = cnNameMatch[1];
      companyHint = cnNameMatch[2].trim();
    }
  }

  return {
    rawTitle: clean,
    recruiterName,
    companyHint: companyHint || clean,
    recruiterTitleHint,
    isExecutive: EXECUTIVE_TITLE_RE.test(`${recruiterTitleHint} ${clean}`),
  };
}

/**
 * Parse Boss Zhipin sidebar row (from individual ledger.conversations entry or split mega-sidebar).
 */
export function parseSidebarRow(rawRow, observedAt = null) {
  let row = cleanBossMessageText(rawRow);
  if (!row) return null;

  let timeText = '';
  const timeMatch = row.match(/^(昨天|前天|\d{2}月\d{2}日|\d{4}-\d{2}-\d{2}|(?:[01]\d|2[0-3]):[0-5]\d)\s+(.*)$/);
  if (timeMatch) {
    timeText = timeMatch[1];
    row = timeMatch[2].trim();
  }
  if (!row) return null;

  // Case 1: Bracketed message marker ([已读], [送达], [草稿], [hi], [祈祷], etc.)
  const bracketMatch = row.match(/^(.+?)\s+(\[(?:已读|送达|草稿|hi|祈祷|动画表情|语音|图片|简历)\]\s*.*)$/i);
  if (bracketMatch) {
    const title = bracketMatch[1].trim();
    const messageRaw = bracketMatch[2].trim();
    if (/^\[草稿\]/.test(messageRaw)) {
      return null; // Ignore unsent local drafts (often mojibake)
    }
    const isOutgoing = /^\[(?:已读|送达)\]/.test(messageRaw);
    const text = messageRaw.replace(/^\[(?:已读|送达|hi|祈祷)\]\s*/i, '').trim();
    return {
      conversationKey: title,
      conversationTitle: title,
      timeText,
      direction: isOutgoing ? 'outgoing' : 'incoming',
      text,
      rawText: messageRaw,
      capturedAt: observedAt,
      source: 'ledger_sidebar',
    };
  }

  // Case 2: No bracket marker — split between title (possibly ending in English role like "HR Director") and message
  const splitMatch = row.match(
    /^([^\s]+(?:\s+(?:Manager|Director|Coordinator|Recruiter|Lead|Partner|VP|CEO|CTO|HRBP|HR))?)\s+(.+)$/i,
  );
  if (!splitMatch) return null;

  const title = splitMatch[1].trim();
  const text = splitMatch[2].trim();
  const isSystemResumeReceipt =
    /^(?:对方已同意，您的附件简历已发送|您的附件简历.*已发送给Boss|对方已查看了您的附件简历)/.test(text);

  return {
    conversationKey: title,
    conversationTitle: title,
    timeText,
    direction: isSystemResumeReceipt ? 'system_resume' : 'incoming',
    text,
    rawText: text,
    capturedAt: observedAt,
    source: 'ledger_sidebar',
  };
}

/**
 * Split concatenated mega-sidebar preview (`.chat-user:0:全部 ...`) into individual rows.
 */
export function parseMegaSidebarPreview(previewText, observedAt = null) {
  let text = cleanBossMessageText(previewText);
  if (!text) return [];
  text = text
    .replace(/^全部\s+未读\s+新招呼\s+仅沟通\s+更多\s+/, '')
    .replace(/\s+滚动加载更多$/, '')
    .trim();
  if (!text) return [];

  const chunks = text
    .split(/(?=(?:昨天|前天|\d{2}月\d{2}日|\d{4}-\d{2}-\d{2}|(?:[01]\d|2[0-3]):[0-5]\d)\s+)/)
    .map((c) => c.trim())
    .filter(Boolean);

  const rows = [];
  for (const chunk of chunks) {
    const parsed = parseSidebarRow(chunk, observedAt);
    if (parsed && parsed.conversationTitle && parsed.conversationTitle !== '全部') {
      rows.push(parsed);
    }
  }
  return rows;
}

/**
 * Classify a Boss Zhipin thread according to Sonic's exact warm-lead rules:
 *   1. rejected -> explicit rejection phrases in incoming messages -> excluded
 *   2. warm_pricing_or_b2b -> asks about pricing/consulting/cooperation -> high priority B2B lead
 *   3. warm_resume_or_email -> asks for resume/portfolio/email (or agreed attachment resume) -> high priority lead
 *   4. warm_engaged -> >=1 substantive incoming reply OR shared WeChat (or engaged non-template thread) without rejection
 *   5. cold_or_no_reply -> only standard auto-greeting / no substantive reply -> excluded
 */
export function classifyBossThread(thread) {
  const messages = Array.isArray(thread?.messages) ? thread.messages : [];
  const incomingMsgs = [];
  const outgoingMsgs = [];
  const systemResumeMsgs = [];
  const allTexts = [];

  for (const m of messages) {
    const rawText = cleanBossMessageText(m.text);
    if (!rawText) continue;
    allTexts.push(rawText);

    if (m.direction === 'incoming') {
      if (isSystemNoiseMessage(rawText)) continue;
      const cleaned = stripBossUiBoilerplate(rawText);
      if (cleaned) incomingMsgs.push({ ...m, cleanedText: cleaned });
    } else if (m.direction === 'outgoing') {
      const cleaned = stripBossUiBoilerplate(rawText.replace(/^(?:已读|送达)\s+/, ''));
      if (cleaned) outgoingMsgs.push({ ...m, cleanedText: cleaned });
    } else if (
      m.direction === 'system_resume' ||
      /对方已同意，您的附件简历已发送|您的附件简历.*已发送给Boss|对方已查看了您的附件简历/.test(rawText)
    ) {
      systemResumeMsgs.push({ ...m, cleanedText: rawText });
    }
  }

  const incomingJoined = incomingMsgs.map((m) => m.cleanedText).join('\n');
  const outgoingSubstantive = outgoingMsgs.filter((m) => !DEFAULT_OUTBOUND_GREETING_RE.test(m.cleanedText));
  const outgoingJoined = outgoingSubstantive.map((m) => m.cleanedText).join('\n');
  const combinedAll = allTexts.join('\n');

  const wechatHandles = extractWechatHandles(combinedAll);
  const wechatShared = wechatHandles.length > 0 || WECHAT_EXCHANGE_RE.test(incomingJoined);
  const extractedEmails = extractEmails(incomingJoined);

  // 1. Rejection check (STRICTLY on incoming recruiter messages — never on Sonic's outgoing apologies)
  for (const re of REJECTION_PATTERNS) {
    if (re.test(incomingJoined)) {
      return {
        classification: 'rejected',
        isWarmLead: false,
        priority: 'excluded',
        leadTrack: 'excluded',
        reason: `Explicit rejection matched: ${re.source}`,
        incomingSubstantiveCount: incomingMsgs.length,
        outgoingSubstantiveCount: outgoingSubstantive.length,
        wechatShared,
        wechatHandles,
        extractedEmails,
        resumeExchanged: systemResumeMsgs.length > 0,
      };
    }
  }

  // 2. High-priority B2B / pricing / consulting / cooperation inquiry
  const matchedB2bIncoming = WARM_PRICING_OR_B2B_PATTERNS.find((re) => re.test(incomingJoined));
  const matchedB2bSidebarEngaged =
    !matchedB2bIncoming &&
    thread?.hasSidebarOnly &&
    outgoingSubstantive.length > 0 &&
    /(?:咨询加落地|合作帮他们|交付什么结果|花多少时间|架构方案|外包|报价|收费)/u.test(outgoingJoined);

  if (matchedB2bIncoming || matchedB2bSidebarEngaged) {
    return {
      classification: 'warm_pricing_or_b2b',
      isWarmLead: true,
      priority: 'high',
      leadTrack: 'company_b2b',
      reason: matchedB2bIncoming
        ? `Incoming pricing/cooperation inquiry matched: ${matchedB2bIncoming.source}`
        : 'Engaged B2B consulting/delivery discussion detected in sidebar preview',
      incomingSubstantiveCount: incomingMsgs.length,
      outgoingSubstantiveCount: outgoingSubstantive.length,
      wechatShared,
      wechatHandles,
      extractedEmails,
      resumeExchanged: systemResumeMsgs.length > 0,
    };
  }

  // 3. High-priority resume / portfolio / email request
  const resumeTargetText = [incomingJoined, ...systemResumeMsgs.map((m) => m.cleanedText)].join('\n');
  const matchedResume = WARM_RESUME_OR_EMAIL_PATTERNS.find((re) => re.test(resumeTargetText));
  if (matchedResume || extractedEmails.length > 0) {
    return {
      classification: 'warm_resume_or_email',
      isWarmLead: true,
      priority: 'high',
      leadTrack: 'personal_ai_role',
      reason: matchedResume
        ? `Resume/portfolio/email signal matched: ${matchedResume.source}`
        : 'Recruiter shared email address for follow-up',
      incomingSubstantiveCount: incomingMsgs.length,
      outgoingSubstantiveCount: outgoingSubstantive.length,
      wechatShared,
      wechatHandles,
      extractedEmails,
      resumeExchanged: systemResumeMsgs.length > 0,
    };
  }

  // 4. Warm engaged: >=1 substantive incoming reply OR shared WeChat OR active multi-turn sidebar reply
  const substantiveIncoming = incomingMsgs.filter((m) => m.cleanedText.length >= 2);
  if (substantiveIncoming.length >= 1 || wechatShared) {
    return {
      classification: 'warm_engaged',
      isWarmLead: true,
      priority: 'warm',
      leadTrack: /工作室|项目|合作|转型|架构/u.test(incomingJoined) ? 'company_b2b' : 'personal_ai_role',
      reason: wechatShared
        ? 'WeChat exchange / contact invite detected without rejection'
        : `${substantiveIncoming.length} substantive incoming reply(s) without rejection`,
      incomingSubstantiveCount: substantiveIncoming.length,
      outgoingSubstantiveCount: outgoingSubstantive.length,
      wechatShared,
      wechatHandles,
      extractedEmails,
      resumeExchanged: systemResumeMsgs.length > 0,
    };
  }

  if (thread?.hasSidebarOnly && outgoingSubstantive.length >= 1) {
    return {
      classification: 'warm_engaged',
      isWarmLead: true,
      priority: 'warm',
      leadTrack: /咨询|合作|客户|方案|交付/u.test(outgoingJoined) ? 'company_b2b' : 'personal_ai_role',
      reason: 'Active custom conversation beyond auto-greeting detected in Boss sidebar snapshot',
      incomingSubstantiveCount: 0,
      outgoingSubstantiveCount: outgoingSubstantive.length,
      wechatShared,
      wechatHandles,
      extractedEmails,
      resumeExchanged: systemResumeMsgs.length > 0,
    };
  }

  return {
    classification: 'cold_or_no_reply',
    isWarmLead: false,
    priority: 'none',
    leadTrack: 'none',
    reason: 'No substantive incoming reply or engagement signal',
    incomingSubstantiveCount: 0,
    outgoingSubstantiveCount: outgoingSubstantive.length,
    wechatShared: false,
    wechatHandles: [],
    extractedEmails: [],
    resumeExchanged: false,
  };
}

function readJsonSafe(filePath, warnings) {
  if (!existsSync(filePath)) {
    warnings.push(`Missing optional Boss data file: ${filePath}`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    warnings.push(`Failed to parse JSON (${filePath}): ${err.message}`);
    return null;
  }
}

function readNdjsonSafe(filePath, warnings) {
  if (!existsSync(filePath)) {
    warnings.push(`Missing optional Boss data file: ${filePath}`);
    return [];
  }
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    warnings.push(`Failed to read NDJSON (${filePath}): ${err.message}`);
    return [];
  }
  const rows = [];
  let badLines = 0;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      badLines += 1;
    }
  }
  if (badLines > 0) {
    warnings.push(`Skipped ${badLines} malformed line(s) in ${filePath}`);
  }
  return rows;
}

function parseMonthlySalaryK(salaryText) {
  const m = String(salaryText ?? '').match(/(\d+)\s*[-~]\s*(\d+)\s*[Kk]/);
  if (!m) return null;
  return { minK: Number(m[1]), maxK: Number(m[2]) };
}

function extractJdPainPoints(jdText) {
  const text = String(jdText ?? '');
  if (!text) return [];
  const tags = [];
  for (const rule of JD_PAIN_POINT_RULES) {
    if (rule.re.test(text)) tags.push(rule.tag);
  }
  return tags;
}

/**
 * Aggregate high-ICP AI hiring companies from gate-decisions.jsonl + gate-decisions.jsonl.objects.
 */
export function aggregateBossIcpCompanies({
  bossDataDir = DEFAULT_BOSS_DATA_DIR,
  maxCompanies = 20,
  warnings = [],
} = {}) {
  const decisionsPath = join(bossDataDir, 'gate-decisions.jsonl');
  const objectsDir = join(bossDataDir, 'gate-decisions.jsonl.objects');
  const decisions = readNdjsonSafe(decisionsPath, warnings);
  if (decisions.length === 0) {
    return { totalDecisionsScanned: 0, allowedDecisions: 0, companies: [] };
  }

  const hasObjectStore = existsSync(objectsDir);
  if (!hasObjectStore) {
    warnings.push(`Missing gate-decisions object store: ${objectsDir}`);
  }

  const byCompany = new Map();
  let allowedCount = 0;

  for (const dec of decisions) {
    if (!dec || typeof dec !== 'object') continue;
    if (dec.allow === true) allowedCount += 1;
    if (dec.allow !== true) continue;

    let snap = null;
    if (hasObjectStore && dec.snapshotRef) {
      const snapPath = join(objectsDir, `${dec.snapshotRef}.json`);
      if (existsSync(snapPath)) {
        try {
          snap = JSON.parse(readFileSync(snapPath, 'utf8'));
        } catch {
          snap = null;
        }
      }
    }

    const inp = snap?.input ?? {};
    const fallbackParts = String(dec.identityKey ?? '').split('::');
    const company = cleanBossMessageText(inp.company || fallbackParts[0] || '');
    const title = cleanBossMessageText(inp.title || fallbackParts[1] || '');
    if (!company) continue;

    let jdText = '';
    if (hasObjectStore && inp.jdRef) {
      const jdPath = join(objectsDir, `${inp.jdRef}.json`);
      if (existsSync(jdPath)) {
        try {
          const parsedJd = JSON.parse(readFileSync(jdPath, 'utf8'));
          jdText = typeof parsedJd === 'string' ? parsedJd : String(parsedJd?.text ?? '');
        } catch {
          jdText = '';
        }
      }
    }

    const painPoints = extractJdPainPoints(`${title}\n${jdText}`);
    const normKey = company.toLowerCase();
    if (!byCompany.has(normKey)) {
      byCompany.set(normKey, {
        company,
        companySize: '',
        stage: '',
        recruiterTitles: new Set(),
        salaryTexts: new Set(),
        maxSalaryK: 0,
        roles: new Set(),
        locations: new Set(),
        sampleJobUrls: new Set(),
        jdPainPoints: new Set(),
        decisionCount: 0,
        latestDecidedAt: dec.decidedAt ?? null,
      });
    }

    const agg = byCompany.get(normKey);
    agg.decisionCount += 1;
    if (dec.decidedAt && (!agg.latestDecidedAt || dec.decidedAt > agg.latestDecidedAt)) {
      agg.latestDecidedAt = dec.decidedAt;
    }
    if (!agg.companySize && inp.companySize) agg.companySize = cleanBossMessageText(inp.companySize);
    if (!agg.stage && inp.stage) agg.stage = cleanBossMessageText(inp.stage);
    if (inp.recruiterTitle) agg.recruiterTitles.add(cleanBossMessageText(inp.recruiterTitle));
    if (inp.salaryText) {
      const st = cleanBossMessageText(inp.salaryText);
      agg.salaryTexts.add(st);
      const parsedSal = parseMonthlySalaryK(st);
      if (parsedSal && parsedSal.maxK > agg.maxSalaryK) agg.maxSalaryK = parsedSal.maxK;
    }
    if (title) agg.roles.add(title);
    if (inp.location) agg.locations.add(cleanBossMessageText(inp.location));
    if (snap?.url) agg.sampleJobUrls.add(snap.url);
    for (const tag of painPoints) agg.jdPainPoints.add(tag);
  }

  const ranked = [];
  for (const agg of byCompany.values()) {
    const rolesArr = [...agg.roles];
    const recruiterTitlesArr = [...agg.recruiterTitles];
    const painPointsArr = [...agg.jdPainPoints];
    const hasAiRole = rolesArr.some((r) => AI_ROLE_RE.test(r)) || painPointsArr.length > 0;
    const hasExecRecruiter = recruiterTitlesArr.some((t) => EXECUTIVE_TITLE_RE.test(t));

    let icpScore = 20;
    if (hasAiRole) icpScore += 25;
    if (hasExecRecruiter) icpScore += 25;
    if (agg.maxSalaryK >= 40) icpScore += 15;
    else if (agg.maxSalaryK >= 25) icpScore += 10;
    if (rolesArr.length >= 2) icpScore += 10;
    if (painPointsArr.length >= 2) icpScore += 10;
    else if (painPointsArr.length === 1) icpScore += 5;
    if (agg.companySize || agg.stage) icpScore += 5;
    icpScore = Math.min(100, icpScore);

    ranked.push({
      company: agg.company,
      companySize: agg.companySize || null,
      stage: agg.stage || null,
      recruiterTitles: recruiterTitlesArr,
      hasExecutiveRecruiter: hasExecRecruiter,
      salaryTexts: [...agg.salaryTexts],
      maxSalaryK: agg.maxSalaryK || null,
      roles: rolesArr.slice(0, 8),
      locations: [...agg.locations].slice(0, 4),
      sampleJobUrls: [...agg.sampleJobUrls].slice(0, 3),
      jdPainPoints: painPointsArr,
      decisionCount: agg.decisionCount,
      latestDecidedAt: agg.latestDecidedAt,
      icpScore,
    });
  }

  ranked.sort((a, b) => {
    if (b.icpScore !== a.icpScore) return b.icpScore - a.icpScore;
    if (b.roles.length !== a.roles.length) return b.roles.length - a.roles.length;
    if (b.decisionCount !== a.decisionCount) return b.decisionCount - a.decisionCount;
    return a.company.localeCompare(b.company);
  });

  return {
    totalDecisionsScanned: decisions.length,
    allowedDecisions: allowedCount,
    uniqueCompaniesFound: ranked.length,
    companies: ranked.slice(0, maxCompanies),
  };
}

/**
 * Main Channel A collector entrypoint (100% local read-only).
 */
export async function collectBossLeads({
  bossDataDir = DEFAULT_BOSS_DATA_DIR,
  includeIcpCompanies = true,
  maxIcpCompanies = 20,
} = {}) {
  const warnings = [];
  const threadsMap = new Map();

  function ensureThread(key, title, sourceTag) {
    const normKey = cleanBossMessageText(key || title);
    if (!normKey) return null;
    if (!threadsMap.has(normKey)) {
      threadsMap.set(normKey, {
        conversationKey: normKey,
        conversationTitle: cleanBossMessageText(title || normKey),
        sources: new Set(),
        messages: [],
        seenMessageKeys: new Set(),
        latestAt: null,
        hasFullHistory: false,
        hasSidebarOnly: true,
      });
    }
    const t = threadsMap.get(normKey);
    t.sources.add(sourceTag);
    if (sourceTag === 'chat-threads.ndjson') {
      t.hasFullHistory = true;
      t.hasSidebarOnly = false;
    }
    return t;
  }

  // 1. Read chat-threads.ndjson (richest full message history)
  const chatThreadsPath = join(bossDataDir, 'chat-threads.ndjson');
  const chatRows = readNdjsonSafe(chatThreadsPath, warnings);
  for (const row of chatRows) {
    const key = row.conversation_key || row.conversation_title || row.conversation_id;
    const thread = ensureThread(key, row.conversation_title || key, 'chat-threads.ndjson');
    if (!thread) continue;
    const msgKey = String(row.message_key || `${row.index ?? ''}:${row.direction ?? ''}:${row.text ?? ''}`);
    if (thread.seenMessageKeys.has(msgKey)) continue;
    thread.seenMessageKeys.add(msgKey);
    const ts = row.captured_at || null;
    if (ts && (!thread.latestAt || ts > thread.latestAt)) thread.latestAt = ts;
    thread.messages.push({
      messageKey: msgKey,
      index: Number.isFinite(Number(row.index)) ? Number(row.index) : thread.messages.length,
      direction: row.direction || 'unknown',
      text: cleanBossMessageText(row.text),
      timeText: row.time_text || '',
      capturedAt: ts,
      source: 'chat-threads.ndjson',
    });
  }

  // Sort messages within full-history threads
  for (const thread of threadsMap.values()) {
    thread.messages.sort((a, b) => {
      if (a.capturedAt && b.capturedAt && a.capturedAt !== b.capturedAt) {
        return a.capturedAt.localeCompare(b.capturedAt);
      }
      return (a.index ?? 0) - (b.index ?? 0);
    });
  }

  // 2. Read ledger.json (conversations + siteHealth)
  let siteHealth = null;
  const ledgerPath = join(bossDataDir, 'ledger.json');
  const ledger = readJsonSafe(ledgerPath, warnings);
  if (ledger && typeof ledger === 'object') {
    if (ledger.siteHealth && typeof ledger.siteHealth === 'object') {
      siteHealth = {
        status: ledger.siteHealth.status ?? null,
        reason: ledger.siteHealth.reason ?? null,
        restrictedAt: ledger.siteHealth.restrictedAt ?? null,
        updatedAt: ledger.siteHealth.updatedAt ?? null,
      };
    }

    const conversations = ledger.conversations && typeof ledger.conversations === 'object'
      ? Object.values(ledger.conversations)
      : [];

    for (const conv of conversations) {
      if (!conv || typeof conv !== 'object') continue;
      const observedAt = conv.updatedAt || ledger.updatedAt || null;

      if (conv.title === '全部' || String(conv.id ?? '').startsWith('.chat-user:0:全部')) {
        const parsedRows = parseMegaSidebarPreview(conv.preview || '', observedAt);
        for (const r of parsedRows) {
          const thread = ensureThread(r.conversationKey, r.conversationTitle, 'ledger.json:mega_sidebar');
          if (!thread) continue;
          // Avoid polluting full-history threads with duplicate sidebar summary unless absent
          if (thread.hasFullHistory) continue;
          const sig = `sb:${r.direction}:${r.text}`;
          if (thread.seenMessageKeys.has(sig)) continue;
          thread.seenMessageKeys.add(sig);
          if (observedAt && (!thread.latestAt || observedAt > thread.latestAt)) thread.latestAt = observedAt;
          thread.messages.push({
            messageKey: sig,
            index: thread.messages.length,
            direction: r.direction,
            text: r.text,
            timeText: r.timeText,
            capturedAt: observedAt,
            source: 'ledger.json:mega_sidebar',
          });
        }
        continue;
      }

      const parsedRow = parseSidebarRow(conv.preview || `${conv.timeText || ''} ${conv.title || ''}`, observedAt);
      if (!parsedRow) continue;
      const titleKey = cleanBossMessageText(conv.title || parsedRow.conversationTitle);
      const thread = ensureThread(titleKey, titleKey, 'ledger.json:conversation');
      if (!thread || thread.hasFullHistory) continue;
      const sig = `sb:${parsedRow.direction}:${parsedRow.text}`;
      if (thread.seenMessageKeys.has(sig)) continue;
      thread.seenMessageKeys.add(sig);
      if (observedAt && (!thread.latestAt || observedAt > thread.latestAt)) thread.latestAt = observedAt;
      thread.messages.push({
        messageKey: sig,
        index: thread.messages.length,
        direction: parsedRow.direction,
        text: parsedRow.text,
        timeText: parsedRow.timeText,
        capturedAt: observedAt,
        source: 'ledger.json:conversation',
      });
    }

    // Also inspect individual non-mega ledger.messages entries if present
    const ledgerMsgs = ledger.messages && typeof ledger.messages === 'object'
      ? Object.values(ledger.messages)
      : [];
    for (const m of ledgerMsgs) {
      if (!m || typeof m !== 'object') continue;
      const cid = String(m.conversationId ?? '');
      if (!cid || cid.length > 160 || cid.startsWith('.chat-user:0:全部')) continue;
      const thread = ensureThread(cid, cid, 'ledger.json:messages');
      if (!thread || thread.hasFullHistory) continue;
      const text = cleanBossMessageText(m.text);
      if (!text) continue;
      const sig = `lm:${m.id || ''}:${m.direction || ''}:${text}`;
      if (thread.seenMessageKeys.has(sig)) continue;
      thread.seenMessageKeys.add(sig);
      const ts = m.updatedAt || m.seenAt || null;
      if (ts && (!thread.latestAt || ts > thread.latestAt)) thread.latestAt = ts;
      thread.messages.push({
        messageKey: sig,
        index: thread.messages.length,
        direction: m.direction || 'unknown',
        text,
        timeText: m.timeText || '',
        capturedAt: ts,
        source: 'ledger.json:messages',
      });
    }
  }

  // 3. Classify every parsed thread
  const counts = {
    totalThreadsScanned: threadsMap.size,
    warm_pricing_or_b2b: 0,
    warm_resume_or_email: 0,
    warm_engaged: 0,
    rejected: 0,
    cold_or_no_reply: 0,
  };

  const warmLeads = [];
  const excludedThreads = [];

  for (const thread of threadsMap.values()) {
    const evalResult = classifyBossThread(thread);
    counts[evalResult.classification] = (counts[evalResult.classification] || 0) + 1;

    const titleMeta = parseBossConversationTitle(thread.conversationTitle);
    const incomingPreview = thread.messages
      .filter((m) => m.direction === 'incoming' && !isSystemNoiseMessage(m.text))
      .map((m) => stripBossUiBoilerplate(m.text))
      .filter(Boolean)
      .slice(-2)
      .join(' | ');
    const lastMessageSnippet =
      incomingPreview ||
      thread.messages
        .map((m) => stripBossUiBoilerplate(m.text))
        .filter(Boolean)
        .slice(-1)[0] ||
      '';

    const record = {
      sourceChannel: 'boss_zhipin',
      conversationKey: thread.conversationKey,
      conversationTitle: thread.conversationTitle,
      recruiterName: titleMeta.recruiterName,
      company: titleMeta.companyHint,
      recruiterTitle: titleMeta.recruiterTitleHint,
      isExecutive: titleMeta.isExecutive,
      sources: [...thread.sources],
      latestAt: thread.latestAt,
      messageCount: thread.messages.length,
      classification: evalResult.classification,
      priority: evalResult.priority,
      leadTrack: evalResult.leadTrack,
      reason: evalResult.reason,
      incomingSubstantiveCount: evalResult.incomingSubstantiveCount,
      outgoingSubstantiveCount: evalResult.outgoingSubstantiveCount,
      wechatShared: evalResult.wechatShared,
      wechatHandles: evalResult.wechatHandles,
      extractedEmails: evalResult.extractedEmails,
      resumeExchanged: evalResult.resumeExchanged,
      lastMessageSnippet: lastMessageSnippet.slice(0, 320),
    };

    if (evalResult.isWarmLead) {
      warmLeads.push(record);
    } else {
      excludedThreads.push({
        conversationTitle: record.conversationTitle,
        classification: record.classification,
        reason: record.reason,
      });
    }
  }

  // Sort warm leads: warm_pricing_or_b2b -> warm_resume_or_email -> warm_engaged, then executive, then recency
  const rankMap = { warm_pricing_or_b2b: 0, warm_resume_or_email: 1, warm_engaged: 2 };
  warmLeads.sort((a, b) => {
    const rDiff = (rankMap[a.classification] ?? 9) - (rankMap[b.classification] ?? 9);
    if (rDiff !== 0) return rDiff;
    if (a.isExecutive !== b.isExecutive) return a.isExecutive ? -1 : 1;
    if (a.latestAt && b.latestAt && a.latestAt !== b.latestAt) return b.latestAt.localeCompare(a.latestAt);
    return a.conversationTitle.localeCompare(b.conversationTitle);
  });

  // 4. Supplementary high-ICP AI hiring companies from gate-decisions
  const icpSummary = includeIcpCompanies
    ? aggregateBossIcpCompanies({ bossDataDir, maxCompanies: maxIcpCompanies, warnings })
    : { totalDecisionsScanned: 0, allowedDecisions: 0, uniqueCompaniesFound: 0, companies: [] };

  return {
    channel: 'boss_zhipin',
    readOnly: true,
    bossDataDir,
    siteHealth,
    counts,
    warmLeads,
    excludedThreads,
    icpCompanies: icpSummary.companies,
    icpMeta: {
      enabled: includeIcpCompanies,
      totalDecisionsScanned: icpSummary.totalDecisionsScanned,
      allowedDecisions: icpSummary.allowedDecisions,
      uniqueCompaniesFound: icpSummary.uniqueCompaniesFound ?? icpSummary.companies.length,
    },
    warnings,
  };
}
