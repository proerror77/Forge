#!/usr/bin/env node
/**
 * Cross-Ontology Business Commitment Bridge (PersonalLife -> MDNCompany)
 *
 * Reads active WORK-scoped or company-deliverable commitments captured inside
 * PersonalLife (127.0.0.1:4781, e.g. from personal WeChat chats where a friend
 * or prospect asks for a ManDoNothing company intro / Pitch Deck) and bridges
 * them idempotently into MDNCompany (127.0.0.1:4780):
 *   - Collateral / Intro / Pitch Deck / Proposal promises -> RequestSalesCollateral
 *     (automatically triggers GenerateTailoredPitchDeckWorkflow -> isolated Scenario + HTML preview)
 *   - Other active WORK commitments -> RecordEvidence (for company visibility)
 *
 * Pure PRIVATE personal commitments stay strictly inside PersonalLife.
 * Never dispatches external messages without human approval.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { organizationNames } from './organization-names.mjs';

const COMPANY_HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const PERSONAL_HOME = process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal');
const COMPANY_GATEWAY = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
const PERSONAL_GATEWAY = (process.env.MDN_PERSONAL_GATEWAY_URL || 'http://127.0.0.1:4781').replace(/\/+$/, '');
const DEFAULT_OWNER_PERSON_ID = process.env.MDN_OWNER_PERSON_ID || 'person-sonic';

const BUSINESS_SIGNAL_RE =
  /公司介绍|产品介绍|能力介绍|案例介绍|企业介绍|业务介绍|Pitch\s*Deck|pitch|deck|BP|PPT|能力单页|试点方案|报价方案|合作方案|ManDoNothing|Operation\s*Front|SOW|商机|客户提案/i;
const COLLATERAL_SIGNAL_RE =
  /公司介绍|产品介绍|能力介绍|案例介绍|企业介绍|介绍材料|介绍文档|Pitch\s*Deck|pitch|deck|BP|PPT|能力单页|试点方案|方案单页|简报|company\s*intro|capability\s*sheet/i;
const PERSONAL_EXCLUSION_RE =
  /给狗|宠物|保健品|买会员|Google\s*AI\s*Pro|家庭号|体检|看病|理发|家政|聚餐|旅游|机票|酒店/i;

function loadOperatorToken(homeDir) {
  const doc = JSON.parse(readFileSync(join(homeDir, 'tokens.json'), 'utf8'));
  const tok = doc?.tokens?.operator?.token;
  if (!tok) throw new Error(`Operator token missing in ${join(homeDir, 'tokens.json')}`);
  return tok;
}

async function queryObjects(gateway, token, type) {
  const res = await fetch(`${gateway}/ontology/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { type } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`${gateway} query(${type}) HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data.items ?? [];
}

async function applyAction(gateway, token, actionName, requestId, input) {
  const res = await fetch(`${gateway}/ontology/actions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: actionName, requestId, input }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { ok: res.ok, status: res.status, data };
}

function classifyCollateralKind(text) {
  if (/公司介绍|企业介绍|company\s*intro/i.test(text)) return 'company_intro';
  if (/能力介绍|能力单页|capability/i.test(text)) return 'capability_sheet';
  if (/试点|pilot|报价|proposal/i.test(text)) return 'pilot_proposal';
  if (/案例|case\s*study/i.test(text)) return 'case_study';
  return 'pitch_deck';
}

function detectLanguage(text) {
  const hasCjk = /[\u4e00-\u9fff]/.test(text);
  const hasLatinName = /\b[A-Z][a-z]{2,}\b/.test(text);
  if (hasCjk && hasLatinName) return 'bilingual';
  if (!hasCjk) return 'en';
  return 'zh';
}

function matchOrganizationAndOpportunity(text, orgs, opps) {
  const lower = text.toLowerCase();
  let matchedOrg = null;
  for (const org of orgs) {
    const names = organizationNames(org.properties)
      .filter(Boolean)
      .map(s => String(s).trim())
      .filter(s => s.length >= 2);
    if (names.some(n => lower.includes(n.toLowerCase()))) {
      matchedOrg = org;
      break;
    }
  }
  let matchedOpp = null;
  if (matchedOrg) {
    matchedOpp =
      opps.find(o => {
        const st = o.properties?.stage;
        if (['won', 'lost', 'archived'].includes(st)) return false;
        const name = String(o.properties?.name ?? '').toLowerCase();
        const orgName = String(matchedOrg.properties?.name ?? '').toLowerCase();
        return orgName.length >= 2 && name.includes(orgName);
      }) ?? null;
  }
  return { matchedOrg, matchedOpp };
}

function pickTemplateAsset(assets, collateralKind) {
  if (collateralKind === 'company_intro' || collateralKind === 'pitch_deck') {
    return (
      assets.find(a => a.ref.id === 'asset-sales-pitch-deck-v12-html') ||
      assets.find(a => a.properties?.assetKind === 'pitch_deck_template') ||
      assets.find(a => a.properties?.assetKind === 'sales_collateral') ||
      null
    );
  }
  if (collateralKind === 'capability_sheet') {
    return (
      assets.find(a => /capability/i.test(a.ref.id)) ||
      assets.find(a => a.properties?.assetKind === 'sales_collateral') ||
      null
    );
  }
  if (collateralKind === 'pilot_proposal') {
    return (
      assets.find(a => /pilot/i.test(a.ref.id)) ||
      assets.find(a => a.properties?.assetKind === 'sales_collateral') ||
      null
    );
  }
  return assets.find(a => a.properties?.assetKind === 'pitch_deck_template') || null;
}

export async function runBridge({ apply = false } = {}) {
  const companyToken = loadOperatorToken(COMPANY_HOME);
  const personalToken = loadOperatorToken(PERSONAL_HOME);

  const [commitments, existingColReqs, existingEvidence, orgs, opps, assets] = await Promise.all([
    queryObjects(PERSONAL_GATEWAY, personalToken, 'Commitment'),
    queryObjects(COMPANY_GATEWAY, companyToken, 'SalesCollateralRequest'),
    queryObjects(COMPANY_GATEWAY, companyToken, 'Evidence'),
    queryObjects(COMPANY_GATEWAY, companyToken, 'Organization'),
    queryObjects(COMPANY_GATEWAY, companyToken, 'Opportunity'),
    queryObjects(COMPANY_GATEWAY, companyToken, 'Asset'),
  ]);

  const activeWorkCommitments = commitments.filter(c => {
    const p = c.properties ?? {};
    if (!p.isOpen || p.status !== 'active') return false;
    const text = `${p.title ?? ''} ${p.deliverable ?? ''} ${p.fulfillmentCriteria ?? ''}`;
    if (PERSONAL_EXCLUSION_RE.test(text) && p.accessScope !== 'WORK') return false;
    return p.accessScope === 'WORK' || BUSINESS_SIGNAL_RE.test(text);
  });

  const existingColKeys = new Set([
    ...existingColReqs.map(r => r.properties?.requestKey).filter(Boolean),
    ...existingColReqs.map(r => r.ref?.id).filter(Boolean),
  ]);
  const existingEvTitles = new Set(existingEvidence.map(e => String(e.properties?.summary ?? '')).filter(Boolean));

  const planned = [];
  const skipped = [];
  const applied = [];
  const errors = [];

  for (const c of activeWorkCommitments) {
    const p = c.properties ?? {};
    const cid = c.ref.id;
    const shortHash = createHash('sha256').update(cid).digest('hex').slice(0, 14);
    const bridgeTag = `personal-bridge:${cid}`;
    const text = `${p.title ?? ''} ${p.deliverable ?? ''} ${p.fulfillmentCriteria ?? ''}`;
    const isCollateral = COLLATERAL_SIGNAL_RE.test(text);
    const { matchedOrg, matchedOpp } = matchOrganizationAndOpportunity(text, orgs, opps);

    if (isCollateral) {
      const requestKey = `bridge-${shortHash}`;
      if (existingColKeys.has(requestKey) || existingColKeys.has(`colreq-${requestKey}`)) {
        skipped.push({ commitmentId: cid, title: p.title, reason: 'already_bridged_collateral', requestKey });
        continue;
      }
      const collateralKind = classifyCollateralKind(text);
      const language = detectLanguage(text);
      const templateAsset = pickTemplateAsset(assets, collateralKind);
      const dueStr = p.dueAt ? `截止时间：${p.dueAt}` : '截止时间：本周内';
      const payload = {
        requestKey,
        name: `[跨本体承诺] ${String(p.title ?? '定制公司介绍').slice(0, 120)}`,
        collateralKind,
        targetIndustry: matchedOrg?.properties?.industry || '企业 AI 转型与 Agent 落地',
        painPointsSummary: [
          `来源：个人本体工作承诺桥接（${bridgeTag}）`,
          `承诺事项：${p.title ?? ''}`,
          `交付物：${p.deliverable ?? ''}`,
          p.fulfillmentCriteria ? `完成标准：${p.fulfillmentCriteria}` : null,
          dueStr,
          '注：来自个人微信/沟通渠道的工作承诺，已自动绑定至 MDNCompany 本体并进入定制材料生成 + Scenario 审批闭环。',
        ]
          .filter(Boolean)
          .join('\n'),
        language,
        deliveryChannel: 'manual',
        ownerPerson: { type: 'Person', id: DEFAULT_OWNER_PERSON_ID },
        ...(matchedOrg ? { organization: matchedOrg.ref } : {}),
        ...(matchedOpp ? { opportunity: matchedOpp.ref } : {}),
        ...(templateAsset ? { templateAsset: templateAsset.ref } : {}),
        dataScope: 'company_internal',
      };
      planned.push({
        commitmentId: cid,
        action: 'RequestSalesCollateral',
        requestKey,
        collateralKind,
        language,
        matchedOrg: matchedOrg?.properties?.name ?? null,
        title: p.title,
      });
      if (apply) {
        const res = await applyAction(
          COMPANY_GATEWAY,
          companyToken,
          'RequestSalesCollateral',
          `bridge-colreq-${shortHash}`,
          payload,
        );
        if (res.ok) {
          applied.push({ commitmentId: cid, action: 'RequestSalesCollateral', requestKey, result: res.data });
        } else if (res.status === 409) {
          skipped.push({ commitmentId: cid, title: p.title, reason: 'already_bridged_409', requestKey });
        } else {
          errors.push({ commitmentId: cid, action: 'RequestSalesCollateral', status: res.status, data: res.data });
        }
      }
    } else {
      const alreadyExists = [...existingEvTitles].some(s => s.includes(bridgeTag));
      if (alreadyExists) {
        skipped.push({ commitmentId: cid, title: p.title, reason: 'already_bridged_evidence' });
        continue;
      }
      planned.push({
        commitmentId: cid,
        action: 'RecordEvidence',
        title: p.title,
        matchedOrg: matchedOrg?.properties?.name ?? null,
      });
      if (apply) {
        const evPayload = {
          kind: 'note',
          title: `[跨本体工作承诺] ${String(p.title ?? '工作承诺').slice(0, 160)}`,
          summary: `${p.deliverable ?? p.title ?? ''}（${bridgeTag}${p.dueAt ? `，截止 ${p.dueAt}` : ''}）`,
          occurredAt: p.recordedAt || new Date().toISOString(),
          sourceSystem: 'personal_life_bridge',
          sourceRef: bridgeTag,
          dataScope: 'company_internal',
          ...(matchedOrg ? { organization: matchedOrg.ref } : {}),
          ...(matchedOpp ? { opportunity: matchedOpp.ref } : {}),
        };
        const res = await applyAction(
          COMPANY_GATEWAY,
          companyToken,
          'RecordEvidence',
          `bridge-ev-${shortHash}`,
          evPayload,
        );
        if (res.ok) {
          applied.push({ commitmentId: cid, action: 'RecordEvidence', result: res.data });
        } else if (res.status === 409) {
          skipped.push({ commitmentId: cid, title: p.title, reason: 'already_bridged_409' });
        } else {
          errors.push({ commitmentId: cid, action: 'RecordEvidence', status: res.status, data: res.data });
        }
      }
    }
  }

  return {
    status: errors.length === 0 ? 'ok' : 'partial',
    mode: apply ? 'apply' : 'dry-run',
    scannedCommitments: commitments.length,
    activeWorkCommitments: activeWorkCommitments.length,
    plannedCount: planned.length,
    appliedCount: applied.length,
    skippedCount: skipped.length,
    errorCount: errors.length,
    planned,
    applied,
    skipped,
    errors,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const apply = process.argv.includes('--apply');
  runBridge({ apply })
    .then(res => {
      console.log(JSON.stringify(res, null, 2));
      if (res.errorCount > 0) process.exitCode = 1;
    })
    .catch(err => {
      console.error(JSON.stringify({ status: 'error', message: err instanceof Error ? err.message : String(err) }, null, 2));
      process.exitCode = 1;
    });
}
