import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { verifyRegisteredWebPageCrawl, verifyRegisteredWebPageGsc, handleSeoIndexRegression, deriveEditPolicies } from '../implementation.mjs';
import { crawlSiteInventory } from '../sync/extract-seo-geo-inputs.mjs';
import { registeredCrawlPipeline, registeredRedirectCrawlPipeline, registeredGscSyncPipeline, SEO_GEO_PIPELINES } from './activate-v080-seo-geo.mjs';

const url = 'https://www.mandonothing.com/practice/http/';
const page = {
  ref: { type:'WebPage', id:'page-en-http' },
  properties: { id:'page-en-http', name:'HTTP', url, path:'/practice/http/', locale:'en',
    pageRole:'p1_commercial', contentIdentity:'self_used_prod', indexStatus:'indexed',
    dataScope:'public_safe', recordedAt:'2025-01-01T00:00:00.000Z' },
};
const context = { objects: { queryAll: async () => [page] } };
const verified = row => verifyRegisteredWebPageCrawl(row, context);
async function collect(status, extra = {}, previous, day = 2) {
  const now = new Date('2026-01-0' + day + 'T00:00:00.000Z');
  const { rows } = await crawlSiteInventory({
    existingWebPages:[page], registeredOnly:true, now,
    previousRowsById:previous && new Map([[previous.id, previous]]),
    fetcher: async (href, opts) => {
      assert.equal(opts.method, 'GET');
      if (href.endsWith('sitemap.xml')) return { ok:true, text:async () => '<urlset></urlset>' };
      if (!status) throw new Error('offline');
      return {status, url:href, redirected:false, ok:status===200,
        text:async () => '<link rel="canonical" href="'+url+'"><link rel="alternate" hreflang="en" href="'+url+'">',
        ...extra};
    },
  });
  assert.equal(rows.length,1);
  return rows[0];
}

test('现役 1.0.0 不动，新管道只接受 200 和 404，保留 GSC 优先级', () => {
  const initial = structuredClone(SEO_GEO_PIPELINES);
  const next = registeredCrawlPipeline();
  assert.equal(next.version,'1.1.0');
  assert.deepEqual(next.definition.expectations.find(x=>x.field==='httpStatus').values,[200,404]);
  assert.deepEqual(SEO_GEO_PIPELINES,initial);
  const policy = deriveEditPolicies().find(x => x.type === 'WebPage');
  assert.equal(policy.policy,'latest_value');
  assert.deepEqual(policy.sourcePriorities.indexStatus,['WebPageGscSyncSource','WebPageSiteCrawlSource']);
});

test('1.2 仅在核验输入中增加目标路径，1.1 定义和对象字段完全不变', () => {
  const prior = registeredCrawlPipeline();
  const next = registeredRedirectCrawlPipeline();
  assert.equal(createHash('sha256').update(JSON.stringify(prior)).digest('hex'),
    'f716b97096e51967a71cd045d400591af81fc9bd0f96257f11131cda55cc8635');
  assert.equal(next.version, '1.2.0');
  assert.equal(next.definition.steps[1].inputFields.pop(), 'redirectTargetPath');
  assert.equal(next.definition.expectations.find(x => x.field === 'httpStatus').values.pop(), 301);
  assert.deepEqual({ ...next, version: prior.version }, prior);
  assert.deepEqual(registeredCrawlPipeline(), prior);
});

const origin = new URL(url).origin;
const target = {
  ref: { type: 'WebPage', id: 'page-en-guide' },
  properties: { ...page.properties, id: 'page-en-guide', path: '/guide/', url: origin + '/guide/',
    httpStatus: 200, htmlSignalsMeasured: true, canonicalOk: true, hreflangOk: true,
    httpObservedAt: '2025-02-01T00:00:00.000Z' },
};
const alias = { ref: { type: 'WebPage', id: 'legacy' },
  properties: { ...target.properties, id: 'legacy', recordedAt: undefined, httpStatus: 404 } };
const peer = { ref: { type: 'WebPage', id: 'page-zh-guide' },
  properties: { ...target.properties, id: 'page-zh-guide', locale: 'zh', path: '/zh/guide/', url: origin + '/zh/guide/' } };
const registry = [page, alias, target, peer];
const check = (row, pages = registry) => verifyRegisteredWebPageCrawl(row, { objects: { queryAll: async () => pages } });

const guideHtml = (href, lang = href === target.properties.url ? 'en' : 'zh-Hans') =>
  '<html lang="' + lang + '"><head><link rel="canonical" href="' + href + '">' +
  '<link rel="alternate" hreflang="en" href="/guide/"><link rel="alternate" hreflang="zh-Hans" href="/zh/guide/">' +
  '<link rel="alternate" hreflang="x-default" href="/guide/"></head></html>';

async function redirect({ location = '/guide/', source = {}, dest = {}, other = {}, pages = registry, prior } = {}) {
  const requested = [];
  const { rows } = await crawlSiteInventory({
    registeredOnly: true, existingWebPages: pages, verifySnapshot: true,
    now: new Date('2026-01-0' + (prior ? 3 : 2) + 'T00:00:00.000Z'),
    previousRowsById: prior && new Map([[prior.id, prior]]),
    fetcher: async (href, opts) => {
      requested.push([href, opts.redirect]);
      if (href.endsWith('sitemap.xml')) return new Response('<urlset><url><loc>' + target.properties.url + '</loc></url></urlset>');
      if (href === url) return { url, redirected: false, status: 301, headers: { get: () => location }, ...source };
      return { url: href, redirected: false, ok: true, status: 200, headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => guideHtml(href), ...(href === target.properties.url ? dest : other) };
    },
  });
  assert.deepEqual(requested, [origin + '/sitemap.xml', ...new Set(pages.map(p => p.properties.url).concat(target.properties.url).sort())]
    .map(href => [href, 'manual']));
  return rows.find(row => row.url === url);
}

test('直连 301 保留源页身份、观测时间和 GSC，重复快照稳定，改目标必须重新观测', async () => {
  const observed = await redirect();
  assert.equal(observed.redirectTargetPath, '/guide/');
  assert.equal(observed.httpObservedAt, '2026-01-02T00:00:00.000Z');
  const facts = await check({ ...observed, httpStatus: '301' });
  assert.equal(facts.id, page.ref.id);
  assert.equal(facts.url, url);
  assert.equal(facts.httpStatus, 301);
  assert.equal(facts.indexStatus, 'indexed');
  assert.equal(facts.htmlSignalsMeasured, false);
  assert.equal(facts.canonicalOk, null);
  assert.equal(facts.hreflangOk, null);
  assert.equal('redirectTargetPath' in facts, false);
  assert.deepEqual(await redirect({ location: target.properties.url, prior: observed }), observed);
  for (const patch of [{ redirectTargetPath: '/old/' }, { sourceVersion: 'crawl:2000-01-01' }, { httpObservedAt: '' }]) {
    assert.equal((await redirect({ prior: { ...observed, ...patch } })).httpObservedAt, '2026-01-03T00:00:00.000Z');
  }
});

test('禁止跟随跳转、链、循环、临时跳转、不规范地址、异常和无有效标签的目标', async () => {
  for (const location of ['', '/other/', page.properties.path, 'guide/', '//www.mandonothing.com/guide/',
    '/guide/?', '/guide/#', '/guide/?x=1', '/guide/#a', '/guide//', '/guide/../guide/', '/%67uide/', '/guide/ ',
    'https://elsewhere.invalid/guide/', 'https://user@www.mandonothing.com/guide/', 'http://www.mandonothing.com/guide/']) {
    assert.equal((await redirect({ location })).httpObservedAt, undefined, location);
  }
  for (const source of [{ status: 302 }, { status: 308 }, { redirected: true }, { url: target.properties.url },
    { status: 200, redirected: true, ok: true, url: target.properties.url, text: async () => '<html/>' }]) {
    assert.equal((await redirect({ source })).httpObservedAt, undefined);
  }
  for (const dest of [{ status: 404 }, { redirected: true }, { url }, { status: 301, headers: new Headers({ location: url }) },
    { headers: new Headers({ 'content-type': 'application/json' }) },
    { text: async () => '<link rel="canonical" href="/guide/"><link rel="alternate" hreflang="zh" href="/guide/">' },
    { status: 301, headers: new Headers({ location: '/other/' }) }, { text: async () => '' },
    { text: async () => { throw new Error('断开'); } }, { text: async () => '<link rel="canonical" href="/guide/">' },
    { text: async () => '<link rel="alternate" hreflang="en" href="/guide/">' }]) {
    assert.equal((await redirect({ dest })).httpObservedAt, undefined);
  }
  assert.equal((await redirect({ pages: [page] })).httpObservedAt, undefined);
});

test('目标与另一语言必须同批登记并直连，双向链接语言及 HTML 语言必须匹配', async () => {
  assert.equal((await redirect({ pages: [page, target] })).httpObservedAt, undefined);
  const en = guideHtml(target.properties.url);
  const zh = guideHtml(peer.properties.url);
  for (const [dest, other] of [
    [en.replace('hreflang="zh-Hans"', 'hreflang="fr"'), zh],
    [en, zh.replace('hreflang="en"', 'hreflang="fr"')],
    [en, zh.replace('lang="zh-Hans"', 'lang="en"')],
    [en.replace('lang="en"', 'lang="zh"'), zh],
    [en, zh.replaceAll('href="/guide/"', 'href="/zh/guide/"')],
    [en.replace('href="/zh/guide/"', 'href="/guide/"'), zh],
  ]) assert.equal((await redirect({ dest: { text: async () => dest }, other: { text: async () => other } })).httpObservedAt, undefined);
  for (const other of [{ status: 404 }, { redirected: true }, { text: async () => '' }]) {
    assert.equal((await redirect({ other })).httpObservedAt, undefined);
  }
});

test('原生核验独立拒绝未登记或未证实的目标、来源混用和伪造标签', async () => {
  const observed = await redirect();
  for (const patch of [{ redirectTargetPath: undefined }, { redirectTargetPath: '/guide/ ' },
    { redirectTargetPath: page.properties.path }, { redirectTargetPath: target.properties.url },
    { redirectTargetPath: '/unknown/' }, { httpStatus: 404 }, { httpStatus: 302 }, { indexStatus: 'indexed' },
    { httpStatus: 200, canonicalOk: true, hreflangOk: true }, { canonicalOk: false },
    { hreflangOk: true }, { htmlSignalsMeasured: true }, { sourceId: '/guide/' }]) {
    await assert.rejects(check({ ...observed, ...patch }));
  }
  await assert.rejects(check(observed, [page]));
  for (const patch of [{ recordedAt: undefined }, { locale: 'zh' }, { path: '/different/' }, { id: 'other' },
    { httpStatus: 301 }, { httpObservedAt: undefined }, { htmlSignalsMeasured: false },
    { canonicalOk: false }, { hreflangOk: false }, { dataScope: 'company_internal' }]) {
    const pages = [page, peer, { ...target, properties: { ...target.properties, ...patch } }];
    await assert.rejects(check(observed, pages), /REDIRECT_TARGET_UNVERIFIED|TARGET_PRIOR_OBSERVATION_REQUIRED/);
    assert.equal((await redirect({ pages })).httpObservedAt, undefined);
  }
  for (const httpStatus of [undefined, 404]) {
    const pages = [page, peer, { ...target, properties: { ...target.properties, httpStatus } }];
    await assert.rejects(check(observed, pages), /TARGET_PRIOR_OBSERVATION_REQUIRED/);
  }
});

test('不在站点地图的登记页仍核验直接响应，重复观测去重，旧时间不代表恢复', async () => {
  const missing = await collect(404);
  const facts = await verified(missing);
  assert.equal(facts.httpStatus,404);
  assert.equal(facts.indexStatus,'indexed');
  assert.equal(facts.htmlSignalsMeasured,false);
  assert.equal(facts.canonicalOk,null);
  assert.equal(facts.hreflangOk,null);
  assert.deepEqual(await collect(404,{},missing,3),missing);
  const fresh = await collect(200,{},missing,4);
  assert.equal((await verified(fresh)).htmlSignalsMeasured,true);
  await assert.rejects(verifyRegisteredWebPageCrawl(missing, {objects:{queryAll:async () => [
    {...page,properties:{...page.properties,httpObservedAt:fresh.httpObservedAt,httpStatus:200}},
  ]}}),/STALE_RESPONSE/);
});

test('直接观测的 noindex 进入巡检源，去除指令不表示已收录', async () => {
  const noindex = await collect(200, {text:async () => '<meta name="robots" content="noindex">' +
    '<link rel="canonical" href="'+url+'"><link rel="alternate" hreflang="en" href="'+url+'">'});
  const observed = await verified(noindex);
  assert.equal(observed.indexStatus, 'noindex_intended');
  const prior = {objects:{queryAll:async () => [{...page, properties:{...page.properties,...observed}}]}};
  const missing = await collect(404, {}, noindex, 3);
  assert.equal((await verifyRegisteredWebPageCrawl(missing, prior)).indexStatus, 'noindex_intended');
  const restored = await collect(200, {}, missing, 4);
  assert.equal((await verifyRegisteredWebPageCrawl(restored, prior)).indexStatus, 'unknown');
});

test('旧快照、跳转、网络失败、未测、空响应及标签异常一律不得代替真实观测', async () => {
  assert.equal((await collect(0)).httpStatus, 0);
  assert.equal((await collect(503)).httpStatus, 503);
  for (const row of [await collect(0), await collect(503), await collect(404,{redirected:true}),
    await collect(404,{url:'https://other.invalid/'}),await collect(200,{text:async()=>''}),
    {...await collect(404),httpObservedAt:undefined}, {...await collect(200),canonicalOk:false},
    {...await collect(200),hreflangOk:false},{...await collect(404),canonicalOk:false}])
    await assert.rejects(verified(row));
});

test('未知页面、后登记别名、改名、伪造来源和 GSC 越权禁止摄入', async () => {
  const missing = await collect(404);
  for (const patch of [{id:'page-en-wrong'},{locale:'zh'},{name:'other'},{sourceSystem:'override'},
    {sourceId:'/different/'},{indexStatus:'indexed'}, {path:'/other/'},{dataScope:'executive_only'},
    {url:'https://bad@www.mandonothing.com/practice/http/'},{url:'https://other.invalid/practice/http/'}])
    await assert.rejects(verified({...missing,...patch}));
  const alias = { ref:{type:'WebPage',id:'page-en-alias'},properties:{...page.properties,id:'page-en-alias',recordedAt:'2026-01-01T00:00:00.000Z'} };
  await assert.rejects(verifyRegisteredWebPageCrawl({...missing,id:alias.ref.id},
    {objects:{queryAll:async () => [alias,page]}}),/UNREGISTERED_OWNER/);
});

test('handleSeoIndexRegression 在 404/htmlSignalsMeasured=false 时不以旧 HTML 误判 canonical，但仍保留非 indexed 告警', async () => {
  const edits = [];
  const creates = [];
  const makeCtx = (pageProps, existingDep = null) => ({
    now: '2026-12-22T02:00:00.000Z',
    objects: {
      queryAll: async () => [{ ref: page.ref, revision: 3, properties: { ...page.properties, ...pageProps } }],
    },
    edit: async (_ref, fn) => fn({
      read: async ref => ref.type === 'WebPage'
        ? { ref: page.ref, revision: 3, properties: { ...page.properties, ...pageProps } }
        : existingDep ? { ref, revision: 1, properties: existingDep } : (() => { throw Object.assign(new Error('NotFound'), { name: 'NotFound' }); })(),
      follow: async () => [],
      create: async (ref, props) => { creates.push({ ref, props }); },
      edit: async (ref, rev, patch) => { edits.push({ ref, rev, patch }); },
      link: async () => {},
    }),
  });
  // indexed + 404 + htmlSignalsMeasured=false + 历史 canonicalOk=false -> 不得误开也不得误关
  await handleSeoIndexRegression(
    { webPage: page.ref },
    makeCtx({ indexStatus: 'indexed', httpStatus: 404, htmlSignalsMeasured: false, canonicalOk: false }),
  );
  assert.equal(creates.length, 0);
  assert.equal(edits.length, 0);
  // not_indexed + 404 + htmlSignalsMeasured=false -> 仍应开单，且 canonicalOk 标注 unmeasured
  await handleSeoIndexRegression(
    { webPage: page.ref },
    makeCtx({ indexStatus: 'not_indexed', httpStatus: 404, htmlSignalsMeasured: false, canonicalOk: false }),
  );
  assert.equal(creates.length, 1);
  assert.match(creates[0].props.reason, /canonicalOk=unmeasured/);
});

test('registeredGscSyncPipeline v1.1.0 放行已登记退役页并继续阻断未登记与 /hyperframes/* 泄漏', async () => {
  const initial = structuredClone(SEO_GEO_PIPELINES);
  const next = registeredGscSyncPipeline();
  assert.equal(next.name, 'pipe-mdn-gsc-sync');
  assert.equal(next.version, '1.1.0');
  assert.deepEqual(SEO_GEO_PIPELINES, initial);
  const baseRow = {
    id: page.ref.id, name: 'HTTP', url, path: '/practice/http/', locale: 'en',
    indexStatus: 'crawled_not_indexed', inSitemap: false,
  };
  const okRetired = await verifyRegisteredWebPageGsc(baseRow, context);
  assert.equal(okRetired.id, page.ref.id);
  assert.equal('inSitemap' in okRetired, false);
  await assert.rejects(
    verifyRegisteredWebPageGsc({ ...baseRow, id: 'page-en-unregistered', url: 'https://www.mandonothing.com/leak/', path: '/leak/' }, context),
    /UNREGISTERED_LEAKED_URL/,
  );
  await assert.rejects(
    verifyRegisteredWebPageGsc({ ...baseRow, url: 'https://www.mandonothing.com/hyperframes/demo/', path: '/hyperframes/demo/', inSitemap: true }, context),
    /HYPERFRAMES_LEAK/,
  );
});
