import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, verify, createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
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

test('待办实际连接名通过正式入口，旧名称不能签名', async t => {
  const { verifyCompanyInput } = await import('./verify-company-input.mjs');
  const f = fixture(t);
  Object.assign(f.binding, { pipeline: 'feishu-bound-task-completion-pipeline',
    connection: 'feishu-bound-task-signals-csv', inputPath: join(f.home, 'pipeline-inputs', 'feishu_task_completion_signals.csv') });
  f.save();
  f.install();
  writeFileSync(f.binding.inputPath, 'id,name,taskGuid,workItemId,eventDigest\n');
  const env = { MDN_COMPANY_HOME: f.home, MDN_OPERATOR_TOKEN: 'fixture', MDN_FEISHU_TASK_PILOT_WORK_ITEMS: 'all_linked' };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = value;
  }
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.endsWith('health?strict=1')) return Response.json({ status: 'ok', ontologyRelease: f.manifest.release });
    calls.push(JSON.parse(opts.body).query.type);
    return Response.json({ items: [] });
  });
  await verifyCompanyInput(['tasks', '--publish']);
  assert.deepEqual(calls, ['WorkItem']);
  assert.equal(JSON.parse(readFileSync(f.path)).payload.inputs[0].connectionId, f.binding.connectionId);
  f.binding.connection = 'feishu-task-signals-csv';
  f.save();
  await assert.rejects(verifyCompanyInput(['tasks']), /绑定不符/);
});

test('漏斗凭证在历史去重前拒绝缺失、重复和归属冲突，不输出敏感错误', async () => {
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  const opportunity = id => row('Opportunity', id);
  const read = (fields, opportunities = [opportunity('opp-a'), opportunity('opp-b')], evidence = []) =>
    verifySeoSnapshot('funnel', { siteUrl: page.properties.url, gatewayUrl, token: 'test',
      readInquiries: async () => ({ status: 'measured', transport: 'openapi', incompletePagination: false,
        records: fields.map((fields, i) => ({ record_id: 'rec' + i, fields })),
        stats: { pagesFetched: 1, recordsFetched: fields.length } }),
      fetcher: async (_, opts) => Response.json({ items: ({
        WebPage: [page], Opportunity: opportunities, Evidence: evidence,
      })[JSON.parse(opts.body).query.type] ?? [] }),
    });
  const inquiry = { inquiryId: 'inq_1', opportunity: 'opp-a' };
  assert.equal((await read([inquiry])).rows, 1);
  await assert.rejects(read([{ utmMedium: 'example' }]), err => companyFailureCode(err) === 'FUNNEL_INQUIRY_ID_INVALID');
  await assert.rejects(read([inquiry, inquiry]), /身份重复/);
  await assert.rejects(read([{ ...inquiry, opportunity: ['opp-a', 'opp-b'] }]), /归属冲突/);
  await assert.rejects(read([{ ...inquiry, opportunity: 'opp-unknown' }]), /归属冲突/);
  await assert.rejects(read([inquiry], undefined, [row('Evidence', 'ev-funnel-1',
    { sourceId: 'inq_1', sourceSystem: 'website_inquiry', matchedOpportunityId: 'opp-b' })]), /归属冲突/);
  await assert.rejects(read([inquiry], [row('Opportunity', 'opp-a', { sourceId: 'inq_1' }),
    row('Opportunity', 'opp-b', { sourceId: 'inq_1' })]), /身份重复/);
  assert.equal(companyFailureCode(new Error('sensitive detail')), 'COLLECTION_UNVERIFIED');
  assert.equal(companyFailureCode(new Error('妙记采集不完整')), 'MINUTES_INCOMPLETE');
  assert.equal(companyFailureCode(new Error('站点巡检不完整')), 'CRAWL_INCOMPLETE');
});

test('账单区间锚点必须来自同域同绑定的已验签空表，拒绝伪造时间', async t => {
  const f = fixture(t);
  f.manifest.ontology = 'PersonalLife';
  Object.assign(f.binding, { pipeline: 'personal-subs-billing-evidence-pipeline',
    connection: 'personal-subs-billing-evidence-csv', inputPath: join(f.home, 'pipeline-inputs', 'subs_billing_evidence.csv') });
  f.save();
  f.install();
  const csv = 'id,dedupeKey,updatedAt,row_json\n';
  writeFileSync(f.binding.inputPath, csv);
  const seen = [];
  const read = publish => collectVerifiedInput(f.home, 'billing', async ({ priorBilling }) => {
    seen.push(priorBilling);
    return { complete: true, confirmedEmpty: true, rows: 0, csv };
  }, { publish });
  const first = await read(true);
  await new Promise(resolve => setTimeout(resolve, 5));
  await read(false);
  assert.deepEqual(seen, [null, first.collectedAt]);
  const raw = JSON.parse(readFileSync(f.path));
  raw.payload.inputs[0].collectedAt = '2025-01-01T00:00:00.000Z';
  writeFileSync(f.path, JSON.stringify(raw));
  await assert.rejects(read(true), /锚点无效/);
  assert.equal(seen.length, 2);
});

test('妙记 1.0.96 全量查询固定 UTC 上界并跨页复用，不添加开始时间', async () => {
  const now = new Date('2026-12-20T06:05:04.003Z');
  const pages = [];
  const runCommand = async (_, args) => {
    if (args[1] === '+detail') {
      const token = args[args.indexOf('--minute-tokens') + 1];
      return { ok: true, stdout: JSON.stringify({ data: { minute_token: token, summary: 'fixture', todos: [] } }) };
    }
    pages.push(args);
    const next = args.includes('--page-token');
    return { ok: true, stdout: JSON.stringify({ data: {
      items: [{ minute_token: next ? 'b' : 'a', create_time: '1760000000', title: 'fixture', status: 0 }],
      has_more: !next, page_token: next ? '' : 'second',
    } }) };
  };
  await verifyAuxSnapshot('minutes', { now, gatewayUrl, token: 'fixture', fetchImpl: mock([]), runCommand });
  assert.equal(pages.length, 2);
  for (const args of pages) {
    assert.equal(args.includes('--start'), false);
    assert.equal(args[args.indexOf('--end') + 1], now.toISOString());
  }
  assert.equal(pages[1][pages[1].indexOf('--page-token') + 1], 'second');
});

test('HTTP 404 保留真实状态和单独诊断，哪怕旧快照也是 404 仍然拒签', async t => {
  const { crawlSiteInventory, formatCsv, SITE_CRAWL_HEADERS } = await import('./extract-seo-geo-inputs.mjs');
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  const siteUrl = page.properties.url;
  const fetcher = async url => url.startsWith(gatewayUrl) ? Response.json({ items: [page] }) :
    url.endsWith('.xml') ? new Response('<urlset><url><loc>' + siteUrl + '</loc></url></urlset>') :
      new Response('missing', { status: 404 });
  const result = await crawlSiteInventory({ existingWebPages: [page], siteUrl, fetcher, verifySnapshot: true, registeredOnly: true });
  assert.equal(result.rows[0].httpStatus, 404);
  assert.equal(result.stats.errorCount, 0);
  assert.equal(result.stats.http200Count, 0);
  const inputPath = join(temp(t), 'crawl.csv');
  const csv = formatCsv(SITE_CRAWL_HEADERS, result.rows);
  writeFileSync(inputPath, csv);
  await assert.rejects(verifySeoSnapshot('crawl', { inputPath, siteUrl, fetcher, gatewayUrl, token: 'fixture' }),
    err => companyFailureCode(err) === 'CRAWL_HTTP_404');
  assert.equal(readFileSync(inputPath, 'utf8'), csv);
});

test('妙记 1.0.96 精确串行核对 search、get 和 detail，展示时间不参与推断', async () => {
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  const title = '合成科技客户会议';
  const fetchImpl = async (_, opts) => Response.json({ items: JSON.parse(opts.body).query.type === 'Organization'
    ? [row('Organization', 'org-acc_sample', { name: '合成科技' })] : [] });
  const calls = [];
  const read = (meta = {}, detail = {}) => verifyAuxSnapshot('minutes', {
    gatewayUrl, token: 'test', fetchImpl, now: new Date('2026-12-01T01:02:03Z'),
    runCommand: async (_, args) => {
      calls.push(args[1]);
      let data;
      if (args[1] === '+search') data = { has_more: false, items: [
        { token: 'fixture', display_info: { title: 'display', date: '昨天' }, meta_data: {} },
      ] };
      else if (args[1] === 'minutes') {
        assert.equal(args[2], 'get');
        assert.equal(args[args.indexOf('--minute-token') + 1], 'fixture');
        data = { minute: { token: 'fixture', status: 0, title, create_time: '1760000000000', url: 'fixture', ...meta } };
      } else {
        assert.equal(args[args.indexOf('--minute-tokens') + 1], 'fixture');
        data = { minutes: [{ minute_token: 'fixture', title, note_id: 'note-fixture',
          artifacts: { summary: '合成科技议程', todos: [{ content: '例行检查' }] }, ...detail }] };
      }
      return { ok: true, stdout: JSON.stringify({ ok: true, data }) };
    },
  });
  const result = await read();
  assert.deepEqual(calls, ['+search', 'minutes', '+detail']);
  assert.equal(result.rows, 1);
  assert.ok(result.csv.includes(new Date(1760000000000).toISOString()));
  assert.match(result.csv, /例行检查/);
  assert.equal((await read({ status: 1 }, { artifacts: { summary: '合成科技议程', todos: [] } })).rows, 1);
  await assert.rejects(read({ status: 1 }, { minute_token: 'other' }), /详情核对失败/);
  await assert.rejects(read({ status: 1 }, { artifacts: { summary: 'missing todos' } }), /详情核对失败/);
  for (const meta of [{ status: 2 }, { status: undefined }, { status: null }, { token: 'wrong' }, { create_time: '昨天' }, { create_time: '1760000000' }])
    await assert.rejects(read(meta), err => companyFailureCode(err) === 'MINUTES_METADATA_FAILED');
  for (const detail of [{ minute_token: 'wrong' }, { title: 'other' }, { artifacts: {} }])
    await assert.rejects(read({}, detail), err => companyFailureCode(err) === 'MINUTES_DETAIL_FAILED');
});

test('已有标题和时间的妙记也须核实状态、非空摘要和待办列表', async () => {
  const read = (status, detail) => verifyAuxSnapshot('minutes', {
    gatewayUrl, token: 'fixture', fetchImpl: mock([]), runCommand: async (_, args) => {
      const item = { minute_token: 'legacy', title: '无关联示例', create_time: '1760000000', status };
      const data = args[1] === '+search' ? { items: [item], has_more: false }
        : { items: [{ minute_token: 'legacy', summary: '完整摘要', todos: [], ...detail }] };
      return { ok: true, stdout: JSON.stringify({ data }) };
    },
  });
  await assert.rejects(read(2, { summary: '', todos: undefined }), /元数据核对失败/);
  await assert.rejects(read(2, {}), /元数据核对失败/);
  await assert.rejects(read(undefined, {}), /元数据核对失败/);
  for (const detail of [{ summary: ' ' }, { todos: undefined }, { summary: {} }, { status: 2 }, { status: 1 }])
    await assert.rejects(read(0, detail), /详情核对失败/);
  const valid = await read(1, {});
  assert.equal(valid.coverage.unmatchedOrganization, 1);
});

test('全量妙记只返回无敏感信息的分类计数，组织或商机歧义独立阻断', async () => {
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  const read = titles => verifyAuxSnapshot('minutes', {
    gatewayUrl, token: 'test', fetchImpl: async (_, opts) => {
      const { type, from } = JSON.parse(opts.body).query;
      const organizations = [row('Organization', 'org-private-a', { name: '甲方演示' }),
        row('Organization', 'org-private-b', { name: '乙方演示' })];
      const items = type === 'Organization' ? (from ? [organizations[0]] : organizations) :
        type === 'Opportunity' ? [row(type, 'opp-private-a'), row(type, 'opp-private-b')] : [];
      return Response.json({ items });
    },
    runCommand: async (_, args) => {
      const data = args[1] === '+search' ? { items: titles.map((title, i) => ({
        minute_token: 'token-private-' + i, title, create_time: '1760000000', status: 0,
      })), has_more: false } : { items: [{ minute_token: args[args.indexOf('--minute-tokens') + 1],
        summary: 'private-summary', todos: [] }] };
      return { ok: true, stdout: JSON.stringify({ data }) };
    },
  });
  await assert.rejects(read(['甲方演示 乙方演示', '未知', '甲方演示', '乙方演示']), err => {
    assert.equal(companyFailureCode(err), 'MINUTES_IDENTITY_AMBIGUOUS');
    assert.deepEqual(err.minutesCounts, { total: 4, matched: 1, unmatchedOrganization: 1,
      ambiguousOrganization: 1, ambiguousOpportunity: 1, emptyArtifacts: 0, otherIssue: 0 });
    assert.doesNotMatch(JSON.stringify(err), /private|演示|未知/);
    return true;
  });
  await assert.rejects(read(['甲方演示']), err => err.minutesCounts.ambiguousOpportunity === 1);
});

test('妙记上游确认空产物走全量无 PII 隔离计数，空白或有待办无摘要仍拒签，显式隔离不拿标题充数', async () => {
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  const fetchImpl = async (_, opts) => Response.json({
    items: JSON.parse(opts.body).query.type === 'Organization' ? [row('Organization', 'org-acc_1', { name: '客户甲' })] : [],
  });
  const makeRunner = detailByToken => async (_, args) => {
    if (args[1] === '+search') {
      return {
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          data: {
            has_more: false,
            items: Object.keys(detailByToken).map(tok => ({
              minute_token: tok, title: tok === 'tok-ok' ? '客户甲复盘会' : '客户甲短录音', create_time: '1760000000000', status: 1,
            })),
          },
        }),
      };
    }
    const tok = args[args.indexOf('--minute-tokens') + 1];
    return {
      ok: true,
      stdout: JSON.stringify({ ok: true, data: { minutes: [{ minute_token: tok, status: 1, ...detailByToken[tok] }] } }),
    };
  };
  // 默认模式：空产物完成全量扫描并返回 MINUTES_EMPTY_ARTIFACTS，不含标题/token 明文
  await assert.rejects(
    verifyAuxSnapshot('minutes', {
      gatewayUrl, token: 'test', fetchImpl, now: new Date('2026-12-22T01:00:00Z'),
      runCommand: makeRunner({
        'tok-empty': { title: '客户甲短录音', artifacts: { summary: '', todos: [] } },
        'tok-ok': { title: '客户甲复盘会', artifacts: { summary: '客户甲达成下周交付', todos: [] } },
      }),
    }),
    err => {
      assert.equal(companyFailureCode(err), 'MINUTES_EMPTY_ARTIFACTS');
      assert.deepEqual(err.minutesCounts, {
        total: 2, matched: 1, unmatchedOrganization: 0,
        ambiguousOrganization: 0, ambiguousOpportunity: 0, emptyArtifacts: 1, otherIssue: 0,
      });
      assert.equal(err.emptyArtifactQuarantine.length, 1);
      assert.equal(err.emptyArtifactQuarantine[0].reason, 'empty_upstream_artifacts');
      assert.doesNotMatch(JSON.stringify(err), /tok-empty|短录音|客户甲/);
      return true;
    },
  );
  // 显式允许空产物隔离：只输出有真实摘要的条目，绝不为短录音捏造 Evidence 或用标题替代摘要
  const quarantined = await verifyAuxSnapshot('minutes', {
    gatewayUrl, token: 'test', fetchImpl, now: new Date('2026-12-22T01:00:00Z'),
    allowEmptyArtifactQuarantine: true,
    runCommand: makeRunner({
      'tok-empty': { title: '客户甲短录音', artifacts: { summary: '', todos: [] } },
      'tok-ok': { title: '客户甲复盘会', artifacts: { summary: '客户甲达成下周交付', todos: [] } },
    }),
  });
  assert.equal(quarantined.rows, 1);
  assert.equal(quarantined.coverage.emptyArtifacts, 1);
  assert.equal(quarantined.quarantinedEmptyArtifacts.length, 1);
  assert.doesNotMatch(quarantined.csv, /短录音/);
  // 有待办或章节但摘要为空，或仅空格摘要：仍必须报 MINUTES_DETAIL_FAILED
  for (const broken of [
    { title: '客户甲短录音', artifacts: { summary: '', todos: [{ content: '仍有待办' }] } },
    { title: '客户甲短录音', artifacts: { summary: '', todos: [], chapters: [{ title: '章节一' }] } },
    { title: '客户甲短录音', artifacts: { summary: '   ', todos: [] } },
  ]) {
    await assert.rejects(
      verifyAuxSnapshot('minutes', {
        gatewayUrl, token: 'test', fetchImpl, now: new Date('2026-12-22T01:00:00Z'),
        allowEmptyArtifactQuarantine: true,
        runCommand: makeRunner({ 'tok-broken': broken }),
      }),
      err => companyFailureCode(err) === 'MINUTES_DETAIL_FAILED',
    );
  }
});

test('ASCII 组织别名遵循词边界（CryptoCurrency 不误命中 TOC）且支持 0600 裁决清单', async () => {
  const { matchScheduleRelationships } = await import('./schedule-identity.mjs');
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  const orgs = [
    row('Organization', 'org-toc', { name: 'TOC（潜在客户）', aliases: ['TOC'], orgRole: 'prospect' }),
    row('Organization', 'org-sa', { name: '南非车机 TPS 平台', aliases: ['Lucy'], orgRole: 'prospect' }),
    row('Organization', 'org-partner-a', { name: '美团', orgRole: 'partner' }),
    row('Organization', 'org-partner-b', { name: 'Uber', orgRole: 'partner' }),
  ];
  // CryptoCurrency 不可误命中 TOC，而独立词 ToC 应正常命中
  assert.equal(matchScheduleRelationships('研究南非 CryptoCurrency 支付方案', orgs, new Map(), { historical: true }).organizationId, undefined);
  assert.equal(matchScheduleRelationships('老板倾向做 ToC 项目报价', orgs, new Map(), { historical: true }).organizationId, 'org-toc');

  const tmpHome = mkdtempSync(join(realpathSync(tmpdir()), 'mdn-min-adj-'));
  mkdirSync(join(tmpHome, 'state'), { recursive: true, mode: 0o700 });
  const adjPath = join(tmpHome, 'state', 'minutes-adjudications.json');
  const fetchImpl = async (_, opts) => {
    const { type } = JSON.parse(opts.body).query;
    return Response.json({ items: type === 'Organization' ? orgs : [] });
  };
  const runCommand = async (_, args) => {
    if (args[1] === '+search') {
      return {
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          data: {
            has_more: false,
            items: [
              { minute_token: 'tok-multi', title: '新能源业务讨论', create_time: '1761717486416', status: 0 },
              { minute_token: 'tok-skip', title: '生态杂谈', create_time: '1761717586416', status: 0 },
              { minute_token: 'tok-blank', title: '新录音', create_time: '1761717686416', status: 0 },
            ],
          },
        }),
      };
    }
    const tok = args[args.indexOf('--minute-tokens') + 1];
    const details = {
      'tok-multi': { title: '新能源业务讨论', artifacts: { summary: '对接美团与 Uber 并推进南非项目及 CryptoCurrency', todos: [] } },
      'tok-skip': { title: '生态杂谈', artifacts: { summary: '提到美团和 Uber 的行业动态', todos: [] } },
      'tok-blank': { title: '新录音', artifacts: { summary: '', todos: [] } },
    };
    return { ok: true, stdout: JSON.stringify({ ok: true, data: { minutes: [{ minute_token: tok, status: 0, ...details[tok] }] } }) };
  };
  // 权限过宽（0644）必须拒签
  writeFileSync(adjPath, JSON.stringify({
    version: 1, allowEmptyArtifactQuarantine: true,
    adjudications: { 'tok-multi': { decision: 'assign_organization', organizationId: 'org-sa', reason: '人工核实归属南非项目' } },
  }), { mode: 0o644 });
  await assert.rejects(
    verifyAuxSnapshot('minutes', { homeDir: tmpHome, gatewayUrl, token: 'test', fetchImpl, runCommand, now: new Date('2026-12-22T01:00:00Z') }),
    err => companyFailureCode(err) === 'MINUTES_ADJUDICATION_INVALID',
  );
  // 正确 0600 裁决清单（1 指定归属 + 1 排除 + 允许空产物隔离）应完整通过
  chmodSync(adjPath, 0o600);
  writeFileSync(adjPath, JSON.stringify({
    version: 1,
    allowEmptyArtifactQuarantine: true,
    adjudications: {
      'tok-multi': { decision: 'assign_organization', organizationId: 'org-sa', reason: '人工核实归属南非项目' },
      'tok-skip': { decision: 'exclude_non_single_org', reason: '跨生态讨论，非单一客户会议' },
    },
  }), { mode: 0o600 });
  const ok = await verifyAuxSnapshot('minutes', { homeDir: tmpHome, gatewayUrl, token: 'test', fetchImpl, runCommand, now: new Date('2026-12-22T01:00:00Z') });
  assert.equal(ok.complete, true);
  assert.equal(ok.rows, 1);
  assert.match(ok.csv, /org-sa/);
  assert.equal(ok.coverage.emptyArtifacts, 1);
  assert.equal(ok.coverage.adjudicatedExcluded, 1);
  // 裁决指向不存在的组织必须拒签
  writeFileSync(adjPath, JSON.stringify({
    version: 1, allowEmptyArtifactQuarantine: true,
    adjudications: { 'tok-multi': { decision: 'assign_organization', organizationId: 'org-unknown', reason: 'bad' } },
  }), { mode: 0o600 });
  await assert.rejects(
    verifyAuxSnapshot('minutes', { homeDir: tmpHome, gatewayUrl, token: 'test', fetchImpl, runCommand, now: new Date('2026-12-22T01:00:00Z') }),
    err => companyFailureCode(err) === 'MINUTES_ADJUDICATION_ORG_INVALID',
  );
  rmSync(tmpHome, { recursive: true, force: true });
});

test('日程核验要求完整分页、个人隔离与窗内历史一致，拒绝缺页、CLI 失败及个人事件泄露', async () => {
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  const now = new Date('2026-12-22T02:00:00.000Z');
  const fetchImpl = async (_, opts) => Response.json({
    items: JSON.parse(opts.body).query.type === 'Organization' ? [org] : [],
  });
  const baseEvent = (id, summary, startSec, endSec, extra = {}) => ({
    event_id: id,
    organizer_calendar_id: 'feishu.cn_primary_fixture',
    summary,
    description: '',
    status: 'confirmed',
    start_time: { timestamp: String(startSec) },
    end_time: { timestamp: String(endSec) },
    ...extra,
  });
  const t0 = Math.floor(Date.parse('2026-12-22T03:00:00Z') / 1000);
  const allItems = [
    baseEvent('ev-biz-1', '客户甲方案评审', t0, t0 + 3600),
    baseEvent('ev-personal-re', '下午去健身房', t0 + 1800, t0 + 3600),
    baseEvent('ev-personal-deny', '普通标题但命中个人隔离表', t0 + 3600, t0 + 7200),
    baseEvent('ev-cancelled', '取消的同步会', t0 + 7200, t0 + 9000, { status: 'cancelled' }),
  ];
  const paginatedRunner = async (_, args) => {
    assert.equal(args[1], 'events');
    assert.equal(args[2], 'instance_view');
    const s = Number(args[args.indexOf('--start-time') + 1]);
    const e = Number(args[args.indexOf('--end-time') + 1]);
    const inRange = allItems.filter(it => Number(it.end_time.timestamp) >= s && Number(it.start_time.timestamp) <= e);
    const isFull = (e - s) > 8 * 86400;
    if (isFull) {
      const isPage2 = args.includes('--params');
      return {
        ok: true,
        stdout: JSON.stringify({
          ok: true,
          code: 0,
          data: isPage2
            ? { has_more: false, items: inRange.slice(2) }
            : { has_more: true, page_token: 'p2', items: inRange.slice(0, 2) },
        }),
      };
    }
    return { ok: true, stdout: JSON.stringify({ ok: true, code: 0, data: { items: inRange } }) };
  };
  const okRes = await verifyAuxSnapshot('schedules', {
    gatewayUrl, token: 'test', now, fetchImpl,
    personalDenyIds: new Set(['ev-personal-deny']),
    runCommand: paginatedRunner,
  });
  assert.equal(okRes.complete, true);
  assert.equal(okRes.rows, 1);
  assert.deepEqual(okRes.coverage, {
    totalObserved: 4,
    excludedPersonal: 2,
    excludedCancelled: 1,
    companyIncluded: 1,
    historicalPreserved: 0,
    identityIssues: 0,
  });
  assert.match(okRes.csv, /客户甲方案评审/);
  assert.doesNotMatch(okRes.csv, /健身|个人隔离表|取消/);

  // 拒绝分页不完整（has_more=true 但无 page_token）
  await assert.rejects(
    verifyAuxSnapshot('schedules', {
      gatewayUrl, token: 'test', now, fetchImpl, personalDenyIds: new Set(),
      runCommand: async () => ({ ok: true, stdout: JSON.stringify({ ok: true, code: 0, data: { has_more: true, items: [] } }) }),
    }),
    err => companyFailureCode(err) === 'SCHEDULE_PAGINATION_INCOMPLETE',
  );
  // 拒绝 CLI 失败
  await assert.rejects(
    verifyAuxSnapshot('schedules', {
      gatewayUrl, token: 'test', now, fetchImpl, personalDenyIds: new Set(),
      runCommand: async () => ({ ok: false, stderr: 'network timeout' }),
    }),
    err => companyFailureCode(err) === 'SCHEDULE_LIST_FAILED',
  );
  // 拒绝已入库的个人事件泄露
  await assert.rejects(
    verifyAuxSnapshot('schedules', {
      gatewayUrl, token: 'test', now, personalDenyIds: new Set(),
      fetchImpl: async (_, opts) => Response.json({
        items: JSON.parse(opts.body).query.type === 'ScheduleEvent'
          ? [row('ScheduleEvent', 'sc-leak', { name: '周末健身', startAt: '2026-12-22T03:00:00Z', endAt: '2026-12-22T04:00:00Z', sourceVersion: 'v1' })]
          : [],
      }),
      runCommand: async () => ({ ok: true, stdout: JSON.stringify({ ok: true, code: 0, data: { has_more: false, items: [] } }) }),
    }),
    err => companyFailureCode(err) === 'SCHEDULE_CONFLICT',
  );
  // 拒绝窗内现役 feishu_calendar 日程在上游无端消失
  await assert.rejects(
    verifyAuxSnapshot('schedules', {
      gatewayUrl, token: 'test', now, personalDenyIds: new Set(),
      fetchImpl: async (_, opts) => Response.json({
        items: JSON.parse(opts.body).query.type === 'ScheduleEvent'
          ? [row('ScheduleEvent', 'sc-vanished', {
              name: '客户甲周会', startAt: '2026-12-22T03:00:00Z', endAt: '2026-12-22T04:00:00Z',
              sourceSystem: 'feishu_calendar', externalCalendarEventId: 'ev-missing', sourceVersion: 'v1', status: 'synced',
            })]
          : [],
      }),
      runCommand: async () => ({ ok: true, stdout: JSON.stringify({ ok: true, code: 0, data: { has_more: false, items: [] } }) }),
    }),
    err => companyFailureCode(err) === 'SCHEDULE_HISTORY_UNVERIFIED',
  );
});

test('站点巡检显式启用 allowVerifiedHttp404 仅放行直连 404，拒绝重定向或 503', async t => {
  const siteUrl = page.properties.url;
  const inputPath = join(temp(t), 'crawl.csv');
  const makeFetcher = (status, redirected = false) => async url =>
    url.startsWith(gatewayUrl)
      ? Response.json({ items: [page] })
      : url.endsWith('.xml')
        ? new Response('<urlset><url><loc>' + siteUrl + '</loc></url></urlset>')
        : { status, ok: status === 200, url, redirected, text: async () => (status === 200 ? '<html><title>首页</title></html>' : 'missing') };
  const allowed = await verifySeoSnapshot('crawl', {
    inputPath, siteUrl, gatewayUrl, token: 'fixture',
    fetcher: makeFetcher(404, false), allowVerifiedHttp404: true,
  });
  assert.equal(allowed.rows, 1);
  assert.deepEqual(allowed.coverage, { http200: 0, verifiedHttp404: 1 });
  await assert.rejects(verifySeoSnapshot('crawl', {
    inputPath, siteUrl, gatewayUrl, token: 'fixture',
    fetcher: makeFetcher(404, true), allowVerifiedHttp404: true,
  }), /站点巡检不完整/);
});

test('妙记内容核实一致后保留本体 Action 维护的 meetingFollowThroughStatus，内容变更或非法状态仍拒绝', async () => {
  const token = 'minute-ft-1';
  const evId = 'ev-min-' + createHash('sha256').update(token).digest('hex').slice(0, 20);
  const title = '合成科技方案对齐';
  const summary = '合成科技确认下周演示';
  const notes = `[会议总结] ${summary}`;
  const sourceVersion = 'min:' + createHash('sha256').update(notes).digest('hex').slice(0, 12);
  const makeRead = (existingEvidence, upstreamSummary = summary) => verifyAuxSnapshot('minutes', {
    gatewayUrl, token: 'test', now: new Date('2026-12-01T01:02:03Z'),
    fetchImpl: async (_, opts) => {
      const { type } = JSON.parse(opts.body).query;
      if (type === 'Organization') return Response.json({ items: [row('Organization', 'org-acc_sample', { name: '合成科技' })] });
      if (type === 'Evidence') return Response.json({ items: existingEvidence ? [existingEvidence] : [] });
      return Response.json({ items: [] });
    },
    runCommand: async (_, args) => {
      let data;
      if (args[1] === '+search') data = { has_more: false, items: [{ token, display_info: { title }, meta_data: {} }] };
      else if (args[1] === 'minutes') data = { minute: { token, status: 0, title, create_time: '1760000000000', url: 'fixture' } };
      else data = { minutes: [{ minute_token: token, title, artifacts: { summary: upstreamSummary, todos: [] } }] };
      return { ok: true, stdout: JSON.stringify({ ok: true, data }) };
    },
  });
  const baseEv = status => row('Evidence', evId, {
    kind: 'meeting_minutes', sourceSystem: 'feishu_minutes', sourceId: token, sourceVersion,
    meetingFollowThroughStatus: status, matchedOrganizationId: 'org-acc_sample',
  });
  const proposed = await makeRead(baseEv('proposed'));
  assert.equal(proposed.rows, 1);
  assert.match(proposed.csv, /,meeting_minutes,proposed,feishu-minute:/);
  const completed = await makeRead(baseEv('completed'));
  assert.match(completed.csv, /,meeting_minutes,completed,feishu-minute:/);
  await assert.rejects(makeRead(baseEv('proposed'), '合成科技改期到下月'), /历史纪要未获原始来源核实/);
  await assert.rejects(makeRead(baseEv('invalid_state')), /历史纪要未获原始来源核实/);
});
