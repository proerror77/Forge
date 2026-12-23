import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { register } from '../implementation.mjs';
import { eventMachinery, evidenceMachinery, ontology } from '../ontology.mjs';
import {
  buildStableEventDedupeKey,
  extractEmbeddedEventMetadata,
  extractFlightNumberFromText,
  resolveRelativeDateAnchor,
} from './event-source-identity.mjs';
import {
  fetchVariFlightStatus,
  normalizeFlightNumber,
  normalizeVariFlightDetails,
  parseVariFlightResultText,
  resolveVariFlightApiKey,
} from './variflight-client.mjs';
import {
  selectFlightsDueForVerification,
  verifyPersonalFlightArrivals,
} from './verify-flight-arrivals.mjs';
import {
  buildPersonalSyncReceiptStatus,
  buildPersonalWechatSyncReceipt,
  planPersonalCalendarOutboundSync,
  reconcileFeishuCalendarReadback,
} from './sync-personal-life.mjs';
import { supportedUpgrade } from '../deploy/evaluate-personal-candidate.mjs';
import {
  amendedGrants,
  grantDeltaForUpgrade,
  grantSubjectsForUpgrade,
  makeTarget,
  scriptFiles,
} from '../deploy/upgrade-personal-links.mjs';

function makePersonalGraphFixture() {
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
      if (!row) throw Object.assign(new Error(`Missing ${key(ref)}`), { status: 404 });
      return row;
    },
    async create(ref, properties) {
      add(ref.type, ref.id, properties);
    },
    async edit(ref, revision, properties) {
      const row = await graph.read(ref);
      assert.equal(row.revision, revision, `Revision mismatch on ${key(ref)}: expected ${revision}, got ${row.revision}`);
      Object.assign(row.properties, properties);
      row.revision += 1;
    },
    async link(edge) {
      if (!links.some(l => l.type === edge.type && key(l.from) === key(edge.from) && key(l.to) === key(edge.to))) {
        links.push(edge);
      }
    },
    async unlink(edge) {
      const idx = links.findIndex(l => l.type === edge.type && key(l.from) === key(edge.from) && key(l.to) === key(edge.to));
      if (idx >= 0) links.splice(idx, 1);
    },
    async readLinks(ref, name) {
      const linkDef = ontology.linkTypes.find(l =>
        [l.from, l.to].some(side => side.type === ref.type && side.name === name));
      assert.ok(linkDef, `Unknown link ${ref.type}.${name}`);
      const [a, b] = linkDef.from.type === ref.type && linkDef.from.name === name ? ['from', 'to'] : ['to', 'from'];
      return links
        .filter(l => l.type === linkDef.apiName && key(l[a]) === key(ref))
        .map(l => ({ target: rows.get(key(l[b])), properties: l.properties }));
    },
    async follow(ref, name) {
      return (await graph.readLinks(ref, name)).map(l => l.target);
    },
  };
  const run = (name, input, now) => handlers.get(name)(input, {
    objects: graph,
    now,
    scenarioEvaluation: Boolean(now),
    edit: async (_subject, fn) => fn(graph),
  });
  return { add, run, graph, rows, links };
}

test('P0 #1: Personal sync receipt never reports ok when WeChat coverage is partial or unknown shards exist', () => {
  const partialReceipt = buildPersonalWechatSyncReceipt({
    status: 'partial',
    stale: true,
    checkedChats: 20,
    staleChatCount: 5,
    unknownShards: ['message/message_1.db'],
  });
  assert.deepEqual(buildPersonalSyncReceiptStatus(partialReceipt), {
    status: 'partial_coverage',
    coverageStatus: 'partial',
  });

  const staleOnlyReceipt = buildPersonalWechatSyncReceipt({
    status: 'ok',
    stale: true,
    checkedChats: 10,
    staleChatCount: 2,
    unknownShards: [],
  });
  assert.deepEqual(buildPersonalSyncReceiptStatus(staleOnlyReceipt), {
    status: 'partial_coverage',
    coverageStatus: 'partial',
  });

  const completeReceipt = buildPersonalWechatSyncReceipt({
    status: 'ok',
    stale: false,
    checkedChats: 15,
    staleChatCount: 0,
    unknownShards: [],
  });
  assert.deepEqual(buildPersonalSyncReceiptStatus(completeReceipt), {
    status: 'ok',
    coverageStatus: 'complete',
  });
});

test('P0 #2: Relative dates anchor strictly to sourceOccurredAt, and ScheduleEvent replay updates active or refuses terminal resurrection', async () => {
  const originalMsgTime = '2026-12-21T00:19:15+08:00';
  const msgText = '帮我生成一下新的行程 明天早上 10 点会有租车的公司来送车子给我';
  const anchored = resolveRelativeDateAnchor(msgText, originalMsgTime);
  assert.equal(anchored.date, '2026-12-22');
  assert.equal(anchored.startAt, '2026-12-22T10:00:00+08:00');
  assert.equal(anchored.matchedCue, '明天');
  // Replaying with the same sourceOccurredAt produces the exact same dedupe key regardless of wall clock
  const keyA = buildStableEventDedupeKey({
    sourceMessageId: 'om_x100b7db44ed5a8a4dea6acc5bce149e',
    title: '租车公司上门送车',
    startAt: '2026-12-22T10:00:00+08:00',
  });
  const keyB = buildStableEventDedupeKey({
    sourceMessageId: 'om_x100b7db44ed5a8a4dea6acc5bce149e',
    title: '租车公司上门送车',
    startAt: '2026-12-23T10:00:00+08:00',
  });
  assert.equal(keyA, keyB);

  const { run, graph } = makePersonalGraphFixture();
  const baseInput = {
    dedupeKey: 'car-rental-delivery-1221',
    title: '租车公司上门送车',
    eventKind: 'personal_appointment',
    status: 'confirmed',
    timeStatus: 'confirmed',
    window: {
      startAt: '2026-12-22T10:00:00+08:00',
      endAt: '2026-12-22T11:00:00+08:00',
      timezone: 'Asia/Shanghai',
      precision: 'exact',
    },
    sourceMessageId: 'om_x100b7db44ed5a8a4dea6acc5bce149e',
    sourceOccurredAt: originalMsgTime,
  };

  // First creation
  const createdRef = await run('ScheduleEventImpl', baseInput);
  assert.equal((await graph.queryAll({ type: 'Event' })).length, 1);

  // Replay twice with different dedupeKey & drifted date (simulating 12/22 replay into 12/23)
  // while active -> updates SAME Event ID in place, never creates a duplicate!
  const replayedActiveRef = await run('ScheduleEventImpl', {
    ...baseInput,
    dedupeKey: 'car-rental-delivery-1223-drifted',
    notes: '补充送车地点',
  });
  assert.equal(replayedActiveRef.id, createdRef.id);
  assert.equal((await graph.queryAll({ type: 'Event' })).length, 1);
  assert.equal((await graph.read(createdRef)).properties.notes, '补充送车地点');

  // Complete the delivery event
  const activeRow = await graph.read(createdRef);
  await run('CompleteEventImpl', { event: createdRef, expectedRevision: activeRow.revision });
  assert.equal((await graph.read(createdRef)).properties.status, 'completed');

  // Replay AGAIN after completion (with shifted window 12/23 10:00!) -> MUST NOT recreate or resurrect!
  const replayedTerminalRef = await run('ScheduleEventImpl', {
    ...baseInput,
    dedupeKey: 'fcal-29cd89ef-bogus-1223',
    window: {
      startAt: '2026-12-23T10:00:00+08:00',
      endAt: '2026-12-23T11:00:00+08:00',
      timezone: 'Asia/Shanghai',
      precision: 'exact',
    },
  });
  assert.equal(replayedTerminalRef.id, createdRef.id);
  assert.equal((await graph.queryAll({ type: 'Event' })).length, 1, 'Must NOT create a duplicate Event on replay of terminal sourceMessageId');
  const afterTerminalReplay = await graph.read(createdRef);
  assert.equal(afterTerminalReplay.properties.status, 'completed', 'Must NOT resurrect a completed Event');
  assert.equal(afterTerminalReplay.properties.window.startAt, '2026-12-22T10:00:00+08:00', 'Must NOT mutate terminal Event window');
});

test('P0 #2: Feishu calendar readback skips embedded source_message_id / ontology_event_id duplicates and tags flights', async () => {
  const meta = extractEmbeddedEventMetadata('租车送车\nontology_event_id: evt-car-1\nsource_message_id: om_x100b7db');
  assert.equal(meta.ontologyEventId, 'evt-car-1');
  assert.equal(meta.sourceMessageId, 'om_x100b7db');
  assert.equal(extractFlightNumberFromText('Serena 回香港 · CX377 浦东 T2 → 香港'), 'CX377');

  const applied = [];
  const fakeClient = {
    async evaluateFunction(name, input) {
      assert.equal(name, 'ListEvents');
      assert.equal(input.includeCancelled, true);
      return {
        items: [
          {
            id: 'evt-car-completed',
            title: '租车公司上门送车',
            status: 'completed',
            sourceMessageId: 'om_x100b7db',
            externalCalendarEventId: 'fcal-orig-1221',
            window: { startAt: '2026-12-21T02:00:00.000Z', endAt: '2026-12-21T03:00:00.000Z' },
          },
        ],
      };
    },
    async applyAction(name, requestId, input) {
      applied.push({ name, requestId, input });
      return { result: { type: 'Event', id: 'evt-new' } };
    },
  };

  const result = await reconcileFeishuCalendarReadback({
    client: fakeClient,
    selfRef: { type: 'Person', id: 'person-self' },
    feishuCalendarEvents: [
      {
        eventId: 'fcal-bogus-1223',
        calendarId: 'cal-personal',
        summary: '租车公司上门送车',
        description: 'source_message_id: om_x100b7db',
        status: 'confirmed',
        startAt: '2026-12-23T02:00:00.000Z',
        endAt: '2026-12-23T03:00:00.000Z',
      },
      {
        eventId: 'fcal-flight-cx369',
        calendarId: 'cal-personal',
        summary: 'Serena 回香港 · CX369 浦东 → 香港',
        description: '航班改签',
        status: 'confirmed',
        startAt: '2026-12-22T10:15:00.000Z',
        endAt: '2026-12-22T12:55:00.000Z',
      },
    ],
  });

  assert.equal(applied.length, 1, 'Completed source_message_id event must be skipped');
  assert.equal(applied[0].name, 'ScheduleEvent');
  assert.equal(applied[0].input.eventKind, 'personal_travel');
  assert.equal(applied[0].input.flightNumber, 'CX369');
  assert.equal(applied[0].input.carrierCode, 'CX');
  assert.equal(result.ownedSkipped >= 1, true);
});

test('P0 #3: CompleteEventIfPast blocks time-only auto-completion on flights (even personal_appointment) and VerifyFlightArrival requires matching arrival ATA', async () => {
  const { add, run, graph } = makePersonalGraphFixture();

  // Overdue flight mislabeled as personal_appointment (exact production Serena CX377 shape)
  const flightRef = add('Event', 'evt-fcal-83d4462a4404446953', {
    title: 'Serena 回香港 · CX377 浦东 T2 → 香港（14:45 起飞）',
    eventKind: 'personal_appointment',
    status: 'confirmed',
    timeStatus: 'confirmed',
    window: {
      startAt: '2026-12-22T06:45:00.000Z',
      endAt: '2026-12-22T09:30:00.000Z',
      timezone: 'Asia/Shanghai',
      precision: 'exact',
    },
    calendarSyncState: 'synced',
    externalCalendarEventId: '0b18a5f4-5231-4e23-a16e-30043500b7d9_0',
  });

  // Overdue ordinary non-flight appointment
  const carRef = add('Event', 'evt-car-normal', {
    title: '租车公司上门送车',
    eventKind: 'personal_appointment',
    status: 'confirmed',
    timeStatus: 'confirmed',
    window: {
      startAt: '2026-12-21T02:00:00.000Z',
      endAt: '2026-12-21T03:00:00.000Z',
      timezone: 'Asia/Shanghai',
      precision: 'exact',
    },
  });

  // 1. CompleteEventIfPast refuses to auto-complete overdue flight -> stays confirmed + pending_verification
  await run('CompleteEventIfPastImpl', {
    event: flightRef,
    expectedRevision: 1,
    graceMinutes: 15,
    referenceTime: '2026-12-22T12:00:00.000Z',
  }, '2026-12-22T12:00:00.000Z');
  const afterPastFlight = await graph.read(flightRef);
  assert.equal(afterPastFlight.properties.status, 'confirmed', 'Flight without arrival evidence MUST NOT auto-complete');
  assert.equal(afterPastFlight.properties.arrivalVerificationState, 'pending_verification');
  assert.equal(afterPastFlight.properties.flightNumber, 'CX377');
  assert.equal(afterPastFlight.properties.carrierCode, 'CX');

  // 2. Non-flight event still auto-completes normally
  await run('CompleteEventIfPastImpl', {
    event: carRef,
    expectedRevision: 1,
    graceMinutes: 15,
    referenceTime: '2026-12-22T12:00:00.000Z',
  }, '2026-12-22T12:00:00.000Z');
  assert.equal((await graph.read(carRef)).properties.status, 'completed');

  // 3. VerifyFlightArrival with MISMATCHED flight number (CX369 against CX377 event) -> stays confirmed + flight_disrupted
  await run('VerifyFlightArrivalImpl', {
    event: flightRef,
    expectedRevision: afterPastFlight.revision,
    flightNumber: 'CX369',
    departureDate: '2026-12-22',
    provider: 'variflight',
    flightStatus: 'arrived',
    actualArrivalAt: '2026-12-22T20:50:00+08:00',
    evidenceSummary: '实际改签 CX369 并抵达香港',
  });
  const afterMismatch = await graph.read(flightRef);
  assert.equal(afterMismatch.properties.status, 'confirmed', 'Mismatched carrier flight MUST NOT silently auto-complete');
  assert.equal(afterMismatch.properties.arrivalVerificationState, 'flight_disrupted');

  // 4. VerifyFlightArrival with matching flight delayed -> stays confirmed + flight_disrupted
  const cx369Ref = add('Event', 'evt-cx369-live', {
    title: 'Serena 回香港 · CX369 浦东 T2 → 香港',
    eventKind: 'personal_travel',
    flightNumber: 'CX369',
    carrierCode: 'CX',
    status: 'confirmed',
    timeStatus: 'confirmed',
    externalCalendarEventId: 'fcal-cx369-1',
    calendarSyncState: 'synced',
    window: {
      startAt: '2026-12-22T10:15:00.000Z',
      endAt: '2026-12-22T12:55:00.000Z',
      timezone: 'Asia/Shanghai',
      precision: 'exact',
    },
  });
  await run('VerifyFlightArrivalImpl', {
    event: cx369Ref,
    expectedRevision: 1,
    flightNumber: 'CX369',
    departureDate: '2026-12-22',
    provider: 'variflight',
    flightStatus: 'delayed',
    estimatedArrivalAt: '2026-12-22T21:10:00+08:00',
  });
  const afterDelay = await graph.read(cx369Ref);
  assert.equal(afterDelay.properties.status, 'confirmed');
  assert.equal(afterDelay.properties.arrivalVerificationState, 'flight_disrupted');

  // 5. VerifyFlightArrival with matching CX369 + arrived + ATA -> auto-completes + marks Feishu sync pending!
  await run('VerifyFlightArrivalImpl', {
    event: cx369Ref,
    expectedRevision: afterDelay.revision,
    flightNumber: 'CX369',
    departureDate: '2026-12-22',
    provider: 'variflight',
    flightStatus: 'arrived',
    origin: 'PVG',
    destination: 'HKG',
    actualArrivalAt: '2026-12-22T20:50:00+08:00',
    evidenceSummary: 'VariFlight 确认 CX369 于 20:50 抵达 HKG',
  });
  const afterArrived = await graph.read(cx369Ref);
  assert.equal(afterArrived.properties.status, 'completed');
  assert.equal(afterArrived.properties.arrivalVerificationState, 'verified_arrived');
  assert.equal(afterArrived.properties.actualArrivalAt, '2026-12-22T20:50:00+08:00');
  assert.equal(afterArrived.properties.calendarSyncState, 'pending');
  const linkedEvs = await graph.follow(cx369Ref, 'evidence');
  assert.ok(linkedEvs.length >= 1, 'Verified flight arrival must link Evidence');
});

test('P0 #3: VariFlight MCP Streamable HTTP client parses Python-literal responses and drives VerifyFlightArrival end-to-end', async t => {
  assert.equal(normalizeFlightNumber(' cx 369 '), 'CX369');

  // Parse VariFlight Python-dict literal returned inside MCP text content
  const sampleText = "Flight details: {'code': 200, 'data': [{'FlightNo': 'CX369', 'FlightCompany': 'Cathay Pacific', 'FlightDepcode': 'PVG', 'FlightArrcode': 'HKG', 'FlightDepAirport': '上海浦东', 'FlightArrAirport': '香港国际', 'FlightDeptimePlanDate': '2026-12-22 18:15:00', 'FlightArrtimePlanDate': '2026-12-22 20:55:00', 'FlightDeptimeDate': '2026-12-22 18:20:00', 'FlightArrtimeDate': '2026-12-22 20:50:00', 'FlightState': 'Arrived', 'FlightStateNum': 2, 'org_timezone': 28800, 'dst_timezone': 28800, 'FlightHTerminal': 'T2', 'FlightTerminal': 'T1', 'Cancelled': False, 'Note': None}]}";
  const parsed = parseVariFlightResultText(sampleText);
  const details = normalizeVariFlightDetails(parsed, { flightNumber: 'CX369', departureDate: '2026-12-22' });
  assert.equal(details.flights.length, 1);
  assert.equal(details.flights[0].flightNumber, 'CX369');
  assert.equal(details.flights[0].origin, 'PVG');
  assert.equal(details.flights[0].destination, 'HKG');
  assert.equal(details.flights[0].status, 'arrived');
  assert.equal(details.flights[0].actualArrival, '2026-12-22T20:50:00+08:00');

  // Key file resolution (0600 file or env var)
  const dir = mkdtempSync(join(tmpdir(), 'variflight-key-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keyFile = join(dir, 'variflight.key');
  writeFileSync(keyFile, 'vf_test_key_12345678\n', { mode: 0o600 });
  assert.equal(resolveVariFlightApiKey({ keyFile, env: {} }), 'vf_test_key_12345678');
  assert.equal(resolveVariFlightApiKey({ keyFile, env: { VARIFLIGHT_API_KEY: 'vf_env_override_0001' } }), 'vf_env_override_0001');

  // Mock Streamable HTTP VariFlight MCP endpoint
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const rpc = JSON.parse(body || '{}');
      requests.push({ headers: req.headers, method: rpc.method, params: rpc.params });
      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-vf-1' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }));
        return;
      }
      if (rpc.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (rpc.method === 'tools/call') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: sampleText }] },
        })}\n\n`);
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${server.address().port}/mcp`;

  const liveLookup = await fetchVariFlightStatus(
    { flightNumber: 'CX369', departureDate: '2026-12-22' },
    { endpoint, apiKey: 'vf_test_key_12345678' },
  );
  assert.equal(liveLookup.flights[0].status, 'arrived');
  assert.equal(liveLookup.flights[0].actualArrival, '2026-12-22T20:50:00+08:00');
  assert.equal(requests.find(r => r.method === 'tools/call').headers['x-api-key'], 'vf_test_key_12345678');

  // Drive verifyPersonalFlightArrivals end-to-end
  const dueEvents = [
    {
      id: 'evt-cx369-due',
      revision: 3,
      title: 'Serena 回香港 · CX369',
      eventKind: 'personal_travel',
      flightNumber: 'CX369',
      status: 'confirmed',
      window: { startAt: '2026-12-22T18:15:00+08:00', endAt: '2026-12-22T20:55:00+08:00' },
    },
  ];
  assert.equal(selectFlightsDueForVerification(dueEvents, { nowMs: Date.parse('2026-12-22T21:15:00+08:00') }).length, 1);

  const appliedActions = [];
  const fakePersonalClient = {
    async evaluateFunction(name) {
      assert.equal(name, 'ListEvents');
      return { items: dueEvents };
    },
    async applyAction(name, requestId, input) {
      appliedActions.push({ name, requestId, input });
      return { result: { type: 'Event', id: input.event.id } };
    },
  };
  const summary = await verifyPersonalFlightArrivals({
    client: fakePersonalClient,
    apply: true,
    nowMs: Date.parse('2026-12-22T21:15:00+08:00'),
    fetchFlightStatus: lookup => fetchVariFlightStatus(lookup, { endpoint, apiKey: 'vf_test_key_12345678' }),
  });
  assert.equal(summary.status, 'ok');
  assert.equal(summary.verifiedCompletedCount, 1);
  assert.equal(appliedActions.length, 1);
  assert.equal(appliedActions[0].name, 'VerifyFlightArrival');
  assert.equal(appliedActions[0].input.flightNumber, 'CX369');
  assert.equal(appliedActions[0].input.flightStatus, 'arrived');
  assert.equal(appliedActions[0].input.actualArrivalAt, '2026-12-22T20:50:00+08:00');

  // Also verify compatibility with run-life-automation.mjs createClient ({ fn, action }) interface
  const autoApplied = [];
  const automationStyleClient = {
    async fn(name) {
      assert.equal(name, 'ListEvents');
      return { items: dueEvents };
    },
    async action(name, requestId, input) {
      autoApplied.push({ name, requestId, input });
      return { result: { type: 'Event', id: input.event.id } };
    },
  };
  const autoSummary = await verifyPersonalFlightArrivals({
    client: automationStyleClient,
    apply: true,
    nowMs: Date.parse('2026-12-22T21:15:00+08:00'),
    fetchFlightStatus: lookup => fetchVariFlightStatus(lookup, { endpoint, apiKey: 'vf_test_key_12345678' }),
  });
  assert.equal(autoSummary.status, 'ok');
  assert.equal(autoSummary.verifiedCompletedCount, 1);
  assert.equal(autoApplied.length, 1);
});

test('P0 #4: CorrectEventFlight rebinds terminal completed CX377 -> CX369 preserving Event ID, original Evidence, revision, and Feishu outbound writeback', async () => {
  const { add, run, graph, links } = makePersonalGraphFixture();
  const origEvidence = add('Evidence', 'ev-orig-cx377', {
    sourceSystem: 'wechat',
    excerpt: 'Serena 预订 CX377 浦东飞香港',
    status: 'active',
  });
  const eventRef = add('Event', 'evt-fcal-83d4462a4404446953', {
    title: 'Serena 回香港 · CX377 浦东 T2 → 香港（14:45 起飞）',
    eventKind: 'personal_appointment',
    status: 'completed',
    timeStatus: 'confirmed',
    flightNumber: 'CX377',
    carrierCode: 'CX',
    rescheduleCount: 0,
    calendarProvider: 'feishu_primary',
    externalCalendarEventId: '0b18a5f4-5231-4e23-a16e-30043500b7d9_0',
    calendarSyncState: 'synced',
    window: {
      startAt: '2026-12-22T06:45:00.000Z',
      endAt: '2026-12-22T09:30:00.000Z',
      timezone: 'Asia/Shanghai',
      precision: 'exact',
    },
    notes: '原始行程备注',
  });
  await graph.link({ type: 'EventSupportedByEvidence', from: eventRef, to: origEvidence });

  // 1. Auditably correct completed CX377 -> CX369 with verified OAG arrival 20:50
  const correctedRef = await run('CorrectEventFlightImpl', {
    event: eventRef,
    expectedRevision: 1,
    newFlightNumber: 'CX369',
    reason: 'Serena 实际改签 CX369，OAG 显示 12/22 20:50 抵达香港',
    title: 'Serena 回香港 · CX369 浦东 T2 → 香港（实际 20:50 抵达）',
    window: {
      startAt: '2026-12-22T18:15:00+08:00',
      endAt: '2026-12-22T20:50:00+08:00',
      timezone: 'Asia/Shanghai',
      precision: 'exact',
    },
    departureAirport: 'PVG',
    arrivalAirport: 'HKG',
    arrivalVerified: true,
    actualArrivalAt: '2026-12-22T20:50:00+08:00',
    provider: 'oag',
    evidenceSummary: 'OAG 实测 CX369 于 2026-12-22 20:50+08:00 抵达 HKG',
  });

  // Exact same Event ID, zero extra Events created
  assert.equal(correctedRef.id, 'evt-fcal-83d4462a4404446953');
  assert.equal((await graph.queryAll({ type: 'Event' })).length, 1);

  const updated = await graph.read(eventRef);
  assert.equal(updated.revision, 2);
  assert.equal(updated.properties.status, 'completed');
  assert.equal(updated.properties.eventKind, 'personal_travel');
  assert.equal(updated.properties.flightNumber, 'CX369');
  assert.equal(updated.properties.carrierCode, 'CX');
  assert.equal(updated.properties.departureAirport, 'PVG');
  assert.equal(updated.properties.arrivalAirport, 'HKG');
  assert.equal(updated.properties.arrivalVerificationState, 'verified_arrived');
  assert.equal(updated.properties.actualArrivalAt, '2026-12-22T20:50:00+08:00');
  assert.equal(updated.properties.rescheduleCount, 1);
  assert.equal(updated.properties.externalCalendarEventId, '0b18a5f4-5231-4e23-a16e-30043500b7d9_0');
  assert.equal(updated.properties.calendarSyncState, 'pending');
  assert.match(updated.properties.notes, /原始行程备注/);
  assert.match(updated.properties.notes, /CX377 -> CX369/);

  // Original CX377 evidence MUST remain linked alongside the new correction evidence
  const evLinks = links.filter(l => l.type === 'EventSupportedByEvidence' && l.from.id === eventRef.id);
  assert.ok(evLinks.some(l => l.to.id === 'ev-orig-cx377'), 'Original Evidence link must be preserved');
  assert.ok(evLinks.length >= 2, 'New correction audit Evidence must be linked');

  // 2. Outbound Feishu calendar sync MUST emit calendar_update for this completed Event (pending writeback!)
  // AND RequestSelfSyncImpl MUST accept this completed Event calendar_update without PersonalSourceDrift!
  const plan = planPersonalCalendarOutboundSync({
    events: [updated],
    personalCalendarId: 'cal-personal',
  });
  assert.equal(plan.updates.length, 1);
  assert.equal(plan.updates[0].req.input.operation, 'calendar_update');
  assert.equal(plan.updates[0].eventId, 'evt-fcal-83d4462a4404446953');
  assert.equal(plan.updates[0].externalCalendarEventId, '0b18a5f4-5231-4e23-a16e-30043500b7d9_0');

  const deferredEffects = [];
  const syncRecRef = await register().handlers.get('RequestSelfSyncImpl')(plan.updates[0].req.input, {
    objects: graph,
    now: '2026-12-23T04:40:00.000Z',
    edit: async (_subject, fn) => fn(graph),
    deferEffect: eff => deferredEffects.push(eff),
  });
  assert.equal(syncRecRef.type, 'ExternalSyncRecord');
  assert.equal(deferredEffects.length, 1);
  assert.equal(deferredEffects[0].handler, 'FeishuConnectorEffectV2');

  // 3. Also test correcting a prematurely completed flight WITHOUT arrival verification -> reopens to confirmed
  await run('CorrectEventFlightImpl', {
    event: eventRef,
    expectedRevision: updated.revision,
    newFlightNumber: 'CX365',
    reason: '尚未抵达，撤销误结案并改绑待起飞航班',
    arrivalVerified: false,
  });
  const reopened = await graph.read(eventRef);
  assert.equal(reopened.properties.status, 'confirmed');
  assert.equal(reopened.properties.arrivalVerificationState, 'rebound_pending_verification');
  assert.equal(reopened.properties.flightNumber, 'CX365');
});

test('PersonalLife 1.8.1/1.8.2 Machinery and Apollo upgrade contract cover VerifyFlightArrival and observational CorrectEventFlight', () => {
  assert(eventMachinery.transitions.some(t => t.from === 'confirmed' && t.to === 'completed' && t.action === 'VerifyFlightArrival'));
  const correctTransitions = eventMachinery.transitions.filter(t => t.action === 'CorrectEventFlight');
  assert.equal(correctTransitions.length, 6);
  // ALL CorrectEventFlight transitions MUST be observational (no execution binding), otherwise Foundry's
  // machinery-execution.js blocks terminal completed -> completed/confirmed flight rebinds with 409 CONFLICT!
  assert(correctTransitions.every(t => !t.execution), 'CorrectEventFlight transitions must all be observational');
  assert(correctTransitions.some(t => t.from === 'completed' && t.to === 'completed'));
  assert(correctTransitions.some(t => t.from === 'completed' && t.to === 'confirmed'));
  assert(evidenceMachinery.transitions.some(t => t.from === null && t.to === 'active' && t.action === 'VerifyFlightArrival'));
  assert(evidenceMachinery.transitions.some(t => t.from === null && t.to === 'active' && t.action === 'CorrectEventFlight'));

  const upgrade182 = supportedUpgrade('1.8.1', '1.8.2');
  assert.equal(upgrade182.scoped, true);
  assert.equal(upgrade182.patch, false);
  assert.deepEqual(grantDeltaForUpgrade(upgrade182), []);
  const upgrade = supportedUpgrade('1.8.0', '1.8.1');
  assert.equal(upgrade.scoped, true);
  assert.equal(upgrade.patch, false);
  const scripts = scriptFiles(upgrade).map(s => s.name);
  for (const required of ['event-source-identity.mjs', 'variflight-client.mjs', 'verify-flight-arrivals.mjs']) {
    assert.ok(scripts.includes(required), `1.8.1 scriptFiles missing ${required}`);
  }
  const delta = grantDeltaForUpgrade(upgrade);
  assert.deepEqual(
    delta.map(g => `${g.permission}:${g.resource}`),
    [
      'apply_action:PersonalLife/action/VerifyFlightArrival',
      'execute_function:PersonalLife/function/VerifyFlightArrivalImpl',
      'apply_action:PersonalLife/action/CorrectEventFlight',
      'execute_function:PersonalLife/function/CorrectEventFlightImpl',
    ],
  );
  assert.deepEqual(grantSubjectsForUpgrade(upgrade), ['sonic-personal']);
  const prior = [{ resource: 'PersonalLife', permission: 'manage_definition' }];
  const upgraded = amendedGrants(prior, [], delta);
  assert.equal(upgraded.length, 5);
  assert.deepEqual(amendedGrants(upgraded, delta, delta), prior);

  const workflows = ['AutoCompletePastConfirmedEventWorkflow', 'ReportRetractedEvidenceImpactWorkflow', 'ExecuteApprovedExternalSyncWorkflow']
    .map((name, i) => ({ workflowId: String(i), name, ontology: 'PersonalLife', publishedRevision: 1, publishedRelease: 'old', generation: '10' }));
  const heads = workflows.map(w => ({ name: w.name, id: w.workflowId, same_body: true, revision: 1, published_revision: 1, published_release: 'old', publication_generation: '10' }));
  const current = {
    baselineDigest: 'cur',
    solutions: [{ ontology: 'PersonalLife', version: '1.8.0', ontologyRelease: 'old' }],
    workflows,
    schedules: [],
  };
  const target = makeTarget(
    current,
    { version: '1.8.1', ontologyRelease: '1234567890abcdef' },
    heads,
    'sync-h', 'win-h', null, 'rev-h',
    {
      eventClock: 'clk-h',
      lifeAutomation: 'auto-h',
      verifyBilling: 'bill-h',
      eventSourceIdentity: 'id-h',
      variflightClient: 'vf-h',
      verifyFlightArrivals: 'arr-h',
    },
  );
  assert.match(target.notes, /Event source identity SHA256 id-h.*VariFlight client SHA256 vf-h.*Flight arrival verifier SHA256 arr-h/);
});
