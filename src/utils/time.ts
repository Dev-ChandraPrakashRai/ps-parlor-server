export const overlaps=(aS:number,aE:number,bS:number,bE:number)=>aS<bE && bS<aE; // minutes-since-midnight / epoch-minutes both work
export function toMinutes(hhmm:string){const [h,m]=hhmm.split(':').map(Number); return h*60+m;}
export function toHHMM(min:number){return `${String(Math.floor(min/60)).padStart(2,'0')}:${String(min%60).padStart(2,'0')}`;}
export interface Slot{start:string;end:string;startMin:number;endMin:number}
export function generateSlots(open:string,close:string,slotMinutes=60):Slot[]{const out:Slot[]=[]; for(let s=toMinutes(open); s+slotMinutes<=toMinutes(close); s+=slotMinutes) out.push({start:toHHMM(s),end:toHHMM(s+slotMinutes),startMin:s,endMin:s+slotMinutes}); return out;}
export function isPastSlot(dateISO:string,start:string,now=new Date()){ const d=new Date(`${dateISO}T${start}:00`); return d.getTime()<=now.getTime(); }
export function holdExpired(expiresAt:Date,now=new Date()){return expiresAt.getTime()<=now.getTime();}
