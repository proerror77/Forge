// 只归档当前补录、对账产生的脱敏事件。既有 outbox 由原投递器按原顺序重试。
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const hour = 3_600_000;
const day = ms => Math.floor((ms + 8 * hour) / (24 * hour));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const seal = value => ({ value, sha256: hash(value) });
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const batchCounts = 'sourceCount candidates staged invalid unknownChat outsideWindow ambiguous conflicts'.split(' ');
const auditCounts = 'total verified created pending conflicts company personal invalid unknown failed'.split(' ');
const batchKeys = new Set([...batchCounts, 'completeCoverage', 'status', 'coverage', 'scopeHash', 'queuePath',
  'archiveCount', 'archiveBytes', 'archiveSkipped', 'queueCount', 'historySourceCount', 'inboxSourceCount', 'duplicates']);
const auditKeys = new Set([...auditCounts, 'expired', 'planned', 'duplicates']);
const coverageKeys = new Set(['gap', 'expired', 'checkedChatCount', 'staleChatCount', 'unknownShardCount', 'ftsFailureCount']);

function check(ok) {
  if (!ok) throw new Error('invalid_integrity_audit');
}

function directory(path) {
  const info = stat(path);
  check(info?.isDirectory() && info.uid === process.getuid() && (info.mode & 0o777) === 0o700);
}

export function syncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// 目录作为原子发布单元。重启后只接受字节完全一致的已写条目，不覆写或遍历旧审计。
function archive(root, event, create) {
  check(/^wx-gap-\d+-(?:batch|audit|failed)-\d+$/.test(event.id));
  const dest = join(root, event.id);
  const bytes = JSON.stringify({ sha256: hash(event), event }) + '\n';
  if (create && !stat(root)) {
    mkdirSync(root, { mode: 0o700 });
    syncDirectory(join(root, '..'));
  }
  directory(root);
  if (create && !stat(dest)) {
    const tmp = mkdtempSync(join(root, '.write-'));
    try {
      writeFileSync(join(tmp, 'event.json'), bytes, { mode: 0o600, flag: 'wx', flush: true });
      syncDirectory(tmp);
      renameSync(tmp, dest);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  if (create) syncDirectory(root);
  directory(dest);
  const path = join(dest, 'event.json');
  const info = stat(path);
  check(info?.isFile() && info.nlink === 1 && info.uid === process.getuid() && (info.mode & 0o777) === 0o600);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const actual = fstatSync(fd);
    check(actual.ino === info.ino && actual.dev === info.dev && actual.nlink === 1 &&
      actual.size === Buffer.byteLength(bytes) && readFileSync(fd, 'utf8') === bytes);
  } finally { closeSync(fd); }
}

// 映射到事件时会过滤未知字段、将非法计数改为 null。判空必须同时看原始返回值。
function emptyKey(batch, result, scope, days, health) {
  if (!scope || !batch || !result || batch.scopeHash !== scope || batch.status !== 'waiting_source' ||
      batch.completeCoverage !== false || ('archiveSkipped' in batch && batch.archiveSkipped !== false) ||
      !Object.keys(batch).every(k => batchKeys.has(k)) || !Object.keys(result).every(k => auditKeys.has(k)) ||
      !batch.coverage || !Object.keys(batch.coverage).every(k => coverageKeys.has(k)) ||
      health.archiveSkipped || ![...coverageKeys].every(k => batch.coverage[k] === health[k]) ||
      !validCount(health.staleChatCount) || !validCount(health.unknownShardCount) || health.ftsFailureCount !== 0 ||
      !batchCounts.every(k => batch[k] === 0) || !auditCounts.every(k => result[k] === 0) ||
      !validCount(result.expired) || ![3, 7, 30].includes(days) ||
      ('queueCount' in batch && !validCount(batch.queueCount)) ||
      ['historySourceCount', 'inboxSourceCount', 'duplicates'].some(k => k in batch && batch[k] !== 0) ||
      ['planned', 'duplicates'].some(k => k in result && result[k] !== 0)) return null;
  return hash([days, result.expired, batch.queueCount ?? null]);
}

function unseal(record) {
  check(record?.value && record.sha256 === hash(record.value));
  const { events } = record.value;
  check(Array.isArray(events) && events.length >= 1 && events.length <= 2);
  return record.value;
}

// 在 runIntegrity 的同一把锁内运行。草稿先写入原子状态，归档全部落盘并核验后才可省略中间对。
// 进程中断时，草稿按原样进入投递队列，绝不把不完整的一对当作重复空记录。
export function beginAudit(dir, state, persist, now) {
  const root = join(dir, 'audit-v1');
  let previous;
  if (Object.hasOwn(state, 'auditSeries')) {
    previous = unseal(state.auditSeries);
    check(previous.events.length === 2 && typeof previous.held === 'boolean' &&
      /^[0-9a-f]{64}$/.test(previous.key) && /^[0-9a-f]{64}$/.test(previous.scope));
    for (const e of previous.events) archive(root, e, false);
  }
  function flush() {
    if (previous?.held) state.outbox.push(...previous.events);
    delete state.auditSeries;
    previous = undefined;
  }
  if (Object.hasOwn(state, 'auditDraft')) {
    const { events } = unseal(state.auditDraft);
    for (const e of events) archive(root, e, true);
    flush();
    state.outbox.push(...events);
    delete state.auditDraft;
    persist();
  }
  const events = [];
  return {
    // 即使这次只做健康探测，范围变更、跨日、超时和错误也必须送出上一次待定尾部。
    observe(changed, scope) {
      if (!previous) return;
      const last = previous.events[0];
      const time = Date.parse(last.at);
      // 观察到的会话集合决定本段是否连续。原缺口绑定只用于原有覆盖证明，绝不改写。
      if (changed || state.error || !scope || hash(scope) !== previous.scope || !state.gap ||
          last.details.gapId !== state.gap.id || day(time) !== day(now) || now - time >= hour ||
          now < time) flush();
    },
    record(event) {
      events.push(event);
      state.auditDraft = seal({ events });
      persist();
      archive(root, event, true);
    },
    finish(batch, result, scope) {
      const first = events[0], second = events[1];
      const key = first.type === 'BackfillRun' && second?.type === 'DataReconciliation' &&
        first.at === second.at && first.details.gapId === second.details.gapId &&
        first.details.days === second.details.days
        ? emptyKey(batch, result, scope, first.details.days, state.health) : null;
      const held = !!key && key === previous?.key && now > Date.parse(previous.events[0].at);
      if (!held) {
        flush();
        state.outbox.push(...events);
      }
      if (key) state.auditSeries = seal({ events, scope: hash(scope), key, held });
      delete state.auditDraft;
    },
  };
}
