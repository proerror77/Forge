import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ensurePublishedWorkflow,
  mergeProposalPreservingPublishedConfig,
} from '../capabilities/provision-advanced-capabilities.mjs';

function makeSpec(overrides = {}) {
  return {
    name: 'AipCommunicationIntakeConsultationWorkflow',
    targetType: 'CommunicationIntake',
    description: 'Initial workflow description',
    steps: [],
    proposal: {
      name: 'AipCommunicationIntakeConsultation',
      mergeAction: 'MergeCommunicationIntakeConsultation',
      mergeObjectParameter: 'intake',
      goal: 'Initial code default goal.',
      actions: ['ProposeCommunicationIntakeConsultation'],
      functions: ['GetCommunicationIntakeContext', 'ListActiveOpportunities'],
      validation: {
        function: 'ValidateCommunicationIntakeConsultation',
        objectParameter: 'intake',
      },
      reviewers: ['sonic-reviewer'],
      timeoutSeconds: 86400,
      maxToolCalls: 12,
      ...(overrides.proposal ?? {}),
    },
    ...Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== 'proposal')),
  };
}

function createFakeClient({
  publishedList = [],
  revisions = new Map(),
  revisionStatus = 200,
} = {}) {
  const calls = [];
  let nextId = 1;
  const savedById = new Map();

  const client = {
    calls,
    async service(op, body = {}) {
      calls.push({ op, body: structuredClone(body) });
      if (op === 'save_workflow') {
        const id = body.id ?? `00000000-0000-4000-8000-00000000000${nextId++}`;
        const revision = (body.revision ?? 0) + 1;
        const record = { ...structuredClone(body), id, revision };
        savedById.set(id, record);
        return record;
      }
      if (op === 'publish_workflow') {
        return {
          id: body.id,
          revision: body.revision,
          targetType: body.targetType,
          release: 'release-sha-1',
        };
      }
      if (op === 'published_workflows') {
        return { items: structuredClone(publishedList) };
      }
      if (op === 'get_workflow_revision') {
        const key = `${body.id}@r${body.revision}`;
        if (revisionStatus !== 200 || !revisions.has(key)) {
          throw new Error(`get_workflow_revision failed (${revisionStatus})`);
        }
        return { revision: body.revision, body: structuredClone(revisions.get(key)) };
      }
      throw new Error(`Unexpected service op: ${op}`);
    },
    async serviceRaw(op, body = {}) {
      calls.push({ op, body: structuredClone(body) });
      if (op === 'get_workflow_revision') {
        const key = `${body.id}@r${body.revision}`;
        if (revisionStatus !== 200 || !revisions.has(key)) {
          return { status: revisionStatus === 200 ? 404 : revisionStatus, data: { error: 'not found' } };
        }
        return { status: 200, data: { revision: body.revision, body: structuredClone(revisions.get(key)) } };
      }
      return { status: 200, data: await client.service(op, body) };
    },
  };
  return client;
}

test('ensurePublishedWorkflow sets llm and goal when creating a brand-new workflow', async () => {
  const initialLlm = {
    model: { provider: 'deepseek', name: 'deepseek-flash' },
    systemPrompt: 'Seed system prompt on creation.',
    noToolReminder: 'Seed reminder on creation.',
  };
  const spec = makeSpec({ proposal: { llm: initialLlm, goal: 'Seed goal on creation.' } });
  const client = createFakeClient();

  const res = await ensurePublishedWorkflow(client, spec, [], 'release-sha-1');
  assert.equal(res.saveAction, 'created');
  assert.equal(res.publishAction, 'published');
  assert.equal(res.revision, 1);

  assert.equal(client.calls.length, 2);
  assert.equal(client.calls[0].op, 'save_workflow');
  assert.equal(client.calls[0].body.revision, 0);
  assert.deepEqual(client.calls[0].body.proposal.llm, initialLlm);
  assert.equal(client.calls[0].body.proposal.goal, 'Seed goal on creation.');
  assert.equal(client.calls[1].op, 'publish_workflow');
  assert.equal(client.calls[1].body.revision, 1);
  assert.equal(client.calls[1].body.targetType, 'CommunicationIntake');
});

test('ensurePublishedWorkflow makes ZERO saves/publishes when only llm and goal evolved on existing published workflow', async () => {
  const wfId = '11111111-1111-4111-8111-111111111111';
  const evolvedLlm = {
    model: { provider: 'deepseek', name: 'deepseek-chat' },
    systemPrompt: 'Evolved production system prompt v7.',
    noToolReminder: 'Evolved reminder v7.',
  };
  const evolvedGoal = 'Evolved production task goal v7.';
  const spec = makeSpec({
    proposal: {
      goal: 'Old code default goal that MUST NOT overwrite.',
      llm: { model: { provider: 'deepseek', name: 'deepseek-flash' }, systemPrompt: 'Old code seed.' },
    },
  });

  const existing = {
    id: wfId,
    name: spec.name,
    description: spec.description,
    steps: [],
    revision: 7,
    publication: { revision: 7, targetType: 'CommunicationIntake' },
    proposal: {
      ...spec.proposal,
      goal: evolvedGoal,
      llm: evolvedLlm,
    },
  };

  const client = createFakeClient({
    publishedList: [{ id: wfId, revision: 7, targetType: 'CommunicationIntake' }],
  });

  const res = await ensurePublishedWorkflow(client, spec, [existing], 'release-sha-1');
  assert.equal(res.saveAction, 'unchanged');
  assert.equal(res.publishAction, 'unchanged');
  assert.equal(res.revision, 7);
  assert.deepEqual(res.preservedProposalConfig, {
    carriedForwardLlm: true,
    carriedForwardGoal: true,
    sourceRevision: 7,
    fromPublishedRevision: true,
  });
  // Only checked published_workflows; ZERO save_workflow or publish_workflow calls!
  assert.deepEqual(client.calls.map(c => c.op), ['published_workflows']);
});

test('ensurePublishedWorkflow carries forward published llm and goal when workflow structure changes', async () => {
  const wfId = '22222222-2222-4222-8222-222222222222';
  const evolvedLlm = {
    model: { provider: 'deepseek', name: 'deepseek-flash' },
    systemPrompt: 'Migrated promoted prompt (1bab2970).',
    noToolReminder: 'Migrated consultation reminder.',
  };
  const evolvedGoal = 'Evolved goal that MUST survive structural update.';

  const existingSpec = makeSpec();
  const updatedSpec = makeSpec({
    description: 'Updated structural description',
    proposal: {
      goal: 'Code default goal that MUST NOT revert evolvedGoal.',
      functions: ['GetCommunicationIntakeContext', 'ListActiveOpportunities', 'ListPendingDecisions'],
      maxToolCalls: 16,
      llm: { model: { provider: 'deepseek', name: 'deepseek-chat' }, systemPrompt: 'MUST NOT override.' },
    },
  });

  const existing = {
    id: wfId,
    name: existingSpec.name,
    description: existingSpec.description,
    steps: [],
    revision: 4,
    publication: { revision: 4, targetType: 'CommunicationIntake' },
    proposal: {
      ...existingSpec.proposal,
      goal: evolvedGoal,
      llm: evolvedLlm,
    },
  };

  const client = createFakeClient();
  const res = await ensurePublishedWorkflow(client, updatedSpec, [existing], 'release-sha-1');
  assert.equal(res.saveAction, 'updated');
  assert.equal(res.publishAction, 'published');
  assert.equal(res.revision, 5);

  const saveCall = client.calls.find(c => c.op === 'save_workflow');
  assert.ok(saveCall);
  assert.equal(saveCall.body.id, wfId);
  assert.equal(saveCall.body.revision, 4);
  assert.equal(saveCall.body.description, 'Updated structural description');
  assert.deepEqual(saveCall.body.proposal.functions, [
    'GetCommunicationIntakeContext',
    'ListActiveOpportunities',
    'ListPendingDecisions',
  ]);
  assert.equal(saveCall.body.proposal.maxToolCalls, 16);
  // Governed fields preserved exactly!
  assert.deepEqual(saveCall.body.proposal.llm, evolvedLlm);
  assert.equal(saveCall.body.proposal.goal, evolvedGoal);

  const publishCall = client.calls.find(c => c.op === 'publish_workflow');
  assert.deepEqual(publishCall.body, { id: wfId, revision: 5, targetType: 'CommunicationIntake' });
});

test('ensurePublishedWorkflow reads published revision via get_workflow_revision when an unreviewed draft head exists', async () => {
  const wfId = '33333333-3333-4333-8333-333333333333';
  const publishedLlm = {
    model: { provider: 'deepseek', name: 'deepseek-flash' },
    systemPrompt: 'Published rev 3 prompt.',
  };
  const draftLlm = {
    model: { provider: 'deepseek', name: 'deepseek-chat' },
    systemPrompt: 'Unreviewed rev 4 draft prompt that MUST NOT be published.',
  };
  const baseSpec = makeSpec();
  const publishedBody = {
    name: baseSpec.name,
    description: baseSpec.description,
    steps: [],
    proposal: { ...baseSpec.proposal, goal: 'Published rev 3 goal.', llm: publishedLlm },
  };
  const existing = {
    id: wfId,
    name: baseSpec.name,
    description: baseSpec.description,
    steps: [],
    revision: 4, // unreviewed draft head!
    publication: { revision: 3, targetType: 'CommunicationIntake' },
    proposal: { ...baseSpec.proposal, goal: 'Unreviewed draft goal.', llm: draftLlm },
  };

  // 1. Structure unchanged vs published rev 3 -> leaves unreviewed draft rev 4 untouched & NEVER publishes rev 4!
  const unchangedClient = createFakeClient({
    publishedList: [{ id: wfId, revision: 3, targetType: 'CommunicationIntake' }],
    revisions: new Map([[`${wfId}@r3`, publishedBody]]),
  });
  const unchangedRes = await ensurePublishedWorkflow(unchangedClient, baseSpec, [existing], 'release-sha-1');
  assert.equal(unchangedRes.saveAction, 'unchanged');
  assert.equal(unchangedRes.publishAction, 'unchanged');
  assert.equal(unchangedRes.revision, 3);
  assert.deepEqual(unchangedClient.calls.map(c => c.op), ['get_workflow_revision', 'published_workflows']);

  // 2. Structure changed vs published rev 3 -> carries forward PUBLISHED rev 3 llm/goal (NOT unreviewed draft rev 4!)
  const structuralSpec = makeSpec({ proposal: { maxToolCalls: 15 } });
  const changedClient = createFakeClient({
    revisions: new Map([[`${wfId}@r3`, publishedBody]]),
  });
  const changedRes = await ensurePublishedWorkflow(changedClient, structuralSpec, [existing], 'release-sha-1');
  assert.equal(changedRes.saveAction, 'updated');
  assert.equal(changedRes.publishAction, 'published');
  assert.equal(changedRes.revision, 5);
  const saveCall = changedClient.calls.find(c => c.op === 'save_workflow');
  assert.deepEqual(saveCall.body.proposal.llm, publishedLlm);
  assert.equal(saveCall.body.proposal.goal, 'Published rev 3 goal.');
  assert.equal(saveCall.body.proposal.maxToolCalls, 15);

  // 3. Fail-closed if published revision differs from draft and get_workflow_revision fails
  const failingClient = createFakeClient({ revisionStatus: 503 });
  await assert.rejects(
    ensurePublishedWorkflow(failingClient, structuralSpec, [existing], 'release-sha-1'),
    /refusing to overwrite without verifying published llm and goal/,
  );
  assert.equal(failingClient.calls.some(c => c.op === 'save_workflow' || c.op === 'publish_workflow'), false);
});

test('mergeProposalPreservingPublishedConfig never injects code seed llm onto an existing unconfigured workflow', () => {
  const merged = mergeProposalPreservingPublishedConfig(
    {
      name: 'Step',
      goal: 'Code default goal',
      llm: { model: { provider: 'deepseek', name: 'deepseek-flash' }, systemPrompt: 'Code seed' },
      actions: ['ActA'],
    },
    {
      name: 'Step',
      goal: 'Existing live goal',
      actions: ['ActA'],
    },
  );
  assert.equal(merged.goal, 'Existing live goal');
  assert.equal(Object.hasOwn(merged, 'llm'), false);
});
