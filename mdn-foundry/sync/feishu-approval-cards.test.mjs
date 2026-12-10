import assert from 'node:assert/strict';
import test from 'node:test';
import { pushEligibleDecisions } from './feishu-approval-cards.mjs';

function makeDecision(id, createdAt = '2026-12-09T01:00:00.000Z') {
  return {
    ref: { type: 'Decision', id },
    revision: 1,
    properties: {
      id,
      status: 'pending',
      createdAt,
    },
  };
}

function makeIntake(id) {
  return {
    ref: { type: 'CommunicationIntake', id },
    revision: 2,
    properties: {
      id,
      channel: 'feishu_im',
      occurredAt: '2026-12-09T00:50:00.000Z',
      triageState: 'decision_escalated',
      dataScope: 'company_internal',
      sellerSide: true,
      actionableSales: true,
      relationshipClass: 'existing_client',
      aipConsultationStatus: 'pending',
      sourceSystem: 'feishu_im',
    },
  };
}

test('pushEligibleDecisions uses paginated /ontology/query (limit 2) instead of follow_links for sourceIntakes and handles >100 linked intakes cleanly without 409', async () => {
  const calls = [];
  const sentCards = [];
  const nowMs = Date.parse('2026-12-09T03:00:00.000Z');
  const decMany = 'dec-intake-aaaa1111';
  const decOne = 'dec-intake-bbbb2222';

  const decisionGateway = async (path, request) => {
    calls.push({ path, request });
    // Fail immediately if follow_links is EVER invoked for sourceIntakes (simulating >100-link HTTP 409!)
    if (path === 'services/follow_links' && request?.link === 'sourceIntakes') {
      throw new Error('Decision Foundry HTTP 409: complete-read limit exceeded (>100 links)');
    }
    if (path === 'query' && request?.query?.type === 'Decision') {
      return { items: [makeDecision(decMany), makeDecision(decOne)] };
    }
    if (path === 'services/read_object') {
      return { item: makeDecision(request.object.id) };
    }
    if (path === 'query' && request?.query?.type === 'CommunicationIntake' && request?.query?.from?.link === 'sourceIntakes') {
      assert.equal(request.query.limit, 2, 'sourceIntakes query must use limit: 2');
      if (request.query.from.object.id === decMany) {
        // Simulates a Decision linked to >100 CommunicationIntakes: paginated query returns 2 + cursor
        return {
          items: [makeIntake('ci-1'), makeIntake('ci-2')],
          cursor: 'cursor-page-2',
        };
      }
      if (request.query.from.object.id === decOne) {
        return { items: [makeIntake('ci-unique-1')] };
      }
    }
    if (path === 'services/follow_links' && request?.link === 'matchedOrganization') {
      return { items: [{ ref: { type: 'Organization', id: 'org-nova' } }] };
    }
    throw new Error(`Unexpected gateway call: ${path} ${JSON.stringify(request)}`);
  };

  const state = { pushed: {}, decisions: {} };
  const results = await pushEligibleDecisions(state, false, {
    decisionGateway,
    loadSetting: () => ({ enabled: true, after: '2026-12-08T00:00:00.000Z' }),
    nowMs,
    sendCard: async (card, binding) => {
      sentCards.push({ card, binding });
      return { messageId: 'om_card_001', chatId: 'oc_dm_sonic' };
    },
  });

  // Never called follow_links for sourceIntakes
  assert.equal(
    calls.some(c => c.path === 'services/follow_links' && c.request?.link === 'sourceIntakes'),
    false,
  );
  // Multi-linked Decision was skipped cleanly; eligible 1:1 Decision was sent
  assert.deepEqual(results, [{ id: decOne, mode: 'sent' }]);
  assert.equal(sentCards.length, 1);
  assert.equal(sentCards[0].binding.decision.id, decOne);
  assert.equal(Object.keys(state.decisions).length, 1);
});

test('pushEligibleDecisions refuses to bind when paginated query returns 1 item with truthy cursor/nextCursor (truncation guard)', async () => {
  const sentCards = [];
  const decCursor = 'dec-intake-cccc3333';
  const decNextCursor = 'dec-intake-dddd4444';

  const decisionGateway = async (path, request) => {
    if (path === 'services/read_object') {
      return { item: makeDecision(request.object.id) };
    }
    if (path === 'query' && request?.query?.from?.link === 'sourceIntakes') {
      if (request.query.from.object.id === decCursor) {
        return { items: [makeIntake('ci-c1')], cursor: 'more-items-exist' };
      }
      return { items: [makeIntake('ci-c2')], nextCursor: 'more-items-exist-2' };
    }
    throw new Error(`Unexpected call: ${path}`);
  };

  const state = { pushed: {}, decisions: {} };
  const results = await pushEligibleDecisions(state, false, {
    decisionGateway,
    explicitIds: [decCursor, decNextCursor],
    sendCard: async (card, binding) => {
      sentCards.push({ card, binding });
      return { messageId: 'om_should_not_send', chatId: 'oc_dm' };
    },
  });

  assert.deepEqual(results, []);
  assert.equal(sentCards.length, 0, 'Truncated 1-item page with cursor/nextCursor MUST NOT masquerade as 1:1');
});

test('pushEligibleDecisions isolates per-Decision errors so sibling Decisions still succeed', async () => {
  const decBroken = 'dec-intake-eeee5555';
  const decGood = 'dec-intake-ffff6666';
  const stderrLines = [];
  const origErr = console.error;
  console.error = line => stderrLines.push(String(line));

  try {
    const decisionGateway = async (path, request) => {
      if (path === 'services/read_object') {
        if (request.object.id === decBroken) {
          throw new Error('Decision Foundry HTTP 409');
        }
        return { item: makeDecision(request.object.id) };
      }
      if (path === 'query' && request?.query?.from?.link === 'sourceIntakes') {
        return { items: [makeIntake('ci-good-1')] };
      }
      throw new Error(`Unexpected call: ${path}`);
    };

    const state = { pushed: {}, decisions: {} };
    const results = await pushEligibleDecisions(state, false, {
      decisionGateway,
      explicitIds: [decBroken, decGood],
      sendCard: async () => ({ messageId: 'om_good_card', chatId: 'oc_dm_good' }),
    });

    assert.equal(results.length, 2);
    assert.equal(results[0].id, decBroken);
    assert.equal(results[0].mode, 'error');
    assert.match(results[0].error, /409/);
    assert.deepEqual(results[1], { id: decGood, mode: 'sent' });
    assert.equal(Object.keys(state.decisions).length, 1);

    assert.equal(stderrLines.length, 1);
    const logged = JSON.parse(stderrLines[0]);
    assert.equal(logged.event, 'decision_card_push_error');
    assert.equal(logged.decisionId, decBroken);
    assert.match(logged.error, /409/);
  } finally {
    console.error = origErr;
  }
});
