import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, verify, createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { collectVerifiedInput, withPinnedRelease } from './collector-receipt.mjs';
import { verifyAuxSnapshot, extractBoundFeishuCompletions } from './extract-aux-pipeline-inputs.mjs';
import { verifyCrmSnapshot } from './extract-pipeline-inputs.mjs';
import { verifySeoSnapshot } from './extract-seo-geo-inputs.mjs';

const gatewayUrl = 'http://mock.invalid';
const row = (type, id, props = {}) => ({ ref: { type, id }, properties: { id, ...props } });
const org = row('Organization', 'org-acc_1', { name: '客户甲' });
const page = row('WebPage', 'page-a', { url: 'https://mock.invalid/', path: '/', name: '首页' });
const temp = t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'receipt-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const mock = items => async () => Response.json({ items });

function fixture(t) {
  const home = temp(t);
  const receipt = join(home, 'pipeline-receipts');
  const signer = join(receipt, 'signer');
  const verified = join(receipt, 'verified');
  const inputs = join(home, 'pipeline-inputs');
  for (const dir of [receipt, signer, verified, inputs]) mkdirSync(dir, { mode: 0o700 });
  const inputPath = join(inputs, 'crm_organizations.csv');
  const binding = { pipeline: 'crm-organizations-pipeline', connection: 'crm-org-csv',
    pipelineId: randomUUID(), scheduleId: randomUUID(), connectionId: randomUUID(), definitionDigest: 'b'.repeat(64), inputPath };
  const manifest = { owner: 'org', actor: 'worker', ontology: 'MDNCompany', release: 'a'.repeat(64), bindings: [binding] };
  const save = () => writeFileSync(join(signer, 'bindings.json'), JSON.stringify(manifest), { mode: 0o600 });
  save();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const install = () => {
    writeFileSync(join(receipt, 'collector-public.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
    writeFileSync(join(signer, 'collector.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  };
  return { home, install, save, manifest, binding, publicKey, inputPath, receipt,
    path: join(verified, binding.scheduleId + '.json') };
}

test('完整 CRM 分页、原始字节和 Ed25519 标准化签名，预览无需私钥，失败保留旧凭证', async t => {
  const f = fixture(t);
  const collect = () => verifyCrmSnapshot('organizations', gatewayUrl, 'test', async (_, opts) => {
    const { cursor } = JSON.parse(opts.body).query;
    return Response.json(cursor ? { items: [org] } : {
      items: [row('Organization', 'org-acc_2', { name: '逗号,换行\n二' })], nextCursor: 'more' });
  });
  const { csv } = await collect();
  writeFileSync(f.inputPath, csv);
  const run = publish => collectVerifiedInput(f.home, 'organizations', collect, { publish });
  assert.equal((await run(false)).rows, 2);
  assert.equal(existsSync(f.path), false);
  f.install();
  await run(true);
  const raw = readFileSync(f.path, 'utf8');
  const { payload, signature } = JSON.parse(raw);
  assert.equal(payload.inputs[0].contentSha256, createHash('sha256').update(csv).digest('hex'));
  assert.equal(payload.inputs[0].rows, 2);
  assert.equal(payload.pipelineId, f.binding.pipelineId);
  const keys = [...Object.keys(payload), ...Object.keys(payload.inputs[0])].sort();
  assert.ok(verify(null, Buffer.from(JSON.stringify(payload, keys)), f.publicKey, Buffer.from(signature, 'base64')));
  if (process.env.FOUNDRY_VERIFIER_TEST_MODULE) {
    const { readInputVerification } = await import(process.env.FOUNDRY_VERIFIER_TEST_MODULE);
    process.env.FOUNDRY_PIPELINE_RECEIPT_DIR = join(f.receipt, 'verified');
    process.env.FOUNDRY_PIPELINE_RECEIPT_PUBLIC_KEY = f.publicKey.export({ type: 'spki', format: 'pem' });
    const read = () => readInputVerification(f.binding.scheduleId, randomUUID(), [randomUUID()]);
    assert.deepEqual((await read()).receipt.payload, payload);
    writeFileSync(f.path, raw.replace('MDNCompany', 'PersonalLife'));
    assert.equal(await read(), null);
    writeFileSync(f.path, raw);
  }
  writeFileSync(f.inputPath, csv.replaceAll('\n', '\r\n'));
  await assert.rejects(run(true), /不一致/);
  writeFileSync(f.inputPath, csv);
  const other = generateKeyPairSync('ed25519').publicKey;
  writeFileSync(join(f.receipt, 'collector-public.pem'), other.export({ type: 'spki', format: 'pem' }));
  await assert.rejects(run(true), /公钥/);
  assert.equal(readFileSync(f.path, 'utf8'), raw);
});

test('不信任空行、陈旧配置、链接、跨域或同名的多个绑定', async t => {
  const f = fixture(t);
  const snapshot = { csv: 'id\n', complete: true, rows: 0 };
  const run = () => collectVerifiedInput(f.home, 'organizations', async () => snapshot);
  writeFileSync(f.inputPath, snapshot.csv);
  await assert.rejects(run(), /证据/);
  snapshot.confirmedEmpty = true;
  f.manifest.ontology = 'PersonalLife'; f.save();
  await assert.rejects(run(), /域/);
  f.manifest.ontology = 'MDNCompany'; f.manifest.bindings.push({ ...f.binding }); f.save();
  await assert.rejects(run(), /重复/);
  f.manifest.bindings.pop(); f.save();
  await assert.rejects(collectVerifiedInput(f.home, 'organizations', async () => {
    f.manifest.release = 'c'.repeat(64); f.save(); return snapshot;
  }), /不一致/);
  const other = join(f.home, 'other');
  writeFileSync(other, snapshot.csv);
  rmSync(f.inputPath);
  symlinkSync(other, f.inputPath);
  await assert.rejects(run(), /目录或文件/);
  assert.equal(existsSync(f.path), false);
});

test('发布读回变化、CRM 缺页或身份冲突均拒绝', async () => {
  let calls = 0;
  await assert.rejects(withPinnedRelease(gatewayUrl, 'a', async () => ({}),
    async () => Response.json({ status: 'ok', ontologyRelease: ++calls === 1 ? 'a' : 'b' })), /版本/);
  assert.equal(calls, 2);
  await assert.rejects(verifyCrmSnapshot('organizations', gatewayUrl, 'test',
    async () => Response.json({ items: [org], hasMore: true })), /cursor/);
  await assert.rejects(verifyCrmSnapshot('organizations', gatewayUrl, 'test', mock([org, org])), /重复/);
  assert.equal((await verifyCrmSnapshot('persons', gatewayUrl, 'test', mock([row('Person', 'person-con_1')]))).rows, 1);
});

test('资产缺文件拒绝，内容变化反映在重新构建的摘要中', async t => {
  const salesDir = temp(t);
  const read = () => verifyAuxSnapshot('assets', { salesDir });
  await assert.rejects(read(), /缺失/);
  for (const path of ['pitch-deck-v12.html', 'pitch-deck-en.html', '00-pitch-deck-client.md',
    '01-capability-sheet.md', '02-proposal-deck-structure.md', '03-deliverables-matrix.md',
    '05-pilot-package-sheet.md', '06-commercial-faq.md', '07-six-systems-client-brief.md',
    '08-ai-native-rd-transformation.md']) writeFileSync(join(salesDir, path), 'A');
  const result = await read();
  assert.equal(result.rows, 10);
  writeFileSync(join(salesDir, 'pitch-deck-v12.html'), 'B');
  assert.notEqual((await read()).csv, result.csv);
});

test('待办必须逐个读回，拒绝重复绑定、详情失败及抽样', async () => {
  const guid = randomUUID();
  const task = row('WorkItem', 'wi-a', { sourceSystem: 'feishu_task', sourceId: guid, status: 'todo' });
  const opts = { mode: 'all_linked', verifySnapshot: true, dryRun: true, gatewayUrl: 'http://127.0.0.1:12345', fetchImpl: mock([task]),
    runCommand: async () => ({ ok: true, stdout: JSON.stringify({ ok: true, data: { task: { guid, completed_at: '0' } } }) }) };
  assert.equal((await extractBoundFeishuCompletions('test', opts)).confirmedEmpty, true);
  for (const overrides of [{ fetchImpl: mock([task, task]) }, { runCommand: async () => ({ ok: false }) },
    { mode: 'allowlist', workItems: ['wi-a'] }]) {
    await assert.rejects(extractBoundFeishuCompletions('test', { ...opts, ...overrides }));
  }
});

test('全量妙记和日程派生行需外部核实，拒绝分页缺失、部分历史和降级', async () => {
  const opts = { gatewayUrl, token: 'test', fetchImpl: mock([]),
    runCommand: async () => ({ ok: true, stdout: JSON.stringify({ data: { items: [], has_more: false } }) }) };
  const read = overrides => verifyAuxSnapshot('minutes', { ...opts, ...overrides });
  assert.equal((await read({})).confirmedEmpty, true);
  await assert.rejects(read({ runCommand: async () => ({ ok: true, stdout: '{"data":{"items":[],"has_more":true}}' }) }));
  await assert.rejects(read({ runCommand: async () => ({ ok: false }) }));
  const event = row('ScheduleEvent', 'sc-a', { name: '会议', matchedOrganizationId: 'org-acc_1', status: 'completed',
    eventKind: 'client_meeting', startAt: '2020-01-01T01:00:00Z', endAt: '2020-01-01T02:00:00Z', sourceVersion: 'v1' });
  const fetchImpl = async (_, opts) => Response.json({ items: ({ ScheduleEvent: [event], Organization: [org] })[JSON.parse(opts.body).query.type] ?? [] });
  assert.equal((await read({ fetchImpl })).rows, 1);
  await assert.rejects(read({ fetchImpl: async (_, opts) => Response.json({ items:
    JSON.parse(opts.body).query.type === 'Evidence' ? [row('Evidence', 'ev-min-1', { kind: 'meeting_minutes' })] : [] }) }), /历史/);
});

test('重抓登记页面和 sitemap，拒绝 HTTP 失败及分页不完整', async t => {
  const siteUrl = page.properties.url;
  const inputPath = join(temp(t), 'crawl.csv');
  const read = status => verifySeoSnapshot('crawl', { gatewayUrl, token: 'test', inputPath, siteUrl,
    fetcher: async url => url.startsWith(gatewayUrl) ? Response.json({ items: [page] }) :
      url.endsWith('.xml') ? new Response('<urlset><url><loc>' + siteUrl + '</loc></url></urlset>') :
        new Response('<html><title>首页</title></html>', { status }) });
  const first = await read(200);
  writeFileSync(inputPath, first.csv);
  assert.equal((await read(200)).csv, first.csv);
  await assert.rejects(read(503), /巡检/);
  await assert.rejects(verifySeoSnapshot('crawl', { gatewayUrl, token: 'test', siteUrl,
    fetcher: async () => Response.json({ items: [page], hasMore: true }) }), /cursor/);
});

test('空漏斗须确认 Bitable 完整分页，拒绝降级与关联读取失败', async () => {
  const f = { status: 'measured', transport: 'openapi', records: [], incompletePagination: false,
    stats: { pagesFetched: 1, recordsFetched: 0 } };
  const read = (patch, hypotheses = []) => verifySeoSnapshot('funnel', { siteUrl: page.properties.url, gatewayUrl,
    token: 'test', readInquiries: async () => ({ ...f, ...patch }), fetcher: async (url, opts) => {
      if (url.endsWith('follow_links')) return new Response('', { status: 500 });
      return Response.json({ items: ({ WebPage: [page], GrowthHypothesis: hypotheses })[JSON.parse(opts.body).query.type] ?? [] });
    } });
  assert.ok((await read({})).confirmedEmpty);
  await assert.rejects(read({ incompletePagination: true }), /询盘/);
  await assert.rejects(read({ status: 'skipped' }), /询盘/);
  await assert.rejects(read({}, [row('GrowthHypothesis', 'hyp-a')]), /targetPage/);
});
