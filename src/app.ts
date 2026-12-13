import express from 'express'; import cors from 'cors'; import helmet from 'helmet'; import rateLimit from 'express-rate-limit'; import {api} from './routes/api'; import {admin} from './routes/admin'; import {whatsapp} from './routes/whatsapp'; import {youpiWebhook} from './routes/youpi-webhook'; import {gatewayWebhook} from './routes/gateway-webhook'; import {connectAdmin,connectDevice} from './routes/connect'; import {errorHandler} from './middleware/auth';
export const app=express(); app.use(helmet()); app.use(cors({origin:process.env.CORS_ORIGIN||'*'}));
// YouPI webhook BEFORE the JSON parser: it verifies an HMAC over the raw
// request bytes (route applies express.raw itself). 503 when disabled.
app.use('/api/webhooks',youpiWebhook); app.use('/api/webhooks',gatewayWebhook);
// rawBody: exact bytes for Navi Connect device signature verification.
app.use(express.json({limit:'2mb',verify:(req:any,_res,buf)=>{req.rawBody=Buffer.from(buf);}})); app.use('/api/auth',rateLimit({windowMs:900000,max:60,validate:{ip:false}})); app.get('/health',(_r,res)=>res.json({ok:true,service:'ps-parlor'})); app.use('/api/admin/connect',connectAdmin); app.use('/api/connect',connectDevice); app.use('/api/admin',admin); app.use('/api/whatsapp',whatsapp); app.use('/api',api); app.use(errorHandler);
