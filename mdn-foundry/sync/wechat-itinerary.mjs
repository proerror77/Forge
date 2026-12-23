const UTC8_AIRPORTS = new Set([
  'TPE','TSA','PVG','SHA','HKG','MFM','KHH','PEK','PKX','CAN','SZX','CTU','TFU','HGH','NKG','XMN','FOC','SIN','KUL','PER','MNL','DPS',
]);
const EN_MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function parseSegmentDate(segment, sourceDate, sourceDay) {
  const cn = segment.match(/^(\d{1,2})\s*月\s*(\d{1,2})\s*日/u);
  if (cn) {
    const month = Number(cn[1]), day = Number(cn[2]);
    return [sourceDate.getUTCFullYear(), sourceDate.getUTCFullYear() + 1]
      .map(y => new Date(Date.UTC(y, month - 1, day)))
      .find(t => t.getUTCMonth() + 1 === month && t.getUTCDate() === day && +t >= sourceDay - 86400000 && +t - sourceDay <= 180 * 86400000) ?? null;
  }
  const iso = segment.match(/^(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/u);
  if (iso) {
    const y = Number(iso[1]), month = Number(iso[2]), day = Number(iso[3]);
    const t = new Date(Date.UTC(y, month - 1, day));
    return (t.getUTCFullYear() === y && t.getUTCMonth() + 1 === month && t.getUTCDate() === day && +t >= sourceDay - 86400000 && +t - sourceDay <= 180 * 86400000) ? t : null;
  }
  const dmy = segment.match(/^(\d{1,2})\s*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:\s*(20\d{2}))?\b/iu);
  if (dmy) {
    const day = Number(dmy[1]), month = EN_MONTHS[dmy[2].toLowerCase()];
    const years = dmy[3] ? [Number(dmy[3])] : [sourceDate.getUTCFullYear(), sourceDate.getUTCFullYear() + 1];
    return years.map(y => new Date(Date.UTC(y, month - 1, day)))
      .find(t => t.getUTCMonth() + 1 === month && t.getUTCDate() === day && +t >= sourceDay - 86400000 && +t - sourceDay <= 180 * 86400000) ?? null;
  }
  return null;
}

/** Extract only explicitly labeled, complete flight legs from locally recognized text. */
export function extractFlightLegs(ocr, sourceTimestamp) {
  const at = new Date(sourceTimestamp);
  if (!Number.isFinite(+at)) return [];
  const sourceDate = new Date(+at + 8 * 3600000);
  const sourceDay = Date.UTC(sourceDate.getUTCFullYear(), sourceDate.getUTCMonth(), sourceDate.getUTCDate());
  const normalized = String(ocr ?? '').normalize('NFKC');
  const segments = normalized.split(/(?=(?:\b\d{1,2}\s*月\s*\d{1,2}\s*日|\b20\d{2}[-/]\d{1,2}[-/]\d{1,2}\b|\b\d{1,2}\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b))/iu);
  const legs = [];
  for (const s of segments) {
    const date = parseSegmentDate(s.trim(), sourceDate, sourceDay);
    if (!date || !/(?:機票|机票|航班|登机|登機|客票|行程单|行程單|flight|boarding|e-?ticket|itinerary|cathay|国泰|國泰)/iu.test(s)) continue;
    const flight = [...new Set((s.match(/\b[A-Z][A-Z0-9]\s*\d{3,4}\b/g) ?? []).map(v => v.replace(/\s/g, '')))];
    const airports = [...new Set((s.match(/\b[A-Z]{3}\b/g) ?? []).filter(a => UTC8_AIRPORTS.has(a)))];
    const times = s.match(/\b(?:[01]\d|2[0-3]):[0-5]\d\b/g) ?? [];
    if (flight.length !== 1 || airports.length !== 2 || times.length !== 2 || times[0] >= times[1]) continue;
    const iso = date.toISOString().slice(0, 10);
    legs.push({ flight: flight[0], from: airports[0], to: airports[1],
      startAt: iso + 'T' + times[0] + ':00+08:00', endAt: iso + 'T' + times[1] + ':00+08:00' });
  }
  return legs;
}

/** Extract explicit flight rebooking intent (e.g. CX377 -> CX369) anchored to sourceTimestamp. */
export function extractFlightRebooking(text, sourceTimestamp) {
  const value = String(text ?? '').normalize('NFKC').trim();
  const at = new Date(sourceTimestamp);
  if (!value || !Number.isFinite(+at)) return null;
  if (!/(?:改签|改簽|改乘|换乘|換乘|改成|改為|改为|rebook(?:ed)?)/iu.test(value)) return null;
  if (/[?？]|可能|暂定|暫定|打算|要不要|考虑|考慮/u.test(value)) return null;
  const codes = [...new Set((value.match(/\b[A-Z][A-Z0-9]\s*\d{3,4}\b/g) ?? []).map(v => v.replace(/\s/g, '')))];
  if (codes.length === 0 || codes.length > 2) return null;
  const [fromFlight, toFlight] = codes.length === 2 ? codes : [null, codes[0]];
  const sourceDate = new Date(+at + 8 * 3600000).toISOString().slice(0, 10);
  const isoDate = value.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  const cnDate = value.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/u);
  const departureDate = isoDate
    ? `${isoDate[1]}-${isoDate[2].padStart(2, '0')}-${isoDate[3].padStart(2, '0')}`
    : cnDate
      ? `${sourceDate.slice(0, 4)}-${cnDate[1].padStart(2, '0')}-${cnDate[2].padStart(2, '0')}`
      : sourceDate;
  return {
    operation: 'rebind_flight',
    previousFlightNumber: fromFlight,
    newFlightNumber: toFlight,
    departureDate,
    observedAt: at.toISOString(),
  };
}

export function classifyFlightEvidence(leg, adjacentText, channel = 'wechat') {
  const t = String(adjacentText ?? '');
  const privateCue = /(?:爸爸|我爸|父親|父亲|媽媽|妈妈|我妈|家人|家裡|家里|探親|探亲|私人|家庭)/u.test(t);
  const workCue = /(?:公司出[差行]|客戶拜訪|客户拜访|商務出差|商务出差|公司報銷|公司报销)/u.test(t);
  if (privateCue === workCue || /(?:可能|暫定|暂定|問一下|问一下|備選|备选|還沒訂|还没订|取消|改期)/u.test(t)) return null;
  const scope = privateCue ? 'personal' : 'company';
  return { scope, operation: 'create', sourceChannel: channel,
    title: (privateCue ? '私人航班 ' : '商务航班 ') + leg.flight,
    eventKind: privateCue ? 'personal_travel' : 'travel_business',
    notes: '来自行程凭证截图。', reason: '本地识别到完整航班时段，邻近内容确认行程归属。',
    location: leg.from + ' → ' + leg.to, confidence: 100, startAt: leg.startAt, endAt: leg.endAt };
}

export function resolveWechatFlightMutation(text, agenda, personalSchedules, agendaVerified) {
  const value = String(text ?? '').normalize('NFKC');
  if (!/(取消|改期|改到|改成|改為|改为)/u.test(value)) return { handled:false };
  // A precise identity and explicit new interval are required. Generic changes stay pending.
  const fail = { handled:true, pending:true };
  if (!agendaVerified || /[?？]|可能|暂定|暫定|要不要|不要|先别|先別|轉發|转发|客户|客戶|出差/u.test(value)) return fail;
  const legacyOrCode = [...new Set(value.match(/\b[A-Z][A-Z0-9]\d{3,4}\b/g) ?? [])];
  const times = (value.match(/\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/g) ?? [])
    .map(t => t.replace(' ','T')+':00+08:00');
  if (legacyOrCode.length !== 1 || !times.length || times.some(x=>!Number.isFinite(Date.parse(x)))) return fail;
  const flight=legacyOrCode[0];
  const operation = /(?:确认取消|確認取消|已取消)/u.test(value) ? 'cancel'
    : /(?:确认改期|確認改期|确认改到|確認改到|已改到|已改期)/u.test(value) ? 'reschedule' : null;
  if (!operation || times.length !== (operation==='cancel'?1:3) ||
    (operation==='reschedule' && Date.parse(times[2]) <= Date.parse(times[1]))) return fail;
  const candidates=(agenda??[]).filter(row=>row.eventId &&
    ((row.summary??'').match(/\b[A-Z][A-Z0-9]\d{3,4}\b/g)??[]).includes(flight) &&
    Date.parse(row.startAt)===Date.parse(times[0]));
  if(candidates.length!==1) return fail;
  const row=candidates[0];
  const owned=(personalSchedules??[]).filter(s=>s.externalCalendarEventId===row.eventId &&
    s.accessScope==='PRIVATE' && s.eventKind==='personal_travel' && !['cancelled','completed'].includes(s.status) &&
    Date.parse(s.startAt)===Date.parse(times[0]));
  if(owned.length!==1) return fail;
  return { handled:true, item:{ operation, scope:'personal', title:row.summary,
    targetCalendarEventId:row.eventId, startAt:times[1],endAt:times[2],sourceChannel:'wechat',
    confidence:100, reason:'微信明确变更，且航班与旧时段唯一对应私人日历。 原起飞：'+times[0] } };
}

export function suppressOldFlightEvidence(event, personalSchedules) {
  const flight=event.title?.match(/^私人航班 ([A-Z][A-Z0-9]\d{3,4})$/)?.[1];
  if (!flight) return false;
  return personalSchedules.some(row=>{
    if (row.accessScope!=='PRIVATE' || row.eventKind!=='personal_travel') return false;
    if (row.status==='cancelled' && row.dedupeKey===event.dedupeKey && row.calendarSyncState==='cancelled') return true;
    const code=((row.title??'')+' '+(row.notes??'')).match(/\b[A-Z][A-Z0-9]\d{3,4}\b/g)??[];
    return code.includes(flight) && (row.notes??'').includes('原起飞：'+event.startAt);
  });
}
