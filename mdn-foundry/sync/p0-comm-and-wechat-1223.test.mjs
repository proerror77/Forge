import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildIntakePayload,
  classifyConversationRules,
  collectAndIngest,
  collectWechatChannel,
  makePeerFingerprint,
} from './collect-comm-intake.mjs';
import {
  extractFlightLegs,
  extractFlightRebooking,
} from './wechat-itinerary.mjs';

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'p0-1223-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('P0 #1: WeChat attachment extraction preserves PDF/image/appmsg markers and flight rebooking parser extracts CX377 -> CX369', async () => {
  const now = new Date('2026-12-22T14:00:00.000Z');
  const ts = Math.floor(now.getTime() / 1000);
  const raw = await collectWechatChannel({
    nowIso: now.toISOString(),
    startMs: now.getTime() - 48 * 3600 * 1000,
    execJson: async (_cmd, args) => {
      if (args.includes('sessions')) {
        return {
          sessions: [
            { chat_type: 'private', username: 'wxid_serena', chat: 'Serena', timestamp: ts },
          ],
          meta: { unknown_shards: [] },
        };
      }
      return {
        messages: [
          {
            id: 'msg-pdf-1',
            timestamp: ts - 120,
            is_self: false,
            type: 'file',
            file_name: 'CX369_eTicket.pdf',
            content: '',
          },
          {
            id: 'msg-img-2',
            timestamp: ts - 60,
            is_self: false,
            type: 'image',
            content: '',
          },
          {
            id: 'msg-app-3',
            timestamp: ts - 30,
            is_self: false,
            type: 'appmsg',
            title: '国泰航空改签确认单',
            content: '',
          },
        ],
      };
    },
    ftsFallback: { querySessionBatch: async () => [] },
  });

  assert.equal(raw.items.length, 1);
  const texts = raw.items[0].messages.map(m => m.text);
  assert.ok(texts.some(t => t.includes('CX369_eTicket.pdf')), `Expected PDF attachment marker, got ${JSON.stringify(texts)}`);
  assert.ok(texts.some(t => t.includes('[图片附件]')), `Expected image attachment marker, got ${JSON.stringify(texts)}`);
  assert.ok(texts.some(t => t.includes('国泰航空改签确认单')), `Expected appmsg attachment marker, got ${JSON.stringify(texts)}`);

  // Flight leg extraction (ISO date + English month) and rebooking extraction
  const legsIso = extractFlightLegs('2026-12-22 Cathay Flight CX369 PVG 18:15 -> HKG 20:55', '2026-12-22T08:00:00+08:00');
  assert.equal(legsIso.length, 1);
  assert.equal(legsIso[0].flight, 'CX369');
  assert.equal(legsIso[0].from, 'PVG');
  assert.equal(legsIso[0].to, 'HKG');
  assert.equal(legsIso[0].startAt, '2026-12-22T18:15:00+08:00');
  assert.equal(legsIso[0].endAt, '2026-12-22T20:55:00+08:00');

  const legsEng = extractFlightLegs('22 Dec Flight itinerary CX369 18:15 20:55 PVG HKG', '2026-12-22T08:00:00+08:00');
  assert.equal(legsEng.length, 1);
  assert.equal(legsEng[0].flight, 'CX369');
  assert.equal(legsEng[0].startAt, '2026-12-22T18:15:00+08:00');

  const rebook = extractFlightRebooking('原来的 CX377 取消了，已改签成 CX369 晚上 18:15 起飞回香港', '2026-12-22T08:00:00+08:00');
  assert.ok(rebook, 'Expected flight rebooking extraction');
  assert.equal(rebook.newFlightNumber, 'CX369');
  assert.equal(rebook.previousFlightNumber, 'CX377');
});

test('P0 #1: Partial WeChat coverage marks report partial_coverage and protects stale peer watermarks + lastCollectedAt', async t => {
  const dir = makeTempDir(t);
  const checkpointPath = join(dir, 'checkpoint.json');
  const cachePath = join(dir, 'cache.json');
  const prevLastCollectedAt = '2026-12-21T00:00:00.000Z';
  const stalePeerFp = makePeerFingerprint('wechat', 'wx:wxid_stale_chat');
  const freshPeerFp = makePeerFingerprint('wechat', 'wx:wxid_fresh_chat');

  writeFileSync(checkpointPath, JSON.stringify({
    schemaVersion: 'mdn-comm-intake-checkpoint-v1',
    channels: {
      wechat: {
        lastCollectedAt: prevLastCollectedAt,
        fingerprints: {
          [stalePeerFp]: { lastOccurredAt: '2026-12-20T12:00:00.000Z', digest: 'old-stale-digest' },
        },
      },
    },
  }));

  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/health')) return Response.json({ status: 'ok', ontologyRelease: 'test' });
    if (url.endsWith('/ontology/query')) return Response.json({ items: [] });
    if (url.endsWith('/ontology/actions')) return Response.json({ status: 'ok', result: { type: 'CommunicationIntake', id: 'comm-in-1' } });
    if (url.endsWith('/pipelines/stream')) return Response.json({ status: 'ok', ingested: 1 });
    throw new Error(`Unexpected fetch ${url}`);
  });

  const now = new Date('2026-12-22T12:00:00.000Z');
  const ts = Math.floor(now.getTime() / 1000);
  const report = await collectAndIngest({
    token: 'synthetic',
    channels: ['wechat'],
    mode: 'apply',
    classifier: 'rules',
    now,
    checkpointPath,
    unifiedCachePath: cachePath,
    busLockPath: join(dir, 'bus.lock'),
    overridesPath: null,
    knownContactsPath: null,
    wechatCollectorOptions: {
      execJson: async (_cmd, args) => {
        if (args.includes('sessions')) {
          return {
            sessions: [
              { chat_type: 'private', username: 'wxid_stale_chat', chat: 'Stale Client', timestamp: ts },
              { chat_type: 'private', username: 'wxid_fresh_chat', chat: 'Fresh Client', timestamp: ts },
            ],
            meta: { unknown_shards: ['message/message_1.db'] },
          };
        }
        if (args[2] === 'wxid_stale_chat') {
          return { messages: [{ id: 'm-stale', timestamp: ts - 900, content: '发你项目报价与合作协议' }] };
        }
        return { messages: [{ id: 'm-fresh', timestamp: ts, content: '发你 ManDoNothing 产品介绍与报价' }] };
      },
      ftsFallback: { querySessionBatch: async reqs => reqs.map(() => ({ ok: false, used: true, messages: [] })) },
    },
  });

  assert.equal(report.status, 'partial_coverage');
  assert.equal(report.coverageStatus, 'partial');
  const cachedBus = JSON.parse(readFileSync(cachePath, 'utf8'));
  assert.equal(cachedBus.channelStatus.wechat, 'partial');

  const savedCheckpoint = JSON.parse(readFileSync(checkpointPath, 'utf8'));
  assert.equal(
    savedCheckpoint.channels.wechat.lastCollectedAt,
    prevLastCollectedAt,
    'Partial WeChat coverage must NOT advance channel lastCollectedAt watermark',
  );
  assert.deepEqual(
    savedCheckpoint.channels.wechat.fingerprints[stalePeerFp],
    { lastOccurredAt: '2026-12-20T12:00:00.000Z', digest: 'old-stale-digest' },
    'Stale WeChat peer watermark must NOT advance past unreadable shard gap',
  );
  assert.equal(savedCheckpoint.channels.wechat.coverageStatus, 'partial');
  assert.deepEqual(savedCheckpoint.channels.wechat.unknownShards, ['message/message_1.db']);
  assert.ok(savedCheckpoint.channels.wechat.fingerprints[freshPeerFp], 'Fresh non-stale peer may still record its watermark');
});

test('P0 #5: Collector classifies Charles Profile/WeCom/Jan 5 and FDE BP/deck threads as actionable business with stable thread projectKey', () => {
  const charlesConv1 = {
    channel: 'feishu_im',
    rawKey: 'oc_charles_dm_001',
    rawSourceRef: 'oc_charles_dm_001',
    peerName: '孩子与笔记',
    peerIds: ['ou_charles_1'],
    isGroup: false,
    direction: 'inbound',
    occurredAt: '2026-12-21T08:00:00.000Z',
    latestRef: 'msg-c1',
    messages: [{ id: 'msg-c1', direction: 'inbound', text: '发你一份 ManDoNothing Company Profile 英文简介参考，也加个企业微信方便对接', occurredAt: '2026-12-21T08:00:00.000Z' }],
  };
  const charlesConv2 = {
    ...charlesConv1,
    occurredAt: '2026-12-22T09:00:00.000Z',
    latestRef: 'msg-c2',
    messages: [{ id: 'msg-c2', direction: 'inbound', text: '1月5号元旦后当面沟通一下产品介绍和合作方向', occurredAt: '2026-12-22T09:00:00.000Z' }],
  };
  const fdeConv = {
    channel: 'feishu_im',
    rawKey: 'oc_fde_group_002',
    rawSourceRef: 'oc_fde_group_002',
    peerName: 'FDE✘project（刘俊、胡子劲）',
    peerIds: ['oc_fde_group_002'],
    isGroup: true,
    direction: 'inbound',
    occurredAt: '2026-12-22T10:00:00.000Z',
    latestRef: 'msg-f1',
    messages: [{ id: 'msg-f1', direction: 'inbound', text: '发了新版 BP 和 deck，汇报一下项目进展，下周找时间碰一下', occurredAt: '2026-12-22T10:00:00.000Z' }],
  };

  const clsC1 = classifyConversationRules(charlesConv1, {});
  const clsC2 = classifyConversationRules(charlesConv2, {});
  const clsFde = classifyConversationRules(fdeConv, {});
  assert.notEqual(clsC1.relationshipClass, 'personal');
  assert.notEqual(clsC2.relationshipClass, 'personal');
  assert.notEqual(clsFde.relationshipClass, 'personal');
  assert.ok(['lead', 'client', 'partner', 'delivery'].includes(clsC1.relationshipClass), `Unexpected Charles class: ${clsC1.relationshipClass}`);
  assert.ok(['lead', 'client', 'partner', 'delivery'].includes(clsFde.relationshipClass), `Unexpected FDE class: ${clsFde.relationshipClass}`);

  // Unmatched thread keeps the EXACT SAME stable projectKey across consecutive days/messages
  const p1 = buildIntakePayload(charlesConv1, {}, clsC1, { ownerPersonId: 'person-sonic', nowIso: '2026-12-21T08:05:00.000Z' });
  const p2 = buildIntakePayload(charlesConv2, {}, clsC2, { ownerPersonId: 'person-sonic', nowIso: '2026-12-22T09:05:00.000Z' });
  assert.equal(p1.input.projectKey, p2.input.projectKey, 'Same unmatched thread must NOT fragment across multiple projectKeys');
  assert.match(p1.input.projectKey, /feishu-im-thread-/, `Expected stable thread projectKey, got ${p1.input.projectKey}`);
});
