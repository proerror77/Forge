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

export function buildApprovalCard20(review, statusOverride = null) {
  const expectedWorkItemId = internalTestId(review);
  const disp = review.stagedDispatch;
  const deck = review.stagedDeck;
  const payload = disp?.parsedPayload || {};
  const toStr = Array.isArray(payload.to) ? payload.to.join(', ') : (payload.to || '（按本地 0600 触达库解析）');
  const titleText = disp?.properties?.targetSummary || deck?.properties?.name || review.name;
  const subjectText = payload.subject || titleText;
  const bodyExcerpt = String(payload.body || review.objects?.[0]?.properties?.consultationNote || '请在 Web 驾驶舱查看完整内容').slice(0, 600);
  const deckUrl = deck ? `${GATEWAY}/generated-decks/${deck.id}.html` : null;

  const isDone = statusOverride === 'approved' || statusOverride === 'rejected';
  const headerTemplate = statusOverride === 'approved' ? 'green' : statusOverride === 'rejected' ? 'red' : 'blue';
  const tagText = statusOverride === 'approved' ? '已批准并执行' : statusOverride === 'rejected' ? '已驳回' : '待拍板';
  const tagColor = statusOverride === 'approved' ? 'green' : statusOverride === 'rejected' ? 'red' : 'blue';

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
              content: expectedWorkItemId ? `**内部测试**　只登记一条已完成的工作项，绝不联系客户。\n**工作项**　${expectedWorkItemId}` : `**提案类型**：${review.name}\n**收件对象**：${toStr}\n**邮件主题**：${subjectText}${deckUrl ? `\n**定制 Deck**：[点击预览](${deckUrl})` : ''}`,
            },
          ],
        },
      ],
    },
    {
      tag: 'markdown',
      content: expectedWorkItemId ? '点「批准合入账本」并确认后，系统将自动核验落账结果并更新本卡。' : `**内容预览**\n${bodyExcerpt}`,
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
              text: { tag: 'plain_text', content: disp ? '批准并直接发送' : '批准合入账本' },
              type: 'primary_filled',
              width: 'fill',
              confirm: {
                title: { tag: 'plain_text', content: '确认批准执行' },
                text: { tag: 'plain_text', content: disp ? '确认批准该提案并立即经邮箱发出吗？发送后将自动进入 OutreachThread 追踪。' : '确认将该提案合入 MDNCompany 账本吗？' },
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
              text: { tag: 'plain_text', content: 'Web 改稿' },
              type: 'default',
              width: 'fill',
              behaviors: [{ type: 'open_url', default_url: `${GATEWAY}/crm-console` }],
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
    elements.push({
      tag: 'markdown',
      content: statusOverride === 'approved'
        ? '**执行结果**：已批准并完成一步触发，邮件发出后自动纳入 Machinery 外联追踪闭环。'
        : '**执行结果**：已驳回并关闭该提案。',
    });
  }

  return {
    schema: '2.0',
    config: {
      update_multi: true,
      width_mode: 'default',
      summary: { content: `[MDNCompany ${tagText}] ${titleText.slice(0, 60)}` },
    },
    header: {
      template: headerTemplate,
      title: { tag: 'plain_text', content: `MDNCompany 审阅｜${titleText.slice(0, 42)}` },
      subtitle: { tag: 'plain_text', content: `Scenario ${review.id.slice(0, 8)} · rev ${review.revision} · ${disp ? '一步批准即发' : '仅合入账本'}` },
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

export function buildRetiredCard20({ title = '历史待审提案', subtitle = '该卡片已作废', reason = '该提案已被替代或关闭，请勿重复操作。' } = {}) {
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      width_mode: 'default',
      summary: { content: `[MDNCompany 已作废] ${title.slice(0, 60)}` },
    },
    header: {
      template: 'grey',
      title: { tag: 'plain_text', content: `MDNCompany 审阅｜${title.slice(0, 42)}` },
      subtitle: { tag: 'plain_text', content: subtitle.slice(0, 80) },
      text_tag_list: [{ tag: 'text_tag', text: { tag: 'plain_text', content: '已作废' }, color: 'neutral' }],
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
          text: { tag: 'plain_text', content: '打开 Web 驾驶舱查看最新提案' },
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

async function runPush(dryRun = false) {
  const res = await fetch(`${GATEWAY}/api/crm/dashboard`, {
    headers: loadCrmAuthHeaders({ includeReviewer: true }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`dashboard HTTP ${res.status}`);
  const dash = await res.json();
  const reviews = dash.pendingReviews ?? [];
  const state = loadState();
  const result = await pushScenarioCards(reviews, state, dryRun);
  for (const id of dash.unavailableReviewIds ?? []) result.errors.push({ id, reason: 'inspection_unavailable' });
  const decisions = await pushEligibleDecisions(state, dryRun);
  const partial = result.errors.length > 0 || decisions.some(d => d.mode === 'error');
  console.log(JSON.stringify({ status: partial ? 'partial_failure' : 'ok', mode: dryRun ? 'dry-run' : 'push',
    pendingCount: reviews.length, ...result, decisions }, null, 2));
  if (partial) process.exitCode = 1;
}

async function sendApprovalCard(card) {
  const { stdout } = await execFileAsync('lark-cli', [
    'im', '+messages-send', '--as', 'bot', '--user-id', SELF_FEISHU_USER_ID,
    '--msg-type', 'interactive', '--content', JSON.stringify(card), '--format', 'json',
  ], { timeout: 30_000 });
  return stdout;
}

export async function pushScenarioCards(reviews, state, dryRun, { send = sendApprovalCard, persist = saveState } = {}) {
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
      // 获取回执前先写入占位。网络状态不明时转本机复核，禁止盲重发。
      state.pushed[key] = {
        scenarioId: rv.id, revision: rv.revision, attemptedAt: new Date().toISOString(), snapshot: rv.snapshot,
        recipientOpenId: SELF_FEISHU_USER_ID, mode: rv.stagedDispatch ? 'send' : 'merge_only',
        dispatchId: rv.stagedDispatch?.id, expectedWorkItemId: internalTestId(rv),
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
      const updatedCard = buildApprovalCard20(
        { id: val.scenarioId, name: val.title || 'CRM 提案', revision: val.revision, stagedDispatch: null, stagedDeck: null },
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
