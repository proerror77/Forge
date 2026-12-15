import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runBackfill } from './wechat-backfill.mjs';

const now = Date.parse('2026-12-15T00:00:00Z');
const msg = (id, fields = {}) => ({ id, text: 'private-text-' + id, direction: 'inbound',
  occurredAt: '2026-12-14T16:00:00Z', senderId: 'private-sender', ...fields });
const chat = (messages, rawKey = 'wx:alice') => ({ rawKey, peerName: 'local', messages });
const snapshot = (meta = { stale: true }) => ({
  generatedAtMs: now, channelMeta: { wechat: meta }, channelStatus: { wechat: 'ok' },
  channels: { wechat: [chat([msg('old')]), chat([], 'wx:bob')] },
});
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-backfill-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'output.json');
  const write = (file, obj) => {
    const path = join(dir, file);
    writeFileSync(path, typeof obj === 'string' ? obj : JSON.stringify(obj), { mode: 0o600 });
    return path;
  };
  const current = write('snapshot.json', snapshot());
  const source = write('source', { channels: { wechat: [chat([msg('new')])] } });
  const args = ['--snapshot', current, '--output', output];
  const run = (...flags) => runBackfill([...args, ...flags], now);
  return { write, args, run, output, current, source };
}

test('missing snapshot, healthy cache and partial source give distinct read-only receipts', t => {
  const { run, current, write, output, source } = setup(t);
  rmSync(current);
  assert.equal(run('--stage', '--source', source).status, 'waiting_snapshot');
  write('snapshot.json', snapshot({ stale: false }));
  assert.equal(run('--stage', '--source', source).status, 'healthy');
  for (const field of [{ staleChatCount: 25 }, { ftsFailureCount: 1 }, { unknownShards: ['db'] }, { staleChats: [{}] }]) {
    write('snapshot.json', snapshot({ stale: false, ...field }));
    const result = run();
    assert.equal(result.status, 'waiting_source');
    assert.equal(result.coverage.staleChatCount, field.staleChatCount ?? null);
  }
  write('snapshot.json', { ...snapshot({ stale: false }), generatedAtMs: now - 31 * 60000 });
  assert.equal(run().coverage.expired, true);
  write('snapshot.json', { ...snapshot({ stale: false }), channelStatus: { wechat: 'failed' } });
  assert.equal(run().coverage.gap, true);
  assert.equal(existsSync(output), false);
});

test('offline staging deduplicates against snapshot, multiple sources and previous queue', t => {
  const { write, run, current, output } = setup(t);
  const original = readFileSync(current);
  const a = write('a.json', { channels: { wechat: [{ ...chat([msg('old'), msg('n1'), msg('n2', { text: msg('n1').text })]),
    peerName: 'not trusted', isGroup: true }] } });
  const b = write('b.jsonl', [msg('n1'), msg('alias', { text: msg('n1').text }),
    msg('n1', { rawKey: 'wx:bob' }), msg('ignored', { rawKey: 'wx:unknown' })]
    .map(m => JSON.stringify({ rawKey: 'wx:alice', ...m })).join('\n'));
  const sources = ['--source', a, '--source', b];
  const preview = run(...sources);
  assert.equal(preview.status, 'preview');
  assert.equal(preview.duplicates, 2);
  assert.equal(preview.ambiguous, 1);
  assert.equal(preview.unknownChat, 1);
  assert.equal(preview.candidates, 3);
  assert.doesNotMatch(JSON.stringify(preview), /alice|bob|private/);
  assert.equal(existsSync(output), false);
  assert.equal(run(...sources, '--stage').staged, 3);
  const bytes = readFileSync(output);
  assert.equal(statSync(output).mode & 0o777, 0o600);
  const chats = JSON.parse(bytes).channels.wechat;
  assert.equal(chats[0].peerName, 'local');
  assert.deepEqual(chats[0].messages.map(m => m.id), ['n1', 'n2']);
  assert.equal(run('--stage', ...sources).status, 'no_change');
  assert.deepEqual(readFileSync(output), bytes);
  const c = write('c.jsonl', { rawKey: 'wx:alice', ...msg('prior', { occurredAt: '2026-12-14T15:00:00Z' }) });
  assert.equal(run('--stage', '--source', c).staged, 1);
  assert.deepEqual(JSON.parse(readFileSync(output)).channels.wechat[0].messages.map(m => m.id), ['prior', 'n1', 'n2']);
  assert.deepEqual(readFileSync(current), original);
});

test('invalid, preview, conflicting ID, unknown and out-of-window messages cannot be staged', t => {
  const { write, run, output } = setup(t);
  const file = write('source.json', { channels: { wechat: [chat([
    msg('p', { preview: true }), msg('q', { isPreview: true }), msg('0'), msg('summary'), msg('x', { fromSessionSummary: true }), msg('missing', { occurredAt: null }),
    msg('empty', { text: ' ' }), msg('invalid', { direction: 'other' }), msg('d'), msg('d', { text: 'conflict' }),
    msg('past', { occurredAt: '2026-12-01T00:00:00Z' }), msg('future', { occurredAt: '2026-12-16T00:00:00Z' }),
  ])] } });
  const result = run('--source', file, '--stage');
  assert.equal(result.invalid, 8);
  assert.equal(result.conflicts, 1);
  assert.equal(result.outsideWindow, 2);
  assert.equal(result.staged, 0);
  assert.equal(existsSync(output), false);
  assert.throws(() => run('--since', 'invalid'));
});

test('protects original files, symlinks, busy queue and private input errors', t => {
  const { run, args, write, source, output, current } = setup(t);
  for (const path of [source, current]) {
    assert.throws(() => runBackfill(['--snapshot', current, '--output', path, '--source', source, '--stage'], now));
  }
  const stage = () => run('--stage', '--source', source);
  mkdirSync(output + '.lock');
  assert.throws(stage);
  rmSync(output + '.lock', { recursive: true });
  symlinkSync(source, output);
  assert.throws(stage);
  rmSync(output);
  write('output.json', { keep: true });
  assert.throws(stage);
  assert.deepEqual(JSON.parse(readFileSync(output)), { keep: true });
  rmSync(output);
  const bad = write('bad.jsonl', '{"message":"private-text" broken}');
  const script = fileURLToPath(new URL('./wechat-backfill.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, ...args, '--stage', '--source', source, '--source', bad], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr + result.stdout, /private-text|bad.jsonl/);
  assert.equal(existsSync(output), false);
});

test('overlapping exports preserve two genuine same-second replies in either order', t => {
  const { write, run, output } = setup(t);
  const one = msg('1'), two = msg('2', { text: one.text });
  const a = write('a.json', { channels: { wechat: [chat([one, two])] } });
  const b = write('b.json', { channels: { wechat: [chat([one])] } });
  for (const [first, second] of [[a, b], [b, a]]) {
    const result = run('--source', first, '--source', second, '--stage');
    assert.equal(result.staged, 2);
    assert.equal(result.ambiguous, 0);
    assert.deepEqual(JSON.parse(readFileSync(output)).channels.wechat[0].messages.map(m => m.id), ['1', '2']);
    rmSync(output);
  }
});
