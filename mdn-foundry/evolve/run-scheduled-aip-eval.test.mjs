import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isStaleTrialEvidenceConflict,
  runFoundryEvalSuites,
} from './run-scheduled-aip-eval.mjs';

test('isStaleTrialEvidenceConflict matches only HTTP 409 Trial evidence changed conflicts', () => {
  assert.equal(
    isStaleTrialEvidenceConflict(
      new Error('POST http://127.0.0.1:4780/ontology/services/run_evaluation_suite HTTP 409: {"status":409,"error":"Trial evidence changed; refresh the case","code":"CONFLICT"}'),
    ),
    true,
  );
  assert.equal(
    isStaleTrialEvidenceConflict(
      new Error('POST http://127.0.0.1:4780/ontology/services/run_evaluation_suite HTTP 409: {"status":409,"error":"Pinned Solution trial failed a business check"}'),
    ),
    false,
  );
  assert.equal(
    isStaleTrialEvidenceConflict(new Error('HTTP 500: Trial evidence changed; refresh the case')),
    false,
  );
});

test('runFoundryEvalSuites refreshes MDN_SEO_GEO_Evaluation_Suite once via POST /ontology/query with nextCursor pagination and re-runs refreshed revision', async () => {
  const seoSuiteId = '4115d2d4-2593-4917-ad15-8f446e232343';
  const q4SuiteId = '0b734520-4243-4f82-bfe6-3bdb9ac83ad5';
  const machinerySet = '16f87d88-1a12-41cc-a947-87bca738437a';
  let currentSeoRev = 13;
  const savedPayloads = [];
  const runCalls = [];

  const jsonReqFn = async (method, url, token, body) => {
    assert.equal(method, 'POST');
    assert.equal(token, 'tok-company-test-1234567890');
    if (url.endsWith('/ontology/query')) {
      const q = body?.query;
      assert.ok(q && typeof q === 'object', 'Expected { query } envelope on POST /ontology/query');
      if (q.type === 'WebPage') {
        if (!q.cursor) {
          return {
            items: [{ ref: { type: 'WebPage', id: 'page-en-about' }, revision: 9, properties: {} }],
            nextCursor: 'cursor-page-2',
          };
        }
        assert.equal(q.cursor, 'cursor-page-2');
        return {
          items: [{ ref: { type: 'WebPage', id: 'page-en-home' }, revision: 42, properties: {} }],
          nextCursor: null,
        };
      }
      const byType = {
        Organization: [{ ref: { type: 'Organization', id: 'org-mandonothing' }, revision: 1, properties: {} }],
        Person: [{ ref: { type: 'Person', id: 'person-sonic' }, revision: 2, properties: {} }],
        Project: [{ ref: { type: 'Project', id: 'proj-mdn-website-growth' }, revision: 1, properties: { dataScope: 'company_internal' } }],
        BuyerIntentCluster: [
          { ref: { type: 'BuyerIntentCluster', id: 'intent-Z99' }, revision: 1, properties: {} },
          { ref: { type: 'BuyerIntentCluster', id: 'intent-A01' }, revision: 1, properties: {} },
        ],
      };
      return { items: byType[q.type] ?? [], nextCursor: null };
    }
    const svc = url.split('/ontology/services/')[1];
    if (svc === 'evaluation_suites') {
      return {
        suites: [
          { id: q4SuiteId, name: 'MDN_Q4_Operating_Plan_Evaluation_Suite', revision: 17, machinerySet: 'cdb1adee-bb7b-49b7-800c-fbb95cd810ab' },
          { id: seoSuiteId, name: 'MDN_SEO_GEO_Evaluation_Suite', revision: currentSeoRev, machinerySet },
        ],
      };
    }
    if (svc === 'run_evaluation_suite') {
      runCalls.push({ id: body.id, revision: body.revision });
      if (body.id === q4SuiteId) {
        return { run: 'run-q4-17', release: 'rel-1', experimentDigest: 'exp-q4', summary: [{ rejected: 0 }] };
      }
      if (body.id === seoSuiteId && body.revision === 13) {
        throw new Error(
          `POST ${url} HTTP 409: {"status":409,"error":"Trial evidence changed; refresh the case","code":"CONFLICT"}`,
        );
      }
      if (body.id === seoSuiteId && body.revision === 14) {
        return { run: 'run-seo-14', release: 'rel-1', experimentDigest: 'exp-seo-14', summary: [{ rejected: 0 }] };
      }
      throw new Error(`Unexpected run_evaluation_suite payload: ${JSON.stringify(body)}`);
    }
    if (svc === 'evaluation_cases_from_set') {
      assert.equal(body.set, machinerySet);
      return {
        cases: [
          {
            name: 'hyp-1',
            inputs: { focalHypothesis: { type: 'GrowthHypothesis', id: 'hyp-202612-pr38' } },
            evidence: [{ object: { type: 'GrowthHypothesis', id: 'hyp-202612-pr38' }, revision: 4 }],
          },
        ],
      };
    }
    if (svc === 'save_evaluation_suite') {
      savedPayloads.push(body);
      currentSeoRev = body.revision + 1;
      return { id: body.id, revision: currentSeoRev };
    }
    throw new Error(`Unexpected service ${svc}`);
  };

  const results = await runFoundryEvalSuites(
    'MDNCompany',
    'http://127.0.0.1:4780',
    'tok-company-test-1234567890',
    { jsonReqFn, retryDelayMs: 1 },
  );

  assert.equal(results.length, 2);
  assert.equal(results[0].name, 'MDN_Q4_Operating_Plan_Evaluation_Suite');
  assert.equal(results[0].passed, true);
  assert.equal(results[0].revision, 17);

  assert.equal(results[1].name, 'MDN_SEO_GEO_Evaluation_Suite');
  assert.equal(results[1].passed, true);
  assert.equal(results[1].revision, 14);
  assert.equal(results[1].evidenceRefreshedFromRevision, 13);
  assert.equal(results[1].runId, 'run-seo-14');

  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0].machinerySet, machinerySet);
  assert.deepEqual(savedPayloads[0].trial.cases[0].inputs.sampleCluster, {
    type: 'BuyerIntentCluster',
    id: 'intent-A01',
  });
  const homeEv = savedPayloads[0].trial.cases[0].evidence.find(e => e.object.id === 'page-en-home');
  assert.deepEqual(homeEv, { object: { type: 'WebPage', id: 'page-en-home' }, revision: 42 });
  assert.deepEqual(runCalls, [
    { id: q4SuiteId, revision: 17 },
    { id: seoSuiteId, revision: 13 },
    { id: seoSuiteId, revision: 14 },
  ]);
});

test('runFoundryEvalSuites fails closed without auto-refreshing non-SEO suites or non-evidence 409s', async () => {
  let saveCalled = 0;
  const jsonReqFn = async (_method, url, _token, body) => {
    const svc = url.split('/ontology/services/')[1];
    if (svc === 'evaluation_suites') {
      return {
        suites: [
          { id: '0b734520-4243-4f82-bfe6-3bdb9ac83ad5', name: 'MDN_Q4_Operating_Plan_Evaluation_Suite', revision: 17 },
          { id: '4115d2d4-2593-4917-ad15-8f446e232343', name: 'MDN_SEO_GEO_Evaluation_Suite', revision: 14 },
        ],
      };
    }
    if (svc === 'run_evaluation_suite') {
      if (body.id === '0b734520-4243-4f82-bfe6-3bdb9ac83ad5') {
        throw new Error(`POST ${url} HTTP 409: {"status":409,"error":"Trial evidence changed; refresh the case"}`);
      }
      throw new Error(`POST ${url} HTTP 409: {"status":409,"error":"Pinned Solution trial failed a business check"}`);
    }
    if (svc === 'save_evaluation_suite') {
      saveCalled += 1;
      return { id: body.id, revision: body.revision + 1 };
    }
    throw new Error(`Unexpected service ${svc}`);
  };

  const results = await runFoundryEvalSuites(
    'MDNCompany',
    'http://127.0.0.1:4780',
    'tok-company-test-1234567890',
    { jsonReqFn, retryDelayMs: 1 },
  );

  assert.equal(saveCalled, 0);
  assert.equal(results.length, 2);
  assert.equal(results[0].passed, false);
  assert.match(results[0].error, /Trial evidence changed/);
  assert.equal(results[1].passed, false);
  assert.match(results[1].error, /Pinned Solution trial failed/);
});

test('runFoundryEvalSuites refreshes at most once if refreshed revision still returns 409 Trial evidence changed', async () => {
  let saveCalls = 0;
  let runCalls = 0;
  const jsonReqFn = async (_method, url, _token, body) => {
    if (url.endsWith('/ontology/query')) {
      const q = body?.query;
      const byType = {
        Organization: [{ ref: { type: 'Organization', id: 'org-mandonothing' }, revision: 1, properties: {} }],
        Person: [{ ref: { type: 'Person', id: 'person-sonic' }, revision: 2, properties: {} }],
        Project: [{ ref: { type: 'Project', id: 'proj-mdn-website-growth' }, revision: 1, properties: {} }],
        BuyerIntentCluster: [{ ref: { type: 'BuyerIntentCluster', id: 'intent-A01' }, revision: 1, properties: {} }],
        WebPage: [{ ref: { type: 'WebPage', id: 'page-en-home' }, revision: 42, properties: {} }],
      };
      return { items: byType[q?.type] ?? [], nextCursor: null };
    }
    const svc = url.split('/ontology/services/')[1];
    if (svc === 'evaluation_suites') {
      return {
        suites: [{ id: '4115d2d4-2593-4917-ad15-8f446e232343', name: 'MDN_SEO_GEO_Evaluation_Suite', revision: 13 }],
      };
    }
    if (svc === 'run_evaluation_suite') {
      runCalls += 1;
      throw new Error(`POST ${url} HTTP 409: {"status":409,"error":"Trial evidence changed; refresh the case"}`);
    }
    if (svc === 'save_evaluation_suite') {
      saveCalls += 1;
      return { id: body.id, revision: body.revision + 1 };
    }
    throw new Error(`Unexpected service ${svc}`);
  };

  const results = await runFoundryEvalSuites(
    'MDNCompany',
    'http://127.0.0.1:4780',
    'tok-company-test-1234567890',
    { jsonReqFn, retryDelayMs: 1 },
  );

  assert.equal(saveCalls, 1);
  assert.equal(runCalls, 2);
  assert.equal(results.length, 1);
  assert.equal(results[0].passed, false);
  assert.equal(results[0].revision, 14);
  assert.equal(results[0].evidenceRefreshedFromRevision, 13);
});
