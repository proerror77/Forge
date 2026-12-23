import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyRegisteredWebPageCrawl, verifyRegisteredWebPageGsc, handleSeoIndexRegression, deriveEditPolicies } from '../implementation.mjs';
import { crawlSiteInventory } from '../sync/extract-seo-geo-inputs.mjs';
import { registeredCrawlPipeline, registeredGscSyncPipeline, SEO_GEO_PIPELINES } from './activate-v080-seo-geo.mjs';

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
