import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  buildIntakePayload,
  buildIntakePlan,
  classifyConversationRules,
  collectAndIngest,
  collectWechatChannel,
  evaluateLayer1PreFilter,
  evaluateUnmatchedGroupPreFilter,
  isWechatSystemOrServiceAccount,
} from './collect-comm-intake.mjs';
import {
  createWechatFtsFallback,
  extractUnknownShardsFromStderr,
  extractWechatMessageStableId,
  loadWechatOfficialAccountUsernames,
  mergeWechatHistoryWithFts,
  shouldTriggerWechatFtsFallback,
} from './wechat-fts-fallback.mjs';
import { readFreshUnifiedChannelSnapshot } from './unified-channel-bus.mjs';
import {
  buildPersonalWechatSyncReceipt,
  collectWeChatChannel as collectPersonalWeChatChannel,
} from '../../personal-foundry/sync/sync-personal-life.mjs';

function createSyntheticWechatStorage(rootDir, accountDir = 'sonic0923_aa22', { contacts = [], name2id = [], shards = {} } = {}) {
  const dbStorageDir = join(rootDir, accountDir, 'db_storage');
  const msgDir = join(dbStorageDir, 'message');
  const contactDir = join(dbStorageDir, 'contact');
  mkdirSync(msgDir, { recursive: true });
  mkdirSync(contactDir, { recursive: true });

  const ftsDbPath = join(msgDir, 'message_fts.db');
  const contactDbPath = join(contactDir, 'contact.db');
  const sqlEscape = v => `'${String(v).replaceAll("'", "''")}'`;

  const ftsSql = [
    'CREATE TABLE name2id(username TEXT PRIMARY KEY);',
    ...name2id.map(u => `INSERT INTO name2id(username) VALUES (${sqlEscape(u)});`),
  ];

  const shardNames = Object.keys(shards).length > 0
    ? Object.keys(shards)
    : ['message_fts_v4_0_content', 'message_fts_v4_1_content', 'message_fts_v4_2_content', 'message_fts_v4_3_content'];

  for (const tbl of shardNames) {
    ftsSql.push(`CREATE TABLE "${tbl}"(id INTEGER PRIMARY KEY, c0, c1, c2, c3, c4, c5, c6);`);
    for (const row of shards[tbl] ?? []) {
      const c0 = row.c0 === null ? 'NULL' : sqlEscape(row.c0);
      ftsSql.push(
        `INSERT INTO "${tbl}"(c0, c1, c2, c3, c4, c5, c6) VALUES (${c0}, ${row.c1}, ${row.c2}, ${row.c3}, ${row.c4}, ${row.c5}, ${row.c6});`,
      );
    }
  }
  execFileSync('sqlite3', [ftsDbPath], { input: ftsSql.join('\n') + '\n', encoding: 'utf8' });

  const contactSql = [
    'CREATE TABLE contact(id INTEGER PRIMARY KEY, username TEXT, remark TEXT, nick_name TEXT, verify_flag INTEGER DEFAULT 0);',
    ...contacts.map(
      c =>
        `INSERT INTO contact(username, remark, nick_name, verify_flag) VALUES (${sqlEscape(c.username)}, ${sqlEscape(c.remark ?? '')}, ${sqlEscape(c.nick_name ?? '')}, ${Number(c.verify_flag ?? 0)});`,
    ),
  ];
  execFileSync('sqlite3', [contactDbPath], { input: contactSql.join('\n') + '\n', encoding: 'utf8' });

  return { ftsDbPath, contactDbPath, dbStorageDir };
}

test('mdn-foundry collectWechatChannel healthy path does NOT invoke FTS fallback', async () => {
  const nowIso = '2026-12-09T03:00:00.000Z';
  const startMs = Date.parse(nowIso) - 48 * 3600_000;
  const sessionTs = Math.floor(Date.parse('2026-12-09T02:50:00.000Z') / 1000);
  let ftsCalls = 0;

  const res = await collectWechatChannel({
    startMs,
    nowIso,
    ftsFallback: {
      async querySessionMessages() {
        ftsCalls += 1;
        return { ok: true, used: true, messages: [] };
      },
    },
    execJson: async (_cmd, args) => {
      if (args.includes('sessions')) {
        return {
          meta: { status: 'ok', unknown_shards: [] },
          sessions: [
            { username: 'wxid_client_lucy', chat: 'Lucy', chat_type: 'private', timestamp: sessionTs },
          ],
        };
      }
      return {
        meta: {
          status: 'ok',
          unknown_shards: [],
          chat_latest_timestamp: sessionTs - 10,
          session_last_timestamp: sessionTs,
        },
        messages: [
          { sender: 'Lucy', content: '下周可以安排 SOW 评审吗', timestamp: sessionTs - 10, type: '文本' },
        ],
      };
    },
  });

  assert.equal(ftsCalls, 0);
  assert.equal(res.items.length, 1);
  assert.equal(res.meta.stale, false);
  assert.deepEqual(res.meta.unknownShards, []);
  assert.deepEqual(res.meta.staleChats, []);
  assert.equal(res.meta.ftsFallbackUsed, false);
  assert.equal(res.meta.ftsRecoveredThreads, 0);
  assert.equal(res.meta.ftsRecoveredMessages, 0);
  assert.equal(res.meta.ftsLatestTs, null);
});

test('mdn-foundry collectWechatChannel recovers multi-shard FTS messages, resolves contacts & self, deduplicates, caps, and recomputes staleChats', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-wx-fts-stale-'));
  try {
    const nowIso = '2026-12-09T03:00:00.000Z';
    const startMs = Date.parse(nowIso) - 72 * 3600_000;
    const tOld = Math.floor(Date.parse('2026-12-08T01:00:00.000Z') / 1000);
    const tNew1 = Math.floor(Date.parse('2026-12-09T01:30:00.000Z') / 1000);
    const tNew2 = Math.floor(Date.parse('2026-12-09T02:00:00.000Z') / 1000);
    const tNew3 = Math.floor(Date.parse('2026-12-09T02:20:00.000Z') / 1000);
    const tNew4 = Math.floor(Date.parse('2026-12-09T02:40:00.000Z') / 1000);
    const tBehind = tNew4 + 500;

    // name2id: 1=sonic0923, 2=wxid_walter, 3=wxid_franziska, 4=wxid_still_behind
    createSyntheticWechatStorage(tmp, 'sonic0923_aa22', {
      name2id: ['sonic0923', 'wxid_walter', 'wxid_franziska', 'wxid_still_behind'],
      contacts: [
        { username: 'sonic0923', remark: '', nick_name: 'sonic shih' },
        { username: 'wxid_walter', remark: 'Walter 客户', nick_name: 'WalterN' },
        { username: 'wxid_franziska', remark: '', nick_name: 'Franziska' },
        { username: 'wxid_still_behind', remark: 'Ken', nick_name: 'KenN' },
      ],
      shards: {
        message_fts_v4_0_content: [
          // Overlap within ±2s of wx history -> must dedupe
          { c0: '我们想推进 AI 转型试点方案', c1: 1, c2: tOld * 1000, c3: 1, c4: 2, c5: 2, c6: tOld + 2 },
          { c0: '报价单已经内部过完了', c1: 2, c2: tNew1 * 1000, c3: 1, c4: 2, c5: 2, c6: tNew1 },
        ],
        message_fts_v4_1_content: [
          { c0: '太好了，我下午发新版 SOW 给你', c1: 3, c2: tNew2 * 1000, c3: 244813135921, c4: 2, c5: 1, c6: tNew2 },
        ],
        message_fts_v4_2_content: [
          { c0: '明天上午10点拉会确认排期', c1: 4, c2: tNew3 * 1000, c3: 17179869233, c4: 2, c5: 2, c6: tNew3 },
          // Franziska thread where wx history threw error -> recovered from FTS (no session summary fallback!)
          { c0: '请发一下 ManDoNothing 公司介绍和案例', c1: 5, c2: tNew4 * 1000, c3: 1, c4: 3, c5: 3, c6: tNew4 },
        ],
        message_fts_v4_3_content: [
          { c0: '确认最终合同条款版本', c1: 6, c2: tNew4 * 1000, c3: 154618822705, c4: 2, c5: 2, c6: tNew4 },
          // Ken only has an old text message 500s behind tBehind -> remains in staleChats
          { c0: '稍后发你架构图', c1: 7, c2: tNew4 * 1000, c3: 1, c4: 4, c5: 4, c6: tNew4 },
        ],
      },
    });

    const res = await collectWechatChannel({
      startMs,
      nowIso,
      maxMsgsPerChat: 4,
      ftsOptions: { cacheDir: tmp, autoRefresh: false },
      execJson: async (_cmd, args) => {
        if (args.includes('sessions')) {
          return {
            meta: { status: 'possibly_stale_unknown_shards', unknown_shards: ['message/message_1.db'] },
            sessions: [
              { username: 'wxid_walter', chat: 'Walter', chat_type: 'private', timestamp: tNew4 + 30 },
              { username: 'wxid_franziska', chat: 'Franziska', chat_type: 'private', timestamp: tNew4 + 15, summary: '截断摘要' },
              { username: 'wxid_still_behind', chat: 'Ken', chat_type: 'private', timestamp: tBehind },
            ],
          };
        }
        const target = args[2];
        if (target === 'wxid_walter') {
          return {
            meta: {
              status: 'possibly_stale_unknown_shards',
              unknown_shards: ['message/message_1.db'],
              chat_latest_timestamp: tOld,
              session_last_timestamp: tNew4 + 30,
            },
            messages: [{ sender: 'Walter', content: '我们想推进 AI 转型试点方案', timestamp: tOld, type: '文本' }],
          };
        }
        if (target === 'wxid_franziska' || target === 'Franziska') {
          throw new Error('wx history shard unavailable');
        }
        return {
          meta: {
            status: 'possibly_stale_unknown_shards',
            unknown_shards: ['message/message_1.db'],
            chat_latest_timestamp: tOld,
            session_last_timestamp: tBehind,
          },
          messages: [],
        };
      },
    });

    assert.equal(res.items.length, 3);
    assert.deepEqual(res.meta.unknownShards, ['message/message_1.db']);
    assert.equal(res.meta.ftsFallbackUsed, true);
    assert.equal(res.meta.ftsRecoveredThreads, 3);
    // Walter capped to newest 4 (all 4 from FTS after dedupe pushed tOld out), Franziska: 1, Ken: 1 => 6 total
    assert.equal(res.meta.ftsRecoveredMessages, 6);
    assert.equal(res.meta.ftsLatestTs, tNew4);
    assert.equal(res.meta.stale, true);
    assert.equal(res.meta.staleChats.length, 1);
    assert.equal(res.meta.staleChats[0].username, 'wxid_still_behind');

    // Walter messages: capped at 4 newest, self message has direction='outbound'
    const walter = res.items.find(c => c.rawSourceRef === 'wxid_walter');
    assert.ok(walter);
    assert.equal(walter.messages.length, 4);
    assert.deepEqual(
      walter.messages.map(m => m.text),
      ['报价单已经内部过完了', '太好了，我下午发新版 SOW 给你', '明天上午10点拉会确认排期', '确认最终合同条款版本'],
    );
    assert.equal(walter.messages[0].sender, 'Walter 客户');
    assert.equal(walter.messages[0].direction, 'inbound');
    assert.equal(walter.messages[1].sender, '我');
    assert.equal(walter.messages[1].direction, 'outbound');

    // Franziska recovered real message instead of falling back to fromSessionSummary
    const franz = res.items.find(c => c.rawSourceRef === 'wxid_franziska');
    assert.ok(franz);
    assert.equal(franz.messages.length, 1);
    assert.equal(franz.messages[0].fromSessionSummary, undefined);
    assert.equal(franz.messages[0].text, '请发一下 ManDoNothing 公司介绍和案例');
    assert.equal(franz.messages[0].sender, 'Franziska');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('mdn-foundry collectWechatChannel falls back cleanly when wx rejects --with-meta and triggers FTS via >120s session lag', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-wx-fts-lag-'));
  try {
    const nowIso = '2026-12-09T03:00:00.000Z';
    const startMs = Date.parse(nowIso) - 48 * 3600_000;
    const tOld = Math.floor(Date.parse('2026-12-08T10:00:00.000Z') / 1000);
    const tNew = Math.floor(Date.parse('2026-12-09T02:55:00.000Z') / 1000);

    createSyntheticWechatStorage(tmp, 'sonic0923_aa22', {
      name2id: ['sonic0923', 'wxid_partner_kevin'],
      contacts: [{ username: 'wxid_partner_kevin', remark: 'Kevin', nick_name: 'K' }],
      shards: {
        message_fts_v4_0_content: [
          { c0: '最新合作报价确认', c1: 10, c2: tNew * 1000, c3: 1, c4: 2, c5: 2, c6: tNew },
        ],
      },
    });

    const seenCmds = [];
    const res = await collectWechatChannel({
      startMs,
      nowIso,
      ftsOptions: { cacheDir: tmp, autoRefresh: false },
      execJson: async (_cmd, args) => {
        seenCmds.push(args);
        if (args[0] === '--with-meta') {
          throw new Error('wx: unknown option --with-meta');
        }
        if (args[0] === 'sessions') {
          return {
            sessions: [{ username: 'wxid_partner_kevin', chat: 'Kevin', chat_type: 'private', timestamp: tNew + 10 }],
          };
        }
        return {
          messages: [{ sender: 'Kevin', content: '昨天旧消息', timestamp: tOld, type: '文本' }],
        };
      },
    });

    assert.equal(seenCmds[0][0], '--with-meta');
    assert.equal(seenCmds[1][0], 'sessions');
    assert.equal(res.meta.ftsFallbackUsed, true);
    assert.equal(res.meta.ftsRecoveredThreads, 1);
    assert.equal(res.meta.ftsRecoveredMessages, 1);
    assert.equal(res.meta.ftsLatestTs, tNew);
    assert.equal(res.meta.stale, false, 'Caught up within 120s and unknownShards is empty');
    assert.deepEqual(res.meta.staleChats, []);
    assert.equal(res.items[0].messages.at(-1).text, '最新合作报价确认');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('mdn-foundry collectAndIngest writes unified-channel-cache.json telemetry cleanly (PII-safe report) and personal-foundry cache hit propagates it', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-unified-fts-e2e-'));
  try {
    const nowIso = '2026-12-09T03:00:00.000Z';
    const tOld = Math.floor(Date.parse('2026-12-08T01:00:00.000Z') / 1000);
    const tNew = Math.floor(Date.parse('2026-12-09T02:50:00.000Z') / 1000);
    const tBehind = tNew + 900;

    createSyntheticWechatStorage(tmp, 'sonic0923_aa22', {
      name2id: ['sonic0923', 'wxid_friend_zoe', 'wxid_stale_phone'],
      contacts: [
        { username: 'sonic0923', remark: '', nick_name: 'sonic shih' },
        { username: 'wxid_friend_zoe', remark: 'Zoe', nick_name: 'ZoeN' },
      ],
      shards: {
        message_fts_v4_1_content: [
          { c0: '周六晚上七点一起在静安寺吃晚饭', c1: 1, c2: tNew * 1000, c3: 1, c4: 2, c5: 2, c6: tNew },
        ],
      },
    });

    const cachePath = join(tmp, 'unified-channel-cache.json');
    const lockPath = join(tmp, 'comm-channel-bus.lock');

    const report = await collectAndIngest({
      mode: 'dry-run',
      channels: ['wechat'],
      classifier: 'rules',
      windowHours: 72,
      now: new Date(nowIso),
      unifiedCachePath: cachePath,
      busLockPath: lockPath,
      wechatCollectorOptions: {
        ftsOptions: { cacheDir: tmp, autoRefresh: false },
        execJson: async (_cmd, args) => {
          if (args.includes('sessions')) {
            return {
              meta: { status: 'possibly_stale_unknown_shards', unknown_shards: ['message/message_1.db'] },
              sessions: [
                { username: 'wxid_friend_zoe', chat: 'Zoe', chat_type: 'private', timestamp: tNew + 15 },
                // Chat title includes a mobile number to verify PII sanitization in report.channelMeta!
                { username: 'wxid_stale_phone', chat: '客户 13812345678', chat_type: 'private', timestamp: tBehind },
              ],
            };
          }
          const target = args[2];
          if (target === 'wxid_friend_zoe') {
            return {
              meta: {
                status: 'possibly_stale_unknown_shards',
                unknown_shards: ['message/message_1.db'],
                chat_latest_timestamp: tOld,
                session_last_timestamp: tNew + 15,
              },
              messages: [{ sender: 'Zoe', content: '上周见过面', timestamp: tOld, type: '文本' }],
            };
          }
          return {
            meta: {
              status: 'possibly_stale_unknown_shards',
              unknown_shards: ['message/message_1.db'],
              chat_latest_timestamp: tOld,
              session_last_timestamp: tBehind,
            },
            messages: [{ sender: '客户', content: '回头联系', timestamp: tOld, type: '文本' }],
          };
        },
      },
    });

    assert.equal(report.status, 'partial_coverage');
    assert.equal(report.coverageStatus, 'partial');
    assert.equal(report.desensitizationPassed, true);
    assert.deepEqual(report.channelMeta.wechat.unknownShards, ['message/message_1.db']);
    assert.equal(report.channelMeta.wechat.ftsFallbackUsed, true);
    assert.equal(report.channelMeta.wechat.ftsRecoveredThreads, 1);
    assert.equal(report.channelMeta.wechat.ftsRecoveredMessages, 1);
    assert.equal(report.channelMeta.wechat.ftsLatestTs, tNew);
    assert.equal(report.channelMeta.wechat.staleChats.length, 1);
    assert.doesNotMatch(JSON.stringify(report.channelMeta.wechat.staleChats[0].chat), /13812345678/);

    // Verify on-disk unified-channel-cache.json persists full WeChat FTS telemetry and marks partial coverage honestly
    const rawCache = JSON.parse(readFileSync(cachePath, 'utf8'));
    assert.equal(rawCache.channelStatus.wechat, 'partial');
    assert.deepEqual(rawCache.channelMeta.wechat.unknownShards, ['message/message_1.db']);
    assert.equal(rawCache.channelMeta.wechat.ftsFallbackUsed, true);
    assert.equal(rawCache.channelMeta.wechat.ftsRecoveredThreads, 1);
    assert.equal(rawCache.channelMeta.wechat.ftsRecoveredMessages, 1);
    assert.equal(rawCache.channelMeta.wechat.ftsLatestTs, tNew);
    assert.equal(rawCache.channelMeta.wechat.staleChats.length, 1);

    // Verify personal-foundry cache-hit path propagates unified cache telemetry & recovered messages
    const personalRes = await collectPersonalWeChatChannel(7, 10, 18, {
      nowMs: Date.parse(nowIso),
      readSnapshot: opts => readFreshUnifiedChannelSnapshot({ ...opts, cachePath }),
      withLock: async (_label, fn) => fn(),
      runCommand: async () => {
        throw new Error('wx MUST NOT be invoked on fresh unified cache hit');
      },
    });

    assert.equal(personalRes.cacheHit, true);
    assert.deepEqual(personalRes.unknownShards, ['message/message_1.db']);
    assert.equal(personalRes.ftsFallbackUsed, true);
    assert.equal(personalRes.ftsRecoveredThreads, 1);
    assert.equal(personalRes.ftsRecoveredMessages, 1);
    assert.equal(personalRes.ftsLatestTs, tNew);
    assert.equal(personalRes.staleChats.length, 1);

    const zoeThread = personalRes.threads.find(t => t.sessionKey === 'wxid_friend_zoe');
    assert.ok(zoeThread);
    assert.match(zoeThread.transcript, /周六晚上七点一起在静安寺吃晚饭/);

    const receipt = buildPersonalWechatSyncReceipt(personalRes);
    assert.deepEqual(receipt.unknownShards, ['message/message_1.db']);
    assert.equal(receipt.ftsFallbackUsed, true);
    assert.equal(receipt.ftsRecoveredMessages, 1);
    assert.equal(receipt.ftsLatestTs, tNew);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('mdn-foundry collectWechatChannel degrades gracefully when wx-cli is absent and message_fts.db is corrupt', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-wx-fts-corrupt-'));
  try {
    const corruptDb = join(tmp, 'corrupt.db');
    writeFileSync(corruptDb, 'corrupt-bytes', 'utf8');
    const nowIso = '2026-12-09T03:00:00.000Z';
    const startMs = Date.parse(nowIso) - 48 * 3600_000;
    const tOld = Math.floor(Date.parse('2026-12-08T10:00:00.000Z') / 1000);
    const tNew = Math.floor(Date.parse('2026-12-09T02:55:00.000Z') / 1000);

    const res = await collectWechatChannel({
      startMs,
      nowIso,
      ftsOptions: { ftsDbPath: corruptDb, wxCliBin: join(tmp, 'missing-wx-cli'), autoRefresh: true },
      execJson: async (_cmd, args) => {
        if (args.includes('sessions')) {
          return {
            meta: { status: 'possibly_stale_unknown_shards', unknown_shards: ['message/message_1.db'] },
            sessions: [
              { username: 'wxid_client_a', chat: 'Client A', chat_type: 'private', timestamp: tNew, summary: '会话摘要兜底' },
            ],
          };
        }
        return {
          meta: {
            status: 'possibly_stale_unknown_shards',
            unknown_shards: ['message/message_1.db'],
            chat_latest_timestamp: tOld,
            session_last_timestamp: tNew,
          },
          messages: [],
        };
      },
    });

    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].messages[0].fromSessionSummary, true);
    assert.equal(res.items[0].messages[0].text, '会话摘要兜底');
    assert.equal(res.meta.ftsFallbackUsed, false);
    assert.equal(res.meta.ftsRecoveredMessages, 0);
    assert.equal(res.meta.stale, true);
    assert.equal(res.meta.staleChats.length, 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('mdn-foundry collectWechatChannel handles wx Chinese unsupported --with-meta, stderr decrypt err message_1.db trigger, and contact.db verify_flag official-account filtering', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-wx-stderr-trigger-'));
  try {
    const nowIso = '2026-12-13T12:30:00.000Z';
    const startMs = Date.parse(nowIso) - 72 * 3600_000;
    const tOld = Math.floor(Date.parse('2026-12-08T09:00:00.000Z') / 1000);
    const tFresh = Math.floor(Date.parse('2026-12-13T12:20:00.000Z') / 1000);

    // name2id: 1=sonic0923, 2=wxid_b2b_client, 3=wxid_openim_buyer@openim, 4=wxid_official_biz
    createSyntheticWechatStorage(tmp, 'sonic0923_aa22', {
      name2id: ['sonic0923', 'wxid_b2b_client', 'wxid_openim_buyer@openim', 'wxid_official_biz'],
      contacts: [
        { username: 'sonic0923', remark: '', nick_name: 'sonic shih', verify_flag: 0 },
        { username: 'wxid_b2b_client', remark: 'Acme VP', nick_name: 'Acme', verify_flag: 0 },
        { username: 'wxid_openim_buyer@openim', remark: 'WeCom Client', nick_name: 'WeCom', verify_flag: 0 },
        { username: 'wxid_official_biz', remark: '', nick_name: 'Non-gh Service Account', verify_flag: 24 },
      ],
      shards: {
        message_fts_v4_0_content: [
          { c0: '请发一下新版 AI 转型试点方案和报价单', c1: 101, c2: tFresh * 1000, c3: 1, c4: 2, c5: 2, c6: tFresh },
        ],
        message_fts_v4_1_content: [
          { c0: '已发，我们明天确认 SOW 排期', c1: 102, c2: (tFresh + 15) * 1000, c3: 1, c4: 2, c5: 1, c6: tFresh + 15 },
          { c0: '企业微信这边也想约下周方案演示', c1: 103, c2: tFresh * 1000, c3: 1, c4: 3, c5: 3, c6: tFresh },
        ],
      },
    });

    const queriedTargets = [];
    const res = await collectWechatChannel({
      startMs,
      nowIso,
      ftsOptions: { cacheDir: tmp, autoRefresh: false },
      execWithStderr: async (_cmd, args) => {
        if (args[0] === '--with-meta') {
          const err = new Error('wx --with-meta failed: wx: 未支持的命令 --with-meta（也无 wx-legacy 可回落）');
          err.stderr = 'wx: 未支持的命令 --with-meta（也无 wx-legacy 可回落）\n';
          throw err;
        }
        if (args[0] === 'sessions') {
          return {
            stderr: '',
            parsed: {
              sessions: [
                // System / service / official accounts that plain `wx` labels as `private`
                { username: 'brandsessionholder', chat: '订阅号', chat_type: 'private', timestamp: tFresh },
                { username: 'weixin', chat: 'WeChat Team', chat_type: 'private', timestamp: tFresh },
                { username: 'filehelper', chat: 'File Transfer', chat_type: 'private', timestamp: tFresh },
                { username: 'gh_1234567890', chat: 'Some Official Acct', chat_type: 'private', timestamp: tFresh },
                { username: 'fmessage', chat: 'Friend Recs', chat_type: 'private', timestamp: tFresh },
                { username: 'newsapp', chat: 'News', chat_type: 'private', timestamp: tFresh },
                { username: 'mphelper', chat: 'MP Helper', chat_type: 'private', timestamp: tFresh },
                { username: '@placeholder_foldgroup', chat: 'Folded', chat_type: 'private', timestamp: tFresh },
                { username: 'wxid_official_biz', chat: 'Non-gh Service Account', chat_type: 'private', timestamp: tFresh },
                // Genuine B2B private contact whose session_ts is within 120s of a dummy wx msg,
                // proving `decrypt err message/message_1.db` on stderr triggers FTS by itself!
                { username: 'wxid_b2b_client', chat: 'Acme VP', chat_type: 'private', timestamp: tFresh + 20 },
                // WeCom @openim B2B contact where wx history fails with stderr decrypt err
                { username: 'wxid_openim_buyer@openim', chat: 'WeCom Client', chat_type: 'private', timestamp: tFresh + 5 },
              ],
            },
          };
        }
        const target = args[1];
        queriedTargets.push(target);
        if (target === 'wxid_b2b_client') {
          return {
            stderr: "  decrypt err message/message_1.db: no matching enc_key found for this DB's salt\n",
            parsed: {
              messages: [
                // Old message from message_0.db + timestamp intentionally near tFresh to verify stderr trigger
                { sender: 'Acme VP', content: '前期沟通记录', timestamp: tFresh + 10, server_id: '758900000000000001', type: '文本' },
              ],
            },
          };
        }
        const err = new Error('wx history failed');
        err.stderr = "  decrypt err message/message_1.db: no matching enc_key found for this DB's salt\nerror: contact not found\n";
        throw err;
      },
    });

    // All 9 system/official/placeholder accounts MUST have been filtered before calling wx history
    assert.deepEqual(
      queriedTargets,
      ['wxid_b2b_client', 'wxid_openim_buyer@openim', 'WeCom Client'],
      'System/official/verify_flag accounts must be skipped while WeCom @openim and B2B contacts are queried',
    );
    assert.deepEqual(res.meta.unknownShards, ['message/message_1.db']);
    assert.equal(res.meta.ftsFallbackUsed, true);
    assert.equal(res.meta.ftsRecoveredThreads, 2);
    assert.equal(res.meta.ftsRecoveredMessages, 3);
    assert.equal(res.meta.ftsLatestTs, tFresh + 15);
    assert.equal(res.items.length, 2);

    const acme = res.items.find(c => c.rawSourceRef === 'wxid_b2b_client');
    assert.ok(acme);
    assert.equal(acme.messages.some(m => m.text.includes('AI 转型试点方案和报价单')), true);
    assert.equal(acme.messages.some(m => m.id === 'wx-srv:758900000000000001'), true);
    assert.equal(acme.messages.at(-1).direction, 'outbound');
    assert.equal(acme.messages.at(-1).occurredAt, new Date((tFresh + 15) * 1000).toISOString());

    const wecom = res.items.find(c => c.rawSourceRef === 'wxid_openim_buyer@openim');
    assert.ok(wecom);
    assert.equal(wecom.messages.length, 1);
    assert.match(wecom.messages[0].text, /方案演示/);

    // Verify helper exports directly
    assert.deepEqual(
      extractUnknownShardsFromStderr("decrypt err message/message_1.db: no matching enc_key\ndecrypt err message/message_2.db: salt"),
      ['message/message_1.db', 'message/message_2.db'],
    );
    assert.equal(
      shouldTriggerWechatFtsFallback({
        unknownShards: [],
        stderr: 'decrypt err message/message_1.db: no matching enc_key found',
        sessionTs: tFresh,
        latestHistoryTs: tFresh,
        historyMessageCount: 5,
      }),
      true,
    );
    const officials = await loadWechatOfficialAccountUsernames({ cacheDir: tmp });
    assert.equal(officials.has('wxid_official_biz'), true);
    assert.equal(officials.has('wxid_b2b_client'), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('mdn-foundry WeChat merge + payload building is 100% deterministic (duplicate-storm immune) across scrambled repeated runs', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-wx-determinism-'));
  try {
    const nowIso = '2026-12-13T12:30:00.000Z';
    const startMs = Date.parse(nowIso) - 72 * 3600_000;
    const t0 = Math.floor(Date.parse('2026-12-08T08:00:00.000Z') / 1000);
    const tTie = Math.floor(Date.parse('2026-12-12T10:00:00.000Z') / 1000);

    createSyntheticWechatStorage(tmp, 'sonic0923_aa22', {
      name2id: ['sonic0923', 'wxid_client_det'],
      contacts: [
        { username: 'sonic0923', remark: '', nick_name: 'sonic shih', verify_flag: 0 },
        { username: 'wxid_client_det', remark: 'Client Det', nick_name: 'Det', verify_flag: 0 },
      ],
      shards: {
        message_fts_v4_0_content: [
          { c0: '历史消息 A', c1: 1, c2: t0 * 1000, c3: 1, c4: 2, c5: 2, c6: t0 },
          // Same timestamp & sort_seq across two FTS shards -> must tie-break deterministically
          { c0: '请发一下报价单和试点方案', c1: 50, c2: tTie * 1000, c3: 1, c4: 2, c5: 2, c6: tTie },
        ],
        message_fts_v4_1_content: [
          { c0: '预算审批已经通过了', c1: 50, c2: tTie * 1000, c3: 1, c4: 2, c5: 2, c6: tTie },
        ],
      },
    });

    const wxBatchOrderA = [
      { sender: 'Client Det', content: '历史消息 A', timestamp: t0, server_id: '9001' },
      { sender: '我', content: '同秒消息乙', timestamp: t0 + 10, server_id: '9003' },
      { sender: 'Client Det', content: '同秒消息甲', timestamp: t0 + 10, server_id: '9002' },
      // Duplicate server_id injected
      { sender: 'Client Det', content: '同秒消息甲', timestamp: t0 + 10, server_id: '9002' },
    ];
    const wxBatchOrderB = [wxBatchOrderA[2], wxBatchOrderA[1], wxBatchOrderA[0], wxBatchOrderA[1]];

    const runOnce = async wxMsgs => {
      const res = await collectWechatChannel({
        startMs,
        nowIso,
        ftsOptions: { cacheDir: tmp, autoRefresh: false },
        execJson: async (_cmd, args) => {
          if (args.includes('sessions')) {
            return {
              meta: { status: 'possibly_stale_unknown_shards', unknown_shards: ['message/message_1.db'] },
              sessions: [{ username: 'wxid_client_det', chat: 'Client Det', chat_type: 'private', timestamp: tTie + 5 }],
            };
          }
          return {
            meta: { status: 'possibly_stale_unknown_shards', unknown_shards: ['message/message_1.db'] },
            messages: wxMsgs,
          };
        },
      });
      assert.equal(res.items.length, 1);
      const conv = res.items[0];
      const built = buildIntakePayload(conv, {}, classifyConversationRules(conv, {}));
      const inp = built.input;
      const sourceVersion = createHash('sha256')
        .update(JSON.stringify([inp.name, inp.occurredAt, inp.peerLabel, inp.peerFingerprint, inp.topicSummary, inp.relationshipClass, inp.sellerSide, inp.actionableSales]))
        .digest('hex');
      return { conv, built, sourceVersion };
    };

    const run1 = await runOnce(wxBatchOrderA);
    const run2 = await runOnce(wxBatchOrderB);

    assert.deepEqual(run1.conv.messages, run2.conv.messages, 'Repeated runs must produce identical sorted & deduped messages');
    // P1-2: Both cross-shard FTS rows with identical local_id=50 and sort_seq MUST be retained with distinct shard-qualified IDs!
    const shard0Msg = run1.conv.messages.find(m => m.text === '请发一下报价单和试点方案');
    const shard1Msg = run1.conv.messages.find(m => m.text === '预算审批已经通过了');
    assert.ok(shard0Msg, 'Cross-shard message from message_fts_v4_0_content MUST be retained');
    assert.ok(shard1Msg, 'Cross-shard message from message_fts_v4_1_content MUST be retained');
    assert.notEqual(shard0Msg.id, shard1Msg.id, 'Cross-shard FTS IDs MUST NOT collide');
    assert.match(shard0Msg.id, /^fts:0:50:/);
    assert.match(shard1Msg.id, /^fts:1:50:/);
    assert.equal(run1.built.input.sourceId, run2.built.input.sourceId);
    assert.equal(run1.built.requestId, run2.built.requestId);
    assert.equal(run1.built.digest, run2.built.digest);
    assert.equal(run1.sourceVersion, run2.sourceVersion);
    assert.equal(extractWechatMessageStableId({ server_id: '9002' }), 'wx-srv:9002');
    assert.equal(extractWechatMessageStableId({ local_id: 7, timestamp: t0 }), `wx-local:7:${t0}`);

    // P1-1: 6-permutation transitivity test with mixed sort_seq=0 and positive sort_seq at same second
    const msgA = { id: 'mA', content: 'same-sec-A', timestamp: tTie, sort_seq: 200 };
    const msgB = { id: 'mB', content: 'same-sec-B', timestamp: tTie, sort_seq: 0 };
    const msgC = { id: 'mC', content: 'same-sec-C', timestamp: tTie, sort_seq: 100 };
    const perms = [
      [msgA, msgB, msgC],
      [msgA, msgC, msgB],
      [msgB, msgA, msgC],
      [msgB, msgC, msgA],
      [msgC, msgA, msgB],
      [msgC, msgB, msgA],
    ];
    const permResults = perms.map(p => mergeWechatHistoryWithFts(p, [], { limit: 2 }).messages.map(m => m.id));
    for (const r of permResults) {
      assert.deepEqual(r, ['mC', 'mA'], 'All 6 permutations MUST converge to identical total-order slice [sort_seq=100, sort_seq=200]');
    }

    // Direct mergeWechatHistoryWithFts order-invariance on same-second messages without sort_seq
    const mA = mergeWechatHistoryWithFts(
      [
        { content: '第二条', timestamp: tTie },
        { content: '第一条', timestamp: tTie },
        { content: '第一条', timestamp: tTie },
      ],
      [
        { id: 'fts:1:0', content: '第三条', timestamp: tTie, source: 'message_fts' },
      ],
      { limit: 10 },
    );
    const mB = mergeWechatHistoryWithFts(
      [
        { content: '第一条', timestamp: tTie },
        { content: '第二条', timestamp: tTie },
      ],
      [
        { id: 'fts:1:0', content: '第三条', timestamp: tTie, source: 'message_fts' },
      ],
      { limit: 10 },
    );
    assert.deepEqual(mA.messages.map(m => m.content), mB.messages.map(m => m.content));
    assert.equal(mA.messages.length, 3);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('mdn-foundry suppresses system/service accounts, family/leisure groups (even with org mention), and direct family 1:1 while preserving B2B/CRM WeChat leads and PersonalLife isolation', async () => {
  const crmGraph = {
    organizations: [
      {
        ref: { type: 'Organization', id: 'org-didi' },
        revision: 1,
        properties: { id: 'org-didi', name: '滴滴出行', aliases: ['滴滴'], orgRole: 'prospect', customerStatus: 'prospect' },
      },
      {
        ref: { type: 'Organization', id: 'org-acme' },
        revision: 1,
        properties: { id: 'org-acme', name: 'Acme Logistics', aliases: ['Acme'], orgRole: 'client', customerStatus: 'signed' },
      },
    ],
    persons: [
      {
        ref: { type: 'Person', id: 'person-acme-vp' },
        revision: 1,
        properties: { id: 'person-acme-vp', name: 'Alex Chen' },
      },
    ],
    opportunities: [
      {
        ref: { type: 'Opportunity', id: 'opp-acme-pilot' },
        revision: 3,
        properties: { id: 'opp-acme-pilot', name: 'Acme Agent OS 试点', stage: 'proposal' },
      },
    ],
    personOrgIds: new Map([['person-acme-vp', ['org-acme']]]),
    opportunityOrgIds: new Map([['opp-acme-pilot', 'org-acme']]),
  };

  const noiseConvs = [
    {
      channel: 'wechat',
      rawKey: 'wx:brandsessionholder',
      rawSourceRef: 'brandsessionholder',
      peerName: '订阅号消息',
      peerIds: ['brandsessionholder'],
      isGroup: false,
      occurredAt: '2026-12-12T10:00:00.000Z',
      messages: [{ id: 's1', direction: 'inbound', text: '品牌推送报价和方案活动', occurredAt: '2026-12-12T10:00:00.000Z' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:gh_99887766',
      rawSourceRef: 'gh_99887766',
      peerName: '行业公众号',
      peerIds: ['gh_99887766'],
      isGroup: false,
      occurredAt: '2026-12-12T10:01:00.000Z',
      messages: [{ id: 's2', direction: 'inbound', text: '深度解析企业 AI 转型方案', occurredAt: '2026-12-12T10:01:00.000Z' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:filehelper',
      rawSourceRef: 'filehelper',
      peerName: '文件传输助手',
      peerIds: ['filehelper'],
      isGroup: false,
      occurredAt: '2026-12-12T10:02:00.000Z',
      messages: [{ id: 's3', direction: 'outbound', text: '草稿 SOW 报价单', occurredAt: '2026-12-12T10:02:00.000Z' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:family_group@chatroom',
      rawSourceRef: 'family_group@chatroom',
      peerName: '相亲相爱一家人家庭群',
      subject: '相亲相爱一家人家庭群',
      peerIds: ['family_group@chatroom'],
      isGroup: true,
      occurredAt: '2026-12-12T10:03:00.000Z',
      messages: [{ id: 'f1', direction: 'inbound', text: '明天去机场打个滴滴，顺便确认一下装修报价', occurredAt: '2026-12-12T10:03:00.000Z' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:camping_group@chatroom',
      rawSourceRef: 'camping_group@chatroom',
      peerName: '周末露营野地解锁群',
      subject: '周末露营野地解锁群',
      peerIds: ['camping_group@chatroom'],
      isGroup: true,
      occurredAt: '2026-12-12T10:04:00.000Z',
      messages: [{ id: 'l1', direction: 'inbound', text: '滴滴拼车去安吉露营，场地合同签好了', occurredAt: '2026-12-12T10:04:00.000Z' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:wxid_dad',
      rawSourceRef: 'wxid_dad',
      peerName: '爸爸',
      subject: '爸爸',
      peerIds: ['wxid_dad'],
      isGroup: false,
      occurredAt: '2026-12-12T10:05:00.000Z',
      messages: [{ id: 'd1', direction: 'inbound', text: '这周日晚上回家吃饭吗，买了你爱吃的菜', occurredAt: '2026-12-12T10:05:00.000Z' }],
    },
  ];

  const businessConvs = [
    {
      channel: 'wechat',
      rawKey: 'wx:wxid_acme_vp',
      rawSourceRef: 'wxid_acme_vp',
      peerName: 'Alex Chen',
      subject: 'Alex Chen',
      peerIds: ['wxid_acme_vp'],
      isGroup: false,
      occurredAt: '2026-12-13T11:00:00.000Z',
      messages: [{ id: 'fts:201:1797160000000', direction: 'inbound', text: 'Acme 试点方案和 SOW 报价单已经内部通过，下周签约', occurredAt: '2026-12-13T11:00:00.000Z' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:didi_work@chatroom',
      rawSourceRef: 'didi_work@chatroom',
      peerName: '滴滴对接群',
      subject: '滴滴对接群',
      peerIds: ['didi_work@chatroom'],
      isGroup: true,
      occurredAt: '2026-12-13T11:10:00.000Z',
      messages: [{ id: 'fts:202:1797160600000', direction: 'inbound', text: '滴滴这边安排周三做 Agent 工作坊演示和报价评审', occurredAt: '2026-12-13T11:10:00.000Z' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:wxid_new_prospect',
      rawSourceRef: 'wxid_new_prospect',
      peerName: 'Morgan Li',
      subject: 'Morgan Li',
      peerIds: ['wxid_new_prospect'],
      isGroup: false,
      occurredAt: '2026-12-13T11:20:00.000Z',
      messages: [{ id: 'fts:203:1797161200000', direction: 'inbound', text: '想了解 ManDoNothing 的 AI 转型试点方案和报价', occurredAt: '2026-12-13T11:20:00.000Z' }],
    },
  ];

  assert.equal(isWechatSystemOrServiceAccount({ username: 'fmessage' }), true);
  assert.equal(isWechatSystemOrServiceAccount({ username: 'newsapp' }), true);
  assert.equal(isWechatSystemOrServiceAccount({ username: 'mphelper' }), true);
  assert.equal(isWechatSystemOrServiceAccount({ username: 'wxid_acme_vp' }), false);

  for (const nc of noiseConvs) {
    const l1 = evaluateLayer1PreFilter(nc);
    assert.equal(l1.matched, true, `Expected Layer 1 filter to catch ${nc.peerName}`);
    assert.equal(l1.skipByDefault, true);
  }

  const plan = await buildIntakePlan({
    conversations: [...noiseConvs, ...businessConvs],
    graph: crmGraph,
    includeNoise: false,
    classifier: 'rules',
  });

  assert.equal(plan.skippedPreFilter.length, noiseConvs.length);
  assert.equal(plan.planned.length, 3);
  assert.equal(plan.planned.every(p => p.input.actionableSales === true), true);
  assert.equal(plan.planned.every(p => p.input.occurredAt >= '2026-12-13T00:00:00.000Z'), true);

  const acmePlan = plan.planned.find(p => p.input.matchedOrganization?.id === 'org-acme');
  assert.ok(acmePlan);
  assert.equal(acmePlan.input.matchedOpportunity?.id, 'opp-acme-pilot');
  assert.equal(acmePlan.input.targetOpportunityRevision, 3);
  assert.equal(acmePlan.input.relationshipClass, 'existing_client');

  const didiPlan = plan.planned.find(p => p.input.matchedOrganization?.id === 'org-didi');
  assert.ok(didiPlan);
  assert.equal(didiPlan.input.relationshipClass, 'lead');
});

test('mdn-foundry collectAndIngest keys companyRoutedRawKeys by conv.rawKey so PersonalLife excludes company sales leads while preserving personal threads', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-unified-routing-'));
  try {
    const nowIso = '2026-12-13T12:30:00.000Z';
    const tFresh = Math.floor(Date.parse('2026-12-13T12:10:00.000Z') / 1000);
    const cachePath = join(tmp, 'unified-channel-cache.json');
    const lockPath = join(tmp, 'comm-channel-bus.lock');
    const emptyJson = join(tmp, 'empty.json');
    writeFileSync(emptyJson, '{}', 'utf8');

    const report = await collectAndIngest({
      mode: 'dry-run',
      channels: ['wechat'],
      classifier: 'rules',
      windowHours: 72,
      now: new Date(nowIso),
      token: '',
      gatewayUrl: 'http://127.0.0.1:1',
      overridesPath: emptyJson,
      knownContactsPath: emptyJson,
      unifiedCachePath: cachePath,
      busLockPath: lockPath,
      wechatCollectorOptions: {
        ftsFallback: { async querySessionMessages() { return { ok: true, used: false, messages: [] }; } },
        execJson: async (_cmd, args) => {
          if (args.includes('sessions')) {
            return {
              meta: { status: 'ok', unknown_shards: [] },
              sessions: [
                { username: 'wxid_sales_lead_x', chat: 'Prospect X', chat_type: 'private', timestamp: tFresh },
                { username: 'wxid_personal_friend_y', chat: '好友 Y', chat_type: 'private', timestamp: tFresh },
              ],
            };
          }
          const target = args[2];
          if (target === 'wxid_sales_lead_x') {
            return {
              meta: { status: 'ok', unknown_shards: [], chat_latest_timestamp: tFresh, session_last_timestamp: tFresh },
              messages: [{ id: 'm-lead-1', sender: 'Prospect X', content: '请发一下 AI 转型试点方案和 SOW 报价单', timestamp: tFresh }],
            };
          }
          return {
            meta: { status: 'ok', unknown_shards: [], chat_latest_timestamp: tFresh, session_last_timestamp: tFresh },
            messages: [{ id: 'm-friend-1', sender: '好友 Y', content: '周末吃饭一起去静安寺喝咖啡呀', timestamp: tFresh }],
          };
        },
      },
    });

    assert.equal(report.status, 'ok');
    assert.equal(report.plannedCount, 2);
    const actionableLeads = report.plannedPayloads.filter(p => p.input.actionableSales === true);
    const personalNonSales = report.plannedPayloads.filter(p => p.input.relationshipClass === 'personal' && p.input.actionableSales === false);
    assert.equal(actionableLeads.length, 1);
    assert.equal(personalNonSales.length, 1);

    const rawCache = JSON.parse(readFileSync(cachePath, 'utf8'));
    assert.equal(rawCache.channels.wechat.length, 2, 'Unified cache retains raw human chats for PersonalLife');
    assert.equal(rawCache.companyRoutedRawKeys['wx:wxid_sales_lead_x']?.relationshipClass, 'sales_lead');
    assert.equal(rawCache.companyRoutedRawKeys['wx:wxid_personal_friend_y'], undefined);

    // PersonalLife cache-hit excludes company sales lead and keeps personal friend chat!
    const personalRes = await collectPersonalWeChatChannel(7, 10, 18, {
      nowMs: Date.parse(nowIso),
      readSnapshot: opts => readFreshUnifiedChannelSnapshot({ ...opts, cachePath }),
      withLock: async (_label, fn) => fn(),
      runCommand: async () => {
        throw new Error('wx MUST NOT be called on unified cache hit');
      },
    });
    assert.equal(personalRes.cacheHit, true);
    assert.deepEqual(personalRes.threads.map(t => t.sessionKey), ['wxid_personal_friend_y']);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('P1-3: companyRoutedRawKeys protects Layer-1 personal/leisure chats with CRM org mentions, retains already-ingested & checkpointed sales_lead, and routes internal colleagues', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-unified-p1-3-'));
  const nowIso = '2026-12-13T12:30:00.000Z';
  const tFresh = Math.floor(Date.parse('2026-12-13T12:15:00.000Z') / 1000);
  const tIso = new Date(tFresh * 1000).toISOString();

  // Precompute the exact sourceId that Run 1 would have ingested for wxid_ingested_lead
  const ingestedLeadConv = {
    channel: 'wechat',
    rawKey: 'wx:wxid_ingested_lead',
    rawSourceRef: 'wxid_ingested_lead',
    peerName: 'Existing Prospect',
    peerIds: ['wxid_ingested_lead'],
    occurredAt: tIso,
    messages: [
      { id: 'wx-srv:77001', sender: 'Existing Prospect', text: '请发一下报价单和 AI 试点方案', occurredAt: tIso, direction: 'inbound' },
    ],
  };
  const preBuiltLead = buildIntakePayload(
    ingestedLeadConv,
    {},
    classifyConversationRules(ingestedLeadConv, {}),
  );

  // Spin up local loopback mock Foundry gateway returning org-didi + already-ingested sales_lead
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/health') {
      res.end(JSON.stringify({ status: 'ok', ontologyRelease: 'test-release' }));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const parsed = body ? JSON.parse(body) : {};
    if (req.url === '/ontology/services/lookup_entity') {
      res.end(JSON.stringify({ bound: false }));
      return;
    }
    if (req.url === '/ontology/query') {
      const q = parsed.query || {};
      if (q.from) {
        res.end(JSON.stringify({ items: [] }));
        return;
      }
      if (q.type === 'Organization') {
        res.end(
          JSON.stringify({
            items: [
              {
                ref: { type: 'Organization', id: 'org-didi' },
                revision: 1,
                properties: {
                  id: 'org-didi',
                  name: '滴滴出行',
                  aliases: ['滴滴'],
                  orgRole: 'prospect',
                  customerStatus: 'prospect',
                },
              },
            ],
          }),
        );
        return;
      }
      if (q.type === 'CommunicationIntake') {
        res.end(
          JSON.stringify({
            items: [
              {
                ref: { type: 'CommunicationIntake', id: 'comm-in-existing-lead' },
                revision: 1,
                properties: {
                  channel: 'wechat',
                  sourceId: preBuiltLead.input.sourceId,
                  relationshipClass: 'lead',
                  actionableSales: true,
                  triageState: 'decision_escalated',
                },
              },
            ],
          }),
        );
        return;
      }
      res.end(JSON.stringify({ items: [] }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const cachePath = join(tmp, 'unified-channel-cache.json');
    const lockPath = join(tmp, 'bus.lock');
    const emptyJson = join(tmp, 'empty.json');
    writeFileSync(emptyJson, '{}', 'utf8');

    const report = await collectAndIngest({
      mode: 'dry-run',
      channels: ['wechat'],
      classifier: 'rules',
      windowHours: 72,
      now: new Date(nowIso),
      gatewayUrl: `http://127.0.0.1:${port}`,
      gatewayExplicit: true,
      token: 'synthetic-test-token-123456',
      overridesPath: emptyJson,
      knownContactsPath: emptyJson,
      unifiedCachePath: cachePath,
      busLockPath: lockPath,
      wechatCollectorOptions: {
        ftsFallback: { async querySessionMessages() { return { ok: true, used: false, messages: [] }; } },
        execJson: async (_cmd, args) => {
          if (args.includes('sessions')) {
            return {
              meta: { status: 'ok', unknown_shards: [] },
              sessions: [
                // Leak A: leisure group casually mentioning "滴滴" (CRM org alias)
                { username: 'camping_didi@chatroom', chat: '周末露营野地解锁群', chat_type: 'group', is_group: true, timestamp: tFresh },
                // Leak B: already-ingested unmatched sales_lead skipped via existingIntakeSourceIds
                { username: 'wxid_ingested_lead', chat: 'Existing Prospect', chat_type: 'private', timestamp: tFresh },
                // Layer-1 internal colleague skipped in pre-filter
                { username: 'wxid_internal_qi', chat: 'qi', chat_type: 'private', timestamp: tFresh },
                // Normal personal friend
                { username: 'wxid_normal_friend', chat: '好友 Z', chat_type: 'private', timestamp: tFresh },
              ],
            };
          }
          const target = args[2];
          if (target === 'camping_didi@chatroom') {
            return {
              meta: { status: 'ok', unknown_shards: [], chat_latest_timestamp: tFresh, session_last_timestamp: tFresh },
              messages: [{ id: 'm-camp-1', sender: '团友', content: '明天打滴滴拼车去露营地集合', timestamp: tFresh }],
            };
          }
          if (target === 'wxid_ingested_lead') {
            return {
              meta: { status: 'ok', unknown_shards: [], chat_latest_timestamp: tFresh, session_last_timestamp: tFresh },
              messages: [{ server_id: '77001', sender: 'Existing Prospect', content: '请发一下报价单和 AI 试点方案', timestamp: tFresh }],
            };
          }
          if (target === 'wxid_internal_qi') {
            return {
              meta: { status: 'ok', unknown_shards: [], chat_latest_timestamp: tFresh, session_last_timestamp: tFresh },
              messages: [{ id: 'm-qi-1', sender: 'qi', content: '今天同步一下内部进度', timestamp: tFresh }],
            };
          }
          return {
            meta: { status: 'ok', unknown_shards: [], chat_latest_timestamp: tFresh, session_last_timestamp: tFresh },
            messages: [{ id: 'm-fr-1', sender: '好友 Z', content: '周末去公园散步吗', timestamp: tFresh }],
          };
        },
      },
    });

    assert.equal(report.status, 'ok');
    assert.equal(report.gatewayConnected, true);
    assert.equal(report.skippedCheckpoint, 1, 'wxid_ingested_lead must be skipped as already_ingested');

    const rawCache = JSON.parse(readFileSync(cachePath, 'utf8'));
    // Leak A fixed: leisure group mentioning "滴滴" MUST NOT be claimed in companyRoutedRawKeys!
    assert.equal(rawCache.companyRoutedRawKeys['wx:camping_didi@chatroom'], undefined);
    // Leak B fixed: already-ingested sales_lead MUST STILL be claimed as sales_lead in companyRoutedRawKeys!
    assert.equal(rawCache.companyRoutedRawKeys['wx:wxid_ingested_lead']?.relationshipClass, 'sales_lead');
    // Layer-1 internal colleague MUST be claimed as internal in companyRoutedRawKeys!
    assert.equal(rawCache.companyRoutedRawKeys['wx:wxid_internal_qi']?.relationshipClass, 'internal');

    // Verify PersonalLife unified cache-hit keeps camping group + friend and excludes sales_lead + internal colleague!
    const personalRes = await collectPersonalWeChatChannel(7, 10, 18, {
      nowMs: Date.parse(nowIso),
      readSnapshot: opts => readFreshUnifiedChannelSnapshot({ ...opts, cachePath }),
      withLock: async (_label, fn) => fn(),
      runCommand: async () => {
        throw new Error('wx MUST NOT be called on unified cache hit');
      },
    });
    assert.equal(personalRes.cacheHit, true);
    assert.deepEqual(
      personalRes.threads.map(t => t.sessionKey).sort(),
      ['camping_didi@chatroom', 'wxid_normal_friend'],
    );
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('P2-5, P2-6 & P2-7: distinct same-second replies are retained, lifestyle+work-override prospect group passes with SOW keywords, and --with-meta probe uses retries=0', async () => {
  const nowIso = '2026-12-13T12:30:00.000Z';
  const startMs = Date.parse(nowIso) - 48 * 3600_000;
  const tSec = Math.floor(Date.parse('2026-12-13T12:20:00.000Z') / 1000);

  // P2-5 + P2-7: Verify --with-meta probe passes retries: 0, AND two same-second "收到" replies
  // (both with distinct server_id AND without IDs from distinct senders) are NEVER dropped!
  const capturedOpts = [];
  const res = await collectWechatChannel({
    startMs,
    nowIso,
    ftsFallback: { async querySessionMessages() { return { ok: true, used: false, messages: [] }; } },
    execWithStderr: async (_cmd, args, opts) => {
      capturedOpts.push({ args, retries: opts?.retries });
      if (args[0] === '--with-meta') {
        const err = new Error('wx --with-meta failed: wx: 未支持的命令 --with-meta');
        err.stderr = 'wx: 未支持的命令 --with-meta\n';
        throw err;
      }
      if (args[0] === 'sessions') {
        return {
          stderr: '',
          parsed: {
            sessions: [
              { username: 'team_reply@chatroom', chat: '客户项目群', chat_type: 'group', is_group: true, timestamp: tSec },
            ],
          },
        };
      }
      return {
        stderr: '',
        parsed: {
          messages: [
            // Two distinct server_ids with identical text & timestamp
            { sender: 'Alice', content: '收到', timestamp: tSec, server_id: '88001' },
            { sender: 'Bob', content: '收到', timestamp: tSec, server_id: '88002' },
            // Two ID-less messages with identical text & timestamp from distinct senders
            { sender: 'Carol', content: '确认报价单', timestamp: tSec + 5 },
            { sender: 'Dave', content: '确认报价单', timestamp: tSec + 5 },
            // Exact duplicate of ID-less Carol message -> must dedupe
            { sender: 'Carol', content: '确认报价单', timestamp: tSec + 5 },
          ],
        },
      };
    },
  });

  assert.equal(capturedOpts[0].args[0], '--with-meta');
  assert.equal(capturedOpts[0].retries, 0, 'P2-7: --with-meta probe MUST pass retries: 0');
  assert.equal(capturedOpts[1].args[0], 'sessions');
  assert.equal(capturedOpts[1].retries, 2, 'Plain sessions fallback retains retries: 2');
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].messages.length, 4, 'P2-5: all 4 distinct replies retained and only true duplicate dropped');
  assert.deepEqual(
    res.items[0].messages.map(m => `${m.sender}:${m.text}`).sort(),
    ['Alice:收到', 'Bob:收到', 'Carol:确认报价单', 'Dave:确认报价单'],
  );

  // P2-6: Unmatched new-prospect group titled "羽毛球项目群" with explicit SOW/quote text passes through,
  // while casual "羽毛球项目群" without sales keywords and hard public community "创作者社区项目群" remain blocked!
  const badmintonSalesGroup = {
    channel: 'wechat',
    rawKey: 'wx:badminton_proj_sales@chatroom',
    rawSourceRef: 'badminton_proj_sales@chatroom',
    peerName: '羽毛球项目群',
    subject: '羽毛球项目群',
    peerIds: ['badminton_proj_sales@chatroom'],
    isGroup: true,
    occurredAt: nowIso,
    messages: [{ id: 'bp1', direction: 'inbound', text: '请发一下报价单和 SOW 试点方案，我们本周立项', occurredAt: nowIso }],
  };
  const badmintonCasualGroup = {
    ...badmintonSalesGroup,
    rawKey: 'wx:badminton_proj_casual@chatroom',
    rawSourceRef: 'badminton_proj_casual@chatroom',
    peerIds: ['badminton_proj_casual@chatroom'],
    messages: [{ id: 'bp2', direction: 'inbound', text: '周六晚上八点老场地见', occurredAt: nowIso }],
  };
  const publicCommunityOverrideAttempt = {
    channel: 'wechat',
    rawKey: 'wx:creator_proj@chatroom',
    rawSourceRef: 'creator_proj@chatroom',
    peerName: '创作者社区项目群',
    subject: '创作者社区项目群',
    peerIds: ['creator_proj@chatroom'],
    isGroup: true,
    occurredAt: nowIso,
    messages: [{ id: 'cp1', direction: 'inbound', text: '看看这个报价单和 SOW 模板', occurredAt: nowIso }],
  };

  assert.equal(evaluateLayer1PreFilter(badmintonSalesGroup).matched, false);
  assert.equal(evaluateUnmatchedGroupPreFilter(badmintonSalesGroup, {}).matched, false);
  assert.equal(evaluateUnmatchedGroupPreFilter(badmintonCasualGroup, {}).matched, true);
  assert.equal(evaluateLayer1PreFilter(publicCommunityOverrideAttempt).matched, true);
  assert.equal(evaluateUnmatchedGroupPreFilter(publicCommunityOverrideAttempt, {}).matched, true);

  const plan = await buildIntakePlan({
    conversations: [badmintonSalesGroup, badmintonCasualGroup, publicCommunityOverrideAttempt],
    graph: { organizations: [], persons: [], opportunities: [] },
    includeNoise: false,
    classifier: 'rules',
  });
  assert.equal(plan.planned.length, 1);
  assert.equal(plan.planned[0].input.relationshipClass, 'lead');
  assert.equal(plan.planned[0].input.actionableSales, true);
  assert.equal(plan.skippedPreFilter.length, 2);
});

test('微信补读仅一次跨分片查询，按会话截取并隔离发件人，失败不重扫', async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'mdn-wx-batch-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const ts = 1_790_000_000;
  const row = (id, n) => ({ c0: 'thread-' + id + '-' + n, c1: n, c2: n, c3: 1, c4: id, c5: 4, c6: ts + n });
  const db = createSyntheticWechatStorage(tmp, 'test_1111', {
    name2id: ['first', 'second', 'excluded', 'sender'],
    shards: {
      message_fts_v4_0_content: [...Array.from({ length: 70 }, (_, n) => row(1, n)), row(2, -2)],
      message_fts_v4_1_content: [row(2, 0), row(3, 80), row(1, 70)],
    },
  });
  const sqlite3Bin = join(tmp, 'sqlite-count');
  writeFileSync(sqlite3Bin, `#!/bin/sh
case "$*" in
  *'FROM "message_fts_v4_'*)
    echo scan >> "$0.log"
    if [ -e "$0.fail" ]; then exit 1; fi ;;
esac
exec sqlite3 "$@"
`, { mode: 0o700 });
  const scans = () => readFileSync(sqlite3Bin + '.log', 'utf8').trim().split('\n').length;
  const ftsOptions = { ...db, autoRefresh: false, driver: 'sqlite3', sqlite3Bin };
  const fts = createWechatFtsFallback(ftsOptions);
  const requests = [
    { sessionUsername: 'first', wxMessages: [{ is_self: true, sender_name: 'sender' }] },
    { sessionUsername: 'second' }, { sessionUsername: 'absent' },
  ];
  const opts = { cutoffTs: ts, limit: 2 };
  const results = await fts.querySessionBatch(requests, opts);
  assert.equal(scans(), 1);
  assert.equal(results[0].messages.length, 60);
  assert.equal(results[0].messages[0].text, 'thread-1-11');
  assert.equal(results[0].messages.at(-1).text, 'thread-1-70');
  assert.equal(results[0].messages.at(-1).is_self, true);
  assert.deepEqual(results[1].messages.map(m => [m.text, m.is_self]), [['thread-2-0', false]]);
  assert.equal(results[2].reason, 'session_not_indexed');
  for (const [i, request] of requests.entries()) {
    assert.deepEqual(results[i], await fts.querySessionMessages(request.sessionUsername, { ...opts, ...request }));
  }
  assert.equal(scans(), 3);
  const collect = () => collectWechatChannel({
    nowIso: new Date((ts + 100) * 1000).toISOString(), startMs: ts * 1000,
    ftsOptions, maxMsgsPerChat: 2,
    execJson: async (_cmd, args) => args.includes('sessions') ? {
      meta: { unknown_shards: ['message/message_1.db'] },
      sessions: ['first', 'second', 'excluded'].map(username => ({
        username, timestamp: username === 'excluded' ? ts - 1 : ts + 70, chat_type: 'private',
      })),
    } : { messages: [] },
  });
  const collected = await collect();
  assert.equal(scans(), 4);
  assert.deepEqual(collected.items.map(c => c.messages.map(m => m.text)), [['thread-1-69', 'thread-1-70'], ['thread-2-0']]);
  assert.equal(collected.meta.stale, true);
  writeFileSync(sqlite3Bin + '.fail', '');
  const failed = await collect();
  assert.equal(scans(), 5);
  assert.deepEqual(failed.items, []);
  assert.ok(failed.warnings.some(w => w.includes('FTS read unavailable for 2 session(s)')));
});
