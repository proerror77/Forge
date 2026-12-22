#!/usr/bin/env node
// Standalone, offline candidate builder. It never mutates the shared snapshot,
// checkpoints, routing decisions or either Ontology.
import {
  lstatSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const state = join(process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'), 'state');
const defaultSnapshot = join(state, 'unified-channel-cache.json');
const format = 'wechat-backfill-v1';
const usage = `node wechat-backfill.mjs [--snapshot FILE] [--source FILE ...] [--since ISO] [--until ISO]
                        [--stage] [--output FILE]
默认只读，检查最近 72 小时。来源为统一快照 JSON 或每行一条消息的 JSONL。
JSONL 字段 rawKey、id、occurredAt（带时区）、direction（inbound/outbound）、text，可选 sender、senderId。
--stage 仅累积本地候选，默认 state/wechat-backfill/candidates.json，不会写账本或发送消息。`;

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/i.test(value)) return NaN;
  const date = value.slice(0, 10);
  const day = Date.parse(date);
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) return NaN;
  return Date.parse(value);
}

function coverage(snapshot, now) {
  const meta = snapshot?.channelMeta?.wechat;
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
  const age = now - (snapshot?.generatedAtMs ?? timestamp(snapshot?.generatedAt));
  const expired = !Number.isFinite(age) || age < 0 || age > 30 * 60_000;
  const unknownShardCount = Array.isArray(meta?.unknownShards) ? meta.unknownShards.length : null;
  const staleChatCount = count(meta?.staleChatCount);
  const ftsFailureCount = count(meta?.ftsFailureCount);
  const gap = !snapshot || expired || snapshot.channelStatus?.wechat !== 'ok' || !meta ||
    meta.stale !== false || !!(unknownShardCount || staleChatCount || meta.staleChats?.length || ftsFailureCount);
  return { gap, expired, unknownShardCount, staleChatCount, ftsFailureCount, checkedChatCount: count(meta?.checkedChatCount) };
}

function* entries(file) {
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim();
  if (!raw) return;
  let data;
  try { data = JSON.parse(raw); } catch {
    for (const line of raw.split(/\r?\n/)) if (line.trim()) yield JSON.parse(line);
    return;
  }
  if (data?.rawKey) { yield data; return; } // single-line JSONL
  if (!Array.isArray(data?.channels?.wechat)) throw new Error('invalid source');
  for (const chat of data.channels.wechat) {
    if (!Array.isArray(chat?.messages)) throw new Error('invalid messages');
    for (const message of chat.messages) yield { ...message, rawKey: chat.rawKey };
  }
}

function normalize(m) {
  const id = typeof m?.id === 'string' ? m.id.trim() : Number.isSafeInteger(m?.id) ? String(m.id) : '';
  const ms = timestamp(m?.occurredAt);
  if (!id || /^(0+|summary|undefined|null)$/i.test(id) || m.fromSessionSummary || m.preview || m.isPreview ||
      !Number.isFinite(ms) || !['inbound', 'outbound'].includes(m.direction) ||
      typeof m.text !== 'string' || !m.text.trim()) return null;
  const clean = s => typeof s === 'string' ? s.trim() : '';
  return { id, occurredAt: new Date(ms).toISOString(), direction: m.direction, text: m.text.trim(),
    sender: clean(m.sender), senderId: clean(m.senderId) };
}

const identity = (key, m) => JSON.stringify([key, m.id]);
const content = (key, m) => JSON.stringify([key, m.occurredAt, m.direction, m.text]);

function collect(known, previous, sources, since, until, report) {
  const ids = new Map(), bodies = new Set(), pending = new Map(), conflicts = new Set();
  for (const chat of [...known.values(), ...previous]) {
    for (const msg of chat.messages) {
      const m = normalize(msg);
      if (!m) continue;
      ids.set(identity(chat.rawKey, m), content(chat.rawKey, m));
      bodies.add(content(chat.rawKey, m));
    }
  }
  for (const file of sources) {
    for (const row of entries(file)) {
      const key = row?.rawKey;
      if (!known.has(key)) { report.unknownChat++; continue; }
      const m = normalize(row);
      if (!m) { report.invalid++; continue; }
      const ms = Date.parse(m.occurredAt);
      if (ms < since || ms > until) { report.outsideWindow++; continue; }
      const id = identity(key, m), body = content(key, m);
      const prior = ids.get(id) ?? pending.get(id)?.body;
      if (prior !== undefined && prior !== body) conflicts.add(id);
      if (conflicts.has(id)) { pending.delete(id); report.conflicts++; continue; }
      if (prior !== undefined) {
        pending.get(id)?.files.add(file);
        report.duplicates++;
        continue;
      }
      pending.set(id, { key, m, body, files: new Set([file]) });
    }
  }

  const result = new Map(previous.map(chat => [chat.rawKey, chat]));
  // Prefer the export with the most distinct IDs per identical body. An ID
  // present in two files still counts in both, regardless of source order.
  const counts = new Map(), origin = new Map();
  for (const { body, files } of pending.values()) {
    if (!counts.has(body)) counts.set(body, new Map());
    const group = counts.get(body);
    for (const file of files) {
      const n = (group.get(file) ?? 0) + 1;
      group.set(file, n);
      const best = origin.get(body);
      if (!best || n > group.get(best) || (n === group.get(best) && file < best)) origin.set(body, file);
    }
  }
  for (const { key, m, body, files } of pending.values()) {
    if (bodies.has(body) || !files.has(origin.get(body))) {
      report.ambiguous++;
      continue;
    }
    const { rawSourceRef, peerName, peerIds, subject, isGroup, automated } = known.get(key);
    const messages = result.get(key)?.messages ?? [];
    messages.push(m);
    result.set(key, { channel: 'wechat', rawKey: key, rawSourceRef: rawSourceRef ?? key.slice(3),
      peerName, peerIds, subject, isGroup, automated, messages });
    report.candidates++;
  }
  for (const chat of result.values()) {
    chat.messages.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || a.id.localeCompare(b.id));
    chat.occurredAt = chat.messages.at(-1).occurredAt;
    chat.direction = chat.messages.some(m => m.direction === 'inbound') ? 'inbound' : 'outbound';
  }
  return { format, channels: { wechat: [...result.values()] } };
}

function readPrevious(output, inputs) {
  const stat = lstatSync(output, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) throw new Error('unsafe output');
  for (const input of inputs) {
    const src = statSync(input, { throwIfNoEntry: false });
    if (src?.dev === stat.dev && src.ino === stat.ino) throw new Error('input collision');
  }
  const data = JSON.parse(readFileSync(output, 'utf8'));
  const chats = data?.channels?.wechat;
  if (data?.format !== format || !Array.isArray(chats) ||
      chats.some(c => c?.channel !== 'wechat' || !c.rawKey?.startsWith('wx:') ||
        !Array.isArray(c.messages) || !c.messages.length || c.messages.some(m => !normalize(m))) ||
      new Set(chats.map(c => c.rawKey)).size !== chats.length) throw new Error('invalid queue');
  return chats;
}

export function runBackfill(argv, now = Date.now()) {
  const { values } = parseArgs({ args: argv, options: {
    snapshot: { type: 'string', default: defaultSnapshot },
    output: { type: 'string', default: join(state, 'wechat-backfill', 'candidates.json') },
    source: { type: 'string', multiple: true, default: [] },
    since: { type: 'string' }, until: { type: 'string' }, stage: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) return usage;
  const until = values.until === undefined ? now : timestamp(values.until);
  const since = values.since === undefined ? until - 72 * 3600_000 : timestamp(values.since);
  if (!(since <= until && until <= now)) throw new Error('invalid time range');
  const snapshot = resolve(values.snapshot), output = resolve(values.output);
  const sources = [...new Set(values.source.map(f => resolve(f)))];
  const inputs = [resolve(defaultSnapshot), snapshot, ...sources];
  if (inputs.includes(output)) throw new Error('input collision');
  const current = statSync(snapshot, { throwIfNoEntry: false }) ? JSON.parse(readFileSync(snapshot, 'utf8')) : null;
  const status = coverage(current, now);
  const report = { status: 'waiting_snapshot', coverage: status, candidates: 0, staged: 0,
    invalid: 0, outsideWindow: 0, unknownChat: 0, duplicates: 0, ambiguous: 0, conflicts: 0 };
  const chats = current?.channels?.wechat;
  if (!Array.isArray(chats)) { status.gap = true; return report; }
  if (!status.gap) return { ...report, status: 'healthy' };
  const known = new Map(chats.filter(c => /^wx:.+/.test(c?.rawKey) && Array.isArray(c.messages)).map(c => [c.rawKey, c]));
  if (!known.size) return report;
  if (known.size !== chats.length) throw new Error('ambiguous snapshot');
  if (!sources.length) return { ...report, status: 'waiting_source' };

  // Serialize the whole read/merge/rename. Never take over an existing lock.
  const lock = output + '.lock';
  if (values.stage) {
    mkdirSync(dirname(output), { recursive: true, mode: 0o700 });
    mkdirSync(lock, { mode: 0o700 });
  }
  try {
    const previous = readPrevious(output, inputs);
    const queue = collect(known, previous, sources, since, until, report);
    if (!report.candidates) return { ...report, status: 'no_change' };
    if (!values.stage) return { ...report, status: 'preview' };
    const temp = output + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify(queue) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temp, output);
    } finally {
      rmSync(temp, { force: true });
    }
    return { ...report, status: 'staged', staged: report.candidates };
  } finally {
    if (values.stage) rmdirSync(lock);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const result = runBackfill(process.argv.slice(2));
    console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
  } catch {
    // JSON parser and filesystem exceptions can include plaintext messages and paths.
    console.error(JSON.stringify({ status: 'error', message: '请检查时窗、快照、来源格式、输出权限和并发锁' }));
    process.exitCode = 1;
  }
}
