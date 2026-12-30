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
 *   - Extracts website-inquiry CRM funnel attribution links from read-only Feishu Bitable
 *     table 「网站询盘 Website Inquiries」 (`tblr1YajEUwf6sRA`, projecting strictly non-PII
 *     attribution fields only and degrading gracefully if credentials/CLI/API are unavailable)
 *     plus read-only Gateway Opportunity / Evidence / GrowthHypothesis snapshots, writing
 *     deterministic 17-column `mdn_crm_funnel_link.csv` (or header-only 0-row CSV when none exist).
 *   - Writes all 3 CSVs and sidecar status JSON atomically (temp file + rename) into
 *     $MDN_COMPANY_PIPELINE_INPUTS_DIR (default ~/.mdn-company/pipeline-inputs/).
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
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
const DEFAULT_SEO_CRM_CONFIG_PATH = join(homedir(), '.config', 'mandonothing', 'seo-crm.json');
const DEFAULT_FEISHU_OPENAPI_BASE = 'https://open.feishu.cn/open-apis';
const DEFAULT_FEISHU_MAX_PAGES = 50;
const MAX_EVIDENCE_NOTES_CHARS = 2000;
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_TIMEOUT_MS = 12_000;
const REGISTRY_ATTEMPT_MS = 45_000;
const REGISTRY_BUDGET_MS = 180_000;
const VERIFY_REGISTRY_BUDGET_MS = 60_000;
const DEFAULT_URL_INSPECTION_CONCURRENCY = 4;
const DEFAULT_URL_INSPECTION_TIMEOUT_MS = 25_000;
const DEFAULT_URL_INSPECTION_MAX_RETRIES = 2;
const DEFAULT_URL_INSPECTION_RETRY_BASE_MS = 1_000;
const DEFAULT_URL_INSPECTION_RETRY_MAX_MS = 5_000;
const DEFAULT_URL_INSPECTION_BUDGET_MS = 240_000;
const MAX_URL_INSPECTION_WARNINGS = 10;

export const DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID = 'tblr1YajEUwf6sRA';

export const FEISHU_WEBSITE_INQUIRY_FIELDS = Object.freeze({
  inquiryId: Object.freeze({ fieldId: 'fldlvMldZR', names: Object.freeze(['咨询编号', 'inquiryId']) }),
  receivedAt: Object.freeze({ fieldId: 'fld5reTCuW', names: Object.freeze(['接收时间', 'receivedAt', 'submittedAt']) }),
  landingPagePath: Object.freeze({ fieldId: 'fldYd1Rrqb', names: Object.freeze(['首次着陆页', 'landingPagePath', 'landingPath']) }),
  opportunity: Object.freeze({ fieldId: 'fldLcf3KIi', names: Object.freeze(['关联机会', 'opportunity', 'matchedOpportunity']) }),
  isTest: Object.freeze({ fieldId: 'fldKy6Nu4F', names: Object.freeze(['测试记录', 'isTest', 'test']) }),
  utmSource: Object.freeze({ fieldId: 'fld2TR8dp3', names: Object.freeze(['UTM Source', 'utmSource']) }),
  utmMedium: Object.freeze({ fieldId: 'fld0w9fahC', names: Object.freeze(['UTM Medium', 'utmMedium']) }),
  utmCampaign: Object.freeze({ fieldId: 'fldU73dooH', names: Object.freeze(['UTM Campaign', 'utmCampaign']) }),
  submitPagePath: Object.freeze({ fieldId: 'fldfexmWLy', names: Object.freeze(['提交页面', 'submitPagePath']) }),
  attributionScope: Object.freeze({ fieldId: 'fldK6mDciS', names: Object.freeze(['归因范围', 'attributionScope', 'scope']) }),
  channel: Object.freeze({ fieldId: 'fldQHLtIYk', names: Object.freeze(['渠道', 'channel']) }),
  source: Object.freeze({ fieldId: 'fldIzE6Yr7', names: Object.freeze(['来源', 'source']) }),
  referrerDomain: Object.freeze({ fieldId: 'fldlkLryyX', names: Object.freeze(['来源域名', 'referrerDomain']) }),
  locale: Object.freeze({ fieldId: 'fld1GEpyEl', names: Object.freeze(['语言', 'locale']) }),
});

// Strictly non-PII attribution allowlist — NEVER project email/phone/name/company/requirement fields.
export const FEISHU_WEBSITE_INQUIRY_SAFE_FIELD_IDS = Object.freeze(
  Object.values(FEISHU_WEBSITE_INQUIRY_FIELDS).map(f => f.fieldId),
);

export const ACTIVE_GROWTH_HYPOTHESIS_STAGES = Object.freeze([
  'identified',
  'evidence_ready',
  'pr_opened',
  'pr_merged',
  'deployed',
  'recrawled',
  'observing',
]);
const ACTIVE_GROWTH_HYPOTHESIS_STAGE_SET = new Set(ACTIVE_GROWTH_HYPOTHESIS_STAGES);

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
  'indexStatus', 'canonicalOk', 'hreflangOk', 'httpStatus', 'httpObservedAt',
  'dataScope', 'http_latency_ms',
  'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'redirectTargetPath',
]);

export const GSC_SYNC_HEADERS = Object.freeze([
  'id', 'name', 'url', 'path', 'locale', 'pageRole', 'contentIdentity',
  'indexStatus', 'inSitemap', 'lastCrawlAt', 'dataScope',
  'gsc_impressions_7d', 'gsc_clicks_7d', 'gsc_avg_position_7d', 'gsc_impressions_28d',
  'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
]);

export const GSC_QUERIES_HEADERS = Object.freeze([
  'id', 'query', 'normalizedQuery', 'locale', 'url', 'path',
  'windowKind', 'impressions', 'clicks', 'ctr', 'position',
  'isBrandNav', 'sourceSystem', 'sourceVersion', 'occurredAt',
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
  'indexStatus', 'canonicalOk', 'hreflangOk', 'httpStatus', 'redirectTargetPath',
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

// Both artifacts are deployed standalone. Keep the WebPage identity rule identical
// in the extractor and the installation (covered by a cross-artifact regression).
// Registration stamps recordedAt. A crawler fallback must never displace a registered
// page, even if the fallback has fresher observations. Keep historical refs intact.
export function canonicalWebPages(rows) {
  const winners = new Map();
  const key = row => {
    const p = row.properties ?? row;
    const raw = p.url;
    if (!raw) return row;
    try { return new URL(raw).href; } catch { return row; }
  };
  const rank = row => {
    const p = row.properties ?? row;
    return [p.recordedAt || '~', row.ref?.id ?? p.id].join('|');
  };
  for (const row of rows) {
    const url = key(row);
    const prior = winners.get(url);
    if (!prior || rank(row) < rank(prior)) winners.set(url, row);
  }
  return [...winners.values()];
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
  // Match the established registration IDs for the guides and practice index.
  const registeredSlug = /^\/practice\/?$/.test(cleanPath) ? 'practice-index'
    : cleanPath.startsWith('/guides/') ? slug.replace(/^guides-/, 'guide-') : slug;
  const id = `page-${locale}-${registeredSlug}`;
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

// Only the local read-only inventory can retry. Share one deadline across
// types, pages and retry waits, and stop sibling reads on the first failure.
function registryReader({ gatewayUrl, token, fetcher, timeoutMs }, budgetMs, validate) {
  const url = gatewayUrl.replace(/\/+$/, '') + '/ontology/query';
  const attemptMs = Math.min(Number(timeoutMs ?? REGISTRY_ATTEMPT_MS), REGISTRY_ATTEMPT_MS);
  const stopped = new AbortController();
  const budget = AbortSignal.any([stopped.signal, AbortSignal.timeout(budgetMs)]);
  const deadline = performance.now() + budgetMs;

  async function readPage(type, cursor) {
    const body = JSON.stringify({ query: { type, limit: 100, ...(cursor ? { cursor } : {}) } });
    const checkDeadline = () => {
      if (budget.aborted || performance.now() >= deadline) throw new Error(`Registry ${type} deadline exceeded`);
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) {
        checkDeadline();
        await delay(200, undefined, { signal: budget }).catch(checkDeadline);
      }
      checkDeadline();
      const signal = AbortSignal.any([budget, AbortSignal.timeout(attemptMs)]);
      let response;
      try {
        response = await fetcher(url, {
          method: 'POST', redirect: 'error', body, signal,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        });
        if (response.ok) {
          const data = await response.json();
          signal.throwIfAborted();
          checkDeadline();
          return data;
        }
      } catch (err) {
        checkDeadline();
        // Fetch may report AbortError instead of TimeoutError while reading the body.
        const timedOut = err?.name === 'TimeoutError' ||
          (err?.name === 'AbortError' && signal.reason?.name === 'TimeoutError');
        if (!timedOut) throw new Error(`Registry ${type} read failed`);
        if (attempt) throw new Error(`Registry ${type} timeout`);
        continue;
      }
      response.body?.cancel().catch(() => {});
      if (attempt || ![502, 503, 504].includes(response.status))
        throw new Error(`Read-only query ${type} failed: HTTP ${response.status}`);
    }
  }

  return async type => {
    try {
      const rows = await queryAllReadOnly(type, readPage);
      validate?.(type, rows);
      return rows;
    } catch (err) {
      stopped.abort(err);
      throw stopped.signal.reason;
    }
  };
}

async function queryAllReadOnly(type, readPage) {
  const items = [];
  const seen = new Set();
  let cursor;
  for (let page = 0; page < 50; page += 1) {
    const data = await readPage(type, cursor);
    if (!Array.isArray(data?.items)) throw new Error(`Malformed ${type} snapshot`);
    items.push(...data.items);
    const next = data.nextCursor ?? data.cursor;
    if (next == null || next === '') {
      if (data.has_more || data.hasMore) throw new Error(`Missing ${type} query cursor`);
      return items;
    }
    if (typeof next !== 'string' || !next.trim() || seen.has(next) || !data.items.length)
      throw new Error(`Incomplete ${type} snapshot`);
    seen.add(next);
    cursor = next;
  }
  throw new Error(`Pagination limit reached for ${type}`);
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

// 两个制品独立部署。只认同源、同语言且已实测的规范目标，拒绝路径规范化造成的歧义。
function registeredLocalePage(origin, entry, now) {
  const p = entry?.properties;
  return !!p?.id && entry.ref?.type === 'WebPage' && entry.ref.id === p.id && p.dataScope === 'public_safe' &&
    typeof p.recordedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(p.recordedAt) && Date.parse(p.recordedAt) <= now &&
    typeof p.path === 'string' && p.path.startsWith('/') && !p.path.includes('//') &&
    !/[^a-zA-Z0-9_./~-]/.test(p.path) && !p.path.split('/').some(s => s === '.' || s === '..') &&
    p.url === origin + p.path && p.locale === (/^\/zh(?:\/|$)/.test(p.path) ? 'zh' : 'en');
}

// 新登记、历史 404 或未测的目标必须先单页独立直连核实 200 和标签，再经原生登记、预览确认。
// 不可用 301 响应、当前候选行或手填状态替代既有观测。
function registeredRedirectIssue(origin, from, to, path, now) {
  if (!['https://www.mandonothing.com', 'https://mandonothing.com'].includes(origin) ||
      !registeredLocalePage(origin, from, now) || !registeredLocalePage(origin, to, now) ||
      from.ref.id === to.ref.id || from.properties.locale !== to.properties.locale ||
      to.properties.path !== path || from.properties.path === path) return 'REDIRECT_TARGET_UNVERIFIED';
  const target = to.properties;
  if (target.httpStatus !== 200 || target.htmlSignalsMeasured !== true ||
      target.canonicalOk !== true || target.hreflangOk !== true ||
      typeof target.httpObservedAt !== 'string' || !(Date.parse(target.httpObservedAt) <= now) ||
      !(Date.parse(target.httpObservedAt) >= Date.parse(target.recordedAt))) return 'TARGET_PRIOR_OBSERVATION_REQUIRED';
}

// 禁止根据 Location 再次发起请求。目标必须已经在本批次独立返回合格的 HTML。
function verifyRedirect(res, origin, pages, responses, reciprocal, now) {
  const invalid = { issue: 'REDIRECT_TARGET_UNVERIFIED' };
  if (!res.direct || typeof res.location !== 'string' || !res.location) return invalid;
  const path = res.location.startsWith(origin + '/') ? res.location.slice(origin.length) : res.location;
  const target = origin + path;
  const issue = registeredRedirectIssue(origin, pages.get(res.url), pages.get(target), path, now);
  if (issue) return { issue };

  // 两页必须各自直连，均有符合登记语言的自链和指向对方的语言链接。x-default 不能替代语言链接。
  const locale = pages.get(target).properties.locale;
  const other = locale === 'en' ? 'zh' : 'en';
  const validPage = (url, lang) => {
    const html = responses.get(url);
    return registeredLocalePage(origin, pages.get(url), now) && pages.get(url).properties.locale === lang &&
      html?.direct && html.httpStatus === 200 && html.canonicalOk && reciprocal.get(url) &&
      html.lang?.toLowerCase().split('-')[0] === lang;
  };
  const links = (url, lang) => new Set(responses.get(url).hreflangs
    .filter(link => link.hreflang.toLowerCase().split('-')[0] === lang).map(link => link.href));
  if (!validPage(target, locale)) return invalid;
  const alternates = links(target, other);
  const [alternate] = alternates;
  if (alternates.size !== 1 || !validPage(alternate, other)) return invalid;
  for (const url of [target, alternate]) {
    const own = links(url, locale);
    const peer = links(url, other);
    if (own.size !== 1 || !own.has(target) || peer.size !== 1 || !peer.has(alternate)) return invalid;
  }
  return { path };
}

// 诊断与原生核验保持一致。保留失败页的实际状态和标签，但不得推送必然被隔离的行。
function registeredCrawlIssue(row) {
  if (row.httpStatus === 301 && !row.redirectTargetPath) return 'REDIRECT_TARGET_UNVERIFIED';
  if (!row.httpObservedAt) return 'HTTP_RESPONSE_UNVERIFIED';
  if (row.httpStatus === 200 && (row.canonicalOk !== true || row.hreflangOk !== true)) return 'SEO_TAG_MISMATCH';
  if (![200, 301, 404].includes(row.httpStatus)) return 'HTTP_STATUS_UNVERIFIED';
}

function completeRegisteredCrawl({ rows, stats, sitemapError }, registry) {
  return !sitemapError && stats.sitemapCount > 0 && !stats.errorCount &&
    rows.length > 0 && rows.length === canonicalWebPages(registry).length &&
    new Set(rows.map(row => row.id)).size === rows.length &&
    !rows.some(registeredCrawlIssue);
}

export async function crawlSiteInventory({
  siteUrl = DEFAULT_SITE_URL,
  existingWebPages = [],
  registeredOnly = false,
  previousRowsById = null,
  previousCsvPath = null,
  verifySnapshot = false,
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
      redirect: registeredOnly ? 'manual' : 'follow',
      headers: { Accept: 'application/xml,text/xml,*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok || (registeredOnly && (res.redirected || (res.url && res.url !== sitemapUrl)))) {
      throw new Error(`Sitemap HTTP ${res.status}`);
    }
    const xml = await res.text();
    sitemapUrls = parseSitemapUrls(xml, origin);
    if (verifySnapshot && (!/<urlset\b/i.test(xml) || !/<\/urlset>\s*$/i.test(xml) ||
        (xml.match(/<url\b/gi) ?? []).length !== sitemapUrls.length ||
        (xml.match(/<loc\b/gi) ?? []).length !== sitemapUrls.length)) throw new Error('Sitemap incomplete');
  } catch (err) {
    sitemapError = err instanceof Error ? err.message : String(err);
  }

  const pageByUrl = new Map();
  const pageByPath = new Map();
  for (const row of canonicalWebPages(existingWebPages)) {
    const p = row?.properties ?? row;
    if (!p?.url) continue;
    pageByUrl.set(p.url, row);
    if (p.path) pageByPath.set(p.path, p);
  }

  const targetUrls = [...new Set([
    ...sitemapUrls,
    ...existingWebPages.map(r => (r?.properties ?? r)?.url).filter(Boolean),
  ])].filter(url => {
    if (!registeredOnly) return true;
    try { return url === origin + new URL(url).pathname; } catch { return false; }
  }).sort();

  const crawledResults = await mapWithConcurrency(targetUrls, concurrency, async url => {
    const started = Date.now();
    try {
      const res = await fetcher(url, {
        method: 'GET',
        redirect: registeredOnly ? 'manual' : 'follow',
        headers: {
          Accept: 'text/html,application/xhtml+xml,*/*',
          'User-Agent': 'MDNCompany-SEO-Extractor/0.8.1 (+https://www.mandonothing.com/)',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const html = res.ok ? await res.text() : '';
      const contentType = registeredOnly && res.status === 200 && res.headers?.get?.('content-type');
      const nonHtml = contentType && !/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType);
      // 真实的 404/5xx 是已收到的 HTTP 响应。不能让异常处理把状态码降为 0。
      const incompleteBody = verifySnapshot && res.status === 200 && (!html.trim() || res.redirected);
      const latencyMs = Math.max(1, Date.now() - started);
      const signals = res.ok
        ? parseHtmlSeoSignals(html, url)
        : { title: '', canonicalHref: null, canonicalOk: false, hreflangs: [], robotsContent: '', noindex: false };
      return {
        url,
        httpStatus: res.status,
        lang: parseTagAttributes(/<html\b[^>]*>/i.exec(html)?.[0] ?? '').lang,
        location: res.status === 301 ? res.headers?.get('location') : undefined,
        direct: res.redirected === false && res.url === url &&
          (res.status === 404 || res.status === 301 || (res.status === 200 && !nonHtml && !!html.trim())),
        latencyMs,
        ...signals,
        error: nonHtml ? '响应并非 HTML' : incompleteBody ? 'Page incomplete' : null,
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
  let verifiedHttp301Count = 0;
  const unverifiedPages = [];
  let canonicalOkCount = 0;
  let hreflangOkCount = 0;
  let errorCount = 0;
  const pendingRegistration = [];

  for (const res of crawledResults) {
    const parsed = new URL(res.url);
    // Discovery is not registration. Hold new sitemap pages outside both the
    // snapshot and the time series until RegisterWebPage has assigned their ID.
    if (registeredOnly && !pageByUrl.has(res.url)) {
      pendingRegistration.push(parsed.pathname);
      continue;
    }
    const registered = pageByUrl.get(res.url);
    const existing = registered?.properties ?? registered ?? pageByPath.get(parsed.pathname);
    const meta = existing ?? deriveFallbackPageMeta(res.url);
    const hreflangOk = hreflangOkByUrl.get(res.url) ?? false;
    const indexStatus = siteCrawlIndexStatus(res);
    const redirect = registeredOnly && res.httpStatus === 301
      ? verifyRedirect(res, origin, pageByUrl, crawlByUrl, hreflangOkByUrl, now.getTime())
      : undefined;

    const redirectTargetPath = redirect?.path;
    if (res.httpStatus === 200) http200Count += 1;
    if (redirectTargetPath) verifiedHttp301Count += 1;
    if (res.canonicalOk) canonicalOkCount += 1;
    if (hreflangOk) hreflangOkCount += 1;
    if (res.error || (registeredOnly && res.httpStatus === 301 && !redirectTargetPath)) errorCount += 1;

    const baseRow = {
      id: meta.id,
      name: existing?.name ?? (res.title || meta.name),
      url: res.url,
      path: existing?.path ?? parsed.pathname,
      locale: existing?.locale ?? meta.locale,
      pageRole: existing?.pageRole ?? meta.pageRole,
      contentIdentity: existing?.contentIdentity ?? meta.contentIdentity,
      indexStatus,
      canonicalOk: res.httpStatus === 404 || res.httpStatus === 301 ? '' : res.canonicalOk,
      hreflangOk: res.httpStatus === 404 || res.httpStatus === 301 ? '' : hreflangOk,
      ...(redirectTargetPath ? { redirectTargetPath } : {}),
      // 登记页发生传输错误时只保留内部诊断值 0，不能冒充服务器返回的 503。
      httpStatus: registeredOnly ? res.httpStatus : res.httpStatus || 503,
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

    // The legacy CSV cannot attest to a direct response. Re-observe on migration and
    // whenever an intermediate failed observation interrupted continuity.
    const ownerMatches = existing?.id && existing.path === parsed.pathname &&
      (!registered?.ref || (registered.ref.type === 'WebPage' && registered.ref.id === existing.id));
    if (res.direct && registered && ownerMatches && (res.httpStatus !== 301 || redirectTargetPath)) {
      const unchanged = prevRow && siteCrawlSemanticKey(prevRow) === semanticKey &&
        prevRow.httpObservedAt === prevRow.occurredAt && Number.isFinite(Date.parse(prevRow.httpObservedAt)) &&
        new Date(prevRow.httpObservedAt).toISOString() === prevRow.httpObservedAt &&
        prevRow.sourceVersion === 'crawl:' + prevRow.httpObservedAt.slice(0, 10) &&
        (!existing.httpObservedAt || Date.parse(prevRow.httpObservedAt) > Date.parse(existing.httpObservedAt) ||
          (prevRow.httpObservedAt === existing.httpObservedAt && existing.httpStatus === res.httpStatus)) &&
        (!redirectTargetPath || (Date.parse(prevRow.httpObservedAt) >= Date.parse(existing.recordedAt) &&
          Date.parse(prevRow.httpObservedAt) >= Date.parse(pageByUrl.get(origin + redirectTargetPath).properties.recordedAt))) &&
        Date.parse(prevRow.httpObservedAt) <= now.getTime();
      if (!unchanged) {
        rowOccurredAt = observedAt;
        rowSourceVersion = defaultSourceVersion;
      }
      baseRow.httpObservedAt = rowOccurredAt;
    }

    rows.push({
      ...baseRow,
      sourceVersion: rowSourceVersion,
      occurredAt: rowOccurredAt,
    });

    const issue = registeredOnly && (redirect?.issue ?? registeredCrawlIssue(baseRow));
    if (issue) unverifiedPages.push({ path: baseRow.path, httpStatus: baseRow.httpStatus, reason: issue,
      canonicalOk: baseRow.canonicalOk, hreflangOk: baseRow.hreflangOk });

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
      pendingRegistration,
      sitemapCount: sitemapUrls.length,
      http200Count,
      verifiedHttp301Count,
      ...(unverifiedPages.length ? { unverifiedPages } : {}),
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

// gcloud 的错误可能包含令牌、用户路径或网址。仅在内存内分类，不把原文写进采集回执。
function gscAdcFailure(res) {
  const stderr = res.stderr ?? '';
  const denied = /invalid[ _-](?:grant|scope|client|rapt|config|credentials)|(?:permission|access)[ _-]denied|forbidden|unauth(?:orized|enticated)|\bre[-_ ]?auth/i;
  const scopeError = /insufficient[ _-](?:authentication[ _-])?(?:scope|permission)|scope[ _-]insufficient|expired or revoked|\b(?:400|401|403)\b/i;
  if (denied.test(stderr) || scopeError.test(stderr)) return 'authorization_or_config';
  if (res.error) return res.error.code === 'ETIMEDOUT' ? 'timeout' : 'cli_error';
  const networkError = /\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN|ConnectionResetError|(?:Read|Connect)Timeout(?:Error)?)\b/i;
  const networkMessage = /\b(?:connection reset|(?:connection|read) timed out|temporary failure in name resolution)\b/i;
  if (res.status === 1 && (networkError.test(stderr) || networkMessage.test(stderr))) return 'transport';
  return 'cli_error';
}

async function resolveGscAccessToken(gscConfig) {
  if (process.env.GSC_ACCESS_TOKEN && process.env.GSC_ACCESS_TOKEN.trim()) {
    return { ok: true, token: process.env.GSC_ACCESS_TOKEN.trim(), source: 'env' };
  }
  const configDir = gscConfig.gcloudConfigDir;
  const unavailable = { ok: false, error: 'GSC gcloud config directory unavailable (dep-gsc-oauth)' };
  try {
    if (typeof configDir !== 'string' || !statSync(configDir).isDirectory()) return unavailable;
  } catch {
    return unavailable;
  }

  // 页面和查询共享本轮的最终结果。仅瞬态读取失败重试一次，最多等待 2 × 20 秒 + 500 毫秒。
  let reason;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await defaultSleep(500);
    const res = spawnSync('gcloud', ['auth', 'application-default', 'print-access-token'], {
      encoding: 'utf8',
      timeout: 20_000,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
      env: { ...process.env, CLOUDSDK_CONFIG: configDir },
    });
    const token = res.stdout?.trim();
    if (!res.error && res.status === 0 && token && !/\s/.test(token)) {
      return { ok: true, token, source: 'gcloud_adc' };
    }
    reason = gscAdcFailure(res);
    if (reason !== 'transport' && reason !== 'timeout') break;
  }
  return { ok: false, error: `GSC OAuth access token unavailable (dep-gsc-oauth): ${reason}` };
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
  registeredOnly = false,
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
  const tokenRes = await tokenResolver(gscConfig);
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
  for (const row of canonicalWebPages(existingWebPages)) {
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
  const pendingRegistration = [];
  let unregisteredLeakedUrls = 0;

  for (const cleanUrl of sortedCleanUrls) {
    const { parsed, rawUrls } = cleanUrlMap.get(cleanUrl);
    const sameOrigin = parsed.origin === siteOrigin;
    const inSitemap = sameOrigin && !isHyperframesPath(parsed.pathname) && (sitemapSet.size > 0 ? sitemapSet.has(cleanUrl) : pageByUrl.has(cleanUrl));
    if (registeredOnly && (!sameOrigin || !pageByUrl.has(cleanUrl))) {
      if (inSitemap) pendingRegistration.push(parsed.pathname);
      else unregisteredLeakedUrls += 1;
      continue;
    }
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
      pendingRegistration,
    },
    urlInspection: urlInspectionSummary,
  };
}

const DEFAULT_GSC_QUERIES_ROW_LIMIT = 25_000;
const DEFAULT_GSC_QUERIES_MAX_PAGES = 10;

const BRAND_NAV_PHRASES = Object.freeze([
  'www.mandonothing.com',
  'mandonothing.com',
  'man do nothing',
  'mando nothing',
  'mandonothing',
  'mando forge',
  'mandoforge',
  'mdn-foundry',
  'mdn foundry',
  'mdncompany',
  'operation front',
  'operation forge',
]);

const BRAND_NAV_MODIFIER_TOKENS = new Set([
  'home', 'homepage', 'official', 'website', 'site', 'web', 'about', 'contact',
  'privacy', 'terms', 'login', 'signin', 'company', 'com', 'www', 'io', 'app',
  'github', 'linkedin', 'blog', 'page', 'pages', 'cn', 'en', 'zh',
  '官网', '官方', '官方网站', '首页', '关于', '关于我们', '联系', '联系我们',
  '网站', '主页', '简介', '介绍', '登录', '公司', '地址', '入口',
]);

export function normalizeGscQueryText(raw) {
  const query = String(raw ?? '').normalize('NFC').trim();
  const normalizedQuery = query.toLowerCase().replace(/\s+/g, ' ').trim();
  return { query, normalizedQuery };
}

export function deriveGscQueryLocale(pathname) {
  const norm = String(pathname ?? '/').trim();
  return norm === '/zh' || norm.startsWith('/zh/') ? 'zh' : 'en';
}

export function buildGscQueryId(windowKind, locale, normalizedQuery, normalizedPath, nonCanonicalOrigin = null) {
  const key = nonCanonicalOrigin
    ? `${nonCanonicalOrigin}|${locale}|${normalizedQuery}|${normalizedPath}`
    : `${locale}|${normalizedQuery}|${normalizedPath}`;
  const hash16 = createHash('sha256')
    .update(key)
    .digest('hex')
    .slice(0, 16);
  return `gscq:${windowKind}:${hash16}`;
}

export function classifyBrandNavQuery(rawQuery) {
  const { normalizedQuery } = normalizeGscQueryText(rawQuery);
  if (!normalizedQuery) return false;
  let remainder = normalizedQuery
    .replace(/^https?:\/\//i, '')
    .replace(/[/\\|,:;!?？，。、()[\]{}"'`~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let matchedBrand = false;
  for (const phrase of BRAND_NAV_PHRASES) {
    if (remainder.includes(phrase)) {
      matchedBrand = true;
      remainder = remainder.split(phrase).join(' ');
    }
  }
  if (!matchedBrand) return false;

  const cleaned = remainder.replace(/[-._]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return true;

  // Extract Latin tokens and CJK runs; every remaining token must be a pure navigational modifier.
  const latinTokens = cleaned.match(/[a-z0-9]+/g) ?? [];
  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const tok of latinTokens) {
    if (!BRAND_NAV_MODIFIER_TOKENS.has(tok)) return false;
  }
  for (const run of cjkRuns) {
    if (BRAND_NAV_MODIFIER_TOKENS.has(run)) continue;
    // Allow concatenation of known 2-char nav modifiers (e.g. "官网首页", "官方网站")
    let rest = run;
    let progressed = true;
    while (rest.length > 0 && progressed) {
      progressed = false;
      for (const mod of BRAND_NAV_MODIFIER_TOKENS) {
        if (/^[\u4e00-\u9fff]+$/.test(mod) && rest.startsWith(mod)) {
          rest = rest.slice(mod.length);
          progressed = true;
          break;
        }
      }
    }
    if (rest.length > 0) return false;
  }
  return true;
}

export async function extractGscQueries({
  websiteRepoDir = DEFAULT_WEBSITE_REPO_DIR,
  siteUrl = null,
  gscConfigOverride = null,
  tokenResolver = resolveGscAccessToken,
  resolvedToken = null,
  fetcher = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  rowLimit = DEFAULT_GSC_QUERIES_ROW_LIMIT,
  maxPages = DEFAULT_GSC_QUERIES_MAX_PAGES,
  now = new Date(),
} = {}) {
  const gscConfig = {
    ...loadGscConfig(websiteRepoDir),
    ...(siteUrl ? { siteUrl } : {}),
    ...(gscConfigOverride ?? {}),
  };

  const tokenRes = await (resolvedToken ?? tokenResolver(gscConfig));
  if (!tokenRes?.ok || !tokenRes.token) {
    return {
      status: 'auth_unavailable',
      warning: tokenRes?.error ?? 'GSC OAuth credentials unavailable',
      dependencyId: 'dep-gsc-oauth',
      incompletePagination: false,
      rows: [],
      stats: {
        rowsEmitted: 0,
        rows7d: 0,
        rows28d: 0,
        brandNavRows: 0,
        nonBrandRows: 0,
        hyperframesLeakRows: 0,
        highSignalQueries28d: 0,
        pagesFetched: 0,
      },
    };
  }

  const endpoint = `${GSC_API_BASE}/sites/${encodeURIComponent(gscConfig.gscProperty)}/searchAnalytics/query`;
  const range7d = buildGscDateRange(7, now);
  const range28d = buildGscDateRange(28, now);
  const effectiveRowLimit = Math.max(1, Math.min(25_000, Number.isInteger(rowLimit) ? rowLimit : DEFAULT_GSC_QUERIES_ROW_LIMIT));
  const effectiveMaxPages = Math.max(1, Number.isInteger(maxPages) ? maxPages : DEFAULT_GSC_QUERIES_MAX_PAGES);
  let totalPagesFetched = 0;

  async function queryWindow(windowKind, range) {
    const collected = [];
    let startRow = 0;
    let completed = false;
    for (let page = 0; page < effectiveMaxPages; page += 1) {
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
          dimensions: ['query', 'page'],
          rowLimit: effectiveRowLimit,
          ...(startRow > 0 ? { startRow } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        const parseErr = new Error(`GSC searchAnalytics (${windowKind}) returned invalid JSON`);
        parseErr.httpStatus = res.status;
        throw parseErr;
      }
      if (!res.ok) {
        const msg = data?.error?.message || `HTTP ${res.status}`;
        const err = new Error(`GSC searchAnalytics query+page (${windowKind}) HTTP ${res.status}: ${sanitizeErrorMessage(msg, tokenRes.token)}`);
        err.httpStatus = res.status;
        throw err;
      }
      if (data.rows !== undefined && !Array.isArray(data.rows)) {
        throw new Error(`GSC searchAnalytics (${windowKind}) returned malformed rows payload`);
      }
      const batch = Array.isArray(data.rows) ? data.rows : [];
      totalPagesFetched += 1;
      collected.push(...batch);
      if (batch.length < effectiveRowLimit) {
        completed = true;
        break;
      }
      startRow += batch.length;
    }
    if (!completed) {
      const err = new Error(`GSC searchAnalytics (${windowKind}) pagination truncated at ${effectiveMaxPages} pages (${collected.length} rows); failing closed`);
      err.incompletePagination = true;
      throw err;
    }
    return collected;
  }

  let raw7d;
  let raw28d;
  try {
    [raw7d, raw28d] = await Promise.all([
      queryWindow('7d', range7d),
      queryWindow('28d', range28d),
    ]);
  } catch (err) {
    // CRITICAL INVARIANT: Fail-closed on GSC API/auth/pagination error — NEVER fabricate fake 0 metrics!
    const status = err?.httpStatus === 401 || err?.httpStatus === 403 ? 'auth_unavailable' : 'api_error';
    return {
      status,
      warning: sanitizeErrorMessage(err, tokenRes.token),
      dependencyId: 'dep-gsc-oauth',
      incompletePagination: Boolean(err?.incompletePagination),
      rows: [],
      stats: {
        rowsEmitted: 0,
        rows7d: 0,
        rows28d: 0,
        brandNavRows: 0,
        nonBrandRows: 0,
        hyperframesLeakRows: 0,
        highSignalQueries28d: 0,
        pagesFetched: totalPagesFetched,
      },
    };
  }

  const sourceVersion = `gsc-queries:${range28d.endDate}`;
  const aggregated = new Map();

  function ingestWindowRows(windowKind, range, rawRows) {
    const occurredAt = `${range.endDate}T23:59:59Z`;
    for (const r of rawRows) {
      const { impressions, clicks, position, ctr: rawCtr } = r ?? {};
      if (![impressions, clicks, position, rawCtr].every(Number.isFinite) ||
          impressions < 0 || clicks < 0 || position < 1 || rawCtr < 0 || rawCtr > 1) {
        throw new Error(`GSC searchAnalytics (${windowKind}) returned invalid query metrics`);
      }
      if (!Array.isArray(r?.keys) || r.keys.length < 2) continue;
      const { query, normalizedQuery } = normalizeGscQueryText(r.keys[0]);
      const rawPage = String(r.keys[1] ?? '').trim();
      if (!query || !normalizedQuery || !rawPage) continue;

      let parsed;
      try {
        parsed = new URL(rawPage);
      } catch {
        continue;
      }
      let cleanUrl = rawPage;
      let normPath = (parsed.pathname || '/').replace(/\/{2,}/g, '/');
      if (normPath !== '/' && !normPath.endsWith('/') && !/\.[a-z0-9]{1,8}$/i.test(normPath)) {
        normPath = `${normPath}/`;
      }
      const isCanonicalHost =
        parsed.protocol === 'https:' &&
        parsed.host === 'www.mandonothing.com' && !parsed.port && !parsed.username && !parsed.password &&
        !parsed.search && !parsed.hash && /^https:\/\/www\.mandonothing\.com\/[^\s?#\\]*$/.test(rawPage);
      if (isCanonicalHost) {
        cleanUrl = `https://www.mandonothing.com${normPath}`;
      }
      const locale = deriveGscQueryLocale(normPath);

      // Isolate non-canonical hosts (e.g. staging.mandonothing.com) by origin BEFORE aggregation
      // so subdomain/http traffic NEVER merges into canonical mandonothing.com metrics and always
      // reaches pipe-mdn-intent-cluster-refresh's `quarantine_non_canonical_url` expectation intact.
      const id = buildGscQueryId(
        windowKind,
        locale,
        normalizedQuery,
        normPath,
        isCanonicalHost ? null : rawPage,
      );
      const prev = aggregated.get(id);
      if (!prev) {
        aggregated.set(id, {
          id,
          query,
          bestQueryImpressions: impressions,
          normalizedQuery,
          locale,
          url: cleanUrl,
          path: normPath,
          isCanonicalHost,
          windowKind,
          impressions,
          clicks,
          rawCtr,
          variantCount: 1,
          posWeightedSum: position * impressions,
          posWeight: impressions,
          posFallbackSum: position,
          isBrandNav: classifyBrandNavQuery(normalizedQuery),
          sourceSystem: 'pipe-mdn-gsc-queries',
          sourceVersion,
          occurredAt,
        });
      } else {
        prev.impressions += impressions;
        prev.clicks += clicks;
        prev.variantCount += 1;
        prev.rawCtr = null; // Recompute exact aggregate CTR across merged URL/case variants
        prev.posWeightedSum += position * impressions;
        prev.posWeight += impressions;
        prev.posFallbackSum += position;
        if (impressions > prev.bestQueryImpressions || (impressions === prev.bestQueryImpressions && query.localeCompare(prev.query) < 0)) {
          prev.query = query;
          prev.bestQueryImpressions = impressions;
        }
      }
    }
  }

  try {
    ingestWindowRows('28d', range28d, raw28d);
    ingestWindowRows('7d', range7d, raw7d);
  } catch (err) {
    return {
      status: 'api_error',
      warning: sanitizeErrorMessage(err, tokenRes.token),
      dependencyId: 'dep-gsc-oauth',
      incompletePagination: false,
      rows: [],
      stats: {
        rowsEmitted: 0,
        rows7d: 0,
        rows28d: 0,
        brandNavRows: 0,
        nonBrandRows: 0,
        hyperframesLeakRows: 0,
        highSignalQueries28d: 0,
        pagesFetched: totalPagesFetched,
      },
    };
  }

  const rows = [];
  let rows7d = 0;
  let rows28d = 0;
  let brandNavRows = 0;
  let nonBrandRows = 0;
  let hyperframesLeakRows = 0;
  let nonCanonicalHostRows = 0;
  const highSignal28dKeys = new Set();

  for (const item of aggregated.values()) {
    const impressions = Math.round(item.impressions);
    const clicks = Math.round(item.clicks);
    const ctr = item.rawCtr !== null
      ? Number(item.rawCtr.toFixed(6))
      : (impressions > 0 ? Number(Math.min(1, Math.max(0, clicks / impressions)).toFixed(6)) : 0);
    const avgPos = item.posWeight > 0
      ? item.posWeightedSum / item.posWeight
      : item.posFallbackSum / item.variantCount;
    const position = Number(avgPos.toFixed(2));

    if (item.windowKind === '7d') rows7d += 1;
    else rows28d += 1;
    if (item.isBrandNav) brandNavRows += 1;
    else nonBrandRows += 1;
    if (!item.isCanonicalHost) nonCanonicalHostRows += 1;
    if (isHyperframesPath(item.path)) hyperframesLeakRows += 1;
    if (item.isCanonicalHost && item.windowKind === '28d' && !item.isBrandNav && !isHyperframesPath(item.path) && impressions >= 3) {
      highSignal28dKeys.add(`${item.locale}|${item.normalizedQuery}`);
    }

    rows.push({
      id: item.id,
      query: item.query,
      normalizedQuery: item.normalizedQuery,
      locale: item.locale,
      url: item.url,
      path: item.path,
      windowKind: item.windowKind,
      impressions,
      clicks,
      ctr,
      position,
      isBrandNav: item.isBrandNav,
      sourceSystem: item.sourceSystem,
      sourceVersion: item.sourceVersion,
      occurredAt: item.occurredAt,
    });
  }

  rows.sort((a, b) => a.id.localeCompare(b.id));

  return {
    status: 'measured',
    warning: null,
    dependencyId: 'dep-gsc-oauth',
    property: gscConfig.gscProperty,
    sourceVersion,
    window7d: range7d,
    window28d: range28d,
    incompletePagination: false,
    rows,
    stats: {
      rowsEmitted: rows.length,
      rows7d,
      rows28d,
      brandNavRows,
      nonBrandRows,
      hyperframesLeakRows,
      nonCanonicalHostRows,
      highSignalQueries28d: highSignal28dKeys.size,
      pagesFetched: totalPagesFetched,
    },
  };
}

async function waitForFoundryIndexTransactions({
  gatewayUrl,
  token,
  txIds = [],
  fetcher = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxWaitMs = 5_000,
}) {
  const pending = new Set((Array.isArray(txIds) ? txIds : []).filter(Boolean));
  const failedTxs = [];
  if (!pending.size) return { settled: false, remaining: 0, failedTxs };
  const base = gatewayUrl.replace(/\/+$/, '');
  const deadline = Date.now() + Math.max(200, maxWaitMs);
  while (pending.size > 0 && Date.now() < deadline) {
    for (const id of [...pending]) {
      try {
        const res = await fetcher(`${base}/ontology/services/index_status`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
          signal: AbortSignal.timeout(Math.min(timeoutMs, 5_000)),
        });
        if (res.status === 404) return { settled: false, remaining: pending.size, failedTxs, unsupported: true };
        if (!res.ok) break;
        const data = await res.json();
        if (data?.state === 'applied') {
          pending.delete(id);
        } else if (data?.state === 'failed' || data?.state === 'canceled' || data?.state === 'cancelled') {
          pending.delete(id);
          failedTxs.push({
            id,
            state: data.state,
            error: data?.error ? sanitizeErrorMessage(data.error, token) : `index transaction ${data.state}`,
          });
        }
      } catch {
        return { settled: false, remaining: pending.size, failedTxs };
      }
    }
    if (pending.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return { settled: pending.size === 0 && failedTxs.length === 0, remaining: pending.size, failedTxs };
}

async function confirmIntentIndex({ txIds, ...options }) {
  const ids = Array.isArray(txIds) ? txIds.filter(id => typeof id === 'string' && id.trim() && !/\s/.test(id)) : [];
  const receipt = { txIds: ids, txId: ids[0] ?? null };
  if (!ids.length || ids.length !== txIds.length) {
    return { ...receipt, status: 'unconfirmed', warning: 'Missing or invalid index transaction ID' };
  }
  const result = await waitForFoundryIndexTransactions({ ...options, txIds: ids });
  const failure = result.failedTxs[0];
  if (failure) return {
    ...receipt, status: 'error', txId: failure.id,
    warning: sanitizeErrorMessage(`Index transaction ${failure.id} ${failure.state}: ${failure.error}`, options.token),
  };
  if (!result.settled) return { ...receipt, status: 'unconfirmed', warning: 'Index application not confirmed' };
  return { ...receipt, status: 'ok', warning: null };
}

function noClusterPoints(receipt) {
  return { ...receipt, clustersScanned: 0, clustersWithMetrics: 0, seriesAttempted: 0,
    seriesSucceeded: 0, seriesFailed: 0, pointsIngested: 0, errors: receipt.warning ? [receipt.warning] : [] };
}

/**
 * Ingest accumulated cluster-level GSC 7d/28d metrics into Foundry native TimeSeries
 * (`cluster_gsc_*` on `BuyerIntentClusterRefreshSource`) so every published cluster TSP ref
 * resolves to real measured observations (never fabricated zeros).
 */
export async function ingestIntentClusterTspSeries({
  gatewayUrl = DEFAULT_GATEWAY_URL,
  token = '',
  buildId = null,
  confirmOnly = false,
  observedAt = new Date().toISOString(),
  expectedSourceVersion = null,
  fetcher = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  concurrency = 4,
  indexApplyTimeoutMs = 5_000,
  dryRun = false,
} = {}) {
  if (dryRun) {
    return { status: 'skipped', reason: 'dry_run', clustersScanned: 0, clustersWithMetrics: 0, seriesAttempted: 0, seriesSucceeded: 0, seriesFailed: 0, pointsIngested: 0, errors: [] };
  }
  if (!token) {
    return { status: 'skipped', reason: 'missing_token', clustersScanned: 0, clustersWithMetrics: 0, seriesAttempted: 0, seriesSucceeded: 0, seriesFailed: 0, pointsIngested: 0, errors: [] };
  }

  const base = gatewayUrl.replace(/\/+$/, '');

  let build;
  if (buildId) {
    try {
      const buildRes = await fetcher(`${base}/ontology/services/get_pipeline_build`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ buildId }),
        signal: AbortSignal.timeout(Math.min(timeoutMs, 5_000)),
      });
      if (buildRes.ok) build = await buildRes.json();
    } catch {
      // 没有可核验的事务，禁止读取旧簇并写入时间序列。
    }
  }
  const txIds = build?.indexTxIds;
  // 成功且明确未输出行的构建无需索引，也不能回读旧簇写点。
  if (build?.state === 'succeeded' && build.emittedRows === 0 && Array.isArray(txIds) && txIds.length === 0) {
    return noClusterPoints({ status: 'no_points', txIds, txId: null, warning: null });
  }
  const receipt = await confirmIntentIndex({
    gatewayUrl: base, token, txIds, fetcher, timeoutMs, maxWaitMs: indexApplyTimeoutMs,
  });
  if (receipt.status !== 'ok') return noClusterPoints(receipt);
  if (confirmOnly) return noClusterPoints({ ...receipt, status: 'skipped', reason: 'tsp_ingest_disabled' });

  // Paginate all BuyerIntentClusters from Gateway
  const clusters = [];
  let cursor;
  try {
    for (let page = 0; page < 25; page += 1) {
      const res = await fetcher(`${base}/ontology/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: { type: 'BuyerIntentCluster', limit: 100, ...(cursor ? { cursor } : {}) } }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return {
          status: 'error',
          clustersScanned: clusters.length,
          clustersWithMetrics: 0,
          seriesAttempted: 0,
          seriesSucceeded: 0,
          seriesFailed: 0,
          pointsIngested: 0,
          errors: [sanitizeErrorMessage(`query BuyerIntentCluster HTTP ${res.status}: ${text}`, token)],
        };
      }
      const data = await res.json();
      clusters.push(...(data.items ?? []));
      const nextCursor = data.nextCursor ?? data.cursor;
      if (!nextCursor || nextCursor === cursor) break;
      cursor = nextCursor;
    }
  } catch (err) {
    return {
      status: 'error',
      clustersScanned: clusters.length,
      clustersWithMetrics: 0,
      seriesAttempted: 0,
      seriesSucceeded: 0,
      seriesFailed: 0,
      pointsIngested: 0,
      errors: [sanitizeErrorMessage(err, token)],
    };
  }

  const seriesEntries = [];
  let clustersWithMetrics = 0;

  for (const item of clusters) {
    const p = item?.properties ?? {};
    if (p.searchVolumeStatus !== 'measured' || typeof p.gscMetricsSummary !== 'string' || !p.gscMetricsSummary.trim()) {
      continue;
    }
    let summary;
    try {
      summary = JSON.parse(p.gscMetricsSummary);
    } catch {
      continue;
    }
    if (!summary || typeof summary !== 'object') continue;
    if (expectedSourceVersion && summary.sourceVersion && summary.sourceVersion !== expectedSourceVersion) {
      continue;
    }

    for (const window of [summary.window7d, summary.window28d]) {
      if (window === undefined) continue;
      if (!window || ![window.impressions, window.clicks, window.ctr, window.avgPosition].every(Number.isFinite) ||
          window.impressions < 0 || window.clicks < 0 || window.ctr < 0 || window.ctr > 1 || window.avgPosition < 1) {
        return noClusterPoints({ status: 'error', warning: 'Invalid GSC cluster metrics' });
      }
    }
    let addedForCluster = false;
    const pushIfValid = (tspRef, value) => {
      if (!tspRef || typeof tspRef !== 'object' || !tspRef.sync || !tspRef.seriesId) return;
      if (typeof value !== 'number' || !Number.isFinite(value)) return;
      seriesEntries.push({
        sync: tspRef.sync,
        datasource: 'BuyerIntentClusterRefreshSource',
        seriesId: tspRef.seriesId,
        points: [{ ts: observedAt, value }],
      });
      addedForCluster = true;
    };

    if (summary.window7d && typeof summary.window7d === 'object') {
      pushIfValid(p.gscImpressions7d, summary.window7d.impressions);
      pushIfValid(p.gscClicks7d, summary.window7d.clicks);
    }
    if (summary.window28d && typeof summary.window28d === 'object') {
      pushIfValid(p.gscImpressions28d, summary.window28d.impressions);
      pushIfValid(p.gscClicks28d, summary.window28d.clicks);
      pushIfValid(p.gscAvgPosition28d, summary.window28d.avgPosition);
    }
    if (addedForCluster) clustersWithMetrics += 1;
  }

  const ingestRes = await ingestFoundryTimeSeries({
    gatewayUrl: base,
    token,
    seriesEntries,
    fetcher,
    concurrency,
    timeoutMs,
    dryRun,
  });

  return {
    ...ingestRes,
    clustersScanned: clusters.length,
    clustersWithMetrics,
  };
}

const LOCAL_INTENT_GATEWAY = 'http://127.0.0.1:4780';

function retryableIntentResponse({ status, headers }, text) {
  if (![500, 502, 503, 504].includes(status)) return false;
  let details;
  try { details = JSON.parse(text); }
  catch {
    // 代理可返回纯文本或空的 502/503/504，损坏的 JSON 不应触发重试。
    return status !== 500 && !/json/i.test(headers?.get?.('content-type')) && !/^\s*[[{]/.test(text);
  }
  const flags = [details?.retryable, details?.error?.retryable];
  return !flags.includes(false) && (status !== 500 || flags.includes(true));
}

// 仅重读本机的只读函数。固定观察时刻和请求体，提交及索引确认在循环之外。
async function readIntentSignals({ base, local, token, body, timeoutMs, fetcher }) {
  const attemptMs = Math.max(timeoutMs, local ? 40_000 : 20_000);
  const deadline = performance.now() + Math.max(90_000, attemptMs);
  const name = 'SynthesizeIntentClusterPainSignals';
  for (let attempt = 0; ; attempt++) {
    const retry = local && attempt === 0;
    if (attempt) await delay(200);
    const start = performance.now();
    const ms = attempt ? Math.min(attemptMs, Math.ceil(deadline - start)) : attemptMs;
    if (ms <= 0) throw new Error(`${name} timeout`);
    const signal = AbortSignal.timeout(ms);
    let res, text;
    try {
      res = await fetcher(`${base}/ontology/functions`, {
        method: 'POST', body, signal, ...(local ? { redirect: 'error' } : {}),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      if (local && res.redirected) throw new Error('redirect');
      if (res.status === 404) return null;
      text = await res.text();
    } catch (err) {
      if (!local) throw err;
      // 响应体超时也可能显示为 AbortError，外部主动取消不重试。
      const timedOut = (!res || res.ok) &&
        (err?.name === 'TimeoutError' || signal.reason?.name === 'TimeoutError');
      if (retry && timedOut) continue;
      throw new Error(`${name} ${timedOut ? 'timeout' : 'read failed'}`);
    }
    if (!res.ok) {
      if (retry && retryableIntentResponse(res, text)) continue;
      throw new Error(`${name} HTTP ${res.status}${local ? '' : ': ' + text}`);
    }
    let data;
    try { data = JSON.parse(text); } catch { throw new Error(`${name} invalid JSON`); }
    if (!Array.isArray(data?.sourceRows) || data.error || data.ok === false ||
        (data.scannedPainSignals !== undefined && (!Number.isSafeInteger(data.scannedPainSignals) || data.scannedPainSignals < 0)) ||
        data.sourceRows.some(row => typeof row?.id !== 'string' || !row.id.trim())) {
      throw new Error(`${name} invalid response`);
    }
    if (local && signal.aborted && signal.reason?.name !== 'TimeoutError') throw new Error(`${name} read failed`);
    if (local && (signal.aborted || performance.now() >= Math.min(start + ms, deadline))) {
      if (retry) continue;
      throw new Error(`${name} timeout`);
    }
    return data;
  }
}

/**
 * Operational hook for CRM-only pain candidates & GEO-only citation gap updates:
 * invokes Foundry `SynthesizeIntentClusterPainSignals` and submits non-empty `sourceRows`
 * via native `submit_index` (`BuyerIntentClusterRefreshSource`) with zero sidecar services.
 */
export async function syncIntentClusterSignals({
  gatewayUrl = LOCAL_INTENT_GATEWAY,
  token = '',
  referenceTime = new Date().toISOString(),
  minPainFrequency = 2,
  fetcher = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  indexApplyTimeoutMs = 5_000,
  dryRun = false,
} = {}) {
  if (dryRun) {
    return { status: 'skipped', reason: 'dry_run', sourceRowsSubmitted: 0, provisionalCandidates: 0, geoGapUpdates: 0, crmMatchedUpdates: 0, warning: null };
  }
  if (!token) {
    return { status: 'skipped', reason: 'missing_token', sourceRowsSubmitted: 0, provisionalCandidates: 0, geoGapUpdates: 0, crmMatchedUpdates: 0, warning: null };
  }

  const base = gatewayUrl.replace(/\/+$/, '');
  let synth;
  try {
    synth = await readIntentSignals({
      base, local: gatewayUrl === LOCAL_INTENT_GATEWAY, token, timeoutMs, fetcher,
      body: JSON.stringify({
        function: 'SynthesizeIntentClusterPainSignals',
        input: { minPainFrequency, referenceTime },
      }),
    });
    if (synth === null) {
      return { status: 'unsupported', reason: 'function_not_available', sourceRowsSubmitted: 0, provisionalCandidates: 0, geoGapUpdates: 0, crmMatchedUpdates: 0, warning: null };
    }
  } catch (err) {
    return {
      status: 'error',
      sourceRowsSubmitted: 0,
      provisionalCandidates: 0,
      geoGapUpdates: 0,
      crmMatchedUpdates: 0,
      warning: sanitizeErrorMessage(err, token),
    };
  }

  const { sourceRows } = synth;
  const geoGapUpdates = Array.isArray(synth?.geoCitationGapUpdates) ? synth.geoCitationGapUpdates.length : 0;
  const crmMatchedUpdates = Array.isArray(synth?.crmMatchedClusterUpdates) ? synth.crmMatchedClusterUpdates.length : 0;
  const provisionalCandidates = Array.isArray(synth?.provisionalCandidates) ? synth.provisionalCandidates.length : 0;

  if (sourceRows.length === 0) {
    return {
      status: 'no_change',
      scannedPainSignals: synth?.scannedPainSignals ?? 0,
      sourceRowsSubmitted: 0,
      provisionalCandidates,
      geoGapUpdates,
      crmMatchedUpdates,
      warning: null,
    };
  }

  const batchPayload = {
    source: 'BuyerIntentClusterRefreshSource',
    stream: 'mdn-intent-cluster-signals',
    mode: 'batch',
    observedAt: referenceTime,
    rows: sourceRows,
    deleted: [],
  };
  const batchId = `intent-signals-${createHash('sha256').update(JSON.stringify(batchPayload)).digest('hex').slice(0, 24)}`;
  try {
    const idxRes = await fetcher(`${base}/ontology/services/submit_stream_batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        batchId,
        ...batchPayload,
      }),
      signal: AbortSignal.timeout(Math.max(timeoutMs, 20_000)),
    });
    const text = await idxRes.text();
    if (!idxRes.ok) {
      return {
        status: 'error',
        scannedPainSignals: synth?.scannedPainSignals ?? 0,
        sourceRowsSubmitted: 0,
        provisionalCandidates,
        geoGapUpdates,
        crmMatchedUpdates,
        warning: sanitizeErrorMessage(`submit_stream_batch BuyerIntentClusterRefreshSource HTTP ${idxRes.status}: ${text}`, token),
      };
    }
    const tx = text ? JSON.parse(text) : {};
    const receipt = await confirmIntentIndex({
      gatewayUrl: base, token, txIds: [tx?.id], fetcher, timeoutMs, maxWaitMs: indexApplyTimeoutMs,
    });
    return {
      ...receipt,
      scannedPainSignals: synth?.scannedPainSignals ?? 0,
      sourceRowsSubmitted: receipt.status === 'ok' ? sourceRows.length : 0,
      provisionalCandidates,
      geoGapUpdates,
      crmMatchedUpdates,
    };
  } catch (err) {
    return {
      status: 'error',
      scannedPainSignals: synth?.scannedPainSignals ?? 0,
      sourceRowsSubmitted: 0,
      provisionalCandidates,
      geoGapUpdates,
      crmMatchedUpdates,
      warning: sanitizeErrorMessage(err, token),
    };
  }
}

const PII_EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PII_CN_MOBILE_RE = /(?<![A-Za-z0-9])1[3-9]\d{9}(?![A-Za-z0-9])/g;
const PII_INTL_PHONE_RE = /(?<![A-Za-z0-9-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{3,4}[\s.-]\d{3,4}[\s.-]\d{3,4}(?![A-Za-z0-9-])/g;
const PII_IM_ID_RE = /\b(?:wxid_[A-Za-z0-9_-]+|ou_[A-Za-z0-9_-]+|oc_[A-Za-z0-9_-]+)\b/g;
const TEST_INQUIRY_PATTERN = /\btest\b|测试单|inq_test/i;

function scrubPiiText(raw, maxLen = 200) {
  if (raw === null || raw === undefined) return '';
  let text = String(raw);
  text = text.replace(PII_EMAIL_RE, '[REDACTED]');
  text = text.replace(PII_CN_MOBILE_RE, '[REDACTED]');
  text = text.replace(PII_INTL_PHONE_RE, '[REDACTED]');
  text = text.replace(PII_IM_ID_RE, '[REDACTED]');
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return maxLen > 0 ? text.slice(0, maxLen) : text;
}

function extractBitableText(raw, { preferLink = false } = {}) {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw.trim();
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw).trim();
  if (Array.isArray(raw)) {
    const parts = [];
    for (const item of raw) {
      if (item === null || item === undefined) continue;
      if (typeof item === 'string') {
        parts.push(item);
      } else if (typeof item === 'number' || typeof item === 'boolean') {
        parts.push(String(item));
      } else if (typeof item === 'object') {
        const piece = preferLink
          ? (item.link ?? item.url ?? item.text ?? item.value ?? '')
          : (item.text ?? item.value ?? item.name ?? item.link ?? '');
        if (piece !== null && piece !== undefined && String(piece).length > 0) {
          parts.push(String(piece));
        }
      }
    }
    return parts.join('').trim();
  }
  if (typeof raw === 'object') {
    const val = preferLink
      ? (raw.link ?? raw.url ?? raw.text ?? raw.value ?? '')
      : (raw.text ?? raw.value ?? raw.name ?? raw.link ?? '');
    return val === null || val === undefined ? '' : String(val).trim();
  }
  return '';
}

function extractBitableBoolean(raw) {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no' || lower === '') return false;
  }
  return false;
}

function extractBitableLinkedRecordIds(raw) {
  const out = [];
  const pushId = candidate => {
    if (typeof candidate !== 'string') return;
    const trimmed = candidate.trim();
    if (/^(?:rec[A-Za-z0-9]+|opp-[A-Za-z0-9._-]+)$/.test(trimmed)) {
      out.push(trimmed);
    }
  };
  const visit = val => {
    if (val === null || val === undefined) return;
    if (typeof val === 'string') {
      pushId(val);
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) visit(item);
      return;
    }
    if (typeof val === 'object') {
      if (typeof val.id === 'string') pushId(val.id);
      if (typeof val.record_id === 'string') pushId(val.record_id);
      if (Array.isArray(val.record_ids)) {
        for (const id of val.record_ids) pushId(id);
      }
      if (Array.isArray(val.link_record_ids)) {
        for (const id of val.link_record_ids) pushId(id);
      }
    }
  };
  visit(raw);
  return [...new Set(out)];
}

function normalizeFeishuTimestampUtc(raw) {
  if (raw === null || raw === undefined || raw === '') return '';
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw < 1e11 ? raw * 1000 : raw;
    const dt = new Date(ms);
    return Number.isFinite(dt.getTime()) ? dt.toISOString() : '';
  }
  const str = extractBitableText(raw);
  if (!str) return '';
  if (/^\d{10,13}$/.test(str)) {
    const num = Number(str);
    if (!Number.isFinite(num) || num <= 0) return '';
    const ms = str.length === 10 ? num * 1000 : num;
    const dt = new Date(ms);
    return Number.isFinite(dt.getTime()) ? dt.toISOString() : '';
  }
  const iso = parseValidIsoTimestamp(str);
  if (iso) {
    const dt = new Date(iso);
    return Number.isFinite(dt.getTime()) ? dt.toISOString() : '';
  }
  return '';
}

function normalizePagePath(raw, { defaultPath = '/', registeredPaths = null } = {}) {
  const extracted = extractBitableText(raw, { preferLink: true });
  if (!extracted) return defaultPath;
  let pathname = extracted;
  if (/^https?:\/\//i.test(extracted)) {
    try {
      pathname = new URL(extracted).pathname || '/';
    } catch {
      pathname = extracted;
    }
  } else {
    pathname = extracted.split(/[?#]/)[0];
  }
  pathname = scrubPiiText(pathname, 300);
  if (!pathname) return defaultPath;
  if (!pathname.startsWith('/')) pathname = `/${pathname}`;
  pathname = pathname.replace(/\/{2,}/g, '/');
  if (registeredPaths instanceof Set) {
    if (registeredPaths.has(pathname)) return pathname;
    if (pathname !== '/' && !pathname.endsWith('/') && registeredPaths.has(`${pathname}/`)) {
      return `${pathname}/`;
    }
    if (pathname !== '/' && pathname.endsWith('/') && registeredPaths.has(pathname.slice(0, -1))) {
      return pathname.slice(0, -1);
    }
  }
  return pathname;
}

function normalizeReferrerDomain(raw) {
  const extracted = extractBitableText(raw, { preferLink: true });
  if (!extracted) return null;
  if (/^https?:\/\//i.test(extracted)) {
    try {
      const host = new URL(extracted).hostname.toLowerCase().trim();
      return host ? scrubPiiText(host, 160) : null;
    } catch {
      // fall through
    }
  }
  const stripped = extracted.split(/[/?#]/)[0].trim().toLowerCase();
  const scrubbed = scrubPiiText(stripped, 160);
  return scrubbed || null;
}

function sanitizeAttributionValue(raw, maxLen = 160) {
  const text = scrubPiiText(extractBitableText(raw), maxLen);
  return text || null;
}

function readBitableField(fieldsObj, fieldKey, customFieldIds = null) {
  if (!fieldsObj || typeof fieldsObj !== 'object') return undefined;
  const spec = FEISHU_WEBSITE_INQUIRY_FIELDS[fieldKey];
  if (!spec) return undefined;
  const customId = customFieldIds?.[fieldKey];
  const candidateKeys = [
    ...(customId ? [customId] : []),
    spec.fieldId,
    ...spec.names,
  ];
  for (const key of candidateKeys) {
    if (Object.hasOwn(fieldsObj, key) && fieldsObj[key] !== undefined) {
      return fieldsObj[key];
    }
  }
  return undefined;
}

function projectSafeFeishuFields(rawFields, fieldIds) {
  const projected = {};
  if (!rawFields || typeof rawFields !== 'object') return projected;
  for (const key of Object.keys(FEISHU_WEBSITE_INQUIRY_FIELDS)) {
    const val = readBitableField(rawFields, key, fieldIds);
    if (val !== undefined) {
      const targetId = fieldIds?.[key] || FEISHU_WEBSITE_INQUIRY_FIELDS[key].fieldId;
      projected[targetId] = val;
    }
  }
  return projected;
}

function buildEffectiveFieldIds(seoCrmFields = null, overrideFieldIds = null) {
  const mapping = Object.fromEntries(
    Object.entries(FEISHU_WEBSITE_INQUIRY_FIELDS).map(([k, v]) => [k, v.fieldId]),
  );
  const seoCrmKeyMap = {
    id: 'inquiryId',
    receivedAt: 'receivedAt',
    landingPath: 'landingPagePath',
    opportunity: 'opportunity',
    test: 'isTest',
    channel: 'channel',
    source: 'source',
    scope: 'attributionScope',
    utmSource: 'utmSource',
    utmMedium: 'utmMedium',
    utmCampaign: 'utmCampaign',
    submitPagePath: 'submitPagePath',
    referrerDomain: 'referrerDomain',
    locale: 'locale',
  };
  if (seoCrmFields && typeof seoCrmFields === 'object') {
    for (const [crmKey, fieldSpec] of Object.entries(seoCrmFields)) {
      const targetKey = seoCrmKeyMap[crmKey];
      const fldId = typeof fieldSpec === 'string' ? fieldSpec : fieldSpec?.id;
      if (targetKey && typeof fldId === 'string' && /^fld\w+$/.test(fldId)) {
        mapping[targetKey] = fldId;
      }
    }
  }
  if (overrideFieldIds && typeof overrideFieldIds === 'object') {
    for (const [k, fldId] of Object.entries(overrideFieldIds)) {
      if (Object.hasOwn(mapping, k) && typeof fldId === 'string' && /^fld\w+$/.test(fldId)) {
        mapping[k] = fldId;
      }
    }
  }
  return mapping;
}

function resolveUserPath(rawPath, baseDir = null) {
  const trimmed = String(rawPath ?? '').trim();
  if (!trimmed) return '';
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2));
  }
  return baseDir ? resolve(baseDir, trimmed) : resolve(trimmed);
}

function scrubFeishuError(err, secrets = []) {
  let msg = sanitizeSecret(err, '');
  for (const secret of secrets) {
    if (secret) msg = sanitizeSecret(msg, secret);
  }
  return msg.replace(/\s+/g, ' ').trim().slice(0, 180) || 'Feishu request failed';
}

function makeIncompletePaginationError(message) {
  const err = new Error(message);
  err.incompletePagination = true;
  return err;
}

function serializeBoundedAttributionNotes(notesPayload, maxChars = MAX_EVIDENCE_NOTES_CHARS) {
  const direct = JSON.stringify(notesPayload);
  if (direct.length <= maxChars) return direct;

  const bounded = { ...notesPayload };
  const keys = Object.keys(bounded);
  for (let round = 0; round < 64; round += 1) {
    const serialized = JSON.stringify(bounded);
    if (serialized.length <= maxChars) return serialized;
    const overflow = serialized.length - maxChars;
    let longestKey = null;
    let longestLen = 0;
    for (const k of keys) {
      if (typeof bounded[k] === 'string' && bounded[k].length > longestLen) {
        longestKey = k;
        longestLen = bounded[k].length;
      }
    }
    if (!longestKey || longestLen === 0) break;
    const cut = Math.max(1, Math.min(longestLen, Math.ceil(overflow / 2)));
    const nextVal = bounded[longestKey].slice(0, Math.max(0, longestLen - cut)).replace(/[\uD800-\uDBFF]$/, '');
    bounded[longestKey] = nextVal || null;
  }
  const finalJson = JSON.stringify(bounded);
  if (finalJson.length <= maxChars) return finalJson;
  return JSON.stringify(Object.fromEntries(keys.map(k => [k, null])));
}

export function loadFeishuWebsiteInquiriesConfig({
  websiteRepoDir = DEFAULT_WEBSITE_REPO_DIR,
  seoCrmConfigPath = undefined,
  feishuConfigOverride = undefined,
  env = process.env,
} = {}) {
  if (feishuConfigOverride === null) {
    return {
      configured: false,
      reason: 'disabled_by_override',
      warning: null,
      tableId: DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID,
      configPath: null,
    };
  }

  let resolvedConfigPath = null;
  if (seoCrmConfigPath === null) {
    resolvedConfigPath = null;
  } else if (typeof seoCrmConfigPath === 'string' && seoCrmConfigPath.trim()) {
    resolvedConfigPath = resolveUserPath(seoCrmConfigPath);
  } else if (typeof env?.MDN_SEO_CRM_CONFIG_PATH === 'string' && env.MDN_SEO_CRM_CONFIG_PATH.trim()) {
    resolvedConfigPath = resolveUserPath(env.MDN_SEO_CRM_CONFIG_PATH);
  } else {
    const watchwordsPath = join(websiteRepoDir, 'data', 'seo', 'watchwords.json');
    if (existsSync(watchwordsPath)) {
      try {
        const ww = JSON.parse(readFileSync(watchwordsPath, 'utf8'));
        if (typeof ww?.businessReporting?.configFile === 'string' && ww.businessReporting.configFile.trim()) {
          resolvedConfigPath = resolveUserPath(ww.businessReporting.configFile, websiteRepoDir);
        }
      } catch {
        // Ignore unreadable watchwords.json; fall back to default config path
      }
    }
    if (!resolvedConfigPath) {
      resolvedConfigPath = DEFAULT_SEO_CRM_CONFIG_PATH;
    }
  }

  let fileCfg = {};
  let configWarning = null;
  if (resolvedConfigPath && existsSync(resolvedConfigPath)) {
    try {
      fileCfg = JSON.parse(readFileSync(resolvedConfigPath, 'utf8')) ?? {};
    } catch (err) {
      configWarning = `Invalid seo-crm.json (${scrubFeishuError(err)})`;
      fileCfg = {};
    }
  }

  const override = feishuConfigOverride && typeof feishuConfigOverride === 'object' ? feishuConfigOverride : {};
  const appToken = String(
    override.appToken
      ?? override.baseToken
      ?? env?.FEISHU_WEBSITE_INQUIRIES_APP_TOKEN
      ?? env?.FEISHU_BITABLE_APP_TOKEN
      ?? fileCfg.baseToken
      ?? '',
  ).trim();
  const tableId = String(
    override.tableId
      ?? env?.FEISHU_WEBSITE_INQUIRIES_TABLE_ID
      ?? fileCfg?.inquiries?.tableId
      ?? DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID,
  ).trim() || DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID;
  const appId = String(override.appId ?? env?.FEISHU_APP_ID ?? '').trim();
  const appSecret = String(override.appSecret ?? env?.FEISHU_APP_SECRET ?? '').trim();
  const accessToken = String(override.accessToken ?? env?.FEISHU_TENANT_ACCESS_TOKEN ?? '').trim();
  const openApiBase = String(
    override.openApiBase ?? env?.FEISHU_OPENAPI_BASE ?? DEFAULT_FEISHU_OPENAPI_BASE,
  ).trim().replace(/\/+$/, '');
  const larkCliPath = String(override.larkCliPath ?? env?.MDN_LARK_CLI_PATH ?? 'lark-cli').trim() || 'lark-cli';
  const transport = override.transport ?? null;
  const fieldIds = buildEffectiveFieldIds(fileCfg?.inquiries?.fields, override.fieldIds);
  const safeFieldIds = [...new Set(Object.values(fieldIds))];

  if (!appToken) {
    return {
      configured: false,
      reason: configWarning ? 'config_invalid' : 'not_configured',
      warning: configWarning,
      tableId,
      fieldIds,
      safeFieldIds,
      configPath: resolvedConfigPath,
    };
  }

  return {
    configured: true,
    appToken,
    tableId,
    appId,
    appSecret,
    accessToken,
    openApiBase,
    larkCliPath,
    transport,
    fieldIds,
    safeFieldIds,
    configPath: resolvedConfigPath,
  };
}

function defaultLarkCliRunner(larkCliPath, args, cwd, timeoutMs) {
  const res = spawnSync(larkCliPath, args, {
    cwd,
    encoding: 'utf8',
    timeout: Math.max(5_000, timeoutMs),
    maxBuffer: 4 * 1024 * 1024,
  });
  if (res.error) {
    const code = res.error.code || 'SPAWN_ERROR';
    throw new Error(`lark-cli unavailable (${code})`);
  }
  if (res.status !== 0) {
    // CLI stderr/stdout may contain sensitive context; never echo raw output.
    throw new Error(`lark-cli base +record-list exited with code ${res.status}`);
  }
  return { ok: true };
}

function fetchFeishuWebsiteInquiriesViaLarkCli(config, {
  larkCliRunner = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxPages = DEFAULT_FEISHU_MAX_PAGES,
} = {}) {
  const scratchDir = mkdtempSync(join(tmpdir(), 'mdn-feishu-inquiries-'));
  try {
    chmodSync(scratchDir, 0o700);
    const runner = larkCliRunner
      ?? ((args, cwd) => defaultLarkCliRunner(config.larkCliPath, args, cwd, Math.max(timeoutMs, 30_000)));
    const safeIdSet = new Set(config.safeFieldIds);
    const effectiveMaxPages = Math.max(1, Number.isInteger(maxPages) ? maxPages : DEFAULT_FEISHU_MAX_PAGES);
    const records = [];
    let offset = 0;
    const seenOffsets = new Set([0]);
    let firstRev = null;
    let pagesFetched = 0;
    let completed = false;

    for (let page = 0; page < effectiveMaxPages; page += 1) {
      const filename = `inquiries-${page}.ndjson`;
      const args = [
        'base', '+record-list',
        '--base-token', config.appToken,
        '--table-id', config.tableId,
        '--format', 'ndjson',
        '--output', filename,
        '--offset', String(offset),
        '--limit', '2000',
        '--as', 'user',
        ...config.safeFieldIds.flatMap(id => ['--field-id', id]),
      ];
      runner(args, scratchDir);

      const manifestPath = join(scratchDir, filename.replace(/\.ndjson$/, '.manifest.json'));
      const dataPath = join(scratchDir, filename);
      if (!existsSync(manifestPath) || !existsSync(dataPath)) {
        throw new Error('lark-cli NDJSON export manifest or data file missing');
      }
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (
        manifest.base_token !== config.appToken ||
        manifest.table_id !== config.tableId ||
        typeof manifest.has_more !== 'boolean'
      ) {
        throw new Error('Feishu Bitable export manifest metadata mismatch');
      }
      if (firstRev === null && manifest.rev !== undefined) {
        firstRev = manifest.rev;
      } else if (firstRev !== null && manifest.rev !== undefined && manifest.rev !== firstRev) {
        throw new Error('Feishu Bitable snapshot revision changed during pagination');
      }

      const rawLines = readFileSync(dataPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line));
      if (Number.isInteger(manifest.records_count) && manifest.records_count !== rawLines.length) {
        throw new Error('Feishu Bitable export row count mismatch');
      }

      const colNameToSafeFieldId = new Map();
      for (const [colName, colMeta] of Object.entries(manifest.columns ?? {})) {
        const fid = colMeta?.field_id;
        if (typeof fid === 'string' && safeIdSet.has(fid)) {
          colNameToSafeFieldId.set(colName, fid);
        }
      }

      for (const rawRow of rawLines) {
        const recordId = typeof rawRow?.record_id === 'string' ? rawRow.record_id : '';
        const fields = {};
        for (const [colName, fieldId] of colNameToSafeFieldId.entries()) {
          if (Object.hasOwn(rawRow, colName)) {
            fields[fieldId] = rawRow[colName];
          }
        }
        // Fallback when manifest.columns is minimal (e.g. unit tests passing direct field IDs or Chinese names)
        if (colNameToSafeFieldId.size === 0) {
          Object.assign(fields, projectSafeFeishuFields(rawRow, config.fieldIds));
        }
        records.push({
          record_id: recordId,
          fields,
        });
      }

      pagesFetched += 1;
      if (manifest.has_more === false) {
        completed = true;
        break;
      }
      if (!Number.isInteger(manifest.next_offset) || manifest.next_offset <= offset || seenOffsets.has(manifest.next_offset)) {
        throw makeIncompletePaginationError('Feishu Bitable pagination incomplete (stalled or invalid next_offset)');
      }
      seenOffsets.add(manifest.next_offset);
      offset = manifest.next_offset;
    }

    if (!completed) {
      throw makeIncompletePaginationError(
        `Feishu Bitable pagination incomplete (reached ${effectiveMaxPages}-page cap with has_more=true)`,
      );
    }

    return {
      status: 'measured',
      transport: 'lark_cli',
      tableId: config.tableId,
      fieldIds: config.fieldIds,
      incompletePagination: false,
      warning: null,
      records,
      stats: {
        recordsFetched: records.length,
        pagesFetched,
      },
    };
  } finally {
    rmSync(scratchDir, { recursive: true, force: true });
  }
}

async function fetchFeishuWebsiteInquiriesViaOpenApi(config, {
  fetcher = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxPages = DEFAULT_FEISHU_MAX_PAGES,
} = {}) {
  let token = config.accessToken;
  const secretsToScrub = [config.appSecret, config.accessToken].filter(Boolean);
  const scrub = err => scrubFeishuError(err, secretsToScrub);
  const effectiveMaxPages = Math.max(1, Number.isInteger(maxPages) ? maxPages : DEFAULT_FEISHU_MAX_PAGES);

  try {
    if (!token) {
      if (!config.appId || !config.appSecret) {
        return {
          status: 'unavailable',
          transport: 'openapi',
          tableId: config.tableId,
          fieldIds: config.fieldIds,
          incompletePagination: false,
          warning: 'Feishu OpenAPI credentials unavailable (missing FEISHU_APP_ID/FEISHU_APP_SECRET)',
          records: [],
          stats: { recordsFetched: 0, pagesFetched: 0 },
        };
      }
      const authRes = await fetcher(`${config.openApiBase}/auth/v3/tenant_access_token/internal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const authText = await authRes.text();
      let authJson = {};
      try {
        authJson = authText ? JSON.parse(authText) : {};
      } catch {
        authJson = {};
      }
      if (!authRes.ok || authJson.code !== 0 || !authJson.tenant_access_token) {
        throw new Error(`Feishu auth failed (HTTP ${authRes.status}, code ${authJson.code ?? 'unknown'})`);
      }
      token = String(authJson.tenant_access_token).trim();
      secretsToScrub.push(token);
    }

    // Step 1: Fetch table field schema metadata only (zero records, zero PII)
    // to resolve allowlisted safeFieldIds -> current field_name for server-side projection.
    const safeIdSet = new Set(config.safeFieldIds);
    const safeFieldNameToId = new Map();
    const matchedSafeFieldIds = new Set();
    let fieldsPageToken = '';
    const seenFieldsPageTokens = new Set();
    let fieldsCompleted = false;

    for (let page = 0; page < effectiveMaxPages; page += 1) {
      const fqs = new URLSearchParams({ page_size: '100' });
      if (fieldsPageToken) fqs.set('page_token', fieldsPageToken);
      const fieldsUrl = `${config.openApiBase}/bitable/v1/apps/${encodeURIComponent(config.appToken)}/tables/${encodeURIComponent(config.tableId)}/fields?${fqs.toString()}`;
      const fRes = await fetcher(fieldsUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const fText = await fRes.text();
      let fData = {};
      try {
        fData = fText ? JSON.parse(fText) : {};
      } catch {
        fData = {};
      }
      if (!fRes.ok || (fData.code !== undefined && fData.code !== 0)) {
        throw new Error(`Feishu Bitable fields metadata read failed (HTTP ${fRes.status}, code ${fData.code ?? 'unknown'})`);
      }
      if (!Array.isArray(fData?.data?.items)) throw makeIncompletePaginationError('Missing Bitable fields');
      const fieldItems = fData.data.items;
      for (const field of fieldItems) {
        const fid = String(field?.field_id ?? field?.id ?? '').trim();
        const fname = String(field?.field_name ?? field?.name ?? '').trim();
        if (fid && fname && safeIdSet.has(fid)) {
          safeFieldNameToId.set(fname, fid);
          matchedSafeFieldIds.add(fid);
        }
      }
      const hasMore = fData?.data?.has_more;
      if (hasMore === false) {
        fieldsCompleted = true;
        break;
      }
      if (hasMore !== true) {
        throw makeIncompletePaginationError('Feishu Bitable fields pagination incomplete (missing boolean has_more)');
      }
      const nextToken = typeof fData?.data?.page_token === 'string' ? fData.data.page_token.trim() : '';
      if (!nextToken || seenFieldsPageTokens.has(nextToken)) {
        throw makeIncompletePaginationError('Feishu Bitable fields pagination incomplete (missing or repeated page_token)');
      }
      seenFieldsPageTokens.add(nextToken);
      fieldsPageToken = nextToken;
    }

    if (!fieldsCompleted) {
      throw makeIncompletePaginationError(
        `Feishu Bitable fields pagination incomplete (reached ${effectiveMaxPages}-page cap with has_more=true)`,
      );
    }

    if (safeFieldNameToId.size === 0 || !matchedSafeFieldIds.has(config.fieldIds.inquiryId)) {
      throw new Error('Feishu Bitable table schema missing required safe inquiry fields; failing closed');
    }

    const resolvedSafeFieldNames = [...safeFieldNameToId.keys()].sort((a, b) => a.localeCompare(b));

    // Step 2: Server-side projected search (`POST .../records/search`) passing ONLY allowlisted field_names
    // so non-allowlisted PII columns NEVER leave Feishu over HTTP.
    const records = [];
    let pageToken = '';
    const seenPageTokens = new Set();
    let pagesFetched = 0;
    let completed = false;

    for (let page = 0; page < effectiveMaxPages; page += 1) {
      const qs = new URLSearchParams({ page_size: '500' });
      if (pageToken) qs.set('page_token', pageToken);
      const url = `${config.openApiBase}/bitable/v1/apps/${encodeURIComponent(config.appToken)}/tables/${encodeURIComponent(config.tableId)}/records/search?${qs.toString()}`;
      const res = await fetcher(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          field_names: resolvedSafeFieldNames,
          automatic_fields: true,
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
      if (!res.ok || (data.code !== undefined && data.code !== 0)) {
        throw new Error(`Feishu Bitable records search failed (HTTP ${res.status}, code ${data.code ?? 'unknown'})`);
      }
      if (!Array.isArray(data?.data?.items)) throw makeIncompletePaginationError('Missing Bitable records');
      for (const item of data.data.items) {
        const rawFields = item?.fields && typeof item.fields === 'object' ? item.fields : {};
        const projectedFields = {};
        for (const [colName, fieldId] of safeFieldNameToId.entries()) {
          if (Object.hasOwn(rawFields, colName) && rawFields[colName] !== undefined) {
            projectedFields[fieldId] = rawFields[colName];
          }
        }
        records.push({
          record_id: typeof item?.record_id === 'string' ? item.record_id : '',
          created_time: item?.created_time ?? null,
          fields: projectedFields,
        });
      }
      pagesFetched += 1;
      const hasMore = data?.data?.has_more;
      if (hasMore === false) {
        completed = true;
        break;
      }
      if (hasMore !== true) {
        throw makeIncompletePaginationError('Feishu Bitable pagination incomplete (missing boolean has_more)');
      }
      const nextToken = typeof data?.data?.page_token === 'string' ? data.data.page_token.trim() : '';
      if (!nextToken) {
        throw makeIncompletePaginationError('Feishu Bitable pagination incomplete (has_more=true with empty page_token)');
      }
      if (seenPageTokens.has(nextToken)) {
        throw makeIncompletePaginationError('Feishu Bitable pagination incomplete (repeated/stalled page_token)');
      }
      seenPageTokens.add(nextToken);
      pageToken = nextToken;
    }

    if (!completed) {
      throw makeIncompletePaginationError(
        `Feishu Bitable pagination incomplete (reached ${effectiveMaxPages}-page cap with has_more=true)`,
      );
    }

    return {
      status: 'measured',
      transport: 'openapi',
      tableId: config.tableId,
      fieldIds: config.fieldIds,
      incompletePagination: false,
      warning: null,
      records,
      stats: {
        recordsFetched: records.length,
        pagesFetched,
      },
    };
  } catch (err) {
    return {
      status: 'unavailable',
      transport: 'openapi',
      tableId: config.tableId,
      fieldIds: config.fieldIds,
      incompletePagination: Boolean(err?.incompletePagination),
      warning: scrub(err),
      records: [],
      stats: { recordsFetched: 0, pagesFetched: 0 },
    };
  }
}

export async function fetchFeishuWebsiteInquiries({
  websiteRepoDir = DEFAULT_WEBSITE_REPO_DIR,
  seoCrmConfigPath = undefined,
  feishuConfigOverride = undefined,
  skipFeishuInquiries = false,
  feishuInquiriesFetcher = null,
  larkCliRunner = null,
  fetcher = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxPages = DEFAULT_FEISHU_MAX_PAGES,
  env = process.env,
} = {}) {
  if (skipFeishuInquiries) {
    return {
      status: 'skipped',
      transport: null,
      tableId: DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID,
      incompletePagination: false,
      warning: 'Skipped via --skip-feishu-inquiries',
      records: [],
      stats: { recordsFetched: 0, pagesFetched: 0 },
    };
  }

  const config = loadFeishuWebsiteInquiriesConfig({
    websiteRepoDir,
    seoCrmConfigPath,
    feishuConfigOverride,
    env,
  });

  if (typeof feishuInquiriesFetcher === 'function') {
    try {
      const injected = await feishuInquiriesFetcher(config);
      if (Array.isArray(injected)) {
        return {
          status: 'measured',
          transport: 'injected',
          tableId: config.tableId ?? DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID,
          fieldIds: config.fieldIds,
          incompletePagination: false,
          warning: null,
          records: injected,
          stats: { recordsFetched: injected.length, pagesFetched: 1 },
        };
      }
      const recs = Array.isArray(injected?.records) ? injected.records : [];
      return {
        status: injected?.status ?? 'measured',
        transport: injected?.transport ?? 'injected',
        tableId: injected?.tableId ?? config.tableId ?? DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID,
        fieldIds: injected?.fieldIds ?? config.fieldIds,
        incompletePagination: Boolean(injected?.incompletePagination),
        warning: injected?.warning ?? null,
        records: recs,
        stats: {
          recordsFetched: injected?.stats?.recordsFetched ?? recs.length,
          pagesFetched: injected?.stats?.pagesFetched ?? 1,
        },
      };
    } catch (err) {
      return {
        status: 'error',
        transport: 'injected',
        tableId: config.tableId ?? DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID,
        fieldIds: config.fieldIds,
        incompletePagination: Boolean(err?.incompletePagination),
        warning: scrubFeishuError(err, [config.appSecret, config.accessToken]),
        records: [],
        stats: { recordsFetched: 0, pagesFetched: 0 },
      };
    }
  }

  if (!config.configured) {
    return {
      status: config.warning ? 'error' : 'not_configured',
      transport: null,
      tableId: config.tableId,
      fieldIds: config.fieldIds,
      incompletePagination: false,
      warning: config.warning,
      records: [],
      stats: { recordsFetched: 0, pagesFetched: 0 },
    };
  }

  const useOpenApi =
    config.transport === 'openapi' ||
    (!config.transport && Boolean(config.accessToken || (config.appId && config.appSecret)));

  if (useOpenApi) {
    return fetchFeishuWebsiteInquiriesViaOpenApi(config, { fetcher, timeoutMs, maxPages });
  }

  try {
    return fetchFeishuWebsiteInquiriesViaLarkCli(config, { larkCliRunner, timeoutMs, maxPages });
  } catch (err) {
    return {
      status: 'unavailable',
      transport: 'lark_cli',
      tableId: config.tableId,
      fieldIds: config.fieldIds,
      incompletePagination: Boolean(err?.incompletePagination),
      warning: scrubFeishuError(err, [config.appSecret, config.accessToken]),
      records: [],
      stats: { recordsFetched: 0, pagesFetched: 0 },
    };
  }
}

function buildOpportunityLookup(existingOpportunities = []) {
  const oppById = new Map();
  const oppByRecordId = new Map();
  for (const oppRow of existingOpportunities) {
    const p = oppRow?.properties ?? oppRow;
    const oppId = String(oppRow?.ref?.id ?? p?.id ?? '').trim();
    if (!oppId) continue;
    oppById.set(oppId, p);

    const idCanonMatch = /^opp-opp_(rec[A-Za-z0-9]+)$/.exec(oppId);
    if (idCanonMatch) {
      oppByRecordId.set(idCanonMatch[1], oppId);
    }
    const idDirectMatch = /^opp-(rec[A-Za-z0-9]+)$/.exec(oppId);
    if (idDirectMatch && !oppByRecordId.has(idDirectMatch[1])) {
      oppByRecordId.set(idDirectMatch[1], oppId);
    }
    const srcId = String(p?.sourceId ?? '').trim();
    const srcCanonMatch = /^opp_(rec[A-Za-z0-9]+)$/.exec(srcId);
    if (srcCanonMatch && !oppByRecordId.has(srcCanonMatch[1])) {
      oppByRecordId.set(srcCanonMatch[1], oppId);
    }
    if (/^rec[A-Za-z0-9]+$/.test(srcId) && !oppByRecordId.has(srcId)) {
      oppByRecordId.set(srcId, oppId);
    }
    const feishuRecId = String(p?.feishuRecordId ?? '').trim();
    if (/^rec[A-Za-z0-9]+$/.test(feishuRecId) && !oppByRecordId.has(feishuRecId)) {
      oppByRecordId.set(feishuRecId, oppId);
    }
  }
  return { oppById, oppByRecordId };
}

function resolveLinkedOpportunityId(rawOpportunity, oppLookup) {
  const linkedIds = extractBitableLinkedRecordIds(rawOpportunity);
  if (linkedIds.length === 0) return '';
  const sorted = [...linkedIds].sort((a, b) => a.localeCompare(b));
  // Prefer an exact match against existingOpportunities (opp-opp_<rec>, opp-<rec>, or sourceId/feishuRecordId)
  for (const recId of sorted) {
    if (recId.startsWith('opp-') && oppLookup.oppById.has(recId)) return recId;
    if (oppLookup.oppById.has(`opp-opp_${recId}`)) return `opp-opp_${recId}`;
    if (oppLookup.oppById.has(`opp-${recId}`)) return `opp-${recId}`;
    if (oppLookup.oppByRecordId.has(recId)) return oppLookup.oppByRecordId.get(recId);
  }
  const primary = sorted[0];
  if (primary.startsWith('opp-')) return primary;
  // Canonical MDNCompany CRM Opportunity ID format (sync-crm-state.mjs:481, CRM-MAPPING-SPEC.md:70)
  return `opp-opp_${primary}`;
}

function buildActiveHypothesesByPath({
  existingWebPages = [],
  existingHypotheses = [],
  hypothesisTargetPathsById = null,
} = {}) {
  const pagePathById = new Map();
  for (const row of existingWebPages) {
    const p = row?.properties ?? row;
    const id = String(row?.ref?.id ?? p?.id ?? '').trim();
    const path = String(p?.path ?? '').trim();
    if (id && path) pagePathById.set(id, path);
  }

  const targetPathsLookup = new Map();
  if (hypothesisTargetPathsById instanceof Map) {
    for (const [k, v] of hypothesisTargetPathsById.entries()) {
      targetPathsLookup.set(k, Array.isArray(v) ? v : [v]);
    }
  } else if (hypothesisTargetPathsById && typeof hypothesisTargetPathsById === 'object') {
    for (const [k, v] of Object.entries(hypothesisTargetPathsById)) {
      targetPathsLookup.set(k, Array.isArray(v) ? v : [v]);
    }
  }

  const byPath = new Map();
  for (const hyp of existingHypotheses) {
    const p = hyp?.properties ?? hyp;
    const hypId = String(hyp?.ref?.id ?? p?.id ?? '').trim();
    if (!hypId) continue;
    const stage = String(p?.stage ?? '').trim().toLowerCase();
    if (stage && !ACTIVE_GROWTH_HYPOTHESIS_STAGE_SET.has(stage)) continue;

    const candidatePaths = new Set();
    for (const mapped of targetPathsLookup.get(hypId) ?? []) {
      if (typeof mapped === 'string' && mapped.trim()) candidatePaths.add(mapped.trim());
    }
    for (const inlinePath of [hyp?.targetPagePath, p?.targetPagePath, hyp?.landingPagePath, p?.landingPagePath]) {
      if (typeof inlinePath === 'string' && inlinePath.trim()) candidatePaths.add(inlinePath.trim());
    }
    for (const targetPageId of [hyp?.targetPageId, p?.targetPageId, hyp?.targetPage?.id, p?.targetPage?.id]) {
      const resolvedPath = targetPageId ? pagePathById.get(String(targetPageId).trim()) : null;
      if (resolvedPath) candidatePaths.add(resolvedPath);
    }

    for (const path of candidatePaths) {
      if (!byPath.has(path)) byPath.set(path, []);
      byPath.get(path).push(hypId);
    }
  }

  for (const [path, ids] of byPath.entries()) {
    byPath.set(path, [...new Set(ids)].sort((a, b) => a.localeCompare(b)));
  }
  return byPath;
}

async function resolveActiveHypothesisTargetPaths({
  gatewayUrl,
  token,
  existingWebPages = [],
  existingHypotheses = [],
  fetcher = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  concurrency = 4,
  strict = false,
} = {}) {
  const result = new Map();
  if (!gatewayUrl || !token || !Array.isArray(existingHypotheses) || existingHypotheses.length === 0) {
    return result;
  }
  const pagePathById = new Map();
  for (const row of existingWebPages) {
    const p = row?.properties ?? row;
    const id = String(row?.ref?.id ?? p?.id ?? '').trim();
    const path = String(p?.path ?? '').trim();
    if (id && path) pagePathById.set(id, path);
  }
  const activeHypIds = existingHypotheses
    .map(h => ({ id: String(h?.ref?.id ?? h?.properties?.id ?? h?.id ?? '').trim(), stage: String(h?.properties?.stage ?? h?.stage ?? '').trim().toLowerCase() }))
    .filter(h => h.id && (!h.stage || ACTIVE_GROWTH_HYPOTHESIS_STAGE_SET.has(h.stage)))
    .map(h => h.id);
  if (activeHypIds.length === 0) return result;

  const base = gatewayUrl.replace(/\/+$/, '');
  await mapWithConcurrency(activeHypIds, concurrency, async hypId => {
    try {
      const res = await fetcher(`${base}/ontology/services/follow_links`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          object: { type: 'GrowthHypothesis', id: hypId },
          link: 'targetPage',
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error('Follow targetPage failed');
      const data = await res.json();
      if (strict && ((!Array.isArray(data) && !Array.isArray(data?.items)) ||
          data.hasMore || data.has_more || data.nextCursor || data.cursor)) throw new Error('Incomplete targetPage');
      const targets = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
      const paths = [];
      for (const item of targets) {
        const p = item?.properties ?? item;
        const pageId = String(item?.ref?.id ?? p?.id ?? '').trim();
        const resolvedPath = String(p?.path ?? pagePathById.get(pageId) ?? '').trim();
        if (strict && (!resolvedPath || pagePathById.get(pageId) !== resolvedPath)) throw new Error('Unknown targetPage');
        if (resolvedPath) paths.push(resolvedPath);
      }
      if (paths.length > 0) {
        result.set(hypId, [...new Set(paths)].sort((a, b) => a.localeCompare(b)));
      }
    } catch (err) {
      if (strict) throw err;
      // Non-fatal: follow_links is optional enrichment for hypothesisId attribution
    }
  });

  return result;
}

export function mapFeishuWebsiteInquiryRecord(
  record,
  {
    registeredPaths = new Set(),
    oppLookup = { oppById: new Map(), oppByRecordId: new Map() },
    activeHypothesesByPath = new Map(),
    existingEvidenceIdByInquiryId = null,
    fieldIds = null,
  } = {},
) {
  if (!record || typeof record !== 'object') return null;
  const fieldsObj = record.fields && typeof record.fields === 'object' ? record.fields : record;
  const recordId = String(record.record_id ?? record.recordId ?? '').trim();

  const inquiryId = scrubPiiText(extractBitableText(readBitableField(fieldsObj, 'inquiryId', fieldIds)), 120);
  const rawLanding = readBitableField(fieldsObj, 'landingPagePath', fieldIds);
  const landingPagePath = normalizePagePath(rawLanding, { defaultPath: '/', registeredPaths });
  const landingPageRegistered = Boolean(landingPagePath && registeredPaths.has(landingPagePath));

  const occurredAt =
    normalizeFeishuTimestampUtc(readBitableField(fieldsObj, 'receivedAt', fieldIds)) ||
    normalizeFeishuTimestampUtc(record.created_time ?? record.createdTime);
  // Immutable first-recorded timestamp (Evidence.recordedAt semantics in foundation.mjs:162).
  // Never derive from last_modified_time (diverges across lark-cli vs OpenAPI and causes churn on unprojected edits).
  const recordedAt =
    normalizeFeishuTimestampUtc(record.created_time ?? record.createdTime) ||
    occurredAt;

  const rawOpp = readBitableField(fieldsObj, 'opportunity', fieldIds);
  const matchedOpportunityId = resolveLinkedOpportunityId(rawOpp, oppLookup);
  const confirmationState = matchedOpportunityId ? 'confirmed' : 'provisional';

  const rawIsTest = readBitableField(fieldsObj, 'isTest', fieldIds);
  const isTest = extractBitableBoolean(rawIsTest) || TEST_INQUIRY_PATTERN.test(inquiryId);

  const rawSubmitPage = readBitableField(fieldsObj, 'submitPagePath', fieldIds);
  const submitPagePath = extractBitableText(rawSubmitPage, { preferLink: true })
    ? normalizePagePath(rawSubmitPage, { defaultPath: '', registeredPaths })
    : null;

  const notesPayload = {
    utmSource: sanitizeAttributionValue(readBitableField(fieldsObj, 'utmSource', fieldIds)),
    utmMedium: sanitizeAttributionValue(readBitableField(fieldsObj, 'utmMedium', fieldIds)),
    utmCampaign: sanitizeAttributionValue(readBitableField(fieldsObj, 'utmCampaign', fieldIds)),
    submitPagePath: submitPagePath || null,
    attributionScope: sanitizeAttributionValue(readBitableField(fieldsObj, 'attributionScope', fieldIds)),
    channel: sanitizeAttributionValue(readBitableField(fieldsObj, 'channel', fieldIds)),
    source: sanitizeAttributionValue(readBitableField(fieldsObj, 'source', fieldIds)),
    referrerDomain: normalizeReferrerDomain(readBitableField(fieldsObj, 'referrerDomain', fieldIds)),
    locale: sanitizeAttributionValue(readBitableField(fieldsObj, 'locale', fieldIds), 32),
  };
  const notes = serializeBoundedAttributionNotes(notesPayload, MAX_EVIDENCE_NOTES_CHARS);

  const hypothesisId = activeHypothesesByPath.get(landingPagePath)?.[0] ?? '';

  const fallbackDigest = createHash('sha256')
    .update(JSON.stringify([recordId, occurredAt, landingPagePath, notes]))
    .digest('hex')
    .slice(0, 12);
  const safeIdSuffix = (inquiryId || recordId || fallbackDigest)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || fallbackDigest;
  // Preserve existing Gateway funnel Evidence.id for the same inquiryId (e.g. legacy ev-funnel-<digest>)
  // so fullSyncBehavior:'upsert' updates in-place without leaving duplicate stale Evidence objects.
  // For new inquiries, emit canonical ev-funnel-inq-<inquiryId> (matching FIELD_AUTHORITY.Evidence writerByPrefix).
  const preservedExistingId = inquiryId && existingEvidenceIdByInquiryId instanceof Map
    ? String(existingEvidenceIdByInquiryId.get(inquiryId) ?? '').trim()
    : '';
  const id = (preservedExistingId || `ev-funnel-inq-${safeIdSuffix}`).slice(0, 200);
  const name = `Website Inquiry Attribution: ${landingPagePath} (${inquiryId || recordId || fallbackDigest})`.slice(0, 500);
  // 'outreach_activity' satisfies strict Evidence.kind enum in crm-and-outreach.mjs & Foundry model.parseObject.
  const kind = 'outreach_activity';
  const sourceRef = landingPagePath;
  const sourceSystem = 'website_inquiry';
  const sourceId = inquiryId;

  const contentHash = createHash('sha256')
    .update(JSON.stringify([
      id,
      name,
      kind,
      sourceRef,
      occurredAt,
      recordedAt,
      sourceSystem,
      sourceId,
      confirmationState,
      notes,
      matchedOpportunityId,
      inquiryId,
      hypothesisId,
      landingPagePath,
      isTest,
      landingPageRegistered,
    ]))
    .digest('hex')
    .slice(0, 12);
  const sourceVersion = `feishu-website-inquiries:${contentHash}`;

  return {
    row: {
      id,
      name,
      kind,
      sourceRef,
      sourceVersion,
      occurredAt,
      recordedAt,
      sourceSystem,
      sourceId,
      confirmationState,
      notes,
      matchedOpportunityId,
      inquiryId,
      hypothesisId,
      landingPagePath,
      isTest,
      landingPageRegistered,
    },
    recordId,
  };
}

function parseFunnelAttributionFromEvidence(ev) {
  const p = ev?.properties ?? ev;
  if (!p) return null;
  const sourceRef = String(p.sourceRef ?? '');
  const sourceSystem = String(p.sourceSystem ?? '');
  const isFunnelRef = sourceRef.startsWith('growth-funnel:') || sourceRef.startsWith('website-inquiry:');
  const isFunnelSystem = ['pipe-mdn-crm-funnel-link', 'website_inquiry', 'website_inquiry_crm', 'mandonothing_website'].includes(sourceSystem);
  if (!isFunnelRef && !isFunnelSystem) return null;

  let hypothesisId = '';
  let landingPagePath = '';
  const match = /^growth-funnel:([^:]+):(\/[^?\s#]*)$/.exec(sourceRef);
  if (match) {
    hypothesisId = match[1];
    landingPagePath = match[2];
  } else if (sourceSystem === 'website_inquiry' && sourceRef.startsWith('/')) {
    landingPagePath = sourceRef.split(/[?#]/)[0];
  } else {
    const pathMatch = /(\/(?:zh\/)?(?:guides|services|ontology|practice|about|contact)\/[^\s,;)"]*)/.exec(String(p.notes ?? '') + ' ' + sourceRef);
    if (pathMatch) landingPagePath = pathMatch[1];
  }
  const inquiryId = String(p.sourceId ?? '').trim();
  const evId = String(ev?.ref?.id ?? p.id ?? '').trim();
  return {
    id: evId,
    name: p.name ?? `官网询盘归因 ${inquiryId || evId}`,
    kind: p.kind ?? 'outreach_activity',
    sourceRef: sourceRef || `growth-funnel:${hypothesisId || 'organic'}:${landingPagePath || '/'}`,
    sourceVersion: p.sourceVersion ?? 'v1',
    occurredAt: p.occurredAt ?? p.recordedAt ?? '',
    recordedAt: p.recordedAt ?? p.occurredAt ?? '',
    sourceSystem: sourceSystem === 'website_inquiry' ? 'website_inquiry' : 'pipe-mdn-crm-funnel-link',
    sourceId: inquiryId || evId,
    confirmationState: p.confirmationState ?? 'provisional',
    notes: p.notes ?? '',
    matchedOpportunityId: String(p.matchedOpportunityId ?? '').trim(),
    inquiryId,
    hypothesisId,
    landingPagePath,
    isTest: sourceSystem === 'website_inquiry'
      ? TEST_INQUIRY_PATTERN.test(inquiryId)
      : TEST_INQUIRY_PATTERN.test(`${p.name ?? ''} ${inquiryId} ${p.notes ?? ''}`),
  };
}

// 普通提取保留历史合并策略；出具凭证前不能靠 newest-wins 或首项消解业务身份。
function verifyInquiryOwnership(records, mapped, fieldIds, opportunities, evidence) {
  const byInquiry = new Map();
  const recordOwners = new Map();
  const seenRows = new Map();
  const conflict = () => { throw new Error('询盘归属冲突'); };
  function claim(inquiry, system, oppId, rowId) {
    if (!inquiry || !/^[A-Za-z0-9._-]+$/.test(inquiry)) throw new Error('询盘身份缺失');
    const prior = byInquiry.get(inquiry) ?? { systems: new Set(), owner: '' };
    if (prior.systems.has(system)) throw new Error('询盘身份重复');
    if (oppId && prior.owner && oppId !== prior.owner) conflict();
    if (rowId && seenRows.has(rowId) && seenRows.get(rowId) !== inquiry) conflict();
    if (rowId) seenRows.set(rowId, inquiry);
    prior.systems.add(system);
    if (oppId) prior.owner = oppId;
    byInquiry.set(inquiry, prior);
  }
  for (const { ref: { id }, properties: p } of opportunities) {
    const sourceId = String(p.sourceId ?? '').trim();
    if (/^inq_/i.test(sourceId)) claim(sourceId, 'opportunity', id);
    const aliases = [id, id.replace(/^opp-(?:opp_)?/, ''), sourceId.replace(/^opp_/, ''), p.feishuRecordId];
    for (const alias of aliases) {
      if (alias !== id && !/^rec[A-Za-z0-9]+$/.test(alias)) continue;
      if (recordOwners.has(alias) && recordOwners.get(alias) !== id) conflict();
      recordOwners.set(alias, id);
    }
  }
  for (const item of evidence) {
    const parsed = parseFunnelAttributionFromEvidence(item);
    if (!parsed) continue;
    const { inquiryId, matchedOpportunityId, id } = parsed;
    if (matchedOpportunityId && recordOwners.get(matchedOpportunityId) !== matchedOpportunityId) conflict();
    claim(inquiryId, 'evidence', matchedOpportunityId, id);
  }
  if (records.length !== mapped.length) throw new Error('询盘采集不完整');
  for (const [i, record] of records.entries()) {
    const rawId = readBitableField(record.fields, 'inquiryId', fieldIds);
    const raw = readBitableField(record.fields, 'opportunity', fieldIds);
    const linked = extractBitableLinkedRecordIds(raw);
    const { id, inquiryId, matchedOpportunityId } = mapped[i].row;
    if (!inquiryId || inquiryId !== extractBitableText(rawId).trim()) throw new Error('询盘身份缺失');
    const provided = raw != null && raw !== '' && (!Array.isArray(raw) || raw.length > 0);
    if (provided && (linked.length !== 1 || recordOwners.get(linked[0]) !== matchedOpportunityId)) conflict();
    if (byInquiry.get(inquiryId)?.owner && !matchedOpportunityId) conflict();
    claim(inquiryId, 'feishu', matchedOpportunityId, id);
  }
}

export function extractCrmFunnelLinks({
  existingWebPages = [],
  existingOpportunities = [],
  existingEvidences = [],
  existingHypotheses = [],
  hypothesisTargetPathsById = null,
  feishuInquiryRecords = [],
  feishuFieldIds = null,
  verifySnapshot = false,
  now = new Date(),
} = {}) {
  const registeredPaths = new Set(
    existingWebPages.map(r => (r?.properties ?? r)?.path).filter(Boolean),
  );
  const oppLookup = buildOpportunityLookup(existingOpportunities);
  const { oppById } = oppLookup;
  const activeHypothesesByPath = buildActiveHypothesesByPath({
    existingWebPages,
    existingHypotheses,
    hypothesisTargetPathsById,
  });
  const activeHypIds = new Set(
    existingHypotheses.map(h => h?.ref?.id ?? h?.properties?.id ?? h?.id).filter(Boolean),
  );

  const rows = [];
  const seenInquiryIds = new Set();
  const seenRowIds = new Set();
  let feishuRowsEmitted = 0;
  let feishuTestRowsEmitted = 0;
  let feishuRealMatchedRowsEmitted = 0;
  let feishuRealUnmatchedRowsEmitted = 0;
  let feishuUnregisteredLandingRowsEmitted = 0;

  // Index existing Gateway funnel Evidence.id by inquiryId so migrating legacy ev-funnel-<digest>
  // records updates in-place under fullSyncBehavior:'upsert' instead of leaving duplicate Evidence objects.
  const existingEvidenceCandidatesByInquiryId = new Map();
  for (const ev of existingEvidences) {
    const parsed = parseFunnelAttributionFromEvidence(ev);
    if (!parsed?.id || !parsed?.inquiryId) continue;
    if (!existingEvidenceCandidatesByInquiryId.has(parsed.inquiryId)) {
      existingEvidenceCandidatesByInquiryId.set(parsed.inquiryId, []);
    }
    existingEvidenceCandidatesByInquiryId.get(parsed.inquiryId).push(parsed.id);
  }
  const existingEvidenceIdByInquiryId = new Map();
  for (const [inqId, candidateIds] of existingEvidenceCandidatesByInquiryId.entries()) {
    const uniqueSorted = [...new Set(candidateIds)].sort((a, b) => {
      const aFunnel = a.startsWith('ev-funnel-') ? 0 : 1;
      const bFunnel = b.startsWith('ev-funnel-') ? 0 : 1;
      if (aFunnel !== bFunnel) return aFunnel - bFunnel;
      return a.localeCompare(b);
    });
    existingEvidenceIdByInquiryId.set(inqId, uniqueSorted[0]);
  }

  // 1. Upstream Feishu Website Inquiries (`tblr1YajEUwf6sRA`, highest precedence for full attribution)
  const mappedFeishu = [];
  for (const rec of Array.isArray(feishuInquiryRecords) ? feishuInquiryRecords : []) {
    const mapped = mapFeishuWebsiteInquiryRecord(rec, {
      registeredPaths,
      oppLookup,
      activeHypothesesByPath,
      existingEvidenceIdByInquiryId,
      fieldIds: feishuFieldIds,
    });
    if (mapped) mappedFeishu.push(mapped);
  }
  if (verifySnapshot) verifyInquiryOwnership(
    feishuInquiryRecords, mappedFeishu, feishuFieldIds, existingOpportunities, existingEvidences);
  // Deterministic deduplication ordering: newest occurredAt/recordedAt wins per inquiryId
  mappedFeishu.sort((a, b) =>
    String(b.row.occurredAt).localeCompare(String(a.row.occurredAt)) ||
    String(b.row.recordedAt).localeCompare(String(a.row.recordedAt)) ||
    String(a.row.id).localeCompare(String(b.row.id)) ||
    String(a.recordId).localeCompare(String(b.recordId)),
  );
  for (const { row } of mappedFeishu) {
    if (row.inquiryId && seenInquiryIds.has(row.inquiryId)) continue;
    if (seenRowIds.has(row.id)) continue;
    if (row.inquiryId) seenInquiryIds.add(row.inquiryId);
    seenRowIds.add(row.id);
    rows.push(row);
    feishuRowsEmitted += 1;
    if (row.isTest) {
      feishuTestRowsEmitted += 1;
    } else if (row.matchedOpportunityId) {
      feishuRealMatchedRowsEmitted += 1;
    } else {
      feishuRealUnmatchedRowsEmitted += 1;
    }
    if (!row.isTest && !row.landingPageRegistered) {
      feishuUnregisteredLandingRowsEmitted += 1;
    }
  }

  // 2. Existing funnel/website-inquiry Evidence records with matchedOpportunityId
  for (const ev of existingEvidences) {
    const parsed = parseFunnelAttributionFromEvidence(ev);
    if (!parsed) continue;
    if (!parsed.matchedOpportunityId || !oppById.has(parsed.matchedOpportunityId)) continue;
    if (parsed.inquiryId && seenInquiryIds.has(parsed.inquiryId)) continue;
    if (parsed.id && seenRowIds.has(parsed.id)) continue;
    if (parsed.inquiryId) seenInquiryIds.add(parsed.inquiryId);
    if (parsed.id) seenRowIds.add(parsed.id);
    rows.push({
      ...parsed,
      hypothesisId: parsed.hypothesisId && activeHypIds.has(parsed.hypothesisId) ? parsed.hypothesisId : parsed.hypothesisId,
      landingPageRegistered: Boolean(parsed.landingPagePath && registeredPaths.has(parsed.landingPagePath)),
    });
  }

  // 3. Opportunities directly sourced from website inquiry CRM (`inq_*` sourceId)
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
    const isTest = TEST_INQUIRY_PATTERN.test(`${p?.name ?? ''} ${sourceId} ${notesText}`);
    const digest = createHash('sha256').update(`${oppId}:${sourceId}`).digest('hex').slice(0, 12);
    const rowId = `ev-funnel-${digest}`;
    if (seenRowIds.has(rowId)) continue;
    seenRowIds.add(rowId);
    const landingPageRegistered = registeredPaths.has(landingPagePath);
    const rowName = `官网询盘归因 ${sourceId} -> ${p?.name ?? oppId}`.slice(0, 500);
    const rowNotes = `Matched read-only CRM opportunity ${oppId} (${p?.stage ?? 'unknown'})`;
    const confirmationState = p?.confirmationState ?? 'confirmed';
    const contentVersion = createHash('sha256')
      .update(JSON.stringify([oppId, sourceId, rowName, rowNotes, confirmationState, landingPagePath, isTest, landingPageRegistered]))
      .digest('hex')
      .slice(0, 12);
    rows.push({
      id: rowId,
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
      hypothesisId: activeHypothesesByPath.get(landingPagePath)?.[0] ?? '',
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
      feishuRecordsScanned: Array.isArray(feishuInquiryRecords) ? feishuInquiryRecords.length : 0,
      feishuRowsEmitted,
      feishuTestRowsEmitted,
      feishuRealMatchedRowsEmitted,
      feishuRealUnmatchedRowsEmitted,
      feishuUnregisteredLandingRowsEmitted,
    },
  };
}

function checkCrawlPipeline(pipeline, binding) {
  const inputs = pipeline?.definition?.inputs;
  if (pipeline?.name !== 'pipe-mdn-site-crawl' || pipeline.version !== '1.2.0' ||
      pipeline.targetDatasource !== 'WebPageSiteCrawlSource' || pipeline.definition?.primaryInput !== 'crawl' ||
      inputs?.length !== 1 || inputs[0].alias !== 'crawl' || inputs[0].connectionName !== 'mdn-site-crawl-csv' ||
      binding.pipelineId !== pipeline.id || binding.definitionDigest !== pipeline.definitionDigest ||
      pipeline.owner !== binding.owner || pipeline.ontology !== binding.ontology) throw new Error('巡检管道与安装清单不符');
}

// 含 301 的 CSV 必须先通过独立重抓和签名，即便关闭了即时触发，定时任务也不能看到候选行。
async function publishRedirectCrawl({ inputPath, prior, rows, homeDir, gatewayUrl, token, siteUrl, fetcher,
  timeoutMs, registryTimeoutMs }) {
  if (prior === undefined || inputPath !== join(homeDir, 'pipeline-inputs', 'mdn_site_crawl.csv'))
    throw new Error('巡检正式输入路径或前像不符');
  const { collectVerifiedInput, withPinnedRelease, checkPinnedRelease } = await import('./collector-receipt.mjs');
  const { resolveFoundryPipeline } = await import('./foundry-pipeline-trigger.mjs');
  const dir = mkdtempSync(join(dirname(inputPath), '.registered-crawl-'));
  const path = join(dir, 'candidate.csv');
  try {
    const csv = formatCsv(SITE_CRAWL_HEADERS, rows);
    const sha256 = createHash('sha256').update(csv).digest('hex');
    writeFileSync(path, csv, { flag: 'wx', mode: 0o600, flush: true });
    let binding;
    const signed = await collectVerifiedInput(homeDir, 'crawl', async ctx => {
      binding = ctx.binding;
      return withPinnedRelease(gatewayUrl, ctx.release, async () => {
        const fresh = await verifySeoSnapshot('crawl', { inputPath: path, gatewayUrl, token, siteUrl, fetcher,
          timeoutMs: registryTimeoutMs });
        const pipeline = await resolveFoundryPipeline({ gatewayUrl, token, name: 'pipe-mdn-site-crawl', fetcher, timeoutMs });
        checkCrawlPipeline(pipeline, binding);
        return fresh;
      }, fetcher);
    }, { publish: true, stagedCrawl: { inputPath, path, prior, sha256, rows: rows.length } });
    const write = { path: inputPath, sha256, previousSha256: prior?.sha256 ?? null, changed: prior?.sha256 !== sha256,
      bytes: Buffer.byteLength(csv), rows: rows.length };
    return {
      write,
      async verifyCapture(pipeline, captured) {
        checkCrawlPipeline(pipeline, binding);
        const [snapshot] = captured;
        if (captured.length !== 1 || typeof snapshot.id !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(snapshot.id) ||
            snapshot.connectionName !== 'mdn-site-crawl-csv' || snapshot.connectionId !== binding.connectionId ||
            snapshot.owner !== binding.owner || snapshot.ontology !== binding.ontology || snapshot.schema?.format !== 'csv' ||
            snapshot.completeInput !== true || snapshot.snapshotDigest !== signed.contentSha256 || snapshot.rowCount !== signed.rows)
          throw new Error('巡检捕获快照与签名输入不符');
        await checkPinnedRelease(gatewayUrl, binding.release, fetcher);
        signed.assertPublished();
      },
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
      const read = registryReader({ gatewayUrl, token, fetcher, timeoutMs: options.timeoutMs }, REGISTRY_BUDGET_MS);
      [existingWebPages, existingOpportunities, existingEvidences, existingHypotheses] =
        await mapWithConcurrency(['WebPage', 'Opportunity', 'Evidence', 'GrowthHypothesis'], 2, read);
    } catch (err) {
      gatewayReadStatus = 'unavailable';
      gatewayWarning = sanitizeSecret(err, token);
    }
  } else if (!options.skipGateway) {
    gatewayReadStatus = 'no_token';
    gatewayWarning = 'No operator token resolved';
  }

  // A failed parallel read (even Evidence) discards the entire snapshot. Never
  // replace valid CSVs or trigger scheduled ingestion with invented fallback IDs.
  const writingPageSnapshots = !options.skipCrawl || !options.skipGsc;
  if (writingPageSnapshots && (gatewayReadStatus !== 'ok' || !existingWebPages.length)) {
    throw new Error(`SEO extraction requires a complete WebPage registry: ${gatewayWarning ?? 'empty registry'}`);
  }
  // Funnel-only runs also depend on the registry. An explicit offline skip
  // is distinct from a failed read and still supports local fixtures.
  if (!options.skipFunnel && gatewayReadStatus === 'unavailable') {
    throw new Error(`CRM funnel extraction requires a complete registry: ${gatewayWarning}`);
  }
  const dryRun = Boolean(options.dryRun);
  const ingestTsp = options.ingestTsp !== false;
  const triggerPipelines = options.triggerPipelines !== false;
  const forceTrigger = Boolean(options.forceTrigger);
  const tspConcurrency = options.tspConcurrency ?? 4;

  mkdirSync(outputDir, { recursive: true });

  // 1. mdn_site_crawl.csv
  const siteCrawlPath = join(outputDir, 'mdn_site_crawl.csv');
  let priorCrawl;
  if (!options.skipCrawl) {
    try {
      const { crawlInputState } = await import('./collector-receipt.mjs');
      priorCrawl = crawlInputState(siteCrawlPath);
    } catch {
      // 无法核实前像时禁止发布 301 批次，其他来源仍可独立采集。
    }
  }
  const crawlResult = options.skipCrawl
    ? { sitemapUrls: [], sitemapError: null, rows: [], tspPoints: [], stats: { totalUrls: 0, sitemapCount: 0, http200Count: 0, canonicalOkCount: 0, hreflangOkCount: 0, errorCount: 0 } }
    : await crawlSiteInventory({
        siteUrl,
        existingWebPages,
        registeredOnly: true,
        previousCsvPath: siteCrawlPath,
        verifySnapshot: true,
        concurrency,
        timeoutMs,
        fetcher,
        now,
      });

  const hasRedirects = crawlResult.rows.some(row => row.httpStatus === 301);
  const missingPages = hasRedirects ? crawlResult.rows.filter(row => row.httpStatus === 404 && row.httpObservedAt) : [];
  const skipWrite = reason => ({ path: siteCrawlPath, changed: false, skipped: true,
    preserved: existsSync(siteCrawlPath), reason, rows: 0 });
  let siteCrawlWrite, signedCrawl;
  if (options.skipCrawl) siteCrawlWrite = skipWrite('skip_crawl');
  else if (missingPages.length) siteCrawlWrite = skipWrite('CRAWL_HTTP_404');
  else if (!completeRegisteredCrawl(crawlResult, existingWebPages)) siteCrawlWrite = skipWrite('crawl_incomplete');
  else if (!hasRedirects) siteCrawlWrite = writeCsvIfChanged(siteCrawlPath, SITE_CRAWL_HEADERS, crawlResult.rows);
  else if (dryRun) siteCrawlWrite = skipWrite('dry_run');
  else {
    try {
      signedCrawl = await publishRedirectCrawl({ inputPath: siteCrawlPath, prior: priorCrawl, rows: crawlResult.rows,
        homeDir, gatewayUrl, token, siteUrl, fetcher, timeoutMs, registryTimeoutMs: options.timeoutMs });
      siteCrawlWrite = signedCrawl.write;
    } catch (err) {
      siteCrawlWrite = skipWrite(err?.message === '站点巡检页面不存在' ? 'CRAWL_HTTP_404' : 'crawl_verification_failed');
    }
  }
  const crawlIncomplete = !options.skipCrawl && siteCrawlWrite.skipped && siteCrawlWrite.reason !== 'dry_run';
  let crawlPoints = siteCrawlWrite.skipped ? [] : crawlResult.tspPoints;

  // 2. mdn_gsc_sync.csv & 2b. mdn_gsc_queries.csv (sharing one OAuth token resolution per sync window)
  const gscSyncPath = join(outputDir, 'mdn_gsc_sync.csv');
  const gscQueriesPath = join(outputDir, 'mdn_gsc_queries.csv');
  const rawGscTokenResolver = options.gscTokenResolver ?? resolveGscAccessToken;
  let cachedGscTokenRes = null;
  const cachedGscTokenResolver = gscCfg => {
    if (!cachedGscTokenRes) cachedGscTokenRes = rawGscTokenResolver(gscCfg);
    return cachedGscTokenRes;
  };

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
        registeredOnly: true,
        sitemapUrls: crawlResult.sitemapUrls,
        gscConfigOverride: options.gscConfigOverride,
        tokenResolver: cachedGscTokenResolver,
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

  const skipGscQueriesEffective = Boolean(options.skipGsc || options.skipGscQueries);
  const gscQueriesResult = skipGscQueriesEffective
    ? {
        status: 'skipped',
        warning: options.skipGsc ? 'Skipped via --skip-gsc' : 'Skipped via --skip-gsc-queries',
        dependencyId: 'dep-gsc-oauth',
        incompletePagination: false,
        rows: [],
        stats: {
          rowsEmitted: 0,
          rows7d: 0,
          rows28d: 0,
          brandNavRows: 0,
          nonBrandRows: 0,
          hyperframesLeakRows: 0,
          highSignalQueries28d: 0,
          pagesFetched: 0,
        },
      }
    : await extractGscQueries({
        websiteRepoDir,
        siteUrl: options.siteUrl,
        gscConfigOverride: options.gscConfigOverride,
        tokenResolver: cachedGscTokenResolver,
        fetcher,
        timeoutMs,
        rowLimit: options.gscQueriesRowLimit,
        maxPages: options.gscQueriesMaxPages,
        now,
      });

  // Fail closed on GSC queries failure: NEVER fabricate fake 0s or overwrite a valid on-disk snapshot.
  const gscQueriesFailed =
    gscQueriesResult.status === 'auth_unavailable' || gscQueriesResult.status === 'api_error';
  const gscQueriesWrite = skipGscQueriesEffective
    ? { path: gscQueriesPath, changed: false, skipped: true, rows: 0 }
    : gscQueriesFailed
      ? {
          path: gscQueriesPath,
          changed: false,
          skipped: true,
          preserved: existsSync(gscQueriesPath),
          reason: gscQueriesResult.status,
          rows: 0,
        }
      : writeCsvIfChanged(gscQueriesPath, GSC_QUERIES_HEADERS, gscQueriesResult.rows);

  // 3. mdn_crm_funnel_link.csv
  const funnelPath = join(outputDir, 'mdn_crm_funnel_link.csv');
  const feishuResult = options.skipFunnel
    ? {
        status: 'skipped',
        transport: null,
        tableId: DEFAULT_FEISHU_WEBSITE_INQUIRIES_TABLE_ID,
        fieldIds: null,
        incompletePagination: false,
        warning: 'Skipped via --skip-funnel',
        records: [],
        stats: { recordsFetched: 0, pagesFetched: 0 },
      }
    : await fetchFeishuWebsiteInquiries({
        websiteRepoDir,
        seoCrmConfigPath: options.seoCrmConfigPath,
        feishuConfigOverride: options.feishuConfigOverride,
        skipFeishuInquiries: Boolean(options.skipFeishuInquiries),
        feishuInquiriesFetcher: options.feishuInquiriesFetcher,
        larkCliRunner: options.larkCliRunner,
        fetcher,
        timeoutMs,
        maxPages: options.feishuMaxPages,
        env: options.env ?? process.env,
      });

  const feishuIncompletePagination = Boolean(feishuResult.incompletePagination);
  const feishuInquiriesDegraded =
    feishuResult.status === 'unavailable' || feishuResult.status === 'error';

  const hypothesisTargetPathsById = options.skipFunnel
    ? new Map()
    : (options.hypothesisTargetPathsById
        ?? (!options.skipGateway && token && gatewayReadStatus === 'ok' && existingHypotheses.length > 0
          ? await resolveActiveHypothesisTargetPaths({
              gatewayUrl,
              token,
              existingWebPages,
              existingHypotheses,
              fetcher,
              timeoutMs,
            })
          : new Map()));

  const funnelResult = options.skipFunnel
    ? {
        rows: [],
        stats: {
          rowsEmitted: 0,
          registeredWebPagesChecked: existingWebPages.length,
          opportunitiesScanned: 0,
          evidencesScanned: 0,
          feishuRecordsScanned: 0,
          feishuRowsEmitted: 0,
          feishuTestRowsEmitted: 0,
          feishuRealMatchedRowsEmitted: 0,
          feishuRealUnmatchedRowsEmitted: 0,
          feishuUnregisteredLandingRowsEmitted: 0,
        },
      }
    : extractCrmFunnelLinks({
        existingWebPages,
        existingOpportunities,
        existingEvidences,
        existingHypotheses,
        hypothesisTargetPathsById,
        feishuInquiryRecords: feishuResult.records,
        feishuFieldIds: feishuResult.fieldIds ?? null,
        now,
      });

  // Fail closed on incomplete Feishu pagination: NEVER write or overwrite mdn_crm_funnel_link.csv
  // with a truncated snapshot. Also preserve an existing on-disk CSV if Feishu is transiently unavailable.
  const preserveExistingFunnelOnDegraded = feishuInquiriesDegraded && existsSync(funnelPath);
  const funnelWrite = options.skipFunnel
    ? { path: funnelPath, changed: false, skipped: true, rows: 0 }
    : feishuIncompletePagination
      ? {
          path: funnelPath,
          changed: false,
          skipped: true,
          preserved: existsSync(funnelPath),
          reason: 'feishu_incomplete_pagination',
          rows: 0,
        }
      : preserveExistingFunnelOnDegraded
        ? {
            path: funnelPath,
            changed: false,
            preserved: true,
            reason: 'feishu_inquiries_unavailable',
            rows: funnelResult.rows.length,
          }
        : writeCsvIfChanged(funnelPath, CRM_FUNNEL_HEADERS, funnelResult.rows);

  // 4. Native Foundry TimeSeries ingestion (`POST /ontology/services/ingest_time_series`)
  //    CRITICAL INVARIANT: ONLY ingest real observed points; NEVER zero-fill unmeasured pages
  //    or ingest GSC points when GSC status !== 'measured' (e.g. OAuth failure / API error).
  const observedGscTspPoints = gscResult.status === 'measured' ? (gscResult.tspPoints ?? []) : [];
  const triggerCrawl = !siteCrawlWrite.skipped && (siteCrawlWrite.changed || forceTrigger);
  const bindCrawl = triggerCrawl && crawlResult.stats.verifiedHttp301Count > 0 &&
    triggerPipelines && !options.skipGateway && !dryRun;
  const ingestSeries = () => {
    const seriesEntries = [...crawlPoints, ...observedGscTspPoints];
    if (options.skipGateway || !ingestTsp) return {
      status: 'skipped', reason: options.skipGateway ? 'skip_gateway' : 'tsp_ingest_disabled',
      seriesAttempted: seriesEntries.length, seriesSucceeded: 0, seriesFailed: 0, pointsIngested: 0, errors: [],
    };
    return ingestFoundryTimeSeries({
      gatewayUrl, token, seriesEntries, fetcher, concurrency: tspConcurrency,
      timeoutMs: options.tspTimeoutMs ?? timeoutMs, dryRun,
    });
  };
  let tspIngest;
  if (!bindCrawl) {
    tspIngest = await ingestSeries();
  }

  // 5. Immediate native Foundry D1 `run_pipeline` trigger in exact dependency order
  //    (plus 20h daily freshness keep-alive for GSC pipelines across reporting plateaus, without reuseScheduledBuild)
  const GSC_DAILY_KEEPALIVE_MS = 20 * 3600_000;
  let listedPipelinesForKeepAlive = null;
  const shouldRefreshStaleGscBuild = async (pipelineName) => {
    if (options.skipGateway || !triggerPipelines || dryRun || forceTrigger || !token) return false;
    try {
      if (!listedPipelinesForKeepAlive) {
        const listRes = await fetcher(`${gatewayUrl.replace(/\/+$/, '')}/ontology/services/list_pipelines`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: '{}',
          signal: AbortSignal.timeout(Math.min(timeoutMs, 15_000)),
        });
        if (!listRes.ok) return false;
        const listDoc = await listRes.json();
        listedPipelinesForKeepAlive = Array.isArray(listDoc?.items) ? listDoc.items : [];
      }
      const candidates = listedPipelinesForKeepAlive.filter(p => p?.name === pipelineName && p?.id);
      if (!candidates.length) return false;
      const latestDef = candidates.sort((a, b) => String(b.version ?? '').localeCompare(String(a.version ?? ''), 'en', { numeric: true }))[0];
      const buildsRes = await fetcher(`${gatewayUrl.replace(/\/+$/, '')}/ontology/services/list_pipeline_builds`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pipelineId: latestDef.id, limit: 5 }),
        signal: AbortSignal.timeout(Math.min(timeoutMs, 15_000)),
      });
      if (!buildsRes.ok) return false;
      const buildsDoc = await buildsRes.json();
      if (!Array.isArray(buildsDoc?.items)) return false;
      const latestSucceeded = buildsDoc.items.find(b => b?.state === 'succeeded');
      if (!latestSucceeded) return true;
      const finishedMs = Date.parse(latestSucceeded.finishedAt || latestSucceeded.startedAt || '');
      return Number.isFinite(finishedMs) && (now.getTime() - finishedMs >= GSC_DAILY_KEEPALIVE_MS);
    } catch {
      return false;
    }
  };

  const gscSyncDailyRefresh =
    !options.skipGsc &&
    !gscSyncWrite.skipped &&
    !gscSyncWrite.changed &&
    gscResult.status === 'measured' &&
    existsSync(gscSyncPath) &&
    await shouldRefreshStaleGscBuild('pipe-mdn-gsc-sync');

  const gscQueriesDailyRefresh =
    !skipGscQueriesEffective &&
    !gscQueriesFailed &&
    !gscQueriesWrite.skipped &&
    !gscQueriesWrite.changed &&
    gscQueriesResult.status === 'measured' &&
    existsSync(gscQueriesPath) &&
    await shouldRefreshStaleGscBuild('pipe-mdn-intent-cluster-refresh');

  const pipelinesToTrigger = [];
  if (triggerCrawl) {
    pipelinesToTrigger.push('pipe-mdn-site-crawl');
  }
  if (!options.skipGsc && (gscSyncWrite.changed || forceTrigger || gscSyncDailyRefresh)) {
    pipelinesToTrigger.push('pipe-mdn-gsc-sync');
  }
  if (!options.skipFunnel && !feishuIncompletePagination && (funnelWrite.changed || (forceTrigger && !preserveExistingFunnelOnDegraded))) {
    pipelinesToTrigger.push('pipe-mdn-crm-funnel-link');
  }
  if (!skipGscQueriesEffective && !gscQueriesFailed && (gscQueriesWrite.changed || forceTrigger || gscQueriesDailyRefresh)) {
    pipelinesToTrigger.push('pipe-mdn-intent-cluster-refresh');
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
      beforeRun: bindCrawl ? async ({ pipeline, captured }) => {
        if (pipeline.name !== 'pipe-mdn-site-crawl') return;
        try {
          await signedCrawl.verifyCapture(pipeline, captured);
        } catch {
          throw new Error('巡检签名或快照绑定失败，请核对安装清单、发布版本、直连响应和输入摘要');
        }
      } : undefined,
      fetcher,
      timeoutMs: options.pipelineTimeoutMs ?? Math.max(timeoutMs, 30_000),
      dryRun,
    });
  }

  const crawlBlocked = bindCrawl && !pipelineTrigger.triggered.some(entry => entry.name === 'pipe-mdn-site-crawl');
  if (bindCrawl) {
    if (crawlBlocked) crawlPoints = [];
    tspIngest = await ingestSeries();
  }

  // 5b. Ingest cluster-level GSC 7d/28d TSP observations into Foundry native TimeSeries
  const triggeredIntentBuild = (pipelineTrigger.triggered ?? []).find(
    (entry) => entry.name === 'pipe-mdn-intent-cluster-refresh',
  );
  let clusterTspIngest;
  if (options.skipGateway) {
    clusterTspIngest = { status: 'skipped', reason: 'skip_gateway', clustersScanned: 0, clustersWithMetrics: 0, seriesAttempted: 0, seriesSucceeded: 0, seriesFailed: 0, pointsIngested: 0, errors: [] };
  } else if (!triggerPipelines || !pipelinesToTrigger.includes('pipe-mdn-intent-cluster-refresh')) {
    clusterTspIngest = noClusterPoints({ status: 'skipped', reason: gscQueriesFailed ? 'gsc_queries_failed' : 'no_new_build' });
  } else if (skipGscQueriesEffective || gscQueriesFailed || gscQueriesResult.status !== 'measured') {
    clusterTspIngest = { status: 'skipped', reason: gscQueriesFailed ? 'gsc_queries_failed' : 'gsc_queries_not_measured', clustersScanned: 0, clustersWithMetrics: 0, seriesAttempted: 0, seriesSucceeded: 0, seriesFailed: 0, pointsIngested: 0, errors: [] };
  } else {
    clusterTspIngest = await ingestIntentClusterTspSeries({
      gatewayUrl,
      token,
      buildId: triggeredIntentBuild?.buildId ?? null,
      confirmOnly: !ingestTsp,
      observedAt: now.toISOString(),
      expectedSourceVersion: gscQueriesResult.sourceVersion ?? null,
      fetcher,
      concurrency: options.tspConcurrency ?? 4,
      timeoutMs: options.tspTimeoutMs ?? timeoutMs,
      indexApplyTimeoutMs: options.indexApplyTimeoutMs ?? 5_000,
      dryRun,
    });
  }

  // 5c. Operational refresh for CRM-only pain candidates & GEO-only citation gap updates
  let intentSignalSync;
  if (options.skipGateway) {
    intentSignalSync = { status: 'skipped', reason: 'skip_gateway', sourceRowsSubmitted: 0, provisionalCandidates: 0, geoGapUpdates: 0, crmMatchedUpdates: 0, warning: null };
  } else if (['error', 'unconfirmed'].includes(clusterTspIngest.status)) {
    intentSignalSync = { status: 'skipped', reason: 'cluster_index_unavailable', sourceRowsSubmitted: 0, warning: clusterTspIngest.warning };
  } else if (options.skipIntentSignalSync || !triggerPipelines) {
    intentSignalSync = { status: 'skipped', reason: options.skipIntentSignalSync ? 'skip_intent_signals' : 'trigger_disabled', sourceRowsSubmitted: 0, provisionalCandidates: 0, geoGapUpdates: 0, crmMatchedUpdates: 0, warning: null };
  } else {
    intentSignalSync = await syncIntentClusterSignals({
      gatewayUrl,
      token,
      referenceTime: now.toISOString(),
      fetcher,
      timeoutMs: options.pipelineTimeoutMs ?? Math.max(timeoutMs, 20_000),
      indexApplyTimeoutMs: options.indexApplyTimeoutMs ?? 5_000,
      dryRun,
    });
  }

  // 5d. Refresh collector receipts on unchanged crawl (!hasRedirects && !siteCrawlWrite.changed) and funnel (!funnelWrite.changed)
  const receiptVerification = {};
  const bindingsManifestPath = join(homeDir, 'pipeline-receipts', 'signer', 'bindings.json');
  if (
    !dryRun &&
    !options.skipGateway &&
    triggerPipelines &&
    token &&
    resolve(outputDir) === resolve(homeDir, 'pipeline-inputs') &&
    existsSync(bindingsManifestPath)
  ) {
    const { collectVerifiedInput, withPinnedRelease } = await import('./collector-receipt.mjs');
    if (!options.skipCrawl && !crawlIncomplete && !hasRedirects && !siteCrawlWrite.skipped && !siteCrawlWrite.changed) {
      try {
        const pub = await collectVerifiedInput(
          homeDir,
          'crawl',
          ({ inputPath, release }) =>
            withPinnedRelease(
              gatewayUrl,
              release,
              () => verifySeoSnapshot('crawl', { inputPath, gatewayUrl, token, fetcher, timeoutMs, siteUrl, websiteRepoDir }),
              fetcher,
            ),
          { publish: true },
        );
        receiptVerification.crawl = { status: 'published', collectedAt: pub.collectedAt, rows: pub.rows, contentSha256: pub.contentSha256 };
      } catch (err) {
        receiptVerification.crawl = { status: 'error', message: err instanceof Error ? err.message : String(err) };
      }
    }
    if (
      !options.skipFunnel &&
      !feishuIncompletePagination &&
      !feishuInquiriesDegraded &&
      !funnelWrite.skipped &&
      !funnelWrite.preserved &&
      !funnelWrite.changed
    ) {
      try {
        const pub = await collectVerifiedInput(
          homeDir,
          'funnel',
          ({ inputPath, release }) =>
            withPinnedRelease(
              gatewayUrl,
              release,
              () =>
                verifySeoSnapshot('funnel', {
                  inputPath,
                  gatewayUrl,
                  token,
                  fetcher,
                  timeoutMs,
                  siteUrl,
                  websiteRepoDir,
                  readInquiries: ({ websiteRepoDir: wr, fetcher: ft }) =>
                    fetchFeishuWebsiteInquiries({
                      websiteRepoDir: wr,
                      seoCrmConfigPath: options.seoCrmConfigPath,
                      feishuConfigOverride: options.feishuConfigOverride,
                      skipFeishuInquiries: Boolean(options.skipFeishuInquiries),
                      feishuInquiriesFetcher: options.feishuInquiriesFetcher,
                      larkCliRunner: options.larkCliRunner,
                      fetcher: ft,
                      timeoutMs,
                      maxPages: options.feishuMaxPages,
                      env: options.env ?? process.env,
                    }),
                }),
              fetcher,
            ),
          { publish: true },
        );
        receiptVerification.funnel = { status: 'published', collectedAt: pub.collectedAt, rows: pub.rows, contentSha256: pub.contentSha256 };
      } catch (err) {
        receiptVerification.funnel = { status: 'error', message: err instanceof Error ? err.message : String(err) };
      }
    }
  }

  const urlInspectionDegraded =
    gscResult.urlInspection?.status === 'partial' ||
    gscResult.urlInspection?.status === 'unavailable' ||
    (gscResult.urlInspection?.invalidLastCrawlTime ?? 0) > 0;
  const tspIngestDegraded =
    tspIngest.status === 'partial' || tspIngest.status === 'error' ||
    clusterTspIngest.status === 'partial' || ['error', 'unconfirmed'].includes(clusterTspIngest.status);
  const pipelineTriggerDegraded =
    pipelineTrigger.status === 'partial' || pipelineTrigger.status === 'error';
  const intentSignalSyncDegraded = ['error', 'unconfirmed'].includes(intentSignalSync.status);

  const overallStatus =
    crawlIncomplete ||
    gscResult.status === 'auth_unavailable' ||
    gscResult.status === 'api_error' ||
    gscQueriesFailed ||
    urlInspectionDegraded ||
    feishuInquiriesDegraded ||
    tspIngestDegraded ||
    pipelineTriggerDegraded ||
    intentSignalSyncDegraded ||
    gatewayReadStatus !== 'ok'
      ? 'ok_with_warnings'
      : 'ok';

  const receipt = {
    schemaVersion: '1.0.0',
    extractor: 'mdn-seo-geo-extract',
    ontologyVersion: '0.8.3',
    readOnly: true,
    status: overallStatus,
    extractedAt: now.toISOString(),
    outputDir,
    files: {
      siteCrawl: siteCrawlPath,
      gscSync: gscSyncPath,
      gscQueries: gscQueriesPath,
      crmFunnelLink: funnelPath,
    },
    csvChanges: {
      siteCrawl: siteCrawlWrite,
      gscSync: gscSyncWrite,
      gscQueries: gscQueriesWrite,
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
      ...(missingPages.length ? { missingPaths: missingPages.map(row => row.path) } : {}),
      warning: siteCrawlWrite.reason === 'CRAWL_HTTP_404' ? '301 批次中存在直连 404，整批拒签。请核实缺失页面后重新采集。'
        : siteCrawlWrite.reason === 'crawl_verification_failed' ? '301 批次发布核验失败，请核对前像、安装清单、发布版本、重抓结果和签名。'
        : crawlResult.stats.unverifiedPages?.some(p => p.reason === 'TARGET_PRIOR_OBSERVATION_REQUIRED')
        ? '请先独立核实 301 目标页直连 200 和标签，再通过原生登记与预览确认观测。不得手填或合成状态。'
        : crawlIncomplete ? '站点巡检不完整，未更新快照。请核对站点地图、登记页直连响应、canonical、hreflang 和 301 目标。'
        : crawlBlocked ? '巡检构建未确认，已跳过巡检时序写入。请核对管道、快照和构建记录，确认未执行后用 --force-trigger 重试。' : null,
      rowsEmitted: siteCrawlWrite.rows,
      tspPointCount: crawlPoints.length,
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
    gscQueries: {
      status: gscQueriesResult.status,
      warning: gscQueriesResult.warning ?? null,
      dependencyId: gscQueriesResult.dependencyId ?? 'dep-gsc-oauth',
      property: gscQueriesResult.property ?? null,
      window7d: gscQueriesResult.window7d ?? null,
      window28d: gscQueriesResult.window28d ?? null,
      incompletePagination: Boolean(gscQueriesResult.incompletePagination),
      preserved: Boolean(gscQueriesWrite.preserved),
      ...gscQueriesResult.stats,
    },
    crmFunnel: {
      ...funnelResult.stats,
      feishuInquiries: {
        status: feishuResult.status,
        transport: feishuResult.transport ?? null,
        tableId: feishuResult.tableId ?? null,
        incompletePagination: feishuIncompletePagination,
        warning: feishuResult.warning ?? null,
        recordsFetched: feishuResult.stats?.recordsFetched ?? 0,
        pagesFetched: feishuResult.stats?.pagesFetched ?? 0,
        rowsEmitted: funnelResult.stats.feishuRowsEmitted ?? 0,
        testRowsEmitted: funnelResult.stats.feishuTestRowsEmitted ?? 0,
        realMatchedRowsEmitted: funnelResult.stats.feishuRealMatchedRowsEmitted ?? 0,
        realUnmatchedRowsEmitted: funnelResult.stats.feishuRealUnmatchedRowsEmitted ?? 0,
        unregisteredLandingRowsEmitted: funnelResult.stats.feishuUnregisteredLandingRowsEmitted ?? 0,
      },
    },
    tspIngest,
    clusterTspIngest,
    pipelineTrigger,
    intentSignalSync,
    ...(Object.keys(receiptVerification).length > 0 ? { receiptVerification } : {}),
    tspPoints: {
      httpLatencyMs: crawlPoints,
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
    else if (a === '--seo-crm-config') opts.seoCrmConfigPath = argv[++i];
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
    else if (a === '--skip-gsc-queries') opts.skipGscQueries = true;
    else if (a === '--skip-intent-signals') opts.skipIntentSignalSync = true;
    else if (a === '--skip-crawl') opts.skipCrawl = true;
    else if (a === '--skip-funnel') opts.skipFunnel = true;
    else if (a === '--skip-feishu-inquiries') opts.skipFeishuInquiries = true;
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
        '  --seo-crm-config <path>             Explicit seo-crm.json path for Feishu Website Inquiries Bitable config',
        '  --concurrency <n>                   Bounded crawl concurrency (default 6)',
        '  --timeout-ms <ms>                   Per-request timeout for crawl/gateway/analytics (default 12000 ms, registry reads default/cap 45000 ms)',
        '  --tsp-concurrency <n>               Bounded concurrency for native ingest_time_series calls (default 4)',
        '  --url-inspection-concurrency <n>    Bounded GSC URL Inspection concurrency (default 4)',
        '  --url-inspection-timeout-ms <ms>    Per-request GSC URL Inspection timeout in ms (default 25000)',
        '  --url-inspection-max-retries <n>    Max retries per URL on HTTP 429/5xx/network error (default 2)',
        '  --url-inspection-budget-ms <ms>     Total wall-clock budget for URL Inspection in ms (default 240000)',
        '  --skip-url-inspection               Skip GSC URL Inspection (Search Analytics only)',
        '  --skip-gsc                          Skip GSC query (leaves existing mdn_gsc_sync.csv & mdn_gsc_queries.csv untouched)',
        '  --skip-gsc-queries                  Skip GSC query+page snapshot extraction (leaves mdn_gsc_queries.csv untouched)',
        '  --skip-intent-signals               Skip CRM-only / GEO-only BuyerIntentCluster signal synthesis sync',
        '  --skip-crawl                        Skip live HTTP crawl',
        '  --skip-funnel                       Skip CRM funnel link extraction',
        '  --skip-feishu-inquiries             Skip read-only Feishu Website Inquiries (tblr1YajEUwf6sRA) fetch',
        '  --dry-run                           Skip native ingest_time_series and run_pipeline calls',
        '  --no-tsp-ingest                     Disable native ingest_time_series calls',
        '  --trigger-pipelines                 Trigger changed D1 pipelines immediately (default: enabled)',
        '  --no-trigger                        Disable immediate D1 run_pipeline triggers',
        '  --force-trigger                     Trigger all 4 SEO/GEO D1 pipelines even when CSVs are unchanged',
        '  TARGET_PRIOR_OBSERVATION_REQUIRED   新登记或旧 404 目标须先单页独立核实直接 200 和标签，再经原生登记和预览确认，不可合成观测。',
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

// 只重建当前输入，不运行管道、写时序或回填。普通导出中的降级路径不能提供新鲜度凭证。
export async function verifySeoSnapshot(source, { inputPath, gatewayUrl, token, fetcher = fetch, timeoutMs,
  siteUrl = process.env.MDN_SITE_URL ?? DEFAULT_SITE_URL,
  websiteRepoDir = process.env.MDN_WEBSITE_REPO_DIR ?? DEFAULT_WEBSITE_REPO_DIR,
  readInquiries = fetchFeishuWebsiteInquiries,
  allowVerifiedHttp404 = false }) {
  const read = registryReader({ gatewayUrl, token, fetcher, timeoutMs }, VERIFY_REGISTRY_BUDGET_MS, (type, rows) => {
    if (rows.some(o => o?.ref?.type !== type || !o.ref.id || o.properties?.id !== o.ref.id) ||
        new Set(rows.map(o => o.ref.id)).size !== rows.length) throw new Error('SEO 来源对象身份缺失或重复');
  });
  const existingWebPages = await read('WebPage');
  if (!existingWebPages.length || existingWebPages.some(o => !o.properties.path || !o.properties.url ||
      new URL(o.properties.url).origin !== new URL(siteUrl).origin)) throw new Error('未核实站点登记范围');
  if (source === 'crawl') {
    const result = await crawlSiteInventory({ siteUrl, existingWebPages,
      registeredOnly: true, previousCsvPath: inputPath, verifySnapshot: true, fetcher });
    const { rows, stats, sitemapError } = result;
    if (sitemapError || !stats.sitemapCount) throw new Error('站点巡检地图不完整');
    const http404Rows = rows.filter(row => row.httpStatus === 404);
    if (http404Rows.length && (!allowVerifiedHttp404 || rows.some(row => row.httpStatus === 301))) throw new Error('站点巡检页面不存在');
    const verifiedHttp404Count = http404Rows.filter(row => typeof row.httpObservedAt === 'string' && row.httpObservedAt.length > 0).length;
    if (stats.unverifiedPages?.some(p => p.reason === 'TARGET_PRIOR_OBSERVATION_REQUIRED'))
      throw new Error('TARGET_PRIOR_OBSERVATION_REQUIRED');
    if (!completeRegisteredCrawl(result, existingWebPages)) throw new Error('站点巡检不完整');
    return {
      complete: true,
      rows: rows.length,
      ...(allowVerifiedHttp404 || stats.verifiedHttp301Count ? { coverage: {
        http200: stats.http200Count,
        ...(stats.verifiedHttp301Count ? { verifiedHttp301: stats.verifiedHttp301Count } : {}),
        ...(allowVerifiedHttp404 ? { verifiedHttp404: verifiedHttp404Count } : {}),
      } } : {}),
      csv: formatCsv(SITE_CRAWL_HEADERS, rows),
    };
  }
  if (source !== 'funnel') throw new Error('未知采集类型');
  const [existingOpportunities, existingEvidences, existingHypotheses] =
    await mapWithConcurrency(['Opportunity', 'Evidence', 'GrowthHypothesis'], 2, read);
  const f = await readInquiries({ websiteRepoDir, fetcher });
  if (f.status !== 'measured' || !['openapi', 'lark_cli'].includes(f.transport) || f.warning ||
      f.incompletePagination !== false || !Array.isArray(f.records) || !(f.stats?.pagesFetched > 0) ||
      f.stats.recordsFetched !== f.records.length || f.records.some(r => !r.record_id?.trim() || !r.fields ||
      !Object.keys(r.fields).length) || new Set(f.records.map(r => r.record_id)).size !== f.records.length) {
    throw new Error('询盘采集不完整');
  }
  const hypothesisTargetPathsById = await resolveActiveHypothesisTargetPaths({
    gatewayUrl, token, existingWebPages, existingHypotheses, fetcher, strict: true });
  const { rows } = extractCrmFunnelLinks({ existingWebPages, existingOpportunities, existingEvidences,
    existingHypotheses, hypothesisTargetPathsById, feishuInquiryRecords: f.records, feishuFieldIds: f.fieldIds, verifySnapshot: true });
  return { complete: true, confirmedEmpty: rows.length === 0, rows: rows.length, csv: formatCsv(CRM_FUNNEL_HEADERS, rows) };
}
