export interface CouponLike{type:'percent'|'flat';value:number;minAmount:number;maxDiscount?:number}
export function applyCoupon(subtotal:number,c?:CouponLike|null){ if(!c) return {discount:0,total:subtotal,valid:true as const}; if(subtotal<c.minAmount) return {discount:0,total:subtotal,valid:false as const,reason:'Minimum booking amount not reached'}; let d=c.type==='percent'? Math.floor(subtotal*c.value/100): c.value; if(c.maxDiscount) d=Math.min(d,c.maxDiscount); d=Math.min(d,subtotal); return {discount:d,total:subtotal-d,valid:true as const}; }
export function priceFor(hours:number,perHour:number,taxRate=0){ const subtotal=Math.round(hours*perHour); const tax=Math.round(subtotal*taxRate); return {subtotal,tax,total:subtotal+tax}; }
// NOVYX per-person pricing: rate x hours x playerCount (server is source
// of truth). Rupees stay the primary booking amounts; paise snapshots are
// kept alongside (see config/experiences.ts deviation note).
export function quotePaise(ratePerHourPerPersonPaise:number,hours:number,playerCount:number,coupon?:CouponLike|null){
  const subtotalPaise=Math.round(ratePerHourPerPersonPaise*hours*playerCount);
  let discountPaise=0;
  if(coupon){
    const r=applyCoupon(subtotalPaise/100,coupon);
    if(!r.valid) return {valid:false as const,reason:r.reason,subtotalPaise,discountPaise:0,totalPaise:subtotalPaise};
    discountPaise=Math.round(r.discount*100);
  }
  const totalPaise=Math.max(0,subtotalPaise-discountPaise);
  return {valid:true as const,subtotalPaise,discountPaise,totalPaise};
}
// Console + game pricing (2026-12-22): total rate/hr/person =
// console rate + selected game extra(s). Game extra 0 = included.
export const gameExtraPerHour=(games:any[]=[])=>
  games.reduce((s,g)=>s+Math.max(0,+g?.pricePerHour||0),0);
// Game players max (2026-12-23 owner): admin har game me players set
// karta hai (dropdown 1-4) — wo MAX hai, fix nahi. User 1..max me se
// - player + stepper se chunta hai; server 1 se kam ya max se zyada
// reject karta hai. Purane game (players field nahi) ke liye
// multiplayer text ka bada number ("1-2 players" -> 2) max mana jata hai.
export function gamePlayersOf(g:any):number{
  const p=Math.floor(+g?.players||0);
  if(p>=1) return Math.min(4,p);
  const nums=String(g?.multiplayer||'').match(/\d+/g)?.map(Number)||[];
  if(nums.length) return Math.min(4,Math.max(1,Math.max(...nums)));
  return 1;
}
export const maxGamePlayers=(games:any[]=[])=>
  games.length?gamePlayersOf(games[0]):null;
// Purana naam compat ke liye (ab ye MAX hai, lock nahi).
export const lockedPlayerCount=maxGamePlayers;
export const DURATIONS_HOURS=[0.5,1,1.5,2,2.5,3];
export const isValidDurationHours=(h:any)=>DURATIONS_HOURS.includes(+h);
export const EXTEND_MINUTES=[30,60,90,120];
// Extend input: extraMinutes (30/60/90/120) preferred; legacy extraHours
// (0.5/1/1.5/2) still accepted so old clients keep working.
export function resolveExtendMinutes(extraMinutes?:any,extraHours?:any):number{
  if(extraMinutes!=null&&extraMinutes!==''){
    const m=+extraMinutes;
    if(EXTEND_MINUTES.includes(m)) return m;
    throw Object.assign(new Error('Extend sirf 30 min, 1 hr, 1 hr 30 min ya 2 hr ho sakta hai'),{status:400,code:'INVALID_EXTRA_HOURS'});
  }
  const h=+extraHours;
  if([0.5,1,1.5,2].includes(h)) return h*60;
  throw Object.assign(new Error('Extend sirf 30 min, 1 hr, 1 hr 30 min ya 2 hr ho sakta hai'),{status:400,code:'INVALID_EXTRA_HOURS'});
}
export const EXPERIENCE_RATES:Record<string,number>={ps4:7000,ps5:12000,gta6:20000,wheel:15000,'steering-wheel':15000};
