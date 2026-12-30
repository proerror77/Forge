#!/usr/bin/env node
// 仅供完整辅助采集成功后串行调用。这里只核实短期复用条件，发布仍须走原有全量核验。
import { createHash, createPublicKey, verify } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPinnedRelease } from './collector-receipt.mjs';
import { companyFailureCode, verifyCompanyInput } from './verify-company-input.mjs';

export const AUX_RECEIPT_SOURCES = Object.freeze({
  schedules: ['schedule-events-pipeline', 'schedule-events-csv', 'schedule_events.csv'],
  minutes: ['meeting-minutes-pipeline', 'meeting-minutes-csv', 'meeting_minutes.csv'],
  organizations: ['crm-organizations-pipeline', 'crm-org-csv', 'crm_organizations.csv'],
  persons: ['crm-persons-pipeline', 'crm-person-csv', 'crm_persons.csv'],
  assets: ['sales-assets-pipeline', 'sales-assets-csv', 'sales_assets.csv'],
});
const gateway = 'http://127.0.0.1:4780';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;

function checked(path, directory = false, restricted = false) {
  const st = lstatSync(path);
  if (realpathSync(path) !== path || st.uid !== process.getuid() || st.mode & (restricted ? 0o077 : 0o022) ||
      !(directory ? st.isDirectory() : st.isFile() && st.nlink === 1)) throw new Error('无法核实采集目录或文件');
  return st;
}

// 与 formatCsv 对齐，双引号内的换行不是行边界，成对的双引号不改变引用状态。
function rowCount(bytes) {
  let quoted = false, rows = -1;
  for (const byte of bytes) {
    if (byte === 34) quoted = !quoted;
    if (!quoted && byte === 10) rows++;
  }
  return !quoted && bytes.at(-1) === 10 ? rows : -1;
}

function currentRelease(home, source) {
  const dir = join(home, 'pipeline-receipts'), inputDir = join(home, 'pipeline-inputs');
  const signer = join(dir, 'signer'), verified = join(dir, 'verified');
  for (const path of [dir, inputDir]) checked(path, true);
  for (const path of [signer, verified]) checked(path, true, true);
  const manifest = join(signer, 'bindings.json');
  const pem = join(dir, 'collector-public.pem');
  if (checked(manifest, false, true).size > 64 * 1024 || checked(pem).size > 4096 ||
      resolve(process.env.MDN_PIPELINE_INPUT_DIR || inputDir) !== inputDir ||
      (process.env.MDN_GATEWAY_URL || gateway).replace(/\/+$/, '') !== gateway) throw new Error('采集输入绑定不符');
  const { owner, actor, ontology, release, bindings } = JSON.parse(readFileSync(manifest, 'utf8'));
  const [pipeline, connection, file] = AUX_RECEIPT_SOURCES[source];
  const inputPath = join(inputDir, file);
  const matches = bindings.filter(b => b.pipeline === pipeline);
  if (matches.length !== 1) throw new Error('采集绑定缺失或重复');
  const { pipelineId, scheduleId, definitionDigest, connectionId } = matches[0];
  if (ontology !== 'MDNCompany' || ![owner, actor].every(v => typeof v === 'string' && v.trim()) ||
      ![pipelineId, scheduleId, connectionId].every(v => typeof v === 'string' && uuid.test(v)) ||
      ![release, definitionDigest].every(v => typeof v === 'string' && digest.test(v)) ||
      matches[0].connection !== connection || matches[0].inputPath !== inputPath ||
      bindings.some(b => b !== matches[0] && (b.pipelineId === pipelineId || b.scheduleId === scheduleId ||
        b.connectionId === connectionId || b.connection === connection || b.inputPath === inputPath)))
    throw new Error('采集输入绑定不符');
  const path = join(verified, scheduleId + '.json');
  const size = checked(inputPath).size;
  if (!lstatSync(path, { throwIfNoEntry: false }) || checked(path, false, true).size > 64 * 1024) return null;
  try {
    const receipt = JSON.parse(readFileSync(path, 'utf8'));
    const { payload, signature } = receipt;
    const scope = { version: 1, owner, ontology, release, pipelineId, definitionDigest, scheduleId, actor };
    if (Object.keys(receipt).length !== 2 || Object.keys(payload).length !== 9 ||
        Object.entries(scope).some(([k, v]) => payload[k] !== v) ||
        !Array.isArray(payload.inputs) || payload.inputs.length !== 1) return null;
    const [input] = payload.inputs;
    const time = Date.parse(input.collectedAt), age = Date.now() - time;
    if (Object.keys(input).length !== 5 || input.connectionId !== connectionId || input.complete !== true ||
        !Number.isSafeInteger(input.rows) || input.rows < 0 || new Date(time).toISOString() !== input.collectedAt ||
        age < 0 || age >= 6 * 3600_000 || size > 25 * 1024 * 1024) return null;
    const bytes = readFileSync(inputPath);
    if (createHash('sha256').update(bytes).digest('hex') !== input.contentSha256 || rowCount(bytes) !== input.rows)
      return null;
    const publicPem = readFileSync(pem, 'utf8');
    if (!publicPem.startsWith('-----BEGIN PUBLIC KEY-----')) return null;
    const key = createPublicKey(publicPem);
    // 两层固定字段集合无交叠，按同一 UTF-16 排序序列化，与 collector-receipt 一致。
    const keys = Object.keys({ ...payload, ...input }).sort();
    const proof = Buffer.from(signature, 'base64');
    if (key.asymmetricKeyType === 'ed25519' && proof.length === 64 && proof.toString('base64') === signature &&
        verify(null, Buffer.from(JSON.stringify(payload, keys)), key, proof)) return release;
  } catch {
    // 不接受格式错误或损坏的旧凭证，转入原生完整核验。
  }
  return null;
}

export async function verifyAuxReceipts(requestedSources = Object.keys(AUX_RECEIPT_SOURCES)) {
  const home = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const result = {};
  let pinned;
  for (const source of requestedSources) {
    try {
      let release = currentRelease(home, source);
      if (release && pinned !== release) {
        await checkPinnedRelease(gateway, release);
        pinned = release;
        // 等待后重读清单、输入和回执。两项均命中时只查一次严格健康，不跨真实采集复用。
        if (currentRelease(home, source) !== pinned) release = null;
      }
      if (release) {
        result[source] = 'current';
        continue;
      }
      pinned = undefined;
      await verifyCompanyInput([source, '--publish']);
      result[source] = 'published';
    } catch (err) {
      pinned = undefined;
      result[source] = companyFailureCode(err);
    }
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) process.exitCode = 1;
  else {
    const result = await verifyAuxReceipts();
    console.log(JSON.stringify(result));
    if (Object.values(result).some(status => !['current', 'published'].includes(status))) process.exitCode = 1;
  }
}
