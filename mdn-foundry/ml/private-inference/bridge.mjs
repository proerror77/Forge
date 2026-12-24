import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from '../../implementation.mjs';
import { INTAKE_ENDPOINT_NAME, OPPORTUNITY_ENDPOINT_NAME } from '../common.mjs';
import { identity, sha, tracks } from './train.mjs';

export function dispatch(slot, requests, engineDigest) {
  assert.equal(sha(readFileSync(slot.enginePath)), engineDigest);
  const output = execFileSync(slot.enginePath, [slot.directory, slot.releaseDigest], {
    timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8', env: {},
    input: requests.map(request => JSON.stringify(request) + '\n').join(''),
  });
  const replies = output.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(replies.length, requests.length);
  const byId = new Map(replies.map(reply => [reply.id, reply]));
  assert.equal(byId.size, requests.length);
  assert.equal(new Set(requests.map(r => r.id)).size, requests.length);
  return requests.map(request => {
    const reply = byId.get(request.id);
    assert(reply, '缺少请求回执');
    if (reply.ok) {
      assert.equal(reply.task, request.task);
      assert.equal(reply.adapterDigest, request.adapterDigest);
      assert.equal(reply.releaseDigest, slot.releaseDigest);
    }
    return reply;
  });
}

export function score({ foundry, scope, slot }, task, text, id = randomUUID()) {
  const route = foundry.resolveAdapter({ ...scope, task });
  assert.equal(route.releaseDigest, slot.releaseDigest);
  const request = { ...identity, task, id, text, adapterDigest: route.adapterDigest };
  const [response] = dispatch(slot, [request], route.engineDigest);
  assert.equal(response.ok, true);
  assert.equal(response.baseDigest, route.baseDigest);
  const receipt = foundry.recordInference({ ...scope, response });
  const readback = foundry.readInference({ ...scope, id: request.id });
  assert.deepEqual(readback, receipt);
  return readback;
}

// 使用实际业务处理器。只注入隔离图数据与私有进程，不授予修改或发送能力。
export async function runCompanyScores(config) {
  const { handlers } = register();
  const intake = { type: 'CommunicationIntake', id: 'synthetic-intake' };
  const opportunity = { type: 'Opportunity', id: 'synthetic-opportunity' };
  const objects = {
    async read(ref) {
      if (ref.id === intake.id) return { ref, properties: { topicSummary: tracks.intake.holdout[0] } };
      assert.deepEqual(ref, opportunity);
      return { ref, properties: { name: tracks.opportunity.holdout[0], stage: 'lead' } };
    },
    async follow() { return []; },
  };
  const receipts = [];
  const compute = {
    async invoke(endpoint, payload) {
      const isIntake = endpoint === INTAKE_ENDPOINT_NAME;
      assert(isIntake || endpoint === OPPORTUNITY_ENDPOINT_NAME);
      const task = isIntake ? 'intake' : 'opportunity';
      const start = performance.now();
      const receipt = score(config, task, isIntake ? payload.topicSummary : payload.contextText);
      receipts.push(receipt);
      const [low, high] = receipt.logits;
      const probability = 1 / (1 + Math.exp(low - high));
      return {
        status: 'succeeded', durationMs: performance.now() - start, invocationId: receipt.id, endpointId: endpoint,
        modelArtifactDigest: receipt.releaseDigest, modelVersion: receipt.releaseDigest,
        result: {
          artifactDigest: receipt.releaseDigest, priorityScore: 100 * probability,
          ...(isIntake ? { recommendedTriageLane: receipt.label, calibratedProbability: probability }
            : { priorityBand: receipt.label, engagementProb: probability, coldStartNotice: '合成样本演练' }),
        },
      };
    },
  };
  const context = { objects, compute, principal: { owner: identity.orgId } };
  const triage = await handlers.get('ScoreCommunicationIntakePriority')({ intake }, context);
  const followUp = await handlers.get('ScoreOpportunityPriority')({ opportunity }, context);
  assert.equal(triage.recommendedTriageLane, 'priority_sales_signal');
  assert.equal(followUp.priorityBand, 'p0_immediate_followup');
  assert.equal(triage.computeInvocationId, receipts[0].id);
  assert.equal(followUp.computeInvocationId, receipts[1].id);
  return { triage, followUp, receipts };
}
