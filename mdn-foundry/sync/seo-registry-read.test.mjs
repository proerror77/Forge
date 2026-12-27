import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { extractSeoGeoInputs, verifySeoSnapshot } from './extract-seo-geo-inputs.mjs';

const siteUrl = 'https://site.test/';
const gatewayUrl = 'https://gateway.test';
const token = 'sensitive-fixture';
const page = id => ({ ref: { type: 'WebPage', id }, properties: { id, url: siteUrl + id, path: '/' + id } });
const success = type => Response.json({ items: type === 'WebPage' ? [page('a')] : [] });

function fixture(t, query) {
  const homeDir = mkdtempSync(join(tmpdir(), 'seo-registry-'));
  const csv = join(homeDir, 'mdn_site_crawl.csv');
  writeFileSync(csv, 'prior');
  const requests = [];
  const options = {
    homeDir, outputDir: homeDir, siteUrl, gatewayUrl, token, skipGsc: true, skipGscQueries: true,
    skipFunnel: true, skipFeishuInquiries: true, skipIntentSignalSync: true,
    fetcher: async (url, init) => {
      requests.push({ url, init });
      assert.equal(url, gatewayUrl + '/ontology/query');
      return query(JSON.parse(init.body).query, init.signal);
    },
  };
  t.after(() => {
    assert.equal(readFileSync(csv, 'utf8'), 'prior');
    assert.ok(requests.every(r => r.url === gatewayUrl + '/ontology/query'));
  });
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  return { options, requests };
}

test('registry retries only the timed-out page, with at most two concurrent reads', async t => {
  let active = 0, peak = 0, attempts = 0;
  const { options, requests } = fixture(t, async ({ type, cursor }) => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (type !== 'WebPage') return success(type);
    if (!cursor) return Response.json({ items: [page('a')], nextCursor: 'next' });
    if (++attempts === 1) throw new DOMException(token, 'TimeoutError');
    return Response.json({ items: [page('b')] });
  });
  const result = await extractSeoGeoInputs({ ...options, dryRun: true, skipCrawl: true,
    ingestTsp: false, triggerPipelines: false });
  assert.equal(peak, 2);
  assert.equal(result.gateway.status, 'ok');
  assert.equal(result.gateway.webPagesLoaded, 2);
  const pages = requests.filter(r => JSON.parse(r.init.body).query.type === 'WebPage');
  assert.equal(pages.length, 3);
  assert.equal(pages[1].init.body, pages[2].init.body);
  assert.notEqual(pages[1].init.signal, pages[2].init.signal);
});

test('persistent timeout identifies the failed type and preserves prior inputs', async t => {
  let attempts = 0;
  const { options } = fixture(t, ({ type }) => {
    if (type !== 'Evidence') return success(type);
    attempts++;
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  });
  await assert.rejects(extractSeoGeoInputs(options), /complete WebPage registry: .*Evidence.*timeout/i);
  assert.equal(attempts, 2);
});

test('a second transient status stops pagination without replacing the old CSV', async t => {
  const { options, requests } = fixture(t, ({ type, cursor }) => {
    if (type !== 'WebPage') return success(type);
    if (!cursor) return Response.json({ items: [page('a')], nextCursor: 'next' });
    return new Response(token, { status: 503 });
  });
  await assert.rejects(extractSeoGeoInputs(options), /complete WebPage registry: .*WebPage.*HTTP 503$/);
  const queries = requests.map(r => JSON.parse(r.init.body).query);
  assert.deepEqual(queries.filter(q => q.type === 'WebPage').map(q => q.cursor), [undefined, 'next', 'next']);
});

test('body timeout retries with a fresh short attempt signal, under the original shared budget', async t => {
  const timers = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    const controller = new AbortController();
    timers.push({ ms, controller });
    return controller.signal;
  });
  let attempts = 0;
  const { options } = fixture(t, ({ type }, signal) => {
    const attempt = timers.at(-1);
    if (type !== 'WebPage' || ++attempts > 1) return success(type);
    return { ok: true, async json() {
      attempt.controller.abort(new DOMException(token, 'TimeoutError'));
      assert.equal(signal.aborted, true);
      throw new DOMException(token, 'AbortError');
    } };
  });
  const result = await extractSeoGeoInputs({ ...options, dryRun: true, skipCrawl: true,
    timeoutMs: 1234, ingestTsp: false, triggerPipelines: false });
  assert.equal(result.gateway.status, 'ok');
  assert.deepEqual(timers.map(t => t.ms), [180000, 1234, 1234, 1234, 1234, 1234]);
});

test('permanent, authentication, malformed and non-timeout abort failures are never retried', async t => {
  for (const failure of [
    ...[400, 401, 403, 429, 500].map(status => () => new Response(token, { status })),
    () => new Response(token), () => Response.json({ items: [], hasMore: true }),
    () => { throw new DOMException(token, 'AbortError'); },
    () => { throw new Error('timeout ' + token); },
  ]) {
    let attempts = 0;
    const { options } = fixture(t, ({ type }) => {
      if (type !== 'Opportunity') return success(type);
      attempts++;
      return failure();
    });
    await assert.rejects(extractSeoGeoInputs(options), error => {
      assert.match(error.message, /complete WebPage registry: .*Opportunity/);
      assert.ok(!error.message.includes(token));
      return true;
    });
    assert.equal(attempts, 1);
  }
});

test('snapshot verification retries 502/503/504 once and never retries inquiry collection', async t => {
  const failures = { Opportunity: 502, Evidence: 503, GrowthHypothesis: 504 };
  const seen = new Set();
  let inquiries = 0, active = 0, peak = 0;
  const { options, requests } = fixture(t, async ({ type }) => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (!failures[type] || seen.has(type)) return success(type);
    seen.add(type);
    return new Response(token, { status: failures[type] });
  });
  await assert.rejects(verifySeoSnapshot('funnel', { ...options, readInquiries: async () => {
    inquiries++;
    throw new DOMException('inquiry timeout', 'TimeoutError');
  } }), /inquiry timeout/);
  assert.equal(inquiries, 1);
  assert.equal(requests.length, 7);
  assert.equal(peak, 2);
  assert.ok(requests.every(r => r.init.redirect === 'error'));
});

test('one verification deadline covers all types and pages, including a pending response body', async t => {
  const timers = [];
  const budget = new AbortController();
  t.mock.method(AbortSignal, 'timeout', ms => {
    timers.push(ms);
    return ms === 60000 ? budget.signal : new AbortController().signal;
  });
  let inquiries = 0, attempts = 0;
  const { options } = fixture(t, ({ type, cursor }) => {
    if (type !== 'Opportunity') return success(type);
    attempts++;
    if (!cursor) return Response.json({ items: [page('a')], nextCursor: 'second' });
    return { ok: true, async json() {
      budget.abort(new DOMException(token, 'TimeoutError'));
      return { items: [] };
    } };
  });
  await assert.rejects(verifySeoSnapshot('funnel', { ...options, readInquiries: () => inquiries++ }),
    /Opportunity deadline exceeded/);
  assert.equal(inquiries, 0);
  assert.equal(attempts, 2);
  assert.equal(timers[0], 60000);
  assert.ok(timers.slice(1).every(ms => ms === 45000));
});

test('funnel-only failure preserves exact CRM bytes and prevents collection and forced triggers', async t => {
  const { options } = fixture(t, ({ type }) => type === 'Evidence'
    ? new Response(token, { status: 503 }) : success(type));
  const file = join(options.homeDir, 'mdn_crm_funnel_link.csv');
  const prior = Buffer.from('id,source\r\nold,历史\r\n');
  writeFileSync(file, prior);
  let inquiries = 0;
  const run = extractSeoGeoInputs({ ...options, skipCrawl: true, skipFunnel: false, forceTrigger: true,
    skipFeishuInquiries: false, websiteRepoDir: options.homeDir, env: {}, feishuConfigOverride: {},
    seoCrmConfigPath: join(options.homeDir, 'fixture.json'),
    feishuInquiriesFetcher: async () => { inquiries++; return []; } });
  await assert.rejects(run, /complete .*registry: .*Evidence.*HTTP 503/);
  assert.equal(inquiries, 0);
  assert.deepEqual(readFileSync(file), prior);
});

test('funnel-only explicit gateway skip remains available for offline fixtures', async t => {
  const { options, requests } = fixture(t, () => assert.fail('unexpected gateway request'));
  const result = await extractSeoGeoInputs({ ...options, skipCrawl: true, skipFunnel: false,
    skipGateway: true, forceTrigger: true });
  assert.equal(result.pipelineTrigger.reason, 'skip_gateway');
  assert.equal(result.csvChanges.crmFunnelLink.rows, 0);
  assert.equal(requests.length, 0);
});

test('verification rejects invalid object identities and aborts the sibling read', async t => {
  let pending;
  const { options, requests } = fixture(t, ({ type }, signal) => {
    if (type === 'Opportunity') return Response.json({ items: [page('wrong-type')] });
    if (type !== 'Evidence') return success(type);
    pending = signal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  await assert.rejects(verifySeoSnapshot('funnel', { ...options, readInquiries: () => assert.fail() }),
    /SEO 来源对象身份缺失或重复/);
  assert.equal(pending.aborted, true);
  assert.equal(requests.length, 3);
});
