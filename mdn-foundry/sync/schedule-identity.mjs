import { createHash } from 'node:crypto';
import { organizationNames } from './organization-names.mjs';

export const cleanReference = value => typeof value === 'string' ? value.trim() : '';
const uniq = values => [...new Set(values.filter(Boolean))].sort();

export function calendarIdentity(event) {
  return {
    provider: event.externalCalendarProvider || event.provider || 'feishu_primary',
    calendarId: cleanReference(event.externalCalendarId ?? event.calendar_id ?? event.calendarId ?? event.organizer_calendar_id),
    eventId: cleanReference(event.externalCalendarEventId ?? event.event_id ?? event.eventId ?? event.id),
  };
}

export const calendarIdentityKey = ({ provider, calendarId, eventId }) => JSON.stringify([provider, calendarId, eventId]);
const calendarResourceKey = ({ provider, eventId }) => JSON.stringify([provider, eventId]);

export function calendarScheduleId(identity) {
  return 'sched-' + createHash('sha256').update(calendarIdentityKey(identity)).digest('hex').slice(0, 24);
}

function group(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    const bucket = groups.get(key) ?? [];
    bucket.push(item);
    groups.set(key, bucket);
  }
  return groups;
}

export function buildCalendarIndex(rows, observations) {
  const rowsById = new Map(rows.map(row => [row.id, row]));
  function pendingSchedule(description) {
    if (typeof description !== 'string') return undefined;
    const marker = description.match(/MDNCompany ID\*\*：`([^`]+)`/)?.[1];
    const row = rowsById.get(marker);
    if (row && !row.externalCalendarEventId && description.includes(`去重键：\`${row.dedupeKey}\``)) return row;
    return undefined;
  }
  const existing = group(rows.filter(row => row.externalCalendarEventId), row => calendarResourceKey(calendarIdentity(row)));
  const observed = group(observations.map(calendarIdentity).filter(item => item.eventId), calendarResourceKey);
  const blocked = new Set();
  const issues = [];
  const claimsBySchedule = new Map();
  for (const event of observations) {
    if (String(event.status ?? '').toLowerCase() === 'cancelled') continue;
    const row = pendingSchedule(event.description);
    const identity = calendarIdentity(event);
    if (!row || !identity.eventId) continue;
    const claims = claimsBySchedule.get(row.id) ?? new Set();
    claims.add(calendarIdentityKey(identity));
    claimsBySchedule.set(row.id, claims);
  }
  for (const [id, claims] of claimsBySchedule) {
    if (claims.size < 2) continue;
    blocked.add(id);
    issues.push({
      reason: 'ambiguous_pending_schedule_claims', scheduleIds: [id],
      calendarIdentities: [...claims].sort().map(key => JSON.parse(key)),
    });
  }
  for (const [resource, candidates] of existing) {
    const identities = candidates.map(calendarIdentity);
    const observedCalendars = uniq((observed.get(resource) ?? []).map(item => item.calendarId));
    const ids = candidates.map(row => row.id).sort();
    if (new Set(identities.map(calendarIdentityKey)).size !== identities.length ||
        (identities.some(item => !item.calendarId) && (identities.length > 1 || observedCalendars.length > 1))) {
      ids.forEach(id => blocked.add(id));
      issues.push({ reason: 'ambiguous_existing_calendar_identity', resource: JSON.parse(resource), scheduleIds: ids, calendarIds: observedCalendars });
    }
  }
  return {
    blocked,
    issues,
    resolve(identity, description = '') {
      const candidates = existing.get(calendarResourceKey(identity)) ?? [];
      const compatible = candidates.filter(row => {
        const stored = calendarIdentity(row);
        return !stored.calendarId || !identity.calendarId || stored.calendarId === identity.calendarId;
      });
      const hinted = pendingSchedule(description);
      if (hinted && !compatible.some(row => row.id === hinted.id)) compatible.push(hinted);
      const namespaces = uniq((observed.get(calendarResourceKey(identity)) ?? []).map(item => item.calendarId));
      if (!identity.calendarId || compatible.length > 1 || compatible.some(row => blocked.has(row.id)) ||
          (compatible.some(row => !calendarIdentity(row).calendarId) && namespaces.length !== 1)) {
        return { issue: { reason: 'ambiguous_calendar_identity', ...identity, scheduleIds: compatible.map(row => row.id).sort() } };
      }
      return { row: compatible[0] };
    },
  };
}

const ASCII_ALIAS_RE = /^[a-z0-9][a-z0-9\s.&-]*$/i;
const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function aliasMatchesText(lowerText, rawAlias) {
  const alias = rawAlias.trim().toLowerCase();
  if (alias.length < 2) return false;
  if (ASCII_ALIAS_RE.test(alias)) {
    return new RegExp(`(?<![a-z0-9])${escapeRegex(alias)}(?![a-z0-9])`, 'i').test(lowerText);
  }
  return lowerText.includes(alias);
}

export function matchScheduleRelationships(text, organizations, opportunitiesByOrg, { historical = false } = {}) {
  const lower = String(text ?? '').toLowerCase();
  const organizationIds = uniq(organizations.filter(org => {
    const p = org.properties;
    return !['internal', 'vendor'].includes(p.orgRole) && p.confirmationState !== 'revoked' &&
      (historical || p.confirmationState !== 'superseded') &&
      organizationNames(historical && p.confirmationState !== 'superseded' ? { ...p, mergedAliases: undefined } : p)
        .some(name => aliasMatchesText(lower, name));
  }).map(org => cleanReference(org.ref.id)));
  const organizationId = organizationIds.length === 1 ? organizationIds[0] : undefined;
  const opportunityIds = organizationId ? uniq(opportunitiesByOrg.get(organizationId) ?? []) : [];
  const issues = [];
  if (organizationIds.length > 1) issues.push({ field: 'matchedOrganizationId', reason: 'ambiguous_organization', candidateIds: organizationIds });
  if (opportunityIds.length > 1) issues.push({ field: 'matchedOpportunityId', reason: 'ambiguous_opportunity', candidateIds: opportunityIds });
  return { organizationId, opportunityId: opportunityIds.length === 1 ? opportunityIds[0] : undefined, issues };
}
