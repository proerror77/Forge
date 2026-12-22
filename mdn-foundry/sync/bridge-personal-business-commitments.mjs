#!/usr/bin/env node
/**
 * Cross-Ontology Business Commitment Bridge (PersonalLife -> MDNCompany)
 *
 * Reads only active WORK-scoped commitments captured inside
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

const COLLATERAL_SIGNAL_RE =
  /公司介绍|产品介绍|能力介绍|案例介绍|企业介绍|介绍材料|介绍文档|Pitch\s*Deck|pitch|deck|BP|PPT|能力单页|试点方案|方案单页|简报|company\s*intro|capability\s*sheet/i;
function loadOperatorToken(homeDir) {
  const doc = JSON.parse(readFileSync(join(homeDir, 'tokens.json'), 'utf8'));
  const tok = doc?.tokens?.operator?.token;
  if (!tok) throw new Error(`Operator token missing in ${join(homeDir, 'tokens.json')}`);
  return tok;
}

class BridgeError extends Error {}

function gatewayClient(url, home, fetcher, tokenFor, budget, metrics) {
  let token;
  async function send(path, body, timeout) {
    if (budget.aborted) throw new BridgeError('bridge_budget_exhausted');
    try { token ??= tokenFor(home); } catch { throw new BridgeError('bridge_auth_unavailable'); }
    return fetcher(url + path, {
      method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.any([budget, AbortSignal.timeout(timeout)]),
    });
  }

  async function page(query) {
    const { type } = query;
    for (let attempt = 0; ; attempt++) {
      const started = Date.now();
      let reason;
      try {
        metrics.requests++;
        // The resident Gateway has stalled for 87 s under host load. Keep
        // the first request alive through that stall instead of stacking reads.
        const res = await send('/ontology/query', { query }, 120_000);
        if (res.ok) {
          const data = await res.json();
          if (!Array.isArray(data?.items) || data.items.some(r => !r?.ref?.id || !r.properties))
            throw new BridgeError(`query_${type}_invalid_response`);
          return data;
        }
        await res.body?.cancel().catch(() => {});
        reason = 'http_' + res.status;
        if (![408, 429, 500, 502, 503, 504].includes(res.status)) throw new BridgeError(`query_${type}_${reason}`);
      } catch (error) {
        if (error instanceof BridgeError) throw error;
        reason = error.name === 'TimeoutError' ? 'timeout' : 'read_failed';
      } finally {
        metrics.elapsedMs[type] = (metrics.elapsedMs[type] ?? 0) + Date.now() - started;
      }
      if (attempt || budget.aborted) throw new BridgeError(`query_${type}_${reason}`);
      metrics.retries++;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  }

  async function query(type, where) {
    const items = [], cursors = new Set(), ids = new Set();
    let cursor;
    do {
      const data = await page({ type, where, limit: 100, cursor });
      for (const row of data.items) {
        if (ids.has(row.ref.id)) throw new BridgeError(`query_${type}_duplicate_row`);
        ids.add(row.ref.id);
        items.push(row);
      }
      cursor = data.nextCursor ?? data.cursor;
      if (cursor && (typeof cursor !== 'string' || !data.items.length || cursors.has(cursor) || cursors.size >= 999))
        throw new BridgeError(`query_${type}_bad_pagination`);
      cursors.add(cursor);
    } while (cursor);
    return items;
  }

  async function write(action, requestId, input) {
    // Never replay an action on timeout. The deterministic object is read back separately.
    try {
      const res = await send('/ontology/actions', { action, requestId, input }, 45_000);
      await res.body?.cancel().catch(() => {});
      return { ok: res.ok, status: res.status };
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      return { ok: false, status: 0 };
    }
  }
  return { query, write };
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

export async function runBridge({ apply = false, fetcher = fetch, tokenFor = loadOperatorToken } = {}) {
  const metrics = { requests: 0, retries: 0, elapsedMs: {} };
  const budget = AbortSignal.timeout(480_000);
  const company = gatewayClient(COMPANY_GATEWAY, COMPANY_HOME, fetcher, tokenFor, budget, metrics);
  const personal = gatewayClient(PERSONAL_GATEWAY, PERSONAL_HOME, fetcher, tokenFor, budget, metrics);
  const commitments = await personal.query('Commitment', { isOpen: true, status: 'active', accessScope: 'WORK' });

  const activeWorkCommitments = commitments.filter(c => {
    const p = c.properties ?? {};
    // A keyword is not authorization to export a personal record.
    return p.isOpen === true && p.status === 'active' && p.accessScope === 'WORK';
  });

  // Fetch each index at most once and only for the relevant branch. Older
  // evidence uses the bridge tag in summary instead of a deterministic ID.
  let existingColReqs, existingEvidence, orgs, opps, assets;
  async function match(text) {
    orgs ??= await company.query('Organization');
    const first = matchOrganizationAndOpportunity(text, orgs, []);
    if (!first.matchedOrg) return first;
    opps ??= await company.query('Opportunity');
    return matchOrganizationAndOpportunity(text, orgs, opps);
  }
  const evidenceMatches = (e, tag) => e.properties.sourceSystem === 'personal_life_bridge' &&
    (e.properties.sourceRef ? e.properties.sourceRef === tag :
      String(e.properties.summary ?? '').includes(`（${tag}）`) ||
      String(e.properties.summary ?? '').includes(`（${tag}，`));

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


    if (isCollateral) {
      const requestKey = `bridge-${shortHash}`;
      existingColReqs ??= await company.query('SalesCollateralRequest');
      const colId = `colreq-${requestKey}`;
      const prior = existingColReqs.filter(r =>
        [r.ref.id, r.properties.requestKey].some(k => k === requestKey || k === colId));
      if (prior.length) {
        if (prior.length !== 1 || !prior[0].properties.painPointsSummary?.includes(`（${bridgeTag}）`)) {
          errors.push({ commitmentId: cid, action: 'RequestSalesCollateral', reason: 'source_conflict' });
          continue;
        }
        skipped.push({ commitmentId: cid, title: p.title, reason: 'already_bridged_collateral', requestKey });
        continue;
      }
      const { matchedOrg, matchedOpp } = await match(text);
      assets ??= await company.query('Asset');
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
        await record('RequestSalesCollateral', `bridge-colreq-${shortHash}`, payload,
          'SalesCollateralRequest', colId, { commitmentId: cid, requestKey });
      }
    } else {
      const evidenceId = `bridge-ev-${shortHash}`;
      existingEvidence ??= await company.query('Evidence', { sourceSystem: 'personal_life_bridge' });
      const prior = existingEvidence.filter(e => e.ref.id === evidenceId || evidenceMatches(e, bridgeTag));
      if (prior.length) {
        if (prior.length !== 1 || !evidenceMatches(prior[0], bridgeTag)) {
          errors.push({ commitmentId: cid, action: 'RecordEvidence', reason: 'source_conflict' });
          continue;
        }
        skipped.push({ commitmentId: cid, title: p.title, reason: 'already_bridged_evidence' });
        continue;
      }
      const { matchedOrg, matchedOpp } = await match(text);
      planned.push({
        commitmentId: cid,
        action: 'RecordEvidence',
        title: p.title,
        matchedOrg: matchedOrg?.properties?.name ?? null,
      });
      const sourceAt = [p.recordedAt, p.updatedAt].find(value =>
        typeof value === 'string' && Number.isFinite(Date.parse(value)),
      );
      if (!sourceAt) {
        errors.push({ commitmentId: cid, action: 'RecordEvidence', reason: 'missing_source_timestamp' });
        continue;
      }
      if (apply) {
        const occurredAt = new Date(sourceAt).toISOString();
        const evPayload = {
          id: evidenceId,
          name: `[跨本体工作承诺] ${String(p.title || '工作承诺').slice(0, 160)}`,
          kind: 'internal_verification',
          occurredAt,
          sourceSystem: 'personal_life_bridge',
          sourceRef: bridgeTag,
          sourceVersion: `personal-commitment-v1:${shortHash}:${occurredAt}`,
          confirmationState: 'provisional',
          ...(matchedOrg ? { organization: matchedOrg.ref } : {}),
          ...(matchedOpp ? { opportunity: matchedOpp.ref } : {}),
        };
        await record('RecordEvidence', evidenceId, evPayload, 'Evidence', evidenceId, { commitmentId: cid });
      }
    }
  }

  async function record(action, requestId, input, type, id, meta) {
    const { ok, status } = await company.write(action, requestId, input);
    const result = { ...meta, action, status };
    if (!ok && status !== 409 && status !== 0) {
      errors.push({ ...result, reason: 'action_rejected' });
      return;
    }
    const rows = await company.query(type, { id });
    const row = rows[0];
    const matches = rows.length === 1 && row.ref.id === id && (type === 'Evidence'
      ? row.properties.sourceSystem === input.sourceSystem && row.properties.sourceRef === input.sourceRef
      : row.properties.painPointsSummary?.includes(`（personal-bridge:${meta.commitmentId}）`));
    if (!matches) errors.push({ ...result, reason: 'readback_unverified' });
    else if (status === 409) skipped.push({ ...result, reason: 'already_bridged_409_verified' });
    else applied.push({ ...result, verified: true });
  }

  return {
    metrics,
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
      const { planned, applied, skipped, errors, ...summary } = res;
      console.log(JSON.stringify({ ...summary, failures: errors.map(({ action, reason, status }) =>
        ({ action, reason, status })) }, null, 2));
      if (res.errorCount > 0) process.exitCode = 1;
    })
    .catch(err => {
      console.error(JSON.stringify({ status: 'error', message: err instanceof BridgeError ? err.message : 'bridge_failed' }, null, 2));
      process.exitCode = 1;
    });
}
