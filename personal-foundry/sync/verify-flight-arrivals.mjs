#!/usr/bin/env node
// Deterministic PersonalLife Flight Arrival Verification Collector.
// Scans confirmed/pending flight Events near or past scheduled arrival, queries VariFlight Aviation MCP,
// and submits governed `VerifyFlightArrival` Actions (never bypassing Ontology or auto-completing without ATA).

import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFlightNumberFromText } from './event-source-identity.mjs';
import { fetchVariFlightStatus, normalizeFlightNumber } from './variflight-client.mjs';

function extractDepartureDateLocal(startAt) {
  const ms = Date.parse(String(startAt ?? ''));
  if (!Number.isFinite(ms)) return null;
  // Preserve explicit YYYY-MM-DD prefix from ISO timestamp when offset is present
  const m = String(startAt).match(/^(\d{4}-\d{2}-\d{2})T/);
  return m ? m[1] : new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}

export function selectFlightsDueForVerification(events = [], { nowMs = Date.now(), lookaheadMinutes = 15 } = {}) {
  const candidates = [];
  for (const raw of events) {
    const props = raw?.properties ?? raw;
    if (!props) continue;
    if (!['confirmed', 'proposed'].includes(props.status)) continue;
    const flightNumber =
      normalizeFlightNumber(props.flightNumber) ??
      extractFlightNumberFromText(props.title, `${props.locationText ?? ''} ${props.notes ?? ''}`);
    if (!flightNumber) continue;

    const startAt = props.window?.startAt ?? props.startAt ?? null;
    const endAt = props.window?.endAt ?? props.endAt ?? null;
    const endMs = Date.parse(String(endAt ?? ''));
    const pendingState = ['pending_verification', 'rebound_pending_verification', 'flight_disrupted'].includes(
      props.arrivalVerificationState,
    );
    const dueByTime = Number.isFinite(endMs) && endMs <= nowMs + lookaheadMinutes * 60_000;
    if (!pendingState && !dueByTime) continue;

    const departureDate = extractDepartureDateLocal(startAt);
    if (!departureDate) continue;

    candidates.push({
      eventId: String(raw?.ref?.id ?? props.id),
      revision: Number(raw?.revision ?? props.revision ?? 1),
      flightNumber,
      departureDate,
      origin: props.departureAirport ?? null,
      destination: props.arrivalAirport ?? null,
      title: props.title ?? '',
      startAt,
      endAt,
    });
  }
  return candidates;
}

export async function verifyPersonalFlightArrivals({
  client,
  fetchFlightStatus = fetchVariFlightStatus,
  nowMs = Date.now(),
  lookaheadMinutes = 15,
  apply = false,
} = {}) {
  if (!client) throw new Error('PersonalLife client required');
  const invokeFunction =
    typeof client.evaluateFunction === 'function'
      ? (name, input) => client.evaluateFunction(name, input)
      : typeof client.fn === 'function'
        ? (name, input) => client.fn(name, input)
        : null;
  const invokeAction =
    typeof client.applyAction === 'function'
      ? (name, requestId, input) => client.applyAction(name, requestId, input)
      : typeof client.action === 'function'
        ? (name, requestId, input) => client.action(name, requestId, input)
        : null;
  if (!invokeFunction || (apply && !invokeAction)) {
    throw new Error('PersonalLife client must provide evaluateFunction/applyAction or fn/action');
  }
  const listed = await invokeFunction('ListEvents', { includeCancelled: false });
  const candidates = selectFlightsDueForVerification(listed?.items ?? [], { nowMs, lookaheadMinutes });
  const results = [];

  for (const item of candidates) {
    try {
      const lookup = await fetchFlightStatus({
        flightNumber: item.flightNumber,
        departureDate: item.departureDate,
        origin: item.origin || undefined,
        destination: item.destination || undefined,
      });
      const matched = (lookup?.flights ?? []).find(
        f => f.flightNumber === item.flightNumber || f.codeshareFlightNumber === item.flightNumber,
      );
      if (!matched) {
        results.push({
          eventId: item.eventId,
          flightNumber: item.flightNumber,
          departureDate: item.departureDate,
          outcome: 'no_flight_record',
          completed: false,
        });
        continue;
      }

      const payload = {
        event: { type: 'Event', id: item.eventId },
        expectedRevision: item.revision,
        flightNumber: matched.flightNumber,
        departureDate: matched.departureDate || item.departureDate,
        provider: lookup.provider || 'variflight',
        flightStatus: matched.status,
        ...(matched.origin ? { origin: matched.origin } : {}),
        ...(matched.destination ? { destination: matched.destination } : {}),
        ...(matched.actualDeparture ? { actualDepartureAt: matched.actualDeparture } : {}),
        ...(matched.actualArrival ? { actualArrivalAt: matched.actualArrival } : {}),
        ...(matched.estimatedArrival ? { estimatedArrivalAt: matched.estimatedArrival } : {}),
        observedAt: lookup.observedAt || new Date(nowMs).toISOString(),
      };

      if (apply) {
        const reqKey =
          'flt-verify-' +
          createHash('sha256')
            .update(JSON.stringify([item.eventId, item.revision, matched.flightNumber, matched.status, matched.actualArrival ?? matched.estimatedArrival ?? '']))
            .digest('hex')
            .slice(0, 32);
        await invokeAction('VerifyFlightArrival', reqKey, payload);
      }

      results.push({
        eventId: item.eventId,
        flightNumber: matched.flightNumber,
        departureDate: matched.departureDate || item.departureDate,
        flightStatus: matched.status,
        actualArrivalAt: matched.actualArrival ?? null,
        completed: matched.status === 'arrived' && Boolean(matched.actualArrival),
        applied: Boolean(apply),
      });
    } catch (err) {
      results.push({
        eventId: item.eventId,
        flightNumber: item.flightNumber,
        departureDate: item.departureDate,
        outcome: 'verification_error',
        error: err instanceof Error ? err.message : String(err),
        completed: false,
      });
    }
  }

  return {
    status: results.some(r => r.outcome === 'verification_error') ? 'partial_error' : 'ok',
    checkedAt: new Date(nowMs).toISOString(),
    candidateCount: candidates.length,
    verifiedCompletedCount: results.filter(r => r.completed).length,
    pendingOrDisruptedCount: results.filter(r => !r.completed).length,
    results,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const apply = process.argv.includes('--apply');
  const { createPersonalOntologyClient } = await import('./sync-personal-life.mjs');
  const { readFileSync } = await import('node:fs');
  const { homedir } = await import('node:os');
  const { join } = await import('node:path');
  const home = process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal');
  const tokens = JSON.parse(readFileSync(join(home, 'tokens.json'), 'utf8'));
  const token = tokens?.tokens?.operator?.token ?? tokens?.tokens?.['schedule-sync']?.token;
  if (!token) throw new Error('PersonalLife token unavailable');
  const client = createPersonalOntologyClient(process.env.MDN_PERSONAL_GATEWAY_URL || 'http://127.0.0.1:4781', token);
  const report = await verifyPersonalFlightArrivals({ client, apply });
  console.log(JSON.stringify(report, null, 2));
}
