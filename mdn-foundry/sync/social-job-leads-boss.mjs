/**
 * Channel A: Boss Zhipin 100% READ-ONLY Local Warm-Reply & High-ICP Collector (v2).
 *
 * STRICT COMPLIANCE INVARIANT:
 *   - Reads ONLY local JSON/NDJSON/JSONL artifacts under `--boss-data-dir`
 *     (default: ~/Library/Application Support/boss-auto-zhipin/data):
 *       1. chat-snapshot-latest.json
 *       2. chat-threads.ndjson
 *       3. ledger.json
 *       4. gate-decisions.jsonl + gate-decisions.jsonl.objects/
 *   - ZERO network / HTTP requests to zhipin.com (never imports fetch/http).
 *   - ZERO writes or mutations to Boss Zhipin runtime files.
 *   - Strictly enforces `--window-days` (default 14 days) using accurate parsed message timestamps.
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
export const DEFAULT_WINDOW_DAYS = 14;

const CST_OFFSET_MS = 8 * 3600_000;

const BOSS_SYSTEM_NOISE_RE =
  /你与该职位竞争者PK情况|超过竞争者.*查看详细分析|附件简历请求已发送|点击预览附件简历/u;

const BOSS_UI_BUTTON_TAILS_RE =
  /(?:暂不考虑\s*可以接受|可以接受\s*暂不考虑|拒绝\s*同意|同意\s*拒绝|点击查看附件|复制微信号)/gu;

const DEFAULT_OUTBOUND_GREETING_RE =
  /^(?:\d{2}-\d{2}\s+\d{2}:\d{2}\s+)?(?:已读|送达)?\s*(?:你好，看过您的职位，觉得比较适合自己，希望有机会能和你相互进一步了解。谢谢|你好，我认真看过岗位描述，对这个方向有兴趣，方便继续沟通吗？)$/u;

const REJECTION_PATTERNS = [
  /不好意思/u,
  /不太合适/u,
  /暂不匹配/u,
  /暂不完全匹配/u,
  /并不完全匹配/u,
  /不够匹配/u,
  /不是很匹配/u,
  /不完全匹配/u,
  /暂时不适合/u,
  /暂不适合/u,
  /已招满/u,
  /暂不考虑/u,
  /暂停招聘/u,
  /岗位已关闭/u,
  /(?:寻找|需要)其他(?:背景|资质)的候选人/u,
  /祝您在BOSS直聘找到/u,
  /祝您早日找到/u,
  /很遗憾.*(?:匹配|合适|简历|职位|岗位|推进)/u,
];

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

const WARM_RESUME_OR_EMAIL_PATTERNS = [
  /附件简历/u,
  /发(?:我|一下|一份)?简历/u,
  /要一份.*简历/u,
  /看(?:一下|看).*简历/u,
  /收到您的简历/u,
  /履历/u,
  /邮箱/u,
  /项目经历/u,
  /作品集/u,
  /\b(?:portfolio|resume|cv)\b/i,
  /对方已同意，您的附件简历已发送/u,
  /您的附件简历.*已发送给Boss/u,
];

const WECHAT_EXCHANGE_RE =
  /微信号|交换微信|加微信|添加微信|微信上详聊|复制微信号|\bvx\b|\bwechat\b/iu;

const EXECUTIVE_TITLE_RE =
  /(?:CEO|CTO|COO|CIO|VP|SVP|GM|创始人|联合创始人|合伙人|副总裁|副总经理|总经理|技术总监|研发总监|产品总监|招聘总监|人事总监|人力资源总监|总监|负责人|HR\s*Director|Partner|Founder)/i;

const AI_ROLE_RE =
  /AI|Agent|智能体|大模型|LLM|RAG|MCP|Coze|Dify|AIGC|算法|工作流|自动化|架构师|FDE|Forward\s*Deployed|Harness|转型|效能/i;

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
  text = text.replace(/^(?:\d{4}[-/])?(?:\d{2}-\d{2}\s+|昨天\s+|前天\s+)?\d{2}:\d{2}\s+/, '');
  text = text.replace(BOSS_UI_BUTTON_TAILS_RE, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

function isSystemNoiseMessage(text) {
  const cleaned = cleanBossMessageText(text);
  if (!cleaned) return true;
  return BOSS_SYSTEM_NOISE_RE.test(cleaned);
}

function toCstParts(dateMs) {
  const d = new Date(dateMs + CST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

function fromCstParts(year, month, day, hour = 12, minute = 0) {
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, 0) - CST_OFFSET_MS;
  const check = new Date(utcMs + CST_OFFSET_MS);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) {
    return null;
  }
  return new Date(utcMs).toISOString();
}

/**
 * Accurately parse Boss Zhipin message/conversation timestamps in Asia/Shanghai (+08:00):
 * supports ISO-8601, YYYY-MM-DD, MM月DD日, MM-DD HH:mm, 昨天/前天/今天, 刚刚, N分钟前/N小时前/N天前, HH:mm.
 * Anchors year & relative dates properly against `anchorIso` (the snapshot/capture timestamp) or `referenceDate`.
 */
export function parseBossTimestamp(rawTimeText, anchorIso = null, referenceDate = new Date()) {
  const refDate = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const anchorMs = anchorIso && Number.isFinite(Date.parse(anchorIso)) ? Date.parse(anchorIso) : refDate.getTime();
  const anchorParts = toCstParts(anchorMs);
  const text = cleanBossMessageText(rawTimeText);

  if (!text) {
    return anchorIso && Number.isFinite(Date.parse(anchorIso)) ? new Date(anchorMs).toISOString() : null;
  }

  // 1. Direct ISO-8601
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) {
    const ms = Date.parse(text);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }

  // 2. YYYY-MM-DD [HH:mm] or YYYY年MM月DD日
  const fullDate = text.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2}))?/);
  if (fullDate) {
    return fromCstParts(
      Number(fullDate[1]),
      Number(fullDate[2]),
      Number(fullDate[3]),
      fullDate[4] ? Number(fullDate[4]) : 12,
      fullDate[5] ? Number(fullDate[5]) : 0,
    );
  }

  // 3. MM月DD日 [HH:mm]
  const cnMonthDay = text.match(/^(\d{1,2})月(\d{1,2})日(?:\s+(\d{1,2}):(\d{2}))?/);
  if (cnMonthDay) {
    const month = Number(cnMonthDay[1]);
    const day = Number(cnMonthDay[2]);
    const hour = cnMonthDay[3] ? Number(cnMonthDay[3]) : 12;
    const minute = cnMonthDay[4] ? Number(cnMonthDay[4]) : 0;
    let iso = fromCstParts(anchorParts.year, month, day, hour, minute);
    // Roll back 1 year if resolved date is >2 days ahead of anchorDate (year-boundary wrap e.g. Dec seen in Jan)
    if (iso && Date.parse(iso) > anchorMs + 2 * 86_400_000) {
      iso = fromCstParts(anchorParts.year - 1, month, day, hour, minute);
    }
    return iso;
  }

  // 4. MM-DD [HH:mm]
  const dashMonthDay = text.match(/^(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (dashMonthDay) {
    const month = Number(dashMonthDay[1]);
    const day = Number(dashMonthDay[2]);
    const hour = dashMonthDay[3] ? Number(dashMonthDay[3]) : 12;
    const minute = dashMonthDay[4] ? Number(dashMonthDay[4]) : 0;
    let iso = fromCstParts(anchorParts.year, month, day, hour, minute);
    if (iso && Date.parse(iso) > anchorMs + 2 * 86_400_000) {
      iso = fromCstParts(anchorParts.year - 1, month, day, hour, minute);
    }
    return iso;
  }

  // 5. Relative Chinese tokens anchored to `anchorMs`
  if (/^刚刚/.test(text)) return new Date(anchorMs).toISOString();

  const minsAgo = text.match(/^(\d+)\s*分钟前/);
  if (minsAgo) return new Date(anchorMs - Number(minsAgo[1]) * 60_000).toISOString();

  const hoursAgo = text.match(/^(\d+)\s*小时前/);
  if (hoursAgo) return new Date(anchorMs - Number(hoursAgo[1]) * 3600_000).toISOString();

  const daysAgo = text.match(/^(\d+)\s*天前/);
  if (daysAgo) return new Date(anchorMs - Number(daysAgo[1]) * 86_400_000).toISOString();

  const relDay = text.match(/^(今天|昨天|前天)(?:\s+(\d{1,2}):(\d{2}))?/);
  if (relDay) {
    const deltaDays = relDay[1] === '昨天' ? 1 : relDay[1] === '前天' ? 2 : 0;
    const baseParts = toCstParts(anchorMs - deltaDays * 86_400_000);
    const hour = relDay[2] ? Number(relDay[2]) : 12;
    const minute = relDay[3] ? Number(relDay[3]) : 0;
    return fromCstParts(baseParts.year, baseParts.month, baseParts.day, hour, minute);
  }

  // 6. HH:mm on anchor day
  const hhmm = text.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (hhmm) {
    const iso = fromCstParts(anchorParts.year, anchorParts.month, anchorParts.day, Number(hhmm[1]), Number(hhmm[2]));
    if (iso && Date.parse(iso) > anchorMs + 6 * 3600_000) {
      const prev = toCstParts(anchorMs - 86_400_000);
      return fromCstParts(prev.year, prev.month, prev.day, Number(hhmm[1]), Number(hhmm[2]));
    }
    return iso;
  }

  return anchorIso && Number.isFinite(Date.parse(anchorIso)) ? new Date(anchorMs).toISOString() : null;
}

function extractLeadingTimeToken(text) {
  const s = cleanBossMessageText(text);
  const m = s.match(
    /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:\s+\d{1,2}:\d{2})?|\d{1,2}月\d{1,2}日(?:\s+\d{1,2}:\d{2})?|\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2})?|(?:今天|昨天|前天)(?:\s+\d{1,2}:\d{2})?|刚刚|\d+\s*(?:分钟|小时|天)前|(?:[01]\d|2[0-3]):[0-5]\d)(?:\s+|$)/,
  );
  return m ? m[1] : '';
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
 * e.g. "王明珠观缪AD", "陈先生潜链科技CEO", "杨晨上海有色网招聘者", "CHENXUN上海卓陟网络科技CEO".
 */
export function parseBossConversationTitle(title) {
  const clean = cleanBossMessageText(title);
  if (!clean) return { rawTitle: '', recruiterName: '', companyHint: '', recruiterTitleHint: '', isExecutive: false };

  const roleSuffixRe =
    /(创始人&CEO|联合创始人|创始人助理|创始人|合伙人|技术合伙人|副总裁\/副总经理\/VP|副总裁|副总经理|总经理|技术总监|研发总监|招聘总监|人事总监|人力资源总监|人才战略中心高级总监|高级总监|业务负责人|项目负责人|技术负责人|负责人|Senior\s*Recruiter|HR\s*Director|HR\s*Manager|HR\s*Recruiter|Resource\s*Coordinator|Recruiter|HRBP专员|HRBP|Hrbp|资深招聘专员|资深招聘|招聘专家|招聘经理|招聘主管|招聘专员|人事行政经理|人力资源部招聘专员|人力资源主管|人力资源HR|招聘HR|招聘者|人事|Hr|HR|CEO|CTO|COO|VP|GM|AD|总监|经理|主管|专员)$/i;
  let recruiterTitleHint = '';
  let remainder = clean;
  const roleMatch = clean.match(roleSuffixRe);
  if (roleMatch) {
    recruiterTitleHint = roleMatch[1].trim();
    remainder = clean.slice(0, clean.length - roleMatch[0].length).trim();
  }

  let recruiterName = '';
  let companyHint = remainder;
  const honorificMatch = remainder.match(/^([\u4e00-\u9fa5]{1,2}(?:先生|女士))(.*)$/u);
  const latinPrefixMatch = remainder.match(/^([A-Za-z]{3,20})([\u4e00-\u9fa5].{1,})$/u);
  const twoCharCityMatch = remainder.match(
    /^([\u4e00-\u9fa5]{2})((?:上海|北京|深圳|杭州|广州|成都|苏州|南京|武汉|重庆|海南|安徽|浙江|江苏|广东|福建|天津|西安|厦门|合肥|青岛|大连|香港|中国).{1,})$/u,
  );
  if (honorificMatch) {
    recruiterName = honorificMatch[1];
    companyHint = honorificMatch[2].trim();
  } else if (latinPrefixMatch) {
    recruiterName = latinPrefixMatch[1];
    companyHint = latinPrefixMatch[2].trim();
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
    recruiterName: recruiterName || null,
    companyHint: companyHint || clean,
    recruiterTitleHint: recruiterTitleHint || null,
    isExecutive: EXECUTIVE_TITLE_RE.test(`${recruiterTitleHint} ${clean}`),
  };
}

export function parseSidebarRow(rawRow, anchorIso = null, referenceDate = new Date()) {
  let row = cleanBossMessageText(rawRow);
  if (!row) return null;

  let timeText = '';
  const timeMatch = row.match(/^(昨天|前天|今天|刚刚|\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2}|(?:[01]\d|2[0-3]):[0-5]\d)\s+(.*)$/);
  if (timeMatch) {
    timeText = timeMatch[1];
    row = timeMatch[2].trim();
  }
  if (!row) return null;

  const parsedTs = parseBossTimestamp(timeText, anchorIso, referenceDate);

  const bracketMatch = row.match(/^(.+?)\s+(\[(?:已读|送达|草稿|hi|祈祷|动画表情|语音|图片|简历)\]\s*.*)$/i);
  if (bracketMatch) {
    const title = bracketMatch[1].trim();
    const messageRaw = bracketMatch[2].trim();
    if (/^\[草稿\]/.test(messageRaw)) return null;
    const isOutgoing = /^\[(?:已读|送达)\]/.test(messageRaw);
    const text = messageRaw.replace(/^\[(?:已读|送达|hi|祈祷)\]\s*/i, '').trim();
    return {
      conversationKey: title,
      conversationTitle: title,
      timeText,
      direction: isOutgoing ? 'outgoing' : 'incoming',
      text,
      rawText: messageRaw,
      capturedAt: parsedTs,
      source: 'ledger_sidebar',
    };
  }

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
    capturedAt: parsedTs,
    source: 'ledger_sidebar',
  };
}

export function parseMegaSidebarPreview(previewText, anchorIso = null, referenceDate = new Date()) {
  let text = cleanBossMessageText(previewText);
  if (!text) return [];
  text = text
    .replace(/^全部\s+未读\s+新招呼\s+仅沟通\s+更多\s+/, '')
    .replace(/\s+滚动加载更多$/, '')
    .trim();
  if (!text) return [];

  const chunks = text
    .split(/(?=(?:昨天|前天|今天|\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2}|(?:[01]\d|2[0-3]):[0-5]\d)\s+)/)
    .map((c) => c.trim())
    .filter(Boolean);

  const rows = [];
  for (const chunk of chunks) {
    const parsed = parseSidebarRow(chunk, anchorIso, referenceDate);
    if (parsed && parsed.conversationTitle && parsed.conversationTitle !== '全部') {
      rows.push(parsed);
    }
  }
  return rows;
}

/**
 * Classify a Boss Zhipin thread according to Sonic's exact warm-lead rules.
 */
export function classifyBossThread(thread) {
  if (thread?.explicitRejected) {
    return {
      classification: 'rejected',
      isWarmLead: false,
      priority: 'excluded',
      leadType: 'excluded',
      reason: 'Marked rejected in chat-snapshot-latest.json',
      incomingSubstantiveCount: 0,
      outgoingSubstantiveCount: 0,
      wechatShared: false,
      wechatHandles: [],
      extractedEmails: [],
      resumeExchanged: false,
    };
  }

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
        leadType: 'excluded',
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
      leadType: 'company_b2b',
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
      leadType: 'personal_ai_role',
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

  // 4. Warm engaged
  const substantiveIncoming = incomingMsgs.filter((m) => m.cleanedText.length >= 2);
  if (substantiveIncoming.length >= 1 || wechatShared) {
    return {
      classification: 'warm_engaged',
      isWarmLead: true,
      priority: 'warm',
      leadType: /工作室|外包|顾问|咨询合作|项目制|接单|企业AI转型/u.test(incomingJoined) ? 'company_b2b' : 'personal_ai_role',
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
      leadType: /咨询|合作|客户|方案|交付/u.test(outgoingJoined) ? 'company_b2b' : 'personal_ai_role',
      reason: 'Active custom conversation beyond auto-greeting detected in Boss chat snapshot',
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
    leadType: 'none',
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

function normCompanyLookupKey(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/(?:信息技术|科技发展|网络科技|智能科技|人工智能|科技|信息|集团|股份|控股)?有限公司$/gu, '')
    .replace(/[\s·\-_()（）【】[\]…\.]+/g, '')
    .trim();
}

/**
 * Aggregate high-ICP AI hiring companies from gate-decisions.jsonl + objects, strictly filtered by `--window-days`.
 */
export function aggregateBossIcpCompanies({
  bossDataDir = DEFAULT_BOSS_DATA_DIR,
  maxCompanies = 20,
  windowDays = DEFAULT_WINDOW_DAYS,
  referenceDate = new Date(),
  warnings = [],
} = {}) {
  const refDate = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const cutoffMs = refDate.getTime() - Math.max(1, Number(windowDays) || DEFAULT_WINDOW_DAYS) * 86_400_000;

  const decisionsPath = join(bossDataDir, 'gate-decisions.jsonl');
  const objectsDir = join(bossDataDir, 'gate-decisions.jsonl.objects');
  const decisions = readNdjsonSafe(decisionsPath, warnings);
  if (decisions.length === 0) {
    return {
      totalDecisionsScanned: 0,
      allowedDecisions: 0,
      staleDecisionsExcluded: 0,
      uniqueCompaniesFound: 0,
      newestDecidedAt: null,
      companies: [],
    };
  }

  const hasObjectStore = existsSync(objectsDir);
  if (!hasObjectStore) {
    warnings.push(`Missing gate-decisions object store: ${objectsDir}`);
  }

  const byCompany = new Map();
  let allowedCount = 0;
  let staleDecisionsExcluded = 0;
  let newestDecidedAt = null;

  for (const dec of decisions) {
    if (!dec || typeof dec !== 'object') continue;
    if (dec.decidedAt && (!newestDecidedAt || dec.decidedAt > newestDecidedAt)) {
      newestDecidedAt = dec.decidedAt;
    }
    if (dec.allow !== true) continue;
    allowedCount += 1;

    const decMs = dec.decidedAt ? Date.parse(dec.decidedAt) : NaN;
    if (Number.isFinite(decMs) && decMs < cutoffMs) {
      staleDecisionsExcluded += 1;
      continue;
    }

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

    const primaryRole = rolesArr[0] || 'AI / Agent 招聘岗位';
    const primaryLocation = [...agg.locations][0] || null;
    const primarySalary = [...agg.salaryTexts][0] || null;
    const primaryUrl = [...agg.sampleJobUrls][0] || null;

    ranked.push({
      // First-class structured fields
      sourceTimestamp: agg.latestDecidedAt,
      sourceChannel: 'boss_zhipin',
      sourceUrl: primaryUrl,
      companyName: agg.company,
      contactName: null,
      contactTitle: recruiterTitlesArr[0] || null,
      contactEmail: null,
      contactWechat: null,
      positionTitle: rolesArr.slice(0, 3).join(' / ') || primaryRole,
      leadType: 'company_b2b',
      intentSignal: 'high_icp_company',
      location: primaryLocation,
      salaryOrBudget: primarySalary,
      summary: `${agg.company} 近期热招 ${rolesArr.slice(0, 2).join('、')}${primarySalary ? `（${primarySalary}）` : ''}${painPointsArr.length ? `，JD痛点：${painPointsArr.slice(0, 2).join(' / ')}` : ''}`,
      confidence: Number((icpScore / 100).toFixed(2)),
      // Rich ICP metadata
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
    staleDecisionsExcluded,
    uniqueCompaniesFound: ranked.length,
    newestDecidedAt,
    companies: ranked.slice(0, maxCompanies),
  };
}

/**
 * Main Channel A collector entrypoint (100% local read-only, strict `--window-days` recency).
 */
export async function collectBossLeads({
  bossDataDir = DEFAULT_BOSS_DATA_DIR,
  includeIcpCompanies = true,
  maxIcpCompanies = 20,
  windowDays = DEFAULT_WINDOW_DAYS,
  referenceDate = new Date(),
} = {}) {
  const refDate = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const effectiveWindowDays = Math.max(1, Number(windowDays) || DEFAULT_WINDOW_DAYS);
  const cutoffMs = refDate.getTime() - effectiveWindowDays * 86_400_000;

  const warnings = [];
  const threadsMap = new Map();
  const freshnessCandidates = [];
  let chatSnapshotGeneratedAt = null;

  function recordFreshness(iso) {
    if (iso && Number.isFinite(Date.parse(iso))) freshnessCandidates.push(new Date(iso).toISOString());
  }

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
        explicitRejected: false,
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

  function updateLatestAt(thread, iso) {
    if (!iso || !Number.isFinite(Date.parse(iso))) return;
    const normalized = new Date(iso).toISOString();
    if (!thread.latestAt || normalized > thread.latestAt) {
      thread.latestAt = normalized;
    }
  }

  // 1. Read chat-threads.ndjson (richest full message history with per-message timestamps)
  const chatThreadsPath = join(bossDataDir, 'chat-threads.ndjson');
  const chatRows = readNdjsonSafe(chatThreadsPath, warnings);
  for (const row of chatRows) {
    const key = row.conversation_key || row.conversation_title || row.conversation_id;
    const thread = ensureThread(key, row.conversation_title || key, 'chat-threads.ndjson');
    if (!thread) continue;
    const msgKey = String(row.message_key || `${row.index ?? ''}:${row.direction ?? ''}:${row.text ?? ''}`);
    if (thread.seenMessageKeys.has(msgKey)) continue;
    thread.seenMessageKeys.add(msgKey);

    const capturedIso = row.captured_at && Number.isFinite(Date.parse(row.captured_at)) ? row.captured_at : null;
    recordFreshness(capturedIso);
    const timeToken = cleanBossMessageText(row.time_text) || extractLeadingTimeToken(row.text);
    const msgIso = timeToken
      ? parseBossTimestamp(timeToken, capturedIso, refDate)
      : capturedIso;
    // Never let a message timestamp exceed its capture timestamp
    const boundedIso =
      msgIso && capturedIso && Date.parse(msgIso) > Date.parse(capturedIso) ? capturedIso : msgIso || capturedIso;
    updateLatestAt(thread, boundedIso);

    thread.messages.push({
      messageKey: msgKey,
      index: Number.isFinite(Number(row.index)) ? Number(row.index) : thread.messages.length,
      direction: row.direction || 'unknown',
      text: cleanBossMessageText(row.text),
      timeText: timeToken,
      capturedAt: boundedIso,
      source: 'chat-threads.ndjson',
    });
  }

  for (const thread of threadsMap.values()) {
    thread.messages.sort((a, b) => {
      if (a.capturedAt && b.capturedAt && a.capturedAt !== b.capturedAt) {
        return a.capturedAt.localeCompare(b.capturedAt);
      }
      return (a.index ?? 0) - (b.index ?? 0);
    });
  }

  // 2. Read chat-snapshot-latest.json (newer Dec 2026 conversations with observedAt & timeText!)
  const chatSnapshotPath = join(bossDataDir, 'chat-snapshot-latest.json');
  const chatSnapshot = readJsonSafe(chatSnapshotPath, warnings);
  if (chatSnapshot && typeof chatSnapshot === 'object') {
    chatSnapshotGeneratedAt = chatSnapshot.generatedAt || null;
    recordFreshness(chatSnapshotGeneratedAt);

    const buckets = chatSnapshot.buckets && typeof chatSnapshot.buckets === 'object' ? chatSnapshot.buckets : {};
    const seenSnapshotTitles = new Set();
    const bucketOrder = ['replied', 'inbound', 'offsite_email', 'no_reply', 'rejected', 'unknown', 'needs_followup'];

    for (const bucketName of bucketOrder) {
      const items = Array.isArray(buckets[bucketName]) ? buckets[bucketName] : [];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const titleKey = cleanBossMessageText(item.title || '');
        if (!titleKey || seenSnapshotTitles.has(titleKey)) continue;
        seenSnapshotTitles.add(titleKey);

        const anchorIso = item.observedAt || chatSnapshotGeneratedAt;
        const itemIso =
          item.timeText
            ? parseBossTimestamp(item.timeText, chatSnapshotGeneratedAt || item.observedAt, refDate)
            : anchorIso;
        recordFreshness(itemIso);

        const thread = ensureThread(titleKey, titleKey, 'chat-snapshot-latest.json');
        if (!thread) continue;
        if (bucketName === 'rejected' || item.status === 'rejected') {
          thread.explicitRejected = true;
        }
        updateLatestAt(thread, itemIso);

        const parsedRow = parseSidebarRow(
          item.preview || `${item.timeText || ''} ${titleKey}`,
          chatSnapshotGeneratedAt || item.observedAt,
          refDate,
        );
        if (parsedRow && !thread.hasFullHistory) {
          const sig = `snap:${parsedRow.direction}:${parsedRow.text}`;
          if (!thread.seenMessageKeys.has(sig)) {
            thread.seenMessageKeys.add(sig);
            thread.messages.push({
              messageKey: sig,
              index: thread.messages.length,
              direction: parsedRow.direction,
              text: parsedRow.text,
              timeText: item.timeText || parsedRow.timeText,
              capturedAt: itemIso || parsedRow.capturedAt,
              source: 'chat-snapshot-latest.json',
            });
          }
        }
      }
    }
  }

  // 3. Read ledger.json (siteHealth + job lookup by company + conversations anchored to OWN conv.updatedAt!)
  let siteHealth = null;
  const jobByCompany = new Map();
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
      recordFreshness(siteHealth.updatedAt || siteHealth.restrictedAt);
    }

    // Index recent jobs/applications by normalized company name so warm threads get positionTitle/salary/location/url!
    for (const app of Object.values(ledger.applications || {})) {
      if (!app || typeof app !== 'object' || !app.company) continue;
      const ck = normCompanyLookupKey(app.company);
      if (!ck) continue;
      const prev = jobByCompany.get(ck);
      const ts = app.appliedAt || app.updatedAt || '';
      if (!prev || ts > (prev.updatedAt || '')) {
        jobByCompany.set(ck, {
          title: app.title || null,
          url: app.url || null,
          salary: null,
          location: null,
          updatedAt: ts,
        });
      }
    }
    for (const job of Object.values(ledger.jobs || {})) {
      if (!job || typeof job !== 'object' || !job.company) continue;
      const ck = normCompanyLookupKey(job.company);
      if (!ck) continue;
      const prev = jobByCompany.get(ck);
      const ts = job.updatedAt || '';
      if (!prev || ts >= (prev.updatedAt || '')) {
        jobByCompany.set(ck, {
          title: job.title || prev?.title || null,
          url: job.url || prev?.url || null,
          salary: job.salary || prev?.salary || null,
          location: job.location || prev?.location || null,
          updatedAt: ts || prev?.updatedAt || '',
        });
      }
    }

    const conversations = ledger.conversations && typeof ledger.conversations === 'object'
      ? Object.values(ledger.conversations)
      : [];

    for (const conv of conversations) {
      if (!conv || typeof conv !== 'object') continue;
      // CRITICAL: Anchor each ledger conversation strictly to its OWN conv.updatedAt, NEVER ledger.updatedAt!
      const convAnchorIso = conv.updatedAt || null;

      if (conv.title === '全部' || String(conv.id ?? '').startsWith('.chat-user:0:全部')) {
        const parsedRows = parseMegaSidebarPreview(conv.preview || '', convAnchorIso, refDate);
        for (const r of parsedRows) {
          const thread = ensureThread(r.conversationKey, r.conversationTitle, 'ledger.json:mega_sidebar');
          if (!thread || thread.hasFullHistory || thread.sources.has('chat-snapshot-latest.json')) continue;
          const sig = `sb:${r.direction}:${r.text}`;
          if (thread.seenMessageKeys.has(sig)) continue;
          thread.seenMessageKeys.add(sig);
          updateLatestAt(thread, r.capturedAt || convAnchorIso);
          thread.messages.push({
            messageKey: sig,
            index: thread.messages.length,
            direction: r.direction,
            text: r.text,
            timeText: r.timeText,
            capturedAt: r.capturedAt || convAnchorIso,
            source: 'ledger.json:mega_sidebar',
          });
        }
        continue;
      }

      const parsedRow = parseSidebarRow(
        conv.preview || `${conv.timeText || ''} ${conv.title || ''}`,
        convAnchorIso,
        refDate,
      );
      if (!parsedRow) continue;
      const titleKey = cleanBossMessageText(conv.title || parsedRow.conversationTitle);
      const thread = ensureThread(titleKey, titleKey, 'ledger.json:conversation');
      if (!thread || thread.hasFullHistory || thread.sources.has('chat-snapshot-latest.json')) continue;
      const sig = `sb:${parsedRow.direction}:${parsedRow.text}`;
      if (thread.seenMessageKeys.has(sig)) continue;
      thread.seenMessageKeys.add(sig);
      updateLatestAt(thread, parsedRow.capturedAt || convAnchorIso);
      thread.messages.push({
        messageKey: sig,
        index: thread.messages.length,
        direction: parsedRow.direction,
        text: parsedRow.text,
        timeText: parsedRow.timeText,
        capturedAt: parsedRow.capturedAt || convAnchorIso,
        source: 'ledger.json:conversation',
      });
    }
  }

  // 4. Classify threads & enforce STRICT `--window-days` recency filter
  const counts = {
    totalThreadsScanned: threadsMap.size,
    warm_pricing_or_b2b: 0,
    warm_resume_or_email: 0,
    warm_engaged: 0,
    rejected: 0,
    cold_or_no_reply: 0,
    excludedStaleWarm: 0,
  };

  const warmLeads = [];
  const excludedThreads = [];
  const staleExcludedThreads = [];

  for (const thread of threadsMap.values()) {
    const evalResult = classifyBossThread(thread);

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

    if (!evalResult.isWarmLead) {
      counts[evalResult.classification] = (counts[evalResult.classification] || 0) + 1;
      excludedThreads.push({
        conversationTitle: thread.conversationTitle,
        sourceTimestamp: thread.latestAt,
        classification: evalResult.classification,
        reason: evalResult.reason,
      });
      continue;
    }

    // Strict recency gate: exclude warm threads older than `windowDays` (or missing timestamp)
    const tsMs = thread.latestAt ? Date.parse(thread.latestAt) : NaN;
    if (!Number.isFinite(tsMs) || tsMs < cutoffMs) {
      counts.excludedStaleWarm += 1;
      staleExcludedThreads.push({
        conversationTitle: thread.conversationTitle,
        companyName: titleMeta.companyHint,
        sourceTimestamp: thread.latestAt,
        classification: evalResult.classification,
        reason: Number.isFinite(tsMs) ? `older_than_${effectiveWindowDays}d` : 'missing_timestamp',
      });
      continue;
    }

    counts[evalResult.classification] = (counts[evalResult.classification] || 0) + 1;
    const jobHint = jobByCompany.get(normCompanyLookupKey(titleMeta.companyHint)) || null;

    warmLeads.push({
      // First-class top-level structured fields
      sourceTimestamp: thread.latestAt,
      sourceChannel: 'boss_zhipin',
      sourceUrl: jobHint?.url || null,
      companyName: titleMeta.companyHint || null,
      contactName: titleMeta.recruiterName || null,
      contactTitle: titleMeta.recruiterTitleHint || null,
      contactEmail: evalResult.extractedEmails[0] || null,
      contactWechat: evalResult.wechatHandles[0] || null,
      positionTitle:
        jobHint?.title ||
        (evalResult.classification === 'warm_pricing_or_b2b'
          ? '企业 AI / 合作方案咨询'
          : titleMeta.recruiterTitleHint
            ? `${titleMeta.recruiterTitleHint} 沟通岗位`
            : 'Boss 直聘活跃沟通岗位'),
      leadType: evalResult.leadType,
      intentSignal: evalResult.classification,
      location: jobHint?.location || null,
      salaryOrBudget: jobHint?.salary || null,
      summary: `${titleMeta.companyHint || thread.conversationTitle}（${titleMeta.recruiterName || '联系人'}${titleMeta.recruiterTitleHint ? `/${titleMeta.recruiterTitleHint}` : ''}）：${lastMessageSnippet.slice(0, 160)}`,
      confidence:
        evalResult.classification === 'warm_pricing_or_b2b'
          ? 0.92
          : evalResult.classification === 'warm_resume_or_email'
            ? 0.88
            : 0.8,
      // Additional thread provenance
      conversationKey: thread.conversationKey,
      conversationTitle: thread.conversationTitle,
      isExecutive: titleMeta.isExecutive,
      sources: [...thread.sources],
      messageCount: thread.messages.length,
      classification: evalResult.classification,
      priority: evalResult.priority,
      reason: evalResult.reason,
      incomingSubstantiveCount: evalResult.incomingSubstantiveCount,
      outgoingSubstantiveCount: evalResult.outgoingSubstantiveCount,
      wechatShared: evalResult.wechatShared,
      wechatHandles: evalResult.wechatHandles,
      extractedEmails: evalResult.extractedEmails,
      resumeExchanged: evalResult.resumeExchanged,
      lastMessageSnippet: lastMessageSnippet.slice(0, 320),
    });
  }

  const rankMap = { warm_pricing_or_b2b: 0, warm_resume_or_email: 1, warm_engaged: 2 };
  warmLeads.sort((a, b) => {
    const rDiff = (rankMap[a.classification] ?? 9) - (rankMap[b.classification] ?? 9);
    if (rDiff !== 0) return rDiff;
    if (a.sourceTimestamp && b.sourceTimestamp && a.sourceTimestamp !== b.sourceTimestamp) {
      return b.sourceTimestamp.localeCompare(a.sourceTimestamp);
    }
    if (a.isExecutive !== b.isExecutive) return a.isExecutive ? -1 : 1;
    return a.conversationTitle.localeCompare(b.conversationTitle);
  });

  // 5. Supplementary high-ICP AI hiring companies from gate-decisions (also strictly recency-gated!)
  const icpSummary = includeIcpCompanies
    ? aggregateBossIcpCompanies({
        bossDataDir,
        maxCompanies: maxIcpCompanies,
        windowDays: effectiveWindowDays,
        referenceDate: refDate,
        warnings,
      })
    : {
        totalDecisionsScanned: 0,
        allowedDecisions: 0,
        staleDecisionsExcluded: 0,
        uniqueCompaniesFound: 0,
        newestDecidedAt: null,
        companies: [],
      };
  recordFreshness(icpSummary.newestDecidedAt);

  freshnessCandidates.sort();
  const bossDataFreshnessAt = freshnessCandidates[freshnessCandidates.length - 1] ?? null;

  const includedTs = [
    ...warmLeads.map((l) => l.sourceTimestamp),
    ...icpSummary.companies.map((c) => c.sourceTimestamp),
  ]
    .filter(Boolean)
    .sort();

  let bossPausedWarning = null;
  if (siteHealth?.status === 'restricted') {
    bossPausedWarning = `Boss 直聘当前处于「${siteHealth.reason || 'restricted'}」熔断暂停状态（restrictedAt=${siteHealth.restrictedAt || 'unknown'}，最新聊天快照=${chatSnapshotGeneratedAt || 'none'}）；采集器严格只读本地文件，待人工恢复并采用低频合规配置前不会产生新聊天记录。`;
  } else if (bossDataFreshnessAt && refDate.getTime() - Date.parse(bossDataFreshnessAt) > 48 * 3600_000) {
    bossPausedWarning = `Boss 直聘本地数据已超过 48 小时未更新（最新数据时间=${bossDataFreshnessAt}），请确认本地采集状态。`;
  }

  return {
    channel: 'boss_zhipin',
    readOnly: true,
    bossDataDir,
    windowDays: effectiveWindowDays,
    siteHealth,
    bossDataFreshnessAt,
    chatSnapshotGeneratedAt,
    bossPausedWarning,
    oldestIncludedAt: includedTs[0] ?? null,
    newestIncludedAt: includedTs[includedTs.length - 1] ?? null,
    excludedStaleCount: counts.excludedStaleWarm + (icpSummary.staleDecisionsExcluded || 0),
    counts,
    warmLeads,
    excludedThreads,
    staleExcludedThreads,
    icpCompanies: icpSummary.companies,
    icpMeta: {
      enabled: includeIcpCompanies,
      totalDecisionsScanned: icpSummary.totalDecisionsScanned,
      allowedDecisions: icpSummary.allowedDecisions,
      staleDecisionsExcluded: icpSummary.staleDecisionsExcluded,
      uniqueCompaniesFound: icpSummary.uniqueCompaniesFound,
    },
    warnings,
  };
}
