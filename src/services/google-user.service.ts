import crypto from 'crypto';
import {User} from '../models';
import {hashPassword} from '../utils/password';

// Returning-user continuity: the same Google account / email must always
// resolve to the SAME user document, so bookings, payments and history
// (all keyed by userId) continue seamlessly across logins.
export const normalizeEmail=(e:string)=>String(e||'').trim().toLowerCase();

// Placeholder phone for email/Google-only accounts (User.phone is required+unique).
async function placeholderPhone(email:string){
  const base='9'+Array.from(crypto.createHash('md5').update(email).digest()).map(b=>String(b%10)).join('').slice(0,9);
  let phone=base,n=0;
  while(await User.findOne({phone})){ n++; phone=base.slice(0,9)+String(n%10); }
  return phone;
}

export async function findOrCreateEmailUser(rawEmail:string,name?:string,age?:number,avatar?:string,googleId?:string){
  const email=normalizeEmail(rawEmail);
  // 1) Stable Google subject id wins (survives email changes on Google side).
  let u:any=googleId?await User.findOne({googleId}):null;
  // 2) Normalized email; legacy rows may hold mixed-case email, so fall back
  //    to a case-insensitive match before ever creating a duplicate.
  if(!u) u=await User.findOne({email});
  if(!u) u=await User.findOne({email:new RegExp('^'+email.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$','i')});
  if(!u){
    u=await User.create({name:name||email.split('@')[0],phone:await placeholderPhone(email),email,googleId:googleId||undefined,age:age||undefined,avatar,passwordHash:await hashPassword(crypto.randomBytes(16).toString('hex')),role:'customer'});
    return u;
  }
  // Returning user: link googleId, normalize stored email, fill only missing
  // fields. Never overwrite phone/phoneSet or a customized profile name.
  let dirty=false;
  if(googleId&&!u.googleId){ u.googleId=googleId; dirty=true; }
  if(u.email!==email&&!googleId){ /* keep stored email on OTP path */ }
  else if(u.email!==email){ u.email=email; dirty=true; }
  if(age&&!u.age){ u.age=age; dirty=true; }
  if(avatar&&!u.avatar){ u.avatar=avatar; dirty=true; }
  if(dirty) await u.save();
  return u;
}
