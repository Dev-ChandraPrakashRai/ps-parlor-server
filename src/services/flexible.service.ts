// Flexible Booking V2 — one interval engine for walk-in Start Now and
// online whole-minute starts. Times inside a business day are minutes
// since midnight IST (float for exact walk-in seconds, e.g. 16:37:24 =
// 997.4); scheduledStartAt/scheduledEndAt store the UTC instants.
// Overlap is half-open [start,end): 16:37-17:37 and 17:37-18:37 coexist,
// 17:36 conflicts. Never round an occupied end down.
import {overlaps,toHHMM} from '../utils/time';

export const OPEN_MIN=10*60, CLOSE_MIN=23*60;
export const DURATIONS_MIN=[30,60,90,120,150,180]; // 30-min increments

export function istParts(now=new Date()){
  const p=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).formatToParts(now);
  const g=(t:string)=>+(p.find(x=>x.type===t)?.value||0);
  const date=`${g('year')}-${String(g('month')).padStart(2,'0')}-${String(g('day')).padStart(2,'0')}`;
  const minutes=(g('hour')%24)*60+g('minute')+g('second')/60;
  return {date,minutes,hour:g('hour')%24,minute:g('minute'),second:g('second')};
}
export const istToday=(now=new Date())=>istParts(now).date;
// IST wall date + minutes -> UTC instant (IST = UTC+5:30, no DST).
export function istToUtc(date:string,minutes:number):Date{
  return new Date(new Date(`${date}T00:00:00+05:30`).getTime()+minutes*60000);
}
export const ceilMinute=(m:number)=>Math.ceil(m-1e-9);
export const fmtMin=(m:number)=>toHHMM(Math.floor(m));

export interface Busy{startMin:number;endMin:number;kind?:string}
export function mergeBusy(busy:Busy[]):Busy[]{
  const sorted=[...busy].filter(b=>b.endMin>b.startMin).sort((a,b)=>a.startMin-b.startMin);
  const out:Busy[]=[];
  for(const b of sorted){
    const last=out[out.length-1];
    if(last&&b.startMin<=last.endMin) last.endMin=Math.max(last.endMin,b.endMin);
    else out.push({...b});
  }
  return out;
}
// Free gaps inside business hours, not before `floorMin` (now for today).
export function freeGaps(busy:Busy[],floorMin=OPEN_MIN,openMin=OPEN_MIN,closeMin=CLOSE_MIN){
  const gaps:{startMin:number;endMin:number}[]=[]; let cur=Math.max(openMin,floorMin);
  for(const b of mergeBusy(busy)){
    if(b.startMin>cur) gaps.push({startMin:cur,endMin:Math.min(b.startMin,closeMin)});
    cur=Math.max(cur,b.endMin);
    if(cur>=closeMin) break;
  }
  if(cur<closeMin) gaps.push({startMin:cur,endMin:closeMin});
  return gaps.filter(g=>g.endMin>g.startMin);
}
// Duration-aware: earliest whole-minute start + suggested starts
// (15-min marks + each gap's exact boundary, e.g. 17:37 after a walk-in).
export function suggestedStarts(busy:Busy[],durationMin:number,floorMin=OPEN_MIN,openMin=OPEN_MIN,closeMin=CLOSE_MIN){
  const gaps=freeGaps(busy,floorMin,openMin,closeMin);
  const starts=new Set<number>();
  for(const g of gaps){
    const first=ceilMinute(g.startMin);
    if(first+durationMin<=g.endMin) starts.add(first);
    for(let m=Math.ceil(g.startMin/15)*15;m+durationMin<=g.endMin;m+=15) starts.add(m);
  }
  const sorted=[...starts].sort((a,b)=>a-b);
  return {gaps,earliestStartMin:sorted.length?sorted[0]:null,
    suggested:sorted.map(m=>({startMin:m,start:fmtMin(m),endMin:m+durationMin,end:fmtMin(m+durationMin)}))};
}
export function fitsAt(busy:Busy[],startMin:number,durationMin:number,bufferMin=0){
  return !busy.some(b=>overlaps(startMin-bufferMin,startMin+durationMin+bufferMin,b.startMin,b.endMin));
}
export function validateInterval(date:string,startMin:number,durationMin:number,now=new Date(),openMin=OPEN_MIN,closeMin=CLOSE_MIN){
  const err=(status:number,code:string,message:string)=>Object.assign(new Error(message),{status,code});
  if(!DURATIONS_MIN.includes(durationMin)) throw err(400,'INVALID_DURATION','Duration 30 min ke steps me 30 min se 3 ghante tak ho sakta hai');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw err(400,'INVALID_DATE','Date galat hai');
  const today=istToday(now);
  if(date<today) throw err(422,'PAST_DATE','Purani date par booking nahi ho sakti');
  const horizon=new Date(now.getTime()+30*86400000);
  if(date>istToday(horizon)) throw err(422,'BEYOND_HORIZON','Booking sirf 30 din aage tak ho sakti hai');
  if(startMin<openMin) throw err(422,'BEFORE_OPENING',`Parlor ${fmtMin(openMin)} baje khulta hai`);
  if(startMin+durationMin>closeMin) throw err(422,'ENDS_AFTER_CLOSING',`Session ${fmtMin(closeMin)} (band hone) se pehle khatam hona chahiye — chhota duration chuno`);
  if(date===today&&startMin<=istParts(now).minutes) throw err(422,'START_IN_PAST','Ye time nikal gaya — aage ka time chuno');
}
