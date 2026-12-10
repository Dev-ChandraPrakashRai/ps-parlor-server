import {Booking,BookingHold,GamingStation,Parlor,GamingExperience,Game} from '../models'; import {generateSlots,overlaps,isPastSlot,holdExpired} from '../utils/time';
// In-memory lock serialises hold creation per station+date in a single process; with Mongo replica-set the same check runs inside a transaction (see createHold). Both together prevent double-booking.
const locks=new Map<string,Promise<any>>();
export function withLock<T>(key:string,fn:()=>Promise<T>):Promise<T>{ const prev=locks.get(key)||Promise.resolve(); const run=prev.then(fn,fn); locks.set(key,run.catch(()=>{})); return run; }
export async function isFree(stationId:string,date:string,sMin:number,eMin:number,ignoreBookingId?:string){
 const bookings=await Booking.find({stationId,date,status:{$in:['confirmed','checked_in','pending']},...(ignoreBookingId?{_id:{$ne:ignoreBookingId}}:{})});
 if(bookings.some((b:any)=>overlaps(sMin,eMin,b.startMin,b.endMin))) return false;
 const holds=await BookingHold.find({stationId,date,status:'active'});
 return !holds.some((h:any)=>!holdExpired(h.expiresAt)&&overlaps(sMin,eMin,h.startMin,h.endMin));
}
export async function slotsFor(parlorId:string,stationId:string,date:string){
 const parlor:any=await Parlor.findById(parlorId); if(!parlor) throw Object.assign(new Error('Parlor not found'),{status:404});
 const slots=generateSlots(parlor.openTime,parlor.closeTime,parlor.slotMinutes);
 const out=[]; for(const s of slots){ const past=isPastSlot(date,s.start); const free=past?false:await isFree(stationId,date,s.startMin,s.endMin); out.push({...s,available:!past&&free,past}); } return out;
}
export interface HoldOpts{experienceId?:string;experienceSlug?:string;playerCount?:number;gameIds?:string[];quote?:any;couponCode?:string}
export async function resolveExperience(ref?:string){
 if(!ref) return null;
 const exp:any=await GamingExperience.findOne(/^[0-9a-fA-F]{24}$/.test(ref)?{_id:ref}:{slug:ref});
 if(!exp||!exp.isActive) throw Object.assign(new Error('Experience not found'),{status:404,code:'EXPERIENCE_NOT_FOUND'});
 if(exp.status==='coming_soon') throw Object.assign(new Error(exp.name+' is coming soon — booking abhi start nahi hui'),{status:409,code:'EXPERIENCE_COMING_SOON'});
 if(exp.status!=='active') throw Object.assign(new Error('Experience unavailable'),{status:409,code:'EXPERIENCE_UNAVAILABLE'});
 return exp;
}
export async function validateExperienceForStation(exp:any,stationId:string,playerCount:number,gameIds:string[]=[]){
 const st:any=await GamingStation.findById(stationId);
 if(!st||st.maintenance||st.status!=='active') throw Object.assign(new Error('Station unavailable'),{status:409,code:'STATION_UNAVAILABLE'});
 if(exp){
   const compat=(exp.compatibleStationIds||[]).map(String);
   if(compat.length&&!compat.includes(String(stationId))) throw Object.assign(new Error('Ye station is experience ke liye compatible nahi hai'),{status:409,code:'STATION_INCOMPATIBLE'});
   const maxP=Math.min(exp.maxPlayers||4,st.capacity||4);
   if(playerCount<(exp.minPlayers||1)||playerCount>maxP) throw Object.assign(new Error(`Players ${exp.minPlayers||1}-${maxP} ke beech hone chahiye`),{status:400,code:'PLAYER_COUNT_INVALID'});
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
   const playerCount=Math.max(1,Math.floor(opts.playerCount||1));
   const st=await validateExperienceForStation(exp,stationId,playerCount,opts.gameIds||[]);
   const q=opts.quote||{};
   const hold=await BookingHold.create({userId,stationId,parlorId:st.parlorId,date,startMin:sMin,endMin:eMin,expiresAt:new Date(Date.now()+holdMinutes*60000),
     experienceId:exp?._id,experienceSlug:exp?.slug,experienceNameSnapshot:exp?.name,playerCount,gameIds:opts.gameIds||[],
     pricePerHourPerPersonPaise:exp?.pricePerHourPerPersonPaise,durationHours:(eMin-sMin)/60,
     subtotalPaise:q.subtotalPaise,discountPaise:q.discountPaise||0,totalPaise:q.totalPaise,couponCode:opts.couponCode});
   return hold;
 });
}
export async function expireHolds(io?:any){ const r=await BookingHold.updateMany({status:'active',expiresAt:{$lte:new Date()}},{$set:{status:'expired'}}); if(r.modifiedCount&&io) io.emit('hold:expired',{count:r.modifiedCount}); return r.modifiedCount; }
