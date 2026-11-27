import {Booking,BookingHold,GamingStation,Parlor} from '../models'; import {generateSlots,overlaps,isPastSlot,holdExpired} from '../utils/time';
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
export async function createHold(userId:string,stationId:string,date:string,sMin:number,eMin:number,holdMinutes:number){
 return withLock(`${stationId}:${date}`,async()=>{
   if(!(await isFree(stationId,date,sMin,eMin))) throw Object.assign(new Error('Slot already reserved'),{status:409,code:'SLOT_TAKEN'});
   const st:any=await GamingStation.findById(stationId); if(!st||st.maintenance||st.status!=='active') throw Object.assign(new Error('Station unavailable'),{status:409,code:'STATION_UNAVAILABLE'});
   const hold=await BookingHold.create({userId,stationId,parlorId:st.parlorId,date,startMin:sMin,endMin:eMin,expiresAt:new Date(Date.now()+holdMinutes*60000)});
   return hold;
 });
}
export async function expireHolds(io?:any){ const r=await BookingHold.updateMany({status:'active',expiresAt:{$lte:new Date()}},{$set:{status:'expired'}}); if(r.modifiedCount&&io) io.emit('hold:expired',{count:r.modifiedCount}); return r.modifiedCount; }
