import mongoose from 'mongoose';
import fs from 'fs';
import path from 'path';
import {env} from './env';

// Connection caching for serverless (Netlify): warm function containers are
// reused across invocations, so the connect promise is cached on globalThis
// and every request awaits the SAME connection instead of opening new ones.
// The pool is deliberately tiny — Mongoose's default maxPoolSize is 100 per
// container, and many parallel containers × 100 quickly exhausts the Atlas
// M0 connection limit. maxIdleTimeMS lets idle connections close on their own.
type MongoCache = { promise: Promise<void> | null };
const globalCache = globalThis as typeof globalThis & { __psParlorMongo?: MongoCache };
const cache: MongoCache = globalCache.__psParlorMongo ?? (globalCache.__psParlorMongo = { promise: null });

const POOL_OPTIONS = {
  maxPoolSize: 5,
  minPoolSize: 0,
  socketTimeoutMS: 45000,
  maxIdleTimeMS: 60000,
};

// Local-test fallback: if MONGO_URI points at a local MongoDB that is not
// installed/running (the common "ECONNREFUSED, server not reachable" case
// on a home PC), start a bundled MongoDB automatically with its data kept
// in server/.mongo-data — no separate MongoDB install needed.
// Production (Atlas mongodb+srv:// URI, or Netlify/Lambda) never uses this:
// a failed cloud connection still fails loudly instead of silently
// switching databases.
async function connectOnce(): Promise<void> {
  mongoose.set('strictQuery', true);
  const isLocal = /mongodb:\/\/(127\.0\.0\.1|localhost)/.test(env.mongo);
  const isServerless = !!(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
  try {
    await mongoose.connect(env.mongo, {
      ...POOL_OPTIONS,
      serverSelectionTimeoutMS: isLocal ? 3000 : 5000,
    });
    console.log('Mongo connected');
    return;
  } catch (e) {
    if (!isLocal || isServerless) throw e;
    console.log('Local MongoDB not found — starting built-in MongoDB (first time it downloads once, ~1-2 min)…');
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    const dbPath = path.join(process.cwd(), '.mongo-data');
    fs.mkdirSync(dbPath, { recursive: true });
    const mongod = await MongoMemoryServer.create({ instance: { dbPath, storageEngine: 'wiredTiger' } });
    await mongoose.connect(mongod.getUri('ps_parlor'), { ...POOL_OPTIONS });
    console.log('Built-in MongoDB connected. Data is saved in server/.mongo-data');
  }
}

export async function connectDB(): Promise<void> {
  // Already connected (warm container): reuse, open nothing new.
  if (mongoose.connection.readyState === 1) return;
  // A connect is already in flight (concurrent cold starts): share it.
  if (cache.promise && mongoose.connection.readyState === 2) return cache.promise;
  cache.promise = connectOnce().catch((e) => {
    // Clear the cache so the next request retries instead of reusing a
    // rejected promise forever.
    cache.promise = null;
    throw e;
  });
  return cache.promise;
}
