/**
 * MDNCompany Unified CRM Console & Approval API
 *
 * Mounted loopback-only on 127.0.0.1:4780 alongside Foundry Gateway.
 * Security model:
 *   - Strict loopback remote IP + loopback Host + Origin / Sec-Fetch-Site / Referer validation
 *   - Constant-time Bearer token verification (crypto.timingSafeEqual) on ALL /api/crm/* routes
 *   - Zero dual-identity collapse: operator and reviewer credentials are strictly separated;
 *     the API never injects revToken on behalf of an unauthenticated or operator-only caller.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createCrmAuthController } from './crm-console-auth.mjs';

const decisionCardsUrl = existsSync(new URL('./sync/feishu-decision-cards.mjs', import.meta.url))
  ? new URL('./sync/feishu-decision-cards.mjs', import.meta.url)
  : new URL('../sync/feishu-decision-cards.mjs', import.meta.url);
const { decisionHandler } = await import(decisionCardsUrl.href);

export function constantTimeTokenEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function extractBearerToken(headerValue) {
  if (typeof headerValue !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match ? match[1] : null;
}

function isLoopbackAddress(ip) {
  const normalized = String(ip ?? '');
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === '::ffff:127.0.0.1';
}

function buildAllowedLoopbackSets(port) {
  const p = Number(port);
  const hosts = new Set();
  const origins = new Set();
  if (Number.isInteger(p) && p > 0) {
    hosts.add(`127.0.0.1:${p}`);
    hosts.add(`localhost:${p}`);
    hosts.add(`[::1]:${p}`);
    origins.add(`http://127.0.0.1:${p}`);
    origins.add(`http://localhost:${p}`);
    origins.add(`http://[::1]:${p}`);
  }
  if (p === 80) {
    hosts.add('127.0.0.1');
    hosts.add('localhost');
    hosts.add('[::1]');
    origins.add('http://127.0.0.1');
    origins.add('http://localhost');
    origins.add('http://[::1]');
  }
  return { hosts, origins };
}

function assertLoopback(req, res, next) {
  if (isLoopbackAddress(req.socket?.remoteAddress)) {
    return next();
  }
  return res.status(403).json({ error: 'CRM Console API is strictly loopback-only' });
}

function createLoopbackHostAndOriginGuard(configuredPort, { allowTopLevelNavigate = false } = {}) {
  return function assertLoopbackHostAndOrigin(req, res, next) {
    const effectivePort = Number(configuredPort) || Number(req.socket?.localPort);
    const { hosts, origins } = buildAllowedLoopbackSets(effectivePort);

    const hostHeader = String(req.get('host') || '').trim().toLowerCase();
    if (!hostHeader || !hosts.has(hostHeader)) {
      return res.status(403).json({ error: 'Forbidden: non-loopback Host header' });
    }

    if (allowTopLevelNavigate && req.method === 'GET') {
      return next();
    }

    const originHeader = req.get('origin');
    if (originHeader !== undefined) {
      const normalizedOrigin = String(originHeader).trim().toLowerCase();
      if (!normalizedOrigin || !origins.has(normalizedOrigin)) {
        return res.status(403).json({ error: 'Forbidden: cross-origin request rejected' });
      }
    }

    const secFetchSite = req.get('sec-fetch-site');
    if (secFetchSite !== undefined) {
      const normalizedSite = String(secFetchSite).trim().toLowerCase();
      if (normalizedSite !== 'same-origin' && normalizedSite !== 'none') {
        return res.status(403).json({ error: 'Forbidden: cross-site browser request rejected' });
      }
    }

    const refererHeader = req.get('referer');
    if (refererHeader !== undefined && String(refererHeader).trim() !== '') {
      let refererOrigin = '';
      try {
        refererOrigin = new URL(String(refererHeader).trim()).origin.toLowerCase();
      } catch {
        return res.status(403).json({ error: 'Forbidden: malformed Referer header' });
      }
      if (!origins.has(refererOrigin)) {
        return res.status(403).json({ error: 'Forbidden: cross-origin Referer rejected' });
      }
    }

    return next();
  };
}

function setApiSecurityHeaders(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
}

import { loadContactRoutingVault, upsertVaultContact } from './lib/contact-routing-vault.mjs';

function loadVault(vaultPath) {
  return loadContactRoutingVault(vaultPath);
}

function scenarioDispatch(diff) {
  const obj = diff.objects?.find(o => (o.ref?.type ?? o.type) === 'ExternalDispatch');
  if (obj) return { id: obj.ref?.id ?? obj.id, properties: obj.after ?? obj.properties };
}

const mailConnectors = ['feishu_mail', 'gws_gmail'];
const mailOperations = ['mail_send', 'mail_draft'];

function matchesDispatchPreview(row, id, revision) {
  return Number.isSafeInteger(revision) && revision > 0 && row?.ref?.id === id && row.revision === revision;
}

function matchesStagedDispatch(row, staged) {
  const expected = staged.properties;
  const actual = row.properties;
  return row.ref?.id === staged.id && Number.isSafeInteger(row.revision) && row.revision > 0 &&
    typeof expected?.payloadJson === 'string' && actual?.payloadJson === expected.payloadJson &&
    actual.targetSummary === expected.targetSummary && actual.status === expected.status &&
    actual.connector === expected.connector && actual.operation === expected.operation;
}

function validDispatchRequest(props, body, mode) {
  const { editedConnector, editedOperation, editedPayload } = body;
  const edits = ['editedConnector', 'editedOperation', 'editedPayload'].some(key => Object.hasOwn(body, key));
  if (mode === 'merge_only' || !props) return !edits;
  if (!props.connector || !props.operation) return false;
  const mail = mailConnectors.includes(props.connector);
  if (mail !== mailOperations.includes(props.operation)) return false;
  // 保留旧飞书卡片和独立派发按原动作审批的入口，禁止通过邮件编辑器改写非邮件动作。
  if (!mail) return !edits && mode === 'send' && (!body.scenarioId || (body.dispatchId && body.mode === 'send'));
  if (editedConnector !== undefined && !mailConnectors.includes(editedConnector)) return false;
  if (editedOperation !== undefined && editedOperation !== (mode === 'draft' ? 'mail_draft' : 'mail_send')) return false;
  if (editedPayload === undefined) return true;
  return editedPayload && typeof editedPayload === 'object' && !Array.isArray(editedPayload) &&
    Object.entries(editedPayload).every(([key, value]) => key === 'to'
      ? Array.isArray(value) && value.every(address => typeof address === 'string')
      : ['subject', 'body'].includes(key) && typeof value === 'string');
}

function reviewConflicts(diff) {
  return Array.isArray(diff.conflicts) ? diff.conflicts.length > 0 : Boolean(diff.conflicts);
}

// 只使用本次审阅身份获准查看的经验，不回传历史判断、指标或匹配上下文。
function reviewMemory(diff) {
  const memory = diff.decisionMemory;
  const name = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9]{0,79}$/.test(value);
  if (!name(memory?.policy) || !name(memory.decisionType) || !Array.isArray(memory.prior)) return;
  const prior = [];
  for (const item of memory.prior) {
    if (item?.decision?.type !== memory.decisionType || typeof item.decision.id !== 'string' ||
        !item.decision.id || item.decision.id.length > 200 ||
        typeof item.version !== 'string' || !/^[a-f0-9]{64}$/.test(item.version) ||
        !['supported', 'refuted', 'insufficient'].includes(item.assessment) ||
        typeof item.lesson !== 'string' || typeof item.appliesWhen !== 'string') continue;
    const { decision: { type, id }, version, assessment, lesson, appliesWhen } = item;
    prior.push({ decision: { type, id }, version, assessment, lesson, appliesWhen });
  }
  return { policy: memory.policy, prior };
}

function approvalJudgment(input, memory) {
  const fields = ['reason', 'alternative', 'rejectedBecause'];
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !fields.includes(key) && key !== 'adoptedLesson')) return;
  const judgment = {};
  for (const key of fields) {
    if (typeof input[key] !== 'string' || !input[key].trim() || input[key].trim().length > 1000) return;
    judgment[key] = input[key].trim();
  }
  if (Object.hasOwn(input, 'adoptedLesson')) {
    const ref = input.adoptedLesson;
    const current = memory.prior.find(item => item.assessment !== 'insufficient' &&
      item.version === ref?.version && item.decision.type === ref?.decision?.type &&
      item.decision.id === ref?.decision?.id);
    if (!current) return;
    judgment.adoptedLesson = { decision: current.decision, version: current.version };
  }
  return judgment;
}

export function mountCrmConsoleRoutes(app, { homeDir, port, tokensDoc, express, fetchImpl = fetch, ownerFeishuUserId, sendFeishuCard }) {
  const baseUrl = `http://127.0.0.1:${port}`;
  const opToken = typeof tokensDoc?.tokens?.operator?.token === 'string' ? tokensDoc.tokens.operator.token : '';
  const revToken = typeof tokensDoc?.tokens?.['operator-reviewer']?.token === 'string'
    ? tokensDoc.tokens['operator-reviewer'].token
    : '';
  const distinctReviewerConfigured = Boolean(opToken && revToken && !constantTimeTokenEqual(opToken, revToken));
  const vaultPath = join(homeDir, 'state', 'contact-routing-vault.json');
  const htmlPath = join(homeDir, 'runtime', 'crm-console.html');
  const assertLoopbackHostAndOrigin = createLoopbackHostAndOriginGuard(port);
  const assertHtmlNavigationHost = createLoopbackHostAndOriginGuard(port, { allowTopLevelNavigate: true });
  const owner = ownerFeishuUserId ?? process.env.MDN_SELF_FEISHU_USER_ID ?? '';

  function sendUnauthorized(res, message = 'Authentication required') {
    res.setHeader('WWW-Authenticate', 'Bearer realm="mdn-crm-console"');
    return res.status(401).json({ error: message });
  }

  function verifyOperatorToken(token) {
    return Boolean(token && opToken && constantTimeTokenEqual(token, opToken));
  }

  function verifyReviewerToken(token) {
    return Boolean(distinctReviewerConfigured && token && constantTimeTokenEqual(token, revToken));
  }

  const authCtrl = createCrmAuthController({
    homeDir,
    port,
    distinctReviewerConfigured,
    verifyOperatorToken,
    verifyReviewerToken,
    ownerFeishuUserId: owner,
    ...(sendFeishuCard ? { sendFeishuCard } : {}),
  });

  function requireBearerOnlyOperatorAuth(req, res) {
    const primary = extractBearerToken(req.get('authorization'));
    if (!primary) {
      sendUnauthorized(res, 'Missing or malformed Bearer token');
      return null;
    }
    if (verifyOperatorToken(primary)) {
      return primary;
    }
    if (verifyReviewerToken(primary)) {
      res.status(403).json({ error: 'Forbidden: operator credential required for this route' });
      return null;
    }
    sendUnauthorized(res, 'Invalid Bearer token');
    return null;
  }

  function requireOperatorAuth(req, res) {
    if (req.get('authorization') !== undefined) {
      return requireBearerOnlyOperatorAuth(req, res);
    }
    const cookieSess = authCtrl.verifyCookieSession(req);
    if (cookieSess?.csrfBlocked) {
      res.status(403).json({ error: 'Forbidden: missing X-CRM-Session header' });
      return null;
    }
    if (cookieSess?.operator && opToken) {
      return opToken;
    }
    sendUnauthorized(res, 'Missing or malformed Bearer token');
    return null;
  }

  function extractVerifiedOptionalReviewer(req, res) {
    const rawHeader = req.get('x-reviewer-authorization');
    if (rawHeader !== undefined && String(rawHeader).trim() !== '') {
      const candidate = extractBearerToken(rawHeader);
      if (!candidate || !verifyReviewerToken(candidate)) {
        res.status(403).json({ error: 'Forbidden: invalid reviewer credential in X-Reviewer-Authorization' });
        return { present: true, token: null, ok: false };
      }
      return { present: true, token: candidate, ok: true };
    }
    if (req.get('authorization') === undefined) {
      const cookieSess = authCtrl.verifyCookieSession(req);
      if (cookieSess && !cookieSess.csrfBlocked && cookieSess.reviewer && revToken) {
        return { present: true, token: revToken, ok: true };
      }
    }
    return { present: false, token: null, ok: true };
  }

  function resolveDualOrSingleAuth(req, res, { needOperator, needReviewer }) {
    if (req.get('authorization') === undefined) {
      const cookieSess = authCtrl.verifyCookieSession(req);
      if (cookieSess?.csrfBlocked) {
        res.status(403).json({ error: 'Forbidden: missing X-CRM-Session header' });
        return null;
      }
      if (cookieSess) {
        const verifiedOpToken = cookieSess.operator && opToken ? opToken : null;
        const verifiedRevToken = cookieSess.reviewer && revToken ? revToken : null;
        if (needOperator && !verifiedOpToken) {
          res.status(403).json({ error: 'Forbidden: operator credential required' });
          return null;
        }
        if (needReviewer && !verifiedRevToken) {
          res.status(403).json({ error: 'Forbidden: distinct reviewer credential required' });
          return null;
        }
        return { verifiedOpToken, verifiedRevToken };
      }
    }

    const primary = extractBearerToken(req.get('authorization'));
    if (!primary) {
      sendUnauthorized(res, 'Missing or malformed Bearer token');
      return null;
    }
    const primaryIsOp = verifyOperatorToken(primary);
    const primaryIsRev = verifyReviewerToken(primary);
    if (!primaryIsOp && !primaryIsRev) {
      sendUnauthorized(res, 'Invalid Bearer token');
      return null;
    }

    const reviewerHeader = extractVerifiedOptionalReviewer(req, res);
    if (!reviewerHeader.ok) return null;

    const verifiedOpToken = primaryIsOp ? primary : null;
    const verifiedRevToken = reviewerHeader.token || (primaryIsRev ? primary : null);

    if (needOperator && !verifiedOpToken) {
      res.status(403).json({ error: 'Forbidden: operator credential required in Authorization header' });
      return null;
    }
    if (needReviewer && !verifiedRevToken) {
      res.status(403).json({
        error: 'Forbidden: reviewer credential required in X-Reviewer-Authorization (or Authorization for reviewer-only actions)',
      });
      return null;
    }
    return { verifiedOpToken, verifiedRevToken };
  }

  function requireAnyOwnerAuth(req, res, { operatorOnlyAllowed = false } = {}) {
    if (operatorOnlyAllowed) {
      return Boolean(requireOperatorAuth(req, res));
    }
    return Boolean(resolveDualOrSingleAuth(req, res, { needOperator: true, needReviewer: true }));
  }

  async function gw(path, body, callerToken, timeout = 30_000) {
    if (!callerToken) {
      const err = new Error('Missing verified caller token for gateway call');
      err.httpStatus = 401;
      throw err;
    }
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${callerToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (!res.ok) {
      const err = new Error(`${path} HTTP ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
      err.httpStatus = res.status;
      err.payload = data;
      throw err;
    }
    return data;
  }

  app.get('/crm-console', assertLoopback, assertHtmlNavigationHost, (_req, res) => {
    if (!existsSync(htmlPath)) {
      return res.status(404).send('crm-console.html not found');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    );
    res.send(readFileSync(htmlPath, 'utf8'));
  });

  app.use('/api/crm', assertLoopback, assertLoopbackHostAndOrigin, setApiSecurityHeaders, express.json({ limit: '2mb' }));
  authCtrl.mountAuthRoutes(app, { requireAnyOwnerAuth });

  // Only the existing local Feishu callback relay may submit this route.
  // The card binding, owner, revision and graph result are verified independently.
  app.post('/api/crm/decision-card', async (req, res) => {
    const verifiedOpToken = requireBearerOnlyOperatorAuth(req, res);
    if (!verifiedOpToken) return;
    const { key, disposition, operatorId, messageId, chatId } = req.body ?? {};
    if (!/^om_[A-Za-z0-9]+$/.test(messageId || '') || !/^oc_[A-Za-z0-9]+$/.test(chatId || '')) {
      return res.sendStatus(400);
    }
    const confirmations = new Map();
    const handleDecision = decisionHandler({
      owner,
      getBinding: bindingKey => JSON.parse(readFileSync(join(homeDir, 'state', 'feishu-review-cards.json'), 'utf8')).decisions?.[bindingKey],
      readObject: object => gw('/ontology/services/read_object', { object }, verifiedOpToken),
      invokeAction: (action, input, requestId) => gw('/ontology/actions', { action, input, requestId }, verifiedOpToken),
      patch: async (msgId, card) => { confirmations.set(msgId, card); },
    });
    try {
      const state = await handleDecision(
        { type: 'card.action.trigger', operator_id: operatorId, message_id: messageId, chat_id: chatId },
        { op: 'mdn_decision_disposition', key, disposition },
      );
      const card = state === 'confirmed' ? confirmations.get(messageId) : null;
      return res.json({ state, ...(card ? { card } : {}) });
    } catch {
      return res.status(502).json({ state: 'unconfirmed' }); // never disclose provider errors or private fields in cards
    }
  });

  async function pendingScenariosFor(reviewerToken) {
    const reviews = new Map();
    for (let page = 1; ; page++) {
      const result = await gw('/ontology/services/pending_scenario_reviews', { page }, reviewerToken);
      if (!Array.isArray(result?.items)) throw new Error('Invalid pending reviews response');
      for (const review of result.items) reviews.set(review.id, review);
      if (result.nextPage == null) return { items: [...reviews.values()] };
      if (result.nextPage !== page + 1 || page >= 1000) throw new Error('Invalid pending reviews cursor');
    }
  }

  async function findWorkflowRunIdForScenario(scenarioId) {
    if (!scenarioId) return null;
    try {
      const watchPath = join(homeDir, 'state', 'crm-approval-watch.json');
      if (existsSync(watchPath)) {
        const watchDoc = JSON.parse(readFileSync(watchPath, 'utf8'));
        for (const [key, r] of Object.entries(watchDoc?.records ?? {})) {
          if (r?.scenario === scenarioId && r?.state === 'waiting-approval') {
            return r.id || key;
          }
        }
      }
    } catch {}
    try {
      const approvalWatchUrl = existsSync(new URL('./sync/crm-approval-watch.mjs', import.meta.url))
        ? new URL('./sync/crm-approval-watch.mjs', import.meta.url)
        : null;
      const envPath = join(homeDir, 'env');
      if (approvalWatchUrl && existsSync(envPath)) {
        const { parseEnv } = await import('node:util');
        const { readProposals } = await import(approvalWatchUrl.href);
        const envVars = { ...parseEnv(readFileSync(envPath, 'utf8')), ...process.env };
        const { rows } = await readProposals(envVars);
        const hit = (rows ?? []).find(r => r.scenario === scenarioId && r.state === 'waiting-approval');
        if (hit?.id) return hit.id;
      }
    } catch {}
    return null;
  }

  // 值班线程与卡片的已拒绝名单都必须读完所有可见页。
  async function allDashboardItems(token, query) {
    const items = new Map();
    const cursors = new Set();
    let cursor;
    do {
      const page = await gw('/ontology/query', { query: { ...query, limit: 100, cursor } }, token);
      if (!Array.isArray(page?.items)) throw new Error('Invalid dashboard response');
      for (const item of page.items) {
        const id = item?.ref?.id ?? item?.properties?.id;
        if (typeof id !== 'string' || !id) throw new Error('Missing dashboard object ID');
        items.set(id, item);
      }
      cursor = page.nextCursor ?? page.cursor;
      if (cursor == null) break;
      if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || cursors.size >= 99)
        throw new Error('Invalid dashboard cursor');
      cursors.add(cursor);
    } while (cursor);
    return { items: [...items.values()] };
  }

  function approvalWatch(activeThreads) {
    const path = join(homeDir, 'state', 'crm-approval-watch.json');
    if (!existsSync(path)) return null;
    const watch = JSON.parse(readFileSync(path, 'utf8'));
    const items = Object.values(watch.records).filter(item => item.reason && (
      item.state !== 'expired' || Date.parse(item.updated) >= Date.now() - 7 * 86400000
    )).map(({ id, workflow, assignedTo, reason, deadline, hasCard }) =>
      ({ id, workflow, assignedTo, reason, deadline, hasCard }));
    const queue = watch.outreach;
    let outreach = null;
    if (queue?.owner && queue.owner === tokensDoc.tokens.operator.owner &&
        queue.reviewer && queue.reviewer === tokensDoc.tokens['operator-reviewer'].owner && queue.reviewer !== queue.owner) {
      const byId = new Map(queue.items.map(item => [item.threadId, item]));
      outreach = activeThreads.filter(thread => thread.replyState === 'follow_up_due').map(({ id }) => {
        const record = byId.get(id);
        if (!record) return { threadId: id, state: 'not_checked' };
        const { state, runId, active, hasDispatch, dispatched } = record;
        return { threadId: id, state, runId, active, hasDispatch, dispatched };
      });
    }
    return { checkedAt: watch.checkedAt, items, counts: watch.counts, outreach };
  }

  app.get('/api/crm/dashboard', async (req, res) => {
    const verifiedOpToken = requireOperatorAuth(req, res);
    if (!verifiedOpToken) return;
    const reviewerAuth = extractVerifiedOptionalReviewer(req, res);
    if (!reviewerAuth.ok) return;
    const reviewsOnly = req.query.view === 'pendingReviews';
    if (reviewsOnly && !reviewerAuth.token) {
      return res.status(403).json({ error: 'Forbidden: distinct reviewer credential required' });
    }

    try {
      const rejected = { type: 'OntologyScenario', where: { reviewStatus: 'rejected' } };
      const [
        pendingScenarios,
        rejectedScenariosRes,
        orgsRes,
        oppsRes,
        threadsRes,
        decisionsRes,
        dispatchesRes,
        collateralRes,
        rulesRes,
        reviewsRes,
        notifsRes,
      ] = await Promise.all([
        reviewerAuth.token
          ? pendingScenariosFor(reviewerAuth.token)
          : Promise.resolve({ items: [] }),
        reviewsOnly ? allDashboardItems(verifiedOpToken, rejected) : reviewerAuth.token
          ? gw('/ontology/query', { query: rejected }, verifiedOpToken).catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] }),
        ...(reviewsOnly ? [] : [
          gw('/ontology/query', { query: { type: 'Organization' } }, verifiedOpToken),
          gw('/ontology/query', { query: { type: 'Opportunity' } }, verifiedOpToken),
          allDashboardItems(verifiedOpToken, {
            type: 'OutreachThread',
            select: ['channel', 'peerLabel', 'subject', 'replyState', 'direction', 'lastOutboundAt', 'lastInboundAt',
              'followUpAttemptCount', 'nextFollowUpAt'],
          }),
          gw('/ontology/query', { query: { type: 'Decision', where: { status: 'pending' } } }, verifiedOpToken),
          gw('/ontology/query', { query: { type: 'ExternalDispatch' } }, verifiedOpToken),
          gw('/ontology/query', { query: { type: 'SalesCollateralRequest' } }, verifiedOpToken),
          gw('/ontology/services/rules', {}, verifiedOpToken),
          gw('/ontology/services/machinery_reviews', {}, verifiedOpToken),
          gw('/ontology/services/process_notifications', { unread: true, limit: 30 }, verifiedOpToken),
        ]),
      ]);

      // Enrich pending Scenarios ONLY when caller explicitly supplied a verified reviewer credential
      const rejectedScenarioIds = new Set(
        (rejectedScenariosRes?.items ?? [])
          .map(s => s?.ref?.id ?? s?.properties?.id)
          .filter(Boolean),
      );
      const enrichedReviews = [];
      const unavailableReviewIds = [];
      if (reviewerAuth.token) {
        for (const sc of pendingScenarios.items ?? []) {
          if (rejectedScenarioIds.has(sc.id)) continue;
          const diff = await gw('/ontology/services/inspect_scenario_review', { id: sc.id }, reviewerAuth.token)
            .catch(() => null);
          if (!diff || diff.id !== sc.id || !Array.isArray(diff.objects) || !diff.snapshot || !diff.revision) {
            unavailableReviewIds.push(sc.id);
            continue;
          }
          const stagedObjects = await Promise.all((diff?.objects ?? []).map(async o => {
            const objType = o.ref?.type ?? o.type;
            const objId = o.ref?.id ?? o.id;
            const props = o.after ?? o.properties ?? {};
            let parsedPayload = null;
            if (objType === 'ExternalDispatch' && typeof props.payloadJson === 'string') {
              try { parsedPayload = JSON.parse(props.payloadJson); } catch {}
            }
            let baseProperties = null;
            if (objType === 'CommunicationIntake' && objId) {
              const baseRes = await gw('/ontology/services/read_object', {
                object: { type: 'CommunicationIntake', id: objId },
              }, verifiedOpToken).catch(() => null);
              baseProperties = (baseRes?.item ?? baseRes)?.properties ?? null;
            }
            return {
              type: objType,
              id: objId,
              action: o.action ?? o.change ?? (o.before ? 'modified' : 'created'),
              properties: props,
              ...(baseProperties ? { baseProperties } : {}),
              parsedPayload,
            };
          }));
          const stagedDispatch = stagedObjects.find(o => o.type === 'ExternalDispatch') ?? null;
          const stagedDeck = stagedObjects.find(o => o.type === 'SalesCollateralRequest') ?? null;
          const stagedThread = stagedObjects.find(o => o.type === 'OutreachThread') ?? null;
          const conflicts = reviewConflicts(diff);
          const evidenceChanged = Boolean(diff.evidenceChanged);
          enrichedReviews.push({
            id: diff?.id ?? sc.id,
            name: diff?.name ?? sc.name,
            revision: diff?.revision ?? sc.revision,
            snapshot: diff?.snapshot ?? sc.snapshot ?? null,
            conflicts,
            evidenceChanged,
            decisionMemory: conflicts || evidenceChanged ? undefined : reviewMemory(diff),
            stagedDispatch,
            stagedDeck,
            stagedThread,
            objects: stagedObjects,
          });
        }
      }

      if (reviewsOnly) {
        return res.json({ status: 'ok', reviewerAuthenticated: true, pendingReviews: enrichedReviews, unavailableReviewIds });
      }
      const vault = loadVault(vaultPath);
      const orgsById = new Map((orgsRes.items ?? []).map(o => [o.ref.id, o]));
      const activeOpps = (oppsRes.items ?? [])
        .filter(o => !['won', 'lost', 'archived'].includes(o.properties.stage))
        .map(o => ({
          id: o.ref.id,
          revision: o.revision,
          name: o.properties.name,
          stage: o.properties.stage,
          pipelineTrack: o.properties.pipelineTrack || 'client_sales',
          nextAction: o.properties.nextAction ?? '',
          nextActionDue: o.properties.nextActionDue ?? null,
          amount: o.properties.amount ?? null,
        }));

      const opportunitiesByTrack = {
        client_sales: activeOpps.filter(o => o.pipelineTrack === 'client_sales'),
        partner_ecosystem: activeOpps.filter(o => o.pipelineTrack === 'partner_ecosystem'),
        fundraising_vc: activeOpps.filter(o => o.pipelineTrack === 'fundraising_vc'),
      };

      const activeThreads = (threadsRes.items ?? [])
        .filter(t => t.properties.replyState !== 'closed')
        .map(t => ({
          id: t.ref.id,
          channel: t.properties.channel,
          peerLabel: t.properties.peerLabel,
          subject: t.properties.subject,
          replyState: t.properties.replyState,
          direction: t.properties.direction,
          lastOutboundAt: t.properties.lastOutboundAt ?? null,
          lastInboundAt: t.properties.lastInboundAt ?? null,
          followUpAttemptCount: t.properties.followUpAttemptCount ?? 0,
          nextFollowUpAt: t.properties.nextFollowUpAt ?? null,
        }));

      const pendingDispatches = (dispatchesRes.items ?? [])
        .filter(d => ['pending_approval', 'draft', 'failed'].includes(d.properties.status))
        .map(d => {
          let parsedPayload = null;
          try { parsedPayload = JSON.parse(d.properties.payloadJson || '{}'); } catch {}
          return {
            id: d.ref.id,
            revision: d.revision,
            connector: d.properties.connector,
            operation: d.properties.operation,
            status: d.properties.status,
            targetSummary: d.properties.targetSummary,
            dispatchReceipt: d.properties.dispatchReceipt ?? null,
            parsedPayload,
          };
        });

      const recentDispatches = (dispatchesRes.items ?? [])
        .filter(d => ['dispatched', 'queued', 'approved'].includes(d.properties.status))
        .slice(0, 15)
        .map(d => ({
          id: d.ref.id,
          connector: d.properties.connector,
          operation: d.properties.operation,
          status: d.properties.status,
          targetSummary: d.properties.targetSummary,
          dispatchReceipt: d.properties.dispatchReceipt ?? null,
          updatedAt: d.properties.updatedAt ?? d.properties.recordedAt,
        }));

      const dwellRules = (rulesRes.items ?? []).filter(r => r.process?.dwellSeconds);

      res.json({
        status: 'ok',
        generatedAt: new Date().toISOString(),
        reviewerAuthenticated: Boolean(reviewerAuth.token),
        summary: {
          pendingReviews: enrichedReviews.length + unavailableReviewIds.length,
          pendingDispatches: pendingDispatches.length,
          activeClientSalesOpps: opportunitiesByTrack.client_sales.length,
          activePartnerOpps: opportunitiesByTrack.partner_ecosystem.length,
          activeVcOpps: opportunitiesByTrack.fundraising_vc.length,
          activeOutreachThreads: activeThreads.length,
          pendingDecisions: (decisionsRes.items ?? []).length,
          machineryDwellRules: dwellRules.length,
          machineryReviews: (reviewsRes.items ?? []).length,
          unreadNotifications: (notifsRes.items ?? []).length,
        },
        approvalWatch: reviewerAuth.token ? approvalWatch(activeThreads) : null,
        pendingReviews: enrichedReviews,
        unavailableReviewIds,
        pendingDispatches,
        recentDispatches,
        opportunitiesByTrack,
        outreachThreads: activeThreads,
        collateralRequests: (collateralRes.items ?? []).map(c => ({
          id: c.ref.id,
          name: c.properties.name,
          status: c.properties.status,
          collateralKind: c.properties.collateralKind,
          previewUrl: c.properties.previewUrl ?? `/generated-decks/${c.ref.id}.html`,
          occurredAt: c.properties.occurredAt,
        })),
        decisions: (decisionsRes.items ?? []).map(d => ({
          id: d.ref.id,
          revision: d.revision,
          name: d.properties.name,
          question: d.properties.question ?? '',
          affectedScope: d.properties.affectedScope ?? '',
          occurredAt: d.properties.occurredAt ?? d.properties.recordedAt,
        })),
        organizations: [...orgsById.values()]
          .filter(o => ['client', 'prospect', 'mixed', 'partner'].includes(o.properties.orgRole))
          .map(o => ({
            id: o.ref.id,
            name: o.properties.name,
            orgRole: o.properties.orgRole,
            customerStatus: o.properties.customerStatus ?? '',
            industry: o.properties.industry ?? '',
          })),
        machinery: {
          dwellRules: dwellRules.map(r => ({ name: r.name, process: r.process, enabled: r.enabled })),
          reviews: (reviewsRes.items ?? []).map(r => ({ name: r.name, type: r.type, periodDays: r.periodDays, enabled: r.enabled })),
          notifications: notifsRes.items ?? [],
        },
        vault: vault.contacts ?? [],
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Only a pre-bound internal card may use this path. The review action atomically
  // checks the snapshot and the author's persisted, effect-free merge grant.
  async function mergeInternalCard(body, auth, res) {
    const { scenarioId: id, revision, snapshot, expectedWorkItemId: workId, messageId, operatorId } = body;
    if (body.mode !== 'merge_only' || body.dispatchId != null || body.editedOperation != null ||
        body.editedConnector != null || body.editedPayload != null ||
        typeof id !== 'string' || !id || !Number.isSafeInteger(revision) || revision < 1 ||
        typeof snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot) ||
        typeof workId !== 'string' || !/^wi-crm-acceptance-[a-z0-9-]+$/i.test(workId) ||
        typeof messageId !== 'string' || !/^om_[A-Za-z0-9]+$/.test(messageId) ||
        typeof operatorId !== 'string' || !operatorId || (owner && owner !== operatorId)) {
      return res.status(400).json({ error: 'Invalid internal approval' });
    }
    const stateDir = join(homeDir, 'state');
    const card = JSON.parse(readFileSync(join(stateDir, 'feishu-review-cards.json'), 'utf8'))
      .pushed?.[id + ':rev' + revision];
    if (!card || card.mode !== 'merge_only' || card.dispatchId != null ||
        card.scenarioId !== id || card.revision !== revision || card.snapshot !== snapshot ||
        card.messageId !== messageId || card.recipientOpenId !== operatorId ||
        card.expectedWorkItemId !== workId || (card.outcome && card.outcome !== 'approved')) {
      return res.status(403).json({ error: 'Internal card binding mismatch' });
    }
    const requestId = 'crm-merge-' + createHash('sha256')
      .update(JSON.stringify([id, revision, snapshot, workId, messageId, operatorId])).digest('hex');
    const input = { id, revision, snapshot };
    const workItem = { type: 'WorkItem', id: workId };
    const matches = p => p?.id === workId && p.status === 'done' && p.sourceSystem === 'internal_test' && p.sourceId === id;
    // Inspect is only available while open. Persist the exact validated intent
    // BEFORE the call so a lost response can replay the same Foundry receipt.
    const intent = join(stateDir, requestId + '.intent');
    if (!existsSync(intent)) {
      const diff = await gw('/ontology/services/inspect_scenario_review', { id }, auth.verifiedRevToken, 60_000);
      const row = diff?.objects?.[0];
      const hasLink = (type, target, key) => diff.links.some(l =>
        l.type === type && l.from?.id === workId && l.from.type === 'WorkItem' &&
        l.to?.type === target && l.to.id === key && l.removed === false && l.conflict === false);
      if (diff?.id !== id || diff.revision !== revision || diff.snapshot !== snapshot ||
          diff.conflicts !== false || diff.evidenceChanged || !Array.isArray(diff.objects) || diff.objects.length !== 1 ||
          row?.ref?.type !== 'WorkItem' || row.ref.id !== workId || row.before !== null || row.conflict !== false ||
          !matches(row.after) || !Array.isArray(diff.links) || diff.links.length !== 2 ||
          !hasLink('WorkItemOwnerPerson', 'Person', 'person-sonic') ||
          !hasLink('WorkItemProject', 'Project', 'proj-foundry-integration-acceptance')) {
        return res.status(409).json({ error: 'Internal review changed or out of scope' });
      }
      writeFileSync(intent, requestId, { mode: 0o600 });
    }
    if (readFileSync(intent, 'utf8') !== requestId) throw new Error('Internal review intent unavailable');
    const result = await gw('/ontology/actions', {
      action: 'ApproveAndMergeScenarioReview', input, requestId,
    }, auth.verifiedRevToken, 60_000);
    if (result?.type !== 'OntologyScenario' || result.id !== id) {
      return res.status(502).json({ error: 'Merge receipt unconfirmed' });
    }
    const live = await gw('/ontology/services/read_object', { object: workItem }, auth.verifiedOpToken, 60_000);
    if (live?.ref?.type !== 'WorkItem' || live.ref.id !== workId || !matches(live.properties)) {
      return res.status(502).json({ error: 'Merged work item unconfirmed' });
    }
    return res.json({ status: 'ok', mode: 'merge_only', verifiedWorkItemId: workId, requestId });
  }

  app.post('/api/crm/approve-and-send', async (req, res) => {
    const {
      scenarioId,
      revision,
      snapshot,
      dispatchId,
      editedPayload,
      editedConnector,
      mode = 'send',
      note = 'Approved via Unified CRM Console',
    } = req.body ?? {};

    const internal = Object.hasOwn(req.body ?? {}, 'expectedWorkItemId');
    const needReviewer = internal || Boolean(scenarioId) || !dispatchId;
    const needOperator = internal || Boolean(dispatchId) || mode !== 'merge_only';
    const auth = resolveDualOrSingleAuth(req, res, { needOperator, needReviewer });
    if (!auth) return;

    if (!scenarioId && !dispatchId) {
      return res.status(400).json({ error: 'scenarioId or dispatchId is required' });
    }

    const hasJudgment = Object.hasOwn(req.body, 'decision') || Object.hasOwn(req.body, 'decisionPolicy');
    if (hasJudgment && (internal || !scenarioId)) {
      return res.status(400).json({ error: '审阅判断仅适用于普通场景审批' });
    }

    try {
      if (internal) return await mergeInternalCard(req.body, auth, res);
      if (!['merge_only', 'draft', 'send'].includes(mode)) return res.status(400).json({ error: '未知审批模式' });
      if (!scenarioId && mode === 'merge_only') return res.status(400).json({ error: '独立派发不支持合入提案' });
      const steps = [];
      let targetDispatchId = dispatchId || null;
      let staged;

      if (scenarioId) {
        const diff = await gw('/ontology/services/inspect_scenario_review', { id: scenarioId }, auth.verifiedRevToken);
        if (diff.objects?.some(o => o.ref?.type === 'WorkItem' &&
            (o.ref.id?.startsWith('wi-crm-acceptance-') || o.after?.sourceSystem === 'internal_test'))) {
          return res.status(409).json({ error: 'Internal test requires bound approval card' });
        }
        if (reviewConflicts(diff) || diff.evidenceChanged) {
          return res.status(409).json({ error: '提案有冲突或证据已变化，请刷新后重新审阅' });
        }
        let decision;
        if (hasJudgment) {
          const memory = reviewMemory(diff);
          if (!memory || memory.policy !== req.body.decisionPolicy || diff.id !== scenarioId ||
              !Number.isSafeInteger(revision) || revision !== diff.revision ||
              !snapshot || snapshot !== diff.snapshot) {
            return res.status(409).json({ error: '提案或决策策略已变更，请刷新后重新审阅' });
          }
          decision = approvalJudgment(req.body.decision, memory);
          if (!decision) return res.status(400).json({ error: '请填写完整判断，并核对所选经验是否仍可采纳' });
        }
        const rev = Number(revision || diff.revision);
        const snap = String(snapshot || diff.snapshot);
        staged = scenarioDispatch(diff);
        if (diff.id !== scenarioId || (dispatchId != null && dispatchId !== staged?.id) ||
            (staged && (!staged.id || !staged.properties))) {
          return res.status(409).json({ error: '派发与当前提案不匹配，请刷新后重新审阅' });
        }
        if (!validDispatchRequest(staged?.properties, req.body, mode)) {
          return res.status(400).json({ error: '审批方式或编辑内容与当前提案的渠道不匹配' });
        }
        targetDispatchId = staged?.id ?? null;
        const approved = await gw('/ontology/services/approve_scenario_review', {
          id: scenarioId,
          revision: rev,
          snapshot: snap,
          ...(decision && { decision }),
        }, auth.verifiedRevToken);
        steps.push({ step: 'approve_scenario_review', result: approved });

        if (auth.verifiedOpToken) {
          const merged = await gw('/ontology/actions', {
            action: 'MergeScenarioProposal',
            requestId: `crm-merge-prop-${scenarioId}-rev${rev}`,
            input: {
              scenarioId,
              expectedRevision: rev,
            },
          }, auth.verifiedOpToken);
          steps.push({ step: 'merge_scenario_proposal', result: merged });
        }
      }

      if (targetDispatchId && mode !== 'merge_only') {
        let row = null;
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          const q = await gw('/ontology/query', {
            query: { type: 'ExternalDispatch', where: { id: targetDispatchId } },
          }, auth.verifiedOpToken);
          if (!scenarioId && !matchesDispatchPreview(q.items?.[0], targetDispatchId, revision)) {
            return res.status(409).json({ error: '派发版本与预览不符，请刷新后重新审阅' });
          }
          if (q.items?.[0]) {
            row = q.items[0];
            break;
          }
          await new Promise(r => setTimeout(r, 400));
        }
        if (!row) {
          return res.status(202).json({
            status: 'merge_pending',
            message: `Scenario 已批准，但 ExternalDispatch ${targetDispatchId} 合并耗时超 20s，请在驾驶舱刷新后点击发送`,
            dispatchId: targetDispatchId,
            steps,
          });
        }
        steps.push({ step: 'merge_confirmed', dispatchId: targetDispatchId, revision: row.revision, status: row.properties.status });

        if (staged && !matchesStagedDispatch(row, staged)) {
          return res.status(409).json({ error: '派发与提案预览不符，请刷新后重新审阅' });
        }
        if (row.properties.status !== 'pending_approval') {
          return res.status(409).json({ error: '当前状态不允许批准派发，请刷新后核对' });
        }
        if (!validDispatchRequest(row.properties, req.body, mode)) {
          return res.status(400).json({ error: '审批方式或编辑内容与当前派发的渠道不匹配' });
        }
        const desiredOp = mailOperations.includes(row.properties.operation)
          ? (mode === 'draft' ? 'mail_draft' : 'mail_send') : row.properties.operation;
        const needsDraftEdit = editedPayload || editedConnector || row.properties.operation !== desiredOp;

        if (needsDraftEdit) {
          let mergedPayload = {};
          try { mergedPayload = JSON.parse(row.properties.payloadJson || '{}'); } catch {}
          if (editedPayload && typeof editedPayload === 'object') {
            mergedPayload = { ...mergedPayload, ...editedPayload };
          }
          const payloadJson = JSON.stringify(mergedPayload);
          await gw('/ontology/actions', {
            action: 'UpdateExternalDispatchDraft',
            requestId: `crm-edit-${targetDispatchId}-${Date.now()}`,
            input: {
              dispatch: row.ref,
              expectedRevision: row.revision,
              ...(editedConnector ? { connector: editedConnector } : {}),
              ...(desiredOp ? { operation: desiredOp } : {}),
              payloadJson,
            },
          }, auth.verifiedOpToken);
          steps.push({ step: 'update_dispatch_draft', operation: desiredOp });
          const q2 = await gw('/ontology/query', {
            query: { type: 'ExternalDispatch', where: { id: targetDispatchId } },
          }, auth.verifiedOpToken);
          const edited = q2.items?.[0];
          // UpdateExternalDispatchDraft 仅编辑一次，后续变更需要重新预览。
          if (!matchesDispatchPreview(edited, targetDispatchId, row.revision + 1) ||
              edited.properties.payloadJson !== payloadJson || edited.properties.targetSummary !== row.properties.targetSummary ||
              edited.properties.status !== row.properties.status || edited.properties.operation !== desiredOp ||
              edited.properties.connector !== (editedConnector ?? row.properties.connector)) {
            return res.status(409).json({ error: '编辑后的派发已变化，请刷新后重新审阅' });
          }
          row = edited;
        }

        const appr = await gw('/ontology/actions', {
          action: 'ApproveExternalDispatch',
          requestId: `crm-appr-${targetDispatchId}-${Date.now()}`,
          input: {
            dispatch: row.ref,
            expectedRevision: row.revision,
            approvalNote: note,
          },
        }, auth.verifiedOpToken);
        steps.push({ step: 'approve_external_dispatch', result: appr });
      }

      res.json({ status: 'ok', mode, dispatchId: targetDispatchId, steps });
    } catch (err) {
      res.status(err.httpStatus || 500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/crm/reject', async (req, res) => {
    const { scenarioId, revision, snapshot, dispatchId, note = 'Rejected via Unified CRM Console' } = req.body ?? {};
    const needReviewer = Boolean(scenarioId) || !dispatchId;
    const needOperator = Boolean(dispatchId);
    const auth = resolveDualOrSingleAuth(req, res, { needOperator, needReviewer });
    if (!auth) return;

    if (!scenarioId && !dispatchId) {
      return res.status(400).json({ error: 'scenarioId or dispatchId is required' });
    }

    try {
      const steps = [];
      let staged;
      if (scenarioId) {
        const diff = await gw('/ontology/services/inspect_scenario_review', { id: scenarioId }, auth.verifiedRevToken);
        staged = scenarioDispatch(diff);
        if (diff.id !== scenarioId || (dispatchId != null && dispatchId !== staged?.id)) {
          return res.status(409).json({ error: '派发与当前提案不匹配，请刷新后重新审阅' });
        }
        const rev = Number(revision || diff.revision);
        const snap = String(snapshot || diff.snapshot);
        let rej = null;
        let alreadyDecided = false;
        try {
          rej = await gw('/ontology/services/reject_scenario_review', {
            id: scenarioId,
            revision: rev,
            snapshot: snap,
          }, auth.verifiedRevToken);
        } catch (svcErr) {
          const msg = String(svcErr?.message || '');
          if (svcErr?.httpStatus === 409 && /rejection Action is unavailable/i.test(msg)) {
            try {
              rej = await gw('/ontology/actions', {
                action: 'RejectScenarioReview',
                requestId: `crm-rej-sc-${scenarioId}-rev${rev}`,
                input: {
                  id: scenarioId,
                  revision: rev,
                  snapshot: snap,
                },
              }, auth.verifiedRevToken);
            } catch (actErr) {
              if (actErr?.httpStatus === 409 && /already has a review decision/i.test(String(actErr?.message || '')) && auth.verifiedOpToken) {
                alreadyDecided = true;
              } else {
                throw actErr;
              }
            }
          } else if (svcErr?.httpStatus === 409 && /already has a review decision/i.test(msg) && auth.verifiedOpToken) {
            alreadyDecided = true;
          } else {
            throw svcErr;
          }
        }
        steps.push({ step: 'reject_scenario_review', result: rej ?? { status: 'already_decided_canceling_workflow' } });

        if (auth.verifiedOpToken) {
          const wfRunId = await findWorkflowRunIdForScenario(scenarioId);
          if (wfRunId) {
            const canceled = await gw('/ontology/services/cancel_workflow', { id: wfRunId }, auth.verifiedOpToken)
              .catch(err => (alreadyDecided ? Promise.reject(err) : { warning: String(err?.message || err) }));
            steps.push({ step: 'cancel_workflow', workflowRunId: wfRunId, result: canceled });
          } else if (alreadyDecided) {
            throw Object.assign(new Error('This Scenario revision already has a review decision'), { httpStatus: 409 });
          }
        }
      }
      if (dispatchId) {
        const q = await gw('/ontology/query', { query: { type: 'ExternalDispatch', where: { id: dispatchId } } }, auth.verifiedOpToken);
        const row = q.items?.[0];
        if ((staged && row && !matchesStagedDispatch(row, staged)) ||
            (!scenarioId && !matchesDispatchPreview(row, dispatchId, revision))) {
          return res.status(409).json({ error: '派发版本与预览不符，请刷新后重新审阅' });
        }
        if (row && ['pending_approval', 'draft'].includes(row.properties.status)) {
          const rejD = await gw('/ontology/actions', {
            action: 'RejectExternalDispatch',
            requestId: `crm-rejd-${dispatchId}-${Date.now()}`,
            input: { dispatch: row.ref, expectedRevision: row.revision, approvalNote: note },
          }, auth.verifiedOpToken);
          steps.push({ step: 'reject_external_dispatch', result: rejD });
        } else if (!scenarioId) {
          return res.status(409).json({ error: '当前状态不允许驳回派发，请刷新后核对' });
        }
      }
      res.json({ status: 'ok', steps });
    } catch (err) {
      res.status(err.httpStatus || 500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/crm/resolve-decision', async (req, res) => {
    const verifiedOpToken = requireOperatorAuth(req, res);
    if (!verifiedOpToken) return;
    try {
      const { decisionId, revision, outcome = '已审阅关闭', rationale = '在 CRM 驾驶舱一键关闭' } = req.body ?? {};
      const r = await gw('/ontology/actions', {
        action: 'ResolveDecision',
        requestId: `crm-resdec-${decisionId}-${Date.now()}`,
        input: {
          decision: { type: 'Decision', id: decisionId },
          expectedRevision: Number(revision),
          status: 'decided',
          decisionOutcome: outcome,
          rationale,
        },
      }, verifiedOpToken);
      res.json({ status: 'ok', result: r });
    } catch (err) {
      res.status(err.httpStatus || 500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/crm/vault', async (req, res) => {
    const verifiedOpToken = requireOperatorAuth(req, res);
    if (!verifiedOpToken) return;
    try {
      const { email, name, orgName, organizationId, personId } = req.body ?? {};
      const cleanEmail = String(email ?? '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        return res.status(400).json({ error: '请填写有效的邮箱地址' });
      }
      const record = {
        email: cleanEmail,
        name: String(name || cleanEmail.split('@')[0]).trim(),
        orgName: orgName ? String(orgName).trim() : null,
        organizationId: organizationId || null,
        personId: personId || null,
        source: 'crm_console_manual',
        aliases: [name, orgName, cleanEmail.split('@')[0]].filter(Boolean),
      };
      const updated = await upsertVaultContact(vaultPath, record, {
        ownerLabel: 'crm-console-api',
      });
      res.json({ status: 'ok', count: updated.contacts.length, revision: updated.revision, record });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
