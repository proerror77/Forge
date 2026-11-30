#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const VALID_MODES = new Set(['organization', 'find', 'opportunities', 'receipt']);
const EVIDENCE_ID_RE = /^ev-sales-[0-9a-f]{64}$/;
const MAX_QUERY_PAGES = 100;

function parsePositiveInt(raw, fallback, name, { allowZero = false } = {}) {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  const min = allowZero ? 0 : 1;
  if (!Number.isInteger(parsed) || parsed < min) {
    throw new Error(`${name} 必须为 >= ${min} 的整数`);
  }
  return parsed;
}

async function loadSalesReadonlyToken() {
  const envToken = process.env.MDN_SALES_READONLY_TOKEN?.trim();
  if (envToken) return envToken;

  const homeTokensPath = resolve(
    join(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'), 'tokens.json'),
  );
  const relativeTokensPath = resolve(fileURLToPath(new URL('../../tokens.json', import.meta.url)));
  const candidates = homeTokensPath === relativeTokensPath
    ? [homeTokensPath]
    : [homeTokensPath, relativeTokensPath];

  let lastError = null;
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(await readFile(candidate, 'utf8'));
      const token = parsed?.tokens?.['sales-readonly']?.token;
      if (typeof token === 'string' && token.trim().length > 0) {
        return token.trim();
      }
      lastError = new Error(`令牌文件缺少 tokens['sales-readonly'].token: ${candidate}`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('未找到 sales-readonly 访问令牌');
}

function organizationSearchValues(row) {
  const p = row.properties ?? {};
  const values = [row.ref?.id, p.id, p.sourceId, p.name, p.legalName, p.notes];
  if (Array.isArray(p.aliases)) {
    values.push(...p.aliases);
  }
  return values
    .filter(value => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.toLowerCase());
}

function organizationExactValues(row) {
  const p = row.properties ?? {};
  const values = [row.ref?.id, p.id, p.sourceId, p.name, p.legalName];
  if (Array.isArray(p.aliases)) {
    values.push(...p.aliases);
  }
  return values
    .filter(value => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim().toLowerCase());
}

function matchOrganizations(rows, queryText) {
  const needle = queryText.trim().toLowerCase();
  if (!needle) return [];
  const matched = rows.filter(row =>
    organizationSearchValues(row).some(value => value.includes(needle)),
  );
  matched.sort((a, b) => {
    const aExact = organizationExactValues(a).includes(needle) ? 0 : 1;
    const bExact = organizationExactValues(b).includes(needle) ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    return String(a.ref?.id ?? '').localeCompare(String(b.ref?.id ?? ''));
  });
  return matched;
}

function formatOrganization(row) {
  const p = row.properties ?? {};
  return {
    ref: row.ref,
    revision: row.revision,
    name: p.name ?? null,
    legalName: p.legalName ?? null,
    aliases: Array.isArray(p.aliases) ? p.aliases : [],
    role: p.orgRole ?? null,
    sourceId: p.sourceId ?? null,
  };
}

function formatOpportunity(row, { includeRole = false } = {}) {
  const p = row.properties ?? {};
  return {
    ref: row.ref,
    revision: row.revision,
    name: p.name ?? null,
    ...(includeRole ? { role: p.orgRole } : {}),
    stage: p.stage ?? null,
    sourceId: p.sourceId ?? null,
    nextAction: p.nextAction ?? null,
    salesFollowUpOwned: Boolean(p.salesFollowUpOwned),
  };
}

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  const target = rest.join(' ').trim();
  if (!VALID_MODES.has(mode) || !target || target.length > 200) {
    throw new Error('用法：organization <组织ID或关键词> / find <关键词> / opportunities <组织ID> / receipt <证据ID>');
  }

  const gateway = new URL(process.env.MDN_GATEWAY_URL?.trim() || 'http://127.0.0.1:4780');
  if (gateway.protocol !== 'http:' || gateway.hostname !== '127.0.0.1') {
    throw new Error('需要本机 Foundry Gateway');
  }
  const queryUrl = new URL('/ontology/query', gateway);
  const token = await loadSalesReadonlyToken();

  async function query(querySpec) {
    const all = [];
    let cursor;
    for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
      const res = await fetch(queryUrl, {
        method: 'POST',
        redirect: 'error',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ query: { ...querySpec, ...(cursor ? { cursor } : {}) } }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error('查询失败 HTTP ' + res.status);
      const result = await res.json();
      if (Array.isArray(result?.items)) all.push(...result.items);
      const next = result?.nextCursor ?? result?.cursor;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return all;
  }

  if (mode === 'receipt') {
    if (!EVIDENCE_ID_RE.test(target)) {
      throw new Error('无效的商务信号证据 ID');
    }
    const attempts = parsePositiveInt(process.env.MDN_RECEIPT_ATTEMPTS, 15, 'MDN_RECEIPT_ATTEMPTS');
    const pollMs = parsePositiveInt(process.env.MDN_RECEIPT_POLL_MS, 4000, 'MDN_RECEIPT_POLL_MS', {
      allowZero: true,
    });
    for (let n = 0; n < attempts; n += 1) {
      const [row] = await query({ type: 'Evidence', where: { id: target } });
      if (!row) throw new Error('未读到提交证据，保留原输入核对');
      if (row.properties?.leadProcessing === 'applied') {
        const opps = await query({ type: 'Opportunity', from: { object: row.ref, link: 'opportunity' } });
        if (opps.length !== 1) throw new Error('商机关联未通过核验');
        console.log(
          JSON.stringify({
            state: 'applied',
            evidenceId: target,
            opportunityId: opps[0].ref.id,
            stage: opps[0].properties?.stage,
            nextActionUpdated: Boolean(row.properties?.salesFollowUpApplied),
          }),
        );
        return;
      }
      if (n < attempts - 1 && pollMs > 0) {
        await delay(pollMs);
      }
    }
    console.log(JSON.stringify({ state: 'pending', evidenceId: target }));
    process.exitCode = 2;
    return;
  }

  if (mode === 'organization') {
    let rows = await query({ type: 'Organization', where: { id: target } });
    if (rows.length === 0) {
      const allOrgs = await query({ type: 'Organization' });
      rows = matchOrganizations(allOrgs, target);
    }
    console.log(JSON.stringify(rows.map(formatOrganization)));
    return;
  }

  if (mode === 'find') {
    const allOrgs = await query({ type: 'Organization' });
    const matchedOrgs = matchOrganizations(allOrgs, target);
    const results = [];
    for (const org of matchedOrgs) {
      const opps = await query({
        type: 'Opportunity',
        from: { object: org.ref, link: 'opportunities' },
      });
      results.push({
        organization: formatOrganization(org),
        opportunities: opps.map(opp => formatOpportunity(opp)),
      });
    }
    console.log(JSON.stringify(results));
    return;
  }

  const rows = await query({
    type: 'Opportunity',
    from: { object: { type: 'Organization', id: target }, link: 'opportunities' },
  });
  console.log(JSON.stringify(rows.map(row => formatOpportunity(row, { includeRole: true }))));
}

await main();
