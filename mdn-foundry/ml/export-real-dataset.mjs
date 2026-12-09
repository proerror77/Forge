#!/usr/bin/env node
/**
 * Read-Only Real Historical Dataset Exporter for MDNCompany Dual-Track ML Scoring.
 *
 * Strictly performs READ-ONLY `/ontology/query` and `/ontology/services/follow_links`
 * requests against the Foundry gateway (default: http://127.0.0.1:4780).
 * Never mutates any live object, workflow, or service.
 *
 * Writes runtime snapshot files with mode 0600 into ~/.mdn-company/runtime/ml-artifacts/
 * (or --out-dir), NEVER inside the Git repository.
 */
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_GATEWAY_URL,
  digestObject,
  followObjectLinks,
  mapWithConcurrency,
  queryAllObjects,
  resolveGatewayToken,
  resolveMlArtifactsDir,
  scrubPiiText,
  sha256Hex,
  writeJsonAtomic,
} from './common.mjs';

function hashPeerFingerprint(raw) {
  const normalized = String(raw || '').trim();
  if (!normalized) return 'peer_missing';
  return `peer_${sha256Hex(normalized).slice(0, 20)}`;
}

function pickTimestamp(...candidates) {
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim() && Number.isFinite(Date.parse(val))) {
      return new Date(Date.parse(val)).toISOString();
    }
  }
  return null;
}

export async function exportRealMdnDataset({
  gatewayUrl = process.env.MDN_COMPANY_URL || DEFAULT_GATEWAY_URL,
  token,
  tokenAlias = 'operator',
  outDir,
  writeFile = true,
  concurrency = 8,
  fetcher = fetch,
} = {}) {
  const authToken = resolveGatewayToken({ token, tokenAlias });
  if (!authToken) {
    throw new Error('Missing Foundry gateway token (set MDN_GATEWAY_TOKEN or configure ~/.mdn-company/tokens.json)');
  }

  const opts = { token: authToken, fetcher };

  const [
    communicationIntakes,
    opportunities,
    outreachThreads,
    outreachThreadStateLogs,
    opportunityStageLogs,
    intakeTriageLogs,
    evidences,
    organizations,
  ] = await Promise.all([
    queryAllObjects(gatewayUrl, 'CommunicationIntake', opts),
    queryAllObjects(gatewayUrl, 'Opportunity', opts),
    queryAllObjects(gatewayUrl, 'OutreachThread', opts),
    queryAllObjects(gatewayUrl, 'OutreachThreadStateLog', opts),
    queryAllObjects(gatewayUrl, 'OpportunityStageLog', opts),
    queryAllObjects(gatewayUrl, 'CommunicationIntakeTriageStateLog', opts),
    queryAllObjects(gatewayUrl, 'Evidence', opts),
    queryAllObjects(gatewayUrl, 'Organization', opts),
  ]);

  const orgById = new Map(organizations.map(o => [o.ref.id, o.properties || {}]));
  const oppById = new Map(opportunities.map(o => [o.ref.id, o.properties || {}]));

  // Follow links for Opportunities (73 records -> fast)
  const oppLinksList = await mapWithConcurrency(opportunities, concurrency, async opp => {
    const [orgs, threads, intakes, evs] = await Promise.all([
      followObjectLinks(gatewayUrl, opp.ref, 'organization', opts).catch(() => []),
      followObjectLinks(gatewayUrl, opp.ref, 'outreachThreads', opts).catch(() => []),
      followObjectLinks(gatewayUrl, opp.ref, 'communicationIntakes', opts).catch(() => []),
      followObjectLinks(gatewayUrl, opp.ref, 'evidences', opts).catch(() => []),
    ]);
    return {
      oppId: opp.ref.id,
      organizationIds: orgs.map(x => x.ref.id),
      outreachThreadIds: threads.map(x => x.ref.id),
      communicationIntakeIds: intakes.map(x => x.ref.id),
      evidenceIds: evs.map(x => x.ref.id),
    };
  });
  const oppLinksById = new Map(oppLinksList.map(x => [x.oppId, x]));

  // Follow links for OutreachThreads (50 records -> fast)
  const threadLinksList = await mapWithConcurrency(outreachThreads, concurrency, async th => {
    const [orgs, opps, intakes] = await Promise.all([
      followObjectLinks(gatewayUrl, th.ref, 'organization', opts).catch(() => []),
      followObjectLinks(gatewayUrl, th.ref, 'opportunity', opts).catch(() => []),
      followObjectLinks(gatewayUrl, th.ref, 'latestIntake', opts).catch(() => []),
    ]);
    return {
      threadId: th.ref.id,
      organizationId: orgs[0]?.ref?.id ?? null,
      opportunityId: opps[0]?.ref?.id ?? null,
      latestIntakeId: intakes[0]?.ref?.id ?? null,
    };
  });
  const threadLinksById = new Map(threadLinksList.map(x => [x.threadId, x]));

  // Build reverse intake -> opp lookup from Opportunity.communicationIntakes links
  const intakeToOppFromLinks = new Map();
  for (const link of oppLinksList) {
    for (const intakeId of link.communicationIntakeIds) {
      if (!intakeToOppFromLinks.has(intakeId)) {
        intakeToOppFromLinks.set(intakeId, link.oppId);
      }
    }
  }

  // For non-archived or unlinked-prop intakes where matchedOrganizationId/matchedOpportunityId may only live on graph edges,
  // follow links on intakes that lack explicit IDs and are non-archived (at most ~100 rows -> fast, bounded)
  const intakesNeedingEdgeLookup = communicationIntakes.filter(ci => {
    const p = ci.properties || {};
    return (!p.matchedOrganizationId || !p.matchedOpportunityId) && p.triageState !== 'archived_noise';
  });
  const extraIntakeLinks = await mapWithConcurrency(intakesNeedingEdgeLookup, concurrency, async ci => {
    const [orgs, opps] = await Promise.all([
      followObjectLinks(gatewayUrl, ci.ref, 'matchedOrganization', opts).catch(() => []),
      followObjectLinks(gatewayUrl, ci.ref, 'matchedOpportunity', opts).catch(() => []),
    ]);
    return {
      intakeId: ci.ref.id,
      matchedOrganizationId: orgs[0]?.ref?.id ?? null,
      matchedOpportunityId: opps[0]?.ref?.id ?? null,
    };
  });
  const extraIntakeLinksById = new Map(extraIntakeLinks.map(x => [x.intakeId, x]));

  // Sanitize & structure records (scrub PII from free text, hash peerFingerprint, omit peerLabel)
  const sanitizedOrganizations = organizations.map(o => {
    const p = o.properties || {};
    return {
      id: o.ref.id,
      orgRole: p.orgRole ?? null,
      customerStatus: p.customerStatus ?? null,
      partnerStatus: p.partnerStatus ?? null,
      sourceChannel: p.sourceChannel ?? null,
      industry: p.industry ?? null,
      customerType: p.customerType ?? null,
      cooperationMode: p.cooperationMode ?? null,
      sourceSystem: p.sourceSystem ?? null,
      occurredAt: pickTimestamp(p.occurredAt, p.recordedAt, p.updatedAt),
    };
  });

  const sanitizedEvidences = evidences.map(e => {
    const p = e.properties || {};
    return {
      id: e.ref.id,
      kind: p.kind ?? null,
      sourceSystem: p.sourceSystem ?? null,
      confirmationState: p.confirmationState ?? null,
      occurredAt: pickTimestamp(p.occurredAt, p.recordedAt, p.updatedAt),
      scrubbedName: scrubPiiText(p.name || ''),
      scrubbedNotes: scrubPiiText(p.notes || '').slice(0, 600),
    };
  });
  const evById = new Map(sanitizedEvidences.map(e => [e.id, e]));

  const sanitizedIntakes = communicationIntakes.map(ci => {
    const p = ci.properties || {};
    const extra = extraIntakeLinksById.get(ci.ref.id);
    const matchedOrganizationId = p.matchedOrganizationId ?? extra?.matchedOrganizationId ?? null;
    const matchedOpportunityId =
      p.matchedOpportunityId ??
      extra?.matchedOpportunityId ??
      intakeToOppFromLinks.get(ci.ref.id) ??
      null;
    const matchedOrg = matchedOrganizationId ? orgById.get(matchedOrganizationId) : null;
    const matchedOpp = matchedOpportunityId ? oppById.get(matchedOpportunityId) : null;

    return {
      id: ci.ref.id,
      peerGroupKey: hashPeerFingerprint(p.peerFingerprint),
      channel: p.channel ?? 'unknown',
      direction: p.direction ?? null,
      relationshipClass: p.relationshipClass ?? 'unknown',
      sellerSide: Boolean(p.sellerSide),
      replyState: p.replyState ?? null,
      collateralIntent: p.collateralIntent ?? null,
      occurredAt: pickTimestamp(p.occurredAt, p.recordedAt, p.updatedAt),
      lastInboundAt: pickTimestamp(p.lastInboundAt),
      lastOutboundAt: pickTimestamp(p.lastOutboundAt),
      recordedAt: pickTimestamp(p.recordedAt),
      updatedAt: pickTimestamp(p.updatedAt),
      hasProjectKey: Boolean(p.projectKey && String(p.projectKey).trim()),
      topicSummaryScrubbed: scrubPiiText(p.topicSummary || ''),
      matchedOrganizationId,
      matchedOpportunityId,
      matchedOrgRole: matchedOrg?.orgRole ?? null,
      matchedOrgCustomerStatus: matchedOrg?.customerStatus ?? null,
      matchedOppStage: matchedOpp?.stage ?? null,
      // Labels & human overrides (STRICTLY target-only; excluded from model features)
      target: {
        triageState: p.triageState ?? null,
        actionableSales: Boolean(p.actionableSales),
        aipConsultationStatus: p.aipConsultationStatus ?? null,
        aipRecommendedDisposition: p.aipRecommendedDisposition ?? null,
      },
    };
  });

  const sanitizedThreads = outreachThreads.map(t => {
    const p = t.properties || {};
    const links = threadLinksById.get(t.ref.id) || {};
    return {
      id: t.ref.id,
      peerGroupKey: hashPeerFingerprint(p.peerFingerprint || t.ref.id),
      channel: p.channel ?? 'unknown',
      direction: p.direction ?? null,
      replyState: p.replyState ?? null,
      cadenceStage: p.cadenceStage ?? null,
      followUpAttemptCount: Number(p.followUpAttemptCount || 0),
      confirmationState: p.confirmationState ?? null,
      sourceSystem: p.sourceSystem ?? null,
      occurredAt: pickTimestamp(p.occurredAt, p.recordedAt, p.updatedAt),
      lastInboundAt: pickTimestamp(p.lastInboundAt),
      lastOutboundAt: pickTimestamp(p.lastOutboundAt),
      nextFollowUpAt: pickTimestamp(p.nextFollowUpAt),
      updatedAt: pickTimestamp(p.updatedAt),
      organizationId: links.organizationId ?? null,
      opportunityId: links.opportunityId ?? null,
      latestIntakeId: links.latestIntakeId ?? null,
      lastMessageSummaryScrubbed: scrubPiiText(p.lastMessageSummary || '').slice(0, 400),
    };
  });

  const sanitizedOutreachLogs = outreachThreadStateLogs.map(l => {
    const p = l.properties || {};
    return {
      id: l.ref.id,
      processId: p.processId ?? null,
      oldState: p.oldState ?? null,
      newState: p.newState ?? null,
      action: p.action ?? null,
      sequence: Number(p.sequence || 0),
      timestamp: pickTimestamp(p.timestamp, p.recordedAt),
    };
  });

  const sanitizedOpportunityLogs = opportunityStageLogs.map(l => {
    const p = l.properties || {};
    return {
      id: l.ref.id,
      processId: p.processId ?? null,
      oldState: p.oldState ?? null,
      newState: p.newState ?? null,
      action: p.action ?? null,
      sequence: Number(p.sequence || 0),
      timestamp: pickTimestamp(p.timestamp, p.recordedAt),
    };
  });

  const sanitizedIntakeLogs = intakeTriageLogs.map(l => {
    const p = l.properties || {};
    return {
      id: l.ref.id,
      processId: p.processId ?? null,
      oldState: p.oldState ?? null,
      newState: p.newState ?? null,
      action: p.action ?? null,
      sequence: Number(p.sequence || 0),
      timestamp: pickTimestamp(p.timestamp, p.recordedAt),
    };
  });

  const sanitizedOpportunities = opportunities.map(o => {
    const p = o.properties || {};
    const links = oppLinksById.get(o.ref.id) || {
      organizationIds: [],
      outreachThreadIds: [],
      communicationIntakeIds: [],
      evidenceIds: [],
    };
    const primaryOrgId = links.organizationIds[0] ?? null;
    const primaryOrg = primaryOrgId ? orgById.get(primaryOrgId) : null;
    const linkedEvTexts = links.evidenceIds
      .map(id => evById.get(id))
      .filter(Boolean)
      .map(e => `${e.scrubbedName} ${e.scrubbedNotes}`)
      .join(' ');

    return {
      id: o.ref.id,
      stage: p.stage ?? 'lead',
      pipelineTrack: p.pipelineTrack ?? null,
      opportunityType: p.opportunityType ?? null,
      sourceSystem: p.sourceSystem ?? null,
      pricingStatus: p.pricingStatus ?? null,
      confirmationState: p.confirmationState ?? null,
      salesFollowUpOwned: Boolean(p.salesFollowUpOwned),
      hasAmount: p.amount !== null && p.amount !== undefined && Number.isFinite(Number(p.amount)),
      amount: p.amount !== null && p.amount !== undefined && Number.isFinite(Number(p.amount)) ? Number(p.amount) : null,
      currency: p.currency ?? null,
      hasNextAction: Boolean(p.nextAction && String(p.nextAction).trim()),
      hasNextActionDue: Boolean(p.nextActionDue && String(p.nextActionDue).trim()),
      occurredAt: pickTimestamp(p.occurredAt, p.recordedAt, p.updatedAt),
      recordedAt: pickTimestamp(p.recordedAt),
      updatedAt: pickTimestamp(p.updatedAt),
      organizationId: primaryOrgId,
      orgRole: primaryOrg?.orgRole ?? null,
      orgCustomerStatus: primaryOrg?.customerStatus ?? null,
      orgSourceChannel: primaryOrg?.sourceChannel ?? null,
      outreachThreadIds: links.outreachThreadIds,
      communicationIntakeIds: links.communicationIntakeIds,
      evidenceIds: links.evidenceIds,
      contextTextScrubbed: scrubPiiText(`${p.name || ''} ${p.nextAction || ''} ${linkedEvTexts}`).slice(0, 1200),
    };
  });

  const payload = {
    schemaVersion: 'mdn-ml-real-snapshot-v1',
    sourceOntology: 'MDNCompany',
    sourceMode: 'read_only_gateway_export',
    counts: {
      communicationIntakes: sanitizedIntakes.length,
      opportunities: sanitizedOpportunities.length,
      outreachThreads: sanitizedThreads.length,
      outreachThreadStateLogs: sanitizedOutreachLogs.length,
      opportunityStageLogs: sanitizedOpportunityLogs.length,
      intakeTriageLogs: sanitizedIntakeLogs.length,
      evidences: sanitizedEvidences.length,
      organizations: sanitizedOrganizations.length,
    },
    communicationIntakes: sanitizedIntakes.sort((a, b) => a.id.localeCompare(b.id)),
    opportunities: sanitizedOpportunities.sort((a, b) => a.id.localeCompare(b.id)),
    outreachThreads: sanitizedThreads.sort((a, b) => a.id.localeCompare(b.id)),
    outreachThreadStateLogs: sanitizedOutreachLogs.sort((a, b) => a.id.localeCompare(b.id)),
    opportunityStageLogs: sanitizedOpportunityLogs.sort((a, b) => a.id.localeCompare(b.id)),
    intakeTriageLogs: sanitizedIntakeLogs.sort((a, b) => a.id.localeCompare(b.id)),
    evidences: sanitizedEvidences.sort((a, b) => a.id.localeCompare(b.id)),
    organizations: sanitizedOrganizations.sort((a, b) => a.id.localeCompare(b.id)),
  };

  const datasetSnapshotDigest = digestObject(payload);
  const exportedAt = new Date().toISOString();
  const snapshot = {
    exportedAt,
    datasetSnapshotDigest,
    ...payload,
  };

  let snapshotPath = null;
  if (writeFile) {
    const baseDir = resolveMlArtifactsDir(outDir);
    snapshotPath = join(baseDir, 'snapshots', `mdn-real-snapshot-${datasetSnapshotDigest.slice(0, 12)}.json`);
    writeJsonAtomic(snapshotPath, snapshot, { pretty: false });
  }

  return {
    snapshot,
    snapshotPath,
    datasetSnapshotDigest,
    counts: payload.counts,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--gateway-url') args.gatewayUrl = argv[++i];
    else if (tok === '--out-dir') args.outDir = argv[++i];
    else if (tok === '--token') args.token = argv[++i];
    else if (tok === '--token-alias') args.tokenAlias = argv[++i];
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  const result = await exportRealMdnDataset(args);
  console.log(JSON.stringify({
    ok: true,
    snapshotPath: result.snapshotPath,
    datasetSnapshotDigest: result.datasetSnapshotDigest,
    counts: result.counts,
  }, null, 2));
}
