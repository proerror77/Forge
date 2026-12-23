#!/usr/bin/env node
/**
 * PersonalLife semantic index bootstrap (added 2026-12-04, Claude Code).
 *
 * Configures the semantic indexes that OMCP `personal_semantic_search` offers (listed again in
 * ~/.mdn-mcp/runtime/app-scopes.json), enables Foundry's incremental auto-indexing with backfill and
 * prints each index's status. Embeddings come from `embedTextExternal` (1024-dim): an OpenAI-compatible
 * embeddings API configured by the MDN_EMBEDDING_* settings in ~/.mdn-personal/env (Alibaba Cloud
 * Model Studio text-embedding-v4). PersonalLife has no local embedding model, so an object whose read
 * includes a value classified above INTERNAL or in a compartment is never sent out and stays unindexed.
 *
 * TaskTitleEmbedding and EventTitleEmbedding were configured on release 8ad2257d and then paused, and
 * agents are not offered them: most tasks and events hold private descriptions or notes, so those
 * indexes would cover only a small, misleading subset.
 *
 * Re-running is safe: an index whose settings are unchanged is left as it is. A new publication keeps
 * the indexes while the embedding Function's binding and version stay the same; changing the model or
 * dimensions needs a new Function version and new index names.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME = process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal');
const GATEWAY_URL = (process.env.PERSONAL_GATEWAY_URL || 'http://127.0.0.1:4781').replace(/\/+$/, '');
const TOKEN = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8')).tokens?.operator?.token;
if (typeof TOKEN !== 'string' || TOKEN.length < 16) throw new Error('PersonalLife operator token is missing');

const INDEX_DEFS = [
  { name: 'MatterSummaryEmbedding', type: 'Matter', property: 'currentSummary', embeddingFunction: 'embedTextExternal', dimensions: 1024 },
  { name: 'DecisionStatementEmbedding', type: 'Decision', property: 'decisionStatement', embeddingFunction: 'embedTextExternal', dimensions: 1024 },
  { name: 'CommitmentTitleEmbedding', type: 'Commitment', property: 'title', embeddingFunction: 'embedTextExternal', dimensions: 1024 },
  { name: 'TaskTitleSemantic', type: 'Task', property: 'title', embeddingFunction: 'embedTextLocal', dimensions: 256 },
  { name: 'EventTitleSemantic', type: 'Event', property: 'title', embeddingFunction: 'embedTextLocal', dimensions: 256 },
  { name: 'InteractionSummarySemantic', type: 'Interaction', property: 'summary', embeddingFunction: 'embedTextLocal', dimensions: 256 },
  { name: 'EvidenceExcerptSemantic', type: 'Evidence', property: 'excerpt', embeddingFunction: 'embedTextLocal', dimensions: 256 },
];

async function svc(name, body = {}) {
  const res = await fetch(`${GATEWAY_URL}/ontology/services/${name}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Service ${name} HTTP ${res.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

const indexes = [];
for (const def of INDEX_DEFS) {
  await svc('semantic_configure', def);
  await svc('semantic_enable_auto_index', { name: def.name, backfill: true });
  const status = await svc('semantic_status', { name: def.name });
  indexes.push({
    name: def.name,
    property: `${def.type}.${def.property}`,
    release: status.release,
    authorizedObjects: status.currentAuthorizedObjects,
  });
}
console.log(JSON.stringify({ status: 'ok', indexes }, null, 2));
