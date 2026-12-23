import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ontology } from '../ontology.mjs';
import { LOCAL_EMBEDDING_DEFINITION, embedTextLocal, register } from '../implementation.mjs';

function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  return dot;
}

function fixture() {
  const handlers = register().handlers;
  const rows = new Map();
  const links = [];
  const key = ref => `${ref.type}/${ref.id}`;
  const add = (type, id, properties = {}) => {
    const ref = { type, id };
    rows.set(key(ref), { ref, revision: 1, properties: { id, ...properties } });
    return ref;
  };
  const graph = {
    async queryAll({ type, where = {} }) {
      return [...rows.values()].filter(r => r.ref.type === type &&
        Object.entries(where).every(([k, v]) => r.properties[k] === v));
    },
    async read(ref) {
      const row = rows.get(key(ref));
      assert.ok(row, `Missing ${key(ref)}`);
      return row;
    },
    async create(ref, properties) { add(ref.type, ref.id, properties); },
    async edit(ref, revision, properties) {
      const row = await graph.read(ref);
      assert.equal(row.revision, revision);
      Object.assign(row.properties, properties);
      row.revision += 1;
    },
    async link(edge) {
      if (!links.some(l => l.type === edge.type && key(l.from) === key(edge.from) && key(l.to) === key(edge.to))) {
        links.push(edge);
      }
    },
    async unlink(edge) {
      const i = links.findIndex(l => l.type === edge.type && key(l.from) === key(edge.from) && key(l.to) === key(edge.to));
      if (i >= 0) links.splice(i, 1);
    },
    async readLinks(ref, name) {
      const link = ontology.linkTypes.find(l =>
        [l.from, l.to].some(side => side.type === ref.type && side.name === name));
      assert.ok(link, `${ref.type}.${name}`);
      const [a, b] = link.from.type === ref.type && link.from.name === name ? ['from', 'to'] : ['to', 'from'];
      return links.filter(l => l.type === link.apiName && key(l[a]) === key(ref))
        .map(l => ({ target: rows.get(key(l[b])), properties: l.properties }));
    },
    async follow(ref, name) { return (await graph.readLinks(ref, name)).map(l => l.target); },
  };
  const run = (name, input) => handlers.get(name)(input, {
    objects: graph,
    edit: async (_subject, fn) => fn(graph),
  });
  return { add, run, graph, links };
}

test('embedTextLocal declares local zero-egress metadata and produces deterministic normalized bilingual vectors', async () => {
  const fnDef = ontology.functionTypes.find(f => f.apiName === 'embedTextLocal');
  assert.ok(fnDef);
  assert.equal(fnDef.version, '1.0.0');
  assert.equal(fnDef.renderHints.localEmbedding, true);
  assert.equal(fnDef.renderHints.egress, 'none');
  assert.equal(LOCAL_EMBEDDING_DEFINITION.returns.minItems, 256);
  const reg = register();
  assert(reg.functions.some(f => f.definition.apiName === 'embedTextLocal'));

  const v1 = await embedTextLocal({ text: '周五晚上和老张约泰拳训练与聚餐' });
  const v2 = await embedTextLocal({ text: '周五晚上和老张约泰拳训练与聚餐' });
  const vSimilar = await embedTextLocal({ text: '老张约泰拳训练周五聚餐' });
  const vUnrelated = await embedTextLocal({ text: 'Anthropic Claude API billing invoice renewal' });

  assert.equal(v1.length, 256);
  assert.deepEqual(v1, v2);
  const norm = Math.sqrt(v1.reduce((s, x) => s + x * x, 0));
  assert(Math.abs(norm - 1) < 1e-9);
  assert(cosine(v1, vSimilar) > 0.7, `expected similar bilingual score > 0.7, got ${cosine(v1, vSimilar)}`);
  assert(cosine(v1, vUnrelated) < 0.25, `expected unrelated score < 0.25, got ${cosine(v1, vUnrelated)}`);
});

test('PersonalLife 1.8.0 connects MediaWatchItem to EvidencedRecord, links PersonMergedIntoPerson, and stores structured Subscription fields', async () => {
  const mediaObj = ontology.objectTypes.find(o => o.apiName === 'MediaWatchItem');
  assert.ok(mediaObj.interfaces?.EvidencedRecord);
  assert.ok(ontology.linkTypes.some(l => l.apiName === 'MediaWatchItemSupportedByEvidence'));
  assert.ok(ontology.linkTypes.some(l => l.apiName === 'PersonMergedIntoPerson'));
  const taskEvLink = ontology.linkTypes.find(l => l.apiName === 'TaskSupportedByEvidence');
  assert.ok(taskEvLink.properties?.supportRole);
  const personObj = ontology.objectTypes.find(o => o.apiName === 'Person');
  assert.equal(personObj.properties.mergedIntoPersonId.renderHints?.visibility, 'hidden');

  const { add, run, graph, links } = fixture();
  const ev = add('Evidence', 'ev-1', { status: 'active' });
  const srcP = add('Person', 'p-dup', { name: '小张', isSelf: false, recordStatus: 'active' });
  const tgtP = add('Person', 'p-main', { name: '张三', isSelf: false, recordStatus: 'active' });

  await run('MergePersonImpl', {
    sourcePerson: srcP, sourceExpectedRevision: 1,
    targetPerson: tgtP, targetExpectedRevision: 1,
    reason: '确认同一微信联系人',
  });
  assert(links.some(l => l.type === 'PersonMergedIntoPerson' && l.from.id === 'p-dup' && l.to.id === 'p-main'));

  const mediaRef = await run('UpsertMediaWatchItemImpl', {
    dedupeKey: 'show-ev', title: 'Severance', basisKind: 'stated', evidenceRefs: [ev],
  });
  assert(links.some(l => l.type === 'MediaWatchItemSupportedByEvidence' && l.from.id === mediaRef.id && l.to.id === 'ev-1'));

  // InspectEvidenceImpact and ReportRetractedEvidenceImpact include supportedMediaWatchItems
  const impact = await run('InspectEvidenceImpact', { evidenceId: 'ev-1' });
  assert.equal(impact.supportedMediaWatchItems.length, 1);
  assert.equal(impact.supportedMediaWatchItems[0].title, 'Severance');

  await graph.edit(ev, 1, { status: 'retracted', retractionReason: '误录' });
  await run('ReportRetractedEvidenceImpactImpl', { evidence: ev });
  const alertSyncs = await graph.queryAll({ type: 'ExternalSyncRecord' });
  assert(alertSyncs.some(r => r.properties.payloadJson.includes('Severance')), 'retraction alert must include affected MediaWatchItem');

  // mdn-mcp/app-scopes.json exposes all 4 local private semantic indexes
  const scopes = JSON.parse(readFileSync(new URL('../../mdn-mcp/app-scopes.json', import.meta.url), 'utf8'));
  const personalIdxNames = new Set((scopes.ontologies?.personal?.semanticIndexes ?? []).map(x => x.name));
  for (const name of ['TaskTitleSemantic', 'EventTitleSemantic', 'InteractionSummarySemantic', 'EvidenceExcerptSemantic']) {
    assert(personalIdxNames.has(name), `mdn-mcp/app-scopes.json missing ${name}`);
  }

  const subRef = await run('UpsertSubscriptionImpl', {
    dedupeKey: 'sub-structured', serviceName: 'iCloud+', amount: 21, currency: 'CNY',
    nextDueAt: '2027-01-15T00:00:00Z', amountText: '21 CNY/月',
  });
  const sub = await graph.read(subRef);
  assert.equal(sub.properties.amount, 21);
  assert.equal(sub.properties.currency, 'CNY');
  assert.equal(sub.properties.nextDueAt, '2027-01-15T00:00:00Z');
});

import {
  amendedGrants,
  grantDeltaForUpgrade,
  grantSubjectsForUpgrade,
} from '../deploy/upgrade-personal-links.mjs';

test('All required PersonalLife action single-object ref parameters are in objectParameters and optional refs stay compatible with Foundry 0.20.2', () => {
  for (const a of ontology.actionTypes) {
    const props = a.parameters?.properties || {};
    const req = new Set(a.parameters?.required || []);
    const objP = a.objectParameters || {};
    for (const [k, s] of Object.entries(props)) {
      if (s?.type === 'object' && s?.properties?.type?.enum && s?.properties?.id) {
        if (req.has(k)) {
          assert.ok(objP[k], `Required ref ${a.apiName}.${k} missing from objectParameters`);
        } else {
          assert.equal(objP[k], undefined, `Optional ref ${a.apiName}.${k} must not be forced into objectParameters`);
        }
      }
    }
  }
});

test('1.8.0 upgrade provisions PersonalLife/function/embedTextLocal for operator and reviewer with symmetric rollback', () => {
  const upgrade = { previous: '1.7.0', version: '1.8.0', patch: false, scoped: true, tag: '180' };
  const delta = grantDeltaForUpgrade(upgrade);
  assert.deepEqual(delta, [{ resource: 'PersonalLife/function/embedTextLocal', permission: 'execute_function' }]);
  assert.deepEqual(grantSubjectsForUpgrade(upgrade), ['sonic-personal', 'sonic-personal-reviewer']);
  const prior = [{ resource: 'PersonalLife', permission: 'view_definition' }];
  const upgraded = amendedGrants(prior, [], delta);
  assert.equal(upgraded.length, 2);
  const rolledBack = amendedGrants(upgraded, delta, delta);
  assert.deepEqual(rolledBack, prior);
});
