import {Booking,BookingHold,GamingStation,Parlor,GamingExperience,Game} from '../models'; import {generateSlots,overlaps,isPastSlot,holdExpired} from '../utils/time'; import {dbSlugFor,publicSlugFor,validatePlayerCount,defFor,resolveExperienceStatus} from '../config/experiences'; import {stationSupportsExperience} from './experience.service';
// In-memory lock serialises hold creation per station+date in a single process; with Mongo replica-set the same check runs inside a transaction (see createHold). Both together prevent double-booking.
const locks=new Map<string,Promise<any>>();
export function withLock<T>(key:string,fn:()=>Promise<T>):Promise<T>{ const prev=locks.get(key)||Promise.resolve(); const run=prev.then(fn,fn); locks.set(key,run.catch(()=>{})); return run; }
export async function isFree(stationId:string,date:string,sMin:number,eMin:number,ignoreBookingId?:string){
 const bookings=await Booking.find({stationId,date,status:{$in:['confirmed','checked_in','pending']},...(ignoreBookingId?{_id:{$ne:ignoreBookingId}}:{})});
 if(bookings.some((b:any)=>overlaps(sMin,eMin,b.startMin,b.endMin))) return false;
 const holds=await BookingHold.find({stationId,date,status:'active'});
 return !holds.some((h:any)=>!holdExpired(h.expiresAt)&&overlaps(sMin,eMin,h.startMin,h.endMin));
}
export interface BusyInterval{startMin:number;endMin:number}
export function intervalFree(busy:BusyInterval[],sMin:number,eMin:number){
 return !busy.some(b=>overlaps(sMin,eMin,b.startMin,b.endMin));
}
// All busy intervals for many stations on one date in TWO queries total.
// The old path ran 2 sequential queries per slot per station (and the user
// app called it once per start hour), i.e. thousands of Atlas round-trips
// per booking-page load — the ~22s station loading seen live 2026-12-10.
export async function busyByStation(stationIds:string[],date:string):Promise<Map<string,BusyInterval[]>>{
 const out=new Map<string,BusyInterval[]>(stationIds.map(id=>[String(id),[]]));
 if(!stationIds.length) return out;
 const [bookings,holds]=await Promise.all([
  Booking.find({stationId:{$in:stationIds},date,status:{$in:['confirmed','checked_in','pending']}}).select('stationId startMin endMin').lean(),
  BookingHold.find({stationId:{$in:stationIds},date,status:'active',expiresAt:{$gt:new Date()}}).select('stationId startMin endMin').lean(),
 ]);
 for(const b of [...bookings,...holds] as any[]) out.get(String(b.stationId))?.push({startMin:b.startMin,endMin:b.endMin});
 return out;
}
export async function slotsFor(parlorId:string,stationId:string,date:string){
 const [parlor,busyMap]:any[]=await Promise.all([Parlor.findById(parlorId),busyByStation([stationId],date)]);
 if(!parlor) throw Object.assign(new Error('Parlor not found'),{status:404});
 const busy=busyMap.get(String(stationId))||[];
 return generateSlots(parlor.openTime,parlor.closeTime,parlor.slotMinutes)
  .map(s=>{ const past=isPastSlot(date,s.start); return {...s,available:!past&&intervalFree(busy,s.startMin,s.endMin),past}; });
}
// Availability rows for every station across several start times, computed
// from one batched busy-interval fetch. Same row shape and same semantics
// as the old per-range /availability/stations loop: a range is free when
// every generated slot inside it is neither past nor busy.
export async function stationsAvailability(opts:{parlorId:string;date:string;ranges:{start:string;startMin:number;endMin:number}[];exp?:any;players?:number;wantedGames?:string[]}){
 const {parlorId,date,ranges,exp}=opts; const players=opts.players||1; const wantedGames=opts.wantedGames||[];
 const [parlor,sts]:any[]=await Promise.all([
  Parlor.findById(parlorId),
  GamingStation.find({parlorId,status:{$ne:'hidden'}}).populate('consoleTypeId'),
 ]);
 if(!parlor) throw Object.assign(new Error('Parlor not found'),{status:404});
 const busyMap=await busyByStation(sts.map((s:any)=>String(s._id)),date);
 const daySlots=generateSlots(parlor.openTime,parlor.closeTime,parlor.slotMinutes)
  .map(s=>({...s,past:isPastSlot(date,s.start)}));
 const byStart:Record<string,any[]>={};
 for(const r of ranges){
  const inRange=daySlots.filter(x=>x.startMin>=r.startMin&&x.endMin<=r.endMin);
  byStart[r.start]=sts.map((s:any)=>{
   let compatible=true;
   if(exp){ if(!stationSupportsExperience(exp.slug,s,exp)) compatible=false;
     if(players>Math.min(exp.maxPlayers||4,s.capacity||4)) compatible=false;
     if(wantedGames.length&&(exp.compatibleGameIds||[]).length){ const okIds=new Set((exp.compatibleGameIds||[]).map(String)); if(wantedGames.some(id=>!okIds.has(id))) compatible=false; } }
   const busy=busyMap.get(String(s._id))||[];
   const free=inRange.every(x=>!x.past&&intervalFree(busy,x.startMin,x.endMin));
   const stStatus=s.maintenance||s.status==='maintenance'?'maintenance':s.status;
   return {station:s,stationStatus:stStatus,available:compatible&&free&&stStatus==='active',compatible};
  });
 }
 return byStart;
}
export interface HoldOpts{experienceId?:string;experienceSlug?:string;playerCount?:number;gameIds?:string[];quote?:any;couponCode?:string}
export async function resolveExperience(ref?:string){
 if(!ref) return null;
 const exp:any=await GamingExperience.findOne(/^[0-9a-fA-F]{24}$/.test(ref)?{_id:ref}:{slug:dbSlugFor(ref)});
 const def=defFor(ref);
 if(!exp&&!def) throw Object.assign(new Error('Experience not found'),{status:404,code:'EXPERIENCE_NOT_FOUND'});
 // Owner status control: only 'active' is bookable. coming_soon and hidden
 // (incl. legacy inactive/isActive=false) reject hold/quote/booking alike.
 const status=resolveExperienceStatus(exp,def||{status:'active'});
 if(status!=='active') throw Object.assign(new Error((exp?.name||def?.name)+' '+(status==='hidden'?'abhi available nahi hai':status==='maintenance'?'maintenance me hai — booking kuch der band hai':'is coming soon — booking abhi start nahi hui')),{status:422,code:'EXPERIENCE_UNAVAILABLE'});
 if(!exp) throw Object.assign(new Error('Experience not found'),{status:404,code:'EXPERIENCE_NOT_FOUND'});
 return exp;
}
export async function validateExperienceForStation(exp:any,stationId:string,playerCount:number,gameIds:string[]=[]){
 const st:any=await GamingStation.findById(stationId).populate('consoleTypeId');
 if(!st||st.maintenance||st.status!=='active') throw Object.assign(new Error('Station unavailable'),{status:409,code:'STATION_UNAVAILABLE'});
 validatePlayerCount(playerCount);
 if(exp){
   // PS5 experience -> PS5 station, PS4 -> PS4 station, Steering Wheel ->
   // PS5 station with the steering-wheel equipment flag (Station 1).
   if(!stationSupportsExperience(exp.slug,st,exp)) throw Object.assign(new Error('Ye station is experience ke liye compatible nahi hai'),{status:422,code:'STATION_INCOMPATIBLE'});
   const maxP=Math.min(exp.maxPlayers||4,st.capacity||4);
   if(playerCount<(exp.minPlayers||1)||playerCount>maxP) throw Object.assign(new Error(`Players ${exp.minPlayers||1}-${maxP} ke beech hone chahiye`),{status:422,code:'PLAYER_COUNT_INVALID'});
   if(gameIds.length&&(exp.compatibleGameIds||[]).length){
     const okIds=new Set((exp.compatibleGameIds||[]).map(String));
     const bad=gameIds.filter(id=>!okIds.has(String(id)));
     if(bad.length) throw Object.assign(new Error('Selected game is experience ke saath compatible nahi hai'),{status:400,code:'GAME_INCOMPATIBLE'});
   }
   if(gameIds.length){
     const gs:any[]=await Game.find({_id:{$in:gameIds}});
     const tooMany=gs.find(g=>(g.maxPlayers||4)<playerCount);
     if(tooMany) throw Object.assign(new Error(tooMany.title+' me maximum '+(tooMany.maxPlayers||4)+' players supported hain'),{status:400,code:'GAME_PLAYER_LIMIT'});
   }
 }
 return st;
}
export async function createHold(userId:string,stationId:string,date:string,sMin:number,eMin:number,holdMinutes:number,opts:HoldOpts={}){
 // Physical station slot is the lock unit (never the experience), so two
 // experiences can never double-book the same station at the same time.
 return withLock(`${stationId}:${date}`,async()=>{
   if(!(await isFree(stationId,date,sMin,eMin))) throw Object.assign(new Error('Slot already reserved'),{status:409,code:'SLOT_TAKEN'});
   const exp=await resolveExperience(opts.experienceSlug||opts.experienceId);
   const playerCount=validatePlayerCount(opts.playerCount??1);
   const st=await validateExperienceForStation(exp,stationId,playerCount,opts.gameIds||[]);
   const q=opts.quote||{};
   const hold=await BookingHold.create({userId,stationId,parlorId:st.parlorId,date,startMin:sMin,endMin:eMin,expiresAt:new Date(Date.now()+holdMinutes*60000),
     experienceId:exp?._id,experienceSlug:exp?publicSlugFor(exp.slug):undefined,experienceName:exp?.name,experienceNameSnapshot:exp?.name,playerCount,gameIds:opts.gameIds||[],
     pricePerHourPerPersonPaise:exp?.pricePerHourPerPersonPaise,durationHours:(eMin-sMin)/60,
     subtotalPaise:q.subtotalPaise,discountPaise:q.discountPaise||0,totalPaise:q.totalPaise,couponCode:opts.couponCode});
   return hold;
 });
}
export async function expireHolds(io?:any){ const r=await BookingHold.updateMany({status:'active',expiresAt:{$lte:new Date()}},{$set:{status:'expired'}}); if(r.modifiedCount&&io) io.emit('hold:expired',{count:r.modifiedCount}); return r.modifiedCount; }
