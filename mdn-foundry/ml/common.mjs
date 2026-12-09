import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:4780';
export const DEFAULT_ML_SERVER_HOST = '127.0.0.1';
export const DEFAULT_ML_SERVER_PORT = 4791;

export const INTAKE_ENDPOINT_NAME = 'crm_intake_priority_scorer';
export const OPPORTUNITY_ENDPOINT_NAME = 'crm_opportunity_priority_scorer';

export const INTAKE_MODEL_NAME = 'crm-intake-priority-scorer';
export const OPPORTUNITY_MODEL_NAME = 'crm-opportunity-priority-scorer';

export const BOUND_INTAKE_FUNCTIONS = Object.freeze([
  'ScoreCommunicationIntakePriority',
  'RecordCommunicationIntakePriorityScore',
]);

export const BOUND_OPPORTUNITY_FUNCTIONS = Object.freeze([
  'ScoreOpportunityPriority',
  'RecordOpportunityPriorityScore',
]);

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SHA256_RE = /^[a-f0-9]{64}$/i;

export function resolveMdnHome(overrideHome) {
  return resolve(overrideHome || process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'));
}

export function resolveMlArtifactsDir(overrideDir) {
  if (overrideDir) return resolve(overrideDir);
  if (process.env.MDN_ML_ARTIFACTS_DIR) return resolve(process.env.MDN_ML_ARTIFACTS_DIR);
  return join(resolveMdnHome(), 'runtime', 'ml-artifacts');
}

export function canonicalizeValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    const v = value[key];
    if (v !== undefined) {
      out[key] = canonicalizeValue(v);
    }
  }
  return out;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalizeValue(value));
}

export function sha256Hex(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return createHash('sha256').update(buf).digest('hex');
}

export function digestObject(value) {
  return sha256Hex(canonicalJson(value));
}

export function writeJsonAtomic(filePath, data, { pretty = false } = {}) {
  mkdirSync(dirname(filePath), { recursive: true });
  const text = pretty ? `${JSON.stringify(data, null, 2)}\n` : canonicalJson(data);
  writeFileSync(filePath, text, { encoding: 'utf8', mode: 0o600 });
}

export function readJsonFile(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

/**
 * Scrub PII-bearing substrings before tokenization or logging.
 * Replaces emails, URLs, WeChat wxid handles, phone numbers, and long numeric IDs
 * with neutral structural placeholders.
 */
export function scrubPiiText(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' __EMAIL__ ')
    .replace(/https?:\/\/[^\s)>"']+/gi, ' __URL__ ')
    .replace(/\bwxid_[A-Za-z0-9_-]{4,}\b/gi, ' __WXID__ ')
    .replace(/(?:\+?\d{1,3}[\s-]?)?(?:1[3-9]\d{9}|\d{3,4}[\s-]\d{7,8})/g, ' __PHONE__ ')
    .replace(/\b\d{7,}\b/g, ' __NUM__ ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveGatewayToken({ token, tokenAlias = 'operator', homeDir, tokensFile } = {}) {
  if (token && String(token).trim()) return String(token).trim();
  const envToken = process.env.MDN_GATEWAY_TOKEN || process.env.FOUNDRY_TOKEN || process.env.MDN_OPERATOR_TOKEN;
  if (envToken && envToken.trim()) return envToken.trim();

  const home = resolveMdnHome(homeDir);
  const candidates = [
    tokensFile,
    process.env.MDN_COMPANY_TOKENS_FILE,
    join(home, 'tokens.json'),
  ].filter(Boolean);

  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      const found =
        parsed?.tokens?.[tokenAlias]?.token ||
        parsed?.tokens?.operator?.token ||
        parsed?.tokens?.viewer?.token;
      if (typeof found === 'string' && found.trim()) {
        return found.trim();
      }
    } catch {
      // Ignore unreadable token file and continue fallback chain
    }
  }

  const envFile = join(home, 'env');
  if (existsSync(envFile)) {
    const raw = readFileSync(envFile, 'utf8');
    const match = raw.match(/^(?:FOUNDRY_DEV_TOKEN|EIGOS_DEV_TOKEN)=(.+)$/m);
    if (match?.[1]) return match[1].trim().replace(/^['"]|['"]$/g, '');
  }
  return null;
}

export async function postGatewayJson(gatewayUrl, path, body, { token, fetcher = fetch, timeoutMs = 20_000 } = {}) {
  const base = String(gatewayUrl || DEFAULT_GATEWAY_URL).replace(/\/+$/, '');
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetcher(`${base}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json;
  try {
    json = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(`Foundry gateway POST ${path} failed (HTTP ${res.status}): ${typeof json?.error === 'string' ? json.error : text.slice(0, 300)}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

export async function queryAllObjects(gatewayUrl, type, { token, where, limit = 100, maxPages = 100, fetcher = fetch, timeoutMs = 20_000 } = {}) {
  const items = [];
  let cursor;
  for (let page = 0; page < maxPages; page += 1) {
    const query = {
      type,
      limit,
      ...(where ? { where } : {}),
      ...(cursor ? { cursor } : {}),
    };
    const data = await postGatewayJson(gatewayUrl, '/ontology/query', { query }, { token, fetcher, timeoutMs });
    const batch = Array.isArray(data.items) ? data.items : [];
    items.push(...batch);
    const next = data.nextCursor ?? data.cursor;
    if (!next || next === cursor || batch.length === 0) break;
    cursor = next;
  }
  return items;
}

export async function followObjectLinks(gatewayUrl, objectRef, linkName, { token, fetcher = fetch, timeoutMs = 15_000 } = {}) {
  const data = await postGatewayJson(
    gatewayUrl,
    '/ontology/services/follow_links',
    { object: objectRef, link: linkName },
    { token, fetcher, timeoutMs },
  );
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

export async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let index = 0;
  const workers = Math.max(1, Math.min(concurrency, items.length || 1));
  async function worker() {
    while (true) {
      const i = index++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

// ---------------------------------------------------------------------------
// Foundry Compute Endpoint JSON Schema Contracts
// ---------------------------------------------------------------------------

export const INTAKE_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  required: ['channel', 'relationshipClass', 'sellerSide'],
  properties: {
    intakeId: { type: 'string' },
    channel: { type: 'string' },
    direction: { type: ['string', 'null'] },
    relationshipClass: { type: 'string' },
    sellerSide: { type: 'boolean' },
    replyState: { type: ['string', 'null'] },
    collateralIntent: { type: ['string', 'null'] },
    occurredAt: { type: ['string', 'null'] },
    lastInboundAt: { type: ['string', 'null'] },
    lastOutboundAt: { type: ['string', 'null'] },
    topicSummary: { type: ['string', 'null'] },
    hasMatchedOrganization: { type: 'boolean' },
    hasMatchedOpportunity: { type: 'boolean' },
    matchedOrgRole: { type: ['string', 'null'] },
    matchedOrgCustomerStatus: { type: ['string', 'null'] },
    matchedOppStage: { type: ['string', 'null'] },
    priorPeerMessageCount: { type: 'number', minimum: 0 },
    priorPeerSellerSideRate: { type: 'number', minimum: 0, maximum: 1 },
    priorPeerInboundRate: { type: 'number', minimum: 0, maximum: 1 },
    hoursSincePriorPeerMessage: { type: ['number', 'null'], minimum: 0 },
    priorPeerHasOrgLink: { type: 'boolean' },
    priorPeerHasOppLink: { type: 'boolean' },
    inboundLagHours: { type: ['number', 'null'], minimum: 0 },
    outboundLagHours: { type: ['number', 'null'], minimum: 0 },
    inboundAfterOutbound: { type: 'boolean' },
    unansweredInboundHours: { type: ['number', 'null'], minimum: 0 },
    hasProjectKey: { type: 'boolean' },
  },
  additionalProperties: true,
});

export const INTAKE_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  required: [
    'modelName',
    'modelVersion',
    'artifactDigest',
    'calibratedProbability',
    'priorityScore',
    'recommendedTriageLane',
    'topAttributions',
  ],
  properties: {
    modelName: { type: 'string' },
    modelVersion: { type: 'string' },
    artifactDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    calibratedProbability: { type: 'number', minimum: 0, maximum: 1 },
    rawProbability: { type: 'number', minimum: 0, maximum: 1 },
    priorityScore: { type: 'number', minimum: 0, maximum: 100 },
    recommendedTriageLane: {
      type: 'string',
      enum: ['priority_sales_signal', 'human_consultation_review', 'monitor_low_priority', 'archive_noise'],
    },
    decisionThreshold: { type: 'number', minimum: 0, maximum: 1 },
    topAttributions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['feature', 'contribution'],
        properties: {
          feature: { type: 'string' },
          value: { type: 'number' },
          weight: { type: 'number' },
          contribution: { type: 'number' },
          direction: { type: 'string', enum: ['positive', 'negative'] },
        },
      },
    },
    latencyMs: { type: 'number', minimum: 0 },
  },
  additionalProperties: true,
});

export const OPPORTUNITY_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  required: ['stage'],
  properties: {
    opportunityId: { type: 'string' },
    stage: { type: 'string' },
    pipelineTrack: { type: ['string', 'null'] },
    opportunityType: { type: ['string', 'null'] },
    sourceSystem: { type: ['string', 'null'] },
    pricingStatus: { type: ['string', 'null'] },
    confirmationState: { type: ['string', 'null'] },
    salesFollowUpOwned: { type: 'boolean' },
    hasAmount: { type: 'boolean' },
    amountUsdApprox: { type: ['number', 'null'], minimum: 0 },
    hasNextAction: { type: 'boolean' },
    hasNextActionDue: { type: 'boolean' },
    orgRole: { type: ['string', 'null'] },
    orgCustomerStatus: { type: ['string', 'null'] },
    orgSourceChannel: { type: ['string', 'null'] },
    commercialSegment: { type: ['string', 'null'] },
    isHistoricalJobInterviewLost: { type: 'boolean' },
    isRecruitingPipeline: { type: 'boolean' },
    outreachThreadCount: { type: 'number', minimum: 0 },
    outreachRepliedCount: { type: 'number', minimum: 0 },
    outreachClosedCount: { type: 'number', minimum: 0 },
    outreachFollowUpDueCount: { type: 'number', minimum: 0 },
    outreachTransitionCount: { type: 'number', minimum: 0 },
    outreachReplyTransitionCount: { type: 'number', minimum: 0 },
    outreachBidirectionalCount: { type: 'number', minimum: 0 },
    outreachChannels: { type: 'array', items: { type: 'string' } },
    linkedIntakeCount: { type: 'number', minimum: 0 },
    linkedSellerSideIntakeCount: { type: 'number', minimum: 0 },
    linkedEvidenceCount: { type: 'number', minimum: 0 },
    daysSinceLastTouch: { type: ['number', 'null'], minimum: 0 },
    ageDays: { type: ['number', 'null'], minimum: 0 },
    contextText: { type: ['string', 'null'] },
  },
  additionalProperties: true,
});

export const OPPORTUNITY_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  required: [
    'modelName',
    'modelVersion',
    'artifactDigest',
    'commercialSegment',
    'isHistoricalJobInterviewLost',
    'engagementProb',
    'priorityScore',
    'priorityBand',
    'uncertaintyInterval',
    'coldStartNotice',
    'topAttributions',
  ],
  properties: {
    modelName: { type: 'string' },
    modelVersion: { type: 'string' },
    artifactDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    commercialSegment: {
      type: 'string',
      enum: ['b2b_commercial', 'historical_boss_interview_lost', 'historical_interview_lost', 'recruiting_pipeline'],
    },
    isHistoricalJobInterviewLost: { type: 'boolean' },
    engagementProb: { type: 'number', minimum: 0, maximum: 1 },
    priorityScore: { type: 'number', minimum: 0, maximum: 100 },
    priorityBand: {
      type: 'string',
      enum: ['p0_immediate_followup', 'p1_active_nurture', 'p2_monitor', 'excluded_non_commercial'],
    },
    uncertaintyInterval: {
      type: 'object',
      required: ['lower', 'upper', 'confidenceLevel', 'method'],
      properties: {
        lower: { type: 'number', minimum: 0, maximum: 1 },
        upper: { type: 'number', minimum: 0, maximum: 1 },
        confidenceLevel: { type: 'number', minimum: 0, maximum: 1 },
        method: { type: 'string' },
      },
    },
    coldStartNotice: { type: 'string' },
    topAttributions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['feature', 'contribution'],
        properties: {
          feature: { type: 'string' },
          value: { type: 'number' },
          weight: { type: 'number' },
          contribution: { type: 'number' },
          direction: { type: 'string', enum: ['positive', 'negative'] },
        },
      },
    },
    latencyMs: { type: 'number', minimum: 0 },
  },
  additionalProperties: true,
});
