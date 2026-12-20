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
  if (!text || !parts[2].trim()) return null;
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

// 每条候选只意味着“值得核实”。不解析人名、地点、编号和承诺内容。
// 否定、已办结和转述不作为新的未办请求。条件和疑问可表示未确认的提议。
const CLOSED = /已经|已經|昨日|昨天|(?<!用)不用|不必|(?<!需)不需要|不想|不去|不再|不会|不會|不能|(?<!要)不要我|别让|別讓|没打算|沒打算|无需|無需|取消|算了|放弃|放棄|(?:签|簽|办|辦|做|发|發|寄|订|訂)(?:完|好|过|過|了)|\b(?:already|yesterday|never|cancelled|canceled)\b/i;
const DUTY = /(?:我(?:还|還)?(?:得|需要|必须|必須|要|该|該)|(?:^|[,。]\s*)(?:还要|還要|得|必须|必須|需要))(?:去|再|先|补|補)?(?:[签簽](?!到|名档|名檔|证|證)|[缴繳][费費]|付款|[递遞]交|[补補]交|[办辦]理|[预預][约約]|[续續][费費]|[报報]名|[还還]款)|([签簽交付办辦还還])(?:还|還)?(?:是要|要|得|必须|必須)\1|\bi (?:need to|have to|must) (?:sign|pay|submit|book|renew|register)\b/iu;
const DIRECT_REQUEST = /^(?:麻[烦煩](?:你)?|[请請]你|(?:你)?(?:能不能|可不可以|方便|能否|可以)?[帮幫]我)(?:[帮幫]我)?(?:去|先|再)?(?:[签簽]|寄|[发發]|[订訂]|拿|[带帶]|[买買]|[问問]|查|[约約]|[确確][认認]|[预預][约約]|[联聯][络絡]|[办辦]理|[缴繳]|接|送).+|^(?:can|could|would) you (?:please )?(?:send|bring|book|check|pick up|sign|buy|confirm)\b/iu;
const RIDE_OFFER = /我(?:[开開][车車])?(?:[过過][来來]|去|来|來)?(?:.{0,12}?(?:[机機][场場]|[车車]站|[码碼][头頭]|站))?(?:接|送)(?:一下)?你(?:[吗嗎么麼嘛]|[?？])|(?:要不要|用不用|需不需要|是否需要|需要)我(?:去|来|來)?(?:接|送)你|\b(?:shall i|want me to) (?:pick you up|drive you)\b/iu;
const SHARED_PLAN = /(?:我[们們]|咱[们們]|一起|一[块塊]).{0,14}(?:吃(?:[个個点點顿頓]?)(?:[饭飯]|[东東]西|火[锅鍋]|晚[餐饭飯]|午[餐饭飯])|聚聚|[见見]面|喝(?:一杯|咖啡|茶)|看[电電]影|打球|爬山)|\b(?:we could|shall we|let[’']s) (?:have (?:dinner|lunch)|meet|grab coffee)\b/iu;
const OFFER = /(?:如果|要是|不然|不如|要不要|[吗嗎]|[?？]|也行|也可以|可以去|有空|[几幾][点點]|看情况|看情況)|\b(?:if|could|shall)\b/i;
const INFO_REQUEST = /(?:[给給]我|告[诉訴]我|[发發][给給]我|[发發]我).{0,10}(?:[号號](?:[码碼])?|航班|[车車]次|到[达達][时時][间間])|(?:航班|[车車]次|[几幾][点點]到).{0,6}(?:多少|[发發][给給]我|[?？])/u;

function unresolved(text) {
  return !INDIRECT.test(text) && !WORK.test(text) && !CLOSED.test(text) &&
    !/[“”「」"]|(?:朋友|家人|同事)[说說]|示例|举例|舉例/u.test(text);
}

function candidate(row) {
  if (!unresolved(row.text)) return null;
  const { text, self } = row;
  if (!self && DIRECT_REQUEST.test(text)) return ['tasks', 'unaccepted_request'];
  if (self && DUTY.test(text)) return ['tasks', 'unresolved_obligation'];
  if (self && RIDE_OFFER.test(text)) return ['events', 'transport_offer'];
  if (self && SHARED_PLAN.test(text) && OFFER.test(text)) return ['events', 'shared_proposal'];
  return null;
}

// 二审直接读原行，不以首轮标签、候选或模型提案为前提。仅为明确的
// 本人交付、对方请求，或双方相邻的选择与约时回复保留待核指针。
const REMINDER_REQUEST = /^(?:你|[请請]你?)?(?:[记記]得|[别別]忘了)(?:明天|明早|明晚|今天|今晚|下次|到[时時]候)?(?:把|将|將).{1,24}(?:[发發]|寄|[带帶]|送|拿|[还還]|交)[给給]我[吧哦啊。!\s]*$/u;
const FOLLOWUP = /^(?:好(?:的)?[,。]\s*)?(?:我(?:明天|明早|明晚|今晚|稍[后後]|等下|回[头頭]|晚[点點]|下次)(?:一定|[会會]|就)?|(?:明天|明早|明晚|今晚|稍[后後]|等下|回[头頭]|晚[点點]|下次)我(?:一定|[会會]|就)?|我(?:一定[会會]?|答[应應]你|[会會]))(?:(?:把|将|將).{1,24}(?:[发發]|寄|[带帶]|送|拿|[还還]|交)[给給]你|[给給]你(?:回[电電][话話]|打[电電][话話]|答[复覆]|回[复覆])|(?:再)?[联聯][系絡]你)[。!\s]*$/u;
const CHOICE = /^(?:那)?你(?:想|要|打算|[准準][备備])?(?:[选選]|[订訂]|[买買]|住|去|坐|搭).{1,20}[还還]是.{1,20}[?吗嗎]$/u;
const LEANING = /^(?:那)?我(?:更|比[较較])?(?:[倾傾]向|想[选選]|[暂暫][时時][选選])(?:于|於)?(?:第[一二][个個种種]|前者|[后後]者)[吧。!\s]*$/u;
const INVITATION = /^(?:今天|今晚|明天|明早|明晚|[后後]天|[周週][一二三四五六日天]|星期[一二三四五六日天])(?:我[们們])?(?:要不要)?一起(?:打球|爬山|跑步|游泳|看[电電]影|喝茶|喝咖啡|吃[饭飯]|聚聚)[吗嗎么麼?吧]+$/u;
const SLOT = /^(?:那|改到)?(?:上午|中午|下午|晚上|早上)?(?:[一二三四五六七八九十两兩]{1,2}[点點]半?|(?:[01]?\d|2[0-3])(?:[点點]半?|:[0-5]\d))(?:行|可以|方便|好)[吗嗎]?\??$/u;

// 前一句可交代当前状况，但协助承诺必须有本人的明确延后时间和具体帮助动作。
const LATER_HELP = /(?:^|[,。!;]\s*)(?:我(?:等一?下|待[会會][儿兒]?|稍[后後]|晚[点點]|一[会會][儿兒]?|回[头頭]|明天)(?:(?:忙|弄|吃|看|做)完[,\s]*我?)?|(?:等一?下|待[会會][儿兒]?|稍[后後]|晚[点點]|明天)我)(?:再|就|[会會])?[帮幫]你(?:看看|查查|[问問][问問]|看|查|[问問]|核[对對]|[确確][认認]|[处處]理|[检檢]查)(?:一下|一遍)?[吧哦啊。!\s]*$/u;
const ACCOMPANY = /^(?:那|可能)?你(?:[们們])?(?:可能|也[许許]|恐怕|大概|[还還]是)?(?:要|得|需要|能不能|可不可以|方便|可以)(?:一起)?陪我(?:去|[来來]|走|回|到|[跑走]一趟)(?!不了|不成|[过過了]|年|上班|出差)/u;
// “找”也可表示找物，仅接受指向人的联络指令。回应用于判断上下文，
// 不把无行动内容的应答或中间解释当作另一条待办。
const CONTACT_PERSON = /^(?:那|你|你去|麻[烦煩]你)?(?:找|[联聯][系絡])(?:一下)?(?:他|她|家人|朋友|[爸妈媽哥姐弟妹叔姨舅姑爷爺奶伯婶嬸]{1,3}|[老小][\p{Script=Han}]|\[(?:[亲親]友|家人|朋友|[联聯][系絡]人|人名)[\p{L}\d]{0,4}\])(?:吧|[问問][问問])?[。!\s]*$/u;
const CONTACT_CONTEXT = /手机|手機|[电電][话話]|消息|[联聯][系絡]不上|[没沒]回|不回[复覆]?|不接/u;

function contactAccepted(rows, i) {
  const request = rows[i], next = rows[i + 1];
  if (!CONTACT_PERSON.test(request.text) || !next || !close(request, next)) return false;
  if (next.self) return ACK.test(next.text);
  const reply = rows[i + 2];
  return reply && next.speaker === request.speaker && eligibleForSweep(next) && CONTACT_CONTEXT.test(next.text) &&
    !/[?？]|算了|改[为為]|[别別]找/u.test(next.text) && close(next, reply) &&
    close(request, reply) && reply.self && ACK.test(reply.text);
}

function eligibleForSweep(row) {
  return row && unresolved(row.text) &&
    !/合同|工作|同事|公司|[项項]目|[报報]价|如果|假如|要是|[没沒]有|[别別]人|[转轉]告|[说說]过|完成|[办辦]妥|[发發]完|不行|上次/u.test(row.text);
}

// 限于个人服务和日常协助。问候、建议、孤立时间或答复不能独立立项。
const AVAILABILITY = /(?:今天|明天|今晚|明[早晚]|早上|[上下]午|晚上|中午|稍[后後]|等[等下]|一[会會][儿兒]?|待[会會]|[周週][一二三四五六日天]|[几幾][点點])/u;
const SERVICE = /(?:剪[发發髮]|剪[头頭][发發髮]|理[发發髮]|洗[牙车車]|看牙|做指甲|按摩|修[车車]|配眼[镜鏡]|体[检檢]|體檢|打疫苗)/u;
const SERVICE_TIME = /^(?:那|我)?(?:估[计計]|大概|差不多|可能|预计|預計)?(?:早上|[上下]午|晚上|中午)?(?:[一二三四五六七八九十两兩]{1,2}[点點]半?|(?:[01]?\d|2[0-3])(?:[点點]半?|:[0-5]\d))(?:左右|[过過][来來]|到)?[吧哦啊。!\s]*$/u;
const VISIT_QUERY = /^(?:你|您)?(?:等[等下]|一[会會][儿兒]?|待[会會]|稍[后後]|今天|今晚|明天|[上下]午|晚上)?(?:你|您)?(?:在不在家|在家[不吗嗎么麼]?)[?？]/u;
const VISIT_PURPOSE = /(?:去|[来來]|就|想|[顺順]便|打算|准[备備])(?:去|[来來])?(?:看看|看望|探望|拜[访訪]|找|探[视視])(?:你|您)/u;
const DEFERRED_SETUP = /^(?:那|我|我[们們]|咱[们們])?(?:找|挑|[约約]|改)(?:[个個]?[时時][間间]|一?天|[个個]日子)(?:再|去|[来來]|一起|[帮幫]你|[过過][去来來]){0,3}\s*(?:set\s*up|安装|安裝|配置|[调調][试試]|[设設]置)(?:一下|好)?(?:路由器|[电電][脑腦]|[电電][视視]|打印[机機]|[设設][备備])?[。!吧\s]*$/iu;
function personalCue(row) {
  return eligibleForSweep(row) &&
    !/代[为為]|[转轉][发發述]|[转轉][给給]|[转轉][账賬]|[汇匯]款|付款|取款|[收汇匯]款|[银銀]行|[转轉]交|[报報]表|出差|[办辦]公|[领領][导導]|同[学學][说說]|[说說][:：]|[说說]要|[别別]来|不用|不用了|不在家|不了|不方便|[没沒]空|不想|不可以|不帮|不幫|做完|[弄剪修]好[了啦]|[弄剪修]完|刚才|剛才|已[经經]/u.test(row.text);
}

function reviewOmissions(rows, obs, leads) {
  const evidenceId = obs._evidenceId;
  if (obs.isGroup !== false || !obs.title || SELF.test(obs.title) ||
      /@chatroom|@openim/i.test(obs.sessionKey ?? '') ||
      rows.some(r => r && !r.self && r.speaker !== obs.title)) return;
  const covered = new Set(leads.filter(r => r.evidenceId === evidenceId).flatMap(r => r.sourceNos));
  for (const [i, row] of rows.entries()) {
    if (!eligibleForSweep(row) || covered.has(row.n)) continue;
    // 只用紧邻的明确撤回或完成反馈，不能用远处的“好了”消除待核。
    const next = rows[i + 1];
    if (next && close(row, next) &&
        /^(?:算了|不用了|不必了|我已[经經](?:寄|[发發]|交|[带帶])了|[收拿]到了|取消吧)[。!\s]*$/u.test(next.text)) continue;
    const add = (kind, reason, sourceNos = [row.n]) => {
      leads.push({ kind, reason, evidenceId, sourceNos });
      for (const n of sourceNos) covered.add(n);
    };
    if (personalCue(row)) {
      const adjacent = personalCue(next) && close(row, next);
      if (!row.self && VISIT_QUERY.test(row.text) && AVAILABILITY.test(row.text) &&
          adjacent && next.speaker === row.speaker && VISIT_PURPOSE.test(next.text)) {
        add('events', 'visit_proposal');
        continue;
      }
      if (!row.self && AVAILABILITY.test(row.text) && /(?:有空|方便|可(?:以|否)|能否|能不能|可不可以)[帮幫]我/u.test(row.text) &&
          (SERVICE.test(row.text) || /[帮幫]我(?:取|寄|拿|搬|修|照[顾顧]|接送|[带帶])[^?？]{1,15}[?？吗嗎]/u.test(row.text))) {
        add('tasks', 'unaccepted_request');
        continue;
      }
      if (row.self && adjacent && !next.self) {
        if (DEFERRED_SETUP.test(row.text) && /^(?:好(?:的)?|行|可以|没问题|沒問題|ok)(?:[,。!\s]+(?:好的?|行|可以|ok))?[。!\s]*$/iu.test(next.text)) {
          add('tasks', 'setup_unscheduled');
          continue;
        }
        // 本人询问服务，对方询问时间，本人给出估计时段。只标两个实质行。
        const slot = rows[i + 2];
        if (AVAILABILITY.test(row.text) && SERVICE.test(row.text) && /(?:能|可[以否]|方便|有空).{1,16}[?？吗嗎]/u.test(row.text) &&
            /[几幾][点點]|什[么麼][时時]候/u.test(next.text) && personalCue(slot) && slot.self &&
            close(row, slot) && close(next, slot) && SERVICE_TIME.test(slot.text)) {
          add('events', 'proposed_slot', [row.n, slot.n]);
          continue;
        }
      }
    }
    if (!row.self) {
      if (REMINDER_REQUEST.test(row.text)) add('tasks', 'unaccepted_request');
      else if (contactAccepted(rows, i)) add('tasks', 'contact_request_acknowledged');
      continue;
    }
    if (ACCOMPANY.test(row.text)) {
      add('events', 'accompaniment_requested');
      continue;
    }
    if (FOLLOWUP.test(row.text) || LATER_HELP.test(row.text)) {
      add('commitments', 'promised_followup');
      continue;
    }
    const prev = rows[i - 1];
    if (!eligibleForSweep(prev) || prev.self || covered.has(prev.n) || !close(prev, row)) continue;
    if (CHOICE.test(prev.text) && LEANING.test(row.text))
      add('decisions', 'tentative_selection', [prev.n, row.n]);
    if (INVITATION.test(prev.text) && SLOT.test(row.text))
      add('events', 'proposed_slot', [prev.n, row.n]);
  }
}

// 二次按同一 Evidence 查漏。孤立的“发一下号码”不足以说明出行；即使有
// 接送提议，也只引用原文而不纠正或猜测编号。无效行、换人、超时均切断上下文。
function sweepOmissions(rows, evidenceId, leads) {
  // 只扩展同一条待核，不把编号请求另算一件事。
  for (let i = 1; i < rows.length; i++) {
    const offer = rows[i - 1], detail = rows[i];
    if (!offer?.self || !detail?.self || !close(offer, detail) ||
        !unresolved(offer.text) || !unresolved(detail.text) ||
        !RIDE_OFFER.test(offer.text) || !INFO_REQUEST.test(detail.text) ||
        /[电電][话話]|手机|手機|[账帳賬][号號]|[银銀]行|[证證]件|微信|[验驗][证證][码碼]/u.test(detail.text)) continue;
    const lead = leads.findLast(r => r.evidenceId === evidenceId &&
      r.reason === 'transport_offer' && r.sourceNos[0] === offer.n);
    if (lead) lead.sourceNos.push(detail.n);
    else leads.push({ kind: 'events', reason: 'transport_offer', evidenceId, sourceNos: [offer.n, detail.n] });
  }
}

// 所有待核路径共用同一段的身份和撤回校验。保留空位，避免改变后段的引用编号。
export function reviewRows(obs, offset) {
  return reviewEligibility(obs, offset).rows;
}

// 无法解析的单聊必须重试。仅明确的范围排除、分享内容和已撤回请求可跳过二审。
export function reviewEligibility(obs, offset) {
  const lines = (obs.transcript ?? '').split('\n');
  if (obs.kind !== 'wechat_thread' || obs.isGroup !== false || !obs._evidenceId ||
      /@chatroom|@openim/i.test(obs.sessionKey ?? ''))
    return { rows: lines.fill(null), invalid: typeof obs.isGroup !== 'boolean' };
  const rows = lines.map((line, i) => parse(line, offset + i + 1));
  const title = typeof obs.title === 'string' ? obs.title.trim() : '';
  if (obs.title != null && (!title || SELF.test(title) ||
      rows.some(r => r && !r.self && r.speaker !== title))) return { rows: rows.fill(null), invalid: true };
  const invalid = !title || rows.some(r => !r);
  for (const [i, row] of rows.entries()) {
    if (row && /[\u0008]|https?:\/\/|^>/.test(row.text)) rows[i] = null;
  }
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1], next = rows[i];
    if (prev && !prev.self && next && next.speaker === prev.speaker && close(prev, next) &&
        /^(?:算了|不用了|不必了|不要了|不用麻烦了|不用麻煩了|never mind)[。.!！\s]*$/iu.test(next.text))
      rows[i - 1] = null;
  }
  return { rows, invalid };
}

export function reviewWechatActions(observations) {
  const leads = [];
  let n = 0;
  for (const obs of observations) {
    const rows = reviewRows(obs, n);
    n += rows.length;
    const evidenceId = obs._evidenceId;
    let plan, boundary;
    const history = [];
    for (const row of rows) {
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
      const hint = candidate(row);
      if (hint) lead(...hint);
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
    sweepOmissions(rows, evidenceId, leads);
    reviewOmissions(rows, obs, leads);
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

// 仅有身体状态、宽泛的意愿或聊天回应不足以支持本人过往活动或交付。
// 对请求与交付，允许同段的一问一答，但每组至少应有一处明确的行动依据。
const ACTIVITY = /(?:去了|去过|去過|[参參]加|上[课課]|[训訓][练練]|游泳|跑步|打球|打拳|健身|聚餐|聚[会會]|[见見]面|旅行|看[电電]影|演唱[会會]|出[发發]|到[达達]|[骑騎]行|爬山|徒步)|\b(?:went|attended|visited|trained|played|ran|swam|hiked|met)\b/iu;
const DELIVER = /(?:我(?:下次|稍后|稍後|回头|回頭|明天|等下|会|會|来|來|再|可以|先|答应|答應)?(?:[帮幫]你|[发發][给給]你|[给給]你|[负負][责責]|去[办辦]|[处處]理|[联聯]系|安排|寄|交付|弄好|搞定)|我答[应應]你|我保[证證]|\bi(?:[’']ll| will| promise to)\b)/iu;
const ASK = /(?:(?:^|[,。]\s*)[请請](?:你)?|[帮幫]我|麻[烦煩]|[记記]得|提醒我|能不能|可不可以|能否|[发發][给給]我|告[诉訴]我|\b(?:please|could you|can you)\b)/iu;

const NEGATED_ACTIVITY = /[没沒](?:有)?(?:去|参加|參加|上|訓|训|游|跑|打|健|聚|見|见|旅|看|出|到|骑|騎|爬|徒)|不去|不[参參]加|未[参參]加|未去|取消|放[弃棄]|\b(?:not|never|cancelled|canceled|didn[’']t)\b/iu;
const PAST_CUE = /昨[天晚]|之前|上[周週月次]|前天|刚|剛|[过過了]|已[经經]|\b(?:went|attended|visited|trained|played|ran|swam|hiked|met)\b/iu;
const EVENT_TIME = /[明今后後][天早晚]|[周週星期][一二三四五六日天]|[上下]午|晚上|\d{1,2}[:点點时時]|\b(?:today|tomorrow|tonight)\b/iu;
const ACTIVITY_PLAN = /(?:去|[约約]|一起|打算|想|要|准备|準備|[计計][划劃]|可能|可以|安排|[会會]|参加|參加)|\b(?:plan|going|want|may|might)\b/iu;
const OPTION_CUE = /(?:[选選][择擇好哪]|[倾傾]向|[还還]是.{2,}|或者.{2,}|要不要|[没沒]想好|[没沒]定好)|\b(?:choose|decide|whether|either)\b/iu;

function supportsReview(reason, rows) {
  if (reason === 'past_activity') return rows.every(r => r.self && ACTIVITY.test(r.text) &&
    PAST_CUE.test(r.text) && !NEGATED_ACTIVITY.test(r.text) &&
    !/如果|要是|假如|明天|下次|打算|[计計][划劃]|[?？]/u.test(r.text));
  if (reason === 'missing_time' || reason === 'tentative_time' || reason === 'unconfirmed_choice') {
    const event = r => (ACTIVITY.test(r.text) && (ACTIVITY_PLAN.test(r.text) || EVENT_TIME.test(r.text))) ||
      RIDE_OFFER.test(r.text) || SHARED_PLAN.test(r.text);
    const choice = r => OPTION_CUE.test(r.text) && r.text.length >= 5;
    return rows.every(r => unresolved(r.text) && !NEGATED_ACTIVITY.test(r.text) &&
      (r === rows[0] || close(rows[0], r))) &&
      (reason === 'unconfirmed_choice'
        ? rows.every(r => r.self && (choice(r) || RIDE_OFFER.test(r.text) || SHARED_PLAN.test(r.text)))
        : rows.some(r => r.self && event(r)) && rows.every(r => event(r) || EVENT_TIME.test(r.text)));
  }
  if (reason !== 'pending_request' && reason !== 'unclear_delivery') return true;
  const direct = r => unresolved(r.text) && (r.self
    ? DELIVER.test(r.text) || DUTY.test(r.text) || (reason === 'pending_request' && ASK.test(r.text))
    : REQUEST.test(r.text) || DIRECT_REQUEST.test(r.text));
  return rows.every((r, i) => direct(r) ||
    (i > 0 && r.self && ACK.test(r.text) && !rows[i - 1].self && direct(rows[i - 1]) && close(rows[i - 1], r)));
}

// A review is never an action. Preserve separate, independently attributable
// signals while discarding any free text or model-provided schedule.
export function collectWechatReview(chunk, proposals) {
  const review = reviewWechatActions(chunk).map(row => ({ ...row, origin: 'source' }));
  if (!Array.isArray(proposals)) return review;
  const lines = [];
  for (const obs of chunk) {
    for (const row of reviewRows(obs, lines.length)) {
      lines.push(row ? { ...row, evidenceId: obs._evidenceId } : null);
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
    if (rows.some(r => INDIRECT.test(r.text) || WORK.test(r.text)) || !supportsReview(reason, rows)) continue;
    if (reason === 'accepted_boundary') {
      if (!review.some(r => r.origin === 'source' && r.reason === 'boundary_acknowledgment' &&
        r.evidenceId === evidenceId && r.sourceNos.every(n => ordered.includes(n)))) continue;
    } else if (!rows.some(r => r.self && !ACK.test(r.text)) &&
        !(reason === 'pending_request' && rows.some(r => !r.self && (REQUEST.test(r.text) || DIRECT_REQUEST.test(r.text))))) continue;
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
  ['tasks', new Set(['setup_unscheduled', 'contact_request_acknowledged', 'unbound_action', 'discussion_proposal', 'unaccepted_request', 'unresolved_obligation'])],
  ['decisions', new Set(['unbound_action', 'unresolved_matter', 'tentative_selection'])],
  ['commitments', new Set(['unbound_action', 'promised_followup', 'unclear_deliverable', 'boundary_acknowledgment', 'peer_reminder_reply', 'unresolved_peer'])],
  ['events', new Set(['visit_proposal', 'accompaniment_requested', 'unbound_action', 'tentative_class_window', 'activity_without_time', 'peer_cancellation_unmatched',
    'peer_booking_unspecified', 'call_time_unconfirmed', 'shared_day_without_time', 'unresolved_peer',
    'transport_plan_unconfirmed', 'transport_offer', 'shared_proposal', 'proposed_slot',
    'absence_time_unclear', 'peer_attendance_unclear'])],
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
