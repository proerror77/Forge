import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildSuppressionFiles } from './comm-archive-suppression.mjs';

const row = { id: 'comm-in-old', channel: 'gmail', sourceId: 'archived-source' };
const live = (props = {}) => {
  const properties = { ...row, triageState: 'archived_noise', ...props };
  return { ref: { type: 'CommunicationIntake', id: properties.id }, properties };
};
const read = path => readFileSync(path, 'utf8');
const put = (path, value) => writeFileSync(path, value, { mode: 0o600 });
const hash = value => createHash('sha256').update(value).digest('hex');

// 标记必须与实际运行代码同目录。在临时副本内验证，不给生产入口新增路径开关。
async function sandbox(t) {
  const homeDir = mkdtempSync(join(realpathSync(tmpdir()), 'comm-guard-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const code = join(homeDir, 'sync');
  const state = join(homeDir, 'state');
  const dir = join(state, 'comm-intake-archive');
  const ledger = join(dir, 'ledger.json');
  const anchor = join(state, 'comm-intake-archive.anchor.json');
  const marker = join(code, 'comm-intake-archive.required.json');
  const libDir = join(homeDir, 'lib');
  mkdirSync(code, { mode: 0o700 });
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(libDir, { mode: 0o700 });
  for (const name of ['comm-archive-suppression', 'collect-comm-intake', 'extract-pipeline-inputs']) {
    copyFileSync(new URL(name + '.mjs', import.meta.url), join(code, name + '.mjs'));
  }
  for (const name of ['pii-sanitizer', 'personal-intake-action', 'unified-channel-bus',
    'wechat-fts-fallback', 'organization-names', 'foundry-pipeline-trigger', 'collector-receipt']) {
    symlinkSync(new URL(name + '.mjs', import.meta.url), join(code, name + '.mjs'));
  }
  symlinkSync(new URL('../deploy/lib/atomic-store.mjs', import.meta.url), join(libDir, 'atomic-store.mjs'));
  const load = name => import(pathToFileURL(join(code, name + '.mjs')));
  const { loadArchiveSuppression } = await load('comm-archive-suppression');
  const { collectAndIngest } = await load('collect-comm-intake');
  const { extractPipelineInputs } = await load('extract-pipeline-inputs');
  function install(rows = [row]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const files = buildSuppressionFiles(rows);
    for (const [path, content] of [[ledger, files.ledger], [anchor, files.anchor], [marker, files.marker]]) put(path, content);
  }
  const outputDir = join(homeDir, 'out');
  const extract = (items, opts = {}) => extractPipelineInputs({
    homeDir, outputDir, token: 'synthetic', overridesPath: null, triggerPipelines: false, crmOnly: true,
    fetcher: async (_url, { body }) => Response.json({ items: JSON.parse(body).query.type === 'CommunicationIntake' ? items : [] }),
    ...opts,
  });
  return { homeDir, code, state, dir, ledger, anchor, marker, outputDir, install, extract,
    guard: () => loadArchiveSuppression(homeDir), collectAndIngest };
}

test('归档清单只记录稳定摘要，固定排序、域和计数，拒绝重复及不完整来源', async t => {
  const other = { ...row, id: 'another', channel: 'wechat' };
  const files = buildSuppressionFiles([row, other]);
  assert.deepEqual(files, buildSuppressionFiles([other, row]));
  assert.ok(!JSON.stringify(files).includes(row.sourceId));
  assert.ok(!JSON.stringify(files).includes(row.id));
  assert.deepEqual(JSON.parse(files.anchor), { version: 1, domain: 'MDNCompany', count: 2, sha256: hash(files.ledger) });
  assert.equal(JSON.parse(files.marker).anchorSha256, hash(files.anchor));
  for (const invalid of [[], [row, { ...row, id: 'another' }], [row, { ...row, sourceId: 'other' }],
    [{ ...row, sourceId: ' ' }], [{ ...row, channel: '' }]]) assert.throws(() => buildSuppressionFiles(invalid));
  const s = await sandbox(t);
  s.install([row, other]);
  const guard = s.guard();
  assert.ok(guard.source('gmail', row.sourceId));
  assert.ok(guard.source('wechat', row.sourceId));
  assert.ok(!guard.source('feishu_im', row.sourceId));
});

test('新安装不改变导出，已配置时任一文件、目录、摘要或权限异常都拒绝写入', async t => {
  const s = await sandbox(t);
  const empty = s.guard();
  assert.equal((await s.extract([live()])).files.comm_intake.rows, 1);
  s.install();
  assert.throws(empty.assertCurrent, /invalid_comm_archive/);
  for (const path of [s.ledger, s.anchor, s.marker, s.dir, s.state]) {
    renameSync(path, path + '.away');
    await assert.rejects(s.extract([], { forceTrigger: true, dryRun: true }), /invalid_comm_archive/);
    symlinkSync(path + '.away', path);
    assert.throws(s.guard, /invalid_comm_archive/);
    rmSync(path);
    renameSync(path + '.away', path);
  }
  for (const path of [s.ledger, s.anchor, s.marker]) {
    const valid = read(path);
    put(path, valid + ' ');
    assert.throws(s.guard, /invalid_comm_archive/);
    put(path, valid);
    linkSync(path, path + '.duplicate');
    assert.throws(s.guard, /invalid_comm_archive/);
    rmSync(path + '.duplicate');
    chmodSync(path, 0o644);
    assert.throws(s.guard, /invalid_comm_archive/);
    chmodSync(path, 0o600);
  }
  for (const path of [s.dir, s.code, s.state, s.homeDir]) {
    chmodSync(path, 0o750);
    assert.throws(s.guard, /invalid_comm_archive/);
    chmodSync(path, 0o700);
  }
  const original = read(s.marker);
  s.install([{ ...row, sourceId: 'different' }]);
  put(s.marker, original);
  assert.throws(s.guard, /invalid_comm_archive/);
  assert.match(read(join(s.outputDir, 'comm_intake.csv')), /archived-source/);
});

test('即使重算摘要，也拒绝跨域、夹带正文、重复来源或错误计数的归档', async t => {
  const s = await sandbox(t);
  s.install();
  const original = JSON.parse(read(s.ledger));
  for (const doc of [
    { ...original, domain: 'PersonalLife' },
    { ...original, entries: [{ ...original.entries[0], text: 'private' }] },
    { ...original, entries: [...original.entries, { ...original.entries[0], idHash: 'f'.repeat(64) }] },
    original,
  ]) {
    const ledger = JSON.stringify(doc) + '\n';
    const anchor = JSON.stringify({ version: 1, domain: 'MDNCompany',
      count: doc === original ? 0 : doc.entries.length, sha256: hash(ledger) }) + '\n';
    put(s.ledger, ledger);
    put(s.anchor, anchor);
    put(s.marker, JSON.stringify({ version: 1, domain: 'MDNCompany', anchorSha256: hash(anchor) }) + '\n');
    assert.throws(s.guard, { message: 'invalid_comm_archive' });
  }
});

test('现存归档与跨项目重放均不写回，保留其他通道、未列入清单的归档、业务状态和部分采集证据', async t => {
  const s = await sandbox(t);
  s.install();
  const keep = [live({ id: 'decision', sourceId: 'keep-archive' }),
    live({ id: 'linked', sourceId: 'keep-business', triageState: 'qualified', matchedOrganizationId: 'org-live' })];
  const input = { channel: row.channel, sourceId: row.sourceId, projectKey: 'changed' };
  const capture = { status: 'partial_error', channelErrors: { wechat: 'source_error' }, collectedCountsByChannel: { gmail: 2 },
    plannedPayloads: [{ input }, { input: { ...input, channel: 'feishu_mail' } }, { input: { ...input, sourceId: 'new-mail' } }] };
  const before = JSON.stringify({ keep, capture });
  for (const items of [[live(), ...keep], keep]) {
    const report = await s.extract(items, { crmOnly: false, channels: ['gmail'], collectAndIngestFn: async () => capture });
    assert.equal(report.files.comm_intake.rows, 4);
    assert.equal(report.files.comm_intake.newlyExtracted, 2);
    assert.deepEqual(report.channelCapture.channelErrors, capture.channelErrors);
    assert.equal(report.channelCapture.status, 'partial_error');
    const csv = read(report.files.comm_intake.path);
    assert.equal(csv.split(row.sourceId).length, 2);
    assert.doesNotMatch(csv, /comm-in-old/);
    assert.match(csv, /decision,.*archived_noise/);
    assert.match(csv, /linked,.*qualified.*org-live/);
    assert.match(csv, /feishu_mail,.*archived-source/);
    assert.match(csv, /new-mail/);
  }
  assert.equal(JSON.stringify({ keep, capture }), before);
  const crm = await s.extract([live(), ...keep], { dryRun: true, forceTrigger: true });
  assert.equal(crm.files.comm_intake.rows, 2);
  assert.equal((await s.extract([live(), ...keep])).csvChanges.comm_intake.changed, false);
});

test('关联业务、恢复状态、投影 ID 或原始来源变化均须核对，不覆盖旧文件', async t => {
  const s = await sandbox(t);
  s.install();
  for (const props of [{ id: 'other' }, { id: '' }, { channel: 'feishu_mail' }, { sourceId: 'other' },
    { triageState: 'ingested' }, { matchedOrganizationId: 'org' }, { matchedOpportunityId: 'opp' },
    { actionableSales: true }, { resultObjectType: 'WorkItem' }, { resultObjectId: 'decision' }]) {
    await assert.rejects(s.extract([live(props)], { dryRun: true, forceTrigger: true }), /comm_archive_reconciliation_required/);
  }
  await assert.rejects(s.extract([{ ...live(), ref: { id: 'other' } }]), /comm_archive_reconciliation_required/);
  const input = { channel: 'gmail', sourceId: 'other', projectKey: 'changed' };
  s.install([{ ...row, id: 'comm-in-' + hash(JSON.stringify(Object.values(input))) }]);
  await assert.rejects(s.extract([], { crmOnly: false, collectAndIngestFn: async () => ({ plannedPayloads: [{ input }] }) }),
    /comm_archive_reconciliation_required/);
  assert.ok(!existsSync(join(s.outputDir, 'crm_organizations.csv')));
});

test('采集期间清单变更和不完整查询不会发布任何 CSV 或触发流水线', async t => {
  const s = await sandbox(t);
  s.install();
  await assert.rejects(s.extract([], { crmOnly: false, collectAndIngestFn: async ({ homeDir }) => {
    assert.equal(homeDir, s.homeDir);
    s.install([{ ...row, id: 'new' }]);
    return {};
  } }), /invalid_comm_archive/);
  await assert.rejects(s.extract([], { fetcher: async () => Response.json({ items: [], truncated: true }) }), /incomplete|truncated/);
  assert.ok(!existsSync(join(s.outputDir, 'crm_persons.csv')));
});

test('直接采集与 apply 保留原始输入和通道错误，不将归档重放计为写入或推进其检查点', async t => {
  const s = await sandbox(t);
  const fixtureData = { channelErrors: { wechat: 'read_error' }, channels: { gmail: ['old', 'new'].map(id => ({
    id, peerName: 'Synthetic', direction: 'outbound', text: '好的，收到', occurredAt: '2026-12-01T00:00:00Z',
  })) } };
  const actions = [];
  let items = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/health')) return Response.json({ status: 'ok' });
    const body = JSON.parse(init.body);
    if (body.query) return Response.json({ items: body.query.type === 'CommunicationIntake' ? items : [] });
    if (body.action) actions.push(body);
    return Response.json({});
  });
  const before = JSON.stringify(fixtureData);
  const opts = { homeDir: s.homeDir, token: 'synthetic', fixtureData, channels: ['gmail', 'wechat'], overridesPath: null,
    knownContactsPath: null, classifier: 'rules', includeNoise: true };
  const baseline = await s.collectAndIngest(opts);
  assert.equal(baseline.plannedCount, 2);
  const [old, fresh] = baseline.plannedPayloads.map(item => item.input);
  s.install([{ ...row, sourceId: old.sourceId }]);
  const dry = await s.collectAndIngest(opts);
  assert.deepEqual(dry.collectedCountsByChannel, baseline.collectedCountsByChannel);
  assert.deepEqual(dry.channelErrors, baseline.channelErrors);
  assert.equal(dry.status, 'partial_error');
  assert.deepEqual(dry.plannedPayloads.map(item => item.input.sourceId), [fresh.sourceId]);
  items = [live({ sourceId: old.sourceId })];
  const checkpointPath = join(s.homeDir, 'checkpoint.json');
  for (const visible of [true, false]) {
    if (!visible) items = [];
    actions.length = 0;
    const report = await s.collectAndIngest({ ...opts, mode: 'apply', token: 'synthetic', checkpointPath });
    assert.deepEqual(actions.filter(a => a.action === 'IngestCommunicationIntake').map(a => a.input.sourceId), [fresh.sourceId]);
    assert.ok(actions.some(a => a.action === 'UpsertOutreachThread'));
    assert.ok(actions.every(a => a.input.peerFingerprint !== old.peerFingerprint));
    assert.equal(report.executedWrites, 1);
    assert.equal(report.skippedCheckpoint, 0);
    const saved = JSON.parse(read(checkpointPath));
    assert.deepEqual(Object.values(saved.channels.gmail.fingerprints).map(fp => fp.sourceId), [fresh.sourceId]);
    rmSync(checkpointPath);
  }
  items = [live({ sourceId: old.sourceId, triageState: 'qualified' })];
  await assert.rejects(s.collectAndIngest({ ...opts, token: 'synthetic' }), /comm_archive_reconciliation_required/);
  assert.equal(JSON.stringify(fixtureData), before);
});

test('强制重跑未变化的快照时若标记已丢失，不发出后续构建请求', async t => {
  const s = await sandbox(t);
  s.install();
  await s.extract([]);
  const calls = [];
  await assert.rejects(s.extract([], { triggerPipelines: true, forceTrigger: true, fetcher: async url => {
    if (url.endsWith('/ontology/query')) return Response.json({ items: [] });
    calls.push(url.split('/').pop());
    rmSync(s.marker);
    return Response.json({ items: [{ name: 'comm-intake-pipeline', version: '1.0.0', id: 'comm',
      definition: { inputs: [{ alias: 'input', connectionName: 'comm' }] } }] });
  } }), /invalid_comm_archive/);
  assert.deepEqual(calls, ['list_pipelines']);
});

test('与直接入口共用公司目录；中途丢失归档时不继续写入外联或检查点', async t => {
  const s = await sandbox(t);
  const previous = process.env.MDN_COMPANY_HOME;
  process.env.MDN_COMPANY_HOME = s.homeDir;
  t.after(() => {
    if (previous === undefined) delete process.env.MDN_COMPANY_HOME;
    else process.env.MDN_COMPANY_HOME = previous;
  });
  s.install();
  const actions = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/health')) return Response.json({ status: 'ok' });
    const body = JSON.parse(init.body);
    if (body.query) return Response.json({ items: [] });
    if (body.action) {
      actions.push(body.action);
      rmSync(s.ledger);
    }
    return Response.json({});
  });
  const checkpointPath = join(s.homeDir, 'checkpoint.json');
  const fixtureData = { channels: { gmail: ['one', 'two'].map(id => ({
    id, peerName: 'Synthetic', direction: 'outbound', text: '报价已发出', occurredAt: '2026-12-01T00:00:00Z',
  })) } };
  await assert.rejects(s.collectAndIngest({ mode: 'apply', token: 'synthetic', checkpointPath, fixtureData,
    channels: ['gmail'], overridesPath: null, knownContactsPath: null, classifier: 'rules', includeNoise: true,
  }), /invalid_comm_archive/);
  assert.deepEqual(actions, ['IngestCommunicationIntake']);
  assert.ok(!existsSync(checkpointPath));
});

test('微信归档仅影响公司写入计划，保留原始快照、路由结果和部分覆盖证据', async t => {
  const s = await sandbox(t);
  const timestamp = 1790000000;
  const cache = join(s.homeDir, 'cache.json');
  t.mock.method(globalThis, 'fetch', async url => url.endsWith('/health')
    ? Response.json({ status: 'ok' }) : Response.json({ items: [] }));
  const options = {
    homeDir: s.homeDir, mode: 'dry-run', classifier: 'rules', token: 'synthetic', channels: ['wechat'],
    includeNoise: true, now: new Date(timestamp * 1000), overridesPath: null, knownContactsPath: null,
    busLockPath: join(s.homeDir, 'lock'), unifiedCachePath: cache,
    wechatCollectorOptions: {
      execJson: async (_, args) => args.includes('sessions')
        ? { sessions: [{ chat_type: 'private', username: 'wxid_example', timestamp, chat: '示例' }],
            meta: { unknown_shards: ['message/message_1.db'] } }
        : { messages: [{ id: 'm1', timestamp, content: '好的，收到' }] },
      ftsFallback: { querySessionBatch: async () => [{ ok: true, used: true, messages: [] }] },
    },
  };
  const first = await s.collectAndIngest(options);
  const before = JSON.parse(read(cache));
  assert.equal(first.plannedCount, 1);
  assert.equal(first.status, 'partial_coverage');
  s.install([{ ...row, channel: 'wechat', sourceId: first.plannedPayloads[0].input.sourceId }]);
  const next = await s.collectAndIngest(options);
  const after = JSON.parse(read(cache));
  assert.equal(next.plannedCount, 0);
  assert.equal(next.status, first.status);
  assert.deepEqual(next.channelMeta, first.channelMeta);
  assert.deepEqual(after.channels, before.channels);
  assert.deepEqual(after.companyRoutedRawKeys, before.companyRoutedRawKeys);
  assert.deepEqual(after.channelStatus, before.channelStatus);
  assert.equal(after.channels.wechat[0].messages.length, 1);
  options.wechatCollectorOptions.execJson = async (_, args) => args.includes('sessions')
    ? { sessions: [{ chat_type: 'private', username: 'wxid_example', timestamp, chat: '示例' }] }
    : { messages: [{ id: 'm1', timestamp, content: '请发合同报价' }] };
  await assert.rejects(s.collectAndIngest(options), /comm_archive_reconciliation_required/);
  assert.match(read(cache), /请发合同报价/);
});

test('重放出现新业务归属或销售跟进信号时停止导出', async t => {
  const s = await sandbox(t);
  s.install();
  for (const signal of [{ matchedOrganization: { id: 'org' } }, { matchedOpportunity: { id: 'opp' } },
    { actionableSales: true }, { matchedOrganizationId: 'org' }, { matchedOpportunityId: 'opp' }]) {
    const input = { channel: row.channel, sourceId: row.sourceId, projectKey: 'new-project', ...signal };
    await assert.rejects(s.extract([], { crmOnly: false, collectAndIngestFn: async () => ({ plannedPayloads: [{ input }] }) }),
      /comm_archive_reconciliation_required/);
  }
  assert.ok(!existsSync(join(s.outputDir, 'comm_intake.csv')));
});

test('同一飞书消息跨项目重新加盐，已预过滤、命中旧检查点或匹配新组织均不能绕过归档', async t => {
  const s = await sandbox(t);
  const occurredAt = '2026-12-01T06:00:00.000Z';
  const conv = { channel: 'feishu_im', rawKey: 'fs:oc_test', chatId: 'oc_test', peerName: 'Example', occurredAt,
    messages: [{ id: 'om_test5', direction: 'inbound', text: '报价需求', occurredAt }] };
  const fixtureData = { conversations: [conv] };
  const org = { ref: { type: 'Organization', id: 'org-test' }, properties: { name: 'Example', orgRole: 'client' } };
  let organizations = [];
  const actions = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.endsWith('/health')) return Response.json({ status: 'ok' });
    if (url.endsWith('/sql/query')) return Response.json({ rows: [], rowCount: 0, truncated: false });
    const body = JSON.parse(init.body);
    if (body.query) return Response.json({ items: body.query.type === 'Organization' ? organizations : [] });
    if (body.action) actions.push(body.action);
    return Response.json({});
  });
  const opts = { homeDir: s.homeDir, fixtureData, channels: ['feishu_im'], token: 'synthetic', overridesPath: null,
    knownContactsPath: null, classifier: 'rules' };
  const [original] = (await s.collectAndIngest(opts)).plannedPayloads;
  assert.match(original.input.sourceId, /5617e67f56fb$/);
  organizations = [org];
  const [changed] = (await s.collectAndIngest(opts)).plannedPayloads;
  assert.match(changed.input.sourceId, /6ae2ccf221ae$/);
  const checkpointPath = join(s.homeDir, 'checkpoint.json');
  const apply = () => s.collectAndIngest({ ...opts, mode: 'apply', checkpointPath });
  for (const { input } of [original, changed]) {
    s.install([{ ...row, channel: input.channel, sourceId: input.sourceId }]);
    await assert.rejects(apply(), /comm_archive_reconciliation_required/);
  }
  s.install([{ ...row, channel: 'feishu_im', sourceId: original.input.sourceId }]);
  organizations = [];
  conv.messages[0].text = '好的，收到';
  assert.equal((await apply()).executedWrites, 0);
  assert.deepEqual(JSON.parse(read(checkpointPath)).channels.feishu_im.fingerprints, {});
  const previous = { channels: { feishu_im: { fingerprints: {
    [original.input.peerFingerprint]: { sourceId: changed.input.sourceId },
  } } } };
  put(checkpointPath, JSON.stringify(previous));
  organizations = [org];
  await assert.rejects(apply(), /comm_archive_reconciliation_required/);
  assert.equal(read(checkpointPath), JSON.stringify(previous));
  assert.deepEqual(actions, []);
});

test('同一联系人同一摘要的两条消息只排除清单中的原始线程', async t => {
  const s = await sandbox(t);
  const fixtureData = { conversations: ['thread-a', 'thread-b'].map(rawSourceRef => ({
    channel: 'gmail', rawKey: 'gmail:shared', rawSourceRef, peerName: 'Example', text: '收到',
    messageId: 'same-id', occurredAt: '2026-12-01T00:00:00.000Z',
  })) };
  t.mock.method(globalThis, 'fetch', async url => url.endsWith('/health')
    ? Response.json({ status: 'ok' }) : Response.json({ items: [] }));
  const opts = { homeDir: s.homeDir, token: 'synthetic', fixtureData, channels: ['gmail'],
    includeNoise: true, classifier: 'rules', knownContactsPath: null, overridesPath: null };
  const both = (await s.collectAndIngest(opts)).plannedPayloads;
  assert.equal(both.length, 2);
  for (const archived of both) {
    s.install([{ ...row, sourceId: archived.input.sourceId }]);
    assert.deepEqual((await s.collectAndIngest(opts)).plannedPayloads, both.filter(item => item !== archived));
  }
});

for (const archivedFirst of [true, false]) {
  for (const hasPrevious of [true, false]) {
    test('同一联系人与摘要仅推进有效线程，归档线程' + (archivedFirst ? '在前' : '在后')
      + (hasPrevious ? '，保留旧归档检查点' : '，无旧检查点'), async t => {
      const s = await sandbox(t);
      const [old, fresh] = ['old-thread', 'live-thread'].map(rawSourceRef => ({
        channel: 'gmail', rawKey: 'gmail:shared', rawSourceRef, peerName: 'Example', text: '收到',
        messageId: 'same-id', occurredAt: '2026-12-01T00:00:00.000Z',
      }));
      const writes = [];
      t.mock.method(globalThis, 'fetch', async (url, init) => {
        if (url.endsWith('/health')) return Response.json({ status: 'ok' });
        const body = JSON.parse(init.body);
        if (body.action) writes.push([body.action, body.input.sourceId]);
        return Response.json({ items: [] });
      });
      const checkpointPath = join(s.homeDir, 'checkpoint.json');
      const run = (conversations, mode = 'dry-run') => s.collectAndIngest({
        mode, checkpointPath, fixtureData: { conversations }, homeDir: s.homeDir, token: 'synthetic',
        channels: ['gmail'], includeNoise: true, classifier: 'rules', knownContactsPath: null, overridesPath: null,
      });
      const { input: archived } = (await run([old])).plannedPayloads[0];
      const { input: valid } = (await run([fresh])).plannedPayloads[0];
      assert.equal(archived.peerFingerprint, valid.peerFingerprint);
      assert.notEqual(archived.sourceId, valid.sourceId);
      const watermark = () => JSON.parse(read(checkpointPath)).channels.gmail.fingerprints[valid.peerFingerprint];
      // 先用原采集流程写入真实摘要；未启用归档时保留既有按摘要去重的行为。
      await run([old], 'apply');
      const previous = watermark();
      assert.equal(previous.sourceId, archived.sourceId);
      assert.equal((await run([fresh])).plannedCount, 0);
      if (!hasPrevious) rmSync(checkpointPath);
      s.install([{ ...row, sourceId: archived.sourceId }]);
      writes.length = 0;
      const conversations = archivedFirst ? [old, fresh] : [fresh, old];
      assert.deepEqual((await run(conversations)).plannedPayloads.map(p => p.input.sourceId), [valid.sourceId]);
      const first = await run(conversations, 'apply');
      assert.equal(first.executedWrites, 1);
      assert.deepEqual(writes, [['IngestCommunicationIntake', valid.sourceId]]);
      const saved = watermark();
      assert.equal(saved?.sourceId, valid.sourceId);
      assert.equal(saved.digest, previous.digest);
      const repeated = await run([...conversations].reverse(), 'apply');
      assert.equal(repeated.executedWrites, 0);
      assert.equal(repeated.skippedCheckpoint, 1);
      assert.equal(writes.length, 1);
      assert.deepEqual(watermark(), saved);
    });
  }
}
