"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.connectDB = connectDB;
const mongoose_1 = __importDefault(require("mongoose"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const env_1 = require("./env");
const globalCache = globalThis;
const cache = globalCache.__psParlorMongo ?? (globalCache.__psParlorMongo = { promise: null });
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
async function connectOnce() {
    mongoose_1.default.set('strictQuery', true);
    const isLocal = /mongodb:\/\/(127\.0\.0\.1|localhost)/.test(env_1.env.mongo);
    const isServerless = !!(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
    try {
        await mongoose_1.default.connect(env_1.env.mongo, {
            ...POOL_OPTIONS,
            serverSelectionTimeoutMS: isLocal ? 3000 : 5000,
        });
        console.log('Mongo connected');
        return;
    }
    catch (e) {
        if (!isLocal || isServerless)
            throw e;
        console.log('Local MongoDB not found — starting built-in MongoDB (first time it downloads once, ~1-2 min)…');
        const { MongoMemoryServer } = await Promise.resolve().then(() => __importStar(require('mongodb-memory-server')));
        const dbPath = path_1.default.join(process.cwd(), '.mongo-data');
        fs_1.default.mkdirSync(dbPath, { recursive: true });
        const mongod = await MongoMemoryServer.create({ instance: { dbPath, storageEngine: 'wiredTiger' } });
        await mongoose_1.default.connect(mongod.getUri('ps_parlor'), { ...POOL_OPTIONS });
        console.log('Built-in MongoDB connected. Data is saved in server/.mongo-data');
    }
}
async function connectDB() {
    // Already connected (warm container): reuse, open nothing new.
    if (mongoose_1.default.connection.readyState === 1)
        return;
    // A connect is already in flight (concurrent cold starts): share it.
    if (cache.promise && mongoose_1.default.connection.readyState === 2)
        return cache.promise;
    cache.promise = connectOnce().catch((e) => {
        // Clear the cache so the next request retries instead of reusing a
        // rejected promise forever.
        cache.promise = null;
        throw e;
    });
    return cache.promise;
}
