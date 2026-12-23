import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { routeDualIntake } from './route-dual-intake.mjs';
import { classifyFlightEvidence, extractFlightLegs } from './wechat-itinerary.mjs';

const invoke = promisify(execFile);
const allowed = new Set(['wechat','feishu_im','feishu_mail','gmail']);
const flightTitle = /^私人航班 [A-Z][A-Z0-9]\d{3,4}$/u;
const tripCue = /行程|航班|機票|机票|班機|班机|改签|改簽|值机|值機|登机|登機|客票|国泰|國泰|航旅|來上海|来上海|香港|浦东|浦東|虹桥|虹橋|机场|機場|旅遊|旅游|回台北|回台灣|回台湾|起飞|起飛|到达|到達|落地|\b(?:CX|MU|CA|CZ|FM|HO|HX|UO|BR|CI)\s*\d{3,4}\b|boarding|itinerary|e-?ticket|flight/iu;
const familyLabel = /^(?:爸(?: Father)?|爸爸|父親|父亲|媽(?: Mother)?|妈妈|母親|母亲|Serena)$/iu;
const ATTACHMENT_ROW_RE = /^(?:图片|圖片|image|文件|file|pdf)$/iu;

export async function recognizePrivateImages(chat, capturedRows, budget, minMs, maxMs, wx = 'wx') {
  const rows = capturedRows.filter((r,i) => (ATTACHMENT_ROW_RE.test(r.type ?? '') || Boolean(r.attachment_id)) &&
    Number(r.timestamp)*1000 >= minMs && Number(r.timestamp)*1000 <= maxMs &&
    (familyLabel.test(chat.name) ||
      tripCue.test(String(r.file_name ?? r.filename ?? r.content ?? '')) ||
      capturedRows.slice(Math.max(i-2,0),i+3).some(m=>tripCue.test(String(m.content ?? m.file_name ?? '')))));
  if (!rows.length) return {events:[],pending:0};
  if (process.platform!=='darwin' || budget.count>=8) return {events:[],pending:rows.length};
  const run = async (exe,args) => (await invoke(exe,args,{timeout:20000,maxBuffer:2*1024*1024})).stdout;
  let attachments;
  try { attachments=JSON.parse(await run(wx,['attachments',chat.username,'-n','120','--json'])).attachments; }
  catch { return {events:[],pending:rows.length}; }
  const events=[]; let pending=0;
  for(const row of rows) {
    const isFileRow = /^(?:文件|file|pdf)$/iu.test(row.type ?? '') || /\.pdf$/iu.test(String(row.file_name ?? row.filename ?? ''));
    const allowedKinds = isFileRow ? new Set(['file', 'pdf', 'document']) : new Set(['image']);
    const matches=(Array.isArray(attachments)?attachments:[]).filter(a=>
      (row.attachment_id ? a.attachment_id === row.attachment_id : allowedKinds.has(String(a.kind ?? '').toLowerCase()) && Number(a.timestamp)===Number(row.timestamp)) &&
      a.attachment_id);
    if(matches.length!==1||budget.count>=8){pending++;continue;}
    budget.count++;
    const dir=await mkdtemp(join(tmpdir(),'mdn-flight-vision-'));
    try {
      const targetName = isFileRow ? 'attachment.pdf' : 'image.jpg';
      await run(wx,['extract',matches[0].attachment_id,'-o',join(dir,targetName)]);
      const files=(await readdir(dir)).filter(f=>/^(?:image\.(jpg|jpeg|png|webp)|attachment\.pdf)$/iu.test(f));
      if(files.length!==1){pending++;continue;}
      const extractedPath = join(dir, files[0]);
      const ocr = /\.pdf$/iu.test(files[0])
        ? await run('/usr/bin/python3', ['-c', 'import sys,re; data=open(sys.argv[1],"rb").read().decode("latin1","ignore"); print(" ".join(re.findall(r"[\\x20-\\x7e\\u4e00-\\u9fff]{3,}", data))[:20000])', extractedPath]).catch(() => '')
        : await run('/usr/bin/swift',[fileURLToPath(new URL('./wechat-itinerary-ocr.swift',import.meta.url)),extractedPath]);
      const i=capturedRows.indexOf(row);
      const context=capturedRows.slice(Math.max(i-2,0),i+3).filter(r=>/^(?:文本|text)$/iu.test(r.type ?? '')).map(r=>String(r.content??'')).join(' ');
      const legs=extractFlightLegs(ocr, Number(row.timestamp)*1000);
      if(!legs.length) pending++;
      const sourceOccurredAt = new Date(Number(row.timestamp)*1000).toISOString();
      const sourceMessageId = String(row.id ?? row.msg_id ?? row.server_id ?? matches[0].attachment_id ?? '');
      for(const leg of legs) {
        const fact=classifyFlightEvidence(leg, context+(familyLabel.test(chat.name)?' 家人':''));
        if(!fact) pending++;
        else if(fact.scope==='personal') events.push({ ...fact, observedAt: sourceOccurredAt, ...(sourceMessageId ? { sourceMessageId } : {}) });
      }
    } catch { pending++; }
    finally { await rm(dir,{recursive:true,force:true}); }
  }
  return {events,pending};
}

export function routePersonalFacts(conversations, images, since, now) {
  const min=Date.parse(since), max=Date.parse(now);
  if(!Number.isFinite(min)||!Number.isFinite(max)||min>max) return {personalEvents:[],reschedules:[]};
  const facts=conversations.filter(c=>allowed.has(c.channel)).map(c=>({...c,messages:(c.messages??[]).filter(m=>{
    const ts=Date.parse(m.occurredAt);
    return m.fromSessionSummary!==true && Number.isFinite(ts) && ts>=min && ts<=max;
  })}));
  return routeDualIntake(facts,images);
}

function validFact(ev) {
  if(ev?.scope!=='personal'||ev?.operation!=='create'||!allowed.has(ev.sourceChannel)) return false;
  if(!Number.isFinite(Date.parse(ev.startAt))||!(Date.parse(ev.endAt)>Date.parse(ev.startAt))) return false;
  return (ev.eventKind==='personal_booking'&&ev.title==='私人晚餐') ||
    (ev.eventKind==='personal_travel'&&ev.sourceChannel==='wechat'&&flightTitle.test(ev.title)&&/^[A-Z]{3} → [A-Z]{3}$/u.test(ev.location??''));
}

const sameWindow=(p,f)=>Date.parse(p.startAt??p.window?.startAt)===Date.parse(f.startAt)&&
  Date.parse(p.endAt??p.window?.endAt)===Date.parse(f.endAt);
const keyFor=ev=>'shared-'+createHash('sha256').update(JSON.stringify([ev.eventKind,ev.title,new Date(ev.startAt).toISOString(),new Date(ev.endAt).toISOString()])).digest('hex').slice(0,40);
const exactScope=(row,key,ev)=>row?.dedupeKey===key&&row.accessScope==='PRIVATE'&&sameWindow(row,ev);

const guard='shared-private-calendar-v1';
const ownCalendar = process.env.MDN_OWN_FEISHU_CALENDAR_ID || '';
const syncKey=(verb,x)=>'shared-'+verb+'-'+createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,36);
async function getPersonalEvents(client,start) {
  const at=Date.parse(start);
  const r=await client.evaluateFunction('ListEvents',{includeCancelled:true,startAfter:new Date(at-1000).toISOString(),startBefore:new Date(at+1000).toISOString()});
  if(!Array.isArray(r?.items))throw new Error('personal_list_incomplete');
  return r.items;
}
async function queueCalendar(client,row,operation,args,identity) {
  const key=syncKey(operation,identity);
  const prior=row.externalSyncs?.filter(e=>e.id==='psync-'+key)??[];
  if(prior.length>1)throw new Error('multiple calendar receipts');
  if(prior.length===1){
    if(prior[0].status==='failed')throw new Error('calendar effect awaiting recovery');
    return false;
  }
  await client.applyAction('RequestSelfSync',key,{
    syncRecordId:key,title:'私人日历 '+operation,targetSummary:'本人私人日历',operation,connector:'feishu_calendar',
    accessScope:'PRIVATE',event:row.ref,payloadJson:JSON.stringify({guard,calendarId:ownCalendar,...args}),
  });
  const rr=await client.call('/ontology/query',{query:{type:'ExternalSyncRecord',where:{id:'psync-'+key}}});
  if(rr.status!==200||rr.data?.items?.length!==1)throw new Error('calendar queue readback failed');
  return true;
}

export async function deliverPersonalFacts({personalEvents=[],reschedules=[]},{client,now=Date.now(),calendarFrom=null}={}) {
  const useCalendar=Number.isFinite(Date.parse(calendarFrom));
  const result={written:0,alreadyPresent:0,pending:0,failed:0,createQueued:0,rescheduleQueued:0,deleteQueued:0};
  if(!personalEvents.length&&!reschedules.length)return result;
  if(!client)throw new Error('personal_client_required');
  const changes=new Map();
  for(const c of reschedules){
    const key=JSON.stringify([Date.parse(c.oldStartAt),c.itemKind,c.flightCode??null]);
    const variants=changes.get(key)??new Map();
    variants.set(JSON.stringify([c.operation,c.newStartAt??null,c.newEndAt??null]),c);
    changes.set(key,variants);
  }
  for(const ev of personalEvents) {
    if(!validFact(ev)||Date.parse(ev.startAt)<=now){result.pending++;continue;}
    if(useCalendar&&reschedules.some(c=>Number.isFinite(Date.parse(c.observedAt))&&
      Date.parse(c.observedAt)>=Date.parse(calendarFrom)&&Date.parse(c.oldStartAt)===Date.parse(ev.startAt))){
      result.pending++;continue;
    }
    const dedupeKey=keyFor(ev);
    const get=()=>getPersonalEvents(client,ev.startAt);
    try {
      const rows=await get();
      const keyRead=await client.call('/ontology/query',{query:{type:'Event',where:{dedupeKey}}});
      if(keyRead.status!==200||!Array.isArray(keyRead.data?.items))throw new Error('personal_key_read_failed');
      const keyRows=keyRead.data.items;
      if(keyRows.length>1||keyRows.some(x=>x.properties?.accessScope!=='PRIVATE'))throw new Error('personal_key_not_unique');
      const exact=rows.filter(p=>p.dedupeKey===dedupeKey);
      if(keyRows.length===1&&(!exact.length||['cancelled','completed'].includes(keyRows[0].properties?.status))) {
        result.alreadyPresent++;continue; // terminal (completed/cancelled) or superseded; do not recreate on replay
      }
      let row;
      if(exact.length) {
        if(exact.length===1&&exactScope(exact[0],dedupeKey,ev)){result.alreadyPresent++;row=exact[0];}
        else {result.pending++;continue;}
      } else {
        if(rows.some(p=>sameWindow(p,ev)&&!['cancelled'].includes(p.status))) {result.pending++;continue;}
        const flightCode = ev.eventKind==='personal_travel' ? (ev.title.match(/\b([A-Z][A-Z0-9]\d{3,4})\b/)?.[1] ?? undefined) : undefined;
        const input={dedupeKey,title:ev.title,eventKind:ev.eventKind,
          window:{startAt:ev.startAt,endAt:ev.endAt,timezone:'Asia/Shanghai'},status:'confirmed',
          timeStatus:'confirmed',basisKind:'observed',sourceChannel:ev.sourceChannel,accessScope:'PRIVATE',
          ...(ev.sourceMessageId?{sourceMessageId:ev.sourceMessageId}:{}),
          ...(ev.observedAt?{sourceOccurredAt:ev.observedAt}:{}),
          ...(flightCode?{flightNumber:flightCode,carrierCode:flightCode.slice(0,2)}:{}),
          ...(ev.eventKind==='personal_travel'?{locationText:ev.location,locationStatus:'confirmed'}:{})};
        await client.applyAction('ScheduleEvent',dedupeKey,input);
        const reread=(await get()).filter(p=>exactScope(p,dedupeKey,ev));
        if(reread.length!==1)throw new Error('personal_readback_mismatch');
        row=reread[0];result.written++;
      }
      if(useCalendar&&['confirmed','proposed'].includes(row.status)&&!row.externalCalendarEventId&&
         Date.parse(ev.observedAt)>=Date.parse(calendarFrom)) {
        if(await queueCalendar(client,row,'calendar_create',{summary:ev.title,startAt:ev.startAt,endAt:ev.endAt},[dedupeKey]))result.createQueued++;
      }
    } catch {result.failed++;}
  }
  for(const variants of changes.values()) {
    if(variants.size!==1){result.pending+=variants.size;continue;}
    const change=variants.values().next().value;
    if(!useCalendar||change.ownerConfirmed!==true||!['cancel','reschedule'].includes(change.operation)||Date.parse(change.observedAt)<Date.parse(calendarFrom)||
      !Number.isFinite(Date.parse(change.observedAt))||!(Date.parse(change.oldStartAt)>now)||
      (change.operation==='reschedule'&&!(Date.parse(change.newStartAt)>now&&Date.parse(change.newEndAt)>Date.parse(change.newStartAt)))) {
      result.pending++;continue;
    }
    try {
      const rows=await getPersonalEvents(client,change.oldStartAt);
      const candidates=rows.filter(r=>r.accessScope==='PRIVATE'&&r.calendarProvider==='feishu_primary'&&
        r.calendarSyncState==='synced'&&r.externalCalendarEventId&&r.ref?.id&&['confirmed','proposed'].includes(r.status)&&
        Date.parse(r.startAt)===Date.parse(change.oldStartAt)&&Date.parse(r.endAt)>Date.parse(r.startAt)&&
        (change.itemKind==='flight' ? !!change.flightCode&&r.eventKind==='personal_travel'&&
          String(r.title??'').toUpperCase().match(/\b[A-Z][A-Z0-9]\d{3,4}\b/g)?.includes(change.flightCode)
          : /晚餐|聚餐|dinner/iu.test(r.title??'')));
      if(candidates.length!==1){result.pending++;continue;}
      const row=candidates[0], cancel=change.operation==='cancel';
      const common={eventId:row.externalCalendarEventId,expectedStartAt:row.startAt,expectedEndAt:row.endAt};
      const args=cancel?common:{...common,startAt:change.newStartAt,endAt:change.newEndAt};
      if(await queueCalendar(client,row,cancel?'calendar_delete':'calendar_update',args,[row.ref.id,...Object.values(args)]))
        result[cancel?'deleteQueued':'rescheduleQueued']++;
    } catch {result.failed++;}
  }
  return result;
}

export async function makeProductionPersonalClient() {
  const home=join(homedir(),'.mdn-personal');
  const doc=JSON.parse(await readFile(join(home,'tokens.json'),'utf8'));
  const token=doc?.tokens?.['schedule-sync']?.token;
  if(typeof token!=='string'||token.length<16)throw new Error('personal_schedule_token_unavailable');
  const url='http://127.0.0.1:4781';
  const health=await fetch(url+'/health',{redirect:'error',signal:AbortSignal.timeout(5000)}).then(r=>r.ok?r.json():null);
  if(health?.status!=='ok'||typeof health.ontologyRelease!=='string')throw new Error('incorrect_personal_gateway');
  const {createPersonalOntologyClient}=await import(pathToFileURL(join(home,'runtime','sync','sync-personal-life.mjs')));
  return createPersonalOntologyClient(url,token);
}

// Remove only explicit private scheduling fragments. Keep business fragments
// and original provider IDs for the existing company D1 exporter.
export function removePrivateScheduleFragments(convs) {
  const cue=/家人|我爸|爸爸|我妈|我媽|媽媽|妈妈|父親|父亲|私人|家庭|personal dinner|my (?:dad|mom|family)/iu;
  const scheduling=/晚餐|聚餐|吃飯|吃饭|行程|航班|機票|机票|改期|改到|移到|dinner|reschedul/iu;
  const privateSchedule=t=>cue.test(String(t??''))&&scheduling.test(String(t??''));
  return convs.flatMap(c=>{
    let changed=privateSchedule(c.subject);
    const messages=(c.messages??[]).flatMap(m=>{
      if(!privateSchedule(m.text)) return [m];
      const old=String(m.text??'');
      const parts=old.split(/[。；;\n]+/u).map(x=>x.trim()).filter(Boolean);
      if(!parts.some(privateSchedule)) return [{...m,text:old}];
      changed=true;
      const kept=parts.filter(x=>!privateSchedule(x));
      return kept.length?[{...m,text:kept.join('；')}]:[];
    });
    if(!changed) return [c];
    return messages.length?[{...c,subject:privateSchedule(c.subject)?'':c.subject,messages}]:[];
  });
}
