// 只归档当前补录、对账产生的脱敏事件。既有 outbox 由原投递器按原顺序重试。
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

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

const validGapDays = d => [3, 7, 30].includes(d) || (Number.isSafeInteger(d) && d > 30 && d <= 90);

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
function archive(root, event, create, binding) {
  check(/^wx-gap-\d+-(?:batch|audit|failed)-\d+$/.test(event.id));
  const dest = join(root, event.id);
  const files = { 'event.json': JSON.stringify({ sha256: hash(event), event }) + '\n' };
  if (binding) files['binding.json'] = JSON.stringify(seal({ eventHash: hash(event), binding })) + '\n';
  if (create && !stat(root)) {
    mkdirSync(root, { mode: 0o700 });
    syncDirectory(join(root, '..'));
  }
  directory(root);
  if (create && !stat(dest)) {
    const tmp = mkdtempSync(join(root, '.write-'));
    try {
      for (const [name, bytes] of Object.entries(files)) {
        writeFileSync(join(tmp, name), bytes, { mode: 0o600, flag: 'wx', flush: true });
      }
      syncDirectory(tmp);
      renameSync(tmp, dest);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  if (create) syncDirectory(root);
  for (const [name, bytes] of Object.entries(files)) check(readArchive(root, event.id, name) === bytes);
}

function readArchive(root, id, name = 'event.json') {
  check(/^wx-gap-\d+-(?:batch|audit|failed)-\d+$/.test(id));
  directory(root);
  const dest = join(root, id);
  directory(dest);
  const path = join(dest, name);
  const info = stat(path);
  check(info?.isFile() && info.nlink === 1 && info.uid === process.getuid() && (info.mode & 0o777) === 0o600);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const actual = fstatSync(fd);
    check(actual.ino === info.ino && actual.dev === info.dev && actual.nlink === 1 &&
      actual.size > 0 && actual.size <= 8192);
    return readFileSync(fd, 'utf8');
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
      !validCount(result.expired) || !validGapDays(days) ||
      ('queueCount' in batch && !validCount(batch.queueCount)) ||
      ['historySourceCount', 'inboxSourceCount', 'duplicates'].some(k => k in batch && batch[k] !== 0) ||
      ['planned', 'duplicates'].some(k => k in result && result[k] !== 0)) return null;
  return hash([days, result.expired, batch.queueCount ?? null]);
}

function unseal(record) {
  check(record?.value && record.sha256 === hash(record.value));
  const { events } = record.value;
  check(Array.isArray(events) && (record.value.phase === 'preparing' ? events.length === 0 :
    events.length >= 1 && events.length <= 2));
  return record.value;
}

function validateQueue(bytes, { staged, status }, queueCount) {
  const queue = JSON.parse(bytes);
  check(queue.format === 'wechat-backfill-v1' && Array.isArray(queue.channels?.wechat));
  let size = 0;
  for (const chat of queue.channels.wechat) {
    check(chat.channel === 'wechat' && /^wx:.+/.test(chat.rawKey) && Array.isArray(chat.messages));
    if (staged) check(chat.messages.every(m => m?.id && !m.preview && !m.isPreview && !m.fromSessionSummary &&
      typeof m.text === 'string' && m.text.trim() && Number.isFinite(Date.parse(m.occurredAt)) &&
      ['inbound', 'outbound'].includes(m.direction)));
    size += chat.messages.length;
  }
  check((queueCount === null || size === queueCount) && (!staged || staged <= size) &&
    (status !== 'staged' || staged > 0));
}

// 只保存目录、文件身份和原始字节的联合摘要。无队列也是必须一致的状态。
function queueProof(dir, details, queueCount, validate = false) {
  const { gapId, staged, status } = details;
  const identity = info => [info.dev, info.ino, info.birthtimeNs].map(String);
  try {
    for (let p = resolve(dir); p !== dirname(p); p = dirname(p)) {
      if (process.platform === 'darwin' && ['/var', '/tmp'].includes(p)) continue;
      check(!stat(p).isSymbolicLink());
    }
    directory(dir);
    const parent = identity(lstatSync(dir, { bigint: true }));
    const path = join(dir, gapId + '-candidates.json');
    const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!info) {
      check(!queueCount && !staged && status !== 'staged');
      return hash([parent, null]);
    }
    const version = file => {
      check(file.isFile() && file.nlink === 1n && file.uid === BigInt(process.getuid()) &&
        (file.mode & 0o777n) === 0o600n);
      return [...identity(file), file.size, file.ctimeNs, file.mtimeNs].join('/');
    };
    const before = version(info);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      check(version(fstatSync(fd, { bigint: true })) === before);
      const bytes = readFileSync(fd);
      check(version(lstatSync(path, { bigint: true })) === before);
      if (validate) validateQueue(bytes, details, queueCount);
      return hash([parent, identity(info), createHash('sha256').update(bytes).digest('hex')]);
    } finally { closeSync(fd); }
  } catch { return null; }
}

function preparationIds({ gapId, at }) {
  return ['batch', 'failed'].map(kind => gapId + '-' + kind + '-' + Date.parse(at));
}

function readPreparation(root, intent) {
  const [success, failure] = preparationIds(intent);
  const ids = [success, failure].filter(id => stat(join(root, id)));
  check(ids.length === 1);
  const id = ids[0];
  const { gapId, days, at, token } = intent;
  const { event } = JSON.parse(readArchive(root, id));
  const { binding } = JSON.parse(readArchive(root, id, 'binding.json')).value;
  const { queueCount, proof } = binding;
  check(binding.token === token && (queueCount === null || validCount(queueCount)) &&
    (proof === null || /^[0-9a-f]{64}$/.test(proof)));
  const details = { gapId, days, status: 'backfill_failed' };
  if (id === success) {
    const { status, completeCoverage } = event.details;
    check(['waiting_snapshot', 'waiting_source', 'staged', 'no_change', 'invalid'].includes(status) &&
      typeof completeCoverage === 'boolean');
    Object.assign(details, { status, completeCoverage });
    for (const k of batchCounts) {
      check(event.details[k] === null || validCount(event.details[k]));
      details[k] = event.details[k];
    }
  }
  const first = { type: 'BackfillRun', id, at, details };
  archive(root, first, false, { token, queueCount, proof });
  return { phase: id === success ? 'prepared' : 'recorded', events: [first], binding };
}

// 只有该批次的独立原件可证明对账结果。未决时禁止重跑以猜测已创建的条数。
function outcomeIds(batch) {
  return ['audit', 'failed'].map(kind => batch.details.gapId + '-' + kind + '-' + Date.parse(batch.at));
}

function readOutcome(root, batch) {
  const [success, failure] = outcomeIds(batch);
  const ids = [success, failure].filter(id => stat(join(root, id)));
  check(ids.length === 1);
  const id = ids[0];
  const bytes = readArchive(root, id);
  const { event } = JSON.parse(bytes);
  const { gapId, days } = batch.details;
  const details = { gapId, days };
  if (id === failure) details.status = 'reconcile_failed';
  else for (const k of [...auditCounts, 'expired']) {
    check(event.details[k] === null || validCount(event.details[k]));
    details[k] = event.details[k];
  }
  const expected = { type: 'DataReconciliation', id, at: batch.at, details };
  check(bytes === JSON.stringify({ sha256: hash(expected), event: expected }) + '\n');
  return expected;
}

// 在同一把锁内，只有 prepared 可以调用原对账。running 只能核对，recorded 只补投。
// 崩溃恢复不进行压缩或关闭缺口，后续仍按当日窗口采集并用最新证据检查恢复条件。
export async function beginAudit(dir, state, persist, now, reconcileBatch) {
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
  function rememberBatch(event, binding) {
    const { gapId, ...batch } = event.details;
    const gap = state.gap;
    if (batch.status === 'backfill_failed') {
      state.error = batch.status;
      if (gap) {
        gap.lastRun = Date.parse(event.at);
        gap.lastFailedAt = gap.lastRun;
      }
      return;
    }
    state.batch = batch;
    gap.lastRun = Date.parse(event.at);
    delete gap.lastFailedAt;
    gap.day = day(gap.lastRun);
    gap.week = Math.floor((gap.day + 3) / 7);
    if (binding.queueCount !== null) gap.candidates = Math.max(gap.candidates, binding.queueCount);
  }
  function remember(event) {
    const { gapId, days, status, ...counts } = event.details;
    if (status === 'reconcile_failed') {
      state.error = status;
      state.reconciliation = null;
    } else state.reconciliation = counts;
  }
  async function reconcile(draft, resume = false) {
    const { events, binding } = draft;
    const batch = events[0];
    check(outcomeIds(batch).every(id => !stat(join(root, id))));
    const matches = () => binding.proof === queueProof(dir, batch.details, binding.queueCount);
    if (!binding?.proof || (resume && !matches())) throw new Error('integrity_queue_unresolved');
    state.auditDraft = seal({ phase: 'running', events, binding });
    persist();
    // 意图落盘期间队列也可能变化。此时确定尚未执行，可安全退回 prepared。
    if (!matches()) {
      state.auditDraft = seal(draft);
      persist();
      throw new Error('integrity_queue_unresolved');
    }
    const { event, result } = await reconcileBatch(batch);
    events.push(event);
    remember(event);
    state.auditDraft = seal({ phase: 'recorded', events, binding });
    // 结果优先单独落盘；即使该路径失败也提交完整草稿，反向亦可从原件恢复。
    try { archive(root, event, true); }
    finally { persist(); }
    return result;
  }
  let recoveredError = null;
  if (Object.hasOwn(state, 'auditDraft')) {
    let draft = unseal(state.auditDraft);
    if (draft.phase === 'preparing') {
      check(draft.gapId === state.gap?.id && draft.at === state.lastCheckedAt &&
        validGapDays(draft.days) && typeof draft.token === 'string');
      try { draft = readPreparation(root, draft); }
      catch { throw new Error('integrity_backfill_unresolved'); }
      rememberBatch(draft.events[0], draft.binding);
      state.auditDraft = seal(draft);
      persist();
    }
    const { events, phase, binding } = draft;
    const first = events[0];
    check(first.details.gapId === state.gap?.id && first.at === state.lastCheckedAt);
    for (const e of events) archive(root, e, true, e === first ? binding : undefined);
    if (phase === 'prepared' || phase === 'running') {
      check(events.length === 1 && first.type === 'BackfillRun' && first.details.days === state.batch?.days &&
        validGapDays(first.details.days) && Date.parse(first.at) === state.gap.lastRun &&
        first.id === state.gap.id + '-batch-' + state.gap.lastRun);
      if (phase === 'prepared') await reconcile(draft, true);
      else {
        let outcome;
        try { outcome = readOutcome(root, first); }
        catch { throw new Error('integrity_reconciliation_unresolved'); }
        remember(outcome);
        events.push(outcome);
      }
    } else {
      check(phase === 'recorded' && (events.length === 2 || first.details.status === 'backfill_failed'));
    }
    recoveredError = state.error;
    flush();
    state.outbox.push(...events);
    delete state.auditDraft;
    persist();
  }
  const events = [];
  return {
    recoveredError,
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
    start(days) {
      const intent = { phase: 'preparing', gapId: state.gap.id, at: state.lastCheckedAt, days, token: randomUUID(), events };
      if (stat(root)) directory(root);
      check(preparationIds(intent).every(id => !stat(join(root, id))));
      state.auditDraft = seal(intent);
      persist();
    },
    record(event, queueCount = null) {
      const failed = event.details.status === 'backfill_failed';
      const proof = failed ? null : queueProof(dir, event.details, queueCount, true);
      const binding = { token: state.auditDraft.value.token, queueCount, proof };
      events.push(event);
      rememberBatch(event, binding);
      state.auditDraft = seal({ phase: failed ? 'recorded' : 'prepared', events, binding });
      try { archive(root, event, true, binding); }
      finally { persist(); }
    },
    reconcile: () => reconcile(state.auditDraft.value),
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
