import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { FIELD_AUTHORITY } from '../implementation.mjs';
import * as extractor from './extract-pipeline-inputs.mjs';

const live = (type, id, properties = {}) => ({ ref: { type, id }, revision: 2, properties: { id, name: id, ...properties } });

// 这两个文件经 D1 管道写回 CrmOrganizationSource / CrmPersonSource。字段权威上线后这两个数据源的字段
// 取最新值：写回 MDN 登记的对象，会让抽取之后、管道运行之前的 MDN 修改被旧值盖掉。
test('CRM 回写只导出 CRM 来源的组织和联系人', () => {
  const orgs = extractor.crmOrganizationRows([
    live('Organization', 'org-acc_1', { sourceId: '1' }),
    live('Organization', 'org-par_2', { sourceId: '2' }),
    live('Organization', 'org-mandonothing'),
  ]);
  assert.deepEqual(orgs.map(row => row.id), ['org-acc_1', 'org-par_2']);
  assert.equal(orgs[0].externalId, 'crm:1');

  const persons = extractor.crmPersonRows([live('Person', 'person-con_1', { sourceId: '1' }), live('Person', 'person-sonic')]);
  assert.deepEqual(persons.map(row => row.id), ['person-con_1']);
});

test('CRM 回写判定 CRM 对象的前缀与字段权威规则一致', () => {
  assert.deepEqual(extractor.CRM_ORGANIZATION_ID_PREFIXES, FIELD_AUTHORITY.Organization.sourceObject.idPrefixes);
  assert.deepEqual(extractor.CRM_PERSON_ID_PREFIXES, FIELD_AUTHORITY.Person.sourceObject.idPrefixes);
});

test('CRM 抽取命令成功退出，摘要与回写文件行数一致', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mdn-crm-extract-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const objects = {
    Organization: [live('Organization', 'org-acc_1'), live('Organization', 'org-manual')],
    Person: [live('Person', 'person-con_1'), live('Person', 'person-con_2'), live('Person', 'person-manual')],
    CommunicationIntake: [],
  };
  const gateway = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/ontology/query') {
      response.writeHead(404).end();
      return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const { query } = JSON.parse(body);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items: objects[query.type] }));
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => new Promise(resolve => gateway.close(resolve)));

  const script = fileURLToPath(new URL('./extract-pipeline-inputs.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [script, '--crm-only'], {
    timeout: 10_000,
    env: {
      MDN_GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`,
      MDN_PIPELINE_INPUT_DIR: directory,
      FOUNDRY_DEV_TOKEN: 'synthetic-extractor-token',
    },
  });
  const receipt = JSON.parse(stdout);
  assert.equal(receipt.status, 'extracted');
  assert.equal(receipt.channelCapture.skipped, true);
  for (const [name, expectedRows] of [['crm_organizations', 1], ['crm_persons', 2]]) {
    const path = join(directory, `${name}.csv`);
    assert.deepEqual(receipt.files[name], { path, rows: expectedRows });
    const csv = await readFile(path, 'utf8');
    assert.equal(csv.trimEnd().split('\n').length - 1, expectedRows);
    assert.doesNotMatch(csv, /(?:org|person)-manual/);
  }
});

test('comm_intake 抽取按 (channel, sourceId) 去重，商机建档改变 projectKey 时不再重复入账', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mdn-comm-dedupe-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const existingIntake = live('CommunicationIntake', 'comm-in-old-chint-id', {
    name: '孩子与笔记 · feishu_im',
    channel: 'feishu_im',
    triageState: 'ingested',
    relationshipClass: 'internal',
    projectKey: 'feishu-im-general-old',
    peerLabel: '孩子与笔记',
    peerFingerprint: 'peer-0123456789abcdef',
    topicSummary: '正泰集团AI转型交流',
    sourceSystem: 'feishu_im',
    sourceId: 'feishu-im-c7a9833599af-b9bb95eea12b',
    occurredAt: '2026-12-21T01:44:00.000Z',
  });
  const objects = { Organization: [], Person: [], CommunicationIntake: [existingIntake] };
  const fetcher = async (url, init) => {
    const body = JSON.parse(init?.body || '{}');
    const payload = { items: objects[body.query.type] ?? [] };
    return {
      ok: true,
      status: 200,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    };
  };
  const receipt = await extractor.extractPipelineInputs({
    gatewayUrl: 'http://127.0.0.1:4780',
    token: 'synthetic-token',
    outputDir: directory,
    triggerPipelines: false,
    fetcher,
    collectAndIngestFn: async () => ({
      plannedPayloads: [
        {
          // Same (channel, sourceId) as existingIntake, but projectKey changed after Opportunity creation
          input: {
            channel: 'feishu_im',
            sourceId: 'feishu-im-c7a9833599af-b9bb95eea12b',
            projectKey: 'opp-chint-ai-transformation-20261221',
            name: '孩子与笔记 · feishu_im',
            relationshipClass: 'lead',
            sellerSide: true,
            actionableSales: true,
            confidence: 85,
            peerLabel: '孩子与笔记',
            peerFingerprint: 'peer-0123456789abcdef',
            topicSummary: '正泰集团AI转型交流',
            occurredAt: '2026-12-21T01:44:00.000Z',
          },
        },
        {
          // Brand new message (should be added once, even if duplicated in plannedPayloads)
          input: {
            channel: 'feishu_im',
            sourceId: 'feishu-im-brand-new-001',
            projectKey: 'intake-new-a',
            name: '孩子与笔记 · feishu_im',
            relationshipClass: 'lead',
            sellerSide: true,
            actionableSales: false,
            confidence: 80,
            peerLabel: '孩子与笔记',
            peerFingerprint: 'peer-0123456789abcdef',
            topicSummary: '发来产品介绍并约元旦后沟通',
            occurredAt: '2026-12-22T05:30:00.000Z',
          },
        },
        {
          input: {
            channel: 'feishu_im',
            sourceId: 'feishu-im-brand-new-001',
            projectKey: 'intake-new-b',
            name: '孩子与笔记 · feishu_im',
            relationshipClass: 'lead',
            sellerSide: true,
            actionableSales: false,
            confidence: 80,
            peerLabel: '孩子与笔记',
            peerFingerprint: 'peer-0123456789abcdef',
            topicSummary: '发来产品介绍并约元旦后沟通',
            occurredAt: '2026-12-22T05:30:00.000Z',
          },
        },
      ],
    }),
  });
  assert.equal(receipt.files.comm_intake.newlyExtracted, 1);
  assert.equal(receipt.files.comm_intake.rows, 2);
});
