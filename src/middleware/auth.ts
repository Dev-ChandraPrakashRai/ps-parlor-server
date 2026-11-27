import {Request,Response,NextFunction} from 'express'; import jwt from 'jsonwebtoken'; import {env} from '../config/env';
export interface Authed extends Request{user?:{id:string;role:string}}
export function requireAuth(req:Authed,res:Response,next:NextFunction){ const h=req.headers.authorization; if(!h?.startsWith('Bearer ')) return res.status(401).json({error:'SESSION_EXPIRED',message:'Login required'}); try{ req.user=jwt.verify(h.slice(7),env.jwt) as any; next(); }catch{ return res.status(401).json({error:'SESSION_EXPIRED',message:'Session expired'}); } }
export const requireRole=(r:string)=>(req:Authed,res:Response,next:NextFunction)=>req.user?.role===r?next():res.status(403).json({error:'FORBIDDEN'});
export function errorHandler(e:any,_req:Request,res:Response,_n:NextFunction){ console.error(e); res.status(e.status||500).json({error:e.code||'SERVER_ERROR',message:e.message||'Something went wrong'}); }
