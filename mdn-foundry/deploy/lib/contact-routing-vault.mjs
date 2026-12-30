/**
 * Governed Local 0600 Reachability Vault Store (`contact-routing-vault.mjs`)
 *
 * Unifies all reads and mutations of `~/.mdn-company/state/contact-routing-vault.json`
 * across `crm-console-api.mjs`, `cleanse-crm-v050.mjs`, and `repair-vault-and-observers.mjs`
 * under an exclusive atomic lock + revision CAS + non-destructive merge semantics so batch
 * enrichment scripts NEVER overwrite manual operator bindings (`source === 'crm_console_manual'`).
 */
import { readSafeJsonSync, updateAtomicCasJson } from './atomic-store.mjs';

const DEFAULT_NOTE =
  'Local 0600 Reachability Vault — strictly loopback/local connector resolution, NEVER sent to LLM prompts.';

function emptyVault() {
  return {
    version: 1,
    revision: 0,
    note: DEFAULT_NOTE,
    updatedAt: null,
    contacts: [],
  };
}

function normalizeEmail(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

function mergeContactEntry(existing, incoming, { preferIncoming = false } = {}) {
  if (!existing) return { ...incoming, email: normalizeEmail(incoming.email) };
  const existingManual = existing.source === 'crm_console_manual';
  const incomingManual = incoming.source === 'crm_console_manual';
  // Manual CRM Console operator bindings win over automated mail-header scans unless overwritten by another manual edit.
  const incomingWins = preferIncoming || incomingManual || !existingManual;
  const aliases = [...new Set([...(Array.isArray(existing.aliases) ? existing.aliases : []), ...(Array.isArray(incoming.aliases) ? incoming.aliases : [])].filter(Boolean))];
  return {
    ...existing,
    ...(incomingWins ? incoming : {}),
    email: normalizeEmail(incoming.email || existing.email),
    name: (incomingWins ? incoming.name : existing.name) || existing.name || incoming.name,
    orgName: (incomingWins ? incoming.orgName : existing.orgName) ?? existing.orgName ?? incoming.orgName ?? null,
    organizationId:
      (incomingWins ? incoming.organizationId : existing.organizationId) ??
      existing.organizationId ??
      incoming.organizationId ??
      null,
    personId:
      (incomingWins ? incoming.personId : existing.personId) ??
      existing.personId ??
      incoming.personId ??
      null,
    source: existingManual && !incomingManual ? existing.source : (incoming.source || existing.source || 'vault'),
    aliases,
  };
}

export function loadContactRoutingVault(vaultPath) {
  try {
    const doc = readSafeJsonSync(vaultPath, emptyVault);
    return {
      ...emptyVault(),
      ...doc,
      contacts: Array.isArray(doc?.contacts) ? doc.contacts : [],
    };
  } catch {
    return emptyVault();
  }
}

export async function upsertVaultContact(vaultPath, record, options = {}) {
  const email = normalizeEmail(record?.email);
  if (!email || !email.includes('@')) {
    throw new Error('Invalid contact email');
  }
  return await updateAtomicCasJson(
    vaultPath,
    options.ownerLabel || 'crm-console-manual-upsert',
    doc => {
      const list = Array.isArray(doc?.contacts) ? [...doc.contacts] : [];
      const idx = list.findIndex(c => normalizeEmail(c?.email) === email);
      const merged = mergeContactEntry(idx >= 0 ? list[idx] : null, { ...record, email }, { preferIncoming: true });
      if (idx >= 0) list[idx] = merged;
      else list.push(merged);
      return {
        ...emptyVault(),
        ...doc,
        note: doc?.note || DEFAULT_NOTE,
        contacts: list,
      };
    },
    { defaultFactory: emptyVault, expectedRevision: options.expectedRevision },
  );
}

export async function mergeDiscoveredVaultContacts(vaultPath, discoveredContacts, options = {}) {
  return await updateAtomicCasJson(
    vaultPath,
    options.ownerLabel || 'batch-vault-merge',
    doc => {
      const byEmail = new Map();
      for (const existing of Array.isArray(doc?.contacts) ? doc.contacts : []) {
        const email = normalizeEmail(existing?.email);
        if (email && email.includes('@')) byEmail.set(email, existing);
      }
      for (const incoming of Array.isArray(discoveredContacts) ? discoveredContacts : []) {
        const email = normalizeEmail(incoming?.email);
        if (!email || !email.includes('@')) continue;
        byEmail.set(email, mergeContactEntry(byEmail.get(email) ?? null, { ...incoming, email }, { preferIncoming: false }));
      }
      const sorted = [...byEmail.values()].sort(
        (a, b) => (b.organizationId ? 1 : 0) - (a.organizationId ? 1 : 0) || a.email.localeCompare(b.email),
      );
      return {
        ...emptyVault(),
        ...doc,
        note: options.note || doc?.note || DEFAULT_NOTE,
        contacts: sorted,
      };
    },
    { defaultFactory: emptyVault },
  );
}
