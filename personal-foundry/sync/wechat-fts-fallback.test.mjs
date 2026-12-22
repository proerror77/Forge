import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeWechatContentHash,
  createWechatFtsFallback,
  deriveSelfBaseUsername,
  discoverWechatFtsStorage,
  extractUnknownShardsFromStderr,
  extractWechatMessageStableId,
  isSessionStaleAfterMerge,
  loadWechatOfficialAccountUsernames,
  mergeWechatHistoryWithFts,
  refreshWechatFtsCache,
  shouldTriggerWechatFtsFallback,
} from './wechat-fts-fallback.mjs';
import {
  buildPersonalWechatSyncReceipt,
  collectWeChatChannel,
} from './sync-personal-life.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');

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

test('personal-foundry and mdn-foundry wechat-fts-fallback.mjs are byte-for-byte identical and self-contained', () => {
  const personalPath = join(REPO_ROOT, 'personal-foundry', 'sync', 'wechat-fts-fallback.mjs');
  const mdnPath = join(REPO_ROOT, 'mdn-foundry', 'sync', 'wechat-fts-fallback.mjs');
  const personalSrc = readFileSync(personalPath, 'utf8');
  const mdnSrc = readFileSync(mdnPath, 'utf8');
  assert.equal(personalSrc, mdnSrc, 'Mirrored wechat-fts-fallback.mjs helpers MUST stay byte-for-byte identical');
  assert.doesNotMatch(personalSrc, /from\s+['"]\.\.?\//, 'Helper must not have relative imports outside Node built-ins');
});

test('deriveSelfBaseUsername and discoverWechatFtsStorage pick newest account_dir and derive selfBaseUsername', () => {
  assert.equal(deriveSelfBaseUsername('sonic0923_aa22'), 'sonic0923');
  assert.equal(deriveSelfBaseUsername('wxid_foo_bar_9f0e'), 'wxid_foo_bar');
  assert.equal(deriveSelfBaseUsername('alice_xxxx'), 'alice');
  assert.equal(deriveSelfBaseUsername('wxid_1234'), 'wxid_1234');

  const tmp = mkdtempSync(join(tmpdir(), 'wx-fts-discover-'));
  try {
    const older = createSyntheticWechatStorage(tmp, 'old_acct_1111');
    const newer = createSyntheticWechatStorage(tmp, 'sonic0923_aa22');
    const oldTime = new Date('2026-12-01T00:00:00Z');
    const newTime = new Date('2026-12-09T09:00:00Z');
    utimesSync(older.ftsDbPath, oldTime, oldTime);
    utimesSync(newer.ftsDbPath, newTime, newTime);

    const found = discoverWechatFtsStorage({ cacheDir: tmp });
    assert.equal(found.available, true);
    assert.equal(found.ftsDbPath, newer.ftsDbPath);
    assert.equal(found.contactDbPath, newer.contactDbPath);
    assert.equal(found.accountDirName, 'sonic0923_aa22');
    assert.equal(found.selfBaseUsername, 'sonic0923');

    const explicit = discoverWechatFtsStorage({ ftsDbPath: older.ftsDbPath });
    assert.equal(explicit.available, true);
    assert.equal(explicit.ftsDbPath, older.ftsDbPath);
    assert.equal(explicit.contactDbPath, older.contactDbPath);
    assert.equal(explicit.selfBaseUsername, 'old_acct');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('shouldTriggerWechatFtsFallback and isSessionStaleAfterMerge enforce additive trigger and 120s catch-up rule', () => {
  // Healthy path -> never triggers
  assert.equal(
    shouldTriggerWechatFtsFallback({
      unknownShards: [],
      sessionTs: 1796750050,
      latestHistoryTs: 1796750000,
      historyMessageCount: 5,
      cutoffTs: 1796145200,
    }),
    false,
  );
  // Unknown shards -> triggers
  assert.equal(
    shouldTriggerWechatFtsFallback({
      unknownShards: ['message/message_1.db'],
      sessionTs: 1796750050,
      latestHistoryTs: 1796750000,
      historyMessageCount: 5,
      cutoffTs: 1796145200,
    }),
    true,
  );
  // Session lag > 120s -> triggers even with empty unknownShards
  assert.equal(
    shouldTriggerWechatFtsFallback({
      unknownShards: [],
      sessionTs: 1796750200,
      latestHistoryTs: 1796750000,
      historyMessageCount: 5,
      cutoffTs: 1796145200,
    }),
    true,
  );
  // 0 messages despite sessionTs >= cutoffTs -> triggers
  assert.equal(
    shouldTriggerWechatFtsFallback({
      unknownShards: [],
      sessionTs: 1796750000,
      latestHistoryTs: 0,
      historyMessageCount: 0,
      cutoffTs: 1796145200,
    }),
    true,
  );

  // Recomputed staleness after merge
  assert.equal(
    isSessionStaleAfterMerge({
      sessionTs: 1796750100,
      effectiveLatestTs: 1796750000,
      metaStatus: 'possibly_stale_unknown_shards',
      messageCount: 3,
      cutoffTs: 1796145200,
    }),
    false,
  );
  assert.equal(
    isSessionStaleAfterMerge({
      sessionTs: 1796750500,
      effectiveLatestTs: 1796750000,
      metaStatus: 'possibly_stale_unknown_shards',
      messageCount: 3,
      cutoffTs: 1796145200,
    }),
    true,
  );
});

test('read-only SQLite queries produce identical results on sqlite3 CLI and node:sqlite drivers with zero DB mutation', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'wx-fts-drivers-'));
  try {
    // name2id rowids: 1=sonic0923 (self), 2=wxid_alice, 3=wxid_bob, 4=wxid_charlie, 5=998877@chatroom
    const { ftsDbPath, contactDbPath } = createSyntheticWechatStorage(tmp, 'sonic0923_aa22', {
      name2id: ['sonic0923', 'wxid_alice', 'wxid_bob', 'wxid_charlie', '998877@chatroom'],
      contacts: [
        { username: 'sonic0923', remark: '', nick_name: 'sonic shih' },
        { username: 'wxid_alice', remark: 'Alice Remark', nick_name: 'Alice Nick' },
        { username: 'wxid_bob', remark: '', nick_name: 'Bob Nick' },
        { username: 'wxid_charlie', remark: '', nick_name: '' },
      ],
      shards: {
        message_fts_v4_0_content: [
          { c0: '   \n\t  ', c1: 1, c2: 1796740000000, c3: 1, c4: 5, c5: 2, c6: 1796740000 },
          { c0: '第一条文本消息', c1: 2, c2: 1796740100000, c3: 1, c4: 5, c5: 2, c6: 1796740100 },
        ],
        message_fts_v4_1_content: [
          { c0: '第二条引用消息', c1: 3, c2: 1796740200000, c3: 244813135921, c4: 5, c5: 3, c6: 1796740200 },
        ],
        message_fts_v4_2_content: [
          { c0: '我发的链接标题', c1: 4, c2: 1796740300000, c3: 21474836529, c4: 5, c5: 1, c6: 1796740300 },
        ],
        message_fts_v4_3_content: [
          { c0: '小程序分享卡片', c1: 5, c2: 1796740400000, c3: 154618822705, c4: 5, c5: 4, c6: 1796740400 },
        ],
      },
    });

    const beforeStat = statSync(ftsDbPath);
    const readerSqlite3 = createWechatFtsFallback({ ftsDbPath, contactDbPath, driver: 'sqlite3' });
    const readerNodeSqlite = createWechatFtsFallback({ ftsDbPath, contactDbPath, driver: 'node:sqlite' });

    const res1 = await readerSqlite3.querySessionMessages('998877@chatroom', { cutoffTs: 1796700000, limit: 10 });
    const res2 = await readerNodeSqlite.querySessionMessages('998877@chatroom', { cutoffTs: 1796700000, limit: 10 });

    assert.equal(res1.ok, true);
    assert.equal(res1.used, true);
    assert.deepEqual(res1.messages, res2.messages);
    assert.equal(res1.messages.length, 4);

    assert.equal(res1.messages[0].sender, 'Alice Remark');
    assert.equal(res1.messages[0].type, '文本');
    assert.equal(res1.messages[0].is_self, false);

    assert.equal(res1.messages[1].sender, 'Bob Nick');
    assert.equal(res1.messages[1].type, '引用');

    assert.equal(res1.messages[2].sender, '我');
    assert.equal(res1.messages[2].is_self, true);
    assert.equal(res1.messages[2].direction, 'outbound');
    assert.equal(res1.messages[2].type, '链接');

    assert.equal(res1.messages[3].sender, 'wxid_charlie');
    assert.equal(res1.messages[3].type, '小程序');

    // Confirm strictly read-only (file size & mtime untouched)
    const afterStat = statSync(ftsDbPath);
    assert.equal(afterStat.size, beforeStat.size);
    assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);

    // Verify default 'auto' driver emits zero stderr ExperimentalWarning in fresh subprocess
    const helperUrl = new URL('./wechat-fts-fallback.mjs', import.meta.url).href;
    const probe = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { createWechatFtsFallback } from ${JSON.stringify(helperUrl)};
         const r = createWechatFtsFallback({ ftsDbPath: ${JSON.stringify(ftsDbPath)}, contactDbPath: ${JSON.stringify(contactDbPath)} });
         const out = await r.querySessionMessages('998877@chatroom', { cutoffTs: 1796700000, limit: 10 });
         console.log(out.messages.length);`,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(probe.status, 0);
    assert.equal(probe.stdout.trim(), '4');
    assert.equal(probe.stderr.trim(), '', 'Default sqlite3 auto driver should emit zero stderr warnings');

    // Verify self-sender detection via wx self name even when account_dir does not match senderUsername
    const readerByWxSelfName = createWechatFtsFallback({
      ftsDbPath,
      contactDbPath,
      selfBaseUsername: 'unrelated_acct',
      driver: 'sqlite3',
    });
    const resSelfByWxName = await readerByWxSelfName.querySessionMessages('998877@chatroom', {
      cutoffTs: 1796700000,
      limit: 10,
      wxMessages: [{ sender: 'sonic shih', is_self: true, content: 'older', timestamp: 1796730000 }],
    });
    assert.equal(resSelfByWxName.messages[2].is_self, true);
    assert.equal(resSelfByWxName.messages[2].sender, '我');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('mergeWechatHistoryWithFts deduplicates exact & ±2s normalized overlaps, sorts chronologically, and caps to newest N', () => {
  const wxMsgs = [
    { sender: 'Alice', content: '旧消息1', timestamp: 1796700100 },
    { sender: 'Alice', content: '重叠消息  A', timestamp: 1796700200 },
    { sender: 'Alice', content: '[Link] 项目方案', timestamp: 1796700300 },
  ];
  const ftsMsgs = [
    { sender: 'Alice', content: '重叠消息 A', timestamp: 1796700202, sort_seq: 1796700202000, source: 'message_fts' }, // ±2s dup
    { sender: 'Alice', content: '项目方案', timestamp: 1796700301, sort_seq: 1796700301000, source: 'message_fts' }, // [Link] dup
    { sender: 'Alice', content: '新消息 B', timestamp: 1796700400, sort_seq: 1796700400000, source: 'message_fts' },
    { sender: '我', content: '新消息 C', timestamp: 1796700500, sort_seq: 1796700500000, is_self: true, source: 'message_fts' },
    { sender: 'Alice', content: '新消息 B', timestamp: 1796700600, sort_seq: 1796700600000, source: 'message_fts' }, // >2s apart -> keep!
  ];

  const merged = mergeWechatHistoryWithFts(wxMsgs, ftsMsgs, { limit: 4, cutoffTs: 1796700000 });
  assert.equal(merged.messages.length, 4);
  assert.deepEqual(
    merged.messages.map(m => m.content),
    ['[Link] 项目方案', '新消息 B', '新消息 C', '新消息 B'],
  );
  assert.equal(merged.ftsRecoveredCount, 3);
  assert.equal(merged.latestFtsTs, 1796700600);
  assert.equal(merged.latestMergedTs, 1796700600);
});

test('personal-foundry collectWeChatChannel healthy path does NOT trigger FTS fallback or wx-cli refresh', async () => {
  const nowMs = Date.parse('2026-12-09T10:00:00+08:00');
  const sessionTs = Math.floor(Date.parse('2026-12-09T09:50:00+08:00') / 1000);
  let ftsQueried = 0;

  const res = await collectWeChatChannel(7, 10, 18, {
    nowMs,
    readSnapshot: () => null,
    withLock: async (_label, fn) => fn(),
    ftsFallback: {
      async querySessionMessages() {
        ftsQueried += 1;
        return { ok: true, used: true, messages: [] };
      },
    },
    runCommand: async (_cmd, args) => {
      if (args.includes('sessions')) {
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            meta: { status: 'ok', unknown_shards: [] },
            sessions: [
              { username: 'wxid_alice', chat: 'Alice', chat_type: 'private', is_group: false, timestamp: sessionTs },
            ],
          }),
        };
      }
      return {
        ok: true,
        stderr: '',
        stdout: JSON.stringify({
          meta: {
            status: 'ok',
            unknown_shards: [],
            chat_latest_timestamp: sessionTs - 15,
            session_last_timestamp: sessionTs,
          },
          messages: [
            { sender: 'Alice', content: '明天中午一起吃饭吗', timestamp: sessionTs - 15, type: '文本' },
          ],
        }),
      };
    },
  });

  assert.equal(ftsQueried, 0, 'FTS fallback MUST NOT be invoked when wx history is healthy');
  assert.equal(res.status, 'ok');
  assert.equal(res.stale, false);
  assert.deepEqual(res.unknownShards, []);
  assert.deepEqual(res.staleChats, []);
  assert.equal(res.ftsFallbackUsed, false);
  assert.equal(res.ftsRecoveredThreads, 0);
  assert.equal(res.ftsRecoveredMessages, 0);
  assert.equal(res.ftsLatestTs, null);
  assert.equal(res.threads.length, 1);
});

test('personal-foundry collectWeChatChannel recovers missing messages across 4 FTS shards, deduplicates, caps, and recomputes staleChats & last-sync receipt', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'wx-fts-personal-e2e-'));
  try {
    const nowMs = Date.parse('2026-12-09T11:00:00+08:00');
    const tOld = Math.floor(Date.parse('2026-12-08T09:00:00+08:00') / 1000);
    const tNew1 = Math.floor(Date.parse('2026-12-09T09:30:00+08:00') / 1000);
    const tNew2 = Math.floor(Date.parse('2026-12-09T09:45:00+08:00') / 1000);
    const tNew3 = Math.floor(Date.parse('2026-12-09T10:00:00+08:00') / 1000);
    const tNew4 = Math.floor(Date.parse('2026-12-09T10:15:00+08:00') / 1000);
    const tImageLater = tNew4 + 600; // 10 min later -> still stale (>120s behind sessionTs)

    // name2id: 1=sonic0923, 2=wxid_alice, 3=556677@chatroom, 4=wxid_bob, 5=wxid_still_stale, 6=wxid_new_only
    createSyntheticWechatStorage(tmp, 'sonic0923_aa22', {
      name2id: ['sonic0923', 'wxid_alice', '556677@chatroom', 'wxid_bob', 'wxid_still_stale', 'wxid_new_only'],
      contacts: [
        { username: 'sonic0923', remark: '', nick_name: 'sonic shih' },
        { username: 'wxid_alice', remark: 'Alice 好友', nick_name: 'AliceN' },
        { username: 'wxid_bob', remark: '', nick_name: 'Bob 球友' },
        { username: 'wxid_still_stale', remark: 'Carol', nick_name: 'CarolN' },
        { username: 'wxid_new_only', remark: 'Dave', nick_name: 'DaveN' },
      ],
      shards: {
        message_fts_v4_0_content: [
          // Overlap with wx history within ±1s (must dedupe!)
          { c0: '明晚7点安福路吃饭', c1: 10, c2: tOld * 1000, c3: 1, c4: 2, c5: 2, c6: tOld + 1 },
          // New message for Alice in shard 0
          { c0: '改到周四晚上八点可以吗', c1: 11, c2: tNew1 * 1000, c3: 1, c4: 2, c5: 2, c6: tNew1 },
          // Whitespace-only row (must filter out!)
          { c0: '   \n ', c1: 12, c2: (tNew1 + 5) * 1000, c3: 1, c4: 2, c5: 2, c6: tNew1 + 5 },
        ],
        message_fts_v4_1_content: [
          // Self reply in shard 1
          { c0: '没问题，周四20:00见', c1: 20, c2: tNew2 * 1000, c3: 244813135921, c4: 2, c5: 1, c6: tNew2 },
          // Group chat messages (testing cap of 3 messages)
          { c0: '群消息1', c1: 21, c2: tNew1 * 1000, c3: 1, c4: 3, c5: 4, c6: tNew1 },
          { c0: '群消息2', c1: 22, c2: tNew2 * 1000, c3: 1, c4: 3, c5: 2, c6: tNew2 },
        ],
        message_fts_v4_2_content: [
          { c0: '群消息3', c1: 23, c2: tNew3 * 1000, c3: 21474836529, c4: 3, c5: 1, c6: tNew3 },
          // Still-stale session only has older text in FTS (600s before tImageLater)
          { c0: '发你一张机票截图', c1: 30, c2: tNew4 * 1000, c3: 1, c4: 5, c5: 5, c6: tNew4 },
        ],
        message_fts_v4_3_content: [
          { c0: '群消息4最新', c1: 24, c2: tNew4 * 1000, c3: 154618822705, c4: 3, c5: 4, c6: tNew4 },
          // Brand new conversation whose wx history returned 0 messages
          { c0: '这周六早上一起跑步吧', c1: 40, c2: tNew4 * 1000, c3: 1, c4: 6, c5: 6, c6: tNew4 },
        ],
      },
    });

    let refreshCalls = 0;
    const res = await collectWeChatChannel(7, 10, 3, {
      nowMs,
      readSnapshot: () => null,
      withLock: async (_label, fn) => fn(),
      ftsOptions: {
        cacheDir: tmp,
        wxCliBin: '/mock/wx-cli',
        runCommand: async (bin, args) => {
          refreshCalls += 1;
          assert.equal(bin, '/mock/wx-cli');
          assert.deepEqual(args, ['decrypt', '--incremental']);
          // Simulate non-fatal partial error on locked message_1.db while message_fts.db is ready
          return { ok: false, stdout: '', stderr: 'decrypt err message/message_1.db: key not found' };
        },
      },
      runCommand: async (_cmd, args) => {
        if (args.includes('sessions')) {
          return {
            ok: true,
            stderr: '',
            stdout: JSON.stringify({
              meta: { status: 'possibly_stale_unknown_shards', unknown_shards: ['message/message_1.db'] },
              sessions: [
                { username: 'wxid_alice', chat: 'Alice', chat_type: 'private', is_group: false, timestamp: tNew2 + 20 },
                { username: '556677@chatroom', chat: '周末打球小分队', chat_type: 'group', is_group: true, timestamp: tNew4 + 10 },
                { username: 'wxid_still_stale', chat: 'Carol', chat_type: 'private', is_group: false, timestamp: tImageLater },
                { username: 'wxid_new_only', chat: 'Dave', chat_type: 'private', is_group: false, timestamp: tNew4 + 5 },
              ],
            }),
          };
        }
        const target = args[2];
        if (target === 'wxid_alice') {
          return {
            ok: true,
            stderr: '',
            stdout: JSON.stringify({
              meta: {
                status: 'possibly_stale_unknown_shards',
                unknown_shards: ['message/message_1.db'],
                chat_latest_timestamp: tOld,
                session_last_timestamp: tNew2 + 20,
              },
              messages: [{ sender: 'Alice', content: '明晚7点安福路吃饭', timestamp: tOld, type: '文本' }],
            }),
          };
        }
        if (target === '556677@chatroom') {
          return {
            ok: true,
            stderr: '',
            stdout: JSON.stringify({
              meta: {
                status: 'possibly_stale_unknown_shards',
                unknown_shards: ['message/message_1.db'],
                chat_latest_timestamp: tOld,
                session_last_timestamp: tNew4 + 10,
              },
              messages: [{ sender: 'Bob', content: '上周打得很开心', timestamp: tOld, type: '文本' }],
            }),
          };
        }
        if (target === 'wxid_still_stale') {
          return {
            ok: true,
            stderr: '',
            stdout: JSON.stringify({
              meta: {
                status: 'possibly_stale_unknown_shards',
                unknown_shards: ['message/message_1.db'],
                chat_latest_timestamp: tOld,
                session_last_timestamp: tImageLater,
              },
              messages: [],
            }),
          };
        }
        // wxid_new_only -> empty wx history
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            meta: {
              status: 'possibly_stale_unknown_shards',
              unknown_shards: ['message/message_1.db'],
              chat_latest_timestamp: 0,
              session_last_timestamp: tNew4 + 5,
            },
            messages: [],
          }),
        };
      },
    });

    // Refresh invoked ONCE for the entire sync run despite 4 stale sessions!
    assert.equal(refreshCalls, 1);

    // Truthful telemetry preserved & staleChats recomputed AFTER FTS merge
    assert.deepEqual(res.unknownShards, ['message/message_1.db']);
    assert.equal(res.ftsFallbackUsed, true);
    assert.equal(res.ftsRecoveredThreads, 4);
    // Alice: 2 recovered (deduped overlap), Group: capped to newest 3 (all 3 from FTS), Carol: 1, Dave: 1 => 7 total
    assert.equal(res.ftsRecoveredMessages, 7);
    assert.equal(res.ftsLatestTs, tNew4);
    assert.equal(res.stale, true, 'Carol is still 600s behind sessionTs so stale remains true');
    assert.equal(res.staleChats.length, 1, 'Alice, Group, and Dave caught up within 120s and were cleared from staleChats');
    assert.equal(res.staleChats[0].username, 'wxid_still_stale');

    // Verify Alice transcript: deduped overlap + recovered remark & self sender
    const alice = res.threads.find(t => t.sessionKey === 'wxid_alice');
    assert.ok(alice);
    const aliceLines = alice.transcript.split('\n');
    assert.equal(aliceLines.length, 3);
    assert.match(aliceLines[0], /Alice: 明晚7点安福路吃饭/);
    assert.match(aliceLines[1], /Alice 好友: 改到周四晚上八点可以吗/);
    assert.match(aliceLines[2], /我: 没问题，周四20:00见/);

    // Verify Group transcript capped to newest 3 messages
    const grp = res.threads.find(t => t.sessionKey === '556677@chatroom');
    assert.ok(grp);
    const grpLines = grp.transcript.split('\n');
    assert.equal(grpLines.length, 3);
    assert.match(grpLines[0], /Alice 好友: 群消息2/);
    assert.match(grpLines[1], /我: 群消息3/);
    assert.match(grpLines[2], /Bob 球友: 群消息4最新/);

    // Verify Dave recovered despite 0 wx history messages
    const dave = res.threads.find(t => t.sessionKey === 'wxid_new_only');
    assert.ok(dave);
    assert.match(dave.transcript, /Dave: 这周六早上一起跑步吧/);

    // Verify last-sync.json receipt telemetry shape
    const receipt = buildPersonalWechatSyncReceipt(res);
    assert.deepEqual(receipt.unknownShards, ['message/message_1.db']);
    assert.equal(receipt.ftsFallbackUsed, true);
    assert.equal(receipt.ftsRecoveredThreads, 4);
    assert.equal(receipt.ftsRecoveredMessages, 7);
    assert.equal(receipt.ftsLatestTs, tNew4);
    assert.equal(receipt.staleChats.length, 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('graceful degradation when wx-cli is absent and message_fts.db is missing or corrupt', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'wx-fts-degrade-'));
  try {
    // 1. Missing wx-cli binary
    const refreshRes = await refreshWechatFtsCache({ wxCliBin: join(tmp, 'nonexistent-wx-cli') });
    assert.equal(refreshRes.attempted, false);
    assert.equal(refreshRes.ok, false);
    assert.equal(refreshRes.skippedReason, 'wx_cli_missing');

    const nowMs = Date.parse('2026-12-09T11:00:00+08:00');
    const tOld = Math.floor(Date.parse('2026-12-08T09:00:00+08:00') / 1000);
    const tNew = Math.floor(Date.parse('2026-12-09T10:00:00+08:00') / 1000);

    const mockRun = async (_cmd, args) => {
      if (args.includes('sessions')) {
        return {
          ok: true,
          stderr: '',
          stdout: JSON.stringify({
            meta: { status: 'possibly_stale_unknown_shards', unknown_shards: ['message/message_1.db'] },
            sessions: [{ username: 'wxid_alice', chat: 'Alice', chat_type: 'private', timestamp: tNew }],
          }),
        };
      }
      return {
        ok: true,
        stderr: '',
        stdout: JSON.stringify({
          meta: {
            status: 'possibly_stale_unknown_shards',
            unknown_shards: ['message/message_1.db'],
            chat_latest_timestamp: tOld,
            session_last_timestamp: tNew,
          },
          messages: [{ sender: 'Alice', content: '还能读到旧消息', timestamp: tOld, type: '文本' }],
        }),
      };
    };

    // 2. Missing message_fts.db
    const missingRes = await collectWeChatChannel(7, 10, 18, {
      nowMs,
      readSnapshot: () => null,
      withLock: async (_label, fn) => fn(),
      runCommand: mockRun,
      ftsOptions: { cacheDir: join(tmp, 'empty-cache'), wxCliBin: join(tmp, 'no-wx-cli') },
    });
    assert.equal(missingRes.status, 'partial');
    assert.equal(missingRes.ftsFallbackUsed, false);
    assert.equal(missingRes.ftsRecoveredMessages, 0);
    assert.equal(missingRes.stale, true);
    assert.equal(missingRes.staleChats.length, 1);
    assert.equal(missingRes.threads.length, 1);

    // 3. Corrupt message_fts.db (garbage bytes)
    const corruptPath = join(tmp, 'corrupt_fts.db');
    writeFileSync(corruptPath, 'NOT A VALID SQLITE DATABASE FILE!!!', 'utf8');
    const corruptRes = await collectWeChatChannel(7, 10, 18, {
      nowMs,
      readSnapshot: () => null,
      withLock: async (_label, fn) => fn(),
      runCommand: mockRun,
      ftsOptions: { ftsDbPath: corruptPath, wxCliBin: join(tmp, 'no-wx-cli'), autoRefresh: false },
    });
    assert.equal(corruptRes.status, 'partial');
    assert.equal(corruptRes.ftsFallbackUsed, false);
    assert.equal(corruptRes.ftsRecoveredMessages, 0);
    assert.equal(corruptRes.stale, true);
    assert.equal(corruptRes.staleChats.length, 1);
    assert.equal(corruptRes.threads.length, 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('extractUnknownShardsFromStderr, stable ID extraction, official-account lookup, and deterministic merge tie-breaking', async () => {
  assert.deepEqual(
    extractUnknownShardsFromStderr(
      "Auto-detected account: sonic0923_aa22\n  decrypt err message/message_1.db: no matching enc_key found\n  decrypt err chatbot/chatbot_message.db: ignored\n[wx] 警告：磁盘上发现 daemon 不认识的分片 message/message_2.db",
    ),
    ['message/message_1.db', 'message/message_2.db'],
  );
  assert.equal(
    shouldTriggerWechatFtsFallback({
      unknownShards: [],
      stderr: 'decrypt err message/message_1.db: no matching enc_key found for this DB salt',
      sessionTs: 1797160000,
      latestHistoryTs: 1797160000,
      historyMessageCount: 5,
    }),
    true,
  );
  assert.equal(extractWechatMessageStableId({ server_id: '7589123' }), 'wx-srv:7589123');
  assert.equal(extractWechatMessageStableId({ local_id: 9, timestamp: 1797160000 }), 'wx-local:9:1797160000');
  assert.equal(computeWechatContentHash('  hello   world '), computeWechatContentHash('hello world'));

  // Same-second ties sort deterministically regardless of input order
  const ts = 1797160000;
  const r1 = mergeWechatHistoryWithFts(
    [
      { content: 'beta', timestamp: ts },
      { content: 'alpha', timestamp: ts },
      { content: 'alpha', timestamp: ts },
    ],
    [{ id: 'fts:1:0', content: 'gamma', timestamp: ts, source: 'message_fts' }],
    { limit: 10 },
  );
  const r2 = mergeWechatHistoryWithFts(
    [
      { content: 'alpha', timestamp: ts },
      { content: 'beta', timestamp: ts },
    ],
    [{ id: 'fts:1:0', content: 'gamma', timestamp: ts, source: 'message_fts' }],
    { limit: 10 },
  );
  assert.deepEqual(r1.messages.map(m => m.content), r2.messages.map(m => m.content));
  assert.equal(r1.messages.length, 3);

  // P1-1: 6-permutation transitivity test with mixed sort_seq=0 and positive sort_seq
  const mA = { id: 'pA', content: 'a', timestamp: ts, sort_seq: 200 };
  const mB = { id: 'pB', content: 'b', timestamp: ts, sort_seq: 0 };
  const mC = { id: 'pC', content: 'c', timestamp: ts, sort_seq: 100 };
  for (const perm of [
    [mA, mB, mC],
    [mA, mC, mB],
    [mB, mA, mC],
    [mB, mC, mA],
    [mC, mA, mB],
    [mC, mB, mA],
  ]) {
    assert.deepEqual(
      mergeWechatHistoryWithFts(perm, [], { limit: 2 }).messages.map(m => m.id),
      ['pC', 'pA'],
    );
  }

  // P1-2 + P2-5: Cross-shard same local_id rows & distinct same-second senders are all retained
  const tmpMulti = mkdtempSync(join(tmpdir(), 'wx-fts-xshard-'));
  try {
    createSyntheticWechatStorage(tmpMulti, 'sonic0923_aa22', {
      name2id: ['sonic0923', 'wxid_group_member_a', 'wxid_group_member_b', '112233@chatroom'],
      contacts: [
        { username: 'wxid_group_member_a', remark: 'Alice', nick_name: 'A' },
        { username: 'wxid_group_member_b', remark: 'Bob', nick_name: 'B' },
      ],
      shards: {
        message_fts_v4_0_content: [
          { c0: '收到', c1: 77, c2: ts * 1000, c3: 1, c4: 4, c5: 2, c6: ts },
        ],
        message_fts_v4_1_content: [
          { c0: '收到', c1: 77, c2: ts * 1000, c3: 1, c4: 4, c5: 3, c6: ts },
        ],
      },
    });
    const reader = createWechatFtsFallback({ cacheDir: tmpMulti, autoRefresh: false });
    const qRes = await reader.querySessionMessages('112233@chatroom', { cutoffTs: ts - 60, limit: 10 });
    assert.equal(qRes.ok, true);
    assert.equal(qRes.messages.length, 2, 'Cross-shard rows with same local_id MUST both be returned');
    assert.notEqual(qRes.messages[0].id, qRes.messages[1].id);
    const merged = mergeWechatHistoryWithFts([], qRes.messages, { limit: 10, cutoffTs: ts - 60 });
    assert.equal(merged.messages.length, 2, 'Both cross-shard distinct-sender replies MUST survive merge');
  } finally {
    rmSync(tmpMulti, { recursive: true, force: true });
  }

  // loadWechatOfficialAccountUsernames degrades cleanly when contact.db lacks verify_flag column
  const tmp = mkdtempSync(join(tmpdir(), 'wx-fts-oa-compat-'));
  try {
    createSyntheticWechatStorage(tmp, 'sonic0923_aa22', {
      name2id: ['sonic0923'],
      contacts: [{ username: 'wxid_friend', remark: 'Friend', nick_name: 'F' }],
    });
    const emptySet = await loadWechatOfficialAccountUsernames({ cacheDir: tmp });
    assert.equal(emptySet.size, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
