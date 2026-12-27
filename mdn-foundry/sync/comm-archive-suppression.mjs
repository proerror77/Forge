import { createHash } from 'node:crypto';
import { constants, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const domain = 'MDNCompany';
const version = 1;
const codeDir = dirname(fileURLToPath(import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
const idKey = id => hash(JSON.stringify([domain, 'id', id]));
const sourceKey = (channel, sourceId) => hash(JSON.stringify([domain, 'source', channel, sourceId]));
const encode = value => JSON.stringify(value) + '\n';
const validHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const validText = value => typeof value === 'string' && value && value === value.trim();

function check(ok) {
  if (!ok) throw new Error('invalid_comm_archive');
}

// 固定序列化，同时校验排序、字段、重复键和摘要；清单不保存来源、正文或人员信息。
function serialize(entries) {
  check(Array.isArray(entries) && entries.length > 0);
  const sources = new Set();
  let previous = '';
  const ledger = encode({ version, domain, entries: entries.map(({ idHash, sourceHash }) => {
    check(validHash(idHash) && validHash(sourceHash) && idHash > previous && !sources.has(sourceHash));
    previous = idHash;
    sources.add(sourceHash);
    return { idHash, sourceHash };
  }) });
  const anchor = encode({ version, domain, count: entries.length, sha256: hash(ledger) });
  const marker = encode({ version, domain, anchorSha256: hash(anchor) });
  return { ledger, anchor, marker };
}

// 由归档操作方在核对业务关联后离线生成，采集器始终只读。
export function buildSuppressionFiles(rows) {
  return serialize(rows.map(({ id, channel, sourceId }) => {
    check(validText(id) && validText(sourceId) && ['wechat', 'feishu_im', 'feishu_mail', 'gmail'].includes(channel));
    return { idHash: idKey(id), sourceHash: sourceKey(channel, sourceId) };
  }).sort((a, b) => a.idHash < b.idHash ? -1 : a.idHash > b.idHash ? 1 : 0));
}

function guard(fn) {
  try {
    return fn();
  } catch {
    // 文件系统、JSON 错误可能含路径或原文。
    throw new Error('invalid_comm_archive');
  }
}

function privatePath(path, directory) {
  const stat = lstatSync(path, { bigint: true });
  check(stat.uid === BigInt(process.getuid()) && realpathSync(path) === path);
  check(directory ? stat.isDirectory() && (stat.mode & 0o7777n) === 0o700n
    : stat.isFile() && stat.nlink === 1n && (stat.mode & 0o7777n) === 0o600n);
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':');
}

export function loadArchiveSuppression(homeDir) {
  const home = resolve(homeDir ?? (process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company')));
  const state = join(home, 'state');
  const directory = join(state, 'comm-intake-archive');
  const ledger = join(directory, 'ledger.json');
  const anchor = join(state, 'comm-intake-archive.anchor.json');
  const marker = join(codeDir, 'comm-intake-archive.required.json');

  // 部署标记独立于状态目录，单独丢失任一端均禁止恢复写入。
  const fingerprint = () => guard(() => {
    if (![marker, anchor, directory].some(path => lstatSync(path, { throwIfNoEntry: false }))) return null;
    for (const dir of [home, state, directory, codeDir]) privatePath(dir, true);
    return [ledger, anchor, marker].map(path => privatePath(path, false)).join('|');
  });
  const initial = fingerprint();
  const assertCurrent = () => check(fingerprint() === initial);
  if (!initial) return { active: false, assertCurrent, existing: () => false, planned: () => false, source: () => false };

  const entries = guard(() => {
    const read = path => readFileSync(path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK });
    const bytes = read(ledger);
    const rows = JSON.parse(bytes).entries;
    const expected = serialize(rows);
    check(bytes.equals(Buffer.from(expected.ledger)) && read(anchor).equals(Buffer.from(expected.anchor))
      && read(marker).equals(Buffer.from(expected.marker)));
    assertCurrent();
    return rows;
  });
  const ids = new Map(entries.map(row => [row.idHash, row.sourceHash]));
  const sources = new Set(ids.values());
  const source = (channel, sourceId) => sources.has(sourceKey(channel, sourceId));
  function existing(obj) {
    const p = obj?.properties ?? {};
    const ref = obj?.ref;
    const id = String(p.id ?? '').trim();
    const channel = String(p.channel ?? '').trim();
    const sourceId = String(p.sourceId ?? '').trim();
    const key = sourceKey(channel, sourceId);
    const expected = ids.get(idKey(id));
    if (!expected && !ids.has(idKey(String(ref?.id ?? '').trim())) && !sources.has(key)) return false;
    // 已恢复、改绑、关联业务或换了投影 ID 的对象必须先人工核对。
    if (expected !== key || p.id !== id || ref?.id !== id || (ref.type && ref.type !== 'CommunicationIntake')
        || p.channel !== channel || p.sourceId !== sourceId || p.triageState !== 'archived_noise'
        || p.matchedOrganizationId || p.matchedOpportunityId || p.actionableSales === true
        || (p.resultObjectType && p.resultObjectType !== 'none')
        || (p.resultObjectId && p.resultObjectId !== 'none')) {
      throw new Error('comm_archive_reconciliation_required');
    }
    return true;
  }
  function planned(input) {
    const { channel, sourceId, projectKey } = input;
    if (!validText(channel) || !validText(sourceId) || !validText(projectKey)) {
      throw new Error('comm_archive_reconciliation_required');
    }
    const id = 'comm-in-' + hash(JSON.stringify([channel, sourceId, projectKey]));
    const expected = ids.get(idKey(id));
    if (expected && expected !== sourceKey(channel, sourceId)) throw new Error('comm_archive_reconciliation_required');
    if (!source(channel, sourceId)) return false;
    if (input.matchedOrganization || input.matchedOpportunity || input.matchedOrganizationId
        || input.matchedOpportunityId || input.actionableSales === true || input.proposedNextAction
        || ['existing_client', 'delivery_issue'].includes(input.relationshipClass)) {
      throw new Error('comm_archive_reconciliation_required');
    }
    return true;
  }
  return { active: true, assertCurrent, existing, planned, source };
}
