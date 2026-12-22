import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const graceMinutes = 30;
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
  // 与原生 dueAt 一致，非零的毫秒以下部分向上取整。
  return Date.parse(end) + (/\.\d{3}\d*[1-9]\d*(?:Z|[+-])/.test(end) ? 1 : 0);
}

// 旧引擎仅预览。旧作业即使拿着已批准的冻结配置也不能与原生时钟并行写入。
export async function scanEventClock(client, { apply = false, now = Date.now() } = {}) {
  if (apply) throw new Error('日程补偿写入已停用，仅可预览，自动完结请使用原生 dueAt');
  if (!Number.isFinite(now)) throw new Error('日程扫描时间无效');
  const release = await client.release();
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
  await client.expectRelease(release);
  return result;
}
