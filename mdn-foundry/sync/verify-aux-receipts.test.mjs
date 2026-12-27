import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectVerifiedInput } from './collector-receipt.mjs';
import { verifyAuxSnapshot } from './extract-aux-pipeline-inputs.mjs';
import { verifyAuxReceipts } from './verify-aux-receipts.mjs';

const signatureBytes = payload => Buffer.from(JSON.stringify(payload, Object.keys({ ...payload, ...payload.inputs[0] }).sort()));

async function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'verify-aux-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const receipts = join(home, 'pipeline-receipts'), inputs = join(home, 'pipeline-inputs');
  const signer = join(receipts, 'signer'), verified = join(receipts, 'verified');
  const personal = join(home, 'personal');
  for (const dir of [receipts, signer, verified, inputs, personal]) mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(personal, 'tokens.json'), JSON.stringify({ tokens: { operator: { token: 'synthetic-read-only' } } }), { mode: 0o600 });
  const manifest = { ontology: 'MDNCompany', owner: 'test', actor: 'operator', release: 'a'.repeat(64), bindings: [] };
  const save = () => writeFileSync(join(signer, 'bindings.json'), JSON.stringify(manifest), { mode: 0o600 });
  const key = generateKeyPairSync('ed25519');
  const publicPath = join(receipts, 'collector-public.pem');
  const privatePath = join(signer, 'collector.pem');
  writeFileSync(publicPath, key.publicKey.export({ type: 'spki', format: 'pem' }));
  writeFileSync(privatePath, key.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const cli = join(home, 'lark');
  writeFileSync(cli, `#!/bin/bash
echo "$1" >> "$MDN_COMPANY_HOME/calls"
echo '{"ok":true,"identity":"user","data":{"items":[],"has_more":false}}'
`, { mode: 0o700 });
  const log = join(home, 'calls');
  writeFileSync(log, '');
  const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
  for (const [name, value] of Object.entries({ MDN_COMPANY_HOME: home, MDN_PERSONAL_HOME: personal,
    MDN_GATEWAY_URL: 'http://127.0.0.1:4780', MDN_PIPELINE_INPUT_DIR: inputs, PERSONAL_GATEWAY_URL: 'http://127.0.0.1:4781',
    MDN_LARK_CLI_PATH: cli, MDN_OPERATOR_TOKEN: 'synthetic-company' })) {
    const prior = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (prior === undefined) delete process.env[name];
      else process.env[name] = prior;
    });
  }
  const gateway = { release: manifest.release, reads: [], health: 0 };
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === 'http://127.0.0.1:4780/health?strict=1') {
      gateway.health++;
      gateway.onHealth?.();
      return Response.json({ status: 'ok', ontologyRelease: gateway.release });
    }
    const { type } = JSON.parse(opts.body).query;
    assert.equal(url, (type === 'Event' ? 'http://127.0.0.1:4781' : 'http://127.0.0.1:4780') + '/ontology/query');
    gateway.reads.push(type);
    if (gateway.fail === type) throw new Error('synthetic-sensitive-error');
    if (gateway.partial === type) return Response.json({ items: [], partial: true });
    return Response.json({ items: [] });
  });
  const files = {};
  for (const [source, base] of [['schedules', 'schedule-events'], ['minutes', 'meeting-minutes']]) {
    const inputPath = join(inputs, base.replace('-', '_') + '.csv');
    const binding = { pipeline: base + '-pipeline', connection: base + '-csv', inputPath,
      definitionDigest: 'd'.repeat(64), scheduleId: randomUUID(), pipelineId: randomUUID(), connectionId: randomUUID() };
    manifest.bindings.push(binding);
    const snapshot = await verifyAuxSnapshot(source, { homeDir: home, gatewayUrl: 'http://127.0.0.1:4780', token: 'fixture',
      fetchImpl: async () => Response.json({ items: [] }), personalDenyIds: new Set(),
      runCommand: async () => ({ ok: true, stdout: '{"ok":true,"data":{"items":[],"has_more":false}}' }) });
    writeFileSync(inputPath, snapshot.csv);
    files[source] = { binding, path: join(verified, binding.scheduleId + '.json'), snapshot };
  }
  save();
  const seed = async source => collectVerifiedInput(home, source, async () => files[source].snapshot, { publish: true });
  const patch = (source, edit) => {
    const { path } = files[source];
    const { payload } = JSON.parse(readFileSync(path));
    edit(payload, payload.inputs[0]);
    const signature = sign(null, signatureBytes(payload), key.privateKey).toString('base64');
    writeFileSync(path, JSON.stringify({ payload, signature }));
  };
  return { ...files, manifest, gateway, calls, seed, patch, save, privatePath, publicPath, signer, cli };
}

test('首次运行通过原入口分别核验，六小时内同版同输入凭原签名复用，不需要私钥', async t => {
  const f = await fixture(t);
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'published', minutes: 'published' });
  assert.deepEqual(f.calls(), ['calendar', 'calendar', 'calendar', 'calendar', 'minutes']);
  assert.equal(f.gateway.reads.filter(x => x === 'Event').length, 1);
  const old = readFileSync(f.schedules.path);
  rmSync(f.privatePath);
  f.gateway.reads.length = f.gateway.health = 0;
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'current', minutes: 'current' });
  assert.deepEqual(f.gateway.reads, []);
  assert.equal(f.gateway.health, 1);
  assert.equal(f.calls().length, 5);
  assert.deepEqual(readFileSync(f.schedules.path), old);
});

test('签名、业务身份、时间、完整性和行数任一不符均须重新核验，不重复核验另一源', async t => {
  const f = await fixture(t);
  await f.seed('schedules');
  await f.seed('minutes');
  const edits = [
    (p, i) => { i.collectedAt = new Date(Date.now() - 6 * 3600_000).toISOString(); },
    (p, i) => { i.collectedAt = new Date(Date.now() + 60_000).toISOString(); },
    (p, i) => { i.collectedAt = 'invalid'; }, (p, i) => { i.rows = 1; }, (p, i) => { i.complete = false; },
    (p, i) => { i.connectionId = randomUUID(); }, (p, i) => { i.extra = true; },
    p => { p.inputs.push(p.inputs[0]); }, p => { p.owner = 'other'; }, p => { p.actor = 'other'; },
    p => { p.ontology = 'PersonalLife'; }, p => { p.release = 'b'.repeat(64); },
    p => { p.scheduleId = randomUUID(); }, p => { p.pipelineId = randomUUID(); }, p => { p.definitionDigest = 'c'.repeat(64); },
  ];
  for (const edit of edits) {
    f.patch('minutes', edit);
    assert.deepEqual(await verifyAuxReceipts(), { schedules: 'current', minutes: 'published' });
  }
  const old = JSON.parse(readFileSync(f.minutes.path));
  old.signature = Buffer.alloc(64).toString('base64');
  writeFileSync(f.minutes.path, JSON.stringify(old));
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'current', minutes: 'published' });
  assert.deepEqual(f.calls(), Array(edits.length + 1).fill('minutes'));
});

test('输入变化、跨发布、隔离表不可用及完整回读失败保留原凭证，仍处理另一源且输出脱敏', async t => {
  const f = await fixture(t);
  await f.seed('schedules');
  const prior = readFileSync(f.schedules.path);
  writeFileSync(f.schedules.binding.inputPath, 'id,name\nchanged,item\n');
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'SNAPSHOT_MISMATCH', minutes: 'published' });
  assert.deepEqual(readFileSync(f.schedules.path), prior);
  f.gateway.fail = 'Event';
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'SCHEDULE_DENY_LIST_FAILED', minutes: 'current' });
  assert.deepEqual(readFileSync(f.schedules.path), prior);
  f.gateway.release = 'b'.repeat(64);
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'RELEASE_MISMATCH', minutes: 'RELEASE_MISMATCH' });
  f.manifest.release = f.gateway.release;
  f.save();
  f.gateway.fail = 'Evidence';
  writeFileSync(f.schedules.binding.inputPath, f.schedules.snapshot.csv);
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'published', minutes: 'COLLECTION_UNVERIFIED' });
  assert.equal(JSON.parse(readFileSync(f.schedules.path)).payload.release, f.gateway.release);
});

test('绑定冲突、错误路径和不安全文件不得获得复用或发布', async t => {
  const f = await fixture(t);
  await f.seed('schedules');
  await f.seed('minutes');
  const prior = readFileSync(f.schedules.path);
  const assertBlocked = async () => {
    const result = await verifyAuxReceipts();
    assert.ok(!['current', 'published'].includes(result.schedules));
    assert.deepEqual(readFileSync(f.schedules.path), prior);
    assert.deepEqual(f.calls(), []);
  };
  const old = f.schedules.binding.inputPath;
  f.schedules.binding.inputPath = old + '.wrong';
  f.save();
  await assertBlocked();
  f.schedules.binding.inputPath = old;
  f.manifest.bindings.push({ ...f.schedules.binding });
  f.save();
  await assertBlocked();
  f.manifest.bindings.pop();
  f.save();
  chmodSync(f.signer, 0o755);
  await assertBlocked();
  chmodSync(f.signer, 0o700);
  linkSync(f.schedules.path, old + '.alias');
  await assertBlocked();
  rmSync(old + '.alias');
  rmSync(old);
  symlinkSync(f.minutes.binding.inputPath, old);
  await assertBlocked();
});

test('复用按 CSV 逻辑记录计数，包含引号与换行的数据仍须正确验签', async t => {
  const f = await fixture(t);
  await f.seed('minutes');
  const csv = 'id,name\n1,"a""b\nc"\n';
  Object.assign(f.schedules.snapshot, { csv, rows: 1 });
  writeFileSync(f.schedules.binding.inputPath, csv);
  await f.seed('schedules');
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'current', minutes: 'current' });
  f.patch('schedules', (_, i) => { i.contentSha256 = createHash('sha256').update('other').digest('hex'); });
  assert.equal((await verifyAuxReceipts()).schedules, 'SNAPSHOT_MISMATCH');
});

test('严格健康读回期间发生替换时重新完整核验，拒绝使用旧版本判断', async t => {
  const f = await fixture(t);
  await f.seed('schedules');
  await f.seed('minutes');
  const previous = readFileSync(f.schedules.path);
  f.gateway.onHealth = () => {
    delete f.gateway.onHealth;
    writeFileSync(f.schedules.binding.inputPath, 'id,name\n1,changed\n');
  };
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'SNAPSHOT_MISMATCH', minutes: 'current' });
  assert.deepEqual(readFileSync(f.schedules.path), previous);
  assert.deepEqual(f.calls(), ['calendar', 'calendar', 'calendar', 'calendar']);
});

test('部分网关响应、妙记身份错误和日程总数不符均不得覆盖旧回执，另一源继续核验', async t => {
  const f = await fixture(t);
  for (const source of ['minutes', 'schedules']) {
    await f.seed(source);
    f.patch(source, (_, i) => { i.collectedAt = '2020-01-01T00:00:00.000Z'; });
  }
  const original = readFileSync(f.minutes.path);
  f.gateway.partial = 'Evidence';
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'published', minutes: 'COLLECTION_UNVERIFIED' });
  assert.deepEqual(readFileSync(f.minutes.path), original);
  delete f.gateway.partial;
  writeFileSync(f.cli, `#!/bin/bash
if [[ "$1" == minutes ]]; then
  echo '{"ok":true,"identity":"tenant","data":{"items":[],"has_more":false}}'
else
  echo '{"ok":true,"identity":"user","data":{"items":[],"total":1}}'
fi
`);
  f.patch('schedules', (_, i) => { i.collectedAt = '2020-01-01T00:00:00.000Z'; });
  const previous = readFileSync(f.schedules.path);
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'SCHEDULE_PAGINATION_INCOMPLETE', minutes: 'MINUTES_LIST_FAILED' });
  assert.deepEqual(readFileSync(f.minutes.path), original);
  assert.deepEqual(readFileSync(f.schedules.path), previous);
});

test('日程分段中改为私人时即使整窗 CSV 完全吻合也保留原回执', async t => {
  const f = await fixture(t);
  const event = { calendarId: 'cal', eventId: 'event', title: '项目会', startTime: '2030-01-02T02:00:00Z', endTime: '2030-01-02T03:00:00Z' };
  const page = item => JSON.stringify({ ok: true, identity: 'user', data: { items: [item] } });
  f.schedules.snapshot = await verifyAuxSnapshot('schedules', { gatewayUrl: process.env.MDN_GATEWAY_URL, token: 'fixture',
    personalDenyIds: new Set(), runCommand: async () => ({ ok: true, stdout: page(event) }) });
  writeFileSync(f.schedules.binding.inputPath, f.schedules.snapshot.csv);
  await f.seed('minutes');
  await f.seed('schedules');
  f.patch('schedules', (_, i) => { i.collectedAt = '2020-01-01T00:00:00.000Z'; });
  const previous = readFileSync(f.schedules.path);
  writeFileSync(f.cli, `#!/bin/bash
if (( $9 - $7 > 8 * 86400 )); then echo '${page(event)}'
else echo '${page({ ...event, title: '私人' })}'; fi
`);
  assert.deepEqual(await verifyAuxReceipts(), { schedules: 'SCHEDULE_CONFLICT', minutes: 'current' });
  assert.deepEqual(readFileSync(f.schedules.path), previous);
});
