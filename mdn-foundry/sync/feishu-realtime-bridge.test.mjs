import assert from 'node:assert/strict';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSuppressionFiles } from './comm-archive-suppression.mjs';
import { makeSafeSourceId } from './collect-comm-intake.mjs';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  assertLoopbackEndpoint,
  deliverToFoundryListener,
  mapLarkImEventToCommIntake,
  runBridge,
  signFoundryWebhook,
} from './feishu-realtime-bridge.mjs';

const TEST_LISTENER_ID = '6edfda04-1fed-45c8-8a4a-c30e4423e894';
const TEST_SECRET = 'test-hmac-secret-material-for-unit-test-only-0123456789';

test('assertLoopbackEndpoint allows loopback /ingest/listeners/:uuid and rejects non-loopback or bad paths', () => {
  const ok = assertLoopbackEndpoint(`http://127.0.0.1:4780/ingest/listeners/${TEST_LISTENER_ID}`);
  assert.match(ok, /127\.0\.0\.1:4780\/ingest\/listeners/);
  assert.throws(() => assertLoopbackEndpoint(`https://example.com/ingest/listeners/${TEST_LISTENER_ID}`), /non-loopback/i);
  assert.throws(() => assertLoopbackEndpoint('http://127.0.0.1:4780/wrong/path'), /Unexpected Foundry listener path/);
});

test('mapLarkImEventToCommIntake redacts PII/secrets, skips bot echoes, and builds deterministic IDs', () => {
  const botSkip = mapLarkImEventToCommIntake({
    message_id: 'om_bot_1',
    chat_id: 'oc_group_1',
    sender_type: 'app',
    content: 'automated reply',
  });
  assert.equal(botSkip.skipped, true);
  assert.equal(botSkip.reason, 'bot_or_app_sender');

  const evt = {
    message_id: 'om_user_999',
    chat_id: 'oc_demo_chat_12345678',
    chat_type: 'group',
    sender_id: 'ou_sender_abc',
    sender_type: 'user',
    message_type: 'text',
    create_time: '1766246400000',
    content: '请联系 13812345678 或 alice@example.com，token sk-1234567890abcdef1234',
  };
  const m1 = mapLarkImEventToCommIntake(evt, { nowIso: '2026-12-20T16:00:00.000Z' });
  const m2 = mapLarkImEventToCommIntake(evt, { nowIso: '2026-12-20T16:00:00.000Z' });
  assert.equal(m1.skipped, false);
  assert.equal(m1.deliveryId, 'lark-im:om_user_999');
  assert.equal(m1.rowId, m2.rowId);
  assert.match(m1.rowId, /^comm-in-[a-f0-9]{64}$/);

  const row = m1.payload.rows[0];
  assert.equal(row.channel, 'feishu_im');
  assert.equal(row.triageState, 'ingested');
  assert.equal(row.dataScope, 'company_internal');
  assert.equal(row.sourceSystem, 'feishu_realtime_bridge');
  assert.doesNotMatch(row.topicSummary, /13812345678|alice@example\.com|sk-1234567890/);
  assert.match(row.topicSummary, /\[PHONE_REDACTED\]/);
  assert.match(row.topicSummary, /\[EMAIL_REDACTED\]/);
  assert.match(row.topicSummary, /\[SECRET_REDACTED\]/);
});

test('signFoundryWebhook and deliverToFoundryListener pass Foundry HMAC-SHA256 verification and idempotency', async () => {
  const seenDeliveries = new Map();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks);
      const ts = req.headers['x-foundry-timestamp'];
      const sig = req.headers['x-foundry-signature'];
      const deliveryId = req.headers['x-foundry-delivery-id'];
      assert.ok(ts && sig && deliveryId, 'Required Foundry webhook headers missing');
      const expected = 'sha256=' + createHmac('sha256', TEST_SECRET).update(String(ts), 'utf8').update('.').update(rawBody).digest('hex');
      assert.ok(timingSafeEqual(Buffer.from(String(sig)), Buffer.from(expected)), 'HMAC signature mismatch');
      const dup = seenDeliveries.has(deliveryId);
      seenDeliveries.set(deliveryId, rawBody.toString('utf8'));
      const out = JSON.stringify({ deliveryId, state: 'enqueued', duplicate: dup, offset: 1 });
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(out);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const listenerConfig = {
      listenerId: TEST_LISTENER_ID,
      endpoint: `http://127.0.0.1:${port}/ingest/listeners/${TEST_LISTENER_ID}`,
      secret: TEST_SECRET,
    };
    const mapped = mapLarkImEventToCommIntake({
      message_id: 'om_hmac_test_1',
      chat_id: 'oc_chat_1',
      chat_type: 'p2p',
      sender_id: 'ou_1',
      sender_type: 'user',
      content: 'Need enterprise Agent OS architecture quote',
      create_time: '1766246400000',
    });

    const first = await deliverToFoundryListener({ listenerConfig, deliveryId: mapped.deliveryId, payload: mapped.payload });
    assert.equal(first.status, 202);
    assert.equal(first.duplicate, false);

    const second = await deliverToFoundryListener({ listenerConfig, deliveryId: mapped.deliveryId, payload: mapped.payload });
    assert.equal(second.status, 202);
    assert.equal(second.duplicate, true);

    const dry = await deliverToFoundryListener({ listenerConfig, deliveryId: 'lark-im:dry', payload: mapped.payload, dryRun: true });
    assert.equal(dry.state, 'dry_run');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('runBridge honors lark-event ready marker, dedupes duplicate message_ids, and writes zero-PII status receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-rt-bridge-'));
  try {
    const statePath = join(dir, 'listener.json');
    const statusPath = join(dir, 'status.json');
    const posted = [];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        posted.push({ deliveryId: req.headers['x-foundry-delivery-id'], body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        res.writeHead(202, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ deliveryId: req.headers['x-foundry-delivery-id'], state: 'enqueued', duplicate: false }));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    writeFileSync(statePath, JSON.stringify({
      listenerId: TEST_LISTENER_ID,
      datasource: 'CommIntakeSource',
      stream: 'feishu-realtime',
      authKind: 'hmac_sha256',
      endpoint: `http://127.0.0.1:${port}/ingest/listeners/${TEST_LISTENER_ID}`,
      secret: TEST_SECRET,
    }));

    let capturedSpawnArgs = null;
    const fakeSpawn = (_bin, args) => {
      capturedSpawnArgs = args;
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.killed = false;
      child.kill = () => { child.killed = true; };
      setImmediate(() => {
        child.stderr.write('[event] ready event_key=im.message.receive_v1\n');
        child.stdout.write(JSON.stringify({ message_id: 'om_1', chat_id: 'oc_1', sender_type: 'user', sender_id: 'ou_1', content: 'Hello pilot', create_time: '1766246400000' }) + '\n');
        // Duplicate message_id should be deduped locally
        child.stdout.write(JSON.stringify({ message_id: 'om_1', chat_id: 'oc_1', sender_type: 'user', sender_id: 'ou_1', content: 'Hello pilot', create_time: '1766246400000' }) + '\n');
        // Bot echo should be skipped
        child.stdout.write(JSON.stringify({ message_id: 'om_2', chat_id: 'oc_1', sender_type: 'app', content: 'Bot reply' }) + '\n');
        child.stdout.end();
        child.stderr.end();
        setTimeout(() => child.emit('close', 0), 25);
      });
      return child;
    };

    try {
      const stats = await runBridge(
        {
          eventKey: 'im.message.receive_v1',
          asIdentity: 'bot',
          profile: 'mdn-perception-bot',
          larkCliBin: 'lark-cli',
          listenerStatePath: statePath,
          statusPath,
          dryRun: false,
        },
        { spawnImpl: fakeSpawn },
      );
      assert.deepEqual(capturedSpawnArgs.slice(0, 6), ['--profile', 'mdn-perception-bot', 'event', 'consume', 'im.message.receive_v1', '--as']);
      assert.equal(stats.profile, 'mdn-perception-bot');
      assert.equal(stats.exitCode, 0);
      assert.ok(stats.readyAt);
      assert.equal(stats.received, 3);
      assert.equal(stats.delivered, 1);
      assert.equal(stats.duplicates, 1);
      assert.equal(stats.skipped, 1);
      assert.equal(stats.errors, 0);
      assert.equal(posted.length, 1);
      assert.equal(posted[0].deliveryId, 'lark-im:om_1');

      const saved = JSON.parse(readFileSync(statusPath, 'utf8'));
      assert.equal(saved.delivered, 1);
      assert.doesNotMatch(JSON.stringify(saved), /Hello pilot/);
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('signFoundryWebhook rejects short secrets or missing deliveryId', () => {
  assert.throws(() => signFoundryWebhook({ secret: 'short', rawBody: '{}', deliveryId: 'id-1' }));
  assert.throws(() => signFoundryWebhook({ secret: TEST_SECRET, rawBody: '{}', deliveryId: '' }));
});

test('mapLarkImEventToCommIntake emits schema-valid CommunicationIntake rows (no invalid enums or empty optional fields)', async () => {
  const { ontology } = await import('../ontology.mjs');
  const intakeType = ontology.objectTypes.find(t => t.apiName === 'CommunicationIntake');
  const sharedByName = new Map(ontology.sharedProperties.map(s => [s.apiName, s]));
  const mapped = mapLarkImEventToCommIntake({
    message_id: 'om_schema_check_1',
    chat_id: 'oc_charles_dm',
    chat_type: 'p2p',
    sender_id: 'ou_charles',
    sender_type: 'user',
    message_type: 'text',
    create_time: '1766381400000',
    content: '发你一份 ManDoNothing产品介绍.pptx，顺便把创始人一页简历也发我',
  }, { nowIso: '2026-12-22T05:30:00.000Z' });
  const row = mapped.payload.rows[0];
  assert.equal(row.replyState, 'awaiting_reply');
  assert.equal(row.collateralIntent, 'pitch_deck');
  assert.equal('lastOutboundAt' in row, false);
  assert.equal('targetOpportunityRevision' in row, false);
  assert.equal('matchedOrganizationId' in row, false);
  assert.equal('matchedOpportunityId' in row, false);
  assert.equal('proposedNextAction' in row, false);

  for (const [field, value] of Object.entries(row)) {
    const prop = intakeType.properties[field];
    assert.ok(prop, `Unknown CommunicationIntake property emitted: ${field}`);
    const schema = prop.sharedProperty ? sharedByName.get(prop.sharedProperty)?.schema : prop.schema;
    if (!schema) continue;
    if (schema.enum) {
      assert.ok(schema.enum.includes(value), `${field}=${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
    }
    if (schema.type === 'string' && schema.minLength) {
      assert.ok(typeof value === 'string' && value.length >= schema.minLength, `${field} violates minLength`);
    }
    if (schema.format === 'date-time') {
      assert.ok(typeof value === 'string' && Number.isFinite(Date.parse(value)), `${field}=${value} invalid date-time`);
    }
    if (schema.type === 'integer') {
      assert.ok(Number.isInteger(value), `${field}=${value} is not integer`);
    }
  }
});

test('部署目录的飞书桥按批采身份拦截迟到首投与加盐重放，标记失效后不投递，错误回执不含原文', async t => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'rt-archive-'));
  const previous = process.env.MDN_COMPANY_HOME;
  process.env.MDN_COMPANY_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.MDN_COMPANY_HOME;
    else process.env.MDN_COMPANY_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const runtime = join(home, 'runtime');
  const sync = join(runtime, 'sync');
  const state = join(home, 'state');
  const archive = join(state, 'comm-intake-archive');
  for (const dir of [sync, archive]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of ['feishu-realtime-bridge', 'pii-sanitizer']) {
    copyFileSync(new URL(name + '.mjs', import.meta.url), join(runtime, name + '.mjs'));
  }
  for (const name of ['comm-archive-suppression', 'collect-comm-intake', 'pii-sanitizer', 'personal-intake-action',
    'unified-channel-bus', 'wechat-fts-fallback', 'organization-names', 'route-dual-intake', 'wechat-itinerary']) {
    copyFileSync(new URL(name + '.mjs', import.meta.url), join(sync, name + '.mjs'));
  }
  const { runBridge: run } = await import(join(runtime, 'feishu-realtime-bridge.mjs'));
  const marker = join(sync, 'comm-intake-archive.required.json');
  const files = buildSuppressionFiles([
    { id: 'old', channel: 'feishu_im', sourceId: makeSafeSourceId('feishu_im', 'oc_test', 'om_x') },
    { id: 'salted', channel: 'feishu_im', sourceId: 'feishu-im-87a747de2148-5617e67f56fb' },
  ]);
  writeFileSync(join(archive, 'ledger.json'), files.ledger, { mode: 0o600 });
  writeFileSync(join(state, 'comm-intake-archive.anchor.json'), files.anchor, { mode: 0o600 });
  writeFileSync(marker, files.marker, { mode: 0o600 });
  const listenerStatePath = join(state, 'listener.json');
  const statusPath = join(state, 'status.json');
  writeFileSync(listenerStatePath, JSON.stringify({ listenerId: TEST_LISTENER_ID, stream: 'test',
    authKind: 'hmac_sha256', endpoint: 'http://127.0.0.1:4780/ingest/listeners/' + TEST_LISTENER_ID, secret: TEST_SECRET }));
  const posted = [];
  const receipts = [];
  const spawnImpl = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() { this.killed = true; } });
    setImmediate(() => {
      child.stderr.write('[event] ready event_key=im.message.receive_v1\n');
      const send = message_id => child.stdout.write(JSON.stringify({ chat_id: 'oc_test', message_id,
        sender_type: 'user', content: 'private-contents' }) + '\n');
      send('om_x');
      send('om_test5');
      send('om_new');
      child.stderr.write('{"ok":false,"details":"private-contents"}\n');
      receipts.push(readFileSync(statusPath, 'utf8'));
      child.stdout.write('private-contents is not JSON\n');
      receipts.push(readFileSync(statusPath, 'utf8'));
      rmSync(marker);
      send('om_later');
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('close', 0));
    });
    return child;
  };
  const fetcher = async (_, { headers }) => {
    posted.push(headers['x-foundry-delivery-id']);
    return Response.json({ state: 'enqueued' });
  };
  const opts = { listenerStatePath, statusPath, eventKey: 'im.message.receive_v1' };
  process.env.MDN_COMPANY_HOME = join(home, 'other');
  await assert.rejects(run(opts, { spawnImpl: () => { throw new Error('should_not_start'); } }), /invalid_comm_archive/);
  delete process.env.MDN_COMPANY_HOME;
  const result = await run(opts, { spawnImpl, fetcher });
  assert.deepEqual(posted, ['lark-im:om_new']);
  assert.equal(result.delivered, 1);
  assert.equal(result.skipped, 2);
  assert.equal(result.errors, 3);
  assert.equal(result.lastError, 'invalid_comm_archive');
  assert.equal(result.exitCode, 1);
  assert.deepEqual(receipts.map(text => JSON.parse(text).lastError), ['lark_event_error', 'invalid_feishu_event']);
  assert.doesNotMatch(receipts.join(' '), /private-contents|om_x|om_new|oc_test|secret-material/);
  assert.doesNotMatch(readFileSync(statusPath, 'utf8'), /private-contents|om_x|om_later|om_new|oc_test|secret-material/);
  await assert.rejects(run(opts, { spawnImpl: () => { throw new Error('should_not_start'); } }), /invalid_comm_archive/);
});
