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
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEVICE_SCOPES = exports.connectAdmin = exports.connectDevice = exports.__resetRateLimits = void 0;
exports.rateLimit = rateLimit;
// NOVYX Navi Connect routes.
//   Admin  (cookie session + CSRF, existing requireAdmin):
//     POST /api/admin/connect/pairing-code
//     GET  /api/admin/connect/devices
//     POST /api/admin/connect/devices/:id/revoke
//     GET  /api/admin/connect/health
//     GET  /api/admin/connect/evidence
//     POST /api/admin/connect/reconcile
//     POST /api/admin/connect/statement/import
//   Device (ECDSA-signed, evidence scope only — no mark-paid route exists):
//     POST /api/connect/register        (pairing code + public key)
//     POST /api/connect/challenge       (signed)
//     POST /api/connect/heartbeat       (signed)
//     POST /api/connect/evidence        (signed)
//     POST /api/connect/evidence/batch  (signed)
const express_1 = __importStar(require("express"));
const models_1 = require("../models");
const adminAuth_1 = require("../middleware/adminAuth");
const connect_service_1 = require("../services/connect.service");
Object.defineProperty(exports, "DEVICE_SCOPES", { enumerable: true, get: function () { return connect_service_1.DEVICE_SCOPES; } });
const ok = (res, d, status = 200) => res.status(status).json({ data: d });
function fail(res, e) {
    if (e?.status && e?.code)
        return res.status(e.status).json({ error: e.code, message: e.message });
    console.error(e);
    return res.status(500).json({ error: 'SERVER_ERROR', message: e?.message || 'Something went wrong' });
}
// Fixed-window rate limit (per key). In-memory: on multi-instance/serverless
// each instance counts separately — the Mongo nonce store + pairing-code
// single-use remain the hard guarantees; this only sheds abuse bursts.
const buckets = new Map();
function rateLimit(key, max, windowMs = 60000) {
    const now = Date.now();
    const b = buckets.get(key);
    if (!b || b.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return true;
    }
    if (b.count >= max)
        return false;
    b.count++;
    return true;
}
const __resetRateLimits = () => buckets.clear();
exports.__resetRateLimits = __resetRateLimits;
const tooMany = (res) => res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many requests; slow down and retry' });
// ── device router ───────────────────────────────────────────────────────────
exports.connectDevice = (0, express_1.Router)();
// Device responses use the standard {data:...} envelope AND mirror the same
// fields at top level: the first Navi Connect APK read deviceId/accepted
// from the top level, so an already-installed copy keeps pairing/syncing
// against this backend without an update. New clients read data.*.
const okDevice = (res, d, status = 200) => res.status(status).json({ data: d, ...d });
exports.connectDevice.post('/register', async (req, res) => {
    try {
        if (!rateLimit(`register:${req.ip}`, 10))
            return tooMany(res);
        const device = await (0, connect_service_1.registerDevice)(req.body || {});
        // Android answers this challenge with a signed POST /challenge (or
        // heartbeat) to prove it holds the private key it just registered.
        const { challenge, expiresAt: challengeExpiresAt } = await (0, connect_service_1.issueChallenge)(device);
        okDevice(res, {
            deviceId: device.deviceId, receivingAccountId: device.receivingAccountId,
            scopes: device.scopes, status: device.status, challenge, challengeExpiresAt,
            serverTime: new Date().toISOString(),
            signing: {
                algorithm: 'ECDSA_P256_SHA256',
                headers: ['X-Device-Id', 'X-Timestamp', 'X-Nonce', 'X-Signature'],
                canonical: 'METHOD\\nPATH\\nDEVICEID\\nTIMESTAMP\\nNONCE\\nBODY_SHA256_HEX',
                timestampUnit: 'unix_ms', timestampWindowSeconds: 300,
                signatureEncoding: 'DER, base64 (raw r||s also accepted)',
            },
        }, 201);
    }
    catch (e) {
        fail(res, e);
    }
});
async function signed(req, res, scope, maxPerMin) {
    const device = await (0, connect_service_1.authenticateDevice)(req);
    if (!rateLimit(`device:${device.deviceId}:${scope}`, maxPerMin)) {
        tooMany(res);
        return null;
    }
    if (!(device.scopes || []).includes(scope))
        throw (0, connect_service_1.connectErr)(403, 'SCOPE_DENIED', `Device scope does not include ${scope}`);
    return device;
}
exports.connectDevice.post('/challenge', async (req, res) => {
    try {
        const device = await signed(req, res, 'heartbeat', 30);
        if (!device)
            return;
        // {challenge} answers a previously issued challenge (Android pairing);
        // no challenge in body issues a fresh one (then answered via heartbeat).
        if (req.body?.challenge)
            return okDevice(res, await (0, connect_service_1.consumeChallenge)(device, req.body.challenge));
        okDevice(res, await (0, connect_service_1.issueChallenge)(device));
    }
    catch (e) {
        fail(res, e);
    }
});
exports.connectDevice.post('/heartbeat', async (req, res) => {
    try {
        const device = await signed(req, res, 'heartbeat', 60);
        if (!device)
            return;
        await (0, connect_service_1.recordHeartbeat)(device, req.body || {});
        okDevice(res, { ok: true, deviceId: device.deviceId, status: device.status,
            receivingAccountId: device.receivingAccountId, scopes: device.scopes,
            serverTime: new Date().toISOString() });
    }
    catch (e) {
        fail(res, e);
    }
});
exports.connectDevice.post('/evidence', async (req, res) => {
    try {
        const device = await signed(req, res, 'evidence:write', 120);
        if (!device)
            return;
        const { observation, duplicate } = await (0, connect_service_1.ingestEvidence)(req.body || {}, device);
        okDevice(res, { ...(0, connect_service_1.publicObservation)(observation), duplicate }, duplicate ? 200 : 201);
    }
    catch (e) {
        fail(res, e);
    }
});
exports.connectDevice.post('/evidence/batch', async (req, res) => {
    try {
        const device = await signed(req, res, 'evidence:write', 30);
        if (!device)
            return;
        const events = req.body?.events;
        if (!Array.isArray(events) || !events.length || events.length > 50)
            throw (0, connect_service_1.connectErr)(400, 'INVALID_BATCH', 'events must be an array of 1-50 evidence events');
        const results = [];
        for (const ev of events) {
            // Android events carry `id`; canonical events carry `eventId`.
            const eventId = ev?.eventId || ev?.id || null;
            try {
                const { observation, duplicate } = await (0, connect_service_1.ingestEvidence)(ev, device);
                results.push({ eventId, id: eventId, ok: true, duplicate,
                    matchStatus: observation.matchStatus,
                    matchedBookingId: observation.matchedBookingId ? String(observation.matchedBookingId) : null,
                    matchedAttemptId: observation.matchedAttemptId ? String(observation.matchedAttemptId) : null });
            }
            catch (e) {
                results.push({ eventId, id: eventId, ok: false,
                    error: e?.code || 'SERVER_ERROR', message: e?.message });
            }
        }
        // Contract: accepted = ids the device may mark sent (Android reads this
        // list); results keeps per-event detail. acceptedCount for count readers.
        const accepted = results.filter(r => r.ok && r.eventId).map(r => r.eventId);
        const rejected = results.filter(r => !r.ok && r.eventId).map(r => r.eventId);
        okDevice(res, { results, accepted, acceptedIds: accepted, rejected,
            acceptedCount: accepted.length, total: results.length });
    }
    catch (e) {
        fail(res, e);
    }
});
// Evidence scope only: anything else under /api/connect (mark-paid, verify,
// bookings, ...) does not exist for a device, signed or not.
exports.connectDevice.use((_req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'Observer devices may only register, heartbeat and submit evidence' }));
// ── admin router ────────────────────────────────────────────────────────────
exports.connectAdmin = (0, express_1.Router)();
exports.connectAdmin.use(adminAuth_1.requireAdmin);
exports.connectAdmin.post('/pairing-code', async (req, res) => {
    try {
        ok(res, await (0, connect_service_1.createPairingCode)({
            receivingAccountId: req.body?.receivingAccountId,
            label: req.body?.label, createdBy: 'admin'
        }), 201);
    }
    catch (e) {
        fail(res, e);
    }
});
exports.connectAdmin.get('/devices', async (_req, res) => {
    try {
        const devices = await models_1.ObserverDevice.find({}).sort({ createdAt: -1 });
        ok(res, devices.map(connect_service_1.publicDevice));
    }
    catch (e) {
        fail(res, e);
    }
});
exports.connectAdmin.post('/devices/:id/revoke', async (req, res) => {
    try {
        const device = await models_1.ObserverDevice.findOne({ deviceId: req.params.id })
            || (/^[0-9a-f]{24}$/i.test(req.params.id)
                ? await models_1.ObserverDevice.findById(req.params.id) : null);
        if (!device)
            throw (0, connect_service_1.connectErr)(404, 'DEVICE_NOT_FOUND', 'Device not found');
        if (device.status !== 'revoked') {
            device.status = 'revoked';
            device.revokedAt = new Date();
            device.revokedBy = 'admin';
            await device.save();
        }
        ok(res, (0, connect_service_1.publicDevice)(device));
    }
    catch (e) {
        fail(res, e);
    }
});
exports.connectAdmin.get('/health', async (_req, res) => {
    try {
        ok(res, await (0, connect_service_1.connectHealth)());
    }
    catch (e) {
        fail(res, e);
    }
});
exports.connectAdmin.get('/evidence', async (req, res) => {
    try {
        const q = {};
        if (req.query.status)
            q.matchStatus = String(req.query.status);
        if (req.query.receivingAccountId)
            q.receivingAccountId = String(req.query.receivingAccountId);
        if (req.query.deviceId)
            q.deviceId = String(req.query.deviceId);
        if (req.query.from || req.query.to) {
            q.observedAt = {};
            if (req.query.from)
                q.observedAt.$gte = new Date(String(req.query.from));
            if (req.query.to)
                q.observedAt.$lte = new Date(String(req.query.to));
        }
        const limit = Math.min(200, Math.max(1, +(req.query.limit || 50)));
        const offset = Math.max(0, +(req.query.offset || 0));
        const [rows, total] = await Promise.all([
            models_1.PaymentObservation.find(q).sort({ createdAt: -1 }).skip(offset).limit(limit),
            models_1.PaymentObservation.countDocuments(q)
        ]);
        const cases = await models_1.PaymentReconciliationCase.find({ observationId: { $in: rows.map((r) => r._id) } });
        const caseByObs = new Map(cases.map(c => [String(c.observationId), c]));
        ok(res, { total, limit, offset, evidence: rows.map((r) => {
                const c = caseByObs.get(String(r._id));
                return { ...(0, connect_service_1.publicObservation)(r), rawText: r.rawText || null,
                    case: c ? { id: String(c._id), status: c.status, matchStatus: c.matchStatus,
                        selectedAttemptId: c.selectedAttemptId ? String(c.selectedAttemptId) : null,
                        selectedBookingId: c.selectedBookingId ? String(c.selectedBookingId) : null,
                        resolution: c.resolution || null } : null };
            }) });
    }
    catch (e) {
        fail(res, e);
    }
});
exports.connectAdmin.post('/reconcile', async (req, res) => {
    try {
        const r = await (0, connect_service_1.reconcileCase)(req.body || {}, 'admin');
        ok(res, { caseId: String(r.case._id), caseStatus: r.case.status,
            matchStatus: r.observation.matchStatus, markedPaid: r.markedPaid,
            bookingId: r.bookingId || null, attemptId: r.attemptId || null,
            observation: (0, connect_service_1.publicObservation)(r.observation) });
    }
    catch (e) {
        fail(res, e);
    }
});
// JSON {csv, receivingAccountId} or raw text/csv body (?receivingAccountId=).
exports.connectAdmin.post('/statement/import', express_1.default.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }), async (req, res) => {
    try {
        const csv = typeof req.body === 'string' ? req.body : String(req.body?.csv || '');
        if (!csv.trim())
            throw (0, connect_service_1.connectErr)(400, 'CSV_REQUIRED', 'Send {csv:"..."} JSON or a text/csv body');
        const accountId = (typeof req.body === 'object' && req.body?.receivingAccountId)
            || req.query.receivingAccountId;
        ok(res, await (0, connect_service_1.importStatement)(csv, accountId ? String(accountId) : undefined));
    }
    catch (e) {
        fail(res, e);
    }
});
