#!/usr/bin/env node
/**
 * MDNCompany v0.8.1 Read-Only SEO / GEO Upstream Pipeline Input Extractor
 *
 * Strictly READ-ONLY toward MDNCompany Ontology, mandonothing.com, and Google Search Console:
 *   - NEVER invokes any Ontology Action or mutates live gateway state.
 *   - Queries current WebPage, GrowthHypothesis, Opportunity, and Evidence snapshots via
 *     authorized read-only POST /ontology/query.
 *   - Crawls https://www.mandonothing.com (sitemap.xml + registered WebPage URLs) with
 *     bounded concurrency and timeouts to extract real HTTP status, latency, canonical,
 *     reciprocal hreflang, and robots indexability signals.
 *   - Queries Google Search Console Search Analytics (7d & 28d by page, read-only) using
 *     existing local read-only gcloud credentials (mandonothingpage watchwords.json config).
 *     CRITICAL INVARIANT: On GSC OAuth failure or missing credentials, NEVER fabricate 0 values
 *     or overwrite existing TSP — emits header-only 0-row mdn_gsc_sync.csv and records an
 *     explicit warning status in the sidecar status JSON (referencing dep-gsc-oauth).
 *   - Extracts website-inquiry CRM funnel attribution links from read-only Opportunity /
 *     Evidence records, writing header-only 0-row mdn_crm_funnel_link.csv cleanly when none exist.
 *   - Writes all 3 CSVs and sidecar status JSON atomically (temp file + rename) into
 *     $MDN_COMPANY_PIPELINE_INPUTS_DIR (default ~/.mdn-company/pipeline-inputs/).
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const GSC_API_BASE = 'https://www.googleapis.com/webmasters/v3';
const DEFAULT_SITE_URL = 'https://www.mandonothing.com/';
const DEFAULT_WEBSITE_REPO_DIR = join(homedir(), 'Documents', 'mandonothingpage');
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_TIMEOUT_MS = 12_000;

export const SITE_CRAWL_HEADERS = Object.freeze([
  'id', 'name', 'url', 'path', 'locale', 'pageRole', 'contentIdentity',
  'indexStatus', 'canonicalOk', 'hreflangOk', 'httpStatus', 'lastCrawlAt',
  'deployedSha', 'dataScope', 'http_latency_ms',
  'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
]);

export const GSC_SYNC_HEADERS = Object.freeze([
  'id', 'name', 'url', 'path', 'locale', 'pageRole', 'contentIdentity',
  'indexStatus', 'inSitemap', 'lastCrawlAt', 'dataScope',
  'gsc_impressions_7d', 'gsc_clicks_7d', 'gsc_avg_position_7d', 'gsc_impressions_28d',
  'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
]);

export const CRM_FUNNEL_HEADERS = Object.freeze([
  'id', 'name', 'kind', 'sourceRef', 'sourceVersion', 'occurredAt', 'recordedAt',
  'sourceSystem', 'sourceId', 'confirmationState', 'notes', 'matchedOpportunityId',
  'inquiryId', 'hypothesisId', 'landingPagePath', 'isTest', 'landingPageRegistered',
]);

export function csvCell(val) {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'string' ? val : String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatCsv(headers, rows) {
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map(h => csvCell(row[h])).join(','));
  }
  return lines.join('\n') + '\n';
}

export function writeFileAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  writeFileSync(tmpPath, content, 'utf8');
  renameSync(tmpPath, filePath);
}

export function writeCsvAtomic(filePath, headers, rows) {
  writeFileAtomic(filePath, formatCsv(headers, rows));
}

export function buildTspRef(sync, pageId, metricKey, unit) {
  return JSON.stringify({
    sync,
    seriesId: `${pageId}:${metricKey}`,
    valueKind: 'numeric',
    unit,
  });
}

export function normalizeCanonicalUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  parsed.hash = '';
  parsed.search = '';
  return parsed.href;
}

export function parseSitemapUrls(xmlText, siteOrigin) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const urls = [];
  for (const match of String(xmlText ?? '').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) {
    const raw = match[1].replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => entities[name]);
    try {
      const parsed = new URL(raw);
      if (siteOrigin && parsed.origin !== siteOrigin) continue;
      if (parsed.hash) continue;
      urls.push(parsed.href);
    } catch {
      // Ignore malformed sitemap entry
    }
  }
  return [...new Set(urls)];
}

function parseTagAttributes(tagText) {
  const attrs = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (const m of tagText.matchAll(attrRe)) {
    const key = m[1].toLowerCase();
    const val = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    attrs[key] = val;
  }
  return attrs;
}

export function parseHtmlSeoSignals(html, pageUrl) {
  const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(String(html ?? ''));
  const head = headMatch ? headMatch[1] : String(html ?? '').slice(0, 64_000);

  let canonicalHref = null;
  const hreflangs = [];
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = parseTagAttributes(m[0]);
    const relTokens = String(attrs.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    if (relTokens.includes('canonical') && attrs.href && !canonicalHref) {
      try {
        canonicalHref = new URL(attrs.href, pageUrl).href;
      } catch {
        canonicalHref = attrs.href;
      }
    }
    if (relTokens.includes('alternate') && attrs.hreflang && attrs.href) {
      try {
        hreflangs.push({
          hreflang: attrs.hreflang,
          href: new URL(attrs.href, pageUrl).href,
        });
      } catch {
        // Ignore unparseable hreflang URL
      }
    }
  }

  let robotsContent = '';
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = parseTagAttributes(m[0]);
    if (String(attrs.name ?? '').toLowerCase() === 'robots' && attrs.content) {
      robotsContent = attrs.content.toLowerCase();
      break;
    }
  }

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';

  const canonicalOk = Boolean(canonicalHref && canonicalHref === pageUrl);
  const noindex = /\bnoindex\b/i.test(robotsContent);

  return {
    title,
    canonicalHref,
    canonicalOk,
    hreflangs,
    robotsContent,
    noindex,
  };
}

export function evaluateHreflangReciprocity(crawlResultsByUrl) {
  const reciprocityByUrl = new Map();
  for (const [url, res] of crawlResultsByUrl.entries()) {
    if (res.httpStatus !== 200 || !Array.isArray(res.hreflangs) || res.hreflangs.length === 0) {
      reciprocityByUrl.set(url, false);
      continue;
    }
    const selfFound = res.hreflangs.some(link => link.href === url);
    if (!selfFound) {
      reciprocityByUrl.set(url, false);
      continue;
    }
    let allReciprocal = true;
    for (const link of res.hreflangs) {
      if (link.href === url) continue;
      const target = crawlResultsByUrl.get(link.href);
      if (!target || target.httpStatus !== 200 || !Array.isArray(target.hreflangs)) {
        allReciprocal = false;
        break;
      }
      const pointsBack = target.hreflangs.some(back => back.href === url);
      if (!pointsBack) {
        allReciprocal = false;
        break;
      }
    }
    reciprocityByUrl.set(url, allReciprocal);
  }
  return reciprocityByUrl;
}

export function deriveFallbackPageMeta(urlStr) {
  const parsed = new URL(urlStr);
  const path = parsed.pathname || '/';
  const isZh = path === '/zh' || path.startsWith('/zh/');
  const locale = isZh ? 'zh' : 'en';
  const cleanPath = path.replace(/^\/zh(?=\/|$)/, '') || '/';
  const slug = cleanPath === '/'
    ? 'home'
    : cleanPath.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();
  const id = `page-${locale}-${slug}`;
  let pageRole = 'p2_vertical';
  let contentIdentity = 'architecture_guide';
  if (cleanPath === '/') {
    pageRole = 'homepage';
    contentIdentity = 'brand_overview';
  } else if (cleanPath.startsWith('/guides/')) {
    pageRole = 'decision_guide';
    contentIdentity = cleanPath.includes('pilot')
      ? 'pilot_offer'
      : cleanPath.includes('feishu-crm')
        ? 'self_used_prod'
        : 'architecture_guide';
  } else if (cleanPath.startsWith('/services/') || cleanPath.startsWith('/ontology/')) {
    pageRole = 'p1_commercial';
    contentIdentity = cleanPath.startsWith('/services/') ? 'pilot_offer' : 'self_used_prod';
  } else if (cleanPath.startsWith('/about/') || cleanPath.startsWith('/privacy/') || cleanPath.startsWith('/terms/') || cleanPath.startsWith('/contact/')) {
    pageRole = 'about_legal';
    contentIdentity = cleanPath.startsWith('/contact/') ? 'pilot_offer' : 'brand_overview';
  } else if (cleanPath.startsWith('/hyperframes/')) {
    pageRole = 'embed_noindex';
    contentIdentity = 'internal_embed';
  } else if (cleanPath.startsWith('/practice/')) {
    pageRole = cleanPath.includes('website-inquiry-crm') || cleanPath.includes('ocean-freight')
      ? 'p1_commercial'
      : 'p2_vertical';
    contentIdentity = cleanPath.includes('website-inquiry-crm') ? 'self_used_prod' : 'workflow_demo';
  }
  return {
    id,
    name: `${slug} (${locale.toUpperCase()})`,
    url: parsed.href,
    path,
    locale,
    pageRole,
    contentIdentity,
    indexStatus: 'unknown',
    dataScope: 'public_safe',
  };
}

export function resolveOperatorToken({ token, homeDir } = {}) {
  if (typeof token === 'string' && token.trim().length > 0) return token.trim();
  for (const key of ['MDN_OPERATOR_TOKEN', 'FOUNDRY_DEV_TOKEN', 'EIGOS_DEV_TOKEN']) {
    if (typeof process.env[key] === 'string' && process.env[key].trim().length > 0) {
      return process.env[key].trim();
    }
  }
  const tokensPath = join(homeDir, 'tokens.json');
  if (existsSync(tokensPath)) {
    try {
      const parsed = JSON.parse(readFileSync(tokensPath, 'utf8'));
      const candidate = parsed?.tokens?.operator?.token ?? parsed?.tokens?.['sonic-operator']?.token;
      if (typeof candidate === 'string' && candidate.trim().length >= 16) {
        return candidate.trim();
      }
    } catch {
      // Fallback to env file
    }
  }
  const envPath = join(homeDir, 'env');
  if (existsSync(envPath)) {
    const raw = readFileSync(envPath, 'utf8');
    const match = raw.match(/^(?:FOUNDRY_DEV_TOKEN|EIGOS_DEV_TOKEN)=(.+)$/m);
    if (match?.[1]) return match[1].trim().replace(/^['"]|['"]$/g, '');
  }
  return null;
}

async function queryAllReadOnly(gatewayUrl, token, type, fetcher = fetch, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const items = [];
  let cursor;
  const base = gatewayUrl.replace(/\/+$/, '');
  for (let page = 0; page < 50; page += 1) {
    const res = await fetcher(`${base}/ontology/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: { type, limit: 100, ...(cursor ? { cursor } : {}) } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Read-only query ${type} failed: HTTP ${res.status}`);
    }
    const data = await res.json();
    const batch = Array.isArray(data.items) ? data.items : [];
    items.push(...batch);
    const next = data.nextCursor ?? data.cursor;
    if (!next || next === cursor || batch.length === 0) break;
    cursor = next;
  }
  return items;
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length || 1));
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

export async function crawlSiteInventory({
  siteUrl = DEFAULT_SITE_URL,
  existingWebPages = [],
  concurrency = DEFAULT_CONCURRENCY,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetcher = fetch,
  now = new Date(),
} = {}) {
  const origin = new URL(siteUrl).origin;
  const sitemapUrl = new URL('/sitemap.xml', origin).href;
  let sitemapUrls = [];
  let sitemapError = null;
  try {
    const res = await fetcher(sitemapUrl, {
      method: 'GET',
      headers: { Accept: 'application/xml,text/xml,*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Sitemap HTTP ${res.status}`);
    }
    const xml = await res.text();
    sitemapUrls = parseSitemapUrls(xml, origin);
  } catch (err) {
    sitemapError = err instanceof Error ? err.message : String(err);
  }

  const pageByUrl = new Map();
  const pageByPath = new Map();
  for (const row of existingWebPages) {
    const p = row?.properties ?? row;
    if (!p?.url) continue;
    pageByUrl.set(p.url, p);
    if (p.path) pageByPath.set(p.path, p);
  }

  const targetUrls = [...new Set([
    ...sitemapUrls,
    ...existingWebPages.map(r => (r?.properties ?? r)?.url).filter(Boolean),
  ])].sort();

  const crawledResults = await mapWithConcurrency(targetUrls, concurrency, async url => {
    const started = Date.now();
    try {
      const res = await fetcher(url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          Accept: 'text/html,application/xhtml+xml,*/*',
          'User-Agent': 'MDNCompany-SEO-Extractor/0.8.1 (+https://www.mandonothing.com/)',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const html = res.ok ? await res.text() : '';
      const latencyMs = Math.max(1, Date.now() - started);
      const signals = res.ok
        ? parseHtmlSeoSignals(html, url)
        : { title: '', canonicalHref: null, canonicalOk: false, hreflangs: [], robotsContent: '', noindex: false };
      return {
        url,
        httpStatus: res.status,
        latencyMs,
        ...signals,
        error: null,
      };
    } catch (err) {
      return {
        url,
        httpStatus: 0,
        latencyMs: Math.max(1, Date.now() - started),
        title: '',
        canonicalHref: null,
        canonicalOk: false,
        hreflangs: [],
        robotsContent: '',
        noindex: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  const crawlByUrl = new Map(crawledResults.map(r => [r.url, r]));
  const hreflangOkByUrl = evaluateHreflangReciprocity(crawlByUrl);
  const occurredAt = now.toISOString();
  const sourceVersion = `crawl:${occurredAt.slice(0, 10)}`;

  const rows = [];
  const tspPoints = [];
  let http200Count = 0;
  let canonicalOkCount = 0;
  let hreflangOkCount = 0;
  let errorCount = 0;

  for (const res of crawledResults) {
    const parsed = new URL(res.url);
    const existing = pageByUrl.get(res.url) ?? pageByPath.get(parsed.pathname);
    const meta = existing ?? deriveFallbackPageMeta(res.url);
    const hreflangOk = hreflangOkByUrl.get(res.url) ?? false;
    const indexStatus = res.noindex
      ? 'noindex_intended'
      : (existing?.indexStatus ?? meta.indexStatus ?? 'unknown');

    if (res.httpStatus === 200) http200Count += 1;
    if (res.canonicalOk) canonicalOkCount += 1;
    if (hreflangOk) hreflangOkCount += 1;
    if (res.error) errorCount += 1;

    rows.push({
      id: meta.id,
      name: existing?.name ?? (res.title || meta.name),
      url: res.url,
      path: existing?.path ?? parsed.pathname,
      locale: existing?.locale ?? meta.locale,
      pageRole: existing?.pageRole ?? meta.pageRole,
      contentIdentity: existing?.contentIdentity ?? meta.contentIdentity,
      indexStatus,
      canonicalOk: res.canonicalOk,
      hreflangOk,
      httpStatus: res.httpStatus || 503,
      // Preserve existing search-engine lastCrawlAt; NEVER conflate local HTTP probe with Googlebot crawl!
      lastCrawlAt: existing?.lastCrawlAt ?? '',
      // Preserve existing Action-owned deployedSha; omit when absent so pipeline does not fabricate one.
      deployedSha: existing?.deployedSha ?? '',
      dataScope: existing?.dataScope ?? 'public_safe',
      http_latency_ms: buildTspRef('mdn-site-crawl', meta.id, 'http_latency_ms', 'ms'),
      sourceSystem: 'pipe-mdn-site-crawl',
      sourceId: existing?.path ?? parsed.pathname,
      sourceVersion,
      occurredAt,
    });

    if (res.httpStatus > 0) {
      tspPoints.push({
        sync: 'mdn-site-crawl',
        datasource: 'WebPageSiteCrawlSource',
        seriesId: `${meta.id}:http_latency_ms`,
        points: [{ ts: occurredAt, value: res.latencyMs }],
      });
    }
  }

  return {
    sitemapUrls,
    sitemapError,
    rows,
    tspPoints,
    stats: {
      totalUrls: targetUrls.length,
      sitemapCount: sitemapUrls.length,
      http200Count,
      canonicalOkCount,
      hreflangOkCount,
      errorCount,
    },
  };
}

function loadGscConfig(websiteRepoDir) {
  const cfgPath = join(websiteRepoDir, 'data', 'seo', 'watchwords.json');
  let fileCfg = {};
  if (existsSync(cfgPath)) {
    try {
      fileCfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    } catch {
      fileCfg = {};
    }
  }
  return {
    siteUrl: process.env.MDN_SITE_URL || fileCfg.siteUrl || DEFAULT_SITE_URL,
    gscProperty: process.env.GSC_PROPERTY || fileCfg.gscProperty || 'sc-domain:mandonothing.com',
    gcloudConfigDir: process.env.GSC_GCLOUD_CONFIG_DIR || fileCfg.gcloudConfigDir || join(homedir(), '.config', 'gcloud-seo-rank-watch'),
    country: fileCfg.country ?? null,
    device: fileCfg.device ?? null,
  };
}

function resolveGscAccessToken(gscConfig) {
  if (process.env.GSC_ACCESS_TOKEN && process.env.GSC_ACCESS_TOKEN.trim()) {
    return { ok: true, token: process.env.GSC_ACCESS_TOKEN.trim(), source: 'env' };
  }
  if (!gscConfig.gcloudConfigDir || !existsSync(gscConfig.gcloudConfigDir)) {
    return {
      ok: false,
      error: `GSC gcloud config directory unavailable (${gscConfig.gcloudConfigDir || 'unset'})`,
    };
  }
  const res = spawnSync(
    'gcloud',
    ['auth', 'application-default', 'print-access-token'],
    {
      encoding: 'utf8',
      timeout: 20_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, CLOUDSDK_CONFIG: gscConfig.gcloudConfigDir },
    },
  );
  if (res.status !== 0 || !res.stdout?.trim()) {
    const stderrHint = String(res.stderr ?? '').trim().split('\n')[0]?.slice(0, 180) || 'no access token returned';
    return {
      ok: false,
      error: `GSC OAuth access token unavailable (dep-gsc-oauth): ${stderrHint}`,
    };
  }
  return { ok: true, token: res.stdout.trim(), source: 'gcloud_adc' };
}

function formatUtcDate(date) {
  return date.toISOString().slice(0, 10);
}

function buildGscDateRange(days, now) {
  // Use finalized Search Console window ending 3 days prior to avoid incomplete partial-day data
  const end = new Date(now.getTime() - 3 * 86400_000);
  const start = new Date(end.getTime() - (days - 1) * 86400_000);
  return { startDate: formatUtcDate(start), endDate: formatUtcDate(end) };
}

export async function extractGscSync({
  websiteRepoDir = DEFAULT_WEBSITE_REPO_DIR,
  existingWebPages = [],
  sitemapUrls = [],
  gscConfigOverride = null,
  tokenResolver = resolveGscAccessToken,
  fetcher = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = new Date(),
} = {}) {
  const gscConfig = { ...loadGscConfig(websiteRepoDir), ...(gscConfigOverride ?? {}) };
  const tokenRes = tokenResolver(gscConfig);
  if (!tokenRes?.ok || !tokenRes.token) {
    // CRITICAL INVARIANT: NEVER fabricate 0 values or overwrite existing TSP on OAuth failure!
    return {
      status: 'auth_unavailable',
      warning: tokenRes?.error ?? 'GSC OAuth credentials unavailable',
      dependencyId: 'dep-gsc-oauth',
      tspPreserved: true,
      rows: [],
      tspPoints: [],
      stats: {
        rowsEmitted: 0,
        measuredPages7d: 0,
        measuredPages28d: 0,
        unregisteredLeakedUrls: 0,
      },
    };
  }

  const endpoint = `${GSC_API_BASE}/sites/${encodeURIComponent(gscConfig.gscProperty)}/searchAnalytics/query`;
  const range7d = buildGscDateRange(7, now);
  const range28d = buildGscDateRange(28, now);

  async function queryAnalytics(range) {
    const res = await fetcher(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenRes.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        startDate: range.startDate,
        endDate: range.endDate,
        type: 'web',
        dataState: 'final',
        aggregationType: 'byPage',
        dimensions: ['page'],
        rowLimit: 1000,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      const err = new Error(`GSC searchAnalytics HTTP ${res.status}: ${String(msg).slice(0, 180)}`);
      err.httpStatus = res.status;
      throw err;
    }
    return Array.isArray(data.rows) ? data.rows : [];
  }

  let rows7d;
  let rows28d;
  try {
    [rows7d, rows28d] = await Promise.all([queryAnalytics(range7d), queryAnalytics(range28d)]);
  } catch (err) {
    // CRITICAL INVARIANT: On API/auth failure emit 0 rows and preserve existing TSP!
    const status = err?.httpStatus === 401 || err?.httpStatus === 403 ? 'auth_unavailable' : 'api_error';
    return {
      status,
      warning: err instanceof Error ? err.message : String(err),
      dependencyId: 'dep-gsc-oauth',
      tspPreserved: true,
      rows: [],
      tspPoints: [],
      stats: {
        rowsEmitted: 0,
        measuredPages7d: 0,
        measuredPages28d: 0,
        unregisteredLeakedUrls: 0,
      },
    };
  }

  const metrics7dByUrl = new Map();
  for (const r of rows7d) {
    const rawUrl = r?.keys?.[0];
    if (!rawUrl) continue;
    metrics7dByUrl.set(rawUrl, {
      impressions: Number(r.impressions ?? 0),
      clicks: Number(r.clicks ?? 0),
      position: Number.isFinite(r.position) ? Number(r.position.toFixed(2)) : null,
    });
  }
  const metrics28dByUrl = new Map();
  for (const r of rows28d) {
    const rawUrl = r?.keys?.[0];
    if (!rawUrl) continue;
    metrics28dByUrl.set(rawUrl, {
      impressions: Number(r.impressions ?? 0),
      clicks: Number(r.clicks ?? 0),
      position: Number.isFinite(r.position) ? Number(r.position.toFixed(2)) : null,
    });
  }

  const siteOrigin = new URL(gscConfig.siteUrl).origin;
  const pageByUrl = new Map();
  const pageByPath = new Map();
  for (const row of existingWebPages) {
    const p = row?.properties ?? row;
    if (!p?.url) continue;
    pageByUrl.set(p.url, p);
    if (p.path) pageByPath.set(p.path, p);
  }
  const sitemapSet = new Set(sitemapUrls);
  const occurredAt = now.toISOString();
  const sourceVersion = `gsc:${range28d.endDate}`;

  // Group raw URLs by normalized canonical URL so query-param variants never emit duplicate IDs
  const cleanUrlMap = new Map();
  const registerUrl = rawUrl => {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return;
    }
    const cleanUrl = normalizeCanonicalUrl(rawUrl);
    if (!cleanUrlMap.has(cleanUrl)) cleanUrlMap.set(cleanUrl, { parsed, rawUrls: [] });
    cleanUrlMap.get(cleanUrl).rawUrls.push(rawUrl);
  };
  for (const u of sitemapUrls) registerUrl(u);
  for (const r of existingWebPages) {
    const u = (r?.properties ?? r)?.url;
    if (u) registerUrl(u);
  }
  for (const u of metrics7dByUrl.keys()) registerUrl(u);
  for (const u of metrics28dByUrl.keys()) registerUrl(u);

  const csvRows = [];
  const tspPoints = [];
  let unregisteredLeakedUrls = 0;

  for (const cleanUrl of [...cleanUrlMap.keys()].sort()) {
    const { parsed, rawUrls } = cleanUrlMap.get(cleanUrl);
    const sameOrigin = parsed.origin === siteOrigin;
    const inSitemap = sameOrigin && (sitemapSet.size > 0 ? sitemapSet.has(cleanUrl) : pageByUrl.has(cleanUrl));
    const existing = sameOrigin ? (pageByUrl.get(cleanUrl) ?? pageByPath.get(parsed.pathname)) : null;
    const baseMeta = existing ?? deriveFallbackPageMeta(cleanUrl);
    const meta = sameOrigin
      ? baseMeta
      : {
          ...baseMeta,
          id: `page-alt-${parsed.hostname.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${baseMeta.id.replace(/^page-/, '')}`.slice(0, 150),
        };
    const m7 = rawUrls.map(u => metrics7dByUrl.get(u)).find(Boolean) ?? null;
    const m28 = rawUrls.map(u => metrics28dByUrl.get(u)).find(Boolean) ?? null;

    if (!inSitemap) unregisteredLeakedUrls += 1;

    csvRows.push({
      id: meta.id,
      name: existing?.name ?? meta.name,
      url: cleanUrl,
      path: existing?.path ?? parsed.pathname,
      locale: existing?.locale ?? meta.locale,
      pageRole: existing?.pageRole ?? meta.pageRole,
      contentIdentity: existing?.contentIdentity ?? meta.contentIdentity,
      // Preserve existing verified indexStatus; do NOT synthesize 'indexed' without URL Inspection verdict
      indexStatus: existing?.indexStatus ?? meta.indexStatus ?? 'unknown',
      inSitemap,
      lastCrawlAt: existing?.lastCrawlAt ?? '',
      dataScope: existing?.dataScope ?? 'public_safe',
      gsc_impressions_7d: inSitemap ? buildTspRef('mdn-gsc-sync', meta.id, 'gsc_impressions_7d', 'impressions') : '',
      gsc_clicks_7d: inSitemap ? buildTspRef('mdn-gsc-sync', meta.id, 'gsc_clicks_7d', 'clicks') : '',
      gsc_avg_position_7d: inSitemap ? buildTspRef('mdn-gsc-sync', meta.id, 'gsc_avg_position_7d', 'position') : '',
      gsc_impressions_28d: inSitemap ? buildTspRef('mdn-gsc-sync', meta.id, 'gsc_impressions_28d', 'impressions') : '',
      sourceSystem: 'pipe-mdn-gsc-sync',
      sourceId: existing?.path ?? parsed.pathname,
      sourceVersion,
      occurredAt,
    });

    // Only record numeric TSP points for sitemap-registered pages ACTUALLY observed in GSC (never zero-fill absent pages!)
    if (inSitemap && m7) {
      tspPoints.push(
        { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${meta.id}:gsc_impressions_7d`, points: [{ ts: occurredAt, value: m7.impressions }] },
        { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${meta.id}:gsc_clicks_7d`, points: [{ ts: occurredAt, value: m7.clicks }] },
      );
      if (m7.position !== null) {
        tspPoints.push({
          sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${meta.id}:gsc_avg_position_7d`, points: [{ ts: occurredAt, value: m7.position }],
        });
      }
    }
    if (inSitemap && m28) {
      tspPoints.push({
        sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${meta.id}:gsc_impressions_28d`, points: [{ ts: occurredAt, value: m28.impressions }],
      });
    }
  }

  return {
    status: 'measured',
    warning: null,
    dependencyId: 'dep-gsc-oauth',
    property: gscConfig.gscProperty,
    window7d: range7d,
    window28d: range28d,
    tspPreserved: true,
    rows: csvRows,
    tspPoints,
    stats: {
      rowsEmitted: csvRows.length,
      measuredPages7d: metrics7dByUrl.size,
      measuredPages28d: metrics28dByUrl.size,
      unregisteredLeakedUrls,
    },
  };
}

function parseFunnelAttributionFromEvidence(ev) {
  const p = ev?.properties ?? ev;
  if (!p) return null;
  const sourceRef = String(p.sourceRef ?? '');
  const sourceSystem = String(p.sourceSystem ?? '');
  const isFunnelRef = sourceRef.startsWith('growth-funnel:') || sourceRef.startsWith('website-inquiry:');
  const isFunnelSystem = ['pipe-mdn-crm-funnel-link', 'website_inquiry_crm', 'mandonothing_website'].includes(sourceSystem);
  if (!isFunnelRef && !isFunnelSystem) return null;

  let hypothesisId = '';
  let landingPagePath = '';
  const match = /^growth-funnel:([^:]+):(\/[^?\s#]*)$/.exec(sourceRef);
  if (match) {
    hypothesisId = match[1];
    landingPagePath = match[2];
  } else {
    const pathMatch = /(\/(?:zh\/)?(?:guides|services|ontology|practice|about|contact)\/[^\s,;)"]*)/.exec(String(p.notes ?? '') + ' ' + sourceRef);
    if (pathMatch) landingPagePath = pathMatch[1];
  }
  const inquiryId = String(p.sourceId ?? '').trim();
  return {
    id: p.id,
    name: p.name ?? `官网询盘归因 ${inquiryId || p.id}`,
    kind: p.kind ?? 'outreach_activity',
    sourceRef: sourceRef || `growth-funnel:${hypothesisId || 'organic'}:${landingPagePath || '/'}`,
    sourceVersion: p.sourceVersion ?? 'v1',
    occurredAt: p.occurredAt ?? p.recordedAt ?? '',
    recordedAt: p.recordedAt ?? p.occurredAt ?? '',
    sourceSystem: 'pipe-mdn-crm-funnel-link',
    sourceId: inquiryId || p.id,
    confirmationState: p.confirmationState ?? 'provisional',
    notes: p.notes ?? '',
    matchedOpportunityId: String(p.matchedOpportunityId ?? '').trim(),
    inquiryId,
    hypothesisId,
    landingPagePath,
    isTest: /\btest\b|测试单|inq_test/i.test(`${p.name ?? ''} ${inquiryId} ${p.notes ?? ''}`),
  };
}

export function extractCrmFunnelLinks({
  existingWebPages = [],
  existingOpportunities = [],
  existingEvidences = [],
  existingHypotheses = [],
  now = new Date(),
} = {}) {
  const registeredPaths = new Set(
    existingWebPages.map(r => (r?.properties ?? r)?.path).filter(Boolean),
  );
  const oppById = new Map(
    existingOpportunities.map(o => [o?.ref?.id ?? o?.properties?.id ?? o?.id, o?.properties ?? o]),
  );
  const activeHypIds = new Set(
    existingHypotheses.map(h => h?.ref?.id ?? h?.properties?.id ?? h?.id).filter(Boolean),
  );

  const rows = [];
  const seenInquiryIds = new Set();
  const occurredAt = now.toISOString();

  // 1. Existing funnel/website-inquiry Evidence records with matchedOpportunityId
  for (const ev of existingEvidences) {
    const parsed = parseFunnelAttributionFromEvidence(ev);
    if (!parsed) continue;
    if (!parsed.matchedOpportunityId || !oppById.has(parsed.matchedOpportunityId)) continue;
    if (parsed.inquiryId && seenInquiryIds.has(parsed.inquiryId)) continue;
    if (parsed.inquiryId) seenInquiryIds.add(parsed.inquiryId);
    rows.push({
      ...parsed,
      hypothesisId: parsed.hypothesisId && activeHypIds.has(parsed.hypothesisId) ? parsed.hypothesisId : parsed.hypothesisId,
      landingPageRegistered: Boolean(parsed.landingPagePath && registeredPaths.has(parsed.landingPagePath)),
    });
  }

  // 2. Opportunities directly sourced from website inquiry CRM (`inq_*` sourceId)
  for (const oppRow of existingOpportunities) {
    const p = oppRow?.properties ?? oppRow;
    const oppId = oppRow?.ref?.id ?? p?.id;
    if (!oppId) continue;
    const sourceId = String(p?.sourceId ?? '').trim();
    if (!/^inq_/i.test(sourceId)) continue;
    if (seenInquiryIds.has(sourceId)) continue;
    seenInquiryIds.add(sourceId);
    const notesText = `${p?.notes ?? ''} ${p?.nextAction ?? ''}`;
    const pathMatch = /(\/(?:zh\/)?(?:guides|services|ontology|practice|about|contact)\/[^\s,;)"]*)/.exec(notesText);
    const landingPagePath = pathMatch ? pathMatch[1] : '/';
    const isTest = /\btest\b|测试单|inq_test/i.test(`${p?.name ?? ''} ${sourceId} ${notesText}`);
    const digest = createHash('sha256').update(`${oppId}:${sourceId}`).digest('hex').slice(0, 12);
    rows.push({
      id: `ev-funnel-${digest}`,
      name: `官网询盘归因 ${sourceId} -> ${p?.name ?? oppId}`.slice(0, 500),
      kind: 'outreach_activity',
      sourceRef: `growth-funnel:organic:${landingPagePath}`,
      sourceVersion: `crm:${occurredAt.slice(0, 10)}`,
      occurredAt: p?.occurredAt ?? p?.recordedAt ?? occurredAt,
      recordedAt: p?.recordedAt ?? occurredAt,
      sourceSystem: 'pipe-mdn-crm-funnel-link',
      sourceId,
      confirmationState: p?.confirmationState ?? 'confirmed',
      notes: `Matched read-only CRM opportunity ${oppId} (${p?.stage ?? 'unknown'})`,
      matchedOpportunityId: oppId,
      inquiryId: sourceId,
      hypothesisId: '',
      landingPagePath,
      isTest,
      landingPageRegistered: registeredPaths.has(landingPagePath),
    });
  }

  return {
    rows,
    stats: {
      rowsEmitted: rows.length,
      registeredWebPagesChecked: registeredPaths.size,
      opportunitiesScanned: existingOpportunities.length,
      evidencesScanned: existingEvidences.length,
    },
  };
}

export async function extractSeoGeoInputs(options = {}) {
  const homeDir = resolve(options.homeDir ?? process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const outputDir = resolve(
    options.outputDir
      ?? process.env.MDN_COMPANY_PIPELINE_INPUTS_DIR
      ?? process.env.MDN_PIPELINE_INPUT_DIR
      ?? join(homeDir, 'pipeline-inputs'),
  );
  const stateDir = resolve(options.stateDir ?? join(homeDir, 'state'));
  const statusFile = resolve(options.statusFile ?? join(stateDir, 'seo-geo-extract-last-run.json'));
  const gatewayUrl = (options.gatewayUrl ?? process.env.MDN_GATEWAY_URL ?? 'http://127.0.0.1:4780').replace(/\/+$/, '');
  const siteUrl = options.siteUrl ?? process.env.MDN_SITE_URL ?? DEFAULT_SITE_URL;
  const websiteRepoDir = resolve(options.websiteRepoDir ?? process.env.MDN_WEBSITE_REPO_DIR ?? DEFAULT_WEBSITE_REPO_DIR);
  const concurrency = Number(options.concurrency ?? DEFAULT_CONCURRENCY);
  const timeoutMs = Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? new Date();

  const token = resolveOperatorToken({ token: options.token, homeDir });
  let existingWebPages = [];
  let existingOpportunities = [];
  let existingEvidences = [];
  let existingHypotheses = [];
  let gatewayReadStatus = 'ok';
  let gatewayWarning = null;

  if (!options.skipGateway && token) {
    try {
      [existingWebPages, existingOpportunities, existingEvidences, existingHypotheses] = await Promise.all([
        queryAllReadOnly(gatewayUrl, token, 'WebPage', fetcher, timeoutMs),
        queryAllReadOnly(gatewayUrl, token, 'Opportunity', fetcher, timeoutMs),
        queryAllReadOnly(gatewayUrl, token, 'Evidence', fetcher, timeoutMs),
        queryAllReadOnly(gatewayUrl, token, 'GrowthHypothesis', fetcher, timeoutMs),
      ]);
    } catch (err) {
      gatewayReadStatus = 'unavailable';
      gatewayWarning = err instanceof Error ? err.message : String(err);
    }
  } else if (!options.skipGateway) {
    gatewayReadStatus = 'no_token';
    gatewayWarning = 'No operator token resolved; proceeding with sitemap-only extraction';
  }

  mkdirSync(outputDir, { recursive: true });

  // 1. mdn_site_crawl.csv
  const crawlResult = options.skipCrawl
    ? { sitemapUrls: [], sitemapError: null, rows: [], tspPoints: [], stats: { totalUrls: 0, sitemapCount: 0, http200Count: 0, canonicalOkCount: 0, hreflangOkCount: 0, errorCount: 0 } }
    : await crawlSiteInventory({ siteUrl, existingWebPages, concurrency, timeoutMs, fetcher, now });

  const siteCrawlPath = join(outputDir, 'mdn_site_crawl.csv');
  writeCsvAtomic(siteCrawlPath, SITE_CRAWL_HEADERS, crawlResult.rows);

  // 2. mdn_gsc_sync.csv
  const gscResult = options.skipGsc
    ? { status: 'skipped', warning: 'Skipped via --skip-gsc', dependencyId: 'dep-gsc-oauth', tspPreserved: true, rows: [], tspPoints: [], stats: { rowsEmitted: 0, measuredPages7d: 0, measuredPages28d: 0, unregisteredLeakedUrls: 0 } }
    : await extractGscSync({
        websiteRepoDir,
        existingWebPages,
        sitemapUrls: crawlResult.sitemapUrls,
        gscConfigOverride: options.gscConfigOverride,
        tokenResolver: options.gscTokenResolver ?? resolveGscAccessToken,
        fetcher,
        timeoutMs,
        now,
      });

  const gscSyncPath = join(outputDir, 'mdn_gsc_sync.csv');
  writeCsvAtomic(gscSyncPath, GSC_SYNC_HEADERS, gscResult.rows);

  // 3. mdn_crm_funnel_link.csv
  const funnelResult = options.skipFunnel
    ? { rows: [], stats: { rowsEmitted: 0, registeredWebPagesChecked: existingWebPages.length, opportunitiesScanned: 0, evidencesScanned: 0 } }
    : extractCrmFunnelLinks({
        existingWebPages,
        existingOpportunities,
        existingEvidences,
        existingHypotheses,
        now,
      });

  const funnelPath = join(outputDir, 'mdn_crm_funnel_link.csv');
  writeCsvAtomic(funnelPath, CRM_FUNNEL_HEADERS, funnelResult.rows);

  const overallStatus =
    gscResult.status === 'auth_unavailable' || gscResult.status === 'api_error' || gatewayReadStatus !== 'ok'
      ? 'ok_with_warnings'
      : 'ok';

  const receipt = {
    schemaVersion: '1.0.0',
    extractor: 'mdn-seo-geo-extract',
    ontologyVersion: '0.8.1',
    readOnly: true,
    status: overallStatus,
    extractedAt: now.toISOString(),
    outputDir,
    files: {
      siteCrawl: siteCrawlPath,
      gscSync: gscSyncPath,
      crmFunnelLink: funnelPath,
    },
    gateway: {
      url: gatewayUrl,
      status: gatewayReadStatus,
      warning: gatewayWarning,
      webPagesLoaded: existingWebPages.length,
      opportunitiesLoaded: existingOpportunities.length,
      hypothesesLoaded: existingHypotheses.length,
    },
    siteCrawl: {
      siteUrl,
      sitemapError: crawlResult.sitemapError,
      ...crawlResult.stats,
      rowsEmitted: crawlResult.rows.length,
      tspPointCount: crawlResult.tspPoints.length,
    },
    gsc: {
      status: gscResult.status,
      warning: gscResult.warning,
      dependencyId: gscResult.dependencyId,
      property: gscResult.property ?? null,
      window7d: gscResult.window7d ?? null,
      window28d: gscResult.window28d ?? null,
      tspPreserved: gscResult.tspPreserved,
      ...gscResult.stats,
      tspPointCount: gscResult.tspPoints.length,
    },
    crmFunnel: {
      ...funnelResult.stats,
    },
    tspPoints: {
      httpLatencyMs: crawlResult.tspPoints,
      gsc: gscResult.tspPoints,
    },
  };

  writeFileAtomic(statusFile, JSON.stringify(receipt, null, 2) + '\n');
  return receipt;
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--output-dir') opts.outputDir = argv[++i];
    else if (a === '--state-dir') opts.stateDir = argv[++i];
    else if (a === '--status-file') opts.statusFile = argv[++i];
    else if (a === '--home') opts.homeDir = argv[++i];
    else if (a === '--gateway-url') opts.gatewayUrl = argv[++i];
    else if (a === '--site-url') opts.siteUrl = argv[++i];
    else if (a === '--website-repo') opts.websiteRepoDir = argv[++i];
    else if (a === '--token') opts.token = argv[++i];
    else if (a === '--concurrency') opts.concurrency = Number(argv[++i]);
    else if (a === '--timeout-ms') opts.timeoutMs = Number(argv[++i]);
    else if (a === '--skip-gsc') opts.skipGsc = true;
    else if (a === '--skip-crawl') opts.skipCrawl = true;
    else if (a === '--skip-funnel') opts.skipFunnel = true;
    else if (a === '--skip-gateway') opts.skipGateway = true;
    else if (a === '--help' || a === '-h') {
      console.log([
        'Usage: node mdn-foundry/sync/extract-seo-geo-inputs.mjs [options]',
        '  --output-dir <dir>     Target directory for mdn_*.csv (default $MDN_COMPANY_PIPELINE_INPUTS_DIR or ~/.mdn-company/pipeline-inputs)',
        '  --state-dir <dir>      Directory for sidecar status JSON (default ~/.mdn-company/state)',
        '  --status-file <path>   Explicit sidecar status JSON file path',
        '  --gateway-url <url>    Read-only MDNCompany Gateway URL (default http://127.0.0.1:4780)',
        '  --site-url <url>       Target website origin (default https://www.mandonothing.com/)',
        '  --website-repo <dir>   Local mandonothingpage repo dir for watchwords.json GSC config',
        '  --concurrency <n>      Bounded crawl concurrency (default 6)',
        '  --timeout-ms <ms>      Per-request timeout in ms (default 12000)',
        '  --skip-gsc             Skip GSC query (writes header-only 0-row mdn_gsc_sync.csv)',
        '  --skip-crawl           Skip live HTTP crawl',
        '  --skip-funnel          Skip CRM funnel link extraction',
      ].join('\n'));
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  const receipt = await extractSeoGeoInputs(opts);
  const { tspPoints: _omitFullPoints, ...compactSummary } = receipt;
  console.log(JSON.stringify(compactSummary, null, 2));
}
