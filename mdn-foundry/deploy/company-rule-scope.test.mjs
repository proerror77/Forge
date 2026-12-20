import assert from 'node:assert/strict';
import test from 'node:test';
import { register, isSourceObject } from '../implementation.mjs';
import { FIELD_AUTHORITY_WORKFLOWS, FIELD_AUTHORITY_AUTOMATE_RULES, UNFILTERED_FIELD_AUTHORITY_AUTOMATE_RULES } from './field-authority-automation.mjs';
import { SEO_GEO_WORKFLOWS, SEO_GEO_AUTOMATE_RULES, activateSeoGeoOnGateway } from './activate-v080-seo-geo.mjs';
import { candidateFor, inspectFrozenRule, reviewFrozenMigration } from './inspect-frozen-rule-plan.mjs';

const evidenceRule = 'rule-reconcile-evidence-links';
const seoRule = 'rule-seo-index-regression';
const old = UNFILTERED_FIELD_AUTHORITY_AUTOMATE_RULES.find(r => r.name === evidenceRule);
const frozen = () => ({ name: old.name, enabled: false, body: {
  name: old.name, query: { ...old.query, where: {} }, workflow: 'wf', onModified: structuredClone(old.onModified),
} });

test('source candidates use precisely the implementation prefixes, regardless of unrelated Evidence volume', () => {
  const rule = FIELD_AUTHORITY_AUTOMATE_RULES.find(r => r.name === evidenceRule);
  assert.equal(rule.query.filter.op, 'regex');
  assert.equal(rule.query.filter.property, 'id');
  const re = new RegExp(rule.query.filter.value, 'u');
  const ids = [...Array.from({ length: 1200 }, (_, i) => 'user-ev-min-' + i),
    'ev-min-1', 'ev-cal-x', 'ev-funnel-inq-42', 'EV-min-x', 'ev-min', 'ev-funnelish-', ' ev-min-2'];
  assert.deepEqual(ids.filter(id => re.test(id)), ids.filter(id => isSourceObject('Evidence', id)));
  assert.equal(ids.filter(id => re.test(id)).length, 3);
  const before = frozen(), after = candidateFor(before);
  assert.deepEqual(after.query, { ...rule.query, where: {} });
  assert.deepEqual(before, frozen());
  assert.throws(() => candidateFor({ ...before, enabled: true }), /frozen/);
  before.body.onModified.watch[0].properties.pop();
  assert.throws(() => candidateFor(before));
});

test('SEO rule watches pageRole and refuses to provision while a rule is frozen', async t => {
  const seo = SEO_GEO_AUTOMATE_RULES.find(r => r.name === seoRule);
  assert.deepEqual(seo.onModified.watch[0].properties, ['indexStatus', 'canonicalOk', 'pageRole', 'httpStatus', 'htmlSignalsMeasured']);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    return Response.json({ items: [{ name: seoRule, enabled: false }] });
  });
  await assert.rejects(activateSeoGeoOnGateway({ gatewayUrl: 'http://localhost', token: 'fixture' }), /冻结/);
  assert.deepEqual(calls, ['http://localhost/ontology/services/rules']);
});

test('SEO migration cannot replace a same-name rule with a different workflow', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.split('/').pop());
    return Response.json({ items: calls.length === 1 ? [{
      name: seoRule, enabled: true, workflow: 'manual', query: { type: 'WebPage', where: {} },
      onModified: { watch: [{ path: [], properties: ['indexStatus', 'canonicalOk'] }], includeAdded: false },
    }] : [{ name: 'SeoIndexRegressionWorkflow', id: 'published' }] });
  });
  await assert.rejects(activateSeoGeoOnGateway({ gatewayUrl: 'http://localhost', token: 'fixture' }), /绑定/);
  assert.deepEqual(calls, ['rules', 'workflows']);
});

const action = register().handlers.get('HandleSeoIndexRegression');
const page = (id, fields = {}) => ({ ref: { type: 'WebPage', id }, revision: 1, properties: {
  id, url: 'https://example.org/', pageRole: 'homepage', path: '/', indexStatus: 'unknown',
  recordedAt: '2026-01-01T00:00:00Z', ...fields,
} });
async function run(row, { pages = [row], existing = {}, reason } = {}) {
  const events = [];
  const graph = {
    read: async ref => {
      if (ref.type === 'WebPage') return row;
      if (!existing) throw Object.assign(new Error(), { status: 404 });
      return { ref, revision: 2, properties: { sourceId: row.ref.id,
        sourceSystem: 'automate:rule-seo-index-regression', status: 'active', ...existing } };
    },
    queryAll: async () => pages,
    follow: async () => [],
    edit: async (ref, rev, props) => { assert.equal(rev, 2); events.push(props); },
    create: async (_, props) => events.push(props),
    linkBatch: async () => {},
  };
  await action({ webPage: row.ref, reason }, { edit: async (_, cb) => cb(graph) });
  return events;
}

test('GSC indexed during 404 waits for measured HTTP recovery before resolving the dependency', async () => {
  const watched = SEO_GEO_AUTOMATE_RULES.find(r => r.name === seoRule).onModified.watch[0].properties;
  const missing = page('p', { canonicalOk: true, httpStatus: 404, htmlSignalsMeasured: false });
  const indexed = page('p', { ...missing.properties, indexStatus: 'indexed' });
  const recovered = page('p', { ...indexed.properties, httpStatus: 200, htmlSignalsMeasured: true });
  const [existing] = await run(missing, { existing: null });
  assert.equal(existing.status, 'active');
  assert.deepEqual(await run(indexed, { existing }), []);
  assert.deepEqual(watched.filter(k => indexed.properties[k] !== recovered.properties[k]),
    ['httpStatus', 'htmlSignalsMeasured']);
  const [resolved] = await run(recovered, { existing });
  assert.equal(resolved.status, 'resolved');
  assert.deepEqual(await run(recovered, { existing: { ...existing, ...resolved } }), []);
});

test('SEO alias never acts on a primary or historical alias dependency', async () => {
  const alias = page('alias', { recordedAt: '2026-01-02T00:00:00Z', url: 'https://example.org' });
  for (const pages of [[page('primary'), alias], [alias, page('primary')]]) {
    assert.deepEqual(await run(alias, { pages }), []);
    assert.deepEqual(await run(alias, { pages, existing: null }), []);
  }
  await assert.rejects(run(alias, { pages: [] }), /归属/);
  await assert.rejects(run(alias, { existing: { sourceId: 'another' } }), /归属/);
});

test('SEO records distinct scope exit and recovery, avoiding duplicate changes', async () => {
  const exit = await run(page('p', { pageRole: 'about_legal' }));
  assert.equal(exit[0].status, 'resolved');
  assert.match(exit[0].resolutionNote, /退出核心页/);
  const recovered = await run(page('p', { indexStatus: 'indexed', canonicalOk: true }));
  assert.match(recovered[0].resolutionNote, /已恢复 indexed/);
  assert.deepEqual(await run(page('p', { indexStatus: 'indexed' }), { existing: null }), []);
  assert.deepEqual(await run(page('p'), { existing: { reason: 'same' }, reason: 'same' }), []);
  assert.equal((await run(page('p'), { existing: null }))[0].status, 'active');
  const stale = { status: 'resolved', resolvedAt: '2026-12-15T01:00:00Z', resolutionNote: 'earlier recovery' };
  const [patch] = await run(page('p', { indexStatus: 'indexed', canonicalOk: false }), { existing: stale });
  const reopened = { ...stale, ...patch };
  assert.equal(reopened.status, 'active');
  assert.equal(reopened.resolvedAt, undefined);
  assert.equal(reopened.resolutionNote, undefined);
});

test('preview requires a read-only snapshot and explicitly authorized read/write visibility', async () => {
  const mode = { ro: 'off', isolation: 'repeatable read' };
  const db = { schema: '"eigos_v030"', query: async () => ({ rows: [mode] }) };
  const graph = { model: { document: { id: 'MDNCompany' }, release: 'a' },
    access: { requireReadScope() {}, requireWriteScope() { throw Error('denied'); } } };
  const inspect = () => inspectFrozenRule({ graph, automation: { db }, release: 'a' });
  await assert.rejects(inspect(), /Expected values/);
  mode.ro = 'on';
  await assert.rejects(inspect(), /denied/);
});

test('frozen inspection never dispatches, advances cursors or hides canceled/processed overlaps', async () => {
  const original = { ...frozen(), pin: 'pinned', revision: 2, process_commit: '12', process_cursor: '14' };
  const snapshot = structuredClone(original);
  const risk = { historical: 2, canceled: 1, completed: 1 };
  const db = { schema: '"eigos_v030"', query: async (sql, args) => {
    assert.match(sql, /^(select|with candidates)/);
    if (sql.includes('current_setting')) return { rows: [{ ro: 'on', isolation: 'repeatable read' }] };
    if (sql.includes('object_rules')) return { rows: [original] };
    if (sql.includes('change_commits')) return { rows: [{ tip: '123' }] };
    assert.match(sql, /w\.object_ref/);
    assert.equal(JSON.parse(args[0]).length, 1);
    return { rows: [risk] };
  } };
  const graph = { owner: 'operator', model: { document: { id: 'MDNCompany' }, release: 'a' },
    read: async () => ({ revision: 4 }),
    access: { visibilityDigest: 'v', requireReadScope() {}, requireWriteScope() {}, async refresh() {},
      dataRequirements() { return []; }, async canReturn() { return true; } } };
  const run = { requestId: 'private-request', owner: graph.owner, release: 'a', workflowId: 'wf',
    objectRef: { type: 'Evidence', id: 'ev-min-private' } };
  const automation = { db, authorize() {}, ruleDefinition: async () => ({
    definition: { steps: [{ action: 'ReconcileSourceLinks' }] }, publication: { published_release: 'a' },
  }), planMatchScan: async () => ({
    notificationsToInsert: [], matchesToUnmatch: [], runsToInsert: [run],
  }) };
  const inspect = () => inspectFrozenRule({ graph, automation, saveRuleSchema: { parse: i => i },
    release: 'a', expectedPin: 'pinned', name: original.name });
  const result = await inspect();
  assert.equal(result.dispatchAllowed, false);
  assert.equal(result.completed, 1);
  assert.equal(result.canceled, 1);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.deepEqual(original, snapshot);
  original.pin = 'drifted';
  await assert.rejects(inspect(), /changed rule/);
  original.pin = snapshot.pin;
  automation.planMatchScan = async () => ({
    notificationsToInsert: [], matchesToUnmatch: [], runsToInsert: Array(101).fill(run),
  });
  await assert.rejects(inspect(), /oversize/);
  graph.access.canReturn = async () => false;
  automation.planMatchScan = async () => ({ notificationsToInsert: [], matchesToUnmatch: [], runsToInsert: [] });
  await assert.rejects(inspect());
});

function installedSeo() {
  const workflows = SEO_GEO_WORKFLOWS.map((w, i) => ({
    ...structuredClone(w), id: 'w' + i, revision: 3, publicationGeneration: '5',
    publication: { revision: 3, targetType: 'WebPage' },
  }));
  const published_workflows = workflows.map(({ id, name, description, publication }) => ({
    id, name, description, ...publication,
  }));
  const rules = structuredClone(SEO_GEO_AUTOMATE_RULES).map(({ workflowName, ...r }, i) => ({
    ...r, id: 'r' + i, revision: 2, error: null, lastScan: '2026-12-10T00:00:00Z',
    ...(workflowName && { workflow: workflows.find(w => w.name === workflowName).id }),
    ...(r.query && { query: { where: {}, ...r.query } }),
  }));
  return { rules, workflows, published_workflows };
}

test('SEO existing installation preflights every binding and publication before any write', async t => {
  let site;
  const writes = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const op = url.split('/').pop();
    if (!Object.hasOwn(site, op)) {
      writes.push(op);
      throw new Error('unexpected write');
    }
    return Response.json({ items: site[op], hasMore: false });
  });
  const activate = () => activateSeoGeoOnGateway({ gatewayUrl: 'http://localhost', token: 'fixture' });
  site = installedSeo();
  assert.equal((await activate()).skipped, true);
  for (const drift of [
    s => { s.workflows[0].revision = 6; },
    s => { s.workflows[0].steps[0].action = 'Manual'; },
    s => { s.workflows[0].steps[0].input = {}; },
    s => { s.published_workflows[0].revision = 2; },
    s => { s.published_workflows[0].id = 'other'; },
    s => { s.published_workflows.pop(); },
    s => { s.workflows[2].proposal.reviewers = ['other']; },
    s => { s.rules[0].onModified.watch[0].properties.pop(); },
    s => { s.rules[0].maxFanOut = 12; },
    s => { s.rules[1].workflow = 'w0'; },
    s => { s.rules.pop(); },
    s => { s.rules.at(-1).enabled = false; },
    s => { s.rules.at(-1).error = 'blocked'; },
    s => { s.rules.at(-1).process.dwellSeconds = 30; },
  ]) {
    site = installedSeo();
    drift(site);
    await assert.rejects(activate(), /定义|指针|冻结|绑定/);
  }
  assert.deepEqual(writes, []);
});

test('SEO fresh installation still creates workflows and binds rules to returned ids', async t => {
  const saves = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const op = url.split('/').pop();
    if (['workflows', 'published_workflows', 'rules'].includes(op)) return Response.json({ items: [] });
    if (op === 'machinery_reviews') throw new Error('finished automatic rules');
    const input = JSON.parse(options.body);
    saves.push([op, input]);
    return Response.json({ ...input, id: 'new-' + input.name, revision: 1 });
  });
  await assert.rejects(activateSeoGeoOnGateway({ gatewayUrl: 'http://localhost', token: 'fixture' }),
    /finished automatic rules/);
  assert.deepEqual(saves, [
    ...SEO_GEO_WORKFLOWS.map(w => ['save_workflow', { ...w, revision: 0 }]),
    ...SEO_GEO_AUTOMATE_RULES.map(({ workflowName, ...r }) =>
      ['save_rule', { ...r, ...(workflowName && { workflow: 'new-' + workflowName }), revision: 0 }]),
  ]);
});

test('offline review accepts only two frozen changes and refuses rollback after cursor, binding or match drift', () => {
  for (const [name, extra] of [[evidenceRule], [seoRule, []], [seoRule, ['pageRole']]]) {
    const release = 'a'.repeat(64);
    const common = { owner: 'operator', ontology: 'MDNCompany' };
    const { targetType, ...spec } = name === evidenceRule
      ? FIELD_AUTHORITY_WORKFLOWS.find(w => w.targetType === 'Evidence') : SEO_GEO_WORKFLOWS[0];
    const workflow = { ...common, id: 'wf', name: spec.name, body: spec, published_body: spec,
      published_target: targetType ?? 'WebPage', published_release: release, revision: 3, published_revision: 3 };
    const body = name === evidenceRule ? frozen().body : { name, workflow: 'wf', query: { type: 'WebPage', where: {} },
      onModified: { watch: [{ path: [], properties: ['indexStatus', 'canonicalOk', ...extra] }], includeAdded: false } };
    const rule = { ...common, name, id: 'r', revision: 5, enabled: false, body: { ...body, enabled: true },
      process_cursor: '23', match_commit: '123', match_release: release, match_visibility: 'vis' };
    const snapshot = { owner: common.owner, release, rule, workflow, matchesDigest: 'b'.repeat(64) };
    const copy = structuredClone(snapshot);
    const plan = reviewFrozenMigration(snapshot);
    assert.deepEqual(copy, snapshot);
    assert.equal(plan.dispatchAllowed, false);
    const updated = structuredClone(snapshot);
    updated.rule.revision++;
    updated.rule.body[plan.field] = plan.after;
    assert.equal(reviewFrozenMigration(updated, plan).direction, 'rollback');
    if (name === seoRule) {
      assert.deepEqual(plan.before, body.onModified);
      assert.deepEqual(plan.after, candidateFor(rule).onModified);
      assert.deepEqual(plan.after.watch[0].properties,
        ['indexStatus', 'canonicalOk', 'pageRole', 'httpStatus', 'htmlSignalsMeasured']);
      const swapped = structuredClone(plan);
      swapped.before.watch[0].properties = ['indexStatus', 'canonicalOk', ...(extra.length ? [] : ['pageRole'])];
      assert.throws(() => reviewFrozenMigration(updated, swapped), /rollback preimage changed/);
      const invalid = structuredClone(snapshot);
      invalid.rule.body.onModified.watch[0].properties[1] = 'hreflangOk';
      assert.throws(() => candidateFor(invalid.rule));
      assert.throws(() => reviewFrozenMigration(invalid));
    }
    for (const drift of [
      s => { s.rule.process_cursor = '24'; },
      s => { s.rule.match_commit = null; },
      s => { s.matchesDigest = 'c'.repeat(64); },
      s => { s.rule.enabled = true; },
      s => { s.rule.revision++; },
      s => { s.rule.body.workflow = 'another'; },
      s => { s.workflow.revision = 6; },
      s => { s.workflow.published_body = { ...spec, steps: [] }; },
    ]) {
      const changed = structuredClone(updated);
      drift(changed);
      assert.throws(() => reviewFrozenMigration(changed, plan));
    }
  }
});
