#!/usr/bin/env node
/**
 * MDNCompany v0.5.0 Feishu Interactive Card 2.0 Approval Bridge
 *
 * Dual-mode operator tool (shares single source of truth with http://127.0.0.1:4780/crm-console):
 *   --push [--dry-run] : Reads pending Scenarios from /api/crm/dashboard and pushes
 *                        Card 2.0 approval cards to Sonic via Feishu bot DM (idempotent per revision).
 *   --listen           : Subscribes to `lark-cli event consume card.action.trigger` over WebSocket,
 *                        verifies operator_id === SELF_FEISHU_USER_ID (fail-closed),
 *                        executes single-step approve-and-send / reject on 127.0.0.1:4780,
 *                        and patches the card to Approved (green) or Rejected (red).
 */
import { makeDecisionBinding, buildDecisionCard, decisionHandler } from './feishu-decision-cards.mjs';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const GATEWAY = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
const SELF_FEISHU_USER_ID = process.env.MDN_SELF_FEISHU_USER_ID || '';
const STATE_PATH = join(HOME, 'state', 'feishu-review-cards.json');

function loadCrmAuthHeaders({ includeReviewer = false } = {}) {
  let opToken = (process.env.MDN_COMPANY_OPERATOR_TOKEN || '').trim();
  let revToken = (process.env.MDN_COMPANY_REVIEWER_TOKEN || '').trim();
  const tokensPath = join(HOME, 'tokens.json');
  if ((!opToken || (includeReviewer && !revToken)) && existsSync(tokensPath)) {
    try {
      const tokensDoc = JSON.parse(readFileSync(tokensPath, 'utf8'));
      if (!opToken && typeof tokensDoc?.tokens?.operator?.token === 'string') {
        opToken = tokensDoc.tokens.operator.token;
      }
      if (includeReviewer && !revToken && typeof tokensDoc?.tokens?.['operator-reviewer']?.token === 'string') {
        revToken = tokensDoc.tokens['operator-reviewer'].token;
      }
    } catch {}
  }
  const headers = {};
  if (opToken) headers.Authorization = `Bearer ${opToken}`;
  if (includeReviewer && revToken) headers['X-Reviewer-Authorization'] = `Bearer ${revToken}`;
  return headers;
}

function loadState() {
  if (!existsSync(STATE_PATH)) return { pushed: {} };
  return JSON.parse(readFileSync(STATE_PATH, 'utf8'));
}
function saveState(st) {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  const temp = `${STATE_PATH}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ ...st, updatedAt: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600 });
  renameSync(temp, STATE_PATH);
}

function internalTestId(review) {
  const item = review.objects?.find(o => o.type === 'WorkItem' && o.id?.startsWith('wi-crm-acceptance-'));
  if (!item) return;
  const p = item.properties;
  if (review.objects.length !== 1 || review.stagedDispatch || review.conflicts || !review.snapshot ||
      p?.sourceSystem !== 'internal_test' || p.sourceId !== review.id || p.status !== 'done') {
    throw new Error('Unsafe internal review');
  }
  return item.id;
}

const PROPOSAL_LABELS = {
  AipCommunicationIntakeConsultation: '消息线索分诊',
  OutreachFollowUpProposal: '客户跟进提案',
  TailoredSalesCollateralProposal: '定制销售物料 / Deck',
  GenerateTailoredPitchDeck: '定制 Pitch Deck',
  PostMeetingFollowThroughProposal: '会后纪要与跟进',
  PostMeetingFollowThrough: '会后纪要与跟进',
  SalesCollateralProposal: '定制销售物料',
};
const CHANNEL_LABELS = {
  feishu_im: '飞书消息',
  wechat: '微信',
  feishu_mail: '飞书邮件',
  gmail: 'Gmail',
  gws_gmail: 'Gmail',
  email: '邮件',
};
const REL_LABELS = {
  internal: '内部协同',
  existing_client: '既有客户',
  prospect: '潜在客户',
  vendor_partner: '合作伙伴',
  investor: '投资机构',
  personal: '个人联系',
  unknown: '未归类',
};
const DISPOSITION_LABELS = {
  archived_noise: '归档为非商机噪音（无需跟进）',
  archive_noise: '归档为非商机噪音（无需跟进）',
  noise: '归档为非商机噪音（无需跟进）',
  action_required: '转为待跟进业务事项',
  follow_up: '转为待跟进业务事项',
  sales_follow_up: '转为销售线索跟进',
  submit_sales_signal: '转为正式商机信号跟进',
  create_opportunity: '建议立项为销售商机',
  opportunity: '建议立项为销售商机',
  escalate_delivery_issue: '升级为客户交付异常',
  keep_decision_pending: '保留待人工核实',
  decision_escalated: '保留待人工核实',
  resolved: '结案并记录内部决策',
  decided: '结案并记录内部决策',
};

export function formatConfidencePct(raw) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const pct = raw > 1 ? raw : raw * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function humanizeDisposition(code) {
  if (!code) return '更新内部账本状态';
  return DISPOSITION_LABELS[code] || String(code);
}

function cleanDisplayText(raw, maxLen = 120) {
  if (!raw) return '';
  let s = String(raw)
    .replace(/<file\b[^>]*\bname=["']([^"']+)["'][^>]*\/?>/gi, '[文件: $1]')
    .replace(/<file\b[^>]*\/?>/gi, '[文件]')
    .replace(/<img\b[^>]*\/?>/gi, '[图片]')
    .replace(/<media\b[^>]*\/?>/gi, '[视频]')
    .replace(/<audio\b[^>]*\/?>/gi, '[语音]')
    .replace(/<folder\b[^>]*\bname=["']([^"']+)["'][^>]*\/?>/gi, '[文件夹: $1]')
    .replace(/<at(?:\s+[^>]*)?>([\s\S]*?)<\/at>/gi, '$1')
    .replace(/<a\s+[^>]*>([\s\S]*?)<\/a>/gi, '$1')
    .replace(/\b(?:outreach|comm-in|dec-intake|colreq|wi|opp)-[a-z0-9_-]{8,}\b/gi, '')
    .replace(/[（(]\s*(?:peer\s*[:：]\s*)?\[(?:wxid|feishu_open_id|feishu_chat_id|邮箱|手机号)已脱敏\]\s*[）)]/gi, '')
    .replace(/[（(]\s*bidirectional\s*[）)]/gi, '')
    .replace(/[,，]\s*chat\s+oc_[A-Za-z0-9_-]+/gi, '')
    .replace(/\b(?:oc|ou|om)_[A-Za-z0-9_-]{8,}\b/g, '')
    .replace(/\bwxid_[A-Za-z0-9_-]+\b/gi, '')
    .replace(/^微信线程\s*/u, '微信跟进 · ')
    .replace(/^(?:飞书单聊|飞书群聊)\s*[·—-]*\s*/u, m => m.trim().replace(/[·—-]+$/, '') + ' · ')
    .replace(/\s{2,}/g, ' ')
    .replace(/·(?:\s*·)+/g, '·')
    .replace(/^[\s·—,-]+|[\s·—,-]+$/g, '')
    .trim();
  if (maxLen > 0 && s.length > maxLen) {
    s = s.slice(0, maxLen - 1).replace(/[,，、;；:：\s]+$/, '') + '…';
  }
  return s;
}

function trimAtSentence(raw, maxLen = 280) {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s || s.length <= maxLen) return s;
  const head = s.slice(0, maxLen);
  const lastBreak = Math.max(head.lastIndexOf('。'), head.lastIndexOf('；'), head.lastIndexOf('\n'), head.lastIndexOf('！'));
  if (lastBreak >= Math.floor(maxLen * 0.55)) {
    return head.slice(0, lastBreak + 1);
  }
  return head.replace(/[,，、;；:：\s]+$/, '') + '…';
}

function humanizeTriageReason(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const m = /rel=([a-z_]+).*?seller=([\d.]+).*?opp=([\d.]+).*?delivery=([\d.]+)/i.exec(s);
  if (m) {
    const relCn = REL_LABELS[m[1]] || m[1];
    const oppPct = Math.round(Number(m[3]) * 100);
    const delPct = Math.round(Number(m[4]) * 100);
    const signals = [];
    if (oppPct >= 40) signals.push(`商机可能 ${oppPct}%`);
    else signals.push(`商机信号偏低（${oppPct}%）`);
    if (delPct >= 30) signals.push(`交付风险 ${delPct}%`);
    return `初判为「${relCn}」，${signals.join('，')}`;
  }
  return cleanDisplayText(s, 140);
}

function humanizeStrategyText(raw) {
  if (!raw) return '';
  let s = String(raw)
    .replace(/[（(]\s*silentDays\s*=\s*(\d+)\s*[）)]/gi, '（已沉默 $1 天）')
    .replace(/\bsilentDays\s*=\s*(\d+)/gi, '已沉默 $1 天')
    .replace(/,?\s*\bfollowUpAttemptCount\s*=\s*(\d+)/gi, '，此前已跟进 $1 次')
    .replace(/;?\s*crossChannelHint\.recommendedChannel\s*=\s*["']?([a-z_]+)["']?/gi, (_, ch) => `，建议沿用${CHANNEL_LABELS[ch] || ch}跟进`)
    .replace(/因此不适用\s*d1_receipt_check\s*与\s*wechat_manual_task\s*特例[。；]?/gi, '')
    .replace(/\b(?:d1_receipt_check|wechat_manual_task|actionableSales=(?:true|false)|sellerSide=(?:true|false))\b/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/[，,]{2,}/g, '，')
    .replace(/[，,;；\s]+$/g, '')
    .trim();
  return trimAtSentence(s, 180);
}

function loadContactVaultIndex() {
  const vaultPath = join(HOME, 'state', 'contact-routing-vault.json');
  const byOrgId = new Map();
  const byPersonId = new Map();
  const byEmail = new Map();
  if (!existsSync(vaultPath)) return { byOrgId, byPersonId, byEmail };
  try {
    const doc = JSON.parse(readFileSync(vaultPath, 'utf8'));
    for (const c of doc?.contacts ?? []) {
      const label = [c.name, c.orgName].filter(Boolean).join(' · ');
      if (!label) continue;
      if (c.organizationId && !byOrgId.has(c.organizationId)) byOrgId.set(c.organizationId, label);
      if (c.personId && !byPersonId.has(c.personId)) byPersonId.set(c.personId, label);
      if (c.email) byEmail.set(String(c.email).trim().toLowerCase(), label);
    }
  } catch {}
  return { byOrgId, byPersonId, byEmail };
}

function detectOutboundChannel(review) {
  const disp = review.stagedDispatch;
  const thread = review.stagedThread;
  const deck = review.stagedDeck;
  if (!disp) return deck ? 'deck' : 'ledger';
  const connector = String(disp.properties?.connector || '').toLowerCase();
  const operation = String(disp.properties?.operation || '').toLowerCase();
  const threadCh = String(mergedObjProps(thread)?.channel || '').toLowerCase();
  const target = String(disp.properties?.targetSummary || '').toLowerCase();
  const toRaw = Array.isArray(disp.parsedPayload?.to)
    ? disp.parsedPayload.to.join(',')
    : String(disp.parsedPayload?.to || '');
  if (connector.includes('wechat') || operation.includes('wechat') || threadCh === 'wechat' || /wxid|微信/.test(target + ' ' + toRaw)) {
    return 'wechat';
  }
  if (connector.includes('feishu_im') || operation.includes('feishu_im') || operation.includes('im_message') || threadCh === 'feishu_im' || /飞书单聊|飞书群聊|chat oc_/.test(target)) {
    return 'feishu_im';
  }
  return 'email';
}

function resolveRecipientLabel(review, channel) {
  const disp = review.stagedDispatch;
  const thread = review.stagedThread;
  const payload = disp?.parsedPayload || {};
  const ctx = review._resolved || {};
  const rawTo = Array.isArray(payload.to) ? payload.to.filter(Boolean).join(', ') : String(payload.to || '').trim();
  const isMaskedOrEmpty = !rawTo || /\[(?:wxid|feishu_open_id|feishu_chat_id|邮箱|手机号)已脱敏\]|^\s*$/i.test(rawTo);

  const threadProps = mergedObjProps(thread);
  const threadPeer = cleanDisplayText(threadProps?.peerLabel || '', 80);
  const namedFromCtx = [ctx.personName, ctx.orgName].filter(Boolean).join(' · ') || ctx.vaultLabel || '';

  if (!isMaskedOrEmpty) {
    if (namedFromCtx && !rawTo.includes(namedFromCtx)) {
      return `${namedFromCtx}（${rawTo}）`;
    }
    return rawTo;
  }
  if (namedFromCtx) {
    return channel === 'email' ? `${namedFromCtx}（发送时从本机通讯录自动匹配邮箱）` : namedFromCtx;
  }
  if (threadPeer && !/^(?:wxid|peer|未知)/i.test(threadPeer)) {
    return threadPeer;
  }
  const targetClean = cleanDisplayText(disp?.properties?.targetSummary || review.stagedDeck?.properties?.name || '', 60);
  if (targetClean) {
    return channel === 'email' ? `${targetClean}（发送时从本机通讯录自动匹配邮箱）` : `${targetClean}（请在确认前核对对方账号）`;
  }
  return channel === 'wechat' ? '未匹配到微信备注名（建议点「本机详情」核对后再批准）' : '待从本机通讯录自动匹配收件人';
}

function formatShortTime(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function mergedObjProps(obj) {
  return { ...(obj?.baseProperties || {}), ...(obj?.properties || {}) };
}

function extractReviewSessionKey(review) {
  const commObj = (review.objects || []).find(o => o.type === 'CommunicationIntake');
  if (!commObj) return null;
  const c = mergedObjProps(commObj);
  const key = c.peerFingerprint || c.projectKey || c.threadRef || c.peerLabel;
  return key ? `intake:${String(c.channel || c.sourceSystem || 'unknown')}:${String(key)}` : null;
}

function summarizeLedgerReview(review) {
  const objs = review.objects || [];
  const commObj = objs.find(o => o.type === 'CommunicationIntake');
  const decObj = objs.find(o => o.type === 'Decision');
  const oppObj = objs.find(o => o.type === 'Opportunity');
  const wiObj = objs.find(o => o.type === 'WorkItem');

  if (commObj) {
    const c = mergedObjProps(commObj);
    const d = decObj ? mergedObjProps(decObj) : {};
    const ch = CHANNEL_LABELS[c.channel || c.sourceSystem] || c.channel || c.sourceSystem || '消息渠道';
    const peer = cleanDisplayText(c.peerLabel || c.name || '', 48);
    const rel = REL_LABELS[c.relationshipClass] || '';
    const when = formatShortTime(c.lastInboundAt || c.occurredAt || c.updatedAt);
    const dispCode = commObj.properties?.triageState || c.aipRecommendedDisposition || c.triageState;
    const dispText = humanizeDisposition(dispCode);
    const confPct = formatConfidencePct(c.aipConfidence);
    const conf = confPct !== null ? `（置信度 ${confPct}%）` : '';
    const topic = cleanDisplayText(c.topicSummary || d.name || d.question || '', 180);
    const escalateWhy = humanizeTriageReason(c.triageReason || '');
    const aipWhyRaw = String(
      c.aipConsultationSummary ||
      commObj.properties?.triageOutcome ||
      c.consultationNote ||
      d.rationale ||
      d.decisionOutcome ||
      c.triageOutcome ||
      ''
    ).trim();
    const aipWhy = trimAtSentence(
      aipWhyRaw
        .replace(/Jev\s*结构化判定\s*rel=[^；。\n]+/gi, '')
        .replace(/\b(?:actionableSales|sellerSide)=(?:true|false)[、，,\s]*/gi, '')
        .replace(/\bdec-intake-[a-f0-9]+\b/gi, '该待决项')
        .replace(/\s+/g, ' ')
        .trim(),
      320,
    );
    const nextActRaw = String(c.proposedNextAction || '').trim();
    const nextAct = nextActRaw && nextActRaw.toLowerCase() !== 'none'
      ? cleanDisplayText(nextActRaw.replace(/\bdec-intake-[a-f0-9]+\b/gi, '对应待决事项'), 140)
      : '';

    const shortAction = /归档/.test(dispText) ? '建议归档噪音' : /商机|线索/.test(dispText) ? '建议跟进商机' : /交付/.test(dispText) ? '交付异常升级' : '分诊确认';
    const headerTitle = `${peer || ch} · ${shortAction}`;
    const metaLines = [
      `**AI 建议**：**${dispText}**${conf}`,
      `**消息来源**：${ch}${peer ? ` · ${peer}` : ''}${rel ? `（${rel}）` : ''}${when ? ` · ${when}` : ''}`,
      `**批准影响**：仅更新内部账本，**不会对外发任何消息**`,
    ];
    if (escalateWhy) metaLines.push(`**分诊线索**：${escalateWhy}`);

    const detailBlocks = [];
    if (topic) detailBlocks.push(`**聊了什么**\n> ${topic}`);
    if (aipWhy) detailBlocks.push(`**判断理由**\n${aipWhy}`);
    if (nextAct && !/归档该内部群聊/.test(nextAct)) detailBlocks.push(`**建议动作**：${nextAct}`);
    if (!detailBlocks.length && d.optionsSummary) {
      detailBlocks.push(`**关联说明**\n${trimAtSentence(d.optionsSummary, 320)}`);
    }
    return {
      headerTitle,
      metaMarkdown: metaLines.join('\n'),
      bodyMarkdown: detailBlocks.join('\n\n') || '**说明**：无额外备注，可在本机驾驶舱查看完整字段。',
    };
  }

  const lines = [
    `**提案类型**：${PROPOSAL_LABELS[review.name] || review.name}`,
    `**批准影响**：仅更新内部账本，**不会对外发任何消息**`,
  ];
  const previews = [];
  for (const o of objs.slice(0, 4)) {
    const p = mergedObjProps(o);
    const label = cleanDisplayText(p.name || p.title || p.targetSummary || o.id, 80);
    lines.push(`**涉及记录**：${label}`);
    const detail = p.rationale || p.decisionOutcome || p.followUpStrategySummary || p.description || p.summary || p.nextAction || '';
    if (detail) previews.push(`**变更摘要**\n${trimAtSentence(humanizeStrategyText(detail), 300)}`);
  }
  const fallbackTitle = (oppObj || decObj || wiObj)
    ? cleanDisplayText(mergedObjProps(oppObj || decObj || wiObj).name || review.name, 42)
    : (PROPOSAL_LABELS[review.name] || review.name);
  return {
    headerTitle: String(fallbackTitle),
    metaMarkdown: lines.join('\n'),
    bodyMarkdown: previews.join('\n\n') || '暂无正文摘要，可在本机驾驶舱查看变更明细。',
  };
}

export async function enrichReviewsContext(reviews, gw = decisionGateway) {
  const enrichableTypes = new Set([
    'CommunicationIntake', 'Decision', 'Opportunity', 'WorkItem',
    'OutreachThread', 'SalesCollateralRequest', 'Project', 'ExternalDispatch',
  ]);
  const cache = new Map();
  const linkCache = new Map();
  const vault = loadContactVaultIndex();

  const readObj = async (type, id) => {
    const cacheKey = `${type}:${id}`;
    if (!cache.has(cacheKey)) {
      const fetched = await gw('services/read_object', { object: { type, id } })
        .then(r => (r?.item ?? r)?.properties ?? null)
        .catch(() => null);
      cache.set(cacheKey, fetched);
    }
    return cache.get(cacheKey);
  };

  const followLinkFirst = async (type, id, link) => {
    const key = `${type}:${id}:${link}`;
    if (!linkCache.has(key)) {
      const first = await gw('services/follow_links', { object: { type, id }, link })
        .then(r => {
          const items = Array.isArray(r) ? r : (r?.items ?? []);
          return items[0] ?? null;
        })
        .catch(() => null);
      linkCache.set(key, first);
    }
    return linkCache.get(key);
  };

  for (const rv of reviews || []) {
    try {
      if (internalTestId(rv)) continue;
    } catch {
      // non-internal review, proceed to enrich
    }
    const resolved = { orgName: '', personName: '', oppName: '', vaultLabel: '' };
    const allObjs = [
      ...(rv.objects || []),
      ...(rv.stagedDispatch ? [rv.stagedDispatch] : []),
      ...(rv.stagedDeck ? [rv.stagedDeck] : []),
      ...(rv.stagedThread ? [rv.stagedThread] : []),
    ];
    for (const o of allObjs) {
      if (!o?.type || !o?.id || !enrichableTypes.has(o.type)) continue;
      const baseProps = await readObj(o.type, o.id);
      if (baseProps && typeof baseProps === 'object') {
        o.baseProperties = baseProps;
      }
      const p = mergedObjProps(o);
      if (!resolved.orgName && p.organizationName) resolved.orgName = cleanDisplayText(p.organizationName, 40);
      if (!resolved.personName && p.contactName) resolved.personName = cleanDisplayText(p.contactName, 40);
      if (!resolved.vaultLabel && p.organizationId && vault.byOrgId.has(p.organizationId)) {
        resolved.vaultLabel = vault.byOrgId.get(p.organizationId);
      }
      if (!resolved.vaultLabel && p.personId && vault.byPersonId.has(p.personId)) {
        resolved.vaultLabel = vault.byPersonId.get(p.personId);
      }
      if (o.type === 'OutreachThread' || o.type === 'SalesCollateralRequest' || o.type === 'CommunicationIntake') {
        if (!resolved.orgName) {
          const orgLink = await followLinkFirst(o.type, o.id, o.type === 'CommunicationIntake' ? 'matchedOrganization' : 'organization');
          if (orgLink?.properties?.name) resolved.orgName = cleanDisplayText(orgLink.properties.name, 40);
          if (!resolved.vaultLabel && orgLink?.ref?.id && vault.byOrgId.has(orgLink.ref.id)) {
            resolved.vaultLabel = vault.byOrgId.get(orgLink.ref.id);
          }
        }
        if (!resolved.personName) {
          const perLink = await followLinkFirst(o.type, o.id, 'person');
          if (perLink?.properties?.name) resolved.personName = cleanDisplayText(perLink.properties.name, 40);
        }
        if (!resolved.oppName) {
          const oppLink = await followLinkFirst(o.type, o.id, o.type === 'CommunicationIntake' ? 'matchedOpportunity' : 'opportunity');
          if (oppLink?.properties?.name) resolved.oppName = cleanDisplayText(oppLink.properties.name, 50);
        }
      }
    }
    const rawTo = rv.stagedDispatch?.parsedPayload?.to;
    const firstEmail = (Array.isArray(rawTo) ? rawTo[0] : rawTo) || '';
    if (!resolved.vaultLabel && typeof firstEmail === 'string' && vault.byEmail.has(firstEmail.trim().toLowerCase())) {
      resolved.vaultLabel = vault.byEmail.get(firstEmail.trim().toLowerCase());
    }
    const authHeaders = loadCrmAuthHeaders({ includeReviewer: false });
    if (authHeaders.Authorization && !rv.consoleJumpUrl) {
      const jump = await fetch(`${GATEWAY}/api/crm/auth/mint-jump-ticket`, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          'X-CRM-Session': '1',
        },
        body: JSON.stringify({ scenarioId: String(rv.id) }),
        signal: AbortSignal.timeout(8_000),
      }).then(r => r.ok ? r.json() : null).catch(() => null);
      if (jump?.url) {
        rv.consoleJumpUrl = jump.url;
      }
    }
    rv._resolved = resolved;
  }
  return reviews;
}

export function buildApprovalCard20(review, statusOverride = null) {
  const expectedWorkItemId = internalTestId(review);
  const disp = review.stagedDispatch;
  const deck = review.stagedDeck;
  const thread = review.stagedThread;
  const isOutboundOrDeck = Boolean(disp || deck);
  const channel = detectOutboundChannel(review);
  const payload = disp?.parsedPayload || {};
  const ledgerSummary = (!expectedWorkItemId && !isOutboundOrDeck) ? summarizeLedgerReview(review) : null;

  const resolvedWho = [review._resolved?.personName, review._resolved?.orgName].filter(Boolean).join(' · ')
    || review._resolved?.vaultLabel
    || cleanDisplayText(mergedObjProps(thread)?.peerLabel || '', 32);
  const rawTitle = disp?.properties?.targetSummary
    || deck?.properties?.name
    || ledgerSummary?.headerTitle
    || PROPOSAL_LABELS[review.name]
    || review.name;
  let titleText = cleanDisplayText(rawTitle, 44) || PROPOSAL_LABELS[review.name] || review.name;
  if (disp && /^(?:微信跟进|飞书单聊|飞书群聊|客户跟进提案)$/.test(titleText) && resolvedWho) {
    titleText = resolvedWho;
  }
  const subjectText = cleanDisplayText(payload.subject || rawTitle, 100);
  const threadProps = mergedObjProps(thread);
  const deckProps = mergedObjProps(deck);
  const threadStrategy = humanizeStrategyText(threadProps?.followUpStrategySummary || '');
  const rawBody =
    payload.body ||
    payload.text ||
    payload.message ||
    payload.markdown ||
    deckProps?.executiveSummary ||
    deckProps?.summary ||
    deckProps?.outline ||
    deckProps?.notes ||
    threadStrategy ||
    review.objects?.[0]?.properties?.aipConsultationSummary ||
    review.objects?.[0]?.properties?.consultationNote ||
    '';
  const bodyExcerpt = rawBody
    ? String(rawBody).trim().slice(0, 760)
    : (deck ? '已生成定制 HTML Deck，请在 Mac 本机点击上方链接预览后决定是否发出。' : '暂无正文草稿，请点击「本机详情」核对完整内容。');
  const deckUrl = deck ? `${GATEWAY}/generated-decks/${deck.id}.html` : null;

  const isDone = statusOverride === 'approved' || statusOverride === 'rejected';
  const headerTemplate = statusOverride === 'approved'
    ? 'green'
    : statusOverride === 'rejected'
      ? 'red'
      : disp ? 'orange' : 'blue';
  const tagText = statusOverride === 'approved'
    ? (disp ? '已批准并执行' : '已合入账本')
    : statusOverride === 'rejected'
      ? '已驳回'
      : disp ? '待审批外发' : '待拍板';
  const tagColor = statusOverride === 'approved'
    ? 'green'
    : statusOverride === 'rejected'
      ? 'red'
      : disp ? 'orange' : 'blue';

  const headerPrefix = disp
    ? (channel === 'wechat' ? 'CRM 微信审批｜' : channel === 'feishu_im' ? 'CRM 飞书审批｜' : 'CRM 邮件审批｜')
    : deck
      ? 'CRM 物料审批｜'
      : 'CRM 分诊｜';

  const subtitleMode = disp
    ? (channel === 'wechat' ? '微信外联 · 批准后执行' : channel === 'feishu_im' ? '飞书外联 · 批准后发送' : '邮件外发 · 批准即发')
    : '仅更新内部账本 · 不对外发消息';

  let topMetaContent;
  let bodyDetailContent;
  if (expectedWorkItemId) {
    topMetaContent = `**内部测试**　只登记一条已完成的工作项，绝不联系客户。\n**工作项**　${expectedWorkItemId}`;
    bodyDetailContent = '点「批准合入账本」并确认后，系统将自动核验落账结果并更新本卡。';
  } else if (isOutboundOrDeck) {
    const channelLabel = CHANNEL_LABELS[channel] || '邮件';
    const recipientLabel = resolveRecipientLabel(review, channel);
    const lines = [
      `**提案动作**：${PROPOSAL_LABELS[review.name] || review.name}（${channelLabel}）`,
    ];
    if (disp) {
      lines.push(`**${channel === 'email' ? '收件对象' : '联系对象'}**：${recipientLabel}`);
      if (subjectText) lines.push(`**${channel === 'email' ? '邮件主题' : '沟通主题'}**：${subjectText}`);
      lines.push(
        channel === 'email'
          ? '**批准影响**：将**立即通过邮箱发送**给对方，并自动追踪回复'
          : channel === 'wechat'
            ? '**批准影响**：将按**微信外联流程**推进（**不会发送邮件**）'
            : '**批准影响**：将通过**飞书消息**发送给对方',
      );
    } else {
      if (review._resolved?.orgName) lines.push(`**关联客户**：${review._resolved.orgName}`);
      lines.push('**批准影响**：仅归档定制物料到内部账本（**不会自动外发邮件**）');
    }
    if (deckUrl) lines.push(`**定制 Deck**：[在 Mac 本机打开预览](${deckUrl})`);
    if (threadStrategy && payload.body) lines.push(`**背景说明**：${threadStrategy}`);
    topMetaContent = lines.join('\n');
    bodyDetailContent = disp ? `**拟发送内容**\n${bodyExcerpt}` : `**物料摘要**\n${bodyExcerpt}`;
  } else {
    topMetaContent = ledgerSummary.metaMarkdown;
    bodyDetailContent = ledgerSummary.bodyMarkdown;
  }

  const elements = [
    {
      tag: 'column_set',
      flex_mode: 'none',
      background_style: 'grey-50',
      horizontal_spacing: 'medium',
      columns: [
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [
            {
              tag: 'markdown',
              content: topMetaContent,
            },
          ],
        },
      ],
    },
    {
      tag: 'markdown',
      content: bodyDetailContent,
    },
  ];

  if (!isDone) {
    const approveAction = disp ? 'approve_send' : 'approve_merge';
    const callbackBase = {
      scenarioId: String(review.id),
      ...(expectedWorkItemId ? { expectedWorkItemId } : {}),
      revision: String(review.revision),
      ...(review.snapshot ? { snapshot: String(review.snapshot) } : {}),
      ...(disp?.id ? { dispatchId: String(disp.id) } : {}),
      title: titleText.slice(0, 120),
    };
    const consoleBase = GATEWAY.replace('://127.0.0.1:', '://localhost:');
    const consoleUrl = review.consoleJumpUrl || `${consoleBase}/crm-console#scenario=${encodeURIComponent(String(review.id))}`;
    const approveBtnText = !disp
      ? '批准合入账本'
      : channel === 'wechat'
        ? '批准微信跟进'
        : channel === 'feishu_im'
          ? '批准发飞书消息'
          : '批准并发送邮件';
    const confirmBody = !disp
      ? '确认采纳该提案并更新 MDNCompany 内部账本吗？（仅更新内部记录，不会对外发送任何消息）'
      : channel === 'wechat'
        ? '确认批准这条微信跟进提案吗？（按微信外联流程推进，不会发送邮件）'
        : channel === 'feishu_im'
          ? '确认批准并立即通过飞书发送给对方吗？'
          : '确认批准该提案并立即通过邮箱发出吗？发送后将自动进入外联追踪。';
    elements.push({
      tag: 'column_set',
      flex_mode: 'none',
      horizontal_spacing: 'small',
      columns: [
        {
          tag: 'column',
          width: 'weighted',
          weight: 2,
          elements: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: approveBtnText },
              type: 'primary_filled',
              width: 'fill',
              confirm: {
                title: { tag: 'plain_text', content: '确认批准执行' },
                text: { tag: 'plain_text', content: confirmBody },
              },
              behaviors: [{ type: 'callback', value: { mdn_crm_action: approveAction, op: approveAction, ...callbackBase } }],
            },
          ],
        },
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: disp ? '本机改稿' : '本机详情' },
              type: 'default',
              width: 'fill',
              behaviors: [{ type: 'open_url', default_url: consoleUrl }],
            },
          ],
        },
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [
            {
              tag: 'button',
              text: { tag: 'plain_text', content: '驳回' },
              type: 'danger',
              width: 'fill',
              behaviors: [{ type: 'callback', value: { mdn_crm_action: 'reject', op: 'reject', ...callbackBase } }],
            },
          ],
        },
      ],
    });
  } else {
    const wasOutbound = Boolean(disp || review.wasOutbound);
    elements.push({
      tag: 'markdown',
      content: statusOverride === 'approved'
        ? (wasOutbound
          ? '**执行结果**：已批准并触发外联流程，发出后自动纳入回复追踪。'
          : '**执行结果**：已批准并更新 MDNCompany 内部账本（无对外发信动作）。')
        : '**执行结果**：已驳回并关闭该提案。',
    });
  }

  return {
    schema: '2.0',
    config: {
      update_multi: true,
      width_mode: 'default',
      summary: { content: `[${tagText}] ${titleText.slice(0, 60)}` },
    },
    header: {
      template: headerTemplate,
      title: { tag: 'plain_text', content: `${headerPrefix}${titleText.slice(0, 38)}` },
      subtitle: { tag: 'plain_text', content: `${subtitleMode} · #${review.id.slice(0, 8)}` },
      text_tag_list: [{ tag: 'text_tag', text: { tag: 'plain_text', content: tagText }, color: tagColor }],
    },
    body: {
      direction: 'vertical',
      vertical_spacing: 'medium',
      padding: '12px 12px 16px 12px',
      elements,
    },
  };
}

export function buildSelfTestCard20(nonce = String(Date.now()).slice(-6)) {
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      width_mode: 'default',
      summary: { content: `[MDNCompany 自检] 飞书卡片按钮回调验证 #${nonce}` },
    },
    header: {
      template: 'blue',
      title: { tag: 'plain_text', content: 'MDNCompany｜卡片按钮回调自检' },
      subtitle: { tag: 'plain_text', content: `安全测试卡 · 校验码 #${nonce} · 点击不会发送任何邮件` },
      text_tag_list: [{ tag: 'text_tag', text: { tag: 'plain_text', content: '待验证' }, color: 'blue' }],
    },
    body: {
      direction: 'vertical',
      vertical_spacing: 'medium',
      padding: '12px 12px 16px 12px',
      elements: [
        {
          tag: 'column_set',
          flex_mode: 'none',
          background_style: 'grey-50',
          horizontal_spacing: 'medium',
          columns: [
            {
              tag: 'column',
              width: 'weighted',
              weight: 1,
              elements: [
                {
                  tag: 'markdown',
                  content: `**用途**：验证飞书按钮点击 → Hermes Gateway WebSocket → 即时 Toast + 原地更新卡片\n**安全边界**：纯回环校验，**不会修改任何 CRM 提案，也不会发送任何邮件**`,
                },
              ],
            },
          ],
        },
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '点击测试按钮回调（安全无副作用）' },
          type: 'primary_filled',
          width: 'fill',
          behaviors: [{
            type: 'callback',
            value: {
              mdn_crm_action: 'test_ping',
              op: 'test_ping',
              title: '卡片按钮回调自检',
              nonce: String(nonce),
            },
          }],
        },
      ],
    },
  };
}

export function buildRetiredCard20({ title = '历史待审提案', subtitle = '该卡片已作废', reason = '该提案已被取消、替代或关闭，请勿重复操作。' } = {}) {
  const cleanTitle = cleanDisplayText(title, 38) || '历史待审提案';
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      width_mode: 'default',
      summary: { content: `[已关闭] ${cleanTitle}` },
    },
    header: {
      template: 'grey',
      title: { tag: 'plain_text', content: `CRM 审阅｜${cleanTitle}` },
      subtitle: { tag: 'plain_text', content: subtitle.slice(0, 80) },
      text_tag_list: [{ tag: 'text_tag', text: { tag: 'plain_text', content: '已关闭' }, color: 'neutral' }],
    },
    body: {
      direction: 'vertical',
      vertical_spacing: 'medium',
      padding: '12px 12px 16px 12px',
      elements: [
        {
          tag: 'column_set',
          flex_mode: 'none',
          background_style: 'grey-50',
          horizontal_spacing: 'medium',
          columns: [
            {
              tag: 'column',
              width: 'weighted',
              weight: 1,
              elements: [
                {
                  tag: 'markdown',
                  content: `**状态说明**：${reason}`,
                },
              ],
            },
          ],
        },
        {
          tag: 'button',
          text: { tag: 'plain_text', content: '本机打开 CRM 驾驶舱' },
          type: 'default',
          width: 'fill',
          behaviors: [{ type: 'open_url', default_url: `${GATEWAY}/crm-console` }],
        },
      ],
    },
  };
}

// Existing Feishu transport: Foundry still owns eligibility, mutation and final state.
async function decisionGateway(path, request) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(GATEWAY)) throw new Error('Decision transport requires local Foundry');
  const token = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8'))?.tokens?.operator?.token;
  if (!token) throw new Error('Missing local Foundry operator credential');
  const resp = await fetch(`${GATEWAY}/ontology/${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(request), signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) throw new Error(`Decision Foundry HTTP ${resp.status}`);
  return resp.json();
}

const handleDecision = decisionHandler({
  owner: SELF_FEISHU_USER_ID,
  getBinding: key => loadState().decisions?.[key],
  readObject: object => decisionGateway('services/read_object', { object }).then(r => r.item ?? r),
  invokeAction: (action, input, requestId) => decisionGateway('actions', { action, requestId, input }),
  patch: async (messageId, card) => {
    const { stdout } = await execFileAsync('lark-cli', ['im', 'messages', 'patch', '--as', 'bot',
      '--params', JSON.stringify({ message_id: messageId }), '--data', JSON.stringify({ content: JSON.stringify(card) }),
      '--format', 'json'], { timeout: 20_000 });
    if (JSON.parse(stdout)?.ok !== true) throw new Error('Feishu card patch not confirmed');
  },
});

function automaticDecisionEligible(decision, intake, cfg, now=Date.now()) {
  const d = decision?.properties;
  const i = intake?.properties;
  const born=Date.parse(d?.createdAt ?? d?.recordedAt ?? '');
  const since=Date.parse(cfg?.after ?? '');
  return cfg?.enabled===true && Number.isFinite(since) && Number.isFinite(born) &&
    born>=since && now-born>=20*60_000 && d.status==='pending' &&
    i?.triageState==='decision_escalated' && i.dataScope==='company_internal' &&
    i.sellerSide===true && i.actionableSales===true &&
    ['existing_client','vendor_partner'].includes(i.relationshipClass) &&
    i.aipConsultationStatus==='pending' && !String(i.sourceSystem??'').startsWith('synthetic');
}
function defaultLoadDecisionDispatchSetting() {
  const setting = join(HOME, 'state', 'feishu-decision-dispatch.json');
  if (!existsSync(setting)) return null;
  return JSON.parse(readFileSync(setting, 'utf8'));
}

async function defaultSendDecisionCard(card, binding) {
  const { stdout } = await execFileAsync(
    'lark-cli',
    [
      'im', '+messages-send', '--as', 'bot',
      '--user-id', SELF_FEISHU_USER_ID, '--msg-type', 'interactive', '--content', JSON.stringify(card),
      '--idempotency-key', `decision-${binding.key}`, '--format', 'json',
    ],
    { timeout: 20_000 },
  );
  const answer = JSON.parse(stdout);
  const { message_id: messageId, chat_id: chatId } = answer?.data ?? {};
  if (!answer?.ok || !messageId || !chatId) throw new Error('Unconfirmed Feishu Decision card identity');
  return { messageId, chatId };
}

async function listNewScopedDecisionIds(gw = decisionGateway, loadSetting = defaultLoadDecisionDispatchSetting) {
  const cfg = await loadSetting();
  if (!cfg || cfg.enabled !== true || !Number.isFinite(Date.parse(cfg.after))) return { ids: [], cfg: null };
  const page = await gw('query', { query: { type: 'Decision', where: { status: 'pending' }, limit: 50 } });
  return {
    ids: (page?.items ?? []).map(r => r.ref?.id).filter(id => /^dec-intake-[a-f0-9]+$/.test(id ?? '')),
    cfg,
  };
}

export async function pushEligibleDecisions(state, dryRun, deps = {}) {
  const gw = deps.decisionGateway ?? decisionGateway;
  const sendCard = deps.sendCard ?? defaultSendDecisionCard;
  const loadSetting = deps.loadSetting ?? defaultLoadDecisionDispatchSetting;
  const hasInjectedDeps = Boolean(
    deps && (deps.decisionGateway || deps.sendCard || deps.loadSetting || deps.explicitIds !== undefined),
  );
  const persistState = deps.saveState ?? (hasInjectedDeps ? () => {} : saveState);
  const now = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();

  // Explicit pilot IDs take precedence; normal transport only reads current Foundry Decisions.
  const rawExplicit = deps.explicitIds !== undefined ? deps.explicitIds : process.env.MDN_FEISHU_DECISION_CARD_PILOT_IDS;
  const explicitList = Array.isArray(rawExplicit) ? rawExplicit : String(rawExplicit || '').split(',');
  const explicit = explicitList
    .map(s => String(s ?? '').trim())
    .filter(id => /^dec-intake-[a-f0-9]+$/.test(id));
  const { ids, cfg } = explicit.length ? { ids: explicit, cfg: null } : await listNewScopedDecisionIds(gw, loadSetting);
  const results = [];
  for (const id of new Set(ids)) {
    try {
      const object = { type: 'Decision', id };
      const row = await gw('services/read_object', { object });
      const rel = await gw('query', {
        query: { type: 'CommunicationIntake', from: { object, link: 'sourceIntakes' }, limit: 2 },
      });
      const linked = Array.isArray(rel) ? rel : (rel?.items ?? []);
      const hasMoreLinked = Boolean(rel && !Array.isArray(rel) && (rel.cursor || rel.nextCursor));
      if (linked.length !== 1 || hasMoreLinked) continue;
      const candidate = row.item ?? row;
      if (cfg) {
        if (
          Object.values(state.decisions ?? {}).some(x => x.decision?.id === id) ||
          !automaticDecisionEligible(candidate, linked[0], cfg, now)
        ) continue;
        // Require a canonical relationship, not a string match against a name.
        const side = await gw('services/follow_links', { object: linked[0].ref, link: 'matchedOrganization' });
        const related = Array.isArray(side) ? side : (side?.items ?? []);
        if (related.length !== 1) continue;
      }
      const binding = makeDecisionBinding(candidate, linked);
      if (!binding || state.decisions?.[binding.key]) continue;
      const card = buildDecisionCard(binding);
      if (dryRun) { results.push({ id, mode: 'dry-run' }); if (cfg) break; continue; }
      const sent = await sendCard(card, binding);
      const messageId = sent?.messageId ?? sent?.data?.message_id;
      const chatId = sent?.chatId ?? sent?.data?.chat_id;
      if (!messageId || !chatId) throw new Error('Unconfirmed Feishu Decision card identity');
      state.decisions ??= {};
      state.decisions[binding.key] = { ...binding, messageId, chatId };
      persistState(state);
      results.push({ id, mode: 'sent' });
      if (cfg) break; // at most one new card per existing runner cycle
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ event: 'decision_card_push_error', decisionId: id, error }));
      results.push({ id, mode: 'error', error });
      continue;
    }
  }
  return results;
}

export function confirmedMessageId(stdout) {
  const response = JSON.parse(stdout);
  const id = response?.data?.message_id;
  if (response?.ok !== true || typeof id !== 'string' || !id.trim()) throw new Error('Unconfirmed Feishu approval card');
  return id;
}

function loadApprovalWatchByScenario() {
  const watchPath = join(HOME, 'state', 'crm-approval-watch.json');
  const map = new Map();
  if (!existsSync(watchPath)) return map;
  try {
    const doc = JSON.parse(readFileSync(watchPath, 'utf8'));
    for (const rec of Object.values(doc?.records || {})) {
      if (rec?.scenario) map.set(String(rec.scenario), rec);
    }
  } catch {}
  return map;
}

export async function retireStaleCards(activeReviews, state, dryRun, { patchCard = null, persist = saveState, nowMs = Date.now() } = {}) {
  const activeIds = new Set((activeReviews || []).map(rv => String(rv.id)));
  const watchByScenario = loadApprovalWatchByScenario();
  const maxPatchAgeMs = 13.5 * 24 * 60 * 60 * 1000; // Feishu messages.patch supports messages within 14 days
  const retired = [], skipped = [], errors = [];
  const doPatch = patchCard || (async (messageId, card) => {
    const { stdout } = await execFileAsync(
      'lark-cli',
      [
        'im', 'messages', 'patch', '--as', 'bot',
        '--params', JSON.stringify({ message_id: messageId }),
        '--data', JSON.stringify({ content: JSON.stringify(card) }),
        '--format', 'json',
      ],
      { timeout: 25_000 },
    );
    const parsed = JSON.parse(stdout);
    if (parsed?.ok !== true) throw new Error('patch_not_ok');
  });

  const reasonByWatchState = {
    canceled: '该提案已被取消或已被更新的提案替代，按钮已自动关闭，无需再操作。',
    expired: '该提案已超过审批截止时间自动过期，按钮已自动关闭，无需再操作。',
    failed: '该提案对应的流程执行已终止，按钮已自动关闭。',
    'waiting-approval': '系统已完成版本升级，该旧版待审提案已失效，按钮已自动关闭，无需再操作。',
  };

  for (const [key, entry] of Object.entries(state.pushed || {})) {
    if (!entry?.messageId || entry.retiredAt || entry.resolvedAt) continue;
    if (activeIds.has(String(entry.scenarioId))) continue;
    const pushedMs = Date.parse(entry.pushedAt || entry.attemptedAt || '');
    if (!Number.isFinite(pushedMs) || nowMs - pushedMs > maxPatchAgeMs) {
      skipped.push({ key, reason: 'outside_patch_window' });
      continue;
    }
    const watchRec = watchByScenario.get(String(entry.scenarioId));
    const watchState = watchRec?.state || null;
    // Never overwrite already-completed (approved) cards; mark them resolved locally
    if (watchState === 'completed') {
      if (!dryRun) {
        entry.resolvedAt = watchRec.updated || new Date(nowMs).toISOString();
        entry.resolvedStatus = 'completed';
        persist(state);
      }
      skipped.push({ key, messageId: entry.messageId, reason: 'already_completed' });
      continue;
    }
    // Only auto-retire cards whose workflow state is known non-completed (or recent <=48h orphan)
    const isRecentOrphan = !watchState && (nowMs - pushedMs <= 48 * 60 * 60 * 1000);
    if (!watchState && !isRecentOrphan) {
      skipped.push({ key, messageId: entry.messageId, reason: 'unknown_historical_state' });
      continue;
    }
    const title = cleanDisplayText(entry.title || PROPOSAL_LABELS[watchRec?.workflow?.replace(/Workflow$/, '')] || '历史待审提案', 38) || '历史待审提案';
    const card = buildRetiredCard20({
      title,
      subtitle: `提案已关闭或失效 · #${String(entry.scenarioId || '').slice(0, 8)}`,
      reason: reasonByWatchState[watchState] || '该提案已不在待审批队列中，按钮已自动关闭，无需再操作。',
    });
    if (dryRun) {
      retired.push({ key, messageId: entry.messageId, watchState, mode: 'dry-run', title });
      continue;
    }
    try {
      await doPatch(entry.messageId, card);
      entry.retiredAt = new Date(nowMs).toISOString();
      entry.retiredReason = watchState || 'no_longer_pending';
      persist(state);
      retired.push({ key, messageId: entry.messageId, watchState, mode: 'retired', title });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/exceed.*14|not found|recalled|withdrawn|deleted/i.test(msg)) {
        entry.retiredAt = new Date(nowMs).toISOString();
        entry.retiredReason = 'patch_ineligible';
        persist(state);
        skipped.push({ key, messageId: entry.messageId, reason: 'patch_ineligible' });
      } else {
        errors.push({ key, messageId: entry.messageId, error: msg.slice(0, 180) });
      }
    }
  }
  return { retired, skipped, errors };
}

async function loadPendingReviews() {
  const res = await fetch(`${GATEWAY}/api/crm/dashboard?view=pendingReviews`, {
    headers: loadCrmAuthHeaders({ includeReviewer: true }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) throw new Error(`dashboard HTTP ${res.status}`);
  const dash = await res.json();
  // 旧网关会返回完整看板。未核验的空队列不能作为撤下现有卡片的依据。
  if (dash?.status !== 'ok' || dash.reviewerAuthenticated !== true ||
      !Array.isArray(dash.pendingReviews) || !Array.isArray(dash.unavailableReviewIds)) {
    throw new Error('Invalid approval review response');
  }
  return dash;
}

async function runPush(dryRun = false) {
  const dash = await loadPendingReviews();
  const reviews = await enrichReviewsContext(dash.pendingReviews);
  const state = loadState();
  const result = await pushScenarioCards(reviews, state, dryRun, { unavailableReviewIds: dash.unavailableReviewIds });
  for (const id of dash.unavailableReviewIds) result.errors.push({ id, reason: 'inspection_unavailable' });
  const stale = !dash.unavailableReviewIds.length
    ? await retireStaleCards(reviews, state, dryRun)
    : { retired: [], skipped: [{ reason: 'unavailable_reviews_present' }], errors: [] };
  const decisions = await pushEligibleDecisions(state, dryRun);
  const partial = result.errors.length > 0 || stale.errors.length > 0 || decisions.some(d => d.mode === 'error');
  console.log(JSON.stringify({ status: partial ? 'partial_failure' : 'ok', mode: dryRun ? 'dry-run' : 'push',
    pendingCount: reviews.length, ...result, stale, decisions }, null, 2));
  if (partial) process.exitCode = 1;
}

async function runRefreshPending(dryRun = false) {
  const dash = await loadPendingReviews();
  const reviews = await enrichReviewsContext(dash.pendingReviews);
  const state = loadState();
  const patched = [], skipped = [], errors = [];
  for (const rv of reviews) {
    const key = `${rv.id}:rev${rv.revision}`;
    const msgId = state.pushed?.[key]?.messageId;
    if (!msgId) {
      skipped.push({ id: rv.id, rev: rv.revision, reason: 'not_yet_pushed' });
      continue;
    }
    try {
      const card = buildApprovalCard20(rv);
      if (dryRun) {
        patched.push({ id: rv.id, rev: rv.revision, messageId: msgId, mode: 'dry-run', cardHeader: card.header.title.content });
        continue;
      }
      const { stdout } = await execFileAsync(
        'lark-cli',
        [
          'im', 'messages', 'patch', '--as', 'bot',
          '--params', JSON.stringify({ message_id: msgId }),
          '--data', JSON.stringify({ content: JSON.stringify(card) }),
          '--format', 'json',
        ],
        { timeout: 25_000 },
      );
      const parsed = JSON.parse(stdout);
      if (parsed?.ok !== true) throw new Error('patch_not_ok');
      state.pushed[key] = { ...state.pushed[key], refreshedAt: new Date().toISOString() };
      saveState(state);
      patched.push({ id: rv.id, rev: rv.revision, messageId: msgId, mode: 'patched', cardHeader: card.header.title.content });
    } catch (err) {
      errors.push({ id: rv.id, rev: rv.revision, messageId: msgId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  console.log(JSON.stringify({ status: errors.length ? 'partial_failure' : 'ok', mode: dryRun ? 'refresh-dry-run' : 'refresh-pending', patched, skipped, errors }, null, 2));
  if (errors.length) process.exitCode = 1;
}

async function sendApprovalCard(card) {
  const { stdout } = await execFileAsync('lark-cli', [
    'im', '+messages-send', '--as', 'bot', '--user-id', SELF_FEISHU_USER_ID,
    '--msg-type', 'interactive', '--content', JSON.stringify(card), '--format', 'json',
  ], { timeout: 30_000 });
  return stdout;
}

export async function pushScenarioCards(reviews, state, dryRun, {
  send = sendApprovalCard, persist = saveState, unavailableReviewIds = [], execFileImpl = execFileAsync,
} = {}) {
  const sent = [], skipped = [], errors = [];
  for (const rv of reviews) {
    const key = `${rv.id}:rev${rv.revision}`;
    if (state.pushed[key]?.messageId) {
      skipped.push({ id: rv.id, reason: 'already_pushed' });
      continue;
    }
    if (state.pushed[key]) {
      errors.push({ id: rv.id, reason: 'unconfirmed_check_manually' });
      continue;
    }
    try {
      const card = buildApprovalCard20(rv);
      if (dryRun) {
        sent.push({ id: rv.id, mode: 'dry-run', cardHeader: card.header.title.content });
        continue;
      }
      if (send === sendApprovalCard && !SELF_FEISHU_USER_ID) throw new Error('Missing approved Feishu recipient');
      // Same-session dedupe: retire any earlier unretired card for the exact same intake conversation
      const sessionKey = extractReviewSessionKey(rv);
      if (sessionKey) {
        for (const [prevKey, prev] of Object.entries(state.pushed || {})) {
          if (prevKey === key || !prev?.messageId || prev.retiredAt || prev.resolvedAt) continue;
          if (prev.sessionKey !== sessionKey || unavailableReviewIds.includes(prev.scenarioId)) continue;
          const prevTitle = cleanDisplayText(prev.title || card.header.title.content, 40);
          const supersededCard = buildRetiredCard20({
            title: prevTitle,
            subtitle: `已合并到最新分诊卡片 · #${String(prev.scenarioId || '').slice(0, 8)}`,
            reason: '同一会话已有更新的分诊卡片，本条旧卡片已自动作废，请直接查看最新那张。',
          });
          await execFileImpl(
            'lark-cli',
            ['im', 'messages', 'patch', '--as', 'bot', '--params', JSON.stringify({ message_id: prev.messageId }), '--data', JSON.stringify({ content: JSON.stringify(supersededCard) }), '--format', 'json'],
            { timeout: 20_000 },
          ).then(() => {
            prev.retiredAt = new Date().toISOString();
            prev.retiredReason = `superseded_by:${rv.id}`;
            persist(state);
          }).catch(() => {});
        }
      }
      // 获取回执前先写入占位。网络状态不明时转本机复核，禁止盲重发。
      state.pushed[key] = {
        scenarioId: rv.id, revision: rv.revision, attemptedAt: new Date().toISOString(), snapshot: rv.snapshot,
        recipientOpenId: SELF_FEISHU_USER_ID, mode: rv.stagedDispatch ? 'send' : 'merge_only',
        dispatchId: rv.stagedDispatch?.id, expectedWorkItemId: internalTestId(rv),
        title: card.header.title.content, ...(sessionKey ? { sessionKey } : {}),
      };
      persist(state);
      const messageId = confirmedMessageId(await send(card));
      state.pushed[key] = { ...state.pushed[key], pushedAt: new Date().toISOString(), messageId };
      persist(state);
      sent.push({ id: rv.id, mode: 'sent', messageId, cardHeader: card.header.title.content });
    } catch {
      errors.push({ id: rv.id, reason: state.pushed[key] ? 'unconfirmed_check_manually' : 'card_not_sent' });
    }
  }
  return { sent, skipped, errors };
}

async function runTestCard(dryRun = false) {
  const nonce = String(Date.now()).slice(-6);
  const card = buildSelfTestCard20(nonce);
  if (dryRun) {
    console.log(JSON.stringify({ status: 'ok', mode: 'test-card-dry-run', nonce, card }, null, 2));
    return;
  }
  const { stdout } = await execFileAsync(
    'lark-cli',
    [
      'im', '+messages-send',
      '--as', 'bot',
      '--user-id', SELF_FEISHU_USER_ID,
      '--msg-type', 'interactive',
      '--content', JSON.stringify(card),
      '--format', 'json',
    ],
    { timeout: 30_000 },
  );
  let parsed = null;
  try { parsed = JSON.parse(stdout); } catch {}
  console.log(JSON.stringify({ status: 'ok', mode: 'test-card', nonce, messageId: parsed?.data?.message_id ?? null, ok: parsed?.ok ?? null }, null, 2));
}

async function runRetireCard(messageId, reason, title, subtitle, dryRun = false) {
  if (!messageId) throw new Error('--retire-card requires a message_id (om_xxx)');
  const card = buildRetiredCard20({ title, subtitle, reason });
  if (dryRun) {
    console.log(JSON.stringify({ status: 'ok', mode: 'retire-card-dry-run', messageId, card }, null, 2));
    return;
  }
  const { stdout } = await execFileAsync(
    'lark-cli',
    [
      'im', 'messages', 'patch',
      '--as', 'bot',
      '--params', JSON.stringify({ message_id: messageId }),
      '--data', JSON.stringify({ content: JSON.stringify(card) }),
      '--format', 'json',
    ],
    { timeout: 25_000 },
  );
  let parsed = null;
  try { parsed = JSON.parse(stdout); } catch {}
  console.log(JSON.stringify({ status: 'ok', mode: 'retire-card', messageId, ok: parsed?.ok ?? null }, null, 2));
}

export async function handleCardCallbackEvent(ev, deps = {}) {
  const selfUserId = deps.selfUserId ?? SELF_FEISHU_USER_ID;
  const gateway = deps.gateway ?? GATEWAY;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const execFileImpl = deps.execFileImpl ?? execFileAsync;
  const getAuthHeaders = deps.getAuthHeaders ?? (opts => loadCrmAuthHeaders(opts));
  if (ev?.type !== 'card.action.trigger') return;
  if (!selfUserId || ev.operator_id !== selfUserId) {
    console.error(`[card-listener] Ignored unauthorized operator ${ev.operator_id}`);
    return;
  }
  let val = ev.action_value;
  if (typeof val === 'string') {
    try { val = JSON.parse(val); } catch { return; }
  }
  if (!val || typeof val !== 'object' || !val.op) return;
  if (val.op === 'mdn_decision_disposition') {
    try { await handleDecision(ev, val); } catch { console.error('[card-listener] Foundry Decision not confirmed'); }
    return;
  }

  console.log(`[card-listener] Received action ${val.op} for scenario ${val.scenarioId}`);
  let finalStatus = null;
  try {
    if (val.op === 'approve_send' || val.op === 'approve_merge') {
      const internal = Object.hasOwn(val, 'expectedWorkItemId');
      const parsedRev = typeof val.revision === 'string' && /^\d+$/.test(val.revision.trim())
        ? Number(val.revision.trim()) : val.revision;
      const body = internal
        ? {
            scenarioId: val.scenarioId,
            revision: parsedRev,
            snapshot: val.snapshot,
            expectedWorkItemId: val.expectedWorkItemId,
            messageId: ev.message_id,
            operatorId: ev.operator_id,
            mode: val.op === 'approve_send' ? 'send' : 'merge_only',
            note: 'Approved via Feishu Interactive Card 2.0 (two-person verified)',
          }
        : {
            scenarioId: val.scenarioId,
            revision: val.revision,
            snapshot: val.snapshot,
            dispatchId: val.dispatchId,
            mode: val.op === 'approve_send' ? 'send' : 'merge_only',
            note: 'Approved via Feishu Interactive Card 2.0 (two-person verified)',
          };
      const r = await fetchImpl(`${gateway}/api/crm/approve-and-send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders({ includeReviewer: true }),
        },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      finalStatus = 'approved';
      console.log(`[card-listener] Approved scenario ${val.scenarioId}:`, JSON.stringify(data));
    } else if (val.op === 'reject') {
      const r = await fetchImpl(`${gateway}/api/crm/reject`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders({ includeReviewer: true }),
        },
        body: JSON.stringify({
          scenarioId: val.scenarioId,
          revision: val.revision,
          snapshot: val.snapshot,
          dispatchId: val.dispatchId,
          note: 'Rejected via Feishu Interactive Card 2.0',
        }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      finalStatus = 'rejected';
      console.log(`[card-listener] Rejected scenario ${val.scenarioId}`);
    }

    if (finalStatus && ev.message_id) {
      try {
        const st = loadState();
        const k = `${val.scenarioId}:rev${val.revision}`;
        if (st.pushed?.[k]) {
          st.pushed[k].resolvedAt = new Date().toISOString();
          st.pushed[k].resolvedStatus = finalStatus;
          saveState(st);
        }
      } catch {}
      const updatedCard = buildApprovalCard20(
        { id: val.scenarioId, name: val.title || 'CRM 提案', revision: val.revision, stagedDispatch: null, stagedDeck: null, wasOutbound: val.op === 'approve_send' || Boolean(val.dispatchId) },
        finalStatus,
      );
      await execFileImpl(
        'lark-cli',
        ['im', 'messages', 'patch', '--as', 'bot', '--params', JSON.stringify({ message_id: ev.message_id }), '--data', JSON.stringify({ content: JSON.stringify(updatedCard) })],
        { timeout: 20_000 },
      ).catch(err => console.error('[card-listener] card patch warning:', err.message));
    }
  } catch (err) {
    console.error('[card-listener] Action execution failed:', err instanceof Error ? err.message : String(err));
  }
}

async function runListen() {
  console.log('[card-listener] Starting lark-cli event consume card.action.trigger --as bot...');
  // Keep child stdin open (pipe without end) because lark-cli event consume treats stdin EOF as shutdown!
  const child = spawn('lark-cli', ['event', 'consume', 'card.action.trigger', '--as', 'bot'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: process.env,
  });
  const rl = createInterface({ input: child.stdout });
  rl.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) return;
    try {
      const ev = JSON.parse(trimmed);
      void handleCardCallbackEvent(ev);
    } catch {
      // ignore non-JSON line
    }
  });
  child.stderr.on('data', chunk => {
    process.stderr.write(chunk);
  });
  child.on('exit', code => {
    console.error(`[card-listener] lark-cli exited with code ${code}`);
    process.exit(code ?? 1);
  });
}

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= process.argv.length) return '';
  return String(process.argv[idx + 1] || '').trim();
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const dryRun = process.argv.includes('--dry-run');
  const onErr = err => {
    console.error(JSON.stringify({ status: 'error', message: err instanceof Error ? err.message : String(err) }, null, 2));
    process.exitCode = 1;
  };
  if (process.argv.includes('--listen')) {
    void runListen();
  } else if (process.argv.includes('--refresh-pending')) {
    runRefreshPending(dryRun).catch(onErr);
  } else if (process.argv.includes('--push-decisions-only')) {
    pushEligibleDecisions(loadState(),dryRun).then(decisions=>console.log(JSON.stringify({status:'ok',decisions},null,2))).catch(onErr);
  } else if (process.argv.includes('--test-card')) {
    runTestCard(dryRun).catch(onErr);
  } else if (process.argv.includes('--retire-card')) {
    runRetireCard(
      argValue('--retire-card'),
      argValue('--reason') || undefined,
      argValue('--title') || undefined,
      argValue('--subtitle') || undefined,
      dryRun,
    ).catch(onErr);
  } else {
    runPush(dryRun).catch(onErr);
  }
}
