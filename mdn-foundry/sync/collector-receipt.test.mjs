import test from 'node:test';
import assert from 'node:assert/strict';
import crypto, { generateKeyPairSync, randomUUID, verify, createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fs, {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { collectVerifiedInput, withPinnedRelease } from './collector-receipt.mjs';
import { verifyAuxSnapshot, extractBoundFeishuCompletions } from './extract-aux-pipeline-inputs.mjs';
import { verifyCrmSnapshot } from './extract-pipeline-inputs.mjs';
import { extractSeoGeoInputs, verifySeoSnapshot } from './extract-seo-geo-inputs.mjs';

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

test('仅公司本机的严格版本读回允许 11 秒延迟，采集前后各查一次', async t => {
  const local = 'http://127.0.0.1:4780';
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  const timeout = t.mock.method(AbortSignal, 'timeout', ms => ms <= 11_000
    ? AbortSignal.abort(new DOMException('超时', 'TimeoutError')) : new AbortController().signal);
  const requests = [];
  const fetcher = async (url, opts) => {
    requests.push({ url, opts });
    opts.signal.throwIfAborted();
    return Response.json({ status: 'ok', ontologyRelease: 'a' });
  };
  let collections = 0;
  const run = url => withPinnedRelease(url, 'a', () => ++collections, fetcher);
  assert.equal(await run(local), 1);
  for (const other of ['http://127.0.0.1:4781', 'http://localhost:4780', local + '/', gatewayUrl]) {
    await assert.rejects(run(other), err => companyFailureCode(err) === 'RELEASE_CHECK_TIMEOUT');
  }
  assert.equal(collections, 1);
  assert.deepEqual(timeout.mock.calls.map(c => c.arguments[0]), [35_000, 35_000, 10_000, 10_000, 10_000, 10_000]);
  assert.equal(requests.length, 2); // 其他域的预算已耗尽，不再发出请求。
  for (const { url, opts } of requests) {
    assert.equal(url, local + '/health?strict=1');
    assert.deepEqual(Object.keys(opts).sort(), ['redirect', 'signal']);
    assert.equal(opts.redirect, 'error');
    assert.ok(opts.signal instanceof AbortSignal);
  }
  assert.notEqual(requests[0].opts.signal, requests[1].opts.signal);
});

test('公司严格核验重试 502 不重采，恢复后仍拒绝漂移、缺失及不可用并保留原文件', async t => {
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  const f = fixture(t);
  f.install();
  const snapshot = { complete: true, csv: 'id\na\n', rows: 1 };
  writeFileSync(f.inputPath, snapshot.csv);
  await collectVerifiedInput(f.home, 'organizations', () => snapshot, { publish: true });
  const old = readFileSync(f.path);
  const healthy = { status: 'ok', ontologyRelease: f.manifest.release };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', () => Date.now());
  for (const [after, code] of [
    [healthy, null],
    [{ ...healthy, ontologyRelease: 'b'.repeat(64) }, 'RELEASE_MISMATCH'],
    [{ status: 'ok' }, 'RELEASE_CHECK_UNAVAILABLE'],
    [null, 'RELEASE_CHECK_UNAVAILABLE'],
  ]) {
    const started = Date.now(), times = [], errors = [], signals = [];
    const collect = t.mock.fn(() => snapshot);
    const run = ({ release }) => withPinnedRelease('http://127.0.0.1:4780', release, collect, (url, opts) => {
      assert.equal(url, 'http://127.0.0.1:4780/health?strict=1');
      signals.push(opts.signal);
      if (!collect.mock.callCount()) return Response.json(healthy);
      times.push(Date.now() - started);
      if (after && times.at(-1) >= 25_000) return Response.json(after);
      const response = new Response('private', { status: 502 });
      errors.push(response);
      return response;
    });
    const result = collectVerifiedInput(f.home, 'organizations', run, { publish: !!code });
    for (const delay of [400, 3_600, 8_000, 14_000]) {
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(delay);
    }
    if (code) await assert.rejects(result, err => companyFailureCode(err) === code);
    else assert.equal((await result).rows, 1);
    assert.deepEqual(times, [0, 400, 4_000, 12_000, 26_000]);
    assert.notEqual(signals[0], signals[1]);
    assert.ok(signals.slice(1).every(signal => signal === signals[1]));
    assert.ok(errors.every(res => res.bodyUsed));
    assert.equal(collect.mock.callCount(), 1);
    assert.deepEqual(readFileSync(f.path), old);
    assert.equal(readFileSync(f.inputPath, 'utf8'), snapshot.csv);
  }
});

test('严格核验仅限公司本机 502，退避期间取消或到期后不再请求', async t => {
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', () => Date.now());
  const controller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  const local = 'http://127.0.0.1:4780';
  const collect = t.mock.fn();
  for (const gateway of ['http://127.0.0.1:4781', 'http://localhost:4780', local + '/', gatewayUrl]) {
    const fetcher = t.mock.fn(() => new Response(null, { status: 502 }));
    await assert.rejects(withPinnedRelease(gateway, 'a', collect, fetcher), /读取不可用/);
    assert.equal(fetcher.mock.callCount(), 1);
  }
  for (const abort of [false, true]) {
    const fetcher = t.mock.fn(() => new Response(null, { status: 502 }));
    const result = withPinnedRelease(local, 'a', collect, fetcher);
    await new Promise(resolve => setImmediate(resolve));
    if (abort) controller.abort();
    else t.mock.timers.tick(35_000);
    await assert.rejects(result, err => companyFailureCode(err) === 'RELEASE_CHECK_TIMEOUT');
    assert.equal(fetcher.mock.callCount(), 1);
  }
  assert.equal(collect.mock.callCount(), 0);
});

test('严格读回区分超时、不可用和版本变化，失败不得重采或覆盖回执', async t => {
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  const f = fixture(t);
  f.install();
  const snapshot = { complete: true, csv: 'id\na\n', rows: 1 };
  writeFileSync(f.inputPath, snapshot.csv);
  await collectVerifiedInput(f.home, 'organizations', () => snapshot, { publish: true });
  const old = readFileSync(f.path);
  let now = 0, timer;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(AbortSignal, 'timeout', () => (timer = new AbortController()).signal);
  const healthy = { status: 'ok', ontologyRelease: f.manifest.release };
  for (const [code, fail] of [
    ['RELEASE_CHECK_TIMEOUT', () => { throw new DOMException('敏感信息', 'TimeoutError'); }],
    ['RELEASE_CHECK_TIMEOUT', () => ({ ok: true, json() { now += 35_000; return healthy; } })],
    ['RELEASE_CHECK_TIMEOUT', () => ({ ok: true, json() { timer.abort(); throw new Error('敏感信息'); } })],
    ['RELEASE_CHECK_UNAVAILABLE', () => new Response('敏感信息', { status: 403 })],
    ['RELEASE_CHECK_UNAVAILABLE', () => new Response('敏感信息', { status: 503 })],
    ['RELEASE_CHECK_UNAVAILABLE', () => { throw new TypeError('敏感信息'); }],
    ['RELEASE_CHECK_UNAVAILABLE', () => new Response('敏感信息')],
    ['RELEASE_CHECK_UNAVAILABLE', () => Response.json({ status: 'ok' })],
    ['RELEASE_CHECK_UNAVAILABLE', () => Response.json({ ...healthy, status: 'degraded' })],
    ['RELEASE_MISMATCH', () => Response.json({ ...healthy, ontologyRelease: 'b'.repeat(64) })],
  ]) {
    for (const attempt of [1, 2]) {
      let reads = 0, collections = 0;
      const run = ({ release }) => withPinnedRelease('http://127.0.0.1:4780', release,
        () => { collections++; return snapshot; }, () => ++reads === attempt ? fail() : Response.json(healthy));
      await assert.rejects(collectVerifiedInput(f.home, 'organizations', run, { publish: true }),
        err => companyFailureCode(err) === code && !err.message.includes('敏感信息'));
      assert.equal(reads, attempt);
      assert.equal(collections, attempt - 1);
      assert.deepEqual(readFileSync(f.path), old);
      assert.equal(readFileSync(f.inputPath, 'utf8'), snapshot.csv);
    }
  }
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
  assert.equal((await read({ fetchImpl, now: new Date('2020-01-05T00:00:00Z') })).rows, 1);
  await assert.rejects(read({ fetchImpl: async (_, opts) => Response.json({ items:
    JSON.parse(opts.body).query.type === 'Evidence' ? [row('Evidence', 'ev-min-1', { kind: 'meeting_minutes' })] : [] }) }), /历史/);
});

test('重抓登记页面和 sitemap，拒绝 HTTP 失败及分页不完整', async t => {
  const siteUrl = page.properties.url;
  const inputPath = join(temp(t), 'crawl.csv');
  const read = status => verifySeoSnapshot('crawl', { gatewayUrl, token: 'test', inputPath, siteUrl,
    fetcher: async url => url.startsWith(gatewayUrl) ? Response.json({ items: [page] }) :
      url.endsWith('.xml') ? new Response('<urlset><url><loc>' + siteUrl + '</loc></url></urlset>') :
        Object.defineProperty(new Response('<link rel="canonical" href="/"><link rel="alternate" hreflang="en" href="/">',
          { status, headers: { 'content-type': 'text/html' } }), 'url', { value: url }) });
  const first = await read(200);
  writeFileSync(inputPath, first.csv);
  assert.equal((await read(200)).csv, first.csv);
  await assert.rejects(read(503), /巡检/);
  await assert.rejects(verifySeoSnapshot('crawl', { gatewayUrl, token: 'test', siteUrl,
    fetcher: async () => Response.json({ items: [page], hasMore: true }) }), /cursor/);
});

function redirectFixture(t) {
  const f = fixture(t);
  const inputPath = join(f.home, 'pipeline-inputs', 'mdn_site_crawl.csv');
  Object.assign(f.binding, { pipeline: 'pipe-mdn-site-crawl', connection: 'mdn-site-crawl-csv', inputPath });
  f.save();
  f.install();
  const origin = 'https://www.mandonothing.com';
  const siteUrl = origin + '/';
  const pages = ['en', 'zh'].flatMap(locale => Array.from({ length: 22 }, (_, i) => {
    const path = (locale === 'zh' ? '/zh' : '') + '/example-' + i + '/';
    return row('WebPage', 'page-' + locale + '-' + i, {
      name: '合成页面 ' + i, locale, url: origin + path, path, dataScope: 'public_safe',
      pageRole: 'decision_guide', contentIdentity: 'self_used_prod', indexStatus: 'indexed',
      recordedAt: '2025-01-01T00:00:00.000Z', httpObservedAt: '2025-02-01T00:00:00.000Z',
      httpStatus: i ? 200 : 404, htmlSignalsMeasured: !!i, canonicalOk: !!i, hreflangOk: !!i,
    });
  }));
  const sitemap = '<urlset>' + pages.filter(p => p.properties.httpStatus === 200)
    .map(p => '<url><loc>' + p.properties.url + '</loc></url>').join('') + '</urlset>';
  const { binding, manifest } = f;
  const pipeline = { name: binding.pipeline, id: binding.pipelineId, definitionDigest: binding.definitionDigest,
    owner: manifest.owner, ontology: manifest.ontology, version: '1.2.0', targetDatasource: 'WebPageSiteCrawlSource',
    definition: { primaryInput: 'crawl', inputs: [{ alias: 'crawl', connectionName: binding.connection }] } };
  const unexpected = [];
  let failure;
  const fetcher = async (url, opts) => {
    if (url === gatewayUrl + '/health?strict=1') return Response.json({ status: 'ok', ontologyRelease: manifest.release });
    if (url.endsWith('list_pipelines')) return Response.json({ items: [pipeline] });
    if (url === gatewayUrl + '/ontology/query') return Response.json({
      items: JSON.parse(opts.body).query.type === 'WebPage' ? pages : [],
    });
    if (url.includes('/searchAnalytics/query')) return Response.json({
      rows: [{ keys: [pages[1].properties.url], impressions: 4, clicks: 1, position: 3 }],
    });
    if (url === siteUrl + 'sitemap.xml') return new Response(failure === 'sitemap' ? '<urlset>' : sitemap);
    const p = pages.find(p => p.properties.url === url)?.properties;
    if (!p || opts.redirect !== 'manual') {
      unexpected.push(url);
      throw new Error('不应请求该地址');
    }
    if (failure === 'offline') throw new Error('断网');
    if (p.path.endsWith('/example-0/')) {
      const location = failure === 'unknown' ? '/not-registered/' : p.path.replace('-0/', '-1/');
      return { url, status: 301, redirected: false, headers: new Headers({ location }) };
    }
    if (failure === 'missing' && p.id === 'page-zh-20') return { url, status: 404, redirected: false };
    if (failure === 'unavailable' && p.id === 'page-zh-20') return { url, status: 503, redirected: false };
    const issue = p.id === 'page-en-12' && failure;
    const canonical = '<link rel="canonical" href="' + url + '">';
    const en = p.path.replace(/^\/zh\//, '/');
    const alternate = '<link rel="alternate" hreflang="en" href="' + en + '">' +
      '<link rel="alternate" hreflang="zh-Hans" href="/zh' + en + '">';
    return { url, status: 200, ok: true, redirected: false,
      headers: new Headers({ 'content-type': issue === 'non-html' ? 'application/json' : 'text/html' }),
      text: async () => '<html lang="' + p.locale + '">' +
        (issue === 'hreflang' ? canonical : issue === 'canonical' ? alternate : canonical + alternate) + '</html>' };
  };
  const options = { gatewayUrl, token: 'fixture', siteUrl, fetcher, homeDir: f.home,
    outputDir: join(f.home, 'pipeline-inputs'), websiteRepoDir: f.home, skipGsc: true, skipFunnel: true,
    skipFeishuInquiries: true, skipIntentSignalSync: true, skipGscQueries: true, skipUrlInspection: true };
  return { f, pages, pipeline, inputPath, siteUrl, options, unexpected, setFailure: kind => { failure = kind; } };
}

test('44 页私有快照重抓后签名，未证实 301 或网络故障时保留原文件和凭证并阻断强制构建', async t => {
  const { f, pages, inputPath, siteUrl, options, unexpected, setFailure } = redirectFixture(t);
  const publish = () => collectVerifiedInput(f.home, 'crawl',
    () => verifySeoSnapshot('crawl', { ...options, inputPath }), { publish: true });
  const collect = () => extractSeoGeoInputs({ ...options, ingestTsp: false, triggerPipelines: false });
  const daily = await collect();
  assert.equal(daily.siteCrawl.rowsEmitted, 44);
  assert.equal(daily.siteCrawl.verifiedHttp301Count, 2);
  assert.equal((await collect()).csvChanges.siteCrawl.changed, false);
  const csv = readFileSync(inputPath, 'utf8');
  assert.equal(csv.trimEnd().split('\n').length, 45);
  assert.match(csv, /,redirectTargetPath\n/);
  assert.match(csv, /^page-en-0,.*,,,301,.*?,\/example-1\/$/m);
  assert.match(csv, /^page-zh-0,.*,,,301,.*?,\/zh\/example-1\/$/m);
  assert.deepEqual((await publish()).coverage, { http200: 42, verifiedHttp301: 2 });
  const prior = readFileSync(f.path, 'utf8');
  const { payload, signature } = JSON.parse(prior);
  assert.equal(payload.inputs[0].rows, 44);
  assert.equal(payload.inputs[0].contentSha256, createHash('sha256').update(csv).digest('hex'));
  const keys = [...Object.keys(payload), ...Object.keys(payload.inputs[0])].sort();
  assert.ok(verify(null, Buffer.from(JSON.stringify(payload, keys)), f.publicKey, Buffer.from(signature, 'base64')));
  writeFileSync(inputPath, csv.replace(',/example-1/\n', ',/example-2/\n'));
  await assert.rejects(publish(), /不一致/);
  writeFileSync(inputPath, csv);
  for (const failure of ['unknown', 'offline', 'unavailable', 'sitemap', 'non-html', 'canonical', 'hreflang']) {
    setFailure(failure);
    const bad = await extractSeoGeoInputs({ ...options, forceTrigger: true });
    assert.equal(bad.status, 'ok_with_warnings');
    assert.equal(bad.csvChanges.siteCrawl.reason, 'crawl_incomplete');
    assert.match(bad.siteCrawl.warning, /巡检不完整/);
    assert.equal(bad.siteCrawl.rowsEmitted, 0);
    assert.deepEqual(bad.tspPoints.httpLatencyMs, []);
    assert.equal(bad.pipelineTrigger.status, 'no_change');
    await assert.rejects(publish(), /巡检/);
    assert.equal(readFileSync(f.path, 'utf8'), prior);
    assert.equal(readFileSync(inputPath, 'utf8'), csv);
  }
  setFailure('offline');
  const other = await extractSeoGeoInputs({ ...options, skipGsc: false, dryRun: true, forceTrigger: true,
    gscConfigOverride: { siteUrl, gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'fixture' }) });
  assert.deepEqual(other.pipelineTrigger.skipped, ['pipe-mdn-gsc-sync']);
  assert.equal(other.gsc.status, 'measured');
  assert.equal(other.gsc.rowsEmitted, pages.length);
  assert.ok(other.tspPoints.gsc.length);
  assert.deepEqual(other.tspPoints.httpLatencyMs, []);
  assert.deepEqual(unexpected, []);
});

test('合格双语 301 试运行不签名、不改 CSV 和回执，也不捕获、构建或写时序', async t => {
  const { f, inputPath, options, pages, unexpected } = redirectFixture(t);
  await extractSeoGeoInputs({ ...options, triggerPipelines: false, ingestTsp: false });
  const state = () => [inputPath, f.path].map(path => [statSync(path).ino, readFileSync(path)]);
  const prior = state();
  pages[10].properties.name = '仅供试运行的变更';
  const calls = [];
  const signing = t.mock.method(crypto, 'sign');
  syncBuiltinESMExports();
  try {
    const result = await extractSeoGeoInputs({ ...options, forceTrigger: true, dryRun: true,
      fetcher: async (url, opts) => {
        if (url.startsWith(gatewayUrl) && !url.endsWith('/ontology/query')) calls.push(url);
        return options.fetcher(url, opts);
      } });
    assert.equal(result.siteCrawl.http200Count, 42);
    assert.equal(result.siteCrawl.verifiedHttp301Count, 2);
    assert.equal(result.csvChanges.siteCrawl.reason, 'dry_run');
    assert.equal(result.siteCrawl.rowsEmitted, 0);
    assert.deepEqual(result.tspPoints.httpLatencyMs, []);
    assert.deepEqual(result.pipelineTrigger.triggered, []);
    assert.equal(signing.mock.callCount(), 0);
    assert.deepEqual(calls, []);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(state(), prior);
  } finally {
    signing.mock.restore();
    syncBuiltinESMExports();
  }
});

test('301 发布锁被占用时保留其他任务的锁、CSV 和回执，清除本轮暂存文件', async t => {
  const { f, inputPath, options, pages, unexpected } = redirectFixture(t);
  await extractSeoGeoInputs({ ...options, triggerPipelines: false, ingestTsp: false });
  const lock = join(f.receipt, 'signer', '.crawl-publish.lock');
  writeFileSync(lock, 'other-worker', { mode: 0o600, flag: 'wx' });
  const state = () => [lock, inputPath, f.path].map(path => [statSync(path).ino, readFileSync(path)]);
  const prior = state();
  pages[10].properties.name = '发布冲突';
  const result = await extractSeoGeoInputs({ ...options, forceTrigger: true });
  assert.equal(result.csvChanges.siteCrawl.reason, 'crawl_verification_failed');
  assert.deepEqual(result.tspPoints.httpLatencyMs, []);
  assert.deepEqual(result.pipelineTrigger.triggered, []);
  assert.deepEqual(state(), prior);
  assert.deepEqual(readdirSync(options.outputDir), ['mdn_site_crawl.csv']);
  assert.deepEqual(readdirSync(join(f.receipt, 'verified')), [f.binding.scheduleId + '.json']);
  assert.deepEqual(unexpected, []);
});

test('回执已改名但 CSV 切换失败时恢复原签名，保留原 CSV 并释放本轮锁', async t => {
  const { f, inputPath, options, pages, unexpected } = redirectFixture(t);
  await extractSeoGeoInputs({ ...options, triggerPipelines: false, ingestTsp: false });
  const prior = readFileSync(f.path);
  const old = readFileSync(inputPath);
  pages[10].properties.name = '模拟切换异常';
  const original = fs.renameSync;
  const events = [];
  let signedDigest, candidateDigest;
  const rename = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === f.path) events.push('receipt');
    if (to === inputPath) {
      events.push('csv');
      signedDigest = JSON.parse(readFileSync(f.path)).payload.inputs[0].contentSha256;
      candidateDigest = createHash('sha256').update(readFileSync(from)).digest('hex');
      throw Object.assign(new Error('模拟磁盘写入异常'), { code: 'EIO' });
    }
    return original(from, to);
  });
  syncBuiltinESMExports();
  try {
    const result = await extractSeoGeoInputs({ ...options, forceTrigger: true });
    assert.equal(result.csvChanges.siteCrawl.reason, 'crawl_verification_failed');
    assert.deepEqual(result.pipelineTrigger.triggered, []);
    assert.deepEqual(result.tspPoints.httpLatencyMs, []);
  } finally {
    rename.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(events, ['receipt', 'csv', 'receipt']);
  assert.equal(signedDigest, candidateDigest);
  assert.notEqual(signedDigest, JSON.parse(prior).payload.inputs[0].contentSha256);
  assert.deepEqual(readFileSync(inputPath), old);
  assert.deepEqual(readFileSync(f.path), prior);
  assert.equal(existsSync(join(f.receipt, 'signer', '.crawl-publish.lock')), false);
  assert.deepEqual(readdirSync(options.outputDir), ['mdn_site_crawl.csv']);
  assert.deepEqual(unexpected, []);
});

test('301 与直连 404 混批拒签，不覆盖任何正式输入或凭证', async t => {
  const { f, inputPath, options, setFailure } = redirectFixture(t);
  const daily = await extractSeoGeoInputs({ ...options, triggerPipelines: false, ingestTsp: false });
  assert.equal(daily.siteCrawl.rowsEmitted, 44);
  const old = readFileSync(inputPath);
  const prior = readFileSync(f.path);
  setFailure('missing');
  const rejected = await extractSeoGeoInputs({ ...options, forceTrigger: true });
  assert.equal(rejected.csvChanges.siteCrawl.reason, 'CRAWL_HTTP_404');
  assert.deepEqual(rejected.siteCrawl.missingPaths, ['/zh/example-20/']);
  assert.match(rejected.siteCrawl.warning, /404/);
  assert.deepEqual(rejected.tspPoints.httpLatencyMs, []);
  assert.equal(rejected.pipelineTrigger.status, 'no_change');
  await assert.rejects(verifySeoSnapshot('crawl', { ...options, inputPath, allowVerifiedHttp404: true }), /页面不存在/);
  assert.deepEqual(readFileSync(inputPath), old);
  assert.deepEqual(readFileSync(f.path), prior);
});

test('仅在暂存区核验新内容，关闭触发和强制触发均不能跳过重抓、签名和前像检查', async t => {
  const { f, options, pages, inputPath, setFailure } = redirectFixture(t);
  const collect = extra => extractSeoGeoInputs({ ...options, triggerPipelines: false, ingestTsp: false, ...extra });
  await collect();
  const old = readFileSync(inputPath, 'utf8');
  const prior = readFileSync(f.path);
  const before = statSync(inputPath).ino;
  pages[10].properties.name = '候选内容';
  const staged = () => readdirSync(options.outputDir).filter(name => name.startsWith('.registered-crawl-'));
  for (const issue of ['offline', 'missing', 'candidate', 'key', 'race']) {
    setFailure(null);
    const checks = [];
    const failed = await collect({ forceTrigger: true, triggerPipelines: issue !== 'offline', fetcher: async (url, opts) => {
      if (url.endsWith('/health?strict=1') && !checks.length) {
        const path = join(options.outputDir, staged()[0], 'candidate.csv');
        checks.push({ csv: readFileSync(inputPath, 'utf8'), receipt: readFileSync(f.path),
          candidate: readFileSync(path, 'utf8'), mode: statSync(path).mode & 0o777 });
        if (issue === 'offline' || issue === 'missing') setFailure(issue);
        if (issue === 'candidate') writeFileSync(path, 'id\nchanged\n');
        if (issue === 'key') chmodSync(join(f.receipt, 'signer', 'collector.pem'), 0o644);
        if (issue === 'race') {
          writeFileSync(inputPath + '.other', old);
          renameSync(inputPath + '.other', inputPath);
        }
      }
      return options.fetcher(url, opts);
    } });
    assert.equal(checks.length, 1);
    assert.equal(checks[0].csv, old);
    assert.equal(checks[0].mode, 0o600);
    assert.deepEqual(checks[0].receipt, prior);
    assert.match(checks[0].candidate, /候选内容/);
    assert.equal(failed.csvChanges.siteCrawl.skipped, true);
    assert.equal(failed.csvChanges.siteCrawl.reason, issue === 'missing' ? 'CRAWL_HTTP_404' : 'crawl_verification_failed');
    assert.equal(failed.siteCrawl.rowsEmitted, 0);
    assert.deepEqual(failed.tspPoints.httpLatencyMs, []);
    assert.deepEqual(failed.pipelineTrigger.triggered, []);
    assert.equal(readFileSync(inputPath, 'utf8'), old);
    if (issue !== 'race') assert.equal(statSync(inputPath).ino, before);
    assert.deepEqual(readFileSync(f.path), prior);
    assert.deepEqual(staged(), []);
    if (issue === 'key') chmodSync(join(f.receipt, 'signer', 'collector.pem'), 0o600);
  }
  const retried = await collect();
  assert.equal(retried.csvChanges.siteCrawl.changed, true);
  assert.match(readFileSync(inputPath, 'utf8'), /候选内容/);
  assert.equal(statSync(inputPath).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(f.path, 'utf8')).payload.inputs[0].contentSha256,
    createHash('sha256').update(readFileSync(inputPath)).digest('hex'));
  assert.deepEqual(staged(), []);
});

test('登记目标尚未核实直接 200 时明确要求独立观测，不签发候选快照', async t => {
  const { f, pages, inputPath, options } = redirectFixture(t);
  const { companyFailureCode } = await import('./verify-company-input.mjs');
  for (const status of [undefined, 404]) {
    pages[1].properties.httpStatus = status;
    const result = await extractSeoGeoInputs({ ...options, forceTrigger: true });
    assert.equal(result.siteCrawl.unverifiedPages[0].reason, 'TARGET_PRIOR_OBSERVATION_REQUIRED');
    await assert.rejects(verifySeoSnapshot('crawl', { ...options, inputPath }),
      e => companyFailureCode(e) === 'TARGET_PRIOR_OBSERVATION_REQUIRED');
    assert.equal(existsSync(f.path), false);
    assert.equal(existsSync(inputPath), false);
  }
});

test('即时 301 构建只消费签名约束的同一份不可变快照，捕获失败保留已签数据并可安全重试', async t => {
  const { f, pages, pipeline, options, inputPath, setFailure, siteUrl } = redirectFixture(t);
  const { binding, manifest } = f;
  const snapshot = { id: randomUUID(), connectionId: binding.connectionId, connectionName: binding.connection,
    ontology: manifest.ontology, owner: manifest.owner, rowCount: 44, completeInput: true, schema: { format: 'csv' } };
  const gsc = { name: 'pipe-mdn-gsc-sync', id: randomUUID(), definition: { inputs: [] } };
  let events, requests, series, receiptAtRun;
  const run = async ({ plan = {}, snap = {}, issue, other = false, homeDir = f.home, forceTrigger = true } = {}) => {
    events = []; requests = []; series = []; receiptAtRun = undefined;
    setFailure(null);
    return extractSeoGeoInputs({ ...options, homeDir, forceTrigger,
      skipGsc: !other, gscConfigOverride: { siteUrl, gscProperty: 'sc-domain:mandonothing.com' },
      gscTokenResolver: () => ({ ok: true, token: 'fixture' }),
      fetcher: async (url, opts) => {
        if (url === gatewayUrl + '/health?strict=1') {
          const after = events.includes('health');
          events.push('health');
          if (issue === 'refetch') setFailure('unknown');
          if (issue === 'late-timeout' && events.includes('capture')) throw new DOMException('超时', 'TimeoutError');
          const changed = (issue === 'release' && after) || (issue === 'late-release' && events.includes('capture'));
          return Response.json({ status: 'ok', ontologyRelease: changed ? 'changed' : manifest.release });
        }
        if (url.endsWith('sitemap.xml')) events.push('sitemap');
        if (!url.startsWith(gatewayUrl + '/ontology/services/')) return options.fetcher(url, opts);
        const body = JSON.parse(opts.body);
        if (url.endsWith('list_pipelines')) {
          const changed = issue === 'plan-switch' && events.includes('list');
          events.push('list');
          return Response.json({ items: [{ ...pipeline, ...plan, ...(changed ? { id: randomUUID() } : {}) }, gsc] });
        }
        if (url.endsWith('capture_input_snapshot')) {
          events.push('capture');
          const snapshotDigest = createHash('sha256').update(readFileSync(inputPath)).digest('hex');
          if (issue === 'file') writeFileSync(inputPath, 'id\nchanged\n');
          if (JSON.parse(readFileSync(f.path, 'utf8')).payload.inputs[0].contentSha256 === snapshotDigest)
            events.push('signed');
          return Response.json({ ...snapshot, snapshotDigest, ...snap });
        }
        if (url.endsWith('run_pipeline')) {
          events.push('run');
          requests.push(body);
          if (body.pipelineId === pipeline.id && existsSync(f.path)) receiptAtRun = readFileSync(f.path, 'utf8');
          return Response.json({ id: randomUUID(), state: 'succeeded' });
        }
        if (url.endsWith('ingest_time_series')) {
          series.push(body.seriesId);
          return Response.json({ status: 'ok' });
        }
        throw new Error('未预期的服务');
      } });
  };
  const ok = await run();
  assert.deepEqual(events, ['sitemap', 'health', 'sitemap', 'list', 'health', 'list', 'capture', 'signed', 'health', 'run']);
  assert.deepEqual(requests, [{ pipelineId: pipeline.id, mode: 'full', inputSnapshots: { crawl: snapshot.id } }]);
  assert.equal(series.length, 44);
  assert.equal(JSON.parse(receiptAtRun).payload.inputs[0].contentSha256, ok.csvChanges.siteCrawl.sha256);
  const prior = receiptAtRun;
  for (const mismatch of [
    { plan: { version: '1.1.0' } }, { plan: { id: randomUUID() } }, { plan: { definitionDigest: 'c'.repeat(64) } },
    { plan: { owner: 'other' } }, { plan: { ontology: 'PersonalLife' } }, { plan: { definition: { inputs: [] } } },
    { issue: 'release' }, { issue: 'refetch' }, { homeDir: temp(t) },
  ]) {
    const bad = await run(mismatch);
    assert.equal(bad.status, 'ok_with_warnings');
    assert.equal(bad.csvChanges.siteCrawl.reason, 'crawl_verification_failed');
    assert.deepEqual(requests, []);
    assert.deepEqual(series, []);
    assert.equal(readFileSync(f.path, 'utf8'), prior);
  }
  for (const mismatch of [
    { snap: { connectionId: randomUUID() } }, { snap: { connectionName: 'other' } }, { snap: { owner: 'other' } },
    { snap: { snapshotDigest: 'd'.repeat(64) } }, { snap: { completeInput: false } }, { snap: { rowCount: 43 } },
    { snap: { schema: { format: 'json' } } }, { issue: 'plan-switch' }, { issue: 'late-release' },
    { issue: 'late-timeout' }, { issue: 'file' },
  ]) {
    const bad = await run(mismatch);
    assert.equal(bad.status, 'ok_with_warnings');
    assert.equal(bad.pipelineTrigger.errors[0].stage, 'verify_input_snapshot');
    assert.deepEqual(requests, []);
    assert.deepEqual(series, []);
    assert.match(bad.siteCrawl.warning, /--force-trigger/);
  }
  pages[1].properties.name = '内容变更后捕获失败';
  const failed = await run({ other: true, snap: { rowCount: 0 }, forceTrigger: false });
  assert.deepEqual(requests.map(body => body.pipelineId), [gsc.id]);
  assert.ok(series.length && series.every(id => id.includes(':gsc_')));
  assert.equal(failed.csvChanges.siteCrawl.changed, true);
  assert.equal(JSON.parse(readFileSync(f.path, 'utf8')).payload.inputs[0].contentSha256,
    createHash('sha256').update(readFileSync(inputPath)).digest('hex'));
  const retry = await run();
  assert.equal(retry.csvChanges.siteCrawl.changed, false);
  assert.equal(requests.length, 1);
  assert.equal(series.length, 44);
});

test('仅有直连 200 和 404 的日常巡检沿用 1.1，严格验签仍默认拒绝 404', async t => {
  const { options, inputPath, f } = redirectFixture(t);
  const calls = [];
  const fetcher = async (url, opts) => {
    if (url.endsWith('/example-0/')) return { url, status: 404, redirected: false };
    if (!url.includes('/ontology/services/')) return options.fetcher(url, opts);
    calls.push(url.split('/').at(-1));
    if (url.endsWith('list_pipelines')) return Response.json({ items: [{ name: f.binding.pipeline,
      id: f.binding.pipelineId, version: '1.1.0', definition: { inputs: [{ alias: 'crawl', connectionName: f.binding.connection }] } }] });
    return Response.json({ id: randomUUID() });
  };
  const result = await extractSeoGeoInputs({ ...options, fetcher, ingestTsp: false });
  assert.equal(result.siteCrawl.rowsEmitted, 44);
  assert.equal(result.pipelineTrigger.status, 'ok');
  assert.deepEqual(calls, ['list_pipelines', 'capture_input_snapshot', 'run_pipeline']);
  assert.equal(existsSync(f.path), false);
  await assert.rejects(verifySeoSnapshot('crawl', { ...options, fetcher, inputPath }), /页面不存在/);
  const signed = await verifySeoSnapshot('crawl', { ...options, fetcher, inputPath, allowVerifiedHttp404: true });
  assert.deepEqual(signed.coverage, { http200: 42, verifiedHttp404: 2 });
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
  chmodSync(adjPath, 0o644);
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

test('妙记核验读完分页再校验历史 ID，缺失时不读详情，不把可直达原件视为仍在列表', async () => {
  const token = 'minute-old';
  const id = 'ev-min-' + createHash('sha256').update(token).digest('hex').slice(0, 20);
  const calls = [];
  const read = last => verifyAuxSnapshot('minutes', {
    gatewayUrl, token: 'test', now: new Date('2026-12-01T01:02:03Z'),
    fetchImpl: async (_, opts) => Response.json({ items: JSON.parse(opts.body).query.type === 'Evidence'
      ? [row('Evidence', id, { kind: 'meeting_minutes', sourceSystem: 'feishu_minutes', sourceId: token })] : [] }),
    runCommand: async (_, args) => {
      calls.push(args[1]);
      const data = args.includes('--page-token')
        ? { has_more: false, items: [{ token: last }] }
        : { has_more: true, page_token: 'next', items: [{ token: 'minute-new' }] };
      return { ok: true, stdout: JSON.stringify({ ok: true, data }) };
    },
  });
  await assert.rejects(read('minute-other'), /历史纪要未获原始来源核实/);
  assert.deepEqual(calls, ['+search', '+search']);
  calls.length = 0;
  await assert.rejects(read(token), /妙记元数据核对失败/);
  assert.deepEqual(calls, ['+search', '+search', 'minutes']);
  calls.length = 0;
  await assert.rejects(read('minute-new'), /ID 缺失或重复/);
  assert.deepEqual(calls, ['+search', '+search']);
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

test('日程只认成功 user 首页面的精确空对象，并要求整窗和分段独立吻合', async () => {
  const now = new Date('2026-12-22T02:00:00.000Z');
  const events = [1, 2, 3, 15].map(day => {
    const start = now.getTime() / 1000 + (day - 7) * 86400 + 3600;
    return { event_id: 'ev-' + day, summary: '项目会', organizer_calendar_id: 'cal-a',
      start_time: { timestamp: String(start) }, end_time: { timestamp: String(start + 900) } };
  });
  const list = items => ({ ok: true, identity: 'user', data: { items } });
  const empty = { ok: true, identity: 'user', data: {} };
  const verify = pages => verifyAuxSnapshot('schedules', {
    gatewayUrl, token: 'test', now, fetchImpl: mock([]), personalDenyIds: new Set(),
    runCommand: async () => ({ ok: true, stdout: JSON.stringify(pages.shift()) }),
  });
  const good = [list(events), list(events.slice(0, 3)), empty, list(events.slice(3))];
  assert.equal((await verify([...good])).rows, 4);
  assert.equal((await verify([list([]), empty, empty, list([])])).confirmedEmpty, true);
  await assert.rejects(verify(Array(4).fill(empty)), /日程列表读取失败|日程分页不完整/);
  await assert.rejects(verify(good.with(1, empty)), /日程分页不完整/);
  await assert.rejects(verify([{ ...empty, data: { items: events, has_more: true, page_token: 'p2' } }, empty]),
    /日程列表读取失败|日程分页不完整/);
  for (const invalid of [
    { ok: true, data: {} }, { ...empty, identity: 'bot' }, { ...empty, ok: false },
    { ...empty, error: 'invalid' }, { ...empty, code: 1 }, { ...empty, has_more: true },
    { ...empty, data: null }, { ...empty, data: [] }, { ...empty, data: { has_more: false } },
    { ...empty, data: { page_token: 'p' } }, { ...empty, data: undefined },
    { ...list([]), identity: 'bot' }, { ...list([]), error: 'invalid' }, { ...list([]), has_more: true },
    { ...list([]), data: { items: [], hasMore: true } }, { ...list([]), data: { items: [], error: 'failed' } },
  ]) await assert.rejects(verify(good.with(2, invalid)), /日程列表读取失败|日程分页不完整/);
});

test('公司对象和关联拒绝截断、越域、分页冲突与数量漂移，允许有完整下一页的结果', async () => {
  const read = fetchImpl => verifyAuxSnapshot('schedules', { gatewayUrl, token: 'test', fetchImpl,
    personalDenyIds: new Set(), runCommand: async () => ({ ok: true, stdout: '{"data":{"items":[]}}' }) });
  for (const bad of [{ partial: true }, { truncated: true }, { error: 'failed' }, { ok: false },
    { complete: false }, { ontology: 'PersonalLife' }, { total: 1 }, { hasMore: false, nextCursor: 'p' },
    { nextCursor: 'p', cursor: 'q' }, { next_cursor: 'p' }, { meta: { partial: true } }, { meta: { nextCursor: 'unread' } },
    { status: 'failed' }, { identity: 'tenant' }]) {
    for (const link of [false, true]) {
      await assert.rejects(read(async (_, { body }) => {
        const { type, from } = JSON.parse(body).query;
        if (link && type === 'Opportunity') return Response.json({ items: [row('Opportunity', 'opp-a')] });
        return Response.json({ items: [], ...(link === Boolean(from) ? bad : {}) });
      }));
    }
  }
  const pages = total => async (_, { body }) => {
    const { type, cursor } = JSON.parse(body).query;
    if (type !== 'Organization') return Response.json({ items: [] });
    return Response.json(cursor ? { items: [row('Organization', 'org-2')], total } :
      { items: [org], total: 2, hasMore: true, nextCursor: 'p' });
  };
  assert.equal((await read(pages(2))).rows, 0);
  await assert.rejects(read(pages(3)));
});

test('妙记 search/get/detail 逐层拒绝明确的身份、执行和完整性冲突，允许尾页有 page_token', async () => {
  const read = (step, change) => verifyAuxSnapshot('minutes', {
    gatewayUrl, token: 'test', fetchImpl: mock([]), runCommand: async (_, args) => {
      const action = args[1];
      const token = args.includes('--page-token') ? 'b' : 'a';
      const data = action === '+search'
        ? { has_more: token === 'a', items: [{ token }], page_token: token === 'a' ? 'second' : 'tail' }
        : action === 'minutes' ? { minute: { token: args[args.indexOf('--minute-token') + 1],
          create_time: '1760000000000', status: 1, title: '项目' } }
          : { minutes: [{ minute_token: args[args.indexOf('--minute-tokens') + 1], title: '项目',
            artifacts: { summary: '讨论', todos: [] } }] };
      const envelope = { ok: true, identity: 'user', data, meta: {}, _notice: 'fixture' };
      const command = { ok: true };
      if (action === step) change(envelope, command);
      return { ...command, stdout: JSON.stringify(envelope) };
    },
  });
  assert.equal((await read()).coverage.total, 2);
  for (const step of ['+search', 'minutes', '+detail']) {
    for (const change of [
      v => { v.identity = 'tenant'; }, v => { v.status = 'failed'; }, v => { v.error = 'invalid'; }, v => { v.data.partial = true; },
      v => { v.meta.truncated = true; }, v => { v.data.total = 5; }, v => { v.data.nextCursor = 'p'; },
      (_, c) => { c.signal = 'SIGTERM'; }, (_, c) => { c.timedOut = true; }, (_, c) => { c.code = 1; },
    ]) await assert.rejects(read(step, change));
  }
  await assert.rejects(read('+search', v => { v.data.next_page_token = 'wrong'; }));
});

test('日程整窗或任一独立分段出现截断和矛盾不签收', async () => {
  const good = { ok: true, identity: 'user', data: { items: [] } };
  for (const invalid of [{ ...good, partial: true }, { ...good, data: { items: [], total: 1 } },
    { ...good, meta: { truncated: true } }, { ...good, data: { items: [], next_cursor: 'x' } }]) {
    for (const index of [0, 2]) {
      const pages = Array(4).fill(good).with(index, invalid);
      await assert.rejects(verifyAuxSnapshot('schedules', { gatewayUrl, token: 'test', fetchImpl: mock([]),
        personalDenyIds: new Set(), runCommand: async () => ({ ok: true, stdout: JSON.stringify(pages.shift()) }) }));
    }
  }
});

test('日程整窗和分段须核对实际观测，允许别名及同值跨段重叠，单窗跨页也不得重复', async () => {
  const event = { calendarId: 'cal', eventId: 'a', title: '项目会', description: '方案', location: { name: '办公室', floor: 1 },
    startTime: { datetime: '2026-12-22T10:00:00+08:00', timezone: 'Asia/Shanghai' },
    endTime: { datetime: '2026-12-22T11:00:00+08:00', timezone: 'Asia/Shanghai' } };
  const alias = { calendar_id: 'cal', event_id: 'a', summary: '项目会', description: '方案', location: { floor: 1, name: '办公室' },
    start_time: { timezone: 'Asia/Shanghai', datetime: '2026-12-22T10:00:00+08:00' }, end: '2026-12-22T03:00:00Z' };
  const read = (...pages) => verifyAuxSnapshot('schedules', {
    gatewayUrl, token: 'test', now: new Date('2026-12-22T02:00:00Z'), fetchImpl: mock([]), personalDenyIds: new Set(),
    runCommand: async () => {
      const page = pages.shift() ?? [];
      return { ok: true, stdout: JSON.stringify({ ok: true, identity: 'user', data: Array.isArray(page) ? { items: page } : page }) };
    },
  });
  assert.equal((await read([event], [alias], [event])).rows, 1);
  for (const change of [{ title: '私人' }, { title: '项目会延期' }, { description: '新方案' }, { status: 'cancelled' },
    { location: { name: '会客厅' } }, { startTime: '2026-12-22T02:05:00Z' }, { endTime: '2026-12-22T03:05:00Z' }]) {
    await assert.rejects(read([event], [{ ...event, ...change }]), /日程归属或观测冲突/);
  }
  const allDay = [{ ...event, startTime: { date: '2026-12-22' }, endTime: { date: '2026-12-23' } }];
  assert.match((await read(allDay, allDay)).csv, /2026-12-22T09:00:00\+08:00/);
  for (const change of [{ title: undefined }, { eventId: undefined }]) {
    const invalid = [{ ...event, ...change }];
    await assert.rejects(read(invalid, invalid), /日程身份缺失或重复/);
  }
  const page = { items: [event], has_more: true, page_token: 'next' };
  for (const pages of [[[event, event], [event]], [[event], [event, alias]], [page, [event], [event]], [[event], page, [event]]]) {
    await assert.rejects(read(...pages), /日程身份缺失或重复/);
  }
  for (const change of [{ startTime: { date: 'bad' } }, { startTime: { date: '2026-02-30' } },
    { endTime: { datetime: '2026-12-22T25:00:00Z' } }, { startTime: { timestamp: 'NaN' } },
    { endTime: event.startTime }, { startTime: '2026-12-23T02:00:00Z' }]) {
    const invalid = [{ ...event, ...change }];
    await assert.rejects(read(invalid, invalid), /日程来源不完整/);
  }
});
