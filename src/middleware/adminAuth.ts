import crypto from 'crypto';
import {verifyPassword} from '../utils/password';
import {AdminSession} from '../models';
import {ADMIN_ID,ADMIN_PASSWORD_HASH,ADMIN_CREDENTIAL_VERSION,ADMIN_SESSION_ABSOLUTE_MS,ADMIN_SESSION_IDLE_MS} from '../config/admin.config';

export const sha=(s:string)=>crypto.createHash('sha256').update(s).digest('hex');
const cookieName='admin_session';
export function parseCookies(req:any){ const out:any={}; String(req.headers.cookie||'').split(';').forEach((p:string)=>{ const i=p.indexOf('='); if(i>0) out[p.slice(0,i).trim()]=decodeURIComponent(p.slice(i+1).trim()); }); return out; }
function setCookie(req:any,res:any,value:string,maxAgeSec:number){
  const https=req.protocol==='https'||req.headers['x-forwarded-proto']==='https';
  res.setHeader('Set-Cookie',`${cookieName}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${https?'; Secure':''}`);
}

// 5 failed attempts / 15 min per IP+ID (in-memory; single local server).
const fails=new Map<string,{count:number,until:number}>();
export function loginBlocked(key:string){ const f=fails.get(key); return !!(f&&f.count>=5&&f.until>Date.now()); }
export function loginFailed(key:string){ const now=Date.now(); const f=fails.get(key); if(!f||f.until<now) fails.set(key,{count:1,until:now+15*60000}); else { f.count++; } }
export function loginSucceeded(key:string){ fails.delete(key); }

export async function adminLogin(req:any,res:any){
  const {adminId,password}=req.body||{};
  const key=`${req.ip||''}:${String(adminId||'')}`;
  if(loginBlocked(key)) return res.status(429).json({data:null,error:{code:'TOO_MANY_ATTEMPTS',message:'Too many failed attempts. Try again after 15 minutes.'}});
  const okId=String(adminId||'')===ADMIN_ID;
  const okPw=okId&&await verifyPassword(String(password||''),ADMIN_PASSWORD_HASH);
  if(!okPw){ loginFailed(key); return res.status(401).json({data:null,error:{code:'INVALID_CREDENTIALS',message:'Wrong Admin ID or password'}}); }
  loginSucceeded(key);
  const token=crypto.randomBytes(32).toString('hex');
  const csrf=crypto.randomBytes(32).toString('hex');
  const now=Date.now();
  const sess=await AdminSession.create({tokenHash:sha(token),csrfHash:sha(csrf),credentialVersion:ADMIN_CREDENTIAL_VERSION,expiresAt:new Date(now+ADMIN_SESSION_ABSOLUTE_MS),idleExpiresAt:new Date(now+ADMIN_SESSION_IDLE_MS),lastActivityAt:new Date(now)});
  setCookie(req,res,token,Math.floor(ADMIN_SESSION_ABSOLUTE_MS/1000));
  res.json({data:{admin:{id:ADMIN_ID,role:'admin'},expiresAt:sess.expiresAt,csrfToken:csrf}});
}

async function loadSession(req:any){
  const token=parseCookies(req)[cookieName];
  if(!token) return null;
  const sess:any=await AdminSession.findOne({tokenHash:sha(token)});
  if(!sess) return null;
  const now=new Date();
  if(sess.credentialVersion!==ADMIN_CREDENTIAL_VERSION||sess.expiresAt<now||sess.idleExpiresAt<now){ await sess.deleteOne(); return null; }
  return sess;
}

export async function adminSessionInfo(req:any,res:any){
  const sess=await loadSession(req);
  if(!sess) return res.status(401).json({data:null,error:{code:'UNAUTHORIZED',message:'Admin login required'}});
  // Rotate CSRF on session read so a page refresh can recover it (memory-only on client).
  const csrf=crypto.randomBytes(32).toString('hex');
  sess.csrfHash=sha(csrf); await sess.save();
  res.json({data:{admin:{id:ADMIN_ID,role:'admin'},expiresAt:sess.expiresAt,csrfToken:csrf}});
}

export async function adminActivity(req:any,res:any){
  const sess=await loadSession(req);
  if(!sess) return res.status(401).json({data:null,error:{code:'UNAUTHORIZED',message:'Admin login required'}});
  sess.lastActivityAt=new Date(); sess.idleExpiresAt=new Date(Date.now()+ADMIN_SESSION_IDLE_MS); await sess.save();
  res.json({data:{ok:true,idleExpiresAt:sess.idleExpiresAt}});
}

export async function adminLogout(req:any,res:any){
  const token=parseCookies(req)[cookieName];
  if(token) await AdminSession.deleteOne({tokenHash:sha(token)});
  setCookie(req,res,'',0);
  res.json({data:{loggedOut:true}});
}

// Guard for every /api/admin route except /auth/*.
export async function requireAdmin(req:any,res:any,next:any){
  try{
    const sess=await loadSession(req);
    if(!sess) return res.status(401).json({data:null,error:{code:'UNAUTHORIZED',message:'Admin login required'}});
    if(!['GET','HEAD','OPTIONS'].includes(req.method)){
      const csrf=String(req.headers['x-csrf-token']||'');
      if(!csrf||sha(csrf)!==sess.csrfHash) return res.status(403).json({data:null,error:{code:'CSRF_FAILED',message:'CSRF token missing or invalid. Refresh the admin page.'}});
    }
    req.adminSession=sess;
    next();
  }catch(e){ next(e); }
}
