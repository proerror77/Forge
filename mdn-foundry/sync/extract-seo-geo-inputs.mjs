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
 *   - Queries Google Search Console Search Analytics (7d & 28d by page, read-only) AND
 *     GSC URL Inspection (`urlInspection/index:inspect`, read-only with bounded concurrency,
 *     per-request timeout, retry on 429/5xx, and time-budget cap) using existing local
 *     read-only gcloud credentials (mandonothingpage watchwords.json config) to populate
 *     accurate WebPage `indexStatus` and ISO8601 `lastCrawlAt` in `mdn_gsc_sync.csv`.
 *     CRITICAL INVARIANTS:
 *     1. On GSC OAuth or Search Analytics failure, NEVER fabricate 0 values or overwrite
 *        existing TSP — emits header-only 0-row mdn_gsc_sync.csv and records an explicit
 *        warning status in the sidecar status JSON (referencing dep-gsc-oauth).
 *     2. On partial or total URL Inspection failure, NEVER fail Search Analytics extraction
 *        or wipe TSP — degrades cleanly per-URL (preserving verified status, falling back
 *        safely to positive Search Analytics impression evidence or `unknown`, without
 *        corrupting or fabricating `lastCrawlAt`) and records structured counters + warnings.
 *     3. `/hyperframes/*` and unregistered leaked URLs remain strictly isolated (`inSitemap=false`,
 *        excluded from URL Inspection, never promoted to `indexed`, zero TSP refs).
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
import {
  ingestFoundryTimeSeries,
  resolveGatewayOperatorToken,
  sanitizeSecret,
  triggerFoundryPipelines,
  writeCsvIfChanged,
} from './foundry-pipeline-trigger.mjs';

const GSC_API_BASE = 'https://www.googleapis.com/webmasters/v3';
const GSC_URL_INSPECTION_ENDPOINT = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';
const DEFAULT_SITE_URL = 'https://www.mandonothing.com/';
const DEFAULT_WEBSITE_REPO_DIR = join(homedir(), 'Documents', 'mandonothingpage');
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_URL_INSPECTION_CONCURRENCY = 4;
const DEFAULT_URL_INSPECTION_TIMEOUT_MS = 25_000;
const DEFAULT_URL_INSPECTION_MAX_RETRIES = 2;
const DEFAULT_URL_INSPECTION_RETRY_BASE_MS = 1_000;
const DEFAULT_URL_INSPECTION_RETRY_MAX_MS = 5_000;
const DEFAULT_URL_INSPECTION_BUDGET_MS = 240_000;
const MAX_URL_INSPECTION_WARNINGS = 10;

export const VALID_WEBPAGE_INDEX_STATUSES = Object.freeze([
  'indexed',
  'discovered_not_indexed',
  'crawled_not_indexed',
  'unknown',
  'noindex_intended',
  'unmeasured',
]);

const VERIFIED_INDEX_STATUSES = new Set([
  'indexed',
  'discovered_not_indexed',
  'crawled_not_indexed',
  'noindex_intended',
]);

export const SITE_CRAWL_HEADERS = Object.freeze([
  'id', 'name', 'url', 'path', 'locale', 'pageRole', 'contentIdentity',
  'indexStatus', 'canonicalOk', 'hreflangOk', 'httpStatus',
  'dataScope', 'http_latency_ms',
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

function parseCsvRecords(csvText) {
  const text = String(csvText ?? '');
  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      records.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      records.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }
  if (records.length < 2) return [];
  const headers = records[0];
  const out = [];
  for (let r = 1; r < records.length; r += 1) {
    const cols = records[r];
    if (cols.length === 1 && cols[0] === '') continue;
    const obj = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]] = cols[c] ?? '';
    }
    out.push(obj);
  }
  return out;
}

function loadPreviousCsvRowsById(csvPath) {
  const map = new Map();
  if (!csvPath || !existsSync(csvPath)) return map;
  try {
    const rows = parseCsvRecords(readFileSync(csvPath, 'utf8'));
    for (const row of rows) {
      if (row.id) map.set(row.id, row);
    }
  } catch {
    // Ignore unreadable/corrupt prior CSV; fresh crawl will overwrite atomically
  }
  return map;
}

const SITE_CRAWL_SEMANTIC_FIELDS = Object.freeze([
  'id', 'name', 'url', 'path', 'locale', 'pageRole', 'contentIdentity',
  'indexStatus', 'canonicalOk', 'hreflangOk', 'httpStatus',
  'dataScope', 'http_latency_ms', 'sourceSystem', 'sourceId',
]);

function siteCrawlSemanticKey(row) {
  return JSON.stringify(SITE_CRAWL_SEMANTIC_FIELDS.map(field => String(row?.[field] ?? '')));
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
  return resolveGatewayOperatorToken({ token, homeDir, env: process.env });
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

/**
 * 巡检只判断页面是否主动 noindex；是否已被收录由 GSC 负责（WebPage.indexStatus 的来源优先级为 GSC、巡检）。
 * 不用 unmeasured：那个值会触发 GSC 授权过期的自动化。
 */
export function siteCrawlIndexStatus(res) {
  return res?.noindex ? 'noindex_intended' : 'unknown';
}

export async function crawlSiteInventory({
  siteUrl = DEFAULT_SITE_URL,
  existingWebPages = [],
  previousRowsById = null,
  previousCsvPath = null,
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
  const observedAt = now.toISOString();
  const defaultSourceVersion = `crawl:${observedAt.slice(0, 10)}`;
  const prevById = previousRowsById instanceof Map
    ? previousRowsById
    : loadPreviousCsvRowsById(previousCsvPath);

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
    const indexStatus = siteCrawlIndexStatus(res);

    if (res.httpStatus === 200) http200Count += 1;
    if (res.canonicalOk) canonicalOkCount += 1;
    if (hreflangOk) hreflangOkCount += 1;
    if (res.error) errorCount += 1;

    const baseRow = {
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
      // lastCrawlAt 归 GSC，deployedSha 归部署回读（ConfirmWebPageDeployment）：巡检不写这两个字段。
      dataScope: existing?.dataScope ?? 'public_safe',
      http_latency_ms: buildTspRef('mdn-site-crawl', meta.id, 'http_latency_ms', 'ms'),
      sourceSystem: 'pipe-mdn-site-crawl',
      sourceId: existing?.path ?? parsed.pathname,
    };

    const semanticKey = siteCrawlSemanticKey(baseRow);
    const prevRow = prevById.get(baseRow.id);
    let rowSourceVersion = defaultSourceVersion;
    let rowOccurredAt = observedAt;
    if (prevRow && siteCrawlSemanticKey(prevRow) === semanticKey && prevRow.occurredAt) {
      rowSourceVersion = prevRow.sourceVersion || defaultSourceVersion;
      rowOccurredAt = prevRow.occurredAt;
    } else if (
      existing?.occurredAt &&
      existing.name === baseRow.name &&
      existing.url === baseRow.url &&
      existing.path === baseRow.path &&
      existing.locale === baseRow.locale &&
      existing.pageRole === baseRow.pageRole &&
      existing.contentIdentity === baseRow.contentIdentity &&
      existing.indexStatus === baseRow.indexStatus &&
      existing.canonicalOk === baseRow.canonicalOk &&
      existing.hreflangOk === baseRow.hreflangOk &&
      existing.httpStatus === baseRow.httpStatus &&
      (existing.dataScope ?? 'public_safe') === baseRow.dataScope
    ) {
      rowSourceVersion = existing.sourceVersion || `crawl:${String(existing.occurredAt).slice(0, 10)}`;
      rowOccurredAt = existing.occurredAt;
    }

    rows.push({
      ...baseRow,
      sourceVersion: rowSourceVersion,
      occurredAt: rowOccurredAt,
    });

    if (res.httpStatus > 0) {
      tspPoints.push({
        sync: 'mdn-site-crawl',
        datasource: 'WebPageSiteCrawlSource',
        seriesId: `${meta.id}:http_latency_ms`,
        points: [{ ts: observedAt, value: res.latencyMs }],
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

function defaultSleep(ms) {
  return new Promise(resolveTimer => setTimeout(resolveTimer, Math.max(0, ms)));
}

function isHyperframesPath(pathname) {
  return /^\/hyperframes(?:\/|$)/.test(String(pathname ?? ''));
}

function sanitizeErrorMessage(err, secretToken = '') {
  let msg = err instanceof Error ? err.message : String(err ?? 'unknown error');
  if (secretToken && msg.includes(secretToken)) {
    msg = msg.split(secretToken).join('[REDACTED]');
  }
  return msg.replace(/\s+/g, ' ').trim().slice(0, 180) || 'unknown error';
}

function parseRetryAfterMs(headerVal, maxDelayMs, nowMsFn = () => Date.now()) {
  if (!headerVal) return null;
  const trimmed = String(headerVal).trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    return Math.min(maxDelayMs, Math.max(0, Number(trimmed) * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(maxDelayMs, Math.max(0, dateMs - nowMsFn()));
  }
  return null;
}

function sanitizeWebPageIndexStatus(raw, fallback = 'unknown') {
  return VALID_WEBPAGE_INDEX_STATUSES.includes(raw) ? raw : fallback;
}

function disambiguateCollidingRowId(baseId, cleanUrl, takenIds) {
  if (!takenIds.has(baseId)) return baseId;
  const hash = createHash('sha256').update(cleanUrl).digest('hex').slice(0, 8);
  const prefix = String(baseId).slice(0, 136);
  let candidate = `${prefix}-var-${hash}`;
  let suffix = 2;
  while (takenIds.has(candidate)) {
    candidate = `${prefix.slice(0, 130)}-var-${hash}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function gscPropertyCoversUrl(property, rawUrl) {
  if (typeof property !== 'string' || !property.trim() || typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return false;
  }
  const trimmedProp = property.trim();
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (/^sc-domain:/i.test(trimmedProp)) {
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    const domain = trimmedProp.slice('sc-domain:'.length).trim().toLowerCase().replace(/\.$/, '');
    if (!domain || /[\s/:@]/.test(domain)) return false;
    return host === domain || host.endsWith(`.${domain}`);
  }
  let propUrl;
  try {
    propUrl = new URL(trimmedProp);
  } catch {
    return false;
  }
  if (propUrl.protocol !== 'http:' && propUrl.protocol !== 'https:') {
    return false;
  }
  if (propUrl.search || propUrl.hash) {
    return false;
  }
  if (parsed.origin !== propUrl.origin) {
    return false;
  }
  const propPath = propUrl.pathname || '/';
  if (propPath === '/') return true;
  if (propPath.endsWith('/')) {
    return parsed.pathname.startsWith(propPath);
  }
  return parsed.pathname === propPath || parsed.pathname.startsWith(`${propPath}/`);
}

export function parseValidIsoTimestamp(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(trimmed);
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  if (hour > 23 || minute > 59 || second > 59) return '';
  if (match[8] !== 'Z') {
    const tzHour = Number(match[10]);
    const tzMinute = Number(match[11]);
    if (tzHour > 23 || tzMinute > 59) return '';
  }
  const calCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calCheck.getUTCFullYear() !== year ||
    calCheck.getUTCMonth() + 1 !== month ||
    calCheck.getUTCDate() !== day
  ) {
    return '';
  }
  if (!Number.isFinite(Date.parse(trimmed))) return '';
  return trimmed;
}

/**
 * Maps GSC URL Inspection `indexStatusResult` onto the strict MDNCompany
 * `WebPage.indexStatus` enum (`indexed`, `discovered_not_indexed`,
 * `crawled_not_indexed`, `unknown`, `noindex_intended`, `unmeasured`).
 * Returns `null` when the payload has no usable verdict (`VERDICT_UNSPECIFIED` / missing).
 */
export function mapGscUrlInspectionToIndexStatus(
  indexStatusResult,
  { pageRole = null, existingIndexStatus = null } = {},
) {
  if (!indexStatusResult || typeof indexStatusResult !== 'object') {
    return null;
  }
  const verdict = String(indexStatusResult.verdict ?? '').trim().toUpperCase();
  if (!verdict || verdict === 'VERDICT_UNSPECIFIED') {
    return null;
  }

  const coverageRaw = String(indexStatusResult.coverageState ?? '').trim();
  const coverage = coverageRaw.toLowerCase();
  const indexingState = String(indexStatusResult.indexingState ?? '').trim().toUpperCase();
  const pageFetchState = String(indexStatusResult.pageFetchState ?? '').trim().toUpperCase();
  const hasCrawlTime = Boolean(parseValidIsoTimestamp(indexStatusResult.lastCrawlTime));

  if (verdict === 'PASS') {
    return 'indexed';
  }

  if (verdict === 'PARTIAL') {
    if (
      (/\bindexed\b/.test(coverage) && !/\bnot\s+indexed\b/.test(coverage)) ||
      (coverageRaw.includes('编入索引') && !coverageRaw.includes('尚未编入索引') && !coverageRaw.includes('未编入索引'))
    ) {
      return 'indexed';
    }
  }

  const isNoindex =
    indexingState === 'BLOCKED_BY_META_TAG' ||
    indexingState === 'BLOCKED_BY_HTTP_HEADER' ||
    /\bnoindex\b/i.test(coverageRaw);

  if (isNoindex) {
    if (verdict === 'NEUTRAL' || pageRole === 'embed_noindex' || existingIndexStatus === 'noindex_intended') {
      return 'noindex_intended';
    }
    return hasCrawlTime || pageFetchState === 'SUCCESSFUL' ? 'crawled_not_indexed' : 'unknown';
  }

  if (
    (/\bdiscovered\b/.test(coverage) && /\bnot\s+indexed\b/.test(coverage)) ||
    (coverageRaw.includes('已发现') && coverageRaw.includes('尚未编入索引'))
  ) {
    return 'discovered_not_indexed';
  }

  if (
    (/\bcrawled\b/.test(coverage) && /\bnot\s+indexed\b/.test(coverage)) ||
    (coverageRaw.includes('已抓取') && coverageRaw.includes('尚未编入索引'))
  ) {
    return 'crawled_not_indexed';
  }

  if (
    coverage.includes('unknown to google') ||
    coverageRaw.includes('不知道该网址')
  ) {
    return 'unknown';
  }

  if (verdict === 'NEUTRAL' || verdict === 'FAIL' || verdict === 'PARTIAL') {
    // MDNCompany WebPage.indexStatus enum has no 'excluded' literal; map non-indexed
    // excluded/error states onto crawled_not_indexed when crawled, else unknown.
    if (hasCrawlTime || pageFetchState === 'SUCCESSFUL') {
      return 'crawled_not_indexed';
    }
    return 'unknown';
  }

  return null;
}

function emptyStatusBreakdown() {
  return {
    indexed: 0,
    discovered_not_indexed: 0,
    crawled_not_indexed: 0,
    unknown: 0,
    noindex_intended: 0,
    unmeasured: 0,
  };
}

function buildSkippedUrlInspectionSummary(warning = null) {
  return {
    status: 'skipped',
    targetUrls: 0,
    inspected: 0,
    failed: 0,
    retries: 0,
    indexed: 0,
    nonIndexed: 0,
    withLastCrawlAt: 0,
    invalidLastCrawlTime: 0,
    degradedFromExisting: 0,
    degradedFromImpressions: 0,
    degradedToUnknown: 0,
    statusBreakdown: emptyStatusBreakdown(),
    durationMs: 0,
    warnings: warning ? [warning] : [],
  };
}

export async function inspectGscUrls({
  urls = [],
  siteUrl = DEFAULT_SITE_URL,
  gscProperty = '',
  token = '',
  fetcher = fetch,
  concurrency = DEFAULT_URL_INSPECTION_CONCURRENCY,
  timeoutMs = DEFAULT_URL_INSPECTION_TIMEOUT_MS,
  maxRetries = DEFAULT_URL_INSPECTION_MAX_RETRIES,
  retryBaseDelayMs = DEFAULT_URL_INSPECTION_RETRY_BASE_MS,
  retryMaxDelayMs = DEFAULT_URL_INSPECTION_RETRY_MAX_MS,
  budgetMs = DEFAULT_URL_INSPECTION_BUDGET_MS,
  languageCode = 'en-US',
  sleepFn = defaultSleep,
  nowMsFn = () => Date.now(),
} = {}) {
  const startedAt = nowMsFn();
  const targetList = [...new Set(urls.filter(Boolean))];
  const resultsByUrl = new Map();

  if (targetList.length === 0) {
    return {
      status: 'skipped',
      targetUrls: 0,
      inspected: 0,
      failed: 0,
      retries: 0,
      invalidLastCrawlTime: 0,
      durationMs: Math.max(0, nowMsFn() - startedAt),
      warnings: [],
      resultsByUrl,
    };
  }

  if (!gscProperty || !gscPropertyCoversUrl(gscProperty, siteUrl)) {
    const warning = `GSC property (${gscProperty || 'unset'}) does not cover siteUrl (${siteUrl}); URL Inspection skipped`;
    for (const url of targetList) {
      resultsByUrl.set(url, { url, ok: false, reason: 'property_mismatch', error: warning });
    }
    return {
      status: 'unavailable',
      targetUrls: targetList.length,
      inspected: 0,
      failed: targetList.length,
      retries: 0,
      invalidLastCrawlTime: 0,
      durationMs: Math.max(0, nowMsFn() - startedAt),
      warnings: [warning],
      resultsByUrl,
    };
  }

  const effectiveBudgetMs = Math.max(1_000, Number.isFinite(budgetMs) ? budgetMs : DEFAULT_URL_INSPECTION_BUDGET_MS);
  const deadline = startedAt + effectiveBudgetMs;
  const effectiveTimeoutMs = Math.max(250, Number.isFinite(timeoutMs) ? timeoutMs : DEFAULT_URL_INSPECTION_TIMEOUT_MS);
  const effectiveConcurrency = Math.max(1, Number.isFinite(concurrency) ? Math.floor(concurrency) : DEFAULT_URL_INSPECTION_CONCURRENCY);
  const effectiveMaxRetries = Math.max(0, Number.isFinite(maxRetries) ? Math.floor(maxRetries) : DEFAULT_URL_INSPECTION_MAX_RETRIES);
  const effectiveRetryBaseMs = Math.max(0, Number.isFinite(retryBaseDelayMs) ? retryBaseDelayMs : DEFAULT_URL_INSPECTION_RETRY_BASE_MS);
  const effectiveRetryMaxMs = Math.max(effectiveRetryBaseMs, Number.isFinite(retryMaxDelayMs) ? retryMaxDelayMs : DEFAULT_URL_INSPECTION_RETRY_MAX_MS);

  let retries = 0;
  let invalidLastCrawlTime = 0;
  const rawWarnings = [];

  const outcomes = await mapWithConcurrency(targetList, effectiveConcurrency, async url => {
    let parsedUrl;
    try {
      parsedUrl = new URL(url);
    } catch {
      return { url, ok: false, reason: 'invalid_url', error: 'Invalid inspection URL' };
    }
    if (parsedUrl.hash || !gscPropertyCoversUrl(gscProperty, url)) {
      return { url, ok: false, reason: 'property_mismatch', error: 'URL not covered by configured GSC property' };
    }

    for (let attempt = 0; attempt <= effectiveMaxRetries; attempt += 1) {
      const remainingMs = deadline - nowMsFn();
      if (remainingMs <= 0) {
        return { url, ok: false, reason: 'budget_exceeded', error: 'URL Inspection time budget exceeded' };
      }

      const reqTimeoutMs = Math.max(100, Math.min(effectiveTimeoutMs, remainingMs));
      try {
        const res = await fetcher(GSC_URL_INSPECTION_ENDPOINT, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            inspectionUrl: url,
            siteUrl: gscProperty,
            languageCode,
          }),
          signal: AbortSignal.timeout(reqTimeoutMs),
        });

        const text = await res.text();
        let data = {};
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          data = {};
        }

        if (!res.ok) {
          const retryable = res.status === 429 || (res.status >= 500 && res.status <= 599);
          const apiMsg = data?.error?.message || `HTTP ${res.status}`;
          const errMsg = sanitizeErrorMessage(`GSC urlInspection HTTP ${res.status}: ${apiMsg}`, token);
          if (retryable && attempt < effectiveMaxRetries) {
            const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'), effectiveRetryMaxMs, nowMsFn);
            const backoffMs = Math.min(effectiveRetryMaxMs, effectiveRetryBaseMs * (2 ** attempt));
            const delayMs = retryAfterMs ?? backoffMs;
            if (deadline - nowMsFn() > delayMs + 250) {
              retries += 1;
              if (delayMs > 0) await sleepFn(delayMs);
              continue;
            }
          }
          const reason = res.status === 429
            ? 'rate_limited'
            : (res.status === 401 || res.status === 403 ? 'auth_error' : 'http_error');
          return { url, ok: false, httpStatus: res.status, reason, error: errMsg };
        }

        const indexStatusResult = data?.inspectionResult?.indexStatusResult;
        const probeStatus = mapGscUrlInspectionToIndexStatus(indexStatusResult);
        if (!probeStatus) {
          return {
            url,
            ok: false,
            reason: 'missing_verdict',
            error: 'URL Inspection returned no usable index verdict',
          };
        }

        const rawLastCrawlTime = indexStatusResult?.lastCrawlTime;
        const lastCrawlAt = parseValidIsoTimestamp(rawLastCrawlTime);
        const hasInvalidLastCrawlTime =
          rawLastCrawlTime !== null &&
          rawLastCrawlTime !== undefined &&
          String(rawLastCrawlTime).trim() !== '' &&
          !lastCrawlAt;
        if (hasInvalidLastCrawlTime) {
          invalidLastCrawlTime += 1;
          rawWarnings.push(`${parsedUrl.pathname}: ignored invalid lastCrawlTime (${sanitizeErrorMessage(rawLastCrawlTime, token)})`);
        }

        return {
          url,
          ok: true,
          verdict: indexStatusResult.verdict,
          coverageState: indexStatusResult.coverageState ?? null,
          indexingState: indexStatusResult.indexingState ?? null,
          pageFetchState: indexStatusResult.pageFetchState ?? null,
          lastCrawlTime: rawLastCrawlTime ?? null,
          lastCrawlAt,
          googleCanonical: indexStatusResult.googleCanonical ?? null,
          indexStatusResult,
        };
      } catch (err) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        const errMsg = sanitizeErrorMessage(err, token);
        if (attempt < effectiveMaxRetries) {
          const delayMs = Math.min(effectiveRetryMaxMs, effectiveRetryBaseMs * (2 ** attempt));
          if (deadline - nowMsFn() > delayMs + 250) {
            retries += 1;
            if (delayMs > 0) await sleepFn(delayMs);
            continue;
          }
        }
        return {
          url,
          ok: false,
          reason: isTimeout ? 'timeout' : 'network_error',
          error: isTimeout ? `URL Inspection timeout (${reqTimeoutMs}ms)` : errMsg,
        };
      }
    }

    return { url, ok: false, reason: 'retry_exhausted', error: 'URL Inspection retries exhausted' };
  });

  let inspected = 0;
  let failed = 0;
  for (const outcome of outcomes) {
    resultsByUrl.set(outcome.url, outcome);
    if (outcome.ok) {
      inspected += 1;
    } else {
      failed += 1;
      let pathLabel = outcome.url;
      try {
        pathLabel = new URL(outcome.url).pathname;
      } catch {
        // keep raw url
      }
      rawWarnings.push(`${pathLabel}: ${outcome.error}`);
    }
  }

  const warnings = rawWarnings.slice(0, MAX_URL_INSPECTION_WARNINGS);
  if (rawWarnings.length > MAX_URL_INSPECTION_WARNINGS) {
    warnings.push(`... and ${rawWarnings.length - MAX_URL_INSPECTION_WARNINGS} more URL Inspection warning(s)`);
  }

  const status = failed === 0
    ? 'measured'
    : (inspected > 0 ? 'partial' : 'unavailable');

  return {
    status,
    targetUrls: targetList.length,
    inspected,
    failed,
    retries,
    invalidLastCrawlTime,
    durationMs: Math.max(0, nowMsFn() - startedAt),
    warnings,
    resultsByUrl,
  };
}

export async function extractGscSync({
  websiteRepoDir = DEFAULT_WEBSITE_REPO_DIR,
  siteUrl = null,
  existingWebPages = [],
  sitemapUrls = [],
  gscConfigOverride = null,
  tokenResolver = resolveGscAccessToken,
  fetcher = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  skipUrlInspection = false,
  urlInspectionConcurrency = DEFAULT_URL_INSPECTION_CONCURRENCY,
  urlInspectionTimeoutMs = DEFAULT_URL_INSPECTION_TIMEOUT_MS,
  urlInspectionMaxRetries = DEFAULT_URL_INSPECTION_MAX_RETRIES,
  urlInspectionRetryBaseDelayMs = DEFAULT_URL_INSPECTION_RETRY_BASE_MS,
  urlInspectionRetryMaxDelayMs = DEFAULT_URL_INSPECTION_RETRY_MAX_MS,
  urlInspectionBudgetMs = DEFAULT_URL_INSPECTION_BUDGET_MS,
  sleepFn = defaultSleep,
  nowMsFn = () => Date.now(),
  now = new Date(),
} = {}) {
  const gscConfig = {
    ...loadGscConfig(websiteRepoDir),
    ...(siteUrl ? { siteUrl } : {}),
    ...(gscConfigOverride ?? {}),
  };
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
      urlInspection: buildSkippedUrlInspectionSummary('Skipped: GSC OAuth credentials unavailable'),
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
      const err = new Error(`GSC searchAnalytics HTTP ${res.status}: ${sanitizeErrorMessage(msg, tokenRes.token)}`);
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
      warning: sanitizeErrorMessage(err, tokenRes.token),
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
      urlInspection: buildSkippedUrlInspectionSummary(`Skipped: Search Analytics ${status}`),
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
  const observedAt = now.toISOString();
  const rowOccurredAt = `${range28d.endDate}T23:59:59Z`;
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

  const sortedCleanUrls = [...cleanUrlMap.keys()].sort();
  const inspectionTargetUrls = [];
  const rowDescriptors = [];
  const canonicalReservedIds = new Set();

  for (const cleanUrl of sortedCleanUrls) {
    const { parsed, rawUrls } = cleanUrlMap.get(cleanUrl);
    const sameOrigin = parsed.origin === siteOrigin;
    const inSitemap = sameOrigin && !isHyperframesPath(parsed.pathname) && (sitemapSet.size > 0 ? sitemapSet.has(cleanUrl) : pageByUrl.has(cleanUrl));
    const existing = sameOrigin ? (pageByUrl.get(cleanUrl) ?? pageByPath.get(parsed.pathname)) : null;
    const baseMeta = existing ?? deriveFallbackPageMeta(cleanUrl);
    const meta = sameOrigin
      ? baseMeta
      : {
          ...baseMeta,
          id: `page-alt-${parsed.hostname.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${baseMeta.id.replace(/^page-/, '')}`.slice(0, 150),
        };
    if (inSitemap) {
      inspectionTargetUrls.push(cleanUrl);
      canonicalReservedIds.add(meta.id);
    }
    rowDescriptors.push({ cleanUrl, parsed, rawUrls, sameOrigin, inSitemap, existing, meta });
  }

  const inspection = skipUrlInspection
    ? {
        status: 'skipped',
        targetUrls: inspectionTargetUrls.length,
        inspected: 0,
        failed: 0,
        retries: 0,
        invalidLastCrawlTime: 0,
        durationMs: 0,
        warnings: ['Skipped via --skip-url-inspection'],
        resultsByUrl: new Map(),
      }
    : await inspectGscUrls({
        urls: inspectionTargetUrls,
        siteUrl: gscConfig.siteUrl,
        gscProperty: gscConfig.gscProperty,
        token: tokenRes.token,
        fetcher,
        concurrency: urlInspectionConcurrency,
        timeoutMs: urlInspectionTimeoutMs,
        maxRetries: urlInspectionMaxRetries,
        retryBaseDelayMs: urlInspectionRetryBaseDelayMs,
        retryMaxDelayMs: urlInspectionRetryMaxDelayMs,
        budgetMs: urlInspectionBudgetMs,
        sleepFn,
        nowMsFn,
      });

  const csvRows = [];
  const tspPoints = [];
  const emittedIds = new Set();
  const nonCanonicalTakenIds = new Set(canonicalReservedIds);
  let unregisteredLeakedUrls = 0;
  let inspectedIndexedCount = 0;
  let inspectedNonIndexedCount = 0;
  let withLastCrawlAtCount = 0;
  let degradedFromExisting = 0;
  let degradedFromImpressions = 0;
  let degradedToUnknown = 0;
  const statusBreakdown = emptyStatusBreakdown();

  for (const descriptor of rowDescriptors) {
    const { cleanUrl, parsed, rawUrls, inSitemap, existing, meta } = descriptor;
    const isCanonicalInspectable = inSitemap;
    const rowId = inSitemap
      ? disambiguateCollidingRowId(meta.id, cleanUrl, emittedIds)
      : disambiguateCollidingRowId(meta.id, cleanUrl, nonCanonicalTakenIds);
    emittedIds.add(rowId);
    nonCanonicalTakenIds.add(rowId);

    const m7 = rawUrls.map(u => metrics7dByUrl.get(u)).find(Boolean) ?? null;
    const m28 = rawUrls.map(u => metrics28dByUrl.get(u)).find(Boolean) ?? null;
    const hasPositiveImpressions = rawUrls.some(
      u => (metrics7dByUrl.get(u)?.impressions ?? 0) > 0 || (metrics28dByUrl.get(u)?.impressions ?? 0) > 0,
    );

    if (!inSitemap) unregisteredLeakedUrls += 1;

    const existingStatus = sanitizeWebPageIndexStatus(existing?.indexStatus, null);
    const fallbackStatus = existingStatus ?? sanitizeWebPageIndexStatus(meta.indexStatus, 'unknown');
    const inspected = inspection.resultsByUrl.get(cleanUrl) ?? null;

    let indexStatus;
    let lastCrawlAt;

    if (inspected?.ok) {
      const mapped = mapGscUrlInspectionToIndexStatus(inspected.indexStatusResult, {
        pageRole: existing?.pageRole ?? meta.pageRole,
        existingIndexStatus: existingStatus,
      });
      indexStatus = sanitizeWebPageIndexStatus(mapped, fallbackStatus);
      if (indexStatus === 'indexed') inspectedIndexedCount += 1;
      else inspectedNonIndexedCount += 1;
      // Populate validated ISO8601 lastCrawlAt from GSC URL Inspection; leave empty when absent.
      lastCrawlAt = inspected.lastCrawlAt || '';
    } else if (isCanonicalInspectable && inspected && !inspected.ok) {
      // Graceful per-URL degradation on URL Inspection failure: preserve verified existing status,
      // fall back safely to positive Search Analytics impression evidence or 'unknown',
      // and NEVER fabricate or corrupt lastCrawlAt.
      if (existingStatus && VERIFIED_INDEX_STATUSES.has(existingStatus)) {
        indexStatus = existingStatus;
        degradedFromExisting += 1;
      } else if (hasPositiveImpressions) {
        indexStatus = 'indexed';
        degradedFromImpressions += 1;
      } else {
        indexStatus = fallbackStatus;
        degradedToUnknown += 1;
      }
      lastCrawlAt = parseValidIsoTimestamp(existing?.lastCrawlAt);
    } else if (isCanonicalInspectable && skipUrlInspection) {
      if (existingStatus && VERIFIED_INDEX_STATUSES.has(existingStatus)) {
        indexStatus = existingStatus;
      } else if (hasPositiveImpressions) {
        indexStatus = 'indexed';
      } else {
        indexStatus = fallbackStatus;
      }
      lastCrawlAt = parseValidIsoTimestamp(existing?.lastCrawlAt);
    } else {
      // Isolated unregistered / leaked URL (e.g. /hyperframes/*): never synthesize 'indexed' or fabricate lastCrawlAt.
      indexStatus = fallbackStatus;
      lastCrawlAt = parseValidIsoTimestamp(existing?.lastCrawlAt);
    }

    indexStatus = sanitizeWebPageIndexStatus(indexStatus, 'unknown');

    if (isCanonicalInspectable && Object.hasOwn(statusBreakdown, indexStatus)) {
      statusBreakdown[indexStatus] += 1;
    }
    if (isCanonicalInspectable && lastCrawlAt) {
      withLastCrawlAtCount += 1;
    }

    csvRows.push({
      id: rowId,
      name: existing?.name ?? meta.name,
      url: cleanUrl,
      path: existing?.path ?? parsed.pathname,
      locale: existing?.locale ?? meta.locale,
      pageRole: existing?.pageRole ?? meta.pageRole,
      contentIdentity: existing?.contentIdentity ?? meta.contentIdentity,
      indexStatus,
      inSitemap,
      lastCrawlAt,
      dataScope: existing?.dataScope ?? 'public_safe',
      gsc_impressions_7d: inSitemap ? buildTspRef('mdn-gsc-sync', rowId, 'gsc_impressions_7d', 'impressions') : '',
      gsc_clicks_7d: inSitemap ? buildTspRef('mdn-gsc-sync', rowId, 'gsc_clicks_7d', 'clicks') : '',
      gsc_avg_position_7d: inSitemap ? buildTspRef('mdn-gsc-sync', rowId, 'gsc_avg_position_7d', 'position') : '',
      gsc_impressions_28d: inSitemap ? buildTspRef('mdn-gsc-sync', rowId, 'gsc_impressions_28d', 'impressions') : '',
      sourceSystem: 'pipe-mdn-gsc-sync',
      sourceId: existing?.path ?? parsed.pathname,
      sourceVersion,
      occurredAt: rowOccurredAt,
    });

    // Only record numeric TSP points for sitemap-registered pages ACTUALLY observed in GSC (never zero-fill absent pages!)
    if (inSitemap && m7) {
      tspPoints.push(
        { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${rowId}:gsc_impressions_7d`, points: [{ ts: observedAt, value: m7.impressions }] },
        { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${rowId}:gsc_clicks_7d`, points: [{ ts: observedAt, value: m7.clicks }] },
      );
      if (m7.position !== null) {
        tspPoints.push({
          sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${rowId}:gsc_avg_position_7d`, points: [{ ts: observedAt, value: m7.position }],
        });
      }
    }
    if (inSitemap && m28) {
      tspPoints.push({
        sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${rowId}:gsc_impressions_28d`, points: [{ ts: observedAt, value: m28.impressions }],
      });
    }
  }

  const urlInspectionSummary = {
    status: inspection.status,
    targetUrls: inspection.targetUrls,
    inspected: inspection.inspected,
    failed: inspection.failed,
    retries: inspection.retries,
    indexed: inspectedIndexedCount,
    nonIndexed: inspectedNonIndexedCount,
    withLastCrawlAt: withLastCrawlAtCount,
    invalidLastCrawlTime: inspection.invalidLastCrawlTime,
    degradedFromExisting,
    degradedFromImpressions,
    degradedToUnknown,
    statusBreakdown,
    durationMs: inspection.durationMs,
    warnings: inspection.warnings,
  };

  const inspectionWarning = inspection.failed > 0
    ? `GSC URL Inspection ${inspection.status}: ${inspection.failed}/${inspection.targetUrls} URL(s) failed; degraded cleanly per-URL without affecting Search Analytics or TSP`
    : (inspection.invalidLastCrawlTime > 0
        ? `GSC URL Inspection ignored ${inspection.invalidLastCrawlTime} invalid lastCrawlTime value(s)`
        : null);

  return {
    status: 'measured',
    warning: inspectionWarning,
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
    urlInspection: urlInspectionSummary,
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
    const landingPageRegistered = registeredPaths.has(landingPagePath);
    const rowName = `官网询盘归因 ${sourceId} -> ${p?.name ?? oppId}`.slice(0, 500);
    const rowNotes = `Matched read-only CRM opportunity ${oppId} (${p?.stage ?? 'unknown'})`;
    const confirmationState = p?.confirmationState ?? 'confirmed';
    const contentVersion = createHash('sha256')
      .update(JSON.stringify([oppId, sourceId, rowName, rowNotes, confirmationState, landingPagePath, isTest, landingPageRegistered]))
      .digest('hex')
      .slice(0, 12);
    rows.push({
      id: `ev-funnel-${digest}`,
      name: rowName,
      kind: 'outreach_activity',
      sourceRef: `growth-funnel:organic:${landingPagePath}`,
      sourceVersion: `crm:${contentVersion}`,
      occurredAt: p?.occurredAt ?? p?.recordedAt ?? '',
      recordedAt: p?.recordedAt ?? p?.occurredAt ?? '',
      sourceSystem: 'pipe-mdn-crm-funnel-link',
      sourceId,
      confirmationState,
      notes: rowNotes,
      matchedOpportunityId: oppId,
      inquiryId: sourceId,
      hypothesisId: '',
      landingPagePath,
      isTest,
      landingPageRegistered,
    });
  }

  rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));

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
      gatewayWarning = sanitizeSecret(err, token);
    }
  } else if (!options.skipGateway) {
    gatewayReadStatus = 'no_token';
    gatewayWarning = 'No operator token resolved; proceeding with sitemap-only extraction';
  }

  const dryRun = Boolean(options.dryRun);
  const ingestTsp = options.ingestTsp !== false;
  const triggerPipelines = options.triggerPipelines !== false;
  const forceTrigger = Boolean(options.forceTrigger);
  const tspConcurrency = options.tspConcurrency ?? 4;

  mkdirSync(outputDir, { recursive: true });

  // 1. mdn_site_crawl.csv
  const siteCrawlPath = join(outputDir, 'mdn_site_crawl.csv');
  const crawlResult = options.skipCrawl
    ? { sitemapUrls: [], sitemapError: null, rows: [], tspPoints: [], stats: { totalUrls: 0, sitemapCount: 0, http200Count: 0, canonicalOkCount: 0, hreflangOkCount: 0, errorCount: 0 } }
    : await crawlSiteInventory({
        siteUrl,
        existingWebPages,
        previousCsvPath: siteCrawlPath,
        concurrency,
        timeoutMs,
        fetcher,
        now,
      });

  const siteCrawlWrite = options.skipCrawl
    ? { path: siteCrawlPath, changed: false, skipped: true, rows: 0 }
    : writeCsvIfChanged(siteCrawlPath, SITE_CRAWL_HEADERS, crawlResult.rows);

  // 2. mdn_gsc_sync.csv
  const gscSyncPath = join(outputDir, 'mdn_gsc_sync.csv');
  const gscResult = options.skipGsc
    ? {
        status: 'skipped',
        warning: 'Skipped via --skip-gsc',
        dependencyId: 'dep-gsc-oauth',
        tspPreserved: true,
        rows: [],
        tspPoints: [],
        stats: { rowsEmitted: 0, measuredPages7d: 0, measuredPages28d: 0, unregisteredLeakedUrls: 0 },
        urlInspection: buildSkippedUrlInspectionSummary('Skipped via --skip-gsc'),
      }
    : await extractGscSync({
        websiteRepoDir,
        siteUrl: options.siteUrl,
        existingWebPages,
        sitemapUrls: crawlResult.sitemapUrls,
        gscConfigOverride: options.gscConfigOverride,
        tokenResolver: options.gscTokenResolver ?? resolveGscAccessToken,
        fetcher,
        timeoutMs,
        skipUrlInspection: Boolean(options.skipUrlInspection),
        urlInspectionConcurrency: options.urlInspectionConcurrency,
        urlInspectionTimeoutMs: options.urlInspectionTimeoutMs,
        urlInspectionMaxRetries: options.urlInspectionMaxRetries,
        urlInspectionRetryBaseDelayMs: options.urlInspectionRetryBaseDelayMs,
        urlInspectionRetryMaxDelayMs: options.urlInspectionRetryMaxDelayMs,
        urlInspectionBudgetMs: options.urlInspectionBudgetMs,
        sleepFn: options.sleepFn,
        nowMsFn: options.nowMsFn,
        now,
      });

  const gscSyncWrite = options.skipGsc
    ? { path: gscSyncPath, changed: false, skipped: true, rows: 0 }
    : writeCsvIfChanged(gscSyncPath, GSC_SYNC_HEADERS, gscResult.rows);

  // 3. mdn_crm_funnel_link.csv
  const funnelPath = join(outputDir, 'mdn_crm_funnel_link.csv');
  const funnelResult = options.skipFunnel
    ? { rows: [], stats: { rowsEmitted: 0, registeredWebPagesChecked: existingWebPages.length, opportunitiesScanned: 0, evidencesScanned: 0 } }
    : extractCrmFunnelLinks({
        existingWebPages,
        existingOpportunities,
        existingEvidences,
        existingHypotheses,
        now,
      });

  const funnelWrite = options.skipFunnel
    ? { path: funnelPath, changed: false, skipped: true, rows: 0 }
    : writeCsvIfChanged(funnelPath, CRM_FUNNEL_HEADERS, funnelResult.rows);

  // 4. Native Foundry TimeSeries ingestion (`POST /ontology/services/ingest_time_series`)
  //    CRITICAL INVARIANT: ONLY ingest real observed points; NEVER zero-fill unmeasured pages
  //    or ingest GSC points when GSC status !== 'measured' (e.g. OAuth failure / API error).
  const observedGscTspPoints = gscResult.status === 'measured' ? (gscResult.tspPoints ?? []) : [];
  const allTspEntries = [
    ...(crawlResult.tspPoints ?? []),
    ...observedGscTspPoints,
  ];
  let tspIngest;
  if (options.skipGateway) {
    tspIngest = {
      status: 'skipped',
      reason: 'skip_gateway',
      seriesAttempted: allTspEntries.length,
      seriesSucceeded: 0,
      seriesFailed: 0,
      pointsIngested: 0,
      errors: [],
    };
  } else if (!ingestTsp) {
    tspIngest = {
      status: 'skipped',
      reason: 'tsp_ingest_disabled',
      seriesAttempted: allTspEntries.length,
      seriesSucceeded: 0,
      seriesFailed: 0,
      pointsIngested: 0,
      errors: [],
    };
  } else {
    tspIngest = await ingestFoundryTimeSeries({
      gatewayUrl,
      token,
      seriesEntries: allTspEntries,
      fetcher,
      concurrency: tspConcurrency,
      timeoutMs: options.tspTimeoutMs ?? timeoutMs,
      dryRun,
    });
  }

  // 5. Immediate native Foundry D1 `run_pipeline` trigger in exact dependency order
  const pipelinesToTrigger = [];
  if (!options.skipCrawl && (siteCrawlWrite.changed || forceTrigger)) {
    pipelinesToTrigger.push('pipe-mdn-site-crawl');
  }
  if (!options.skipGsc && (gscSyncWrite.changed || forceTrigger)) {
    pipelinesToTrigger.push('pipe-mdn-gsc-sync');
  }
  if (!options.skipFunnel && (funnelWrite.changed || forceTrigger)) {
    pipelinesToTrigger.push('pipe-mdn-crm-funnel-link');
  }

  let pipelineTrigger;
  if (options.skipGateway) {
    pipelineTrigger = {
      status: 'skipped',
      reason: 'skip_gateway',
      triggered: [],
      skipped: pipelinesToTrigger,
      errors: [],
    };
  } else if (!triggerPipelines) {
    pipelineTrigger = {
      status: 'skipped',
      reason: 'trigger_disabled',
      triggered: [],
      skipped: pipelinesToTrigger,
      errors: [],
    };
  } else {
    pipelineTrigger = await triggerFoundryPipelines({
      gatewayUrl,
      token,
      pipelineNames: pipelinesToTrigger,
      fetcher,
      timeoutMs: options.pipelineTimeoutMs ?? Math.max(timeoutMs, 30_000),
      dryRun,
    });
  }

  const urlInspectionDegraded =
    gscResult.urlInspection?.status === 'partial' ||
    gscResult.urlInspection?.status === 'unavailable' ||
    (gscResult.urlInspection?.invalidLastCrawlTime ?? 0) > 0;
  const tspIngestDegraded =
    tspIngest.status === 'partial' || tspIngest.status === 'error';
  const pipelineTriggerDegraded =
    pipelineTrigger.status === 'partial' || pipelineTrigger.status === 'error';

  const overallStatus =
    gscResult.status === 'auth_unavailable' ||
    gscResult.status === 'api_error' ||
    urlInspectionDegraded ||
    tspIngestDegraded ||
    pipelineTriggerDegraded ||
    gatewayReadStatus !== 'ok'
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
    csvChanges: {
      siteCrawl: siteCrawlWrite,
      gscSync: gscSyncWrite,
      crmFunnelLink: funnelWrite,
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
      urlInspection: gscResult.urlInspection ?? buildSkippedUrlInspectionSummary(),
    },
    crmFunnel: {
      ...funnelResult.stats,
    },
    tspIngest,
    pipelineTrigger,
    tspPoints: {
      httpLatencyMs: crawlResult.tspPoints,
      gsc: gscResult.tspPoints,
    },
  };

  writeFileAtomic(statusFile, JSON.stringify(receipt, null, 2) + '\n');
  return receipt;
}

export function parseCliArgs(argv) {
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
    else if (a === '--tsp-concurrency') opts.tspConcurrency = Number(argv[++i]);
    else if (a === '--url-inspection-concurrency') opts.urlInspectionConcurrency = Number(argv[++i]);
    else if (a === '--url-inspection-timeout-ms') opts.urlInspectionTimeoutMs = Number(argv[++i]);
    else if (a === '--url-inspection-max-retries') opts.urlInspectionMaxRetries = Number(argv[++i]);
    else if (a === '--url-inspection-budget-ms') opts.urlInspectionBudgetMs = Number(argv[++i]);
    else if (a === '--skip-url-inspection') opts.skipUrlInspection = true;
    else if (a === '--skip-gsc') opts.skipGsc = true;
    else if (a === '--skip-crawl') opts.skipCrawl = true;
    else if (a === '--skip-funnel') opts.skipFunnel = true;
    else if (a === '--skip-gateway') opts.skipGateway = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--no-tsp-ingest') opts.ingestTsp = false;
    else if (a === '--trigger-pipelines') opts.triggerPipelines = true;
    else if (a === '--no-trigger') opts.triggerPipelines = false;
    else if (a === '--force-trigger') opts.forceTrigger = true;
    else if (a === '--help' || a === '-h') {
      console.log([
        'Usage: node mdn-foundry/sync/extract-seo-geo-inputs.mjs [options]',
        '  --output-dir <dir>                  Target directory for mdn_*.csv (default $MDN_COMPANY_PIPELINE_INPUTS_DIR or ~/.mdn-company/pipeline-inputs)',
        '  --state-dir <dir>                   Directory for sidecar status JSON (default ~/.mdn-company/state)',
        '  --status-file <path>                Explicit sidecar status JSON file path',
        '  --gateway-url <url>                 MDNCompany Gateway URL (default http://127.0.0.1:4780)',
        '  --site-url <url>                    Target website origin (default https://www.mandonothing.com/)',
        '  --website-repo <dir>                Local mandonothingpage repo dir for watchwords.json GSC config',
        '  --concurrency <n>                   Bounded crawl concurrency (default 6)',
        '  --timeout-ms <ms>                   Per-request timeout in ms for crawl/gateway/analytics (default 12000)',
        '  --tsp-concurrency <n>               Bounded concurrency for native ingest_time_series calls (default 4)',
        '  --url-inspection-concurrency <n>    Bounded GSC URL Inspection concurrency (default 4)',
        '  --url-inspection-timeout-ms <ms>    Per-request GSC URL Inspection timeout in ms (default 25000)',
        '  --url-inspection-max-retries <n>    Max retries per URL on HTTP 429/5xx/network error (default 2)',
        '  --url-inspection-budget-ms <ms>     Total wall-clock budget for URL Inspection in ms (default 240000)',
        '  --skip-url-inspection               Skip GSC URL Inspection (Search Analytics only)',
        '  --skip-gsc                          Skip GSC query (leaves existing mdn_gsc_sync.csv untouched)',
        '  --skip-crawl                        Skip live HTTP crawl',
        '  --skip-funnel                       Skip CRM funnel link extraction',
        '  --dry-run                           Skip native ingest_time_series and run_pipeline calls',
        '  --no-tsp-ingest                     Disable native ingest_time_series calls',
        '  --trigger-pipelines                 Trigger changed D1 pipelines immediately (default: enabled)',
        '  --no-trigger                        Disable immediate D1 run_pipeline triggers',
        '  --force-trigger                     Trigger all 3 SEO/GEO D1 pipelines even when CSVs are unchanged',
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
