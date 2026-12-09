import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  collectAndIngest,
  collectWechatChannel,
} from './collect-comm-intake.mjs';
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
    'CREATE TABLE contact(id INTEGER PRIMARY KEY, username TEXT, remark TEXT, nick_name TEXT);',
    ...contacts.map(
      c =>
        `INSERT INTO contact(username, remark, nick_name) VALUES (${sqlEscape(c.username)}, ${sqlEscape(c.remark ?? '')}, ${sqlEscape(c.nick_name ?? '')});`,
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

    assert.equal(report.status, 'ok');
    assert.equal(report.desensitizationPassed, true);
    assert.deepEqual(report.channelMeta.wechat.unknownShards, ['message/message_1.db']);
    assert.equal(report.channelMeta.wechat.ftsFallbackUsed, true);
    assert.equal(report.channelMeta.wechat.ftsRecoveredThreads, 1);
    assert.equal(report.channelMeta.wechat.ftsRecoveredMessages, 1);
    assert.equal(report.channelMeta.wechat.ftsLatestTs, tNew);
    assert.equal(report.channelMeta.wechat.staleChats.length, 1);
    assert.doesNotMatch(report.channelMeta.wechat.staleChats[0].chat, /13812345678/);

    // Verify on-disk unified-channel-cache.json persists full WeChat FTS telemetry
    const rawCache = JSON.parse(readFileSync(cachePath, 'utf8'));
    assert.equal(rawCache.channelStatus.wechat, 'ok');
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
