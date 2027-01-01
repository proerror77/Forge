import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

function buildSyntheticOperationForgeTtl() {
  return [
    '@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .',
    '@prefix of: <https://operation-forge.mandonothing.ai/ontology#> .',
    '',
    'of:acc_e2e_acme a of:Account ;',
    '    of:name "Acme Robotics Synthetic" ;',
    '    of:hasCustomerStatus of:CS_Contacted ;',
    '    of:industry "Enterprise Robotics" ;',
    '    of:hasPrimaryContact of:con_e2e_alice .',
    '',
    'of:con_e2e_alice a of:Contact ;',
    '    of:name "Alice Chen" ;',
    '    of:jobTitle "VP Engineering" ;',
    '    of:contactOfAccount of:acc_e2e_acme ;',
    '    of:contactValidity of:CV_Reachable .',
    '',
    'of:opp_e2e_robotics a of:Opportunity ;',
    '    of:name "Acme Robotics Agent OS Rollout" ;',
    '    of:hasStage of:SS_Lead ;',
    '    of:opportunityOfAccount of:acc_e2e_acme ;',
    '    of:opportunityType of:OT_Sales ;',
    '    of:amountUSD 180000 ;',
    '    of:currency "USD" ;',
    '    of:winRate 45 ;',
    '    of:nextAction "紧急签约 Prepare architecture workshop" .',
    '',
  ].join('\n');
}

export async function seed({ gwOk, indexing, company, fixtureDir, sandboxBase }) {
  for (const type of ['Organization', 'Person']) {
    await gwOk('/ontology/services/edit_policy', { type, policy: 'user_wins' });
  }
  await gwOk('/ontology/actions', {
    action: 'RegisterPerson', requestId: 'owner-1',
    input: {
      id: 'person-sonic', name: 'Synthetic Owner', contactValidity: 'reachable',
      sourceSystem: 'forge_repo', sourceId: 'synthetic-seed', sourceVersion: 'v1', confirmationState: 'confirmed',
    },
  });
  const ttl = join(fixtureDir, 'crm.ttl');
  writeFileSync(ttl, buildSyntheticOperationForgeTtl());
  const abort = new AbortController();
  const running = indexing.run(abort.signal);
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [
      join(company, 'sync/sync-crm-state.mjs'), '--state', ttl, '--apply',
      '--gateway', sandboxBase, '--checkpoint', join(fixtureDir, 'checkpoint.json'),
    ], { env: { MDN_CRM_SYNC_TOKEN: 'sandbox-crm', HOME: fixtureDir }, timeout: 60000 });
    const sync = JSON.parse(stdout);
    assert.equal(sync.status, 'ok');
    assert(!sync.errors?.length);
  } finally {
    abort.abort();
    await running;
  }
  await gwOk('/ontology/services/submit_index', {
    source: 'CommIntakeSource',
    stream: 'ml-e2e-intake-seed',
    offset: 1,
    mode: 'batch',
    observedAt: '2026-12-08T10:00:00Z',
    rows: [
      {
        id: 'ci-e2e-commercial-1',
        name: 'Feishu 商业咨询线索',
        channel: 'feishu_im',
        triageState: 'ingested',
        relationshipClass: 'lead',
        sellerSide: true,
        actionableSales: false,
        confidence: 60,
        projectKey: 'ai-rd-pilot',
        peerLabel: 'Sandbox Prospect',
        peerFingerprint: 'fp-e2e-peer-1',
        topicSummary: '讨论企业 AI 原生研发转型 9 个月试点方案、SOW 交付与顾问报价',
        classifierMode: 'jev_structured',
        dataScope: 'company_internal',
        direction: 'bidirectional',
        threadRef: 'feishu:thread-e2e-1',
        lastInboundAt: '2026-12-08T09:50:00Z',
        lastOutboundAt: '2026-12-08T09:00:00Z',
        replyState: 'awaiting_reply',
        collateralIntent: 'company_intro',
        ownerPersonId: 'person-sonic',
        matchedOrganizationId: 'org-acc_e2e_acme',
        matchedOpportunityId: 'opp-opp_e2e_robotics',
        sourceSystem: 'feishu_im',
        sourceId: 'src-e2e-comm-1',
        sourceVersion: 'v1',
        occurredAt: '2026-12-08T10:00:00Z',
        confirmationState: 'provisional',
      },
      {
        id: 'ci-e2e-noise-1',
        name: '系统登录验证码通知',
        channel: 'feishu_im',
        triageState: 'ingested',
        relationshipClass: 'service',
        sellerSide: false,
        actionableSales: false,
        confidence: 10,
        projectKey: 'system-noise',
        peerLabel: 'System Alert',
        peerFingerprint: 'fp-e2e-peer-noise',
        topicSummary: '您的账号首次登录验证码提醒，如非本人操作请忽略',
        classifierMode: 'jev_structured',
        dataScope: 'company_internal',
        direction: 'inbound',
        threadRef: 'feishu:thread-e2e-noise',
        lastInboundAt: '2026-12-08T10:05:00Z',
        replyState: 'no_reply_needed',
        collateralIntent: 'none',
        ownerPersonId: 'person-sonic',
        sourceSystem: 'feishu_im',
        sourceId: 'src-e2e-noise-1',
        sourceVersion: 'v1',
        occurredAt: '2026-12-08T10:05:00Z',
        confirmationState: 'provisional',
      },
    ],
    deleted: [],
  });
}

export async function transition(gwOk, opportunityRevision) {
  await gwOk('/ontology/actions', {
    action: 'TriageCommunicationIntake',
    requestId: 'act-triage-intake-1',
    input: { intake: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' } },
  });
  const triagedIntake = await gwOk('/ontology/services/read_object', {
    object: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' },
  });
  const linkedDecisions = await gwOk('/ontology/services/follow_links', {
    object: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' },
    link: 'escalatedDecision',
  });
  const decisionList = Array.isArray(linkedDecisions) ? linkedDecisions : (linkedDecisions.items || []);
  assert.equal(decisionList.length, 1, 'Expected TriageCommunicationIntake to create 1 escalated Decision');

  await gwOk('/ontology/actions', {
    action: 'DismissCommunicationIntake',
    requestId: 'act-dismiss-intake-1',
    input: {
      intake: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' },
      decision: decisionList[0].ref,
      expectedIntakeRevision: triagedIntake.revision,
      expectedDecisionRevision: decisionList[0].revision,
      disposition: 'no_action',
    },
  });

  await gwOk('/ontology/actions', {
    action: 'AdvanceOpportunityStage',
    requestId: 'act-advance-opp-1',
    input: {
      opportunity: { type: 'Opportunity', id: 'opp-opp_e2e_robotics' },
      expectedRevision: opportunityRevision,
      stage: 'qualified',
    },
  });

  await gwOk('/ontology/actions', {
    action: 'UpsertOutreachThread',
    requestId: 'act-upsert-outreach-1',
    input: {
      channel: 'feishu_im',
      threadRef: 'feishu:thread-e2e-1',
      name: 'Sandbox Prospect · feishu_im · Pilot',
      peerLabel: 'Sandbox Prospect',
      peerFingerprint: 'fp-e2e-peer-1',
      subject: 'Enterprise AI-Native R&D Transformation Pilot',
      direction: 'bidirectional',
      lastOutboundAt: '2026-12-08T09:00:00Z',
      lastInboundAt: '2026-12-08T11:00:00Z',
      lastMessageSummary: '客户已回复确认本周安排深度方案沟通',
      ownerPerson: { type: 'Person', id: 'person-sonic' },
      organization: { type: 'Organization', id: 'org-acc_e2e_acme' },
      opportunity: { type: 'Opportunity', id: 'opp-opp_e2e_robotics' },
    },
  });
}
