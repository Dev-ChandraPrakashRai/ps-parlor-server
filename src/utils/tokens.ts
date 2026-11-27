import jwt from 'jsonwebtoken'; import crypto from 'crypto'; import {env} from '../config/env';
export const accessToken=(id:string,role:string)=>jwt.sign({id,role},env.jwt,{expiresIn:'15m'});
export const refreshToken=(id:string)=>jwt.sign({id},env.refresh,{expiresIn:'30d'});
export const verifyRefresh=(t:string)=>jwt.verify(t,env.refresh) as {id:string};
export const qrToken=()=>crypto.randomBytes(32).toString('hex');
export const bookingCode=()=>'PSB'+Math.floor(100000+Math.random()*900000);
