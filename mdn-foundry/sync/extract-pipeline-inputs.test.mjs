import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { FIELD_AUTHORITY } from '../implementation.mjs';
import { makePeerFingerprint } from './collect-comm-intake.mjs';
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
  const { stdout } = await promisify(execFile)(process.execPath, [script, '--crm-only', '--no-trigger'], {
    timeout: 10_000,
    env: {
      HOME: directory,
      MDN_COMPANY_HOME: directory,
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

test('采集命令遇到 504 或构建成功但隔离数据时保留回执，非零退出且不重放写入', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mdn-crm-trigger-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const names = ['crm-organizations-pipeline', 'crm-persons-pipeline', 'comm-intake-pipeline'];
  const writes = [];
  let intakeResult;
  const gateway = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/ontology/query') return response.end('{"items":[]}');
    if (request.url === '/ontology/services/list_pipelines') {
      return response.end(JSON.stringify({ items: names.map(name => ({ name, id: name, version: '1.0.0' })) }));
    }
    if (request.url === '/ontology/services/run_pipeline') {
      const { pipelineId } = JSON.parse(body);
      writes.push(pipelineId);
      if (pipelineId === 'comm-intake-pipeline') {
        if (intakeResult) return response.end(JSON.stringify(intakeResult));
        response.writeHead(504).end('{"error":"gateway timeout"}');
        return;
      }
      return response.end('{"id":"build-1","state":"succeeded"}');
    }
    response.writeHead(404).end();
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => new Promise(resolve => gateway.close(resolve)));
  const script = fileURLToPath(new URL('./extract-pipeline-inputs.mjs', import.meta.url));
  const run = () => promisify(execFile)(process.execPath, [script, '--crm-only', '--force-trigger'], {
    timeout: 15_000,
    env: {
      HOME: directory,
      MDN_COMPANY_HOME: directory,
      MDN_GATEWAY_URL: `http://127.0.0.1:${gateway.address().port}`,
      MDN_PIPELINE_INPUT_DIR: directory,
      FOUNDRY_DEV_TOKEN: 'synthetic-extractor-token',
    },
  });
  await assert.rejects(run(), error => {
    assert.equal(error.code, 1);
    const { pipelineTrigger } = JSON.parse(error.stdout);
    assert.equal(pipelineTrigger.status, 'partial');
    assert.equal(pipelineTrigger.errors[0].stage, 'run_pipeline');
    assert.match(pipelineTrigger.errors[0].message, /504/);
    return true;
  });
  assert.deepEqual(writes.splice(0), names);

  intakeResult = { id: 'build-quarantined', state: 'succeeded', inputRows: 1801, emittedRows: 1408, quarantinedRows: 393 };
  await assert.rejects(run(), error => {
    assert.equal(error.code, 1);
    const { pipelineTrigger } = JSON.parse(error.stdout);
    assert.equal(pipelineTrigger.status, 'partial');
    assert.equal(pipelineTrigger.errors.length, 1);
    const [issue] = pipelineTrigger.errors;
    assert.equal(issue.pipeline, 'comm-intake-pipeline');
    assert.equal(issue.buildId, intakeResult.id);
    assert.equal(issue.quarantinedRows, 393);
    assert.equal(pipelineTrigger.triggered.at(-1).buildStatus, 'succeeded');
    assert.equal(pipelineTrigger.triggered.at(-1).emittedRows, 1408);
    return true;
  });
  assert.deepEqual(writes.splice(0), names);

  intakeResult = { id: 'build-ok', state: 'succeeded', quarantinedRows: 0 };
  const { stdout } = await run();
  assert.equal(JSON.parse(stdout).pipelineTrigger.status, 'ok');
  assert.deepEqual(writes, names);
});

test('读取遇到 5xx 允许一次重试，分页循环时保留上次快照', async (t) => {
  const outputDir = await mkdtemp(join(tmpdir(), 'mdn-crm-pages-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  let calls = 0;
  const fetcher = async (_url, { body, signal }) => {
    assert.ok(signal instanceof AbortSignal);
    const { query } = JSON.parse(body);
    if (query.type !== 'Organization') return Response.json({ items: [] });
    calls++;
    if (calls === 1) return new Response(null, { status: 503 });
    return Response.json({ items: [live('Organization', 'org-acc_1')], nextCursor: 'loop' });
  };
  await assert.rejects(extractor.extractPipelineInputs({
    token: 'synthetic-extractor-token', fetcher, outputDir, crmOnly: true, triggerPipelines: false,
  }), /incomplete pagination/);
  assert.equal(calls, 3);
  await assert.rejects(readFile(join(outputDir, 'crm_organizations.csv')), { code: 'ENOENT' });
});

test('网关重启 38 秒只重读 Organization 当前页，持续 502 保留上次快照', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const outputDir = await mkdtemp(join(tmpdir(), 'mdn-restart-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const file = join(outputDir, 'crm_organizations.csv');
  const local = 'http://127.0.0.1:4780';
  for (const [gatewayUrl, recover] of [
    [local, true], [local, false], ['http://127.0.0.1:4781', false], ['https://mock.invalid', false],
  ]) {
    await writeFile(file, 'prior');
    const started = Date.now(), times = [], bodies = [];
    let firstPages = 0;
    const fetcher = async (url, { body }) => {
      assert.ok(url.endsWith('/ontology/query'));
      const { type, cursor } = JSON.parse(body).query;
      if (type !== 'Organization') return Response.json({ items: [] });
      if (!cursor) {
        firstPages++;
        return Response.json({ items: [live(type, 'org-acc_1')], nextCursor: 'next' });
      }
      assert.equal(cursor, 'next');
      times.push(Date.now() - started);
      if (recover && times.at(-1) >= 38_000) return Response.json({ items: [live(type, 'org-acc_2')] });
      const response = new Response('unavailable', { status: 502 });
      bodies.push(response);
      return response;
    };
    const result = extractor.extractPipelineInputs({
      token: 'synthetic', homeDir: outputDir, gatewayUrl, outputDir, fetcher, crmOnly: true, triggerPipelines: false,
    });
    const delays = gatewayUrl === local ? [400, 3_600, 8_000, 14_000, 16_000] : [400];
    for (const delay of delays) {
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(delay);
    }
    if (recover) assert.equal((await result).files.crm_organizations.rows, 2);
    else {
      await assert.rejects(result, /Organization.*HTTP 502/);
      assert.equal(await readFile(file, 'utf8'), 'prior');
    }
    assert.equal(firstPages, 1);
    assert.deepEqual(times, gatewayUrl === local ? [0, 400, 4_000, 12_000, 26_000, 42_000] : [0, 400]);
    assert.ok(bodies.every(res => res.bodyUsed));
  }
});

test('通讯记录读取超时只重试一次，后续 503 不再重放', async t => {
  const limits = [];
  const original = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => { limits.push(ms); return original(ms); });
  const outputDir = await mkdtemp(join(tmpdir(), 'mdn-intake-timeout-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const opts = { token: 'synthetic', outputDir, crmOnly: true, triggerPipelines: false };
  for (const status of [503, 200]) {
    const calls = [];
    const fetcher = async (_url, { body }) => {
      if (JSON.parse(body).query.type !== 'CommunicationIntake') return Response.json({ items: [] });
      calls.push(body);
      if (calls.length === 1) throw new DOMException('timeout', 'TimeoutError');
      return Response.json({ items: [] }, { status });
    };
    const result = extractor.extractPipelineInputs({ ...opts, fetcher });
    if (status === 503) await assert.rejects(result, /HTTP 503/);
    else await result;
    assert.equal(calls.length, 2);
    assert.equal(calls[0], calls[1]);
  }
  assert.ok(limits.includes(120_000));
  assert.ok(limits.includes(270_000));
});

test('分页响应体超时只重读当前页，通讯扫描与 CRM 扫描分开', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'mdn-body-timeout-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const attempts = [];
  let finished = 0;
  const fetcher = async (_url, { body }) => {
    const { query } = JSON.parse(body);
    if (query.type !== 'Organization') {
      if (query.type === 'CommunicationIntake') assert.equal(finished, 1);
      return Response.json({ items: [] });
    }
    attempts.push(query.cursor);
    if (!query.cursor) return Response.json({ items: [live('Organization', 'org-acc_1')], nextCursor: 'c' });
    if (attempts.length === 2) return {
      ok: true, status: 200, async json() { throw new DOMException('body', 'TimeoutError'); },
    };
    finished++;
    return Response.json({ items: [live('Organization', 'org-acc_2')] });
  };
  const report = await extractor.extractPipelineInputs({
    token: 'synthetic', outputDir, fetcher, crmOnly: true, triggerPipelines: false,
  });
  assert.deepEqual(attempts, [undefined, 'c', 'c']);
  assert.equal(report.files.crm_organizations.rows, 2);
});

test('重复抽取旧快照只遮盖本人指定的私人微信归档记录四个字段', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'wechat-redact-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const overridesPath = join(outputDir, 'rules.json');
  const peer = 'wx:group@chatroom';
  const raw = {
    channel: 'wechat', sourceSystem: 'wechat', triageState: 'archived_noise',
    peerFingerprint: makePeerFingerprint('wechat', peer),
    name: '旧标题', peerLabel: '旧群名', topicSummary: '旧正文', triageReason: '旧原因',
    sourceId: 'stable-id', sourceVersion: 'stable-version', matchedOrganizationId: 'org-1',
  };
  const items = [
    {}, { channel: 'gmail' }, { sourceSystem: 'other' }, { sourceSystem: undefined },
    { triageState: 'ingested' }, { peerFingerprint: makePeerFingerprint('wechat', 'wx:other') },
    { peerFingerprint: makePeerFingerprint('wechat', 'wx:mixed') }, {},
  ].map((props, i) => live('CommunicationIntake', 'comm-in-' + i, { ...raw, ...props }));
  const cloudCsvPath = join(outputDir, 'comm_intake.csv');
  const csvPath = join(outputDir, 'comm_intake_wechat.csv');
  const opts = {
    outputDir, overridesPath, token: 'synthetic', triggerPipelines: false, crmOnly: true,
    fetcher: async (_url, { body }) => Response.json({
      items: JSON.parse(body).query.type === 'CommunicationIntake' ? items : [],
    }),
  };
  await writeFile(overridesPath, '{}');
  await extractor.extractPipelineInputs(opts);
  const originalCloud = await readFile(cloudCsvPath, 'utf8');
  const original = await readFile(csvPath, 'utf8');
  const [header, first, ...rest] = original.split('\n');
  const expected = [header, first.replace('旧标题', '微信私人群聊（已遮盖）')
    .replace('旧群名', '私人群聊').replace('旧正文', '【个人群聊，已按本人要求遮盖正文】')
    .replace('旧原因', '本人确认属于个人群聊，不纳入公司业务'), ...rest].join('\n');
  const redactIntakeIds = items.slice(0, -1).map(row => row.ref.id);
  await writeFile(overridesPath, JSON.stringify({
    [peer]: { wechatScope: 'personal', redactIntakeIds },
    'wx:mixed': { wechatScope: 'mixed', redactIntakeIds },
  }));
  for (const crmOnly of [true, false]) {
    await extractor.extractPipelineInputs({ ...opts, crmOnly, channels: ['gmail'],
      collectAndIngestFn: async () => ({ plannedPayloads: [] }) });
    assert.equal(await readFile(csvPath, 'utf8'), expected);
    assert.equal(await readFile(cloudCsvPath, 'utf8'), originalCloud);
  }
  await writeFile(overridesPath, JSON.stringify({ [peer]: { wechatScope: 'personal', redactIntakeIds: 'all' } }));
  await assert.rejects(extractor.extractPipelineInputs(opts), /invalid_wechat_redaction_ids/);
  assert.equal(await readFile(csvPath, 'utf8'), expected);
  assert.equal(await readFile(cloudCsvPath, 'utf8'), originalCloud);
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
