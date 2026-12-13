import express,{Router} from 'express';
import {processYouPiWebhook} from '../services/youpi-webhook.service';

// YouPI webhook endpoint. Mounted in app.ts BEFORE the JSON body parser with
// a raw body parser: signature verification must run over the exact bytes
// received, not a re-serialized JSON object.
export const youpiWebhook=Router();
youpiWebhook.post('/youpi',express.raw({type:'*/*',limit:'256kb'}),
  async(req,res)=>{
    try{
      const raw:Buffer=Buffer.isBuffer(req.body)?req.body:Buffer.from('');
      const {statusCode,body}=await processYouPiWebhook(raw,req.headers as any);
      res.status(statusCode).json(body);
    }catch(e:any){
      // Honest 500: the gateway retries; the persisted delivery row is left
      // unprocessed so the retry reprocesses instead of being deduped away.
      console.error('YouPI webhook failed',e?.message||e);
      res.status(500).json({error:'WEBHOOK_PROCESSING_FAILED'});
    }
  });
