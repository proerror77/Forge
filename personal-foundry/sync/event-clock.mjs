import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const graceMinutes = 30;
const ruleName = 'ConfirmedEventAutoCompleteRule';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function readEvents(client, id) {
  const rows = new Map(), cursors = new Set();
  let cursor;
  for (let page = 0; page < 100; page++) {
    const query = { type: 'Event', select: ['id', 'window', 'status'], limit: 100,
      ...(id ? { where: { id } } : {}), ...(cursor ? { cursor } : {}) };
    const { status, data } = await client.call('/ontology/query', { query });
    if (status !== 200 || !Array.isArray(data?.items)) throw new Error('日程读取不完整');
    for (const row of data.items) {
      const { ref, revision, properties } = row;
      if (ref?.type !== 'Event' || !ref.id || ref.id !== properties?.id || (id && ref.id !== id) ||
          !Number.isSafeInteger(revision) || revision < 1 || !properties.status) throw new Error('日程标识或版本无效');
      if (rows.has(ref.id) && !isDeepStrictEqual(rows.get(ref.id), row)) throw new Error('日程分页期间发生变化');
      rows.set(ref.id, row);
    }
    cursor = data.cursor ?? data.nextCursor;
    if (cursor == null) return rows;
    if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || !data.items.length) throw new Error('日程游标异常');
    cursors.add(cursor);
  }
  throw new Error('日程扫描未完成');
}

function endTime(row) {
  const end = row.properties.window?.endAt;
  if (typeof end !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(end) || !Number.isFinite(Date.parse(end))) {
    throw new Error('活动结束时间缺失或无时区');
  }
  return Date.parse(end);
}

async function checkRule(client) {
  const rules = await client.service('rules');
  if (!Array.isArray(rules?.items) || rules.hasMore !== false ||
      rules.items.some(r => (r.name === ruleName || (r.process?.type === 'EventStatusLog' &&
        r.process.to === 'confirmed' && (r.workflow || r.effect))) && r.enabled !== false)) {
    throw new Error('旧日程触发仍生效或规则范围不完整');
  }
}

// 只从现役 Event 重新计算到期时间。无持久化的待办副本，改期和取消自然失效。
export async function scanEventClock(client, { apply = false, now = Date.now() } = {}) {
  if (!Number.isFinite(now) || (apply && now > Date.now())) throw new Error('日程扫描时间无效');
  const release = await client.release();
  if (apply) await checkRule(client);
  const rows = await readEvents(client);
  const due = [], review = [];
  let nextDue = Infinity;
  for (const row of rows.values()) {
    if (row.properties.status === 'proposed') {
      if (endTime(row) <= now) review.push(digest([row.ref.id, row.revision]).slice(0, 16));
      continue;
    }
    if (row.properties.status !== 'confirmed') continue;
    const dueAt = endTime(row) + graceMinutes * 60_000;
    if (dueAt <= now) due.push(row);
    else nextDue = Math.min(nextDue, dueAt);
  }
  const result = { candidateCount: due.length, completed: 0, invalidated: 0, proposedForReview: review,
    nextDueAt: Number.isFinite(nextDue) ? new Date(nextDue).toISOString() : null, verified: [] };
  if (apply) {
    for (const before of due) {
      const { ref, revision } = before;
      const current = (await readEvents(client, ref.id)).get(ref.id);
      if (!current || current.revision !== revision || current.properties.status !== 'confirmed' ||
          !isDeepStrictEqual(current.properties.window, before.properties.window)) {
        result.invalidated++;
        continue;
      }
      await client.expectRelease(release);
      const requestId = 'event-clock-' + digest([release, ref.id, revision, endTime(current)]);
      // 不传 referenceTime，动作由服务端时钟和 expectedRevision 双重校验。
      const receipt = await client.action('CompleteEventIfPast', requestId,
        { event: ref, expectedRevision: revision, graceMinutes });
      if (receipt?.type !== 'Event' || receipt.id !== ref.id) throw new Error('日程动作回执与目标不符');
      const after = (await readEvents(client, ref.id)).get(ref.id);
      if (after?.properties.status !== 'completed' || after.revision !== revision + 1 ||
          !isDeepStrictEqual(after.properties.window, current.properties.window)) {
        throw new Error('日程完结未获对象版本和状态确认');
      }
      result.verified.push({ requestId, revision: after.revision });
      result.completed++;
    }
  }
  await client.expectRelease(release);
  return result;
}
