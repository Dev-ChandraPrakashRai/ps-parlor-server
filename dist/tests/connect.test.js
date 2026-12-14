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
const vitest_1 = require("vitest");
const mongoose_1 = __importStar(require("mongoose"));
const crypto_1 = __importDefault(require("crypto"));
const mongodb_memory_server_1 = require("mongodb-memory-server");
const app_1 = require("../src/app");
const models_1 = require("../src/models");
const adminAuth_1 = require("../src/middleware/adminAuth");
const admin_config_1 = require("../src/config/admin.config");
const connect_service_1 = require("../src/services/connect.service");
const connect_parser_1 = require("../src/services/connect-parser");
const connect_1 = require("../src/routes/connect");
// ── pure parsers ────────────────────────────────────────────────────────────
(0, vitest_1.describe)('parseEvidenceText', () => {
    (0, vitest_1.it)('extracts amount, UTR and payer from a Navi-style credit alert', () => {
        const p = (0, connect_parser_1.parseEvidenceText)('₹480.00 credited to your account from RAHUL SHARMA via UPI. UTR: 612345678901');
        (0, vitest_1.expect)(p.amountPaise).toBe(48000);
        (0, vitest_1.expect)(p.reference).toBe('612345678901');
        (0, vitest_1.expect)(p.payerName).toBe('RAHUL SHARMA');
        (0, vitest_1.expect)(p.isCredit).toBe(true);
    });
    (0, vitest_1.it)('Rs. amounts, booking-code reference, debit detection, empty text', () => {
        (0, vitest_1.expect)((0, connect_parser_1.parseEvidenceText)('Rs. 1,200.50 received. Note PSBABC123').amountPaise).toBe(120050);
        (0, vitest_1.expect)((0, connect_parser_1.parseEvidenceText)('Rs. 1,200.50 received. Note PSBABC123').reference).toBe('PSBABC123');
        (0, vitest_1.expect)((0, connect_parser_1.parseEvidenceText)('₹100 debited from your account').isCredit).toBe(false);
        (0, vitest_1.expect)((0, connect_parser_1.parseEvidenceText)('hello')).toEqual({});
    });
});
(0, vitest_1.describe)('parseStatementCsv', () => {
    (0, vitest_1.it)('parses quoted CSV, DD/MM/YYYY IST dates, credit/debit and references', () => {
        const { rows, errors } = (0, connect_parser_1.parseStatementCsv)([
            'Date,Description,UTR,Credit,Debit,Balance',
            '13/12/2026,"UPI credit, from Rahul",612345678901,"480.00",,"5,480.00"',
            '13/12/2026,Withdrawal,,,"100.00","5,380.00"',
            'bad,row,,,,',
        ].join('\n'));
        (0, vitest_1.expect)(rows).toHaveLength(2);
        (0, vitest_1.expect)(rows[0]).toMatchObject({ amountPaise: 48000, direction: 'credit', reference: '612345678901' });
        (0, vitest_1.expect)(rows[0].observedAt.toISOString()).toBe('2026-12-12T18:30:00.000Z'); // 13 Dec 00:00 IST
        (0, vitest_1.expect)(rows[1]).toMatchObject({ amountPaise: -10000, direction: 'debit' });
        (0, vitest_1.expect)(errors).toHaveLength(1);
    });
});
// ── integration ─────────────────────────────────────────────────────────────
let mongod, server, base;
let adminCookie = '', csrf = '';
const keys = crypto_1.default.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pubJwk = keys.publicKey.export({ format: 'jwk' });
let deviceId = '';
async function req(method, path, opts = {}) {
    const body = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (opts.admin) {
        headers.Cookie = adminCookie;
        headers['X-CSRF-Token'] = csrf;
    }
    if (opts.sign) {
        const ts = String(opts.timestamp ?? Date.now());
        const nonce = opts.nonce || crypto_1.default.randomBytes(16).toString('hex');
        const canonical = (0, connect_service_1.canonicalString)(method, path.split('?')[0], opts.sign, ts, nonce, body || '');
        const sig = crypto_1.default.sign('sha256', Buffer.from(canonical), { key: opts.signKey || keys.privateKey, dsaEncoding: 'der' }).toString('base64');
        Object.assign(headers, { 'X-Device-Id': opts.sign, 'X-Timestamp': ts,
            'X-Nonce': nonce, 'X-Signature': opts.badSig ? Buffer.from('bad').toString('base64') : sig });
    }
    const r = await fetch(base + path, { method, headers, body });
    const json = await r.json().catch(() => ({}));
    return { status: r.status, json };
}
async function pairAndRegister() {
    const pc = await req('POST', '/api/admin/connect/pairing-code', { admin: true, body: {} });
    (0, vitest_1.expect)(pc.status).toBe(201);
    (0, vitest_1.expect)(pc.json.data.receivingAccountId).toBe('navi'); // default
    const reg = await req('POST', '/api/connect/register', { body: {
            pairingCode: pc.json.data.pairingCode, publicKeyJwk: pubJwk,
            deviceName: 'Test observer', platform: 'android'
        } });
    (0, vitest_1.expect)(reg.status).toBe(201);
    deviceId = reg.json.data.deviceId;
    return pc.json.data.pairingCode;
}
async function makeBookingAttempt(amountPaise = 48000, over = {}) {
    const user = await models_1.User.create({ name: 'Cust', phone: `9${Math.floor(1e8 + Math.random() * 9e8)}`,
        passwordHash: 'x' });
    const parlor = await models_1.Parlor.findOne();
    const station = await models_1.GamingStation.findOne();
    const booking = await models_1.Booking.create({
        code: `PSB${crypto_1.default.randomBytes(3).toString('hex').toUpperCase()}`,
        userId: user._id, parlorId: parlor._id, stationId: station._id,
        date: '2026-12-14', start: '10:00', end: '11:00', total: amountPaise / 100, totalPaise: amountPaise,
        paymentStatus: 'upi_pending', status: 'pending', qrToken: crypto_1.default.randomUUID(), ...over.booking
    });
    const attempt = await models_1.PaymentAttempt.create({
        bookingId: booking._id, customerId: user._id, amountPaise,
        recipientVpaSnapshot: 'chandrarai655@naviaxis', receivingAccountId: 'navi',
        status: 'awaiting_payment', expiresAt: new Date(Date.now() + 10 * 60000), ...over.attempt
    });
    return { user, booking, attempt };
}
(0, vitest_1.beforeAll)(async () => {
    mongod = await mongodb_memory_server_1.MongoMemoryServer.create();
    await mongoose_1.default.connect(mongod.getUri());
    await mongoose_1.default.syncIndexes();
    server = app_1.app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    const token = crypto_1.default.randomBytes(32).toString('hex');
    csrf = crypto_1.default.randomBytes(32).toString('hex');
    await models_1.AdminSession.create({ tokenHash: (0, adminAuth_1.sha)(token), csrfHash: (0, adminAuth_1.sha)(csrf),
        credentialVersion: admin_config_1.ADMIN_CREDENTIAL_VERSION,
        expiresAt: new Date(Date.now() + 3600000), idleExpiresAt: new Date(Date.now() + 3600000) });
    adminCookie = `admin_session=${token}`;
    const parlor = await models_1.Parlor.create({ name: 'NOVYX', address: 'x', lat: 1, lng: 1,
        upiId: 'chandrarai655@naviaxis', upiName: 'CHANDRA PRAKASH RAI' });
    const { ConsoleType } = await Promise.resolve().then(() => __importStar(require('../src/models')));
    const ct = await ConsoleType.create({ name: 'PS5', slug: 'ps5', pricePerHour: 120 });
    await models_1.GamingStation.create({ parlorId: parlor._id, name: 'S1', consoleTypeId: ct._id });
}, 60000);
(0, vitest_1.afterAll)(async () => { server?.close(); await mongoose_1.default.disconnect(); await mongod.stop(); });
(0, vitest_1.beforeEach)(() => (0, connect_1.__resetRateLimits)());
(0, vitest_1.describe)('pairing + registration', () => {
    (0, vitest_1.it)('admin pairing code is single-use; register returns deviceId + scopes', async () => {
        const code = await pairAndRegister();
        (0, vitest_1.expect)(deviceId).toBeTruthy();
        const again = await req('POST', '/api/connect/register', { body: {
                pairingCode: code, publicKeyJwk: pubJwk
            } });
        (0, vitest_1.expect)(again.status).toBe(401);
        (0, vitest_1.expect)(again.json.error).toBe('PAIRING_CODE_INVALID');
        const devices = await req('GET', '/api/admin/connect/devices', { admin: true });
        (0, vitest_1.expect)(devices.json.data).toHaveLength(1);
        (0, vitest_1.expect)(devices.json.data[0]).toMatchObject({ deviceId, status: 'active',
            receivingAccountId: 'navi', scopes: ['evidence:write', 'heartbeat'] });
        // No admin session -> 401; mutation without CSRF -> 403.
        (0, vitest_1.expect)((await req('GET', '/api/admin/connect/devices')).status).toBe(401);
        const noCsrf = await fetch(base + '/api/admin/connect/pairing-code', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie }, body: '{}'
        });
        (0, vitest_1.expect)(noCsrf.status).toBe(403);
    });
    (0, vitest_1.it)('rejects non-P-256 keys and wrong pairing codes', async () => {
        const rsa = crypto_1.default.generateKeyPairSync('rsa', { modulusLength: 2048 });
        const pc = await req('POST', '/api/admin/connect/pairing-code', { admin: true, body: {} });
        const bad = await req('POST', '/api/connect/register', { body: {
                pairingCode: pc.json.data.pairingCode,
                publicKeyPem: rsa.publicKey.export({ type: 'spki', format: 'pem' })
            } });
        (0, vitest_1.expect)(bad.status).toBe(400);
        (0, vitest_1.expect)(bad.json.error).toBe('INVALID_PUBLIC_KEY');
        // Code was NOT consumed by the failed key validation.
        const okReg = await req('POST', '/api/connect/register', { body: {
                pairingCode: pc.json.data.pairingCode, publicKeyJwk: pubJwk
            } });
        (0, vitest_1.expect)(okReg.status).toBe(201);
        (0, vitest_1.expect)(okReg.json.data.deviceId).toBe(deviceId); // same key re-pair reuses device
    });
});
(0, vitest_1.describe)('signed device requests', () => {
    (0, vitest_1.it)('challenge + heartbeat with valid signature', async () => {
        const ch = await req('POST', '/api/connect/challenge', { sign: deviceId, body: {} });
        (0, vitest_1.expect)(ch.status).toBe(200);
        (0, vitest_1.expect)(ch.json.data.challenge).toBeTruthy();
        const hb = await req('POST', '/api/connect/heartbeat', { sign: deviceId, body: {
                challenge: ch.json.data.challenge, batteryPercent: 80, notificationAccessEnabled: true
            } });
        (0, vitest_1.expect)(hb.status).toBe(200);
        (0, vitest_1.expect)(hb.json.data.ok).toBe(true);
        // Challenge is single-use.
        const hb2 = await req('POST', '/api/connect/heartbeat', { sign: deviceId, body: {
                challenge: ch.json.data.challenge
            } });
        (0, vitest_1.expect)(hb2.status).toBe(401);
        (0, vitest_1.expect)(hb2.json.error).toBe('CHALLENGE_INVALID');
    });
    (0, vitest_1.it)('invalid signature, replayed nonce and stale timestamp are rejected', async () => {
        const bad = await req('POST', '/api/connect/heartbeat', { sign: deviceId, badSig: true, body: {} });
        (0, vitest_1.expect)(bad.status).toBe(401);
        (0, vitest_1.expect)(bad.json.error).toBe('SIGNATURE_INVALID');
        const nonce = crypto_1.default.randomBytes(16).toString('hex');
        (0, vitest_1.expect)((await req('POST', '/api/connect/heartbeat', { sign: deviceId, nonce, body: {} })).status).toBe(200);
        const replay = await req('POST', '/api/connect/heartbeat', { sign: deviceId, nonce, body: {} });
        (0, vitest_1.expect)(replay.status).toBe(409);
        (0, vitest_1.expect)(replay.json.error).toBe('NONCE_REPLAY');
        const stale = await req('POST', '/api/connect/heartbeat', { sign: deviceId, timestamp: Date.now() - 10 * 60000, body: {} });
        (0, vitest_1.expect)(stale.status).toBe(401);
        (0, vitest_1.expect)(stale.json.error).toBe('TIMESTAMP_OUT_OF_WINDOW');
    });
});
(0, vitest_1.describe)('evidence matching', () => {
    (0, vitest_1.it)('single exact amount+account+window -> POSSIBLE_MATCH, detected flag, NOT paid', async () => {
        const { booking, attempt } = await makeBookingAttempt(48000);
        const ev = await req('POST', '/api/connect/evidence', { sign: deviceId, body: {
                eventId: 'evt-possible-1', amountPaise: 48000, receivingAccountId: 'navi',
                observedAt: new Date().toISOString(), source: 'notification',
                markPaid: true, paymentStatus: 'paid', bookingId: String(booking._id)
            } });
        (0, vitest_1.expect)(ev.status).toBe(201);
        (0, vitest_1.expect)(ev.json.data).toMatchObject({ matchStatus: 'POSSIBLE_MATCH',
            matchedAttemptId: String(attempt._id), matchedBookingId: String(booking._id),
            markBookingPaid: false, duplicate: false });
        const b = await models_1.Booking.findById(booking._id);
        (0, vitest_1.expect)(b.paymentStatus).toBe('upi_pending'); // observer cannot mark paid
        (0, vitest_1.expect)(b.paymentEvidenceDetectedAt).toBeTruthy();
        const a = await models_1.PaymentAttempt.findById(attempt._id);
        (0, vitest_1.expect)(a.status).toBe('awaiting_payment');
        (0, vitest_1.expect)(a.verificationStatus).toBe('evidence_observed');
        // Durable admin alert + open case exist.
        (0, vitest_1.expect)(await models_1.AdminAlert.countDocuments({ type: 'connect_evidence' })).toBeGreaterThan(0);
        (0, vitest_1.expect)(await (0, connect_service_1.paymentDetectedFor)(b)).toMatchObject({ paymentDetected: true, detectionStatus: 'POSSIBLE_MATCH' });
        const kase = await models_1.PaymentReconciliationCase.findOne({
            observationId: new mongoose_1.Types.ObjectId(ev.json.data.id)
        });
        (0, vitest_1.expect)(kase.status).toBe('OPEN');
    });
    (0, vitest_1.it)('exact reference match -> EVIDENCE_MATCHED; duplicate eventId idempotent', async () => {
        const { booking, attempt } = await makeBookingAttempt(12000, { attempt: { transactionReference: '612345678901' } });
        const body = { eventId: 'evt-ref-1', amountPaise: 12000, receivingAccountId: 'navi',
            reference: '612345678901', observedAt: new Date().toISOString() };
        const ev = await req('POST', '/api/connect/evidence', { sign: deviceId, body });
        (0, vitest_1.expect)(ev.json.data.matchStatus).toBe('EVIDENCE_MATCHED');
        (0, vitest_1.expect)(ev.json.data.matchedBookingId).toBe(String(booking._id));
        const dup = await req('POST', '/api/connect/evidence', { sign: deviceId, body });
        (0, vitest_1.expect)(dup.status).toBe(200);
        (0, vitest_1.expect)(dup.json.data).toMatchObject({ duplicate: true, id: ev.json.data.id });
        (0, vitest_1.expect)(await models_1.PaymentObservation.countDocuments({ eventId: 'evt-ref-1' })).toBe(1);
        // Same credit via another channel/eventId -> DUPLICATE_EVIDENCE.
        const dup2 = await req('POST', '/api/connect/evidence', { sign: deviceId, body: {
                ...body, eventId: 'evt-ref-1-sms', source: 'sms'
            } });
        (0, vitest_1.expect)(dup2.json.data.matchStatus).toBe('DUPLICATE_EVIDENCE');
        // Same eventId, different payload -> conflict.
        const conflict = await req('POST', '/api/connect/evidence', { sign: deviceId, body: {
                ...body, amountPaise: 99900
            } });
        (0, vitest_1.expect)(conflict.status).toBe(409);
        (0, vitest_1.expect)(conflict.json.error).toBe('EVENT_ID_CONFLICT');
        void attempt;
    });
    (0, vitest_1.it)('two same-amount candidates -> AMBIGUOUS, neither booking paid/detected-matched', async () => {
        const one = await makeBookingAttempt(70000);
        const two = await makeBookingAttempt(70000);
        const ev = await req('POST', '/api/connect/evidence', { sign: deviceId, body: {
                eventId: 'evt-ambig-1', amountPaise: 70000, receivingAccountId: 'navi',
                observedAt: new Date().toISOString()
            } });
        (0, vitest_1.expect)(ev.json.data.matchStatus).toBe('AMBIGUOUS');
        (0, vitest_1.expect)(ev.json.data.matchedBookingId).toBeNull();
        (0, vitest_1.expect)(ev.json.data.candidateBookingIds.sort()).toEqual([String(one.booking._id), String(two.booking._id)].sort());
        for (const x of [one, two]) {
            const b = await models_1.Booking.findById(x.booking._id);
            (0, vitest_1.expect)(b.paymentStatus).toBe('upi_pending');
        }
        // Admin reconcile: confirm one + markPaid runs existing verifyPayment.
        const rec = await req('POST', '/api/admin/connect/reconcile', { admin: true, body: {
                observationId: ev.json.data.id, action: 'confirm_match',
                attemptId: String(one.attempt._id), markPaid: true
            } });
        (0, vitest_1.expect)(rec.status).toBe(200);
        (0, vitest_1.expect)(rec.json.data).toMatchObject({ matchStatus: 'EVIDENCE_MATCHED', markedPaid: true });
        const paid = await models_1.Booking.findById(one.booking._id);
        (0, vitest_1.expect)(paid.paymentStatus).toBe('paid');
        const other = await models_1.Booking.findById(two.booking._id);
        (0, vitest_1.expect)(other.paymentStatus).toBe('upi_pending');
    });
    (0, vitest_1.it)('unmatched amount and wrong receiving account -> UNMATCHED', async () => {
        const ev = await req('POST', '/api/connect/evidence', { sign: deviceId, body: {
                eventId: 'evt-unmatched-1', amountPaise: 33300, receivingAccountId: 'navi',
                observedAt: new Date().toISOString()
            } });
        (0, vitest_1.expect)(ev.json.data.matchStatus).toBe('UNMATCHED');
        const scope = await req('POST', '/api/connect/evidence', { sign: deviceId, body: {
                eventId: 'evt-scope-1', amountPaise: 48000, receivingAccountId: 'other-account',
                observedAt: new Date().toISOString()
            } });
        (0, vitest_1.expect)(scope.status).toBe(403);
        (0, vitest_1.expect)(scope.json.error).toBe('ACCOUNT_SCOPE');
    });
    (0, vitest_1.it)('evidence for an expired attempt -> REVIEW_REQUIRED, not matched', async () => {
        const { booking } = await makeBookingAttempt(61000, { attempt: {
                status: 'expired', expiresAt: new Date(Date.now() - 60000)
            } });
        const ev = await req('POST', '/api/connect/evidence', { sign: deviceId, body: {
                eventId: 'evt-review-1', amountPaise: 61000, receivingAccountId: 'navi',
                observedAt: new Date().toISOString()
            } });
        (0, vitest_1.expect)(ev.json.data.matchStatus).toBe('REVIEW_REQUIRED');
        (0, vitest_1.expect)(ev.json.data.matchedBookingId).toBeNull();
        (0, vitest_1.expect)((await models_1.Booking.findById(booking._id)).paymentStatus).toBe('upi_pending');
    });
    (0, vitest_1.it)('batch ingest reports per-event results', async () => {
        await makeBookingAttempt(25000);
        const r = await req('POST', '/api/connect/evidence/batch', { sign: deviceId, body: { events: [
                    { eventId: 'evt-batch-1', amountPaise: 25000, receivingAccountId: 'navi',
                        observedAt: new Date().toISOString() },
                    { eventId: 'evt-batch-2', amountPaise: -5 },
                ] } });
        (0, vitest_1.expect)(r.status).toBe(200);
        // Contract: accepted is the id list Android marks sent, results is detail.
        (0, vitest_1.expect)(r.json.data.accepted).toEqual(['evt-batch-1']);
        (0, vitest_1.expect)(r.json.data.acceptedCount).toBe(1);
        (0, vitest_1.expect)(r.json.data.rejected).toEqual(['evt-batch-2']);
        (0, vitest_1.expect)(r.json.data.results[0].matchStatus).toBe('POSSIBLE_MATCH');
        (0, vitest_1.expect)(r.json.data.results[1].ok).toBe(false);
    });
    (0, vitest_1.it)('observer has no mark-paid route and cannot use admin APIs', async () => {
        const { booking } = await makeBookingAttempt(51000);
        const mp = await req('POST', `/api/connect/bookings/${booking._id}/mark-paid`, { sign: deviceId, body: {} });
        (0, vitest_1.expect)(mp.status).toBe(404);
        const adm = await req('POST', `/api/admin/bookings/${booking._id}/mark-paid`, { sign: deviceId, body: {} });
        (0, vitest_1.expect)(adm.status).toBe(401);
        const b = await models_1.Booking.findById(booking._id);
        (0, vitest_1.expect)(b.paymentStatus).toBe('upi_pending');
    });
});
(0, vitest_1.describe)('statement import + health + evidence list', () => {
    (0, vitest_1.it)('CSV import creates records, matches credits, dedupes on re-import', async () => {
        const { booking, attempt } = await makeBookingAttempt(99000);
        // Observed "now" so it falls in the attempt window: use today's IST date.
        const now = new Date();
        const dd = String(now.getUTCDate()).padStart(2, '0'), mm = String(now.getUTCMonth() + 1).padStart(2, '0'), yyyy = now.getUTCFullYear();
        const csv = ['Date,Description,UTR,Credit,Debit,Balance',
            `${dd}/${mm}/${yyyy},UPI credit,700000000001,990.00,,1990.00`,
            `${dd}/${mm}/${yyyy},Withdrawal,, ,50.00,1940.00`].join('\n');
        // Backdate the attempt into the statement row's window (midnight IST)
        // so the credit matches through the same engine.
        const stmtAt = new Date(Date.UTC(yyyy, +mm - 1, +dd) - 330 * 60000);
        await models_1.PaymentAttempt.collection.updateOne({ _id: attempt._id }, { $set: {
                createdAt: new Date(stmtAt.getTime() - 5 * 60000),
                expiresAt: new Date(stmtAt.getTime() + 5 * 60000)
            } });
        const imp = await req('POST', '/api/admin/connect/statement/import', { admin: true, body: { csv, receivingAccountId: 'navi' } });
        (0, vitest_1.expect)(imp.status).toBe(200);
        (0, vitest_1.expect)(imp.json.data).toMatchObject({ totalRows: 2, imported: 2, duplicates: 0, creditsMatched: 1 });
        (0, vitest_1.expect)(imp.json.data.results[0].matchStatus).toBe('POSSIBLE_MATCH');
        const imp2 = await req('POST', '/api/admin/connect/statement/import', { admin: true, body: { csv, receivingAccountId: 'navi' } });
        (0, vitest_1.expect)(imp2.json.data).toMatchObject({ imported: 0, duplicates: 2 });
        (0, vitest_1.expect)((await models_1.Booking.findById(booking._id)).paymentStatus).toBe('upi_pending');
    });
    (0, vitest_1.it)('health + evidence list expose devices, statuses and cases', async () => {
        const health = await req('GET', '/api/admin/connect/health', { admin: true });
        (0, vitest_1.expect)(health.status).toBe(200);
        (0, vitest_1.expect)(health.json.data.devices.active).toBe(1);
        (0, vitest_1.expect)(health.json.data.openCases).toBeGreaterThan(0);
        const list = await req('GET', '/api/admin/connect/evidence?status=EVIDENCE_MATCHED', { admin: true });
        (0, vitest_1.expect)(list.json.data.total).toBeGreaterThanOrEqual(1);
        (0, vitest_1.expect)(list.json.data.evidence[0].case).toBeTruthy();
    });
});
// Exact Android Navi Connect wire shape (ApiClient.java): register sends
// publicKeySpkiBase64 and reads {data:{deviceId,challenge}}; heartbeat sends
// pendingCount/listenerConnected; batch events carry id/sourceApp/
// classification/senderName/title/body/postedAt and the app reads
// {data:{accepted:[ids],results}}.
(0, vitest_1.describe)('android contract alignment', () => {
    const androidKeys = crypto_1.default.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spkiBase64 = androidKeys.publicKey.export({ type: 'spki', format: 'der' })
        .toString('base64');
    let androidDeviceId = '';
    (0, vitest_1.it)('register with publicKeySpkiBase64, answer challenge, heartbeat, batch evidence', async () => {
        const { booking, attempt } = await makeBookingAttempt(43200);
        const pc = await req('POST', '/api/admin/connect/pairing-code', { admin: true, body: {} });
        (0, vitest_1.expect)(pc.status).toBe(201);
        // Non-P-256 SPKI is rejected and does not consume the pairing code.
        const rsa = crypto_1.default.generateKeyPairSync('rsa', { modulusLength: 2048 });
        const bad = await req('POST', '/api/connect/register', { body: {
                pairingCode: pc.json.data.pairingCode,
                publicKeySpkiBase64: rsa.publicKey.export({ type: 'spki', format: 'der' })
                    .toString('base64')
            } });
        (0, vitest_1.expect)(bad.status).toBe(400);
        (0, vitest_1.expect)(bad.json.error).toBe('INVALID_PUBLIC_KEY');
        const reg = await req('POST', '/api/connect/register', { body: {
                pairingCode: pc.json.data.pairingCode, deviceName: 'samsung SM-S911B',
                platform: 'android', appVersion: '1.0.0', publicKeySpkiBase64: spkiBase64,
                signatureAlg: 'ECDSA-P256-SHA256'
            } });
        (0, vitest_1.expect)(reg.status).toBe(201);
        androidDeviceId = reg.json.data.deviceId;
        (0, vitest_1.expect)(androidDeviceId).toBeTruthy();
        (0, vitest_1.expect)(reg.json.deviceId).toBe(androidDeviceId); // pre-envelope APK mirror
        (0, vitest_1.expect)(reg.json.data.challenge).toBeTruthy();
        const sign = { sign: androidDeviceId, signKey: androidKeys.privateKey };
        const ch = await req('POST', '/api/connect/challenge', { ...sign, body: {
                deviceId: androidDeviceId, challenge: reg.json.data.challenge
            } });
        (0, vitest_1.expect)(ch.status).toBe(200);
        (0, vitest_1.expect)(ch.json.data).toMatchObject({ ok: true, challengeVerified: true });
        const hb = await req('POST', '/api/connect/heartbeat', { ...sign, body: {
                deviceId: androidDeviceId, appVersion: '1.0.0', pendingCount: 1, paused: false,
                listenerConnected: true, sentAt: Date.now()
            } });
        (0, vitest_1.expect)(hb.status).toBe(200);
        (0, vitest_1.expect)(hb.json.data.ok).toBe(true);
        const now = Date.now();
        const batch = await req('POST', '/api/connect/evidence/batch', { ...sign, body: {
                deviceId: androidDeviceId, events: [{
                        id: 'android-evt-1', eventId: 'android-evt-1', sourceApp: 'navi', source: 'navi',
                        classification: 'INCOMING', amountPaise: 43200, senderName: 'RAHUL SHARMA',
                        payerName: 'RAHUL SHARMA', title: 'Money received',
                        body: '₹432.00 credited to your account from RAHUL SHARMA via UPI',
                        rawText: 'Money received\n₹432.00 credited to your account from RAHUL SHARMA via UPI',
                        postedAt: now, observedAt: now, capturedAt: now
                    }]
            } });
        (0, vitest_1.expect)(batch.status).toBe(200);
        (0, vitest_1.expect)(batch.json.data.accepted).toEqual(['android-evt-1']);
        (0, vitest_1.expect)(batch.json.accepted).toEqual(['android-evt-1']); // top-level mirror
        (0, vitest_1.expect)(batch.json.data.results).toHaveLength(1);
        (0, vitest_1.expect)(batch.json.data.results[0]).toMatchObject({ eventId: 'android-evt-1',
            ok: true, matchStatus: 'POSSIBLE_MATCH',
            matchedBookingId: String(booking._id), matchedAttemptId: String(attempt._id) });
        // Evidence only: booking is detected, never marked paid by the device.
        const b = await models_1.Booking.findById(booking._id);
        (0, vitest_1.expect)(b.paymentStatus).toBe('upi_pending');
        (0, vitest_1.expect)(b.paymentEvidenceDetectedAt).toBeTruthy();
        const mp = await req('POST', `/api/connect/bookings/${booking._id}/mark-paid`, { ...sign, body: { markPaid: true } });
        (0, vitest_1.expect)(mp.status).toBe(404);
        (0, vitest_1.expect)((await models_1.Booking.findById(booking._id)).paymentStatus)
            .toBe('upi_pending');
    });
    (0, vitest_1.it)('legacy Android event shape (id/title/body/postedAt only) also ingests', async () => {
        const sign = { sign: androidDeviceId, signKey: androidKeys.privateKey };
        const now = Date.now();
        const batch = await req('POST', '/api/connect/evidence/batch', { ...sign, body: {
                deviceId: androidDeviceId, events: [{
                        id: 'android-evt-legacy', sourceApp: 'navi', classification: 'INCOMING',
                        amountPaise: 43200, senderName: 'RAHUL SHARMA', title: 'Money received',
                        body: '₹432.00 credited', postedAt: now, capturedAt: now
                    }]
            } });
        (0, vitest_1.expect)(batch.status).toBe(200);
        (0, vitest_1.expect)(batch.json.data.accepted).toEqual(['android-evt-legacy']);
        (0, vitest_1.expect)(batch.json.data.results[0].ok).toBe(true);
    });
    (0, vitest_1.it)('v1.1.0 multi-app sourceApp stored + exposed, strict app sends no rawText', async () => {
        const sign = { sign: androidDeviceId, signKey: androidKeys.privateKey };
        const now = Date.now();
        const batch = await req('POST', '/api/connect/evidence/batch', { ...sign, body: {
                deviceId: androidDeviceId, events: [
                    { id: 'android-evt-phonepe', sourceApp: 'phonepe', source: 'phonepe',
                        appPackage: 'com.phonepe.app', classification: 'INCOMING', amountPaise: 7000,
                        senderName: 'RAHUL', postedAt: now, observedAt: now },
                    { id: 'android-evt-whatsapp', sourceApp: 'whatsapp', source: 'whatsapp',
                        appPackage: 'com.whatsapp', classification: 'INCOMING', amountPaise: 7000,
                        postedAt: now, observedAt: now }
                ]
            } });
        (0, vitest_1.expect)(batch.status).toBe(200);
        (0, vitest_1.expect)(batch.json.data.accepted).toEqual(['android-evt-phonepe', 'android-evt-whatsapp']);
        const obs = await models_1.PaymentObservation.find({ eventId: { $in: ['android-evt-phonepe', 'android-evt-whatsapp'] } }).sort({ eventId: 1 });
        (0, vitest_1.expect)(obs.map(o => o.sourceApp)).toEqual(['phonepe', 'whatsapp']);
        (0, vitest_1.expect)(obs[1].rawText).toBeFalsy(); // WhatsApp chat text kabhi store nahi
        const list = await req('GET', '/api/admin/connect/evidence', { admin: true });
        (0, vitest_1.expect)(list.status).toBe(200);
        const rows = list.json.data.evidence || list.json.data;
        const wa = rows.find((r) => r.eventId === 'android-evt-whatsapp');
        (0, vitest_1.expect)(wa.sourceApp).toBe('whatsapp');
        (0, vitest_1.expect)(wa.appPackage).toBe('com.whatsapp');
    });
});
(0, vitest_1.describe)('revoke', () => {
    (0, vitest_1.it)('revoked device gets 403 on signed requests', async () => {
        const rev = await req('POST', `/api/admin/connect/devices/${deviceId}/revoke`, { admin: true, body: {} });
        (0, vitest_1.expect)(rev.status).toBe(200);
        (0, vitest_1.expect)(rev.json.data.status).toBe('revoked');
        const hb = await req('POST', '/api/connect/heartbeat', { sign: deviceId, body: {} });
        (0, vitest_1.expect)(hb.status).toBe(403);
        (0, vitest_1.expect)(hb.json.error).toBe('DEVICE_REVOKED');
        const dev = await models_1.ObserverDevice.findOne({ deviceId });
        (0, vitest_1.expect)(dev.status).toBe('revoked');
    });
});
(0, vitest_1.describe)('device signature encodings (Samsung SIGNATURE_INVALID regression)', () => {
    (0, vitest_1.it)('DER and raw r||s both verify via node + WebCrypto paths', async () => {
        const { publicKey, privateKey } = crypto_1.default.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const pem = publicKey.export({ type: 'spki', format: 'pem' });
        const jwk = publicKey.export({ format: 'jwk' });
        const canonical = (0, connect_service_1.canonicalString)('POST', '/api/connect/challenge', 'dev1', '1797169320000', '0123456789abcdef0123456789abcdef', '{"a":1}');
        const der = crypto_1.default.sign('sha256', Buffer.from(canonical), { key: privateKey, dsaEncoding: 'der' });
        const raw = (0, connect_service_1.derToRawSignature)(der);
        (0, vitest_1.expect)(raw.length).toBe(64);
        (0, vitest_1.expect)((0, connect_service_1.verifyDeviceSignature)(pem, canonical, der.toString('base64'))).toBe(true);
        (0, vitest_1.expect)((0, connect_service_1.verifyDeviceSignature)(pem, canonical, raw.toString('base64'))).toBe(true);
        (0, vitest_1.expect)((0, connect_service_1.verifyDeviceSignature)(pem, canonical, raw.toString('base64url'))).toBe(true);
        const device = { publicKeyPem: pem, publicKeyJwk: jwk };
        (0, vitest_1.expect)(await (0, connect_service_1.verifyDeviceSignatureAsync)(device, canonical, der.toString('base64'))).toBe(true);
        (0, vitest_1.expect)(await (0, connect_service_1.verifyDeviceSignatureAsync)(device, canonical, raw.toString('base64'))).toBe(true);
        (0, vitest_1.expect)(await (0, connect_service_1.verifyDeviceSignatureAsync)(device, canonical + 'x', raw.toString('base64'))).toBe(false);
    });
});
