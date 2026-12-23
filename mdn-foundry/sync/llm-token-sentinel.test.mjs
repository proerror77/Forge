import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MISSING_FEISHU_USER_ID_ERROR,
  isFuseCurrentlyActive,
  parseHermesAgentLogText,
  readFuseState as readSentinelFuseState,
  resolveFeishuAlertUserId,
  runTokenSentinel,
  sendSentinelFeishuAlert,
  summarizeWindowMetrics,
} from './llm-token-sentinel.mjs';
import { readFuseState } from './dispatch-machinery-to-hermes.mjs';

const SYNC_DIR = dirname(fileURLToPath(import.meta.url));
const DEPLOY_DIR = resolve(SYNC_DIR, '../deploy');
const SENTINEL_SCRIPT = join(SYNC_DIR, 'llm-token-sentinel.mjs');

function fmtLocalLogTs(epochMs) {
  const d = new Date(epochMs);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())},${pad(d.getMilliseconds(), 3)}`
  );
}

function makeTempEnv(prefix = 'mdn-sentinel-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(dir, 'state'), { recursive: true });
  return {
    dir,
    paths: {
      agentLogPath: join(dir, 'agent.log'),
      latestPath: join(dir, 'state', 'llm-token-sentinel-latest.json'),
      statePath: join(dir, 'state', 'llm-token-sentinel-state.json'),
      fusePath: join(dir, 'state', 'hermes-alerts-fused.json'),
    },
  };
}

test('parseHermesAgentLogText & summarizeWindowMetrics accurately parse real agent.log lines and break down 1h & 24h by provider/model/platform', () => {
  const nowMs = new Date(2026, 11, 10, 9, 0, 0, 0).getTime();
  const lines = [
    `${fmtLocalLogTs(nowMs - 26 * 3600_000)} INFO [sess_old] agent.turn_context: session=sess_old platform=webhook route=mdn-foundry-alerts`,
    `${fmtLocalLogTs(nowMs - 26 * 3600_000 + 500)} INFO [sess_old] agent.conversation_loop: API call #1: model=deepseek-chat provider=deepseek in=90000 out=1000 total=91000`,
    `${fmtLocalLogTs(nowMs - 5 * 3600_000)} INFO [sess_feishu_1] agent.turn_context: user=sonic session=sess_feishu_1 platform=feishu`,
    `${fmtLocalLogTs(nowMs - 5 * 3600_000 + 200)} INFO [sess_feishu_1] agent.conversation_loop: API call #1: model=deepseek-reasoner provider=deepseek in=12000 out=800 total=12800`,
    `${fmtLocalLogTs(nowMs - 20 * 60_000)} INFO [sess_wh_1] agent.turn_context: session=sess_wh_1 platform=webhook`,
    `${fmtLocalLogTs(nowMs - 19 * 60_000)} INFO [sess_wh_1] agent.conversation_loop: API call #1: model=deepseek-chat provider=deepseek in=100000 out=2000 total=102000`,
    `${fmtLocalLogTs(nowMs - 10 * 60_000)} INFO [sess_cli_1] agent.turn_context: session=sess_cli_1 platform=cli`,
    `${fmtLocalLogTs(nowMs - 9 * 60_000)} INFO [sess_cli_1] agent.conversation_loop: API call #1: model=claude-sonnet-4 provider=anthropic in=5000 out=500 total=5500`,
    `${fmtLocalLogTs(nowMs - 5 * 60_000)} INFO [sess_unmapped] agent.conversation_loop: API call #1: model=deepseek-chat provider=deepseek in=1000 out=200 total=1200`,
  ];

  const { calls, sessionMap } = parseHermesAgentLogText(lines.join('\n'));
  assert.equal(calls.length, 5);
  assert.equal(sessionMap.get('sess_wh_1'), 'webhook');
  assert.equal(sessionMap.get('sess_feishu_1'), 'feishu');

  const m1h = summarizeWindowMetrics(calls, { nowMs, windowMs: 3600_000 });
  assert.equal(m1h.calls, 3);
  assert.equal(m1h.tokens, 102000 + 5500 + 1200);
  assert.equal(m1h.inTokens, 100000 + 5000 + 1000);
  assert.equal(m1h.outTokens, 2000 + 500 + 200);
  assert.equal(m1h.deepseekCalls, 2);
  assert.equal(m1h.deepseekTokens, 102000 + 1200);
  assert.equal(m1h.webhookCalls, 1);
  assert.equal(m1h.webhookTokens, 102000);
  assert.equal(m1h.byProvider.deepseek.calls, 2);
  assert.equal(m1h.byProvider.anthropic.calls, 1);
  assert.equal(m1h.byModel['deepseek-chat'].tokens, 103200);
  assert.equal(m1h.byPlatform.webhook.tokens, 102000);
  assert.equal(m1h.byPlatform.cli.tokens, 5500);
  assert.equal(m1h.byPlatform.unknown.tokens, 1200);

  const m24h = summarizeWindowMetrics(calls, { nowMs, windowMs: 86_400_000 });
  assert.equal(m24h.calls, 4, '26h-old entry must be excluded from 24h window');
  assert.equal(m24h.deepseekCalls, 3);
  assert.equal(m24h.deepseekTokens, 12800 + 102000 + 1200);
  assert.equal(m24h.byPlatform.feishu.calls, 1);
});

test('runTokenSentinel triggers auto-fuse + cooldown Feishu alert on webhook call spike (>50 calls/1h), integrates with rotated .1 log and dispatcher fuse check, and respects cooldown', async () => {
  const { dir, paths } = makeTempEnv();
  try {
    const nowMs = new Date(2026, 11, 10, 9, 0, 0, 0).getTime();
    // Put turn_context in rotated agent.log.1 and 52 webhook API calls across .1 and main log
    const rotatedLines = [
      `${fmtLocalLogTs(nowMs - 40 * 60_000)} INFO [sess_storm] agent.turn_context: session=sess_storm platform=webhook`,
    ];
    for (let i = 1; i <= 20; i += 1) {
      rotatedLines.push(
        `${fmtLocalLogTs(nowMs - (40 - i) * 60_000)} INFO [sess_storm] agent.conversation_loop: API call #${i}: model=deepseek-chat provider=deepseek in=40000 out=1000 total=41000`,
      );
    }
    const currentLines = [];
    for (let i = 21; i <= 52; i += 1) {
      currentLines.push(
        `${fmtLocalLogTs(nowMs - (55 - i) * 60_000)} INFO [sess_storm] agent.conversation_loop: API call #${i}: model=deepseek-chat provider=deepseek in=40000 out=1000 total=41000`,
      );
    }
    writeFileSync(`${paths.agentLogPath}.1`, rotatedLines.join('\n') + '\n', 'utf8');
    writeFileSync(paths.agentLogPath, currentLines.join('\n') + '\n', 'utf8');

    const sentAlerts = [];
    const r1 = await runTokenSentinel({
      apply: true,
      nowMs,
      paths,
      feishuUserId: 'ou_test_recipient',
      env: {},
      sendFeishu: async args => {
        assert.ok(args.idempotencyKey.length <= 50);
        sentAlerts.push(args);
        return { deliveryId: args.idempotencyKey };
      },
    });

    assert.equal(r1.status, 'alert');
    assert.equal(r1.triggered, true);
    assert.equal(r1.metrics1h.calls, 52);
    assert.equal(r1.metrics1h.webhookCalls, 52);
    assert.equal(r1.webhookDominant, true);
    assert.equal(r1.autoFused, true);
    assert.equal(r1.fuseActive, true);
    assert.equal(r1.alertSent, true);
    assert.equal(sentAlerts.length, 1);

    // Check atomic 0600 files created
    assert.equal(existsSync(paths.latestPath), true);
    assert.equal(existsSync(paths.fusePath), true);
    assert.equal(statSync(paths.latestPath).mode & 0o777, 0o600);
    assert.equal(statSync(paths.fusePath).mode & 0o777, 0o600);

    // Verify dispatch-machinery-to-hermes reads the auto-written fuse file as active
    const fuseCheck = readFuseState(paths.fusePath, nowMs);
    assert.equal(fuseCheck.fused, true);
    assert.equal(fuseCheck.triggeredBy, 'llm-token-sentinel');

    // Run again 1 min later (still 52 calls in 1h window, within 2h cooldown) -> alert suppressed by cooldown!
    const r2 = await runTokenSentinel({
      apply: true,
      nowMs: nowMs + 60_000,
      paths,
      feishuUserId: 'ou_test_recipient',
      env: {},
      sendFeishu: async args => {
        sentAlerts.push(args);
        return { deliveryId: args.idempotencyKey };
      },
    });
    assert.equal(r2.triggered, true);
    assert.equal(r2.alertSent, false);
    assert.equal(r2.alertSuppressedByCooldown, true);
    assert.equal(sentAlerts.length, 1);

    // Unfuse removes fuse file cleanly
    const rUnfuse = await runTokenSentinel({ unfuse: true, nowMs: nowMs + 2 * 60_000, paths });
    assert.equal(rUnfuse.status, 'unfused');
    assert.equal(rUnfuse.existed, true);
    assert.equal(existsSync(paths.fusePath), false);
    assert.equal(readFuseState(paths.fusePath, nowMs + 2 * 60_000).fused, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runTokenSentinel triggers on >5M tokens/1h for non-webhook interactive traffic without auto-fusing alert dispatcher', async () => {
  const { dir, paths } = makeTempEnv();
  try {
    const nowMs = new Date(2026, 11, 10, 10, 0, 0, 0).getTime();
    const lines = [
      `${fmtLocalLogTs(nowMs - 15 * 60_000)} INFO [sess_interactive] agent.turn_context: session=sess_interactive platform=feishu`,
      `${fmtLocalLogTs(nowMs - 10 * 60_000)} INFO [sess_interactive] agent.conversation_loop: API call #1: model=deepseek-chat provider=deepseek in=5200000 out=50000 total=5250000`,
    ];
    writeFileSync(paths.agentLogPath, lines.join('\n') + '\n', 'utf8');

    const sentAlerts = [];
    const r = await runTokenSentinel({
      apply: true,
      nowMs,
      paths,
      feishuUserId: 'ou_test_recipient',
      env: {},
      sendFeishu: async args => {
        sentAlerts.push(args);
        return { deliveryId: args.idempotencyKey };
      },
    });

    assert.equal(r.triggered, true);
    assert.equal(r.metrics1h.tokens, 5_250_000);
    assert.equal(r.webhookDominant, false);
    assert.equal(r.autoFused, false);
    assert.equal(existsSync(paths.fusePath), false, 'Non-webhook spike must NOT auto-fuse alert dispatcher');
    assert.equal(r.alertSent, true);
    assert.equal(sentAlerts.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI --summary and --unfuse work cleanly in isolated env, and plist template + ctl wiring are valid', () => {
  const { dir, paths } = makeTempEnv();
  try {
    const nowMs = Date.now();
    const lines = [
      `${fmtLocalLogTs(nowMs - 10 * 60_000)} INFO [s1] agent.turn_context: session=s1 platform=feishu`,
      `${fmtLocalLogTs(nowMs - 9 * 60_000)} INFO [s1] agent.conversation_loop: API call #1: model=deepseek-chat provider=deepseek in=15000 out=1200 total=16200`,
    ];
    writeFileSync(paths.agentLogPath, lines.join('\n') + '\n', 'utf8');

    const env = {
      ...process.env,
      MDN_COMPANY_HOME: dir,
      HERMES_AGENT_LOG_PATH: paths.agentLogPath,
      MDN_ALERT_FUSE_PATH: paths.fusePath,
    };

    const summaryOut = execFileSync(process.execPath, [SENTINEL_SCRIPT, '--summary'], { encoding: 'utf8', env });
    const firstNewline = summaryOut.indexOf('\n');
    assert.ok(firstNewline > 0);
    const headline = summaryOut.slice(0, firstNewline);
    const jsonPayload = JSON.parse(summaryOut.slice(firstNewline + 1));
    assert.match(headline, /24h LLM 用量摘要.*DeepSeek 1 次调用/);
    assert.equal(jsonPayload.mode, 'summary');
    assert.equal(jsonPayload.metrics24h.deepseekCalls, 1);
    assert.equal(jsonPayload.metrics24h.deepseekTokens, 16200);

    // Create fuse and clear via CLI --unfuse
    writeFileSync(paths.fusePath, JSON.stringify({ fused: true, reason: 'test' }), 'utf8');
    const unfuseOut = execFileSync(process.execPath, [SENTINEL_SCRIPT, '--unfuse'], { encoding: 'utf8', env });
    const unfuseJson = JSON.parse(unfuseOut);
    assert.equal(unfuseJson.status, 'unfused');
    assert.equal(unfuseJson.existed, true);
    assert.equal(existsSync(paths.fusePath), false);

    // Validate LaunchAgent plist template and mdn-company-ctl.sh
    const plistPath = join(DEPLOY_DIR, 'com.mandonothing.mdn-company.llm-token-sentinel.plist.template');
    const plistXml = readFileSync(plistPath, 'utf8');
    assert.match(plistXml, /<string>com\.mandonothing\.mdn-company\.llm-token-sentinel<\/string>/);
    assert.match(plistXml, /<key>MDN_SELF_FEISHU_USER_ID<\/key>\s*<string>__MDN_SELF_FEISHU_USER_ID__<\/string>/);
    assert.match(plistXml, /<key>StartInterval<\/key>\s*<integer>1800<\/integer>/);
    assert.match(plistXml, /<key>RunAtLoad<\/key>\s*<true\/>/);
    assert.match(plistXml, /<string>__NODE_BIN__<\/string>\s*<string>__SCRIPT_PATH__<\/string>\s*<string>--apply<\/string>/);
    assert.match(plistXml, /<string>__LOG_PATH__<\/string>/);

    const ctlPath = join(DEPLOY_DIR, 'mdn-company-ctl.sh');
    execFileSync('/bin/bash', ['-n', ctlPath], { encoding: 'utf8' });
    const ctlContent = readFileSync(ctlPath, 'utf8');
    assert.match(ctlContent, /token-sentinel\)/);
    assert.match(ctlContent, /llm-token-sentinel\.mjs" \$\{1\+"\$@"\}/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-1: readFuseState / isFuseCurrentlyActive fail CLOSED on corrupt fuse JSON so --summary reports fuseActive=true', async () => {
  const { dir, paths } = makeTempEnv();
  try {
    const nowMs = new Date(2026, 11, 10, 9, 30, 0, 0).getTime();
    writeFileSync(paths.fusePath, '{not valid json', { mode: 0o600 });

    const st = readSentinelFuseState(paths.fusePath, nowMs);
    assert.equal(st.active, true);
    assert.equal(st.corrupt, true);
    assert.equal(st.reason, 'corrupt_fuse_file');
    assert.deepEqual(isFuseCurrentlyActive(paths.fusePath, nowMs), st);

    const summaryReport = await runTokenSentinel({ summary: true, nowMs, paths, env: {} });
    assert.equal(summaryReport.fuseActive, true);
    assert.equal(summaryReport.fuseCorrupt, true);
    assert.equal(summaryReport.fuseReason, 'corrupt_fuse_file');
    assert.match(summaryReport.summaryLine, /告警熔断=已触发/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P2-3 & P2-5: sentinel requires MDN_ALERT_FEISHU_USER_ID or MDN_SELF_FEISHU_USER_ID and never vacuously triggers webhookDominant when maxCalls1h=0', async () => {
  const { dir, paths } = makeTempEnv();
  try {
    assert.equal(resolveFeishuAlertUserId(undefined, {}), '');
    assert.equal(resolveFeishuAlertUserId(undefined, { MDN_SELF_FEISHU_USER_ID: 'ou_self_only' }), 'ou_self_only');
    await assert.rejects(
      () => sendSentinelFeishuAlert({ text: 'spike', env: {} }),
      new RegExp(MISSING_FEISHU_USER_ID_ERROR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    );

    const nowMs = new Date(2026, 11, 10, 10, 30, 0, 0).getTime();
    // 1 non-webhook CLI call with 0 tokens and maxCalls1h=0: triggered=true, webhookCalls=0 -> webhookDominant MUST be false!
    const lines = [
      `${fmtLocalLogTs(nowMs - 5 * 60_000)} INFO [sess_cli_zero] agent.turn_context: session=sess_cli_zero platform=cli`,
      `${fmtLocalLogTs(nowMs - 4 * 60_000)} INFO [sess_cli_zero] agent.conversation_loop: API call #1: model=deepseek-chat provider=deepseek in=0 out=0 total=0`,
    ];
    writeFileSync(paths.agentLogPath, lines.join('\n') + '\n', 'utf8');

    const rNoUid = await runTokenSentinel({
      apply: true,
      maxCalls1h: 0,
      nowMs,
      paths,
      env: {},
      sendFeishu: async () => {
        throw new Error('should fail before invoking sendFeishu');
      },
    });

    assert.equal(rNoUid.triggered, true);
    assert.equal(rNoUid.webhookDominant, false, 'webhookDominant MUST NOT be vacuously true when maxCalls1h=0 and webhookCalls=0');
    assert.equal(rNoUid.autoFused, false);
    assert.equal(existsSync(paths.fusePath), false);
    assert.equal(rNoUid.alertSent, false);
    assert.equal(rNoUid.alertError, MISSING_FEISHU_USER_ID_ERROR);
    assert.equal(existsSync(paths.statePath), false, 'Cooldown state must not be recorded on missing-user-id error');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sentinel aggregates personal_life_sync direct DeepSeek llm-usage.jsonl alongside Hermes agent.log and alerts on spike without webhook auto-fuse', async () => {
  const { dir, paths } = makeTempEnv();
  try {
    const nowMs = new Date(2026, 11, 23, 18, 0, 0, 0).getTime();
    const personalUsageLogPath = join(dir, 'personal-llm-usage.jsonl');
    const entries = [];
    for (let i = 0; i < 6; i++) {
      entries.push(JSON.stringify({
        timestampMs: nowMs - (i + 1) * 60_000,
        timestampIso: new Date(nowMs - (i + 1) * 60_000).toISOString(),
        provider: 'deepseek',
        model: i % 2 === 0 ? 'deepseek-flash' : 'deepseek-chat',
        platform: 'personal_life_sync',
        pass: i % 2 === 0 ? 'wechat_primary' : 'wechat_omission_review',
        requestId: `req-personal-${i}`,
        inTokens: 10000,
        outTokens: 500,
        totalTokens: 10500,
      }));
    }
    writeFileSync(personalUsageLogPath, entries.join('\n') + '\nnot-json-ignored\n', 'utf8');
    writeFileSync(paths.agentLogPath, '', 'utf8');

    const sent = [];
    const report = await runTokenSentinel({
      apply: true,
      maxCalls1h: 5,
      nowMs,
      paths: { ...paths, personalUsageLogPath },
      env: { MDN_SELF_FEISHU_USER_ID: 'ou_test_self' },
      sendFeishu: async payload => {
        sent.push(payload);
        return { deliveryId: payload.idempotencyKey };
      },
    });
    assert.equal(report.triggered, true);
    assert.equal(report.webhookDominant, false);
    assert.equal(report.autoFused, false);
    assert.equal(report.alertSent, true);
    assert.equal(sent.length, 1);
    assert.equal(report.metrics1h.calls, 6);
    assert.equal(report.metrics1h.deepseekCalls, 6);
    assert.equal(report.metrics1h.deepseekTokens, 63000);
    assert.equal(report.metrics1h.byPlatform.personal_life_sync.calls, 6);
    assert.equal(report.metrics24h.byPlatform.personal_life_sync.tokens, 63000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
