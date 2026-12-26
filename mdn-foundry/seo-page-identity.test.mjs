import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { canonicalWebPages, register } from './implementation.mjs';
import {
  canonicalWebPages as extractorPages, crawlSiteInventory, deriveFallbackPageMeta,
  extractGscSync, extractSeoGeoInputs,
} from './sync/extract-seo-geo-inputs.mjs';

const siteUrl = 'https://www.mandonothing.com/';
const url = siteUrl + 'guides/ontology/';
const page = (id, extra) => ({
  ref: { type: 'WebPage', id }, revision: 3,
  properties: { id, url, path: '/guides/ontology/', locale: 'en', pageRole: 'decision_guide', ...extra },
});
const primary = page('page-en-guide-ontology', { recordedAt: '2026-12-01T00:00:00Z', indexStatus: 'indexed' });
const alias = page('page-en-guides-ontology', { indexStatus: 'unknown' });
const rows = [primary, alias];

test('Canonical list, KPI, eligibility and ingestion agree without destroying historical IDs', async () => {
  const original = structuredClone(rows);
  const handlers = register().handlers;
  for (const pages of [rows, [...rows].reverse()]) {
    const context = { objects: { queryAll: async ({ type }) => type === 'WebPage' ? pages : [], follow: async () => [] } };
    assert.deepEqual(canonicalWebPages(pages), [primary]);
    assert.deepEqual(extractorPages(pages), [primary]);
    const list = await handlers.get('ListWebPages')({}, context);
    assert.equal(list.total, 1);
    assert.equal(list.items[0].ref.id, primary.ref.id);
    assert.equal((await handlers.get('ListWebPages')({ indexStatus: 'unknown' }, context)).total, 0);
    const { kpis } = await handlers.get('GetSeoGeoOpsOverview')({ referenceTime: '2026-12-15T00:00:00Z' }, context);
    assert.deepEqual([kpis.totalWebPages, kpis.indexedCanonicalPages, kpis.coreCommercialAndDecisionPages], [1, 1, 1]);
    const canRegister = handlers.get('CanRegisterWebPage');
    assert.equal(await canRegister({ url, path: '/guides/ontology/', contentIdentity: 'architecture_guide' }, context), false);
    assert.equal(await canRegister({ url: siteUrl, path: '/', contentIdentity: 'brand_overview' }, context), true);
    const crawl = await crawlSiteInventory({
      siteUrl, existingWebPages: pages, fetcher: async u => new Response(u.endsWith('sitemap.xml')
        ? '<urlset><url><loc>' + url + '</loc></url></urlset>' : '<link rel="canonical" href="' + url + '">'),
    });
    assert.deepEqual(crawl.rows.map(r => r.id), [primary.ref.id]);
    const gsc = await extractGscSync({
      existingWebPages: pages, sitemapUrls: [url], skipUrlInspection: true,
      gscConfigOverride: { siteUrl, gscProperty: 'sc-domain:mandonothing.com' },
      tokenResolver: () => ({ ok: true, token: 'fixture' }),
      fetcher: async () => Response.json({ rows: [{ keys: [url], impressions: 4, clicks: 2, position: 3 }] }),
    });
    assert.deepEqual(gsc.rows.map(r => r.id), [primary.ref.id]);
  }
  assert.deepEqual(rows, original);
  assert.equal(deriveFallbackPageMeta(url).id, primary.ref.id);
  assert.equal(deriveFallbackPageMeta(siteUrl + 'zh/practice/').id, 'page-zh-practice-index');
});

test('Evidence HTTP 500 or incomplete page registry cannot replace an existing snapshot or trigger writes', async t => {
  const outputDir = mkdtempSync(join(tmpdir(), 'seo-identity-'));
  t.after(() => rmSync(outputDir, { recursive: true, force: true }));
  const file = join(outputDir, 'mdn_site_crawl.csv');
  writeFileSync(file, 'prior');
  await assert.rejects(extractSeoGeoInputs({ outputDir, dryRun: true, skipGateway: true }),
    /requires a complete WebPage registry/);
  assert.equal(readFileSync(file, 'utf8'), 'prior');
  for (const failure of ['Evidence', 'malformed', 'empty', 'stalled']) {
    const calls = [];
    await assert.rejects(extractSeoGeoInputs({
      outputDir, token: 'fixture', fetcher: async (u, init) => {
        calls.push(u);
        const { type } = JSON.parse(init.body).query;
        if (type === failure) return new Response('', { status: 500 });
        if (type !== 'WebPage') return Response.json({ items: [] });
        if (failure === 'malformed') return Response.json({});
        if (failure === 'stalled') return Response.json({ items: rows, nextCursor: 'x' });
        return Response.json({ items: failure === 'empty' ? [] : rows });
      },
    }), /requires a complete WebPage registry/);
    assert.ok(calls.every(u => u.endsWith('/ontology/query')));
    assert.equal(readFileSync(file, 'utf8'), 'prior');
  }
});

test('Production crawl and GSC hold new sitemap pages until registration, then use the assigned ID', async t => {
  const outputDir = mkdtempSync(join(tmpdir(), 'seo-registration-'));
  t.after(() => rmSync(outputDir, { recursive: true, force: true }));
  const next = siteUrl + 'guides/new/';
  const registry = [primary];
  const run = () => extractSeoGeoInputs({
    outputDir, statusFile: join(outputDir, 'status.json'), siteUrl, token: 'fixture',
    skipGscQueries: true, skipFunnel: true, skipFeishuInquiries: true,
    skipUrlInspection: true, ingestTsp: false, triggerPipelines: false,
    gscConfigOverride: { siteUrl, gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'fixture' }),
    fetcher: async (u, init) => {
      if (u.endsWith('/ontology/query')) return Response.json({
        items: JSON.parse(init.body).query.type === 'WebPage' ? registry : [],
      });
      if (u.endsWith('sitemap.xml')) return new Response('<urlset><url><loc>' + url +
        '</loc></url><url><loc>' + next + '</loc></url></urlset>');
      if (u.includes('/searchAnalytics/query')) return Response.json({
        rows: [url, next].map(key => ({ keys: [key], impressions: 3, clicks: 1, position: 3 })),
      });
      const html = '<link rel="canonical" href="' + u + '"><link rel="alternate" hreflang="en" href="' + u + '">';
      return Object.defineProperty(new Response(html, { headers: { 'content-type': 'text/html' } }), 'url', { value: u });
    },
  });
  const held = await run();
  for (const info of [held.siteCrawl, held.gsc]) {
    assert.deepEqual(info.pendingRegistration, ['/guides/new/']);
    assert.equal(info.rowsEmitted, 1);
  }
  assert.equal(held.siteCrawl.tspPointCount, 1);
  assert.equal(held.gsc.tspPointCount, 4);
  const snapshots = ['mdn_site_crawl.csv', 'mdn_gsc_sync.csv'].map(file => join(outputDir, file));
  for (const f of snapshots) assert.ok(!readFileSync(f, 'utf8').includes(next));
  const newPage = page('custom-new', { url: next, path: '/guides/new/', recordedAt: '2026-12-15T00:00:00Z' });
  registry.push(newPage);
  const accepted = await run();
  for (const info of [accepted.siteCrawl, accepted.gsc]) {
    assert.deepEqual(info.pendingRegistration, []);
    assert.equal(info.rowsEmitted, 2);
  }
  for (const f of snapshots) assert.match(readFileSync(f, 'utf8'), /^custom-new,/m);
});
