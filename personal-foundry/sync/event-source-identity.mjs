import { createHash } from 'node:crypto';

const RELATIVE_DAY_OFFSETS = [
  { re: /大后天|大後天/u, offsetDays: 3, label: '大后天' },
  { re: /后天|後天/u, offsetDays: 2, label: '后天' },
  { re: /明天|明早|明晚|明日|\btomorrow\b/iu, offsetDays: 1, label: '明天' },
  { re: /今天|今早|今晚|今日|\btoday\b/iu, offsetDays: 0, label: '今天' },
];

const FLIGHT_CODE_RE = /\b([A-Z][A-Z0-9]\d{3,4})\b/g;
const FLIGHT_CONTEXT_RE =
  /航班|起飞|起飛|抵达|抵達|落地|浦东|浦東|虹桥|虹橋|香港国际机场|机场|機場|国泰|國泰|东航|東航|南航|国航|國航|吉祥|春秋|华航|華航|长荣|長榮|航站楼|航站樓|\bT[1-4]\b|电子客票|電子客票|机票|機票|值机|值機|登机|登機|flight|boarding|e-?ticket|\b(?:PVG|SHA|HKG|TPE|TSA|PEK|PKX|CAN|SZX|CTU|TFU|NRT|HND|SIN|BKK|KIX|ICN|MFM|KHH)\b/iu;

function formatOffset(offsetMinutes) {
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

/**
 * Resolve relative Chinese/English date expressions STRICTLY relative to the original
 * source message timestamp (`sourceOccurredAt`), NEVER wall-clock `Date.now()`.
 * This guarantees message replay days later resolves to the exact same calendar date.
 */
export function resolveRelativeDateAnchor(text, sourceOccurredAt, timezoneOffsetMinutes = 480) {
  const baseMs = Date.parse(String(sourceOccurredAt ?? ''));
  if (!Number.isFinite(baseMs)) return null;
  const localMs = baseMs + timezoneOffsetMinutes * 60_000;
  const local = new Date(localMs);
  const baseDayUtcMs = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const normalized = String(text ?? '').normalize('NFKC');

  let targetDayUtcMs = null;
  let matchedCue = null;

  // Explicit YYYY-MM-DD or YYYY/MM/DD takes precedence
  const explicitIso = normalized.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (explicitIso) {
    const y = Number(explicitIso[1]), m = Number(explicitIso[2]), d = Number(explicitIso[3]);
    const t = new Date(Date.UTC(y, m - 1, d));
    if (t.getUTCFullYear() === y && t.getUTCMonth() + 1 === m && t.getUTCDate() === d) {
      targetDayUtcMs = +t;
      matchedCue = explicitIso[0];
    }
  }

  // Explicit MM月DD日 anchored to sourceOccurredAt year
  if (targetDayUtcMs === null) {
    const cnDate = normalized.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/u);
    if (cnDate) {
      const m = Number(cnDate[1]), d = Number(cnDate[2]);
      const candidate = [local.getUTCFullYear(), local.getUTCFullYear() + 1]
        .map(y => new Date(Date.UTC(y, m - 1, d)))
        .find(t => t.getUTCMonth() + 1 === m && t.getUTCDate() === d && +t >= baseDayUtcMs - 7 * 86_400_000);
      if (candidate) {
        targetDayUtcMs = +candidate;
        matchedCue = cnDate[0];
      }
    }
  }

  // Relative date anchored strictly to sourceOccurredAt
  if (targetDayUtcMs === null) {
    for (const rule of RELATIVE_DAY_OFFSETS) {
      if (rule.re.test(normalized)) {
        targetDayUtcMs = baseDayUtcMs + rule.offsetDays * 86_400_000;
        matchedCue = rule.label;
        break;
      }
    }
  }

  if (targetDayUtcMs === null) return null;
  const dateStr = new Date(targetDayUtcMs).toISOString().slice(0, 10);

  // Optional time-of-day extraction (e.g. "早上 10 点", "10:30", "下午 3 点半")
  let hour = null;
  let minute = 0;
  const hhmm = normalized.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (hhmm) {
    hour = Number(hhmm[1]);
    minute = Number(hhmm[2]);
  } else {
    const cnTime = normalized.match(/(凌晨|早上|上午|中午|下午|晚上|傍晚)?\s*(\d{1,2})\s*[点點](?:(\d{1,2})\s*分?|半)?/u);
    if (cnTime) {
      const period = cnTime[1] || '';
      hour = Number(cnTime[2]);
      minute = cnTime[3] ? Number(cnTime[3]) : /半/u.test(cnTime[0]) ? 30 : 0;
      if (/下午|晚上|傍晚/u.test(period) && hour >= 1 && hour <= 11) hour += 12;
      if (/中午/u.test(period) && hour >= 1 && hour <= 5) hour += 12;
      if (hour > 23 || minute > 59) hour = null;
    }
  }

  const offset = formatOffset(timezoneOffsetMinutes);
  const startAt =
    hour !== null
      ? `${dateStr}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00${offset}`
      : null;

  return {
    date: dateStr,
    startAt,
    matchedCue,
    anchoredTo: new Date(baseMs).toISOString(),
  };
}

/**
 * Deterministic Event dedupeKey anchored to stable sourceMessageId when present.
 * Replaying the same message twice (even on a later day) produces the exact same key.
 */
export function buildStableEventDedupeKey({
  sourceChannel = 'manual',
  sourceMessageId = '',
  sourceOccurredAt = '',
  title = '',
  startAt = '',
} = {}) {
  const cleanMsgId = String(sourceMessageId ?? '').trim();
  const cleanChannel = String(sourceChannel ?? 'manual').trim().toLowerCase().replace(/[^a-z0-9]+/g, '') || 'src';
  if (cleanMsgId) {
    const digest = createHash('sha256')
      .update(JSON.stringify([cleanChannel, cleanMsgId]))
      .digest('hex')
      .slice(0, 24);
    return `src-${cleanChannel}-${digest}`;
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([cleanChannel, String(title ?? '').trim(), String(startAt || sourceOccurredAt).trim()]))
    .digest('hex')
    .slice(0, 24);
  return `evt-${cleanChannel}-${digest}`;
}

/**
 * Parse embedded Ontology / source-message metadata from Feishu Calendar event descriptions.
 */
export function extractEmbeddedEventMetadata(description) {
  const text = String(description ?? '');
  if (!text) return {};
  const pick = re => {
    const m = text.match(re);
    return m ? m[1].trim() : null;
  };
  const ontologyEventId = pick(/(?:ontology_event_id|event_ontology_id)\s*[:：=]\s*([A-Za-z0-9._-]{4,120})/i);
  const sourceMessageId = pick(/(?:source_message_id|platform_message_id|message_id)\s*[:：=]\s*([A-Za-z0-9:._-]{4,180})/i);
  const sourceOccurredAt = pick(/(?:source_occurred_at|message_occurred_at)\s*[:：=]\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))/i);
  const flightNumber = pick(/(?:flight_number|航班号|航班號)\s*[:：=]\s*([A-Z][A-Z0-9]\d{3,4})/i);
  return {
    ...(ontologyEventId ? { ontologyEventId } : {}),
    ...(sourceMessageId ? { sourceMessageId } : {}),
    ...(sourceOccurredAt ? { sourceOccurredAt } : {}),
    ...(flightNumber ? { flightNumber: flightNumber.toUpperCase() } : {}),
  };
}

export function extractFlightNumberFromText(title = '', notes = '') {
  const combined = `${title ?? ''} ${notes ?? ''}`;
  if (!FLIGHT_CONTEXT_RE.test(combined)) return null;
  const matches = [...combined.toUpperCase().matchAll(FLIGHT_CODE_RE)].map(m => m[1]);
  return matches.find(c => !/^V\d{3,4}$/.test(c)) ?? null;
}
