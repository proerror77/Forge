import { createHash } from 'node:crypto';

const CHANNELS = new Set(['wechat', 'feishu_im', 'feishu_mail', 'gmail']);
const PERSONAL = /家人|我爸|爸爸|我妈|我媽|媽媽|妈妈|父親|父亲|私人|家庭|同學聚會|同学聚会|personal dinner|my (?:dad|mom|family)/iu;
const BUSINESS = /客戶|客户|詢價|询价|報價|报价|商機|商机|合作|交付|驗收|验收|商務|商务|試點|试点|合約|合同|demo|\b(?:client|pilot|proposal|quotation|invoice)\b/iu;
const CONFIRMED = /確定|确定|確認|确认|已訂|已订|已預約|已预约|已買|已买|\bconfirmed\b/iu;
const CANCELLATION = /(?:確認取消|确认取消|確定取消|确定取消|已取消|\bcancelled\b)/iu;
const NO_CANCEL = /暫定|暂定|可能|還沒|还没|轉發|转发|不確定|不确定|不要|先別|先别|沒有|没有|不是|並未|并未|[?？]/u;
const RESCHEDULE = /改期|改到|改成|改為|改为|移到|\breschedul(?:e|ed)\b/iu;
const NEGATED = /暫定|暂定|可能|還沒|还没|轉發|转发|不確定|不确定|未確認|未确认|不確認|不确认|未定|取消|不要|先別|先别|[?？]/u;
const UNCERTAIN = /暫定|暂定|可能|還沒|还没|轉發|转发|不確定|不确定|取消|改期|改到|改成|改為|改为|[?？]/u;
const QUOTED_OR_FORWARD = /(?:-----\s*(?:original|forwarded)|^\s*>|原始郵件|原始邮件|轉發郵件|转发邮件)/imu;
const ATTACHMENT = /^\s*(?:\[图片\]|\[圖片\]|\[附件\]|<\?xml|<msg>)/iu;
const stable = (...pieces) => createHash('sha256').update(JSON.stringify(pieces)).digest('hex').slice(0, 48);

function exactTimes(text, count) {
  const times = [...text.matchAll(/\b(20\d{2}-\d{2}-\d{2})[ T]([0-2]\d:[0-5]\d)\b/g)];
  if (times.length !== count) return null;
  const result = times.map(([, day, time]) => {
    const timestamp = `${day}T${time}:00+08:00`;
    const date = Date.parse(timestamp);
    if (!Number.isFinite(date) || new Date(date + 8 * 3600000).toISOString().slice(0, 16) !== `${day}T${time}`) return null;
    return timestamp;
  });
  return result.every(Boolean) ? result : null;
}

function exactWindow(text) {
  const t = exactTimes(text, 2);
  return t && Date.parse(t[1]) > Date.parse(t[0]) ? t : null;
}

export function bindPersonalReschedule(request, agenda, schedules) {
  const known = (agenda ?? []).filter(c => c.calendarScope === 'personal' && c.eventId &&
    /晚餐|聚餐|dinner/iu.test(c.summary ?? '') && Date.parse(c.startAt) === Date.parse(request.oldStartAt));
  if (known.length !== 1) return null;
  const item = known[0];
  const actual = (schedules ?? []).filter(x => x.accessScope === 'PRIVATE' &&
    x.externalCalendarEventId === item.eventId && x.ref?.id && Number.isSafeInteger(x.revision) &&
    ['confirmed','proposed'].includes(x.status) && Date.parse(x.startAt) === Date.parse(request.oldStartAt) &&
    (!x.endAt || Date.parse(x.endAt) === Date.parse(item.endAt)));
  if (actual.length !== 1) return null;
  return { operation:'reschedule', scope:'personal', targetCalendarEventId:item.eventId,
    title:item.summary, startAt:request.newStartAt, endAt:request.newEndAt,
    sourceChannel:request.sourceChannel, confidence:100,
    reason:'来源明确确认改期，且飞书原事件与个人本体的旧时段一致。' };
}

// Consume one existing capture. No provider call, no credentials, no writes.
// Only a narrow high-confidence pilot contract; ambiguous and unstructured
// media go to a redacted review queue until OCR/Scenario is wired in.
export function routeDualIntake(conversations, localImageEvidence = []) {
  const companyConversations = [], personalEvents = [], companyScheduleEvents = [], reschedules = [], review = [];
  const seenImages = new Set();
  for (const image of localImageEvidence) {
    const {scope, operation, eventKind, title, startAt, endAt, sourceChannel, location, observedAt} = image;
    if (!['personal','company'].includes(scope) || operation!=='create' || sourceChannel!=='wechat' ||
      !['personal_travel','travel_business'].includes(eventKind) || !/^(?:私人|商务)航班 [A-Z][A-Z0-9]\d{3,4}$/u.test(title) ||
      !Number.isFinite(Date.parse(startAt)) || !(Date.parse(endAt)>Date.parse(startAt)) ||
      (scope==='personal') !== (eventKind==='personal_travel') || typeof location!=='string' ||
      !/^[A-Z]{3} → [A-Z]{3}$/u.test(location)) continue;
    const key=stable(scope,title,startAt,endAt);
    if (seenImages.has(key)) continue;
    seenImages.add(key);
    const fact={scope,operation,eventKind,title,startAt,endAt,sourceChannel,location,observedAt,confidence:100,
      notes:'已在本机识别航班截图；只传递行程字段。'};
    (scope==='personal' ? personalEvents : companyScheduleEvents).push(fact);
  }
  const seen = new Set();
  for (const conv of conversations ?? []) {
    if (!CHANNELS.has(conv.channel)) continue;
    const thread = String(conv.rawSourceRef || conv.rawKey || '').trim();
    const account = String(conv.sourceAccount ?? conv.mailbox ?? 'configured-account');
    const companyMessages = [];
    for (const msg of conv.messages ?? []) {
      if (!thread || !msg.id) continue;
      const text = String(msg.text ?? '').normalize('NFKC').trim();
      if (!text) continue;
      const pieces = QUOTED_OR_FORWARD.test(text) || ATTACHMENT.test(text) ? [text] : text.split(/[。；;\n]+/u).map(x => x.trim()).filter(Boolean);
      let companySegmentOrdinal = 0;
      for (const [i, fact] of pieces.entries()) {
        const id = stable(conv.channel, account, thread, String(msg.id), i);
        if (seen.has(id)) continue;
        seen.add(id);
        const business = BUSINESS.test(fact), personal = PERSONAL.test(fact);
        const hold = reason => review.push({ id, channel: conv.channel, reason });
        if (QUOTED_OR_FORWARD.test(fact) || ATTACHMENT.test(fact)) { hold('attachment_or_quote_requires_review'); continue; }
        const flightCode=fact.match(/\b[A-Z][A-Z0-9]\d{3,4}\b/u)?.[0];
        const itemKind=/晚餐|聚餐|dinner/iu.test(fact)?'dinner':
          /航班|機票|机票|班機|班机/iu.test(fact)&&flightCode?'flight':null;
        if(personal&&!business&&itemKind&&CANCELLATION.test(fact)&&!NO_CANCEL.test(fact)&&!RESCHEDULE.test(fact)) {
          const times=exactTimes(fact,1);
          if(!times){hold('cancellation_target_unconfirmed');continue;}
          reschedules.push({id,operation:'cancel',itemKind,flightCode,ownerConfirmed:msg.direction==='outbound',observedAt:msg.occurredAt,sourceChannel:conv.channel,oldStartAt:times[0]});
          continue;
        }
        if (personal && !business && CONFIRMED.test(fact) && RESCHEDULE.test(fact) &&
            !NEGATED.test(fact) && itemKind) {
          const times=exactTimes(fact,3);
          if (!times || Date.parse(times[2])<=Date.parse(times[1]) || times[0]===times[1]) { hold('reschedule_target_unconfirmed'); continue; }
          reschedules.push({ id, operation:'reschedule', itemKind, flightCode, ownerConfirmed:msg.direction==='outbound', observedAt:msg.occurredAt, sourceChannel:conv.channel, oldStartAt:times[0], newStartAt:times[1], newEndAt:times[2] });
          continue;
        }
        if (business === personal || UNCERTAIN.test(fact)) { hold('scope_or_intent_unconfirmed'); continue; }
        if (business) {
          // Personal text, email subject, snippets, signatures, image paths
          // and attachment payloads are deliberately not copied.
          const businessId = stable(conv.channel, account, thread, String(msg.id), 'company', companySegmentOrdinal++);
          companyMessages.push({ id: businessId, occurredAt: msg.occurredAt, direction: msg.direction, sender: msg.sender, text: fact });
          continue;
        }
        const window = CONFIRMED.test(fact) ? exactWindow(fact) : null;
        if (!window) { hold('personal_event_window_unconfirmed'); continue; }
        const kind = /晚餐|聚餐|吃飯|吃饭|dinner/i.test(fact) ? 'dinner' : null;
        if (!kind) { hold('personal_event_type_not_covered_by_pilot'); continue; }
        personalEvents.push({
          id, scope:'personal', operation:'create', title:'私人晚餐', eventKind:'personal_booking',
          sourceChannel:conv.channel, observedAt:msg.occurredAt, startAt:window[0], endAt:window[1], confidence:98,
          reason:'沟通中明确确认了私人晚餐和完整时段。',
        });
      }
    }
    if (companyMessages.length) {
      companyConversations.push({ channel:conv.channel, rawKey:conv.rawKey, rawSourceRef:conv.rawSourceRef,
        peerIds:conv.peerIds, peerName:conv.peerName, isGroup:conv.isGroup, occurredAt:companyMessages.at(-1).occurredAt,
        dualSourceIdentity:companyMessages.at(-1).id,
        messages:companyMessages });
    }
  }
  return { companyConversations, personalEvents, companyScheduleEvents, reschedules, review };
}
