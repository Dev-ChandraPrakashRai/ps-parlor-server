import crypto from 'crypto'; import {Booking,BookingHold,ConsoleType,Coupon,GamingStation,Parlor,Game} from '../models'; import {applyCoupon,priceFor,quotePaise,gameExtraPerHour,maxGamePlayers,isValidDurationHours} from '../utils/pricing'; import {resolveExperience,validateExperienceForStation} from './availability.service'; import {ratePaiseFor} from './experience.service'; import {publicSlugFor,validatePlayerCount,gameConsoleKey} from '../config/experiences'; import {bookingCode,qrToken} from '../utils/tokens'; import {isFree} from './availability.service'; import {toMinutes} from '../utils/time'; import {isValidWalkinCode} from './walkin.service'; import {istToUtc,validateInterval,assertShopOpen,OPEN_MIN,CLOSE_MIN} from './flexible.service';
export async function validateCoupon(code:string,userId:string,subtotal:number){ const c:any=await Coupon.findOne({code:code.toUpperCase(),active:true}); if(!c) return {valid:false,reason:'Invalid coupon'}; const now=new Date(); if(c.startsAt&&now<c.startsAt) return {valid:false,reason:'Coupon not started'}; if(c.endsAt&&now>c.endsAt) return {valid:false,reason:'Coupon expired'}; if(c.totalLimit&&c.usedCount>=c.totalLimit) return {valid:false,reason:'Coupon usage limit reached'}; const used=c.usedBy.filter((u:any)=>String(u)===userId).length; if(used>=(c.perUserLimit||1)) return {valid:false,reason:'You have already used this coupon'}; const r=applyCoupon(subtotal,c); return {...r,coupon:c}; }
export async function quoteBooking(userId:string,opts:{experienceId?:string;experienceSlug?:string;durationHours:number;playerCount:number;couponCode?:string;gameId?:string;gameIds?:string[]}){
 const exp=await resolveExperience(opts.experienceSlug||opts.experienceId);
 if(!exp) throw Object.assign(new Error('Experience required'),{status:400,code:'EXPERIENCE_REQUIRED'});
 const hours=+opts.durationHours||0; let players=validatePlayerCount(opts.playerCount??1);
 if(!isValidDurationHours(hours)) throw Object.assign(new Error('Duration 30 min ke steps me 30 min se 3 ghante tak ho sakta hai'),{status:400,code:'DURATION_INVALID'});
 if(players<(exp.minPlayers||1)||players>(exp.maxPlayers||4)) throw Object.assign(new Error(`Players ${exp.minPlayers||1}-${exp.maxPlayers||4} ke beech hone chahiye`),{status:422,code:'PLAYER_COUNT_INVALID'});
 // Live console rate: PS5/PS4 from console price, wheel from parlor rate.
 // Game extra (admin Games page) uske upar judta hai — server hi price
 // decide karta hai, browser ka bheja amount kabhi trust nahi hota.
 const consoleRatePaise=await ratePaiseFor(exp.slug);
 const gameIds=[...(opts.gameIds||[]),...(opts.gameId?[opts.gameId]:[])].filter(Boolean);
 let games:any[]=[];
 if(gameIds.length){
   games=await Game.find({_id:{$in:gameIds}}).lean();
   if(games.length!==new Set(gameIds.map(String)).size) throw Object.assign(new Error('Selected game nahi mila'),{status:400,code:'GAME_NOT_FOUND'});
   const key=gameConsoleKey(exp.slug);
   const wrong=games.find((g:any)=>!(g.consoleSlugs||[]).includes(key));
   if(wrong) throw Object.assign(new Error(wrong.title+' is console par available nahi hai'),{status:400,code:'GAME_INCOMPATIBLE'});
   const notActive=games.find((g:any)=>g.status!=='active');
   if(notActive) throw Object.assign(new Error(notActive.title+(notActive.status==='coming_soon'?' abhi coming soon hai — booking jald start hogi':' abhi available nahi hai')),{status:422,code:'GAME_UNAVAILABLE'});
   // Players: game ke set players MAX hain; user 1..max chun sakta hai.
   const maxP=maxGamePlayers(games);
   if(maxP!=null&&(players<1||players>maxP)) throw Object.assign(new Error(`Is game me 1-${maxP} players ho sakte hain`),{status:422,code:'PLAYER_COUNT_INVALID'});
   if(players<(exp.minPlayers||1)||players>(exp.maxPlayers||4)) throw Object.assign(new Error(`Players ${exp.minPlayers||1}-${exp.maxPlayers||4} ke beech hone chahiye`),{status:422,code:'PLAYER_COUNT_INVALID'});
 }
 const gameRatePaise=Math.round(gameExtraPerHour(games)*100);
 const ratePaise=consoleRatePaise+gameRatePaise;
 let coupon:any=null;
 if(opts.couponCode){ const subtotalRupees=ratePaise*hours*players/100; const v:any=await validateCoupon(opts.couponCode,userId,subtotalRupees); if(!v.valid) throw Object.assign(new Error(v.reason),{status:400,code:'COUPON_INVALID'}); coupon=v.coupon; }
 const q=quotePaise(ratePaise,hours,players,coupon);
 if(!q.valid) throw Object.assign(new Error(q.reason),{status:400,code:'COUPON_INVALID'});
 return {experienceId:String(exp._id),experienceSlug:publicSlugFor(exp.slug),experienceName:exp.name,consoleRatePaise,consoleRatePerHour:consoleRatePaise/100,gameRatePaise,gameRatePerHour:gameRatePaise/100,gameId:games[0]?String(games[0]._id):null,gameIds:games.map((g:any)=>String(g._id)),gameName:games.map((g:any)=>g.title).join(', ')||null,pricePerHourPerPersonPaise:ratePaise,ratePerHour:ratePaise/100,ratePerPersonPerHour:ratePaise/100,durationHours:hours,playerCount:players,subtotalPaise:q.subtotalPaise,discountPaise:q.discountPaise,totalPaise:q.totalPaise,subtotal:q.subtotalPaise/100,discount:q.discountPaise/100,total:q.totalPaise/100,couponCode:coupon?.code||null};
}
export async function createBookingFromHold(userId:string,holdId:string,opts:{gameIds?:string[];couponCode?:string;payAtParlor?:boolean;paymentMethod?:string;source?:string;idempotencyKey?:string;playerCount?:number;experienceSlug?:string;experienceId?:string;walkinCode?:string;adminWalkin?:boolean}){
 if(opts.idempotencyKey){ const existing:any=await Booking.findOne({idempotencyKey:opts.idempotencyKey,userId}); if(existing) return existing; }
 const hold:any=await BookingHold.findOne({_id:holdId,userId,status:'active'}); if(!hold) throw Object.assign(new Error('Hold not found or expired'),{status:409,code:'HOLD_EXPIRED'});
 if(hold.expiresAt<new Date()){ hold.status='expired'; await hold.save(); throw Object.assign(new Error('Hold expired'),{status:409,code:'HOLD_EXPIRED'}); }
 // Duplicate guard: same user, same date, overlapping time par pehle se
 // pending/confirmed booking hai to wahi return karo — payment page error
 // par dobara book karne se dusri booking (dusra station) nahi banegi.
 const dup:any=opts.adminWalkin?null:await Booking.findOne({userId,date:hold.date,status:{$in:['pending','confirmed','checked_in']},startMin:{$lt:hold.endMin},endMin:{$gt:hold.startMin}});
 if(dup){ hold.status='released'; await hold.save(); return dup; }
 const st:any=await GamingStation.findById(hold.stationId); const ct:any=await ConsoleType.findById(st.consoleTypeId); const hours=(hold.endMin-hold.startMin)/60;
 // NOVYX: playerCount/experienceSlug may arrive on the booking body;
 // absent values fall back to the hold. A change re-quotes (and re-validates
 // station compatibility) instead of silently keeping the hold snapshot.
 let wantPlayers=opts.playerCount!=null?validatePlayerCount(opts.playerCount):(hold.playerCount||1);
 const wantSlug=opts.experienceSlug||opts.experienceId||hold.experienceSlug;
 const wantGameIds=(opts.gameIds||hold.gameIds||[]).map(String);
 const holdGameIds=(hold.gameIds||[]).map(String);
 const gamesChanged=wantGameIds.length!==holdGameIds.length||wantGameIds.some((id:string)=>!holdGameIds.includes(id));
 // Players fix nahi: user ka count 1..game-max re-quote/validate me check hota hai.
 if(wantSlug&&(wantPlayers!==(hold.playerCount||1)||gamesChanged||publicSlugFor(String(wantSlug))!==publicSlugFor(String(hold.experienceSlug||''))||hold.totalPaise==null||(opts.couponCode&&opts.couponCode.toUpperCase()!==(hold.couponCode||'').toUpperCase()))){
   const exp=await resolveExperience(String(wantSlug));
   await validateExperienceForStation(exp,String(hold.stationId),wantPlayers,wantGameIds);
   const q=await quoteBooking(userId,{experienceSlug:exp.slug,durationHours:hours,playerCount:wantPlayers,couponCode:opts.couponCode||hold.couponCode,gameIds:wantGameIds});
   hold.experienceId=exp._id; hold.experienceSlug=q.experienceSlug; hold.experienceName=q.experienceName; hold.experienceNameSnapshot=q.experienceName;
   hold.playerCount=wantPlayers; hold.pricePerHourPerPersonPaise=q.pricePerHourPerPersonPaise;
   hold.consoleRatePaise=q.consoleRatePaise; hold.gameRatePaise=q.gameRatePaise; hold.gameNameSnapshot=q.gameName||undefined; hold.gameIds=wantGameIds;
   hold.subtotalPaise=q.subtotalPaise; hold.discountPaise=q.discountPaise; hold.totalPaise=q.totalPaise; hold.couponCode=q.couponCode||undefined;
   await hold.save();
 }
 // Holds carry an immutable per-person quote snapshot; the booking is priced
 // from that snapshot, never re-priced. Legacy holds without a snapshot fall
 // back to console per-hour pricing.
 const hasQuote=hold.totalPaise!=null&&hold.subtotalPaise!=null;
 const priced=hasQuote?{subtotal:hold.subtotalPaise/100,tax:0,total:hold.totalPaise/100}:priceFor(hours,ct.pricePerHour*(hold.playerCount||1),0);
 let discount=hasQuote?(hold.discountPaise||0)/100:0,coupon:any=null;
 const couponCode=opts.couponCode||hold.couponCode;
 if(couponCode){ const v:any=await validateCoupon(couponCode,userId,priced.subtotal); if(!v.valid) throw Object.assign(new Error(v.reason),{status:400,code:'COUPON_INVALID'}); if(!hasQuote) discount=v.discount||0; coupon=v.coupon; }
 const parlor:any=await Parlor.findById(hold.parlorId).select('+walkinCode');
 assertShopOpen(parlor?.closures,hold.date,hold.startMin,hold.endMin,toMinutes(parlor?.openTime||'10:00'),toMinutes(parlor?.closeTime||'22:00'));
 // Anti fake-booking: Pay at Counter only for walk-in customers who
 // scanned the parlor QR (?walkin=<code>). Online users must pay UPI.
 const counterRequested=opts.paymentMethod==='counter'||!!opts.payAtParlor;
 if(counterRequested&&!opts.adminWalkin&&!isValidWalkinCode(parlor,opts.walkinCode))
   throw Object.assign(new Error('Pay at Counter sirf parlor me Walk-in QR scan karne par milta hai. Online booking ke liye UPI se pay karo.'),{status:403,code:'COUNTER_WALKIN_ONLY'});
 const payAt=counterRequested&&parlor.payAtParlor;
 const isUpi=opts.paymentMethod==='upi';
 const bk=await Booking.create({code:bookingCode(),userId,parlorId:hold.parlorId,stationId:hold.stationId,consoleTypeId:ct._id,date:hold.date,start:fmt(hold.startMin),end:fmt(hold.endMin),startMin:hold.startMin,endMin:hold.endMin,durationHours:hours,gameIds:opts.gameIds||hold.gameIds||[],gameNameSnapshot:hold.gameNameSnapshot,consoleRatePaise:hold.consoleRatePaise,gameRatePaise:hold.gameRatePaise,source:(opts.source||'app') as any,paymentMethod:opts.paymentMethod||(payAt?'counter':undefined),experienceId:hold.experienceId,experienceSlug:hold.experienceSlug?publicSlugFor(hold.experienceSlug):undefined,experienceName:hold.experienceName||hold.experienceNameSnapshot,experienceNameSnapshot:hold.experienceNameSnapshot,playerCount:hold.playerCount||1,pricePerHourPerPersonPaise:hold.pricePerHourPerPersonPaise,subtotalPaise:hasQuote?hold.subtotalPaise:Math.round(priced.subtotal*100),discountPaise:Math.round(discount*100),totalPaise:hasQuote?hold.totalPaise:Math.round((priced.subtotal-discount)*100),idempotencyKey:opts.idempotencyKey||undefined,subtotal:priced.subtotal,tax:0,discount,total:priced.subtotal-discount,couponCode:coupon?.code,paymentStatus:isUpi?'upi_pending':(payAt?'pay_at_parlor':'pending'),status:payAt?'confirmed':'pending',qrToken:qrToken(),scheduledStartAt:hold.scheduledStartAt||istToUtc(hold.date,hold.startMin),scheduledEndAt:hold.scheduledEndAt||istToUtc(hold.date,hold.endMin),durationMinutes:hold.endMin-hold.startMin,startMode:hold.startMode||'SCHEDULED'});
 hold.status='converted'; await hold.save(); if(coupon){ coupon.usedCount++; coupon.usedBy.push(userId); await coupon.save(); } return bk;
}
const fmt=(m:number)=>`${String(Math.floor(m/60)).padStart(2,'0')}:${String(Math.floor(m%60)).padStart(2,'0')}`;
export async function cancelBooking(userId:string,id:string,reason=''){ const b:any=await Booking.findOne({_id:id,userId}); if(!b) throw Object.assign(new Error('Booking not found'),{status:404}); if(['cancelled','completed'].includes(b.status)) throw Object.assign(new Error('Cannot cancel this booking'),{status:400}); const parlor:any=await Parlor.findById(b.parlorId); const start=new Date(`${b.date}T${b.start}:00`); const hrs=(start.getTime()-Date.now())/3600000; const fee=hrs>=(parlor?.cancelFreeHours??2)?0:Math.round(b.total*0.5); const refund=b.paymentStatus==='paid'?b.total-fee:0; b.status='cancelled'; b.cancel={reason,fee,refundAmount:refund,refundStatus:b.paymentStatus==='paid'?'refund_pending':'not_eligible',at:new Date()}; await b.save(); return b; }
export async function reschedule(userId:string,id:string,date:string,start:string,stationId?:string){ const b:any=await Booking.findOne({_id:id,userId}); if(!b) throw Object.assign(new Error('Booking not found'),{status:404}); if(!['confirmed','pending'].includes(b.status)) throw Object.assign(new Error('Reschedule not allowed'),{status:400}); const sMin=toMinutes(start),eMin=sMin+(b.durationMinutes||b.durationHours*60); const parlor:any=await Parlor.findById(b.parlorId).select('openTime closeTime closures').lean(); validateInterval(date,sMin,eMin-sMin,new Date(),toMinutes(parlor?.openTime||'10:00'),toMinutes(parlor?.closeTime||'22:00')); assertShopOpen(parlor?.closures,date,sMin,eMin,toMinutes(parlor?.openTime||'10:00'),toMinutes(parlor?.closeTime||'22:00')); const stId=stationId||String(b.stationId); if(!(await isFree(stId,date,sMin,eMin,String(b._id)))) throw Object.assign(new Error('New slot unavailable'),{status:409,code:'SLOT_TAKEN'}); b.rescheduleHistory.push({fromDate:b.date,toDate:date,fromStart:b.start,toStart:start,at:new Date()}); b.date=date; b.start=start; b.end=fmt(eMin); b.startMin=sMin; b.endMin=eMin; b.stationId=stId; b.scheduledStartAt=istToUtc(date,sMin); b.scheduledEndAt=istToUtc(date,eMin); b.durationMinutes=eMin-sMin; await b.save(); return b; }
export function verifyRazorpaySignature(orderId:string,paymentId:string,signature:string,secret:string){ const body=orderId+'|'+paymentId; const exp=crypto.createHmac('sha256',secret).update(body).digest('hex'); return crypto.timingSafeEqual(Buffer.from(exp),Buffer.from(signature)); }
