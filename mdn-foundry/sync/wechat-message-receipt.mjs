// Offline comparison. A snapshot occurrence is not evidence of classification,
// an Ontology write or even full source coverage.
import { createHash } from 'node:crypto';

const hash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
function requireInput(condition, reason) {
  // Never include a source value in an exception or receipt.
  if (!condition) throw new Error('wechat_receipt_' + reason);
}

function timestamp(value) {
  requireInput(typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10), 'timestamp');
  return Date.parse(value);
}

function indexChats(items, start, end) {
  requireInput(Array.isArray(items), 'conversations');
  const out = new Map();
  for (const c of items) {
    const key = c?.rawKey;
    requireInput(c?.channel === 'wechat' && typeof c.rawSourceRef === 'string' &&
      key === 'wx:' + c.rawSourceRef && /^wx:[^\s]+$/u.test(key) &&
      c.isGroup === key.endsWith('@chatroom') && !out.has(key) &&
      Array.isArray(c.messages) && c.messages.length > 0, 'conversation');
    const ids = new Set();
    let previous = start;
    const rows = c.messages.map(m => {
      requireInput((typeof m?.id === 'string' || Number.isSafeInteger(m?.id)) &&
        !/^(?:0+|summary|msg|null|undefined)?$/i.test(String(m.id).trim()) &&
        !ids.has(String(m.id)) && typeof m.text === 'string' && m.text.trim() &&
        !m.fromSessionSummary && !m.preview && !m.previewOnly && !m.isPreview &&
        ['inbound', 'outbound'].includes(m.direction), 'message');
      const at = timestamp(m.occurredAt);
      requireInput(at >= previous && at <= end, 'window_or_order');
      previous = at;
      const id = String(m.id);
      ids.add(id);
      // A group author cannot be inferred from the conversation itself.
      const sender = c.isGroup && m.direction === 'inbound' ? m.senderId || m.sender : '';
      requireInput(typeof sender === 'string' && (!c.isGroup || m.direction === 'outbound' ||
        sender.trim()), 'sender');
      return { id, at, signature: hash([at, m.direction, sender, m.text]) };
    });
    out.set(key, rows);
  }
  return out;
}

// Reserve exact IDs before matching alternate reader IDs. Take one occurrence
// per remaining record in reverse order, never collapse equal messages to a set.
function match(raw, published) {
  const positions = new Map(raw.map((row, i) => [row.id, i]));
  const matched = new Set();
  const missing = [];
  for (const row of published) {
    const pos = positions.get(row.id);
    if (pos === undefined) missing.push(row);
    else {
      requireInput(raw[pos].signature === row.signature, 'id_conflict');
      matched.add(pos);
    }
  }
  const available = new Map();
  raw.forEach((row, i) => {
    if (matched.has(i)) return;
    if (!available.has(row.signature)) available.set(row.signature, []);
    available.get(row.signature).push(i);
  });
  for (const row of missing) {
    const pos = available.get(row.signature)?.pop();
    requireInput(pos !== undefined, 'published_only_message');
    matched.add(pos);
  }
  return { matched, alternateIds: missing.length };
}

export function buildWechatMessageReceipt({ raw, snapshot, overrides, publishedLimit }) {
  const meta = snapshot?.channelMeta?.wechat;
  const owner = meta?.daemonSearch?.ownerFingerprint;
  requireInput(snapshot?.source === 'mdn-company-comm-intake' && snapshot.version === 1 &&
    ['ok', 'partial'].includes(snapshot.channelStatus?.wechat) &&
    typeof owner === 'string' && /^peer-[a-f0-9]{16}$/.test(owner) &&
    raw?.meta?.daemonSearch?.ownerFingerprint === owner, 'account_or_source');
  const end = timestamp(snapshot.generatedAt);
  requireInput(timestamp(raw.nowIso) === end && Number.isSafeInteger(raw.startMs) &&
    Number.isFinite(snapshot.windowHours) && snapshot.windowHours > 0 &&
    raw.startMs === end - snapshot.windowHours * 3600000, 'window');
  requireInput(overrides && typeof overrides === 'object' && !Array.isArray(overrides) &&
    Number.isSafeInteger(publishedLimit) && publishedLimit > 0, 'policy_or_limit');
  const captured = indexChats(raw.items, raw.startMs, end);
  const shared = indexChats(snapshot.channels?.wechat, raw.startMs, end);
  requireInput(captured.size && [...shared.keys()].every(k => captured.has(k)), 'conversation_set');
  const rows = [], peers = [];
  const counts = { published: 0, mixed_policy: 0, ordered_suffix_limit: 0, unexplained: 0 };
  for (const [key, source] of captured) {
    const scope = overrides[key]?.wechatScope;
    const claim = snapshot.companyRoutedRawKeys?.[key];
    requireInput(scope === undefined || ['mixed', 'personal'].includes(scope), 'invalid_scope');
    requireInput(!claim || (!scope && claim.channel === 'wechat' && claim.rawKey === key), 'route_conflict');
    const route = scope ?? (claim ? 'company' : 'unclaimed');
    const published = shared.get(key) ?? [];
    requireInput(route !== 'mixed' || !published.length, 'mixed_published');
    const { matched, alternateIds } = match(source, published);
    const offset = source.length - published.length;
    // A matching count alone does not establish a top-N cutoff. Require an
    // ordered suffix and a strict time boundary, even with reader-specific IDs.
    const cutoff = offset > 0 && published.length === publishedLimit &&
      source[offset - 1].at < source[offset].at &&
      published.every((m, i) => matched.has(offset + i) && m.signature === source[offset + i].signature);
    const peerHash = hash([owner, key]);
    peers.push({ peerHash, route, captured: source.length, published: published.length,
      alternateIds, orderedSuffixLimit: cutoff ? publishedLimit : null });
    source.forEach((m, index) => {
      const reason = matched.has(index) ? 'published' : route === 'mixed' ? 'mixed_policy'
        : cutoff ? 'ordered_suffix_limit' : 'unexplained';
      counts[reason]++;
      rows.push({ messageHash: hash([owner, key, m.id]), peerHash, index, route, reason });
    });
  }
  return { counts, peers, rows };
}
