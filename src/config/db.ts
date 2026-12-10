import mongoose from 'mongoose';
import fs from 'fs';
import path from 'path';
import {env} from './env';

// Local-test fallback: if MONGO_URI points at a local MongoDB that is not
// installed/running (the common "ECONNREFUSED, server not reachable" case
// on a home PC), start a bundled MongoDB automatically with its data kept
// in server/.mongo-data — no separate MongoDB install needed.
// Production (Atlas mongodb+srv:// URI, or Netlify/Lambda) never uses this:
// a failed cloud connection still fails loudly instead of silently
// switching databases.
export async function connectDB(){
  mongoose.set('strictQuery',true);
  const isLocal=/mongodb:\/\/(127\.0\.0\.1|localhost)/.test(env.mongo);
  const isServerless=!!(process.env.NETLIFY||process.env.AWS_LAMBDA_FUNCTION_NAME);
  try{
    await mongoose.connect(env.mongo,{serverSelectionTimeoutMS:isLocal?3000:30000});
    console.log('Mongo connected');
    return;
  }catch(e){
    if(!isLocal||isServerless) throw e;
    console.log('Local MongoDB not found — starting built-in MongoDB (first time it downloads once, ~1-2 min)…');
    const {MongoMemoryServer}=await import('mongodb-memory-server');
    const dbPath=path.join(process.cwd(),'.mongo-data');
    fs.mkdirSync(dbPath,{recursive:true});
    const mongod=await MongoMemoryServer.create({instance:{dbPath,storageEngine:'wiredTiger'}});
    await mongoose.connect(mongod.getUri('ps_parlor'));
    console.log('Built-in MongoDB connected. Data is saved in server/.mongo-data');
  }
}
