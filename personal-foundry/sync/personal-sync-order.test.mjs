import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePersonalSync } from './sync-personal-life.mjs';

function fixture({ apply = true, failAt } = {}) {
  const calls = [];
  const pipelineRows = {
    contactIdentities: [{ id: 'cid' }],
    interactions: [{ id: 'wx' }, { id: 'excluded' }],
    evidences: [{ id: 'evidence' }, { id: 'quarantined' }],
  };
  const read = async name => {
    calls.push(name);
    await Promise.resolve();
    if (failAt === name) throw new Error('gateway timeout');
    calls.push('done:' + name);
    return [];
  };
  const options = {
    pipelineRows,
    opts: { apply, personalHomeDir: '/fixture' },
    companyCtx: { orgNames: ['Example'] },
    client: { evaluateFunction: read, queryAll: read, action: () => assert.fail('unexpected action') },
    async ingest(_service, name, rows, opts) {
      assert.equal(rows, pipelineRows[name]);
      assert.deepEqual(opts, { inputDir: '/fixture/pipeline-inputs', companyOrgNames: ['Example'] });
      await Promise.resolve();
      calls.push('persisted:' + name);
      return {
        pipeline: name,
        excludedIds: name === 'interactions' ? ['excluded'] : [],
        quarantinedIds: name === 'evidences' ? ['quarantined'] : [],
      };
    },
  };
  return { calls, options, pipelineRows };
}

const persisted = ['persisted:contactIdentities', 'persisted:interactions', 'persisted:evidences'];

test('portfolio timeout leaves filtered source rows persisted and stops the remaining sync', async () => {
  const { calls, options, pipelineRows } = fixture({ failAt: 'GetActiveMattersPortfolio' });
  await assert.rejects(preparePersonalSync(options), /gateway timeout/);
  assert.deepEqual(calls, [...persisted, 'GetActiveMattersPortfolio']);
  assert.deepEqual(pipelineRows.interactions, [{ id: 'wx' }]);
  assert.deepEqual(pipelineRows.evidences, [{ id: 'evidence' }]);
});

test('dry run never persists, and the portfolio finishes before other scans', async () => {
  const { calls, options, pipelineRows } = fixture({ apply: false });
  const result = await preparePersonalSync(options);
  assert.equal(result.pipelineIngestion, undefined);
  assert.equal(calls.some(call => call.startsWith('persisted:')), false);
  assert.equal(pipelineRows.interactions.length, 2);
  assert.deepEqual(calls.slice(0, 2), ['GetActiveMattersPortfolio', 'done:GetActiveMattersPortfolio']);
  assert.ok(calls.includes('Task') && calls.includes('Matter'));
});

test('apply retains all pipeline receipts and refuses incomplete closed-item scans', async () => {
  const { calls, options } = fixture();
  const { pipelineIngestion } = await preparePersonalSync(options);
  assert.deepEqual(Object.keys(pipelineIngestion), ['contactIdentities', 'interactions', 'evidences']);
  assert.deepEqual(calls.slice(0, 5), [...persisted, 'GetActiveMattersPortfolio', 'done:GetActiveMattersPortfolio']);
  for (const failAt of ['Matter', 'Task']) {
    await assert.rejects(preparePersonalSync(fixture({ failAt }).options), /gateway timeout/);
  }
});
