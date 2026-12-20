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
    for (const line of lines) {
      const row = parse(line, ++n);
      if (!row) {
        plan = boundary = null;
        continue;
      }
      const { text, self, speaker } = row;
      const lead = (kind, reason, sourceNos = [row.n], details = {}) =>
        leads.push({ kind, evidenceId, sourceNos, reason, ...details });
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
