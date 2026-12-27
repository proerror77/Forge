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
        state: 'applied',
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

test('任一流回执未完成时不允许召回与后续动作', async () => {
  for (const state of ['pending_indexer', 'previewed', 'skipped_empty', undefined]) {
    const { calls, options } = fixture();
    const ingest = options.ingest;
    options.ingest = async (...args) => {
      const result = await ingest(...args);
      if (args[1] === 'evidences') result.state = state;
      return result;
    };
    await assert.rejects(preparePersonalSync(options), /回执/);
    assert.deepEqual(calls, persisted);
  }
});

test('已排除全部输入的空流不会阻断其他已确认的流', async () => {
  const { options, pipelineRows } = fixture();
  const ingest = options.ingest;
  options.ingest = (...args) => args[1] === 'evidences'
    ? { state: 'skipped_empty', submitted: 0, excludedIds: ['evidence', 'quarantined'], quarantinedIds: [] }
    : ingest(...args);
  await preparePersonalSync(options);
  assert.deepEqual(pipelineRows.evidences, []);
});
