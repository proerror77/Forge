import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  MISSING_FEISHU_USER_ID_ERROR,
  buildCooldownKeys,
  evaluateAlertEligibility,
  pruneAlertState,
  resolveFeishuAlertUserId,
  runDispatch,
  sendDirectFeishuAlert,
} from './dispatch-machinery-to-hermes.mjs';

function makeJsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return data; },
    async text() { return JSON.stringify(data); },
  };
}

function makeTempPaths(prefix = 'mdn-dispatch-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(dir, 'state'), { recursive: true });
  return {
    dir,
    paths: {
      home: dir,
      statePath: join(dir, 'state', 'hermes-alert-dispatched.json'),
      secretsPath: join(dir, 'state', 'hermes-webhook-secrets.json'),
      fusePath: join(dir, 'state', 'hermes-alerts-fused.json'),
      tokensPath: join(dir, 'tokens.json'),
    },
  };
}

test('default direct_feishu mode sends infra alerts with 0 Hermes webhook calls, suppresses routine machinery notifications, and marks ALL seen unread notifications read', async () => {
  const { dir, paths } = makeTempPaths();
  try {
    const nowMs = Date.parse('2026-12-10T08:00:00.000Z');
    const feishuSent = [];
    const webhookCalls = [];
    const markedReadIds = [];
    const fetchedUrls = [];

    const routineNotifs = [
      { id: 'notif-1', readAt: null, rule: 'CommunicationIntakeEscalatedNotificationRule', object: { type: 'CommunicationIntake', id: 'ci-1' }, message: '新沟通线索升级待决' },
      { id: 'notif-2', readAt: null, rule: { id: 'rule-opp-stag', name: 'OpportunityLeadStagnationDwellRule' }, object: { type: 'Opportunity', id: 'opp-1' }, message: '商机停滞提醒' },
      { id: 'notif-3', readAt: null, rule: 'ExternalDispatchPendingApprovalDwellRule', object: { type: 'ExternalDispatch', id: 'ed-1' }, message: '外发待审批' },
      { id: 'notif-4', readAt: null, rule: 'SalesCollateralProposedDwellRule', object: { type: 'SalesCollateral', id: 'sc-1' }, message: '销售材料提案超时' },
      { id: 'notif-5', readAt: null, rule: 'rule-seo-crawl-check', object: { type: 'WebPage', id: 'wp-1' }, message: 'SEO 例行提醒' },
    ];
    const pagedNotifs = [
      { id: 'notif-6', readAt: null, rule: 'rule-geo-citation-run', object: { type: 'GeoCitationRun', id: 'geo-1' }, message: 'GEO 例行提醒' },
    ];

    const fetchImpl = async (url, init = {}) => {
      fetchedUrls.push(String(url));
      if (String(url).endsWith('/api/crm/dashboard')) {
        return makeJsonResponse({
          machinery: { notifications: routineNotifs },
          pendingDispatches: [
            {
              id: 'disp-fail-1',
              revision: 2,
              status: 'failed',
              targetSummary: '发送给客户邮件失败',
              connector: 'feishu_mail',
              operation: 'mail_send',
              dispatchReceipt: 'SMTP 550',
            },
          ],
        });
      }
      if (String(url).endsWith('/ontology/services/process_notifications')) {
        return makeJsonResponse({ items: pagedNotifs });
      }
      if (String(url).endsWith('/ontology/services/read_process_notification')) {
        const body = JSON.parse(init.body);
        markedReadIds.push(body.id);
        return makeJsonResponse({ read: true, id: body.id });
      }
      throw new Error(`Unexpected URL fetched: ${url}`);
    };

    const report = await runDispatch({
      apply: true,
      nowMs,
      paths,
      opToken: 'test-op-token',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async args => {
        assert.ok(args.idempotencyKey.length <= 50, 'idempotency key must be <= 50 chars');
        feishuSent.push(args);
        return { deliveryId: args.idempotencyKey, status: 200 };
      },
      postWebhook: async args => {
        webhookCalls.push(args);
        return { deliveryId: 'wh-1', status: 200 };
      },
    });

    assert.equal(report.status, 'ok');
    assert.equal(report.deliveryMode, 'direct_feishu');
    assert.equal(webhookCalls.length, 0, 'Default mode MUST make 0 Hermes webhook calls');
    assert.equal(feishuSent.length, 1, 'Only external_dispatch_failed should be alerted');
    assert.match(feishuSent[0].text, /external_dispatch_failed/);
    assert.equal(report.sent.length, 1);
    assert.equal(report.suppressed.length, 6);
    assert.ok(report.suppressed.every(s => s.reason === 'suppressed_routine_machinery'));
    assert.deepEqual(markedReadIds.sort(), ['notif-1', 'notif-2', 'notif-3', 'notif-4', 'notif-5', 'notif-6']);
    assert.equal(report.markedRead.length, 6);
    // PersonalLife (:4781) must NOT be checked by default
    assert.equal(fetchedUrls.some(u => u.includes(':4781')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('explicit MDN_ALERT_ALLOWED_RULES dispatches allowlisted machinery rule and marks all unread notifications read even if one mark-read fails', async () => {
  const { dir, paths } = makeTempPaths();
  const stderrLines = [];
  const origErr = console.error;
  console.error = line => stderrLines.push(String(line));

  try {
    const nowMs = Date.parse('2026-12-10T08:30:00.000Z');
    const feishuSent = [];
    const fetchImpl = async (url, init = {}) => {
      if (String(url).endsWith('/api/crm/dashboard')) {
        return makeJsonResponse({
          machinery: {
            notifications: [
              { id: 'n-allow', readAt: null, rule: 'CriticalBillingFailureRule', object: { type: 'Billing', id: 'b-1' }, message: '关键计费异常' },
              { id: 'n-drop', readAt: null, rule: 'CommunicationIntakeEscalatedNotificationRule', object: { type: 'CommunicationIntake', id: 'ci-2' }, message: '例行沟通升级' },
            ],
          },
          pendingDispatches: [],
        });
      }
      if (String(url).endsWith('/ontology/services/process_notifications')) {
        return makeJsonResponse({ items: [] });
      }
      if (String(url).endsWith('/ontology/services/read_process_notification')) {
        const body = JSON.parse(init.body);
        if (body.id === 'n-allow') return makeJsonResponse({ error: 'transient' }, 500);
        return makeJsonResponse({ read: true });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const report = await runDispatch({
      apply: true,
      allowedRules: 'CriticalBillingFailureRule',
      nowMs,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async args => {
        feishuSent.push(args);
        return { deliveryId: args.idempotencyKey, status: 200 };
      },
      postWebhook: async () => { throw new Error('must not call webhook'); },
    });

    assert.equal(feishuSent.length, 1);
    assert.equal(report.sent.length, 1);
    assert.equal(report.suppressed.length, 1);
    assert.deepEqual(report.markedRead, ['n-drop']);
    assert.equal(report.markReadErrors.length, 1);
    assert.equal(report.markReadErrors[0].id, 'n-allow');
    assert.equal(stderrLines.length, 1);
  } finally {
    console.error = origErr;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('24h cooldown suppresses duplicates across exact key, objectId tuple, and summaryHash, then allows after 24h', async () => {
  const { dir, paths } = makeTempPaths();
  try {
    const t0 = Date.parse('2026-12-10T08:00:00.000Z');
    const feishuSent = [];
    let currentDashboard;

    const fetchImpl = async url => {
      if (String(url).endsWith('/api/crm/dashboard')) return currentDashboard();
      if (String(url).endsWith('/ontology/services/process_notifications')) return makeJsonResponse({ items: [] });
      throw new Error(`Unexpected URL: ${url}`);
    };

    // Run 1 at t0: gateway HTTP 502 -> sent
    currentDashboard = () => makeJsonResponse({ error: 'bad gateway' }, 502);
    const r1 = await runDispatch({
      apply: true,
      nowMs: t0,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async args => {
        feishuSent.push(args);
        return { deliveryId: args.idempotencyKey, status: 200 };
      },
    });
    assert.equal(r1.sent.length, 1);

    // Run 2 at t0 + 2h: different hour bucket (item.key changed!) + different status 503 (summary changed!),
    // but SAME obj:gateway_unhealthy:-:Gateway:mdn-company-4780 -> suppressed by objectId cooldown!
    currentDashboard = () => makeJsonResponse({ error: 'unavailable' }, 503);
    const r2 = await runDispatch({
      apply: true,
      nowMs: t0 + 2 * 3600_000,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async args => {
        feishuSent.push(args);
        return { deliveryId: args.idempotencyKey, status: 200 };
      },
    });
    assert.equal(r2.sent.length, 0);
    assert.equal(r2.suppressed.length, 1);
    assert.equal(r2.suppressed[0].reason, 'cooldown');
    assert.equal(r2.suppressed[0].matchedKey, 'obj:gateway_unhealthy:-:Gateway:mdn-company-4780');

    // Run 3 at t0 + 3h: failed dispatch A sent, then failed dispatch B with DIFFERENT objectId & key
    // but IDENTICAL summary -> suppressed by sum:... cooldown!
    currentDashboard = () =>
      makeJsonResponse({
        machinery: { notifications: [] },
        pendingDispatches: [
          { id: 'ed-alpha', revision: 1, status: 'failed', targetSummary: '重复摘要客户邮件' },
          { id: 'ed-beta', revision: 1, status: 'failed', targetSummary: '重复摘要客户邮件' },
        ],
      });
    const r3 = await runDispatch({
      apply: true,
      nowMs: t0 + 3 * 3600_000,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async args => {
        feishuSent.push(args);
        return { deliveryId: args.idempotencyKey, status: 200 };
      },
    });
    assert.equal(r3.sent.length, 1);
    assert.equal(r3.sent[0].key, 'dispatch-failed:ed-alpha:rev1');
    assert.equal(r3.suppressed.length, 1);
    assert.equal(r3.suppressed[0].reason, 'cooldown');
    assert.match(r3.suppressed[0].matchedKey, /^sum:external_dispatch_failed:-:[0-9a-f]{16}$/);

    // Run 4 at t0 + 24h + 1000ms: gateway unhealthy allowed again after 24h cooldown expiry
    currentDashboard = () => makeJsonResponse({ error: 'bad gateway' }, 502);
    const r4 = await runDispatch({
      apply: true,
      nowMs: t0 + 24 * 3600_000 + 1000,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async args => {
        feishuSent.push(args);
        return { deliveryId: args.idempotencyKey, status: 200 };
      },
    });
    assert.equal(r4.sent.length, 1);
    assert.equal(feishuSent.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('daily hard cap (10/day) + MAX_ALERTS_PER_RUN (3) suppress remaining alerts with dailyCapReached=true and prune >14d state', async () => {
  const { dir, paths } = makeTempPaths();
  try {
    const nowMs = Date.parse('2026-12-10T10:00:00.000Z');
    // Seed state with 9 already sent today + one stale >14-day entry
    const staleDate = '2026-11-20T00:00:00.000Z';
    const freshDate = '2026-12-09T10:00:00.000Z';
    writeFileSync(
      paths.statePath,
      JSON.stringify({
        dispatched: {
          'old:key': { dispatchedAt: staleDate },
          'recent:key': { dispatchedAt: freshDate },
        },
        cooldowns: {
          'old:cd': { lastSentAt: staleDate, lastSentMs: Date.parse(staleDate) },
          'recent:cd': { lastSentAt: freshDate, lastSentMs: Date.parse(freshDate) },
        },
        dailyCounts: {
          '2026-11-20': 5,
          '2026-12-10': 9,
        },
      }),
      { mode: 0o600 },
    );

    const feishuSent = [];
    const fetchImpl = async url => {
      if (String(url).endsWith('/api/crm/dashboard')) {
        return makeJsonResponse({
          machinery: { notifications: [] },
          pendingDispatches: [
            { id: 'ed-10', revision: 1, status: 'failed', targetSummary: '失败10' },
            { id: 'ed-11', revision: 1, status: 'failed', targetSummary: '失败11' },
            { id: 'ed-12', revision: 1, status: 'failed', targetSummary: '失败12' },
          ],
        });
      }
      return makeJsonResponse({ items: [] });
    };

    const report = await runDispatch({
      apply: true,
      nowMs,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async args => {
        feishuSent.push(args);
        return { deliveryId: args.idempotencyKey, status: 200 };
      },
    });

    assert.equal(feishuSent.length, 1, 'Only the 10th alert of the day may be sent');
    assert.equal(report.sent.length, 1);
    assert.equal(report.dailyCountToday, 10);
    assert.equal(report.dailyCapReached, true);
    assert.equal(report.suppressed.length, 2);
    assert.ok(report.suppressed.every(s => s.reason === 'daily_cap' && s.dailyCapReached === true));

    // Verify 14-day pruning on persisted state
    const saved = JSON.parse(readFileSync(paths.statePath, 'utf8'));
    assert.equal('old:key' in saved.dispatched, false);
    assert.equal('recent:key' in saved.dispatched, true);
    assert.equal('old:cd' in saved.cooldowns, false);
    assert.equal('recent:cd' in saved.cooldowns, true);
    assert.equal('2026-11-20' in saved.dailyCounts, false);
    assert.equal(saved.dailyCounts['2026-12-10'], 10);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fail-closed fuse file halts all dispatches (active, future expiresAt, corrupt JSON) and allows after expiresAt', async () => {
  const { dir, paths } = makeTempPaths();
  try {
    const nowMs = Date.parse('2026-12-10T10:00:00.000Z');
    let fetchCount = 0;
    const fetchImpl = async url => {
      fetchCount += 1;
      if (String(url).endsWith('/api/crm/dashboard')) return makeJsonResponse({ error: 'down' }, 503);
      return makeJsonResponse({ items: [] });
    };

    // 1. Active fuse (no expiresAt)
    writeFileSync(
      paths.fusePath,
      JSON.stringify({ fused: true, triggeredBy: 'llm-token-sentinel', reason: '1h webhook spike' }),
      { mode: 0o600 },
    );
    const rActive = await runDispatch({ apply: true, nowMs, paths, fetchImpl });
    assert.equal(rActive.status, 'fused');
    assert.equal(rActive.fused, true);
    assert.equal(rActive.reason, '1h webhook spike');
    assert.equal(fetchCount, 0);

    // 2. Corrupt fuse file -> FAIL-CLOSED!
    writeFileSync(paths.fusePath, '{broken json', { mode: 0o600 });
    const rCorrupt = await runDispatch({ apply: true, nowMs, paths, fetchImpl });
    assert.equal(rCorrupt.status, 'fused');
    assert.equal(rCorrupt.fused, true);
    assert.match(rCorrupt.reason, /fail_closed/);
    assert.equal(fetchCount, 0);

    // 3. Expired fuse -> resumes normal dispatch
    writeFileSync(
      paths.fusePath,
      JSON.stringify({ fused: true, reason: 'old spike', expiresAt: '2026-12-10T09:00:00.000Z' }),
      { mode: 0o600 },
    );
    const sent = [];
    const rExpired = await runDispatch({
      apply: true,
      nowMs,
      paths,
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async args => {
        sent.push(args);
        return { deliveryId: args.idempotencyKey, status: 200 };
      },
    });
    assert.equal(rExpired.status, 'ok');
    assert.equal(rExpired.fused, false);
    assert.equal(sent.length, 1);
    assert.equal(fetchCount, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildCooldownKeys, evaluateAlertEligibility, and pruneAlertState unit contracts', () => {
  const keys = buildCooldownKeys({
    key: 'machinery:n1',
    event_type: 'machinery_notification',
    rule: 'CustomRule',
    objectType: 'Opportunity',
    objectId: 'opp-42',
    summary: 'test summary',
  });
  assert.equal(keys.length, 3);
  assert.equal(keys[0], 'machinery:n1');
  assert.equal(keys[1], 'obj:machinery_notification:CustomRule:Opportunity:opp-42');
  assert.match(keys[2], /^sum:machinery_notification:CustomRule:[0-9a-f]{16}$/);

  assert.equal(evaluateAlertEligibility({ event_type: 'gateway_unhealthy' }).eligible, true);
  assert.equal(evaluateAlertEligibility({ event_type: 'gateway_unreachable' }).eligible, true);
  assert.equal(evaluateAlertEligibility({ event_type: 'external_dispatch_failed' }).eligible, true);
  assert.equal(
    evaluateAlertEligibility({ event_type: 'machinery_notification', rule: 'CommunicationIntakeEscalatedNotificationRule' }).eligible,
    false,
  );
  assert.equal(
    evaluateAlertEligibility(
      { event_type: 'machinery_notification', rule: 'CustomAllowed' },
      { allowedRules: new Set(['CustomAllowed']) },
    ).eligible,
    true,
  );

  const pruned = pruneAlertState(
    {
      dispatched: { a: { dispatchedAt: '2026-11-01T00:00:00.000Z' }, b: { dispatchedAt: '2026-12-09T00:00:00.000Z' } },
      cooldowns: {},
      dailyCounts: { '2026-11-01': 1, '2026-12-09': 2 },
    },
    Date.parse('2026-12-10T00:00:00.000Z'),
  );
  assert.deepEqual(Object.keys(pruned.dispatched), ['b']);
  assert.deepEqual(Object.keys(pruned.dailyCounts), ['2026-12-09']);
});

test('P1: failed-delivery and run_cap-deferred allowlisted notifications remain unread, while delivered, routine, cooldown/daily-cap, and seeded notifications are marked read', async () => {
  const { dir, paths } = makeTempPaths();
  try {
    const nowMs = Date.parse('2026-12-10T11:00:00.000Z');
    const markedReadIds = [];

    const notifications = [
      { id: 'n-delivered', readAt: null, rule: 'CriticalRule', object: { type: 'Order', id: 'ord-1' }, message: '告警1：成功送达' },
      { id: 'n-failed', readAt: null, rule: 'CriticalRule', object: { type: 'Order', id: 'ord-2' }, message: '告警2：投递失败' },
      { id: 'n-runcap', readAt: null, rule: 'CriticalRule', object: { type: 'Order', id: 'ord-3' }, message: '告警3：本轮配额延后' },
      { id: 'n-routine', readAt: null, rule: 'CommunicationIntakeEscalatedNotificationRule', object: { type: 'CommunicationIntake', id: 'ci-99' }, message: '例行沟通升级' },
    ];

    const fetchImpl = async (url, init = {}) => {
      if (String(url).endsWith('/api/crm/dashboard')) {
        return makeJsonResponse({ machinery: { notifications }, pendingDispatches: [] });
      }
      if (String(url).endsWith('/ontology/services/process_notifications')) {
        return makeJsonResponse({ items: [] });
      }
      if (String(url).endsWith('/ontology/services/read_process_notification')) {
        const body = JSON.parse(init.body);
        markedReadIds.push(body.id);
        return makeJsonResponse({ read: true, id: body.id });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const report = await runDispatch({
      apply: true,
      allowedRules: 'CriticalRule',
      maxPerRun: 1,
      nowMs,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async ({ item, idempotencyKey }) => {
        if (item.notificationId === 'n-failed') {
          throw new Error('transient lark-cli failure');
        }
        return { deliveryId: idempotencyKey, status: 200 };
      },
    });

    // Note: n-delivered uses the 1 run_cap slot, so n-failed is actually run_cap deferred unless we allow 2 per run!
    // Verify with maxPerRun = 2 in the next assertion; here verify n-delivered & n-routine marked read while n-failed & n-runcap retained unread.
    assert.deepEqual(markedReadIds.sort(), ['n-delivered', 'n-routine']);
    assert.deepEqual(report.retainedUnread.sort(), ['n-failed', 'n-runcap']);

    // Now test explicit delivery failure (n-failed fails delivery, n-delivered succeeds, n-runcap deferred by maxPerRun=1 after n-delivered):
    markedReadIds.length = 0;
    const notifications2 = [
      { id: 'n-fail-first', readAt: null, rule: 'CriticalRule', object: { type: 'Order', id: 'ord-10' }, message: '先失败的告警' },
      { id: 'n-ok-second', readAt: null, rule: 'CriticalRule', object: { type: 'Order', id: 'ord-11' }, message: '随后成功的告警' },
      { id: 'n-deferred-third', readAt: null, rule: 'CriticalRule', object: { type: 'Order', id: 'ord-12' }, message: '被run_cap延后的告警' },
      { id: 'n-routine-fourth', readAt: null, rule: 'OpportunityLeadStagnationDwellRule', object: { type: 'Opportunity', id: 'opp-9' }, message: '例行停滞' },
    ];
    const report2 = await runDispatch({
      apply: true,
      allowedRules: 'CriticalRule',
      maxPerRun: 1,
      nowMs: nowMs + 60_000,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl: async (url, init = {}) => {
        if (String(url).endsWith('/api/crm/dashboard')) {
          return makeJsonResponse({ machinery: { notifications: notifications2 }, pendingDispatches: [] });
        }
        if (String(url).endsWith('/ontology/services/process_notifications')) {
          return makeJsonResponse({ items: [] });
        }
        if (String(url).endsWith('/ontology/services/read_process_notification')) {
          const body = JSON.parse(init.body);
          markedReadIds.push(body.id);
          return makeJsonResponse({ read: true, id: body.id });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
      sendDirectFeishu: async ({ item, idempotencyKey }) => {
        if (item.notificationId === 'n-fail-first') {
          throw new Error('Feishu API 500');
        }
        return { deliveryId: idempotencyKey, status: 200 };
      },
    });

    assert.equal(report2.status, 'partial');
    assert.equal(report2.errors.length, 1);
    assert.equal(report2.sent.length, 1);
    assert.equal(report2.sent[0].key, 'machinery:n-ok-second');
    // Failed-delivery (n-fail-first) and run_cap-deferred (n-deferred-third) MUST stay unread!
    assert.deepEqual(markedReadIds.sort(), ['n-ok-second', 'n-routine-fourth']);
    assert.deepEqual(report2.retainedUnread.sort(), ['n-deferred-third', 'n-fail-first']);

    // Verify --seed-existing marks seeded notifications read
    markedReadIds.length = 0;
    const reportSeed = await runDispatch({
      seedOnly: true,
      allowedRules: 'CriticalRule',
      nowMs: nowMs + 120_000,
      paths,
      opToken: 'tok',
      env: {},
      fetchImpl: async (url, init = {}) => {
        if (String(url).endsWith('/api/crm/dashboard')) {
          return makeJsonResponse({
            machinery: {
              notifications: [
                { id: 'n-seed-1', readAt: null, rule: 'CriticalRule', object: { type: 'Order', id: 'ord-99' }, message: '种子化通知' },
              ],
            },
            pendingDispatches: [],
          });
        }
        if (String(url).endsWith('/ontology/services/process_notifications')) return makeJsonResponse({ items: [] });
        if (String(url).endsWith('/ontology/services/read_process_notification')) {
          markedReadIds.push(JSON.parse(init.body).id);
          return makeJsonResponse({ read: true });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });
    assert.deepEqual(reportSeed.seeded, ['machinery:n-seed-1']);
    assert.deepEqual(markedReadIds, ['n-seed-1']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-3: direct_feishu fails cleanly when MDN_ALERT_FEISHU_USER_ID and MDN_SELF_FEISHU_USER_ID are both unset, and falls back to MDN_SELF_FEISHU_USER_ID', async () => {
  const { dir, paths } = makeTempPaths();
  try {
    assert.equal(resolveFeishuAlertUserId(undefined, {}), '');
    assert.equal(resolveFeishuAlertUserId(undefined, { MDN_ALERT_FEISHU_USER_ID: '  ', MDN_SELF_FEISHU_USER_ID: 'ou_fallback_self' }), 'ou_fallback_self');
    await assert.rejects(
      () => sendDirectFeishuAlert({ text: 'hello', env: {} }),
      new RegExp(MISSING_FEISHU_USER_ID_ERROR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );

    const markedReadIds = [];
    const report = await runDispatch({
      apply: true,
      allowedRules: 'CriticalRule',
      nowMs: Date.parse('2026-12-10T12:00:00.000Z'),
      paths,
      opToken: 'tok',
      env: {},
      fetchImpl: async (url, init = {}) => {
        if (String(url).endsWith('/api/crm/dashboard')) {
          return makeJsonResponse({
            machinery: {
              notifications: [
                { id: 'n-no-uid', readAt: null, rule: 'CriticalRule', object: { type: 'Gateway', id: 'gw-1' }, message: '需要发送给飞书' },
              ],
            },
            pendingDispatches: [],
          });
        }
        if (String(url).endsWith('/ontology/services/process_notifications')) return makeJsonResponse({ items: [] });
        if (String(url).endsWith('/ontology/services/read_process_notification')) {
          markedReadIds.push(JSON.parse(init.body).id);
          return makeJsonResponse({ read: true });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
      sendDirectFeishu: async () => {
        throw new Error('should fail before invoking sendDirectFeishu');
      },
    });
    assert.equal(report.status, 'partial');
    assert.equal(report.errors.length, 1);
    assert.equal(report.errors[0].error, MISSING_FEISHU_USER_ID_ERROR);
    assert.deepEqual(markedReadIds, [], 'Failed allowlisted notification must remain unread');
    assert.deepEqual(report.retainedUnread, ['n-no-uid']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-5: retention honors Math.max(14d, cooldownMs) and custom cooldownMs < 24h rotates Feishu idempotencyKey without same-day collision', async () => {
  const { dir, paths } = makeTempPaths();
  try {
    const t0 = Date.parse('2026-12-10T01:00:00.000Z');
    const customCooldownMs = 3_600_000; // 1h
    const idempotencyKeys = [];

    const fetchImpl = async url => {
      if (String(url).endsWith('/api/crm/dashboard')) {
        return makeJsonResponse({
          machinery: { notifications: [] },
          pendingDispatches: [{ id: 'ed-repeat', revision: 1, status: 'failed', targetSummary: '重复测试' }],
        });
      }
      return makeJsonResponse({ items: [] });
    };

    const r1 = await runDispatch({
      apply: true,
      cooldownMs: customCooldownMs,
      nowMs: t0,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async args => {
        assert.ok(args.idempotencyKey.length <= 50);
        idempotencyKeys.push(args.idempotencyKey);
        return { deliveryId: args.idempotencyKey, status: 200 };
      },
    });
    assert.equal(r1.sent.length, 1);

    // 2 hours later on the SAME day -> outside 1h cooldown, must produce a DIFFERENT <=50-char idempotencyKey!
    const r2 = await runDispatch({
      apply: true,
      cooldownMs: customCooldownMs,
      nowMs: t0 + 2 * 3_600_000,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl,
      sendDirectFeishu: async args => {
        assert.ok(args.idempotencyKey.length <= 50);
        idempotencyKeys.push(args.idempotencyKey);
        return { deliveryId: args.idempotencyKey, status: 200 };
      },
    });
    assert.equal(r2.sent.length, 1);
    assert.equal(idempotencyKeys.length, 2);
    assert.notEqual(idempotencyKeys[0], idempotencyKeys[1], 'Same-day dispatches across custom <24h cooldown buckets must have distinct idempotency keys');

    // Verify retention >= cooldownMs when cooldownMs > 14d (e.g. 20 days retains a 16-day-old entry!)
    const longCooldownMs = 20 * 86_400_000;
    const sixteenDaysAgoIso = new Date(t0 - 16 * 86_400_000).toISOString();
    writeFileSync(
      paths.statePath,
      JSON.stringify({
        dispatched: { 'long:key': { dispatchedAt: sixteenDaysAgoIso } },
        cooldowns: { 'long:cd': { lastSentAt: sixteenDaysAgoIso, lastSentMs: Date.parse(sixteenDaysAgoIso) } },
        dailyCounts: { [sixteenDaysAgoIso.slice(0, 10)]: 1 },
      }),
      { mode: 0o600 },
    );
    await runDispatch({
      apply: true,
      cooldownMs: longCooldownMs,
      nowMs: t0,
      paths,
      opToken: 'tok',
      feishuUserId: 'ou_test_recipient',
      env: {},
      fetchImpl: async url =>
        String(url).endsWith('/api/crm/dashboard')
          ? makeJsonResponse({ machinery: { notifications: [] }, pendingDispatches: [] })
          : makeJsonResponse({ items: [] }),
    });
    const persisted = JSON.parse(readFileSync(paths.statePath, 'utf8'));
    assert.equal('long:key' in persisted.dispatched, true, '16-day-old entry must be retained when cooldownMs=20d');
    assert.equal('long:cd' in persisted.cooldowns, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
