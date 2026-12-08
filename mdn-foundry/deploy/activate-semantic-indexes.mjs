#!/usr/bin/env node
/**
 * MDNCompany Semantic Index Bootstrap & Incremental Auto-Index Activator
 *
 * Configures 8 bilingual semantic indexes, enables Foundry's native Funnel 05.4 incremental
 * auto-indexing (`semantic_enable_auto_index`) and backfills existing objects:
 *   *Embedding  `embedTextExternal` (1024-dim): an OpenAI-compatible embeddings API configured by the
 *               MDN_EMBEDDING_* settings in ~/.mdn-company/env (Alibaba Cloud Model Studio
 *               text-embedding-v4 since 2026-12-04). OMCP `company_semantic_search` offers these.
 *               Protected objects are never sent out: the indexer's backfill leaves them unindexed.
 *   *Semantic   `embedTextLocal` (256-dim hashed, zero egress): the original v0.5.2 indexes, kept as a
 *               local fallback.
 * Re-running is safe: an index whose settings are unchanged is left as it is.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const GATEWAY = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
const tokens = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8'));
const token = tokens.tokens.operator.token;

async function post(path, body) {
  const res = await fetch(`${GATEWAY}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

const INDEX_DEFS = [
  { name: 'EvidenceNotesEmbedding', type: 'Evidence', property: 'notes', embeddingFunction: 'embedTextExternal', dimensions: 1024 },
  { name: 'CommIntakeTopicEmbedding', type: 'CommunicationIntake', property: 'topicSummary', embeddingFunction: 'embedTextExternal', dimensions: 1024 },
  { name: 'OpportunityNextActionEmbedding', type: 'Opportunity', property: 'nextAction', embeddingFunction: 'embedTextExternal', dimensions: 1024 },
  { name: 'OutreachSummaryEmbedding', type: 'OutreachThread', property: 'lastMessageSummary', embeddingFunction: 'embedTextExternal', dimensions: 1024 },
  { name: 'BuyerIntentQuestionEmbedding', type: 'BuyerIntentCluster', property: 'buyerQuestion', embeddingFunction: 'embedTextExternal', dimensions: 1024 },
  { name: 'GrowthHypothesisEmbedding', type: 'GrowthHypothesis', property: 'hypothesis', embeddingFunction: 'embedTextExternal', dimensions: 1024 },
  { name: 'EvidenceNotesSemantic', type: 'Evidence', property: 'notes', embeddingFunction: 'embedTextLocal', dimensions: 256 },
  { name: 'CommIntakeSemantic', type: 'CommunicationIntake', property: 'topicSummary', embeddingFunction: 'embedTextLocal', dimensions: 256 },
  { name: 'OpportunityNextActionSemantic', type: 'Opportunity', property: 'nextAction', embeddingFunction: 'embedTextLocal', dimensions: 256 },
  { name: 'OutreachSummarySemantic', type: 'OutreachThread', property: 'lastMessageSummary', embeddingFunction: 'embedTextLocal', dimensions: 256 },
  { name: 'BuyerIntentQuestionSemantic', type: 'BuyerIntentCluster', property: 'buyerQuestion', embeddingFunction: 'embedTextLocal', dimensions: 256 },
  { name: 'GrowthHypothesisSemantic', type: 'GrowthHypothesis', property: 'hypothesis', embeddingFunction: 'embedTextLocal', dimensions: 256 },
];

const summary = [];

for (const def of INDEX_DEFS) {
  await post('/ontology/services/semantic_configure', def);
  await post('/ontology/services/semantic_enable_auto_index', { name: def.name, backfill: true });

  const queried = await post('/ontology/query', { query: { type: def.type } });
  const items = (queried.items ?? []).filter((it) => {
    const val = it?.properties?.[def.property];
    return typeof val === 'string' && val.trim().length > 0;
  });

  // Explicit indexing is for the local embedder only: an external index rejects a batch holding a
  // protected object, while the backfill enabled above skips such objects.
  let indexedCount = 0;
  for (let i = 0; def.embeddingFunction === 'embedTextLocal' && i < items.length; i += 80) {
    const batch = items.slice(i, i + 80).map((it) => it.ref);
    const res = await post('/ontology/services/semantic_index', { name: def.name, objects: batch });
    indexedCount += Number(res.indexed ?? res.processed ?? batch.length);
  }

  const st = await post('/ontology/services/semantic_status', { name: def.name });
  summary.push({
    name: def.name,
    type: def.type,
    property: def.property,
    eligibleObjects: items.length,
    indexedCount,
    status: st,
  });
}

// Live semantic search smoke tests
const searches = [];
for (const [name, text] of [
  ['EvidenceNotesEmbedding', '系统孤岛整合 货代自动报价比价'],
  ['EvidenceNotesEmbedding', '通用版业务介绍 不要专门定制'],
  ['OpportunityNextActionEmbedding', 'enterprise SaaS API integration pilot'],
  ['CommIntakeTopicEmbedding', '公司介绍 国际货代 业务能力'],
]) {
  const res = await post('/ontology/services/semantic_search', { name, text, limit: 3 });
  searches.push({
    index: name,
    query: text,
    hits: (res.items ?? []).map((h) => ({
      id: h.object?.ref?.id ?? h.ref?.id,
      score: Number(h.score?.toFixed?.(4) ?? h.score),
      title: h.object?.properties?.name ?? h.object?.properties?.topicSummary?.slice(0, 60),
    })),
  });
}

console.log(JSON.stringify({ status: 'ok', indexes: summary, smokeTests: searches }, null, 2));
