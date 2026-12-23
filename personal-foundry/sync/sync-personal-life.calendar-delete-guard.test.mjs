import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ontology } from '../ontology.mjs';
import * as personalImpl from '../implementation.mjs';
import {
  buildOwnedFeishuCalendarEventIndex,
  createPersonalOntologyClient,
  parseCliArgs,
  planPersonalCalendarOutboundSync,
  reconcilePersonalEventsToFeishuCalendar,
  shouldSkipFeishuCalendarDelete,
} from './sync-personal-life.mjs';

const NOW_ISO = '2026-12-13T12:00:00+08:00';
const NOW_DATE = new Date(NOW_ISO);
const FUTURE_START = '2026-12-15T10:00:00+08:00';
const FUTURE_END = '2026-12-15T11:30:00+08:00';
const PAST_START = '2026-12-10T09:00:00+08:00';
const PAST_END = '2026-12-10T10:00:00+08:00';
const SYNTHETIC_PERSONAL_CAL_ID = 'cal-personal-synthetic-001';

function makeEvent({
  id,
  title = `Synthetic Event ${id}`,
  status = 'confirmed',
  timeStatus = 'confirmed',
  calendarSyncState = 'synced',
  calendarProvider = 'feishu_primary',
  externalCalendarEventId = null,
  startAt = FUTURE_START,
  endAt = FUTURE_END,
  revision = 1,
  sourceChannel = 'wechat',
  accessScope = 'PRIVATE',
  externalSyncs = [],
} = {}) {
  return {
    id,
    ref: { type: 'Event', id },
    revision,
    dedupeKey: id.replace(/^evt-/, ''),
    title,
    status,
    timeStatus,
    calendarSyncState,
    calendarProvider,
    externalCalendarEventId,
    window: { startAt, endAt, timezone: 'Asia/Shanghai' },
    startAt,
    endAt,
    sourceChannel,
    accessScope,
    externalSyncs,
  };
}

function assertMatchesMarkEventExternalSyncedSchema(input) {
  const actionDef = ontology.actionTypes.find(a => a.apiName === 'MarkEventExternalSynced');
  assert.ok(actionDef, 'MarkEventExternalSynced action must exist in PersonalLife ontology');
  const allowedKeys = new Set(Object.keys(actionDef.parameters.properties));
  const requiredKeys = new Set(actionDef.parameters.required ?? []);
  for (const key of Object.keys(input)) {
    assert.ok(
      allowedKeys.has(key),
      `MarkEventExternalSynced payload contains unsupported property "${key}"`,
    );
  }
  for (const reqKey of requiredKeys) {
    assert.notEqual(
      input[reqKey],
      undefined,
      `MarkEventExternalSynced payload missing required property "${reqKey}"`,
    );
  }
  const syncStates = actionDef.parameters.properties.calendarSyncState?.enum ?? [];
  assert.ok(
    syncStates.includes(input.calendarSyncState),
    `Invalid calendarSyncState "${input.calendarSyncState}"`,
  );
  const providers = actionDef.parameters.properties.calendarProvider?.enum ?? [];
  if (input.calendarProvider !== undefined) {
    assert.ok(
      providers.includes(input.calendarProvider),
      `Invalid calendarProvider "${input.calendarProvider}"`,
    );
  }
}

test('shouldSkipFeishuCalendarDelete blocks deletion for any non-cancelled other owner and normalizes whitespace', () => {
  const confirmedOwner = makeEvent({
    id: 'evt-confirmed-main',
    status: 'confirmed',
    externalCalendarEventId: 'fcal-shared-001',
  });
  const proposedOwner = makeEvent({
    id: 'evt-proposed-main',
    status: 'proposed',
    timeStatus: 'tentative',
    externalCalendarEventId: '  fcal-shared-002  ',
  });
  const completedOwner = makeEvent({
    id: 'evt-completed-main',
    status: 'completed',
    externalCalendarEventId: 'fcal-shared-003',
  });
  const rescheduledOwner = makeEvent({
    id: 'evt-rescheduled-main',
    status: 'rescheduled',
    externalCalendarEventId: 'fcal-shared-004',
  });
  const multiOwnerSecond = makeEvent({
    id: 'evt-confirmed-secondary',
    status: 'confirmed',
    externalCalendarEventId: 'fcal-shared-001',
  });
  const receiptOwner = makeEvent({
    id: 'evt-receipt-owner',
    status: 'confirmed',
    externalCalendarEventId: null,
    externalSyncs: [
      {
        id: 'psync-calnew-005',
        connector: 'feishu_calendar',
        operation: 'calendar_create',
        status: 'dispatched',
        externalResourceId: '  fcal-shared-receipt-005\t',
      },
    ],
  });
  const cancelledPeerA = makeEvent({
    id: 'evt-dual-cancel-a',
    status: 'cancelled',
    calendarSyncState: 'pending',
    externalCalendarEventId: 'fcal-dual-cancelled-007',
  });
  const cancelledPeerB = makeEvent({
    id: 'evt-dual-cancel-b',
    status: 'cancelled',
    calendarSyncState: 'pending',
    externalCalendarEventId: 'fcal-dual-cancelled-007',
  });

  const allEvents = [
    confirmedOwner,
    proposedOwner,
    completedOwner,
    rescheduledOwner,
    multiOwnerSecond,
    receiptOwner,
    cancelledPeerA,
    cancelledPeerB,
  ];
  const index = buildOwnedFeishuCalendarEventIndex(allEvents);

  // 1. Shared with confirmed (+ second confirmed multi-owner) -> skip
  const checkConfirmed = shouldSkipFeishuCalendarDelete(
    makeEvent({
      id: 'evt-dup-draft',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-shared-001',
    }),
    index,
  );
  assert.deepEqual(checkConfirmed, {
    skip: true,
    reason: 'shared_external_calendar_event_owned_by_active_event',
    ownerEventIds: ['evt-confirmed-main', 'evt-confirmed-secondary'],
  });

  // 2. Shared with proposed owner + whitespace padding on both sides -> skip
  const checkProposedWs = shouldSkipFeishuCalendarDelete(
    makeEvent({
      id: 'evt-dup-proposed',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: '\t fcal-shared-002 \n',
    }),
    index,
  );
  assert.deepEqual(checkProposedWs, {
    skip: true,
    reason: 'shared_external_calendar_event_owned_by_active_event',
    ownerEventIds: ['evt-proposed-main'],
  });

  // 3. Shared with completed owner -> skip
  const checkCompleted = shouldSkipFeishuCalendarDelete(
    makeEvent({
      id: 'evt-dup-completed',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-shared-003',
    }),
    index,
  );
  assert.equal(checkCompleted.skip, true);
  assert.deepEqual(checkCompleted.ownerEventIds, ['evt-completed-main']);

  // 4. Shared with rescheduled owner -> skip
  const checkRescheduled = shouldSkipFeishuCalendarDelete(
    makeEvent({
      id: 'evt-dup-rescheduled',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-shared-004',
    }),
    index,
  );
  assert.equal(checkRescheduled.skip, true);
  assert.deepEqual(checkRescheduled.ownerEventIds, ['evt-rescheduled-main']);

  // 5. Shared via dispatched externalSyncs receipt (whitespace-padded) -> skip
  const checkReceipt = shouldSkipFeishuCalendarDelete(
    makeEvent({
      id: 'evt-dup-receipt',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-shared-receipt-005',
    }),
    index,
  );
  assert.equal(checkReceipt.skip, true);
  assert.deepEqual(checkReceipt.ownerEventIds, ['evt-receipt-owner']);

  // 6. Shared ONLY with another cancelled event (0 active owners) -> allow calendar_delete
  const checkDualCancelled = shouldSkipFeishuCalendarDelete(cancelledPeerA, index);
  assert.deepEqual(checkDualCancelled, {
    skip: false,
    reason: null,
    ownerEventIds: [],
  });

  // 7. Sole-owner cancelled event -> allow calendar_delete
  const checkSole = shouldSkipFeishuCalendarDelete(
    makeEvent({
      id: 'evt-sole-cancel',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-sole-006',
    }),
    index,
  );
  assert.deepEqual(checkSole, {
    skip: false,
    reason: null,
    ownerEventIds: [],
  });

  // 8. Self-exclusion: an event must never treat itself as another active owner
  const checkSelfOnly = shouldSkipFeishuCalendarDelete(proposedOwner, [proposedOwner]);
  assert.deepEqual(checkSelfOnly, {
    skip: false,
    reason: null,
    ownerEventIds: [],
  });

  // 9. Whitespace-only externalCalendarEventId -> never triggers skip or bogus match
  const checkBlank = shouldSkipFeishuCalendarDelete(
    makeEvent({
      id: 'evt-blank-ext',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: '   ',
    }),
    index,
  );
  assert.deepEqual(checkBlank, {
    skip: false,
    reason: null,
    ownerEventIds: [],
  });
});

test('planPersonalCalendarOutboundSync classifies shared skips, real deletes, past settles, and whitespace safely', () => {
  const events = [
    // Active confirmed owner
    makeEvent({
      id: 'evt-confirmed-main',
      title: 'Synthetic Confirmed Appointment',
      status: 'confirmed',
      calendarSyncState: 'synced',
      externalCalendarEventId: 'fcal-shared-001',
    }),
    // Cancelled future duplicate sharing fcal-shared-001 with confirmed owner
    makeEvent({
      id: 'evt-dup-draft',
      title: 'Synthetic Duplicate Draft',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: '  fcal-shared-001  ',
      revision: 3,
    }),
    // Active proposed owner
    makeEvent({
      id: 'evt-proposed-main',
      title: 'Synthetic Proposed Appointment',
      status: 'proposed',
      timeStatus: 'tentative',
      calendarSyncState: 'synced',
      externalCalendarEventId: 'fcal-shared-002',
    }),
    // Cancelled future duplicate sharing fcal-shared-002 with proposed owner
    makeEvent({
      id: 'evt-dup-proposed',
      title: 'Synthetic Proposed Duplicate Draft',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-shared-002 ',
      revision: 2,
    }),
    // Two cancelled future events sharing an ID with 0 active owners -> both issue calendar_delete
    makeEvent({
      id: 'evt-dual-cancel-a',
      title: 'Synthetic Dual Cancelled A',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-dual-cancelled-007',
      revision: 4,
    }),
    makeEvent({
      id: 'evt-dual-cancel-b',
      title: 'Synthetic Dual Cancelled B',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-dual-cancelled-007',
      revision: 5,
    }),
    // Sole-owner cancelled future event -> issues calendar_delete
    makeEvent({
      id: 'evt-sole-cancel',
      title: 'Synthetic Sole Cancelled Future Event',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: '  fcal-sole-006  ',
      revision: 2,
    }),
    // Past cancelled event -> preserves local-settle path without calendar_delete
    makeEvent({
      id: 'evt-past-cancel',
      title: 'Synthetic Past Cancelled Event',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-past-008',
      startAt: PAST_START,
      endAt: PAST_END,
      revision: 6,
    }),
    // Whitespace-only externalCalendarEventId -> ignored safely
    makeEvent({
      id: 'evt-blank-cancel',
      title: 'Synthetic Blank External ID',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: '   ',
      revision: 1,
    }),
  ];

  const plan = planPersonalCalendarOutboundSync({
    events,
    feishu: {
      calendarEvents: [
        { eventId: 'fcal-sole-006', calendarId: SYNTHETIC_PERSONAL_CAL_ID },
        { eventId: 'fcal-dual-cancelled-007', calendarId: 'primary' },
      ],
    },
    personalCalendarId: SYNTHETIC_PERSONAL_CAL_ID,
    nowDate: NOW_DATE,
  });

  // Shared active-owner duplicates NEVER enter plan.deletes
  assert.deepEqual(
    plan.sharedDeleteSkips.map(s => s.eventId),
    ['evt-dup-draft', 'evt-dup-proposed'],
  );
  assert.deepEqual(plan.sharedDeleteSkips[0].ownerEventIds, ['evt-confirmed-main']);
  assert.equal(plan.sharedDeleteSkips[0].externalCalendarEventId, 'fcal-shared-001');
  assert.match(plan.sharedDeleteSkips[0].note, /evt-confirmed-main/);
  assertMatchesMarkEventExternalSyncedSchema(plan.sharedDeleteSkips[0].input);
  assert.deepEqual(plan.sharedDeleteSkips[0].input, {
    event: { type: 'Event', id: 'evt-dup-draft' },
    expectedRevision: 3,
    calendarProvider: 'feishu_primary',
    externalCalendarEventId: 'fcal-shared-001',
    calendarSyncState: 'cancelled',
  });

  assert.deepEqual(plan.sharedDeleteSkips[1].ownerEventIds, ['evt-proposed-main']);
  assert.equal(plan.sharedDeleteSkips[1].externalCalendarEventId, 'fcal-shared-002');
  assertMatchesMarkEventExternalSyncedSchema(plan.sharedDeleteSkips[1].input);

  // Dual-cancelled (0 active owners) + sole-owner future cancelled -> issue calendar_delete with trimmed eventId
  assert.deepEqual(
    plan.deletes.map(d => d.eventId),
    ['evt-dual-cancel-a', 'evt-dual-cancel-b', 'evt-sole-cancel'],
  );
  const solePayload = JSON.parse(plan.deletes[2].req.input.payloadJson);
  assert.deepEqual(solePayload, {
    _personalPlan: {
      id: 'evt-sole-cancel', revision: 2, provider: 'feishu_primary',
      calendarId: SYNTHETIC_PERSONAL_CAL_ID, eventId: 'fcal-sole-006', startAt: FUTURE_START, endAt: FUTURE_END,
    },
    calendarId: SYNTHETIC_PERSONAL_CAL_ID,
    eventId: 'fcal-sole-006',
  });
  const dualPayload = JSON.parse(plan.deletes[0].req.input.payloadJson);
  assert.deepEqual(dualPayload, {
    _personalPlan: {
      id: 'evt-dual-cancel-a', revision: 4, provider: 'feishu_primary',
      calendarId: 'primary', eventId: 'fcal-dual-cancelled-007', startAt: FUTURE_START, endAt: FUTURE_END,
    },
    calendarId: 'primary',
    eventId: 'fcal-dual-cancelled-007',
  });

  // Past cancelled event -> settles locally via existing requestId pattern
  assert.deepEqual(
    plan.pastCancelSettles.map(p => p.eventId),
    ['evt-past-cancel'],
  );
  assert.equal(plan.pastCancelSettles[0].requestId, 'mark-cancel-evt-past-cancel-6');
  assertMatchesMarkEventExternalSyncedSchema(plan.pastCancelSettles[0].input);
});

test('planPersonalCalendarOutboundSync preserves confirmed calendar_update, calendar_create, and company boundary exclusion', () => {
  const events = [
    makeEvent({
      id: 'evt-confirmed-update',
      title: 'Synthetic Rescheduled Dinner',
      status: 'confirmed',
      timeStatus: 'confirmed',
      calendarSyncState: 'pending',
      externalCalendarEventId: '  fcal-upd-010  ',
      revision: 3,
    }),
    makeEvent({
      id: 'evt-confirmed-create',
      title: 'Synthetic New Appointment',
      status: 'confirmed',
      timeStatus: 'confirmed',
      calendarSyncState: 'pending',
      externalCalendarEventId: null,
      sourceChannel: 'wechat',
      revision: 1,
    }),
    makeEvent({
      id: 'evt-company-cancelled',
      title: 'SyntheticCorp 商务方案评审',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-company-011',
      revision: 2,
    }),
  ];

  const plan = planPersonalCalendarOutboundSync({
    events,
    feishu: { calendarEvents: [] },
    companyOrgNames: ['SyntheticCorp'],
    personalCalendarId: SYNTHETIC_PERSONAL_CAL_ID,
    nowDate: NOW_DATE,
  });

  assert.deepEqual(plan.updates.map(u => u.eventId), ['evt-confirmed-update']);
  assert.equal(JSON.parse(plan.updates[0].req.input.payloadJson).eventId, 'fcal-upd-010');
  assert.deepEqual(plan.creates.map(c => c.eventId), ['evt-confirmed-create']);
  assert.deepEqual(plan.deletes, []);
  assert.deepEqual(plan.sharedDeleteSkips, []);
  assert.deepEqual(plan.pastCancelSettles, []);
});

test('Real loopback HTTP E2E: dry-run makes zero mutations, apply guards shared calendar_delete, executes real MarkEventExternalSyncedImpl, and is idempotent', async () => {
  const reg = personalImpl.register();
  const markEventExternalSyncedImpl = reg.handlers.get('MarkEventExternalSyncedImpl');
  assert.equal(typeof markEventExternalSyncedImpl, 'function');

  // In-memory stateful ontology Event store backing our local loopback HTTP server
  const eventStore = new Map();
  const seedEvents = [
    makeEvent({
      id: 'evt-confirmed-main',
      title: 'Synthetic Main Confirmed Event',
      status: 'confirmed',
      calendarSyncState: 'synced',
      externalCalendarEventId: 'fcal-shared-001',
      revision: 2,
    }),
    makeEvent({
      id: 'evt-dup-draft',
      title: 'Synthetic Cancelled Duplicate Draft',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: '  fcal-shared-001 ',
      revision: 3,
    }),
    makeEvent({
      id: 'evt-proposed-main',
      title: 'Synthetic Active Proposed Event',
      status: 'proposed',
      timeStatus: 'tentative',
      calendarSyncState: 'synced',
      externalCalendarEventId: ' fcal-shared-002 ',
      revision: 1,
    }),
    makeEvent({
      id: 'evt-dup-proposed',
      title: 'Synthetic Cancelled Duplicate Against Proposed',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-shared-002',
      revision: 4,
    }),
    makeEvent({
      id: 'evt-dual-cancel-a',
      title: 'Synthetic Dual Cancelled Event A',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-dual-cancelled-007',
      revision: 2,
    }),
    makeEvent({
      id: 'evt-dual-cancel-b',
      title: 'Synthetic Dual Cancelled Event B',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-dual-cancelled-007',
      revision: 3,
    }),
    makeEvent({
      id: 'evt-sole-cancel',
      title: 'Synthetic Sole Owner Cancelled Event',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-sole-006',
      revision: 2,
    }),
    makeEvent({
      id: 'evt-past-cancel',
      title: 'Synthetic Past Cancelled Event',
      status: 'cancelled',
      calendarSyncState: 'pending',
      externalCalendarEventId: 'fcal-past-008',
      startAt: PAST_START,
      endAt: PAST_END,
      revision: 5,
    }),
  ];
  for (const ev of seedEvents) {
    eventStore.set(ev.id, {
      ref: { type: 'Event', id: ev.id },
      revision: ev.revision,
      properties: { ...ev },
    });
  }

  const functionCalls = [];
  const actionCalls = [];

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', async () => {
      try {
        const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        if (req.url === '/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', ontologyRelease: 'rel00001' }));
          return;
        }
        if (req.url === '/ontology/functions') {
          functionCalls.push(body);
          if (body.function === 'ListEvents') {
            const includeCancelled = Boolean(body.input?.includeCancelled);
            const items = [...eventStore.values()]
              .filter(r => includeCancelled || r.properties.status !== 'cancelled')
              .map(r => ({
                ...r.properties,
                id: r.ref.id,
                ref: r.ref,
                revision: r.revision,
              }));
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ count: items.length, items }));
            return;
          }
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: `unexpected_function:${body.function}` }));
          return;
        }

        if (req.url === '/ontology/actions') {
          actionCalls.push(body);
          if (body.action === 'MarkEventExternalSynced') {
            assertMatchesMarkEventExternalSyncedSchema(body.input);
            const eventRef = body.input.event;
            const outRef = await markEventExternalSyncedImpl(body.input, {
              principal: { clientId: 'test-loopback' },
              now: () => NOW_ISO,
              async edit(_ref, fn) {
                return fn({
                  async read(ref) {
                    const row = eventStore.get(ref.id);
                    if (!row) throw new Error(`Event not found: ${ref.id}`);
                    return row;
                  },
                  async edit(ref, expectedRevision, patch) {
                    const row = eventStore.get(ref.id);
                    if (!row) throw new Error(`Event not found: ${ref.id}`);
                    if (expectedRevision !== row.revision) {
                      throw new Error(
                        `Revision conflict for ${ref.id}: expected ${expectedRevision}, actual ${row.revision}`,
                      );
                    }
                    eventStore.set(ref.id, {
                      ref: row.ref,
                      revision: row.revision + 1,
                      properties: { ...row.properties, ...patch },
                    });
                  },
                });
              },
            });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, result: outRef }));
            return;
          }
          if (body.action === 'RequestSelfSync') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, id: body.requestId }));
            return;
          }
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: `unexpected_action:${body.action}` }));
          return;
        }

        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found' }));
      } catch (err) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const client = createPersonalOntologyClient(`http://127.0.0.1:${port}`, 'synthetic-loopback-token');
    const feishu = {
      calendarEvents: [
        { eventId: 'fcal-sole-006', calendarId: SYNTHETIC_PERSONAL_CAL_ID },
        { eventId: 'fcal-shared-001', calendarId: SYNTHETIC_PERSONAL_CAL_ID },
      ],
    };

    // -----------------------------------------------------------------------
    // Pass 1: --dry-run mode (parseCliArgs + apply: false) -> ZERO mutations
    // -----------------------------------------------------------------------
    const dryOpts = parseCliArgs(['--dry-run']);
    assert.equal(dryOpts.apply, false);

    const dryStats = { calendarSyncsQueued: 0, calendarDeleteSkippedShared: 0 };
    const dryRes = await reconcilePersonalEventsToFeishuCalendar({
      client,
      feishu,
      personalCalendarId: SYNTHETIC_PERSONAL_CAL_ID,
      nowDate: NOW_DATE,
      apply: dryOpts.apply,
      stats: dryStats,
    });

    assert.equal(functionCalls.length, 1);
    assert.equal(functionCalls[0].function, 'ListEvents');
    assert.deepEqual(functionCalls[0].input, { includeCancelled: true });
    assert.equal(actionCalls.length, 0, 'dry-run mode MUST make zero ontology action mutations');
    assert.equal(dryStats.calendarSyncsQueued, 0);
    assert.equal(dryStats.calendarDeleteSkippedShared, 0);
    assert.equal(dryRes.deletesQueued, 0);
    assert.equal(dryRes.sharedDeletesSettled, 0);
    assert.equal(dryRes.pastCancelsSettled, 0);
    assert.equal(dryRes.dryRunSummary.sharedDeleteSkipsPlanned, 2);
    assert.equal(dryRes.dryRunSummary.deletesPlanned, 3);
    assert.equal(dryRes.dryRunSummary.pastCancelSettlesPlanned, 1);
    assert.deepEqual(
      dryRes.dryRunSummary.sharedDeleteSkips.map(s => ({
        eventId: s.eventId,
        externalCalendarEventId: s.externalCalendarEventId,
        ownerEventIds: s.ownerEventIds,
      })),
      [
        {
          eventId: 'evt-dup-draft',
          externalCalendarEventId: 'fcal-shared-001',
          ownerEventIds: ['evt-confirmed-main'],
        },
        {
          eventId: 'evt-dup-proposed',
          externalCalendarEventId: 'fcal-shared-002',
          ownerEventIds: ['evt-proposed-main'],
        },
      ],
    );
    assert.deepEqual(
      dryRes.dryRunSummary.deletes.map(d => d.eventId),
      ['evt-dual-cancel-a', 'evt-dual-cancel-b', 'evt-sole-cancel'],
    );

    // -----------------------------------------------------------------------
    // Pass 2: --apply mode -> blocks shared calendar_delete, settles duplicates locally
    // -----------------------------------------------------------------------
    const applyOpts = parseCliArgs(['--apply']);
    assert.equal(applyOpts.apply, true);

    const applyStats = { calendarSyncsQueued: 0, calendarDeleteSkippedShared: 0 };
    const applyRes = await reconcilePersonalEventsToFeishuCalendar({
      client,
      feishu,
      personalCalendarId: SYNTHETIC_PERSONAL_CAL_ID,
      nowDate: NOW_DATE,
      apply: applyOpts.apply,
      stats: applyStats,
    });

    assert.equal(applyRes.deletesQueued, 3);
    assert.equal(applyRes.sharedDeletesSettled, 2);
    assert.equal(applyRes.pastCancelsSettled, 1);
    assert.equal(applyStats.calendarSyncsQueued, 3);
    assert.equal(applyStats.calendarDeleteSkippedShared, 2);

    const calendarDeleteCalls = actionCalls.filter(
      c => c.action === 'RequestSelfSync' && c.input?.operation === 'calendar_delete',
    );
    assert.equal(calendarDeleteCalls.length, 3);
    assert.deepEqual(
      calendarDeleteCalls.map(c => ({
        eventId: c.input.event.id,
        extId: JSON.parse(c.input.payloadJson).eventId,
      })),
      [
        { eventId: 'evt-dual-cancel-a', extId: 'fcal-dual-cancelled-007' },
        { eventId: 'evt-dual-cancel-b', extId: 'fcal-dual-cancelled-007' },
        { eventId: 'evt-sole-cancel', extId: 'fcal-sole-006' },
      ],
    );

    // CRITICAL INVARIANT: ZERO calendar_delete for any shared externalCalendarEventId!
    for (const c of calendarDeleteCalls) {
      const payload = JSON.parse(c.input.payloadJson);
      assert.notEqual(payload.eventId, 'fcal-shared-001');
      assert.notEqual(payload.eventId, 'fcal-shared-002');
    }

    const markSyncedCalls = actionCalls.filter(c => c.action === 'MarkEventExternalSynced');
    assert.equal(markSyncedCalls.length, 3);
    assert.match(markSyncedCalls[0].requestId, /^mark-cancel-shared-evt-dup-draft-3-rel00001-/);
    assert.match(markSyncedCalls[1].requestId, /^mark-cancel-shared-evt-dup-proposed-4-rel00001-/);
    assert.match(markSyncedCalls[2].requestId, /^mark-cancel-evt-past-cancel-5-rel00001-/);
    assert.deepEqual(
      markSyncedCalls.map(c => ({
        eventId: c.input.event.id,
        externalCalendarEventId: c.input.externalCalendarEventId,
        calendarSyncState: c.input.calendarSyncState,
      })),
      [
        {
          eventId: 'evt-dup-draft',
          externalCalendarEventId: 'fcal-shared-001',
          calendarSyncState: 'cancelled',
        },
        {
          eventId: 'evt-dup-proposed',
          externalCalendarEventId: 'fcal-shared-002',
          calendarSyncState: 'cancelled',
        },
        {
          eventId: 'evt-past-cancel',
          externalCalendarEventId: 'fcal-past-008',
          calendarSyncState: 'cancelled',
        },
      ],
    );

    // Verify stateful store mutations: ONLY cancelled duplicates & past cancelled event were updated
    assert.equal(eventStore.get('evt-dup-draft').properties.calendarSyncState, 'cancelled');
    assert.equal(eventStore.get('evt-dup-draft').properties.externalCalendarEventId, 'fcal-shared-001');
    assert.equal(eventStore.get('evt-dup-draft').revision, 4);

    assert.equal(eventStore.get('evt-dup-proposed').properties.calendarSyncState, 'cancelled');
    assert.equal(eventStore.get('evt-dup-proposed').revision, 5);

    assert.equal(eventStore.get('evt-past-cancel').properties.calendarSyncState, 'cancelled');
    assert.equal(eventStore.get('evt-past-cancel').revision, 6);

    // Active owners remain completely untouched!
    assert.equal(eventStore.get('evt-confirmed-main').properties.status, 'confirmed');
    assert.equal(eventStore.get('evt-confirmed-main').properties.calendarSyncState, 'synced');
    assert.equal(eventStore.get('evt-confirmed-main').revision, 2);

    assert.equal(eventStore.get('evt-proposed-main').properties.status, 'proposed');
    assert.equal(eventStore.get('evt-proposed-main').properties.calendarSyncState, 'synced');
    assert.equal(eventStore.get('evt-proposed-main').revision, 1);

    // -----------------------------------------------------------------------
    // Pass 3: Re-run after local settlement -> settled duplicates produce ZERO new actions
    // -----------------------------------------------------------------------
    const actionCountAfterPass2 = actionCalls.length;
    const pass3Stats = { calendarSyncsQueued: 0, calendarDeleteSkippedShared: 0 };
    const pass3Res = await reconcilePersonalEventsToFeishuCalendar({
      client,
      feishu,
      personalCalendarId: SYNTHETIC_PERSONAL_CAL_ID,
      nowDate: NOW_DATE,
      apply: true,
      stats: pass3Stats,
    });
    assert.equal(pass3Res.sharedDeletesSettled, 0);
    assert.equal(pass3Res.pastCancelsSettled, 0);
    assert.equal(pass3Stats.calendarDeleteSkippedShared, 0);
    const pass3Actions = actionCalls.slice(actionCountAfterPass2);
    assert.equal(
      pass3Actions.filter(c => c.action === 'MarkEventExternalSynced').length,
      0,
      'Settled duplicates must not be re-settled on subsequent runs',
    );
  } finally {
    server.close();
  }
});
