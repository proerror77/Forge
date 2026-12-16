// 仅暂存候选安装包。发布、临时授权和一次性 Action 调用沿用常驻实例的管理流程。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const actionName = 'RedactWechatBackfillEvidence';
const sha = text => createHash('sha256').update(text).digest('hex');

export function reviewedEvidence(rows, approvalDigest) {
  assert(Array.isArray(rows) && rows.length === 152 && sha(JSON.stringify(rows)) === approvalDigest,
    '审批范围或清单内容已改变');
  const evidence = rows.filter(r => r.type === 'Evidence');
  const intake = rows.filter(r => r.type === 'CommunicationIntake');
  assert.equal(evidence.length, 142);
  assert.equal(intake.length, 10);
  assert(intake.every(r => r.peerFingerprint && r.peerFingerprint === intake[0].peerFingerprint));
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
  assert.equal(new Set(evidence.map(r => r.sourceId)).size, evidence.length);
  for (const r of evidence) {
    assert.deepEqual(Object.keys(r).sort(), ['digest', 'id', 'revision', 'sourceId', 'sourceVersion', 'type']);
    assert(/^wx-backfill-[a-f0-9]{36}$/.test(r.id) && r.revision === 1 && typeof r.sourceId === 'string' &&
      r.sourceId.length > 0 && /^[a-f0-9]{64}$/.test(r.digest) && /^[a-f0-9]{64}$/.test(r.sourceVersion));
  }
  return evidence;
}

// 随安装包内联。本函数只能依赖参数、全局内建对象和安装包已导入的 createHash。
export function redactBatch({ manifest }, context, expected) {
  const hash = text => createHash('sha256').update(text).digest('hex');
  if (context.directAction !== true || context.scenarioEvaluation || context.objects?.model?.scenario ||
      context.principal?.clientId !== 'sonic-operator' || typeof manifest !== 'string' || hash(manifest) !== expected) {
    throw new Error('仅允许本机操作者直接执行已核准的固定清单');
  }
  const rows = JSON.parse(manifest);
  const ref = id => ({ type: 'Evidence', id });
  return context.edit(ref(rows[0].id), async graph => {
    for (const r of rows) {
      const row = await graph.read(ref(r.id));
      const p = row.properties;
      if (row.revision !== r.revision || p.id !== r.id || p.kind !== 'internal_verification' ||
          p.sourceSystem !== 'wechat' || p.sourceId !== r.sourceId || p.sourceVersion !== r.sourceVersion ||
          p.sourceRef !== 'wechat-backfill://' + r.id || p.confirmationState !== 'provisional' ||
          !p.notes || hash(JSON.stringify([p.notes])) !== r.digest) {
        throw new Error('补录凭证与核准内容不符，停止纠错');
      }
    }
    const updatedAt = new Date().toISOString();
    for (const r of rows) {
      await graph.edit(ref(r.id), r.revision, { notes: '【个人群聊，已按本人要求遮盖正文】', updatedAt });
    }
  });
}

export async function stage(engine, base, path, approvalDigest, output) {
  const reviewed = reviewedEvidence(JSON.parse(await readFile(path, 'utf8')), approvalDigest);
  const expected = sha(JSON.stringify(reviewed));
  const from = file => import(pathToFileURL(resolve(engine, file)).href);
  const { loadInstallation } = await from('packages/runtime/installation.js');
  const { Ontology } = await from('packages/ontology/model.js');
  const file = resolve(base, 'installation.json');
  const original = await loadInstallation(file);
  const doc = structuredClone(original.model.document);
  assert.equal(doc.id, 'MDNCompany');
  assert.equal(doc.version, '0.8.4');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(manifest.implementation.file, 'implementation.mjs');
  assert.equal(manifest.definition, 'ontology.json');
  const source = await readFile(resolve(base, 'implementation.mjs'), 'utf8');
  assert.equal(sha(source), manifest.implementation.sha256);
  assert.equal(original.model.digest, manifest.definitionDigest);
  const anchor = "    ['DismissCommunicationIntake', dismissCommunicationIntake],";
  assert.equal(source.split(anchor).length, 2);
  const implementation = source.replace(anchor, anchor +
    "\n    ['" + actionName + "', (input, context) => redactBatch(input, context, '" + expected + "')],") +
    '\n' + redactBatch.toString() + '\n';
  doc.version = '0.8.5-privacy.' + expected.slice(0, 12);
  const parameters = { type: 'object', properties: { manifest: { type: 'string',
    minLength: JSON.stringify(reviewed).length, maxLength: JSON.stringify(reviewed).length } },
    required: ['manifest'], additionalProperties: false };
  for (const types of [doc.functionTypes, doc.actionTypes]) {
    assert(!types.some(t => t.apiName === actionName));
    const template = structuredClone(types.find(t => t.apiName === 'DismissCommunicationIntake'));
    Object.assign(template, { apiName: actionName, description: '遮盖已核准的私人微信群历史补录正文，保留凭证及关联', parameters });
    if (types === doc.actionTypes) {
      Object.assign(template, { function: actionName, objectParameters: {} });
    }
    types.push(template);
  }
  const model = new Ontology(doc);
  const bundle = { format: 'eigos-ontology-package-v1', ontology: doc.id, version: doc.version,
    digest: model.digest, document: model.document };
  manifest.definitionDigest = model.digest;
  manifest.implementation.sha256 = sha(implementation);
  await mkdir(output, { mode: 0o700 });
  for (const [name, data] of Object.entries({
    'implementation.mjs': implementation, 'ontology.json': bundle, 'installation.json': manifest,
  })) {
    await writeFile(resolve(output, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 });
  }
  const staged = await loadInstallation(resolve(output, 'installation.json'));
  assert.equal(staged.model.digest, model.digest);
  return { version: doc.version, action: actionName, count: reviewed.length, digest: model.digest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.argv.length, 7, '请传入引擎目录、原安装目录、清单、批准摘要和新暂存目录');
  console.log(JSON.stringify(await stage(...process.argv.slice(2))));
}
