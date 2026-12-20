import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

// 这里只定位尚待核实的原文，不返回可写对象。每条线索只引用一段 Evidence。
const SELF = /^(?:我|sonic)$/i;
const UNCERTAIN = /[?？]|(?:如果|假如|要是|要不要|不去|没去|沒去|取消|昨天|刚刚|剛剛|以前|已经|已經|他说|她说|他說|她說|转发|轉發)|\b(?:if|not|had|yesterday|said|cancelled|canceled)\b/i;
const SAME_DAY_PLAN = /^我今天(?:想|打算|要|準備|准备)?去.{0,12}(?:馆|館|课|課|训练|訓練|健身|游泳)/;
const CLASS_RANGE = /^我(?:的课|的課)?(?:应该|應該|可能|大概)是?(\d{1,2})[点點](半)?(?:到|至)(\d{1,2})[点點](半)?的?[课課]/;
const ACK = /^(?:好(?:的)?|知道了|明白了|ok(?:ay)?)[。.!！\s]*$/i;
const BOUNDARY = /^(?:请|請|你)?(?:不要再|别再|別再|以后不要|以後不要)(?=.{3,}).{0,35}(?:提|说|說|聊|谈|談|评|評|问|問|发|發)/;
const REQUEST = /^(?:请|請|你)?(?:听|聽|看|读|讀)完.{1,16}(?:跟我[说說]|告诉我|告訴我|回我|回复我|回覆我)[。.!！\s]*$/;

function parse(line, n) {
  const parts = /^\[([^\]]+)\] (.+?): (.+)$/.exec(line);
  if (!parts || !/(?:Z|[+-]\d\d:\d\d)$/.test(parts[1])) return null;
  const ms = Date.parse(parts[1]);
  if (!Number.isFinite(ms)) return null;
  const text = parts[3].normalize('NFKC').replace(/\u0008+$/u, '').trim();
  if (!text || /[\u0008]|https?:\/\/|^>/.test(text)) return null;
  return { n, ms, local: new Date(ms + 28800000).toISOString(), text, speaker: parts[2], self: SELF.test(parts[2]) };
}

function close(a, b) {
  return a && a.n < b.n && b.n - a.n <= 6 && b.ms >= a.ms && b.ms - a.ms <= 15 * 60000 &&
    a.local.slice(0, 10) === b.local.slice(0, 10);
}

function classWindow(row, match) {
  const [, h, half, endH, endHalf] = match;
  const now = Number(row.local.slice(11, 13));
  // 仅当下午的当天计划明确排除了上午时段，才把十二小时制向后推。
  const offset = now >= 12 && +h < 12 && +endH < 12 ? 12 : 0;
  const start = +h + offset, end = +endH + offset;
  if (!+h || !+endH || start > 23 || end > 23 || (now < 12 && start < 12)) return {};
  const fmt = (hour, minute) => row.local.slice(0, 11) + String(hour).padStart(2, '0') +
    (minute ? ':30' : ':00') + ':00+08:00';
  const startAt = fmt(start, half), endAt = fmt(end, endHalf);
  if (Date.parse(startAt) <= row.ms || endAt <= startAt || Date.parse(endAt) - Date.parse(startAt) > 4 * 3600000) return {};
  return { startAt, endAt };
}

const REMIND = /(?:^|[,。]\s*)(?:你|请|請|记得|記得)(?:要|帮我|幫我|记得|記得)?(?:提醒我|点我一下|點我一下|叫我一声|叫我一聲)[。.!！\s]*$/u;
const WEEKDAY = /(?:周|週|星期|礼拜|禮拜)([一二三四五六日天])/u;
const CLOCK = /(?:^|\s)((?:[01]\d|2[0-3])[0-5]\d)$/;
const REPORTED = /如果|假如|想要|可能|打算|还没|還沒|没有|沒有|取消失败|取消失敗|别|別|不再|不用|不要|[?？]|\b(?:if|not|never)\b/i;

const RIDE_PLAN = /我(?:[还還]是|打算|想|准备|準備|要|会|會|得|[来來])?(?:开车|開車)?去?(?:接送|接|送)(?!电[话話]|電話|到|受|单|單|待|口|着|著)(?:一下)?(?:我?[爸妈媽哥姐弟妹家]|他|她|你|孩子|小孩|同[学學]|朋友|人|机|機)/u;
const TRAVEL_DAY = /今天|今晚|明天|明早|明晚|后天|後天|[周週][一二三四五六日天]|星期[一二三四五六日天]/u;
const RIDE_DETAIL = /(?:[机機][场場]|[车車]站|高[铁鐵]站|[码碼][头頭]|[开開]车|租[车車]|[车車]子租|[来來]回.{0,6}小[时時])/u;
const LEAVE = /[请請](?:[个個])?假/u;
const DECLINE = /^(?:那|那就)?(?:我|我就)?不(?:去|[来來]|[参參]加)了?[。!！\s]*$/u;

function travelCues(row, history, lead) {
  const { self, text, n } = row;
  const prev = history.at(-1);
  if (!self) {
    // 两次简短推辞只表示参加意向可能有变，不推断取消对象。
    const peer = history.findLast(x => !x.self);
    if (peer && peer.speaker === row.speaker && DECLINE.test(peer.text) && DECLINE.test(text))
      lead('events', 'peer_attendance_unclear', [peer.n, n]);
    return;
  }
  if (INDIRECT.test(text) || WORK.test(text)) return;
  if (prev?.self && !INDIRECT.test(prev.text) && !WORK.test(prev.text) &&
      !/如果|假如|要是|不去|不用|不要|取消|没去|沒去|已经|已經|别人|別人/.test(prev.text + text) &&
      TRAVEL_DAY.test(prev.text) && RIDE_PLAN.test(prev.text) && RIDE_DETAIL.test(text))
    lead('events', 'transport_plan_unconfirmed', [prev.n, n]);

  // 独立分段中可能只有请假和含混时段。保留原行，绝不拼接相邻证据或猜测时间。
  if (LEAVE.test(text) && !/如果|假如|要是|取消|不用|已经|已經/.test(text) && /大概|大[约約]|差不多|左右|估[计計]/u.test(text) &&
      (text.match(/\d{1,2}(?::\d{2}|[点點])/g) ?? []).length >= 2) {
    const related = prev?.self && LEAVE.test(prev.text) && !INDIRECT.test(prev.text) && !WORK.test(prev.text);
    lead('events', 'absence_time_unclear', related ? [prev.n, n] : [n]);
  }
}

// These conversational cues need human interpretation. Keep the two sides of
// each exchange together, without inventing an owner, target or calendar slot.
function conversationCues(row, history, lead) {
  const { text, self, n } = row;
  if (INDIRECT.test(text) || WORK.test(text) || REPORTED.test(text)) return;
  const prev = history.at(-1);
  if (!self) {
    if (prev?.self && REMIND.test(prev.text) && !UNCERTAIN.test(prev.text) &&
        (ACK.test(text) || /^嗯[。!！]?$/.test(text)))
      lead('commitments', 'peer_reminder_reply', [prev.n, n]);
    if (/(?:^|[。!！,]\s*)(?:机票|機票|航班|车票|車票)(?:已|已经|已經)?取消了?[。.!！\s]*$/.test(text))
      lead('events', 'peer_cancellation_unmatched');
    // The name alone does not distinguish a reservation from an order.
    if (/^[\p{L}]{2,14}(?:订好|訂好|预订好|預訂好)了[。.!！\s]*$/u.test(text) &&
        !/没|沒|不要|取消|失败|失敗|他|她|明天|今天|昨天/.test(text))
      lead('events', 'peer_booking_unspecified');
    return;
  }
  if (prev && !prev.self && /[?？吗嗎]$/.test(prev.text) && !WORK.test(prev.text) &&
      /(?:我们|我們|咱们).{0,10}(?:这次|這次|下次|稍后|稍後|晚点|晚點|回头|回頭).{0,8}(?:讨论|討論|聊聊|商量)/.test(text))
    lead('tasks', 'discussion_proposal', [prev.n, n]);

  const time = CLOCK.exec(text)?.[1];
  if (time && /^(?:ok(?:ay)?|好(?:的)?|那就)[\s,👌]*\d{4}$/iu.test(text) && prev && !prev.self &&
      /(?:appointment|dinner|预约|預約|有约|有約|有事)/i.test(prev.text)) {
    const offer = history.findLast(x => x.self && /(?:\bcall\b|通话|通話|电话|電話)/i.test(x.text) &&
      CLOCK.test(x.text) && !INDIRECT.test(x.text) && !REPORTED.test(x.text));
    const original = offer && CLOCK.exec(offer.text)[1];
    if (original && original !== time) {
      const hour = +original.slice(0, 2);
      const busy = [...prev.text.matchAll(/\b(\d{1,2})(?::\d{2})?\s*(am|pm|点|點)/gi)];
      if (busy.some(([, h, unit]) => (/pm/i.test(unit) ? +h % 12 + 12 : /am/i.test(unit) ? +h % 12 : +h) === hour))
        lead('events', 'call_time_unconfirmed', [offer.n, prev.n, n]);
    }
  }

  const day = WEEKDAY.exec(text)?.[1];
  const wish = history.at(-2);
  if (day && wish && !wish.self && /期待|盼着|盼著/.test(wish.text) && !REPORTED.test(wish.text) &&
      WEEKDAY.exec(wish.text)?.[1] === day && prev.self && /^(?:me too|我也是|我也期待)[。.!！]*$/i.test(prev.text) &&
      /有时[间間]|有時間|有空|腾出|騰出|见面|見面/.test(text) && !/\d|[点點]|没|沒|不去/.test(text))
    lead('events', 'shared_day_without_time', [wish.n, prev.n, n]);
}

export function reviewWechatActions(observations) {
  const leads = [];
  let n = 0;
  for (const obs of observations) {
    const lines = (obs.transcript ?? '').split('\n');
    const evidenceId = obs._evidenceId;
    if (obs.kind !== 'wechat_thread' || obs.isGroup || !evidenceId) {
      n += lines.length;
      continue;
    }
    let plan, boundary;
    const history = [];
    for (const line of lines) {
      const row = parse(line, ++n);
      if (!row) {
        plan = boundary = null;
        history.length = 0;
        continue;
      }
      const { text, self, speaker } = row;
      const lead = (kind, reason, sourceNos = [row.n], details = {}) =>
        leads.push({ kind, evidenceId, sourceNos, reason, ...details });
      while (history.length && !close(history[0], row)) history.shift();
      if (!self && history.some(x => !x.self && x.speaker !== speaker)) history.length = 0;
      travelCues(row, history, lead);
      conversationCues(row, history, lead);
      history.push(row);
      if (boundary && close(boundary, row) && self && ACK.test(text)) {
        lead('commitments', 'boundary_acknowledgment', [boundary.n, row.n]);
      }
      if (self || boundary?.speaker !== speaker || /[?？]|(?:但是|不過|不过|另外|話說|话说)/.test(text)) boundary = null;
      if (UNCERTAIN.test(text)) {
        if (self) plan = null;
        continue;
      }
      if (!self) {
        if (BOUNDARY.test(text)) boundary = row;
        if (REQUEST.test(text)) {
          lead('tasks', 'unaccepted_request');
          boundary = null;
        }
        continue;
      }
      if (SAME_DAY_PLAN.test(text)) plan = row;
      const range = CLASS_RANGE.exec(text);
      if (range && close(plan, row)) {
        lead('events', 'tentative_class_window', [plan.n, row.n], classWindow(row, range));
        plan = null;
      }
      if (/(?:^|[,。]\s*)我(?:等一下|等下|待会儿?|待會兒?|一会儿?|一會兒?)要?去(?:打拳|跑步|运动|運動|健身|训练|訓練|游泳)/.test(text) &&
          !/\d+(?:[:点點]|时|時)/.test(text)) lead('events', 'activity_without_time');
      if (/^i (?:got|have|have got) (?:a|another|the) meeting at (?:[01]?\d|2[0-3]):?[0-5]\d\b/i.test(text))
        lead('events', 'work_meeting');
      if (/(?:^|[,。]\s*)下次我(?:会|會)?(?:直接)?[帮幫]你(?:弄好|处理好|處理好|搞定)[。.!！\s]*$/.test(text))
        lead('commitments', 'unclear_deliverable');
    }
  }
  return leads;
}

const REVIEW_REASONS = new Map([
  ['events', new Set(['tentative_time', 'missing_time', 'past_activity', 'unconfirmed_choice'])],
  ['commitments', new Set(['unclear_delivery', 'accepted_boundary', 'pending_request'])],
  ['decisions', new Set(['unconfirmed_choice'])],
  ['tasks', new Set(['unclear_delivery', 'pending_request', 'unconfirmed_choice'])],
]);
const MODEL_FIELDS = new Set(['kind', 'reason', 'evidenceId', 'sourceNos']);
const INDIRECT = /转发|轉發|转述|轉述|(?:他|她|对方|對方)[说說]|^(?:他|她|他们|她們)|\b(?:forwarded|said|he|she|they)\b/i;
const WORK = /商务|商務|谈业务|談業務|客户|客戶|业务|業務|开会|開會|会议|會議|\b(?:business|meeting|client)\b/i;

// A review is never an action. Preserve separate, independently attributable
// signals while discarding any free text or model-provided schedule.
export function collectWechatReview(chunk, proposals) {
  const review = reviewWechatActions(chunk).map(row => ({ ...row, origin: 'source' }));
  if (!Array.isArray(proposals)) return review;
  const lines = [];
  for (const obs of chunk) {
    for (const line of obs.transcript.split('\n')) {
      const row = parse(line, lines.length + 1);
      lines.push(row && !obs.isGroup ? { ...row, evidenceId: obs._evidenceId } : null);
    }
  }
  const seen = new Set();
  for (const item of proposals) {
    if (!item || typeof item !== 'object' || Object.keys(item).some(k => !MODEL_FIELDS.has(k))) continue;
    const { kind, reason, evidenceId, sourceNos } = item;
    if (!REVIEW_REASONS.get(kind)?.has(reason) || !Array.isArray(sourceNos) ||
        !sourceNos.length || sourceNos.length > lines.length ||
        new Set(sourceNos).size !== sourceNos.length || sourceNos.some(n =>
          !Number.isSafeInteger(n) || !lines[n - 1] || lines[n - 1].evidenceId !== evidenceId)) continue;
    const ordered = [...sourceNos].sort((a, b) => a - b);
    const rows = ordered.map(n => lines[n - 1]);
    if (rows.some(r => INDIRECT.test(r.text) || WORK.test(r.text))) continue;
    if (reason === 'accepted_boundary') {
      if (!review.some(r => r.origin === 'source' && r.reason === 'boundary_acknowledgment' &&
        r.evidenceId === evidenceId && r.sourceNos.every(n => ordered.includes(n)))) continue;
    } else if (!rows.some(r => r.self && !ACK.test(r.text)) &&
        !(reason === 'pending_request' && rows.some(r => !r.self && REQUEST.test(r.text)))) continue;
    const key = JSON.stringify([kind, reason, ordered]);
    if (seen.has(key)) continue;
    seen.add(key);
    review.push({ kind, reason, evidenceId, sourceNos: ordered, origin: 'model' });
  }
  return review;
}

// Request numbering resets each batch. A local receipt must still identify
// the same Evidence lines when batching or segment order changes.
export function appendWechatReview(extraction, chunk, review) {
  const offsets = new Map();
  let offset = 0;
  for (const obs of chunk) {
    offsets.set(obs._evidenceId, offset);
    offset += obs.transcript.split('\n').length;
  }
  for (const row of review) {
    if (row.reason === 'work_meeting') {
      extraction.excludedWorkMeetings++;
      continue;
    }
    extraction.review.push({ ...row, sourceNos: row.sourceNos.map(n => n - offsets.get(row.evidenceId)) });
  }
}

// Immutable local receipts. A separate resolution marker survives replays of
// an old Evidence. No model text or user-entered notes belong in this store.
const SOURCE_REASONS = new Map([
  ['tasks', new Set(['discussion_proposal', 'unaccepted_request'])],
  ['decisions', new Set(['unresolved_matter'])],
  ['commitments', new Set(['unclear_deliverable', 'boundary_acknowledgment', 'peer_reminder_reply', 'unresolved_peer'])],
  ['events', new Set(['tentative_class_window', 'activity_without_time', 'peer_cancellation_unmatched',
    'peer_booking_unspecified', 'call_time_unconfirmed', 'shared_day_without_time', 'unresolved_peer',
    'transport_plan_unconfirmed', 'absence_time_unclear', 'peer_attendance_unclear'])],
]);
const ID = /^[a-f0-9]{64}$/;
const QUEUE = 'wechat-review-queue';
const invalid = () => new Error('Invalid private WeChat review record');

function reviewRecord(row) {
  const { kind, reason, evidenceId, sourceNos, origin, startAt, endAt } = row;
  const reasons = origin === 'source' ? SOURCE_REASONS : origin === 'model' ? REVIEW_REASONS : null;
  if (!reasons?.get(kind)?.has(reason) || typeof evidenceId !== 'string' ||
      !/^[a-zA-Z0-9._:-]{1,180}$/.test(evidenceId) ||
      !Array.isArray(sourceNos) || !sourceNos.length || sourceNos.length > 4096 ||
      sourceNos.some(n => !Number.isSafeInteger(n) || n < 1) ||
      new Set(sourceNos).size !== sourceNos.length) throw invalid();
  const fields = { kind, reason, origin, evidenceId, sourceNos: [...sourceNos].sort((a, b) => a - b) };
  if (startAt !== undefined || endAt !== undefined) {
    const valid = v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/.test(v);
    if (reason !== 'tentative_class_window' || !valid(startAt) || !valid(endAt) ||
        !(Date.parse(endAt) > Date.parse(startAt))) throw invalid();
    Object.assign(fields, { startAt, endAt });
  }
  const id = createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  return { id, ...fields };
}

async function queueDirectory(stateDir, create) {
  const dir = join(stateDir, QUEUE);
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
  let stat;
  try { stat = await lstat(dir); } catch (err) {
    if (!create && err.code === 'ENOENT') return null;
    throw err;
  }
  if (!stat.isDirectory() || (stat.mode & 0o077)) throw invalid();
  return dir;
}

async function syncDir(dir) {
  const handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY);
  try { await handle.sync(); } finally { await handle.close(); }
}

async function readRecord(path, id, resolved = false) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 128 * 1024 || (stat.mode & 0o077)) throw invalid();
    const data = JSON.parse(await file.readFile('utf8'));
    const record = resolved ? { id, resolvedAt: data.resolvedAt } : { ...reviewRecord(data), createdAt: data.createdAt };
    const ts = resolved ? record.resolvedAt : record.createdAt;
    if (record.id !== id || typeof ts !== 'string' || new Date(ts).toISOString() !== ts ||
        JSON.stringify(record) !== JSON.stringify(data)) throw invalid();
    return record;
  } catch {
    // JSON parser errors can include fragments of malformed input.
    throw invalid();
  } finally { await file.close(); }
}

// A hard link publishes the complete, fsynced file only if the target is
// absent. Concurrent writers never replace one another or need a stale lock.
async function publish(dir, record, resolved = false) {
  const path = join(dir, record.id + (resolved ? '.done' : '.json'));
  const tmp = join(dir, '.' + randomUUID() + '.tmp');
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(record));
      await handle.sync();
    } finally { await handle.close(); }
    try { await link(tmp, path); } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      await readRecord(path, record.id, resolved);
      return false;
    }
    return true;
  } finally { await unlink(tmp); }
}

export async function persistWechatReviewQueue(stateDir, rows) {
  const records = rows.map(reviewRecord);
  if (!records.length) return { added: 0, duplicates: 0 };
  const dir = await queueDirectory(stateDir, true);
  let added = 0;
  for (const record of records) {
    if (await publish(dir, { ...record, createdAt: new Date().toISOString() })) added++;
  }
  await syncDir(dir);
  await syncDir(stateDir);
  return { added, duplicates: rows.length - added };
}

export async function listPendingWechatReviews(stateDir) {
  const dir = await queueDirectory(stateDir, false);
  if (!dir) return [];
  const pending = [];
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (!ID.test(id)) throw invalid();
    const record = await readRecord(join(dir, name), id);
    try { await readRecord(join(dir, id + '.done'), id, true); } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      pending.push(record);
    }
  }
  return pending.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

// Explicit local acknowledgement only. This never dispatches an action.
export async function resolveWechatReview(stateDir, id) {
  if (typeof id !== 'string' || !ID.test(id)) throw invalid();
  const dir = await queueDirectory(stateDir, false);
  if (!dir) throw invalid();
  await readRecord(join(dir, id + '.json'), id);
  const changed = await publish(dir, { id, resolvedAt: new Date().toISOString() }, true);
  await syncDir(dir);
  return changed;
}
