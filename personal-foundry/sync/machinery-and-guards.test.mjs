import test from 'node:test';
import assert from 'node:assert/strict';
import {
  eventMachinery,
  evidenceMachinery,
  matterMachinery,
  mediaWatchMachinery,
  ontology,
  taskMachinery,
} from '../ontology.mjs';
import { register } from '../implementation.mjs';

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

test('PersonalLife Machinery declares FulfillCommitment->Evidence, calendar_delete receipt, bridge cascade, and MediaWatch upsert', () => {
  assert(evidenceMachinery.transitions.some(t => t.from === null && t.to === 'active' && t.action === 'FulfillCommitment'));
  assert(!evidenceMachinery.transitions.some(t => t.action === 'RecordInteraction'));
  assert(eventMachinery.transitions.some(t => t.from === 'proposed' && t.to === 'cancelled' && t.action === 'RecordExternalSyncReceipt'));
  assert(eventMachinery.transitions.some(t => t.from === 'confirmed' && t.to === 'cancelled' && t.action === 'RecordExternalSyncReceipt'));
  assert(taskMachinery.transitions.some(t => t.from === 'todo' && t.to === 'dropped' && t.action === 'UpdatePersonalScheduleStatus'));
  assert(taskMachinery.transitions.some(t => t.from === 'in_progress' && t.to === 'dropped' && t.action === 'UpdatePersonalScheduleStatus'));
  assert(matterMachinery.transitions.some(t => t.from === null && t.to === 'completed' && t.action === 'UpsertMatter'));
  assert(mediaWatchMachinery.transitions.some(t => t.from === null && t.to === 'dropped' && t.action === 'UpsertMediaWatchItem'));
  assert(mediaWatchMachinery.transitions.some(t => t.from === null && t.to === 'completed' && t.action === 'UpsertMediaWatchItem'));
});

test('ResolveSubscription and UpdateMediaWatchStatus declare non-terminal submissionCriteria and CheckObjectStatusIn supports watchStatus', async () => {
  const resolveSub = ontology.actionTypes.find(a => a.apiName === 'ResolveSubscription');
  const updateMedia = ontology.actionTypes.find(a => a.apiName === 'UpdateMediaWatchStatus');
  assert.equal(resolveSub.submissionCriteria.length, 1);
  assert.equal(updateMedia.submissionCriteria.length, 1);

  const { add, run } = fixture();
  const activeSub = add('Subscription', 'sub-1', { status: 'active' });
  const cancelledSub = add('Subscription', 'sub-2', { status: 'cancelled' });
  const trackingMedia = add('MediaWatchItem', 'media-1', { watchStatus: 'tracking' });
  const droppedMedia = add('MediaWatchItem', 'media-2', { watchStatus: 'dropped' });

  assert.equal(await run('CheckObjectStatusIn', { target: activeSub, allowedStatuses: ['active', 'payment_failed'] }), true);
  assert.equal(await run('CheckObjectStatusIn', { target: cancelledSub, allowedStatuses: ['active', 'payment_failed'] }), false);
  assert.equal(await run('CheckObjectStatusIn', { target: trackingMedia, allowedStatuses: ['tracking', 'paused'] }), true);
  assert.equal(await run('CheckObjectStatusIn', { target: droppedMedia, allowedStatuses: ['tracking', 'paused'] }), false);
});

test('PersonalLife upserts preserve terminal states, refuse active->candidate relationship downgrade, and keep MediaWatch isTracking consistent', async () => {
  const { add, run, graph } = fixture();
  const me = add('Person', 'p-me', { isSelf: true, recordStatus: 'active' });
  const friend = add('Person', 'p-friend', { isSelf: false, recordStatus: 'active' });
  const ev = add('Evidence', 'ev-1', { status: 'active' });

  // 1. UpsertMatter never resurrects completed/archived Matter
  const matRef = await run('UpsertMatterImpl', {
    dedupeKey: 'mat-term', title: '已归档事项', matterKind: 'personal_goal', purpose: '测试', status: 'completed',
  });
  assert.equal((await graph.read(matRef)).properties.status, 'completed');
  await run('UpsertMatterImpl', {
    dedupeKey: 'mat-term', title: '企图复活', matterKind: 'personal_goal', purpose: '测试', status: 'active',
  });
  assert.equal((await graph.read(matRef)).properties.status, 'completed');

  // 2. EstablishRelationship never downgrades active -> candidate and never resurrects historical/rejected
  const relRef = await run('EstablishRelationshipImpl', {
    subject: me, counterparty: friend, relationshipType: 'friend', contextScope: 'life',
    status: 'active', basisKind: 'stated', evidenceRefs: [ev],
  });
  assert.equal((await graph.read(relRef)).properties.status, 'active');
  await run('EstablishRelationshipImpl', {
    subject: me, counterparty: friend, relationshipType: 'friend', contextScope: 'life',
    status: 'candidate', basisKind: 'inferred', evidenceRefs: [ev],
  });
  assert.equal((await graph.read(relRef)).properties.status, 'active');
  await graph.edit(relRef, (await graph.read(relRef)).revision, { status: 'historical' });
  await run('EstablishRelationshipImpl', {
    subject: me, counterparty: friend, relationshipType: 'friend', contextScope: 'life',
    status: 'active', basisKind: 'stated', evidenceRefs: [ev],
  });
  assert.equal((await graph.read(relRef)).properties.status, 'historical');

  // 3. StatePreference never resurrects rejected/superseded Preference
  const prefRef = await run('StatePreferenceImpl', {
    holder: me, polarity: 'like', subjectKind: 'food', subjectKey: 'coffee',
    applicableContext: 'daily', statement: '喜欢美式', evidenceRefs: [ev],
  });
  await graph.edit(prefRef, (await graph.read(prefRef)).revision, { status: 'rejected' });
  await run('StatePreferenceImpl', {
    holder: me, polarity: 'like', subjectKind: 'food', subjectKey: 'coffee',
    applicableContext: 'daily', statement: '重放', evidenceRefs: [ev],
  });
  assert.equal((await graph.read(prefRef)).properties.status, 'rejected');

  // 4. UpsertSubscription never resurrects cancelled/resolved Subscription
  const subRef = await run('UpsertSubscriptionImpl', {
    dedupeKey: 'sub-term', serviceName: 'Claude', status: 'cancelled', muted: true,
  });
  await run('UpsertSubscriptionImpl', {
    dedupeKey: 'sub-term', serviceName: 'Claude', status: 'payment_failed', priority: 'P0',
  });
  assert.equal((await graph.read(subRef)).properties.status, 'cancelled');

  // 5. UpsertMediaWatchItem derives isTracking from watchStatus and never resurrects completed/dropped
  const mediaRef = await run('UpsertMediaWatchItemImpl', {
    dedupeKey: 'show-1', title: '剧集测试', watchStatus: 'completed', isTracking: true,
  });
  const createdMedia = await graph.read(mediaRef);
  assert.equal(createdMedia.properties.watchStatus, 'completed');
  assert.equal(createdMedia.properties.isTracking, false);
  await run('UpsertMediaWatchItemImpl', {
    dedupeKey: 'show-1', title: '剧集测试', watchStatus: 'tracking', isTracking: true,
  });
  assert.equal((await graph.read(mediaRef)).properties.watchStatus, 'completed');
});
