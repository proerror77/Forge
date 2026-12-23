import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WECHAT_RETRY_BACKOFF_MS,
  collectWeChatChannel,
  extractPersonalChunk,
  filterRetryBackoffUnits,
  filterUnextractedGmailThreads,
  personalSegmentFingerprint,
  recordPersonalLlmUsage,
  updateGmailExtractedState,
  updateRetryBackoffState,
} from './sync-personal-life.mjs';
import { reviewEligibility } from './wechat-action-review.mjs';

const nowMs = Date.parse('2026-12-23T18:00:00+08:00');
const iso = offsetSec => new Date(nowMs + offsetSec * 1000).toISOString();

test('collectWeChatChannel attributes verified 1:1 DM inbound messages (senderId === sessionKey) to peer remark title so remark!=nickname never triggers invalid_omission_input', async () => {
  const conv = {
    rawKey: 'wx:wxid_contact_remark',
    rawSourceRef: 'wxid_contact_remark',
    peerName: 'Remark Name ASCII',
    isGroup: false,
    messages: [
      { id: 'm1', occurredAt: iso(-60), direction: 'outbound', sender: '我', text: '晚上一起吃饭吗' },
      { id: 'm2', occurredAt: iso(-30), direction: 'inbound', sender: '完全不同的中文昵称', senderId: 'wxid_contact_remark', text: '好呀，七点见' },
    ],
  };
  const foreignConv = {
    rawKey: 'wx:wxid_foreign_test',
    rawSourceRef: 'wxid_foreign_test',
    peerName: 'Expected Peer',
    isGroup: false,
    messages: [
      { id: 'm3', occurredAt: iso(-30), direction: 'inbound', sender: '陌生人乙', senderId: 'wxid_somebody_else', text: '帮我订车票' },
    ],
  };
  const snap = {
    channelStatus: { wechat: 'ok' },
    channelMeta: { wechat: { daemonSearch: { ownerFingerprint: 'me' } } },
    companyRoutedRawKeys: {},
    channels: { wechat: [conv, foreignConv] },
  };
  const res = await collectWeChatChannel(3, 20, 18, {
    nowMs,
    sharedOnly: true,
    withLock: (_, fn) => fn(),
    readSnapshot: () => snap,
    readWindow: async () => ({
      allowed: new Set(['wxid_contact_remark', 'wxid_foreign_test']),
      items: [conv, foreignConv],
      meta: { daemonSearch: { ownerFingerprint: 'me' } },
    }),
  });

  const verifiedThread = res.threads.find(t => t.sessionKey === 'wxid_contact_remark');
  assert.ok(verifiedThread);
  assert.equal(reviewEligibility({ ...verifiedThread, kind: 'wechat_thread', _evidenceId: 'ev-1' }, 0).invalid, false);
  assert.match(verifiedThread.transcript, /Remark Name ASCII: 好呀，七点见/);

  // Unverified / foreign senderId stays fail-closed and is still rejected by reviewEligibility
  const foreignThread = res.threads.find(t => t.sessionKey === 'wxid_foreign_test');
  assert.ok(foreignThread);
  assert.equal(reviewEligibility({ ...foreignThread, kind: 'wechat_thread', _evidenceId: 'ev-2' }, 0).invalid, true);
  assert.match(foreignThread.transcript, /陌生人乙: 帮我订车票/);
});

test('extractPersonalChunk rejects invalid_omission_input BEFORE calling Pass-1 or Pass-2 LLM (zero paid calls)', async () => {
  const at = '[2026-12-23T08:30:00+08:00] ';
  const chunk = [
    { kind: 'wechat_thread', isGroup: false, title: '甲', _evidenceId: 'ev-a', _interactionId: 'int-1', transcript: at + '我: 我等一下要去跑步' },
    { kind: 'wechat_thread', isGroup: false, title: '甲', _evidenceId: 'ev-b', _interactionId: 'int-1', transcript: at + '乙: 发言人冲突行' },
  ];
  let pass1Calls = 0;
  let pass2Calls = 0;
  const result = await extractPersonalChunk(
    {},
    chunk,
    {},
    async () => { pass1Calls += 1; return {}; },
    async () => { pass2Calls += 1; return { review: [] }; },
  );
  assert.equal(pass1Calls, 0, 'Pass-1 LLM MUST NOT be called when reviewEligibility is deterministically invalid');
  assert.equal(pass2Calls, 0, 'Pass-2 LLM MUST NOT be called when reviewEligibility is deterministically invalid');
  assert.equal(result.ok, false);
  assert.equal(result.batch, null);
  assert.deepEqual(result.confirmed, []);
  assert.equal(result.held.at(-1)?.reason, 'invalid_omission_input');
  assert.equal(result.review.some(r => r.evidenceId === 'ev-a' && r.reason === 'activity_without_time'), true);
});

test('retry backoff escalates 30m -> 2h -> 6h -> 24h, resets on content change or confirmation, and prunes stale entries', () => {
  const u1 = { kind: 'wechat_thread', sessionKey: 'wx1', startAt: iso(-120), endAt: iso(-60), transcript: 'line1' };
  const k1 = personalSegmentFingerprint(u1, 'wx1');
  const reasons = new Map([[k1, 'cross_segment']]);

  let state = {};
  for (let attempt = 0; attempt < 5; attempt++) {
    state = updateRetryBackoffState(state, new Set([k1]), new Set(), reasons, nowMs);
    const expectedDelay = WECHAT_RETRY_BACKOFF_MS[Math.min(attempt, WECHAT_RETRY_BACKOFF_MS.length - 1)];
    assert.equal(state[k1].attempts, attempt + 1);
    assert.equal(Date.parse(state[k1].nextRetryAt), nowMs + expectedDelay);
    assert.equal(state[k1].lastReason, 'cross_segment');

    // Inside cooldown -> skipped
    const during = filterRetryBackoffUnits([u1], state, nowMs + expectedDelay - 1000);
    assert.equal(during.ready.length, 0);
    assert.equal(during.skipped.length, 1);

    // After cooldown -> ready again
    const after = filterRetryBackoffUnits([u1], state, nowMs + expectedDelay + 1000);
    assert.equal(after.ready.length, 1);
    assert.equal(after.skipped.length, 0);
  }

  // New message appended changes fingerprint -> runs immediately despite backoff on old content
  const u1Updated = { ...u1, transcript: 'line1\nline2' };
  assert.equal(filterRetryBackoffUnits([u1Updated], state, nowMs + 1000).ready.length, 1);

  // Confirmation clears backoff entry
  const cleared = updateRetryBackoffState(state, new Set([k1]), new Set([k1]), new Map(), nowMs + 1000);
  assert.equal(cleared[k1], undefined);

  // Entries older than 7 days are pruned
  const pruned = updateRetryBackoffState(state, new Set(), new Set(), new Map(), nowMs + 8 * 86_400_000);
  assert.deepEqual(pruned, {});
});

test('Gmail extraction fingerprint cache skips unchanged threads, re-extracts on new reply, and prunes after 14 days', () => {
  const g1 = { sessionKey: 'gmail-thread-abc', startAt: iso(-600), endAt: iso(-300), transcript: '[t] sender: Flight booked' };
  const fp1 = personalSegmentFingerprint({ ...g1, kind: 'gmail_thread' }, g1.sessionKey);

  assert.equal(filterUnextractedGmailThreads([g1], {}, nowMs).ready.length, 1);

  const cached = updateGmailExtractedState({}, new Set([fp1]), nowMs);
  assert.equal(filterUnextractedGmailThreads([g1], cached, nowMs + 600_000).ready.length, 0);
  assert.equal(filterUnextractedGmailThreads([g1], cached, nowMs + 600_000).skipped.length, 1);

  // Updated thread (new reply) gets a new fingerprint and is extracted immediately
  const g1Reply = { ...g1, endAt: iso(-60), transcript: g1.transcript + '\n[t2] sender: Gate changed' };
  assert.equal(filterUnextractedGmailThreads([g1Reply], cached, nowMs + 600_000).ready.length, 1);

  // Expired (>14d) entry is pruned
  const pruned = updateGmailExtractedState(cached, new Set(), nowMs + 15 * 86_400_000);
  assert.deepEqual(pruned, {});
});

test('malformed or truncated Gmail JSON (e.g. \'{"events":[\') fails closed and is never treated as a valid cached extraction', async t => {
  const mail = {
    kind: 'gmail_thread',
    subject: 'Flight Confirmation',
    senderName: 'Airline',
    isBooking: true,
    startAt: iso(-600),
    endAt: iso(-300),
    _evidenceId: 'ev-mail-1',
    _interactionId: 'int-mail-1',
    transcript: '[2026-12-23T08:00] Airline: Flight Confirmation',
  };

  // Truncated completion from real callLlmExtractor -> must return ok=false, batch=null
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({
      id: 'req-trunc-1',
      model: 'deepseek-flash',
      usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
      choices: [{ message: { content: '{"events":[' } }],
    }),
  }));
  const truncated = await extractPersonalChunk(
    {},
    [mail],
    { baseUrl: 'https://example.invalid', model: 'deepseek-flash', apiKey: 'test-key' },
  );
  assert.equal(truncated.ok, false);
  assert.equal(truncated.batch, null);
  assert.equal(truncated.held.at(-1)?.reason, 'invalid_gmail_extraction');

  // Length-truncated completion (finish_reason='length') even with partial JSON -> fails closed
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({
      id: 'req-len-1',
      model: 'deepseek-flash',
      usage: { prompt_tokens: 100, completion_tokens: 4096, total_tokens: 4196 },
      choices: [{ finish_reason: 'length', message: { content: '{"events":[]}' } }],
    }),
  }));
  const lengthTruncated = await extractPersonalChunk(
    {},
    [mail],
    { baseUrl: 'https://example.invalid', model: 'deepseek-flash', apiKey: 'test-key' },
  );
  assert.equal(lengthTruncated.ok, false);
  assert.equal(lengthTruncated.batch, null);
  assert.equal(lengthTruncated.held.at(-1)?.reason, 'invalid_gmail_extraction');

  // Empty `{}` or non-array field from custom extractor -> also rejected fail-closed
  for (const bad of [{}, { events: 'not-an-array' }, { tasks: [], events: null }, null]) {
    const res = await extractPersonalChunk({}, [mail], {}, async () => bad);
    assert.equal(res.ok, false);
    assert.equal(res.batch, null);
    assert.equal(res.held.at(-1)?.reason, 'invalid_gmail_extraction');
  }

  // Valid structured Gmail extraction returns ok=true with batch
  const valid = await extractPersonalChunk({}, [mail], {}, async () => ({ events: [], tasks: [] }));
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.batch, { events: [], tasks: [] });
});

test('extractPersonalChunk forwards usage telemetry and recordPersonalLlmUsage writes sanitized 0600 JSONL with zero content leakage', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-llm-usage-'));
  const usagePath = join(dir, 'llm-usage.jsonl');
  try {
    const at = '[2026-12-23T08:30:00+08:00] ';
    const chunk = [
      { kind: 'wechat_thread', isGroup: false, title: '甲', _evidenceId: 'ev-u1', _interactionId: 'int-1', transcript: at + '我: 绝密私聊内容' },
    ];
    const events = [];
    const result = await extractPersonalChunk(
      {},
      chunk,
      {
        onUsage: async ev => {
          events.push(ev);
          await recordPersonalLlmUsage(usagePath, { ...ev, timestampMs: nowMs });
        },
      },
      async (_, __, record) => {
        await record({ id: 'req-p1', model: 'deepseek-flash', usage: { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 } });
        return { people: [], preferences: [], matters: [], decisions: [], commitments: [], events: [], tasks: [], audit: [[1, '闲聊', '测试']] };
      },
      async (_, __, record) => {
        await record({ id: 'req-p2', model: 'deepseek-chat', usage: { prompt_tokens: 400, completion_tokens: 30, total_tokens: 430 } });
        return { review: [] };
      },
    );
    assert.equal(result.ok, true);
    assert.equal(events.length, 2);
    const raw = readFileSync(usagePath, 'utf8');
    assert.equal(statSync(usagePath).mode & 0o777, 0o600);
    assert.doesNotMatch(raw, /绝密私聊内容/);
    const rows = raw.trim().split('\n').map(l => JSON.parse(l));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].provider, 'deepseek');
    assert.equal(rows[0].platform, 'personal_life_sync');
    assert.equal(rows[0].pass, 'wechat_primary');
    assert.equal(rows[0].totalTokens, 1280);
    assert.equal(rows[1].pass, 'wechat_omission_review');
    assert.equal(rows[1].model, 'deepseek-chat');
    assert.equal(rows[1].totalTokens, 430);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
