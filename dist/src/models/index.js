"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PushSubscription = exports.PushConfig = exports.GamingExperience = exports.Otp = exports.Notification = exports.Coupon = exports.AdminSession = exports.WebhookEvent = exports.PaymentAttempt = exports.Payment = exports.Booking = exports.BookingHold = exports.Game = exports.GamingStation = exports.ConsoleType = exports.Parlor = exports.User = void 0;
const mongoose_1 = require("mongoose");
const req = { type: String, required: true };
exports.User = (0, mongoose_1.model)('User', new mongoose_1.Schema({ name: req, phone: { type: String, required: true, unique: true, index: true }, email: { type: String, sparse: true, unique: true, index: true }, googleId: { type: String, sparse: true, unique: true, index: true }, age: Number, phoneSet: { type: Boolean, default: false }, passwordHash: req, avatar: String, role: { type: String, enum: ['customer', 'admin', 'staff'], default: 'customer' }, status: { type: String, enum: ['active', 'blocked'], default: 'active' }, refreshTokenHash: String, pushToken: String }, { timestamps: true }));
// Payment engine config (see PAYMENT-ENGINE.md). Default manual_qr: the
// recipient VPA is a personal Navi UPI id, NOT merchant-onboarded, so UPI
// intent links are blocked by payer-app risk policy — QR scan + manual UTR
// claim + admin verification is the supported flow. merchant_intent may only
// be enabled with a verified merchant configuration from a provider/bank.
// Legacy upiId/upiName stay as fallback + mirror of recipientVpa/registeredName.
const paymentConfigSchema = new mongoose_1.Schema({
    paymentMode: { type: String, enum: ['manual_qr', 'merchant_intent'], default: 'manual_qr' },
    recipientVpa: String,
    registeredName: String,
    merchantQrAsset: String, // data URL (png/jpeg/svg), admin-uploaded static QR
    merchantQrMime: String,
    merchantIntentEnabled: { type: Boolean, default: false },
    providerName: String,
    verifiedMerchantConfiguration: { type: Boolean, default: false },
    // Optional authorized gateway (Paytm PG / Razorpay) — band default, keys
    // onboarding ke baad hi. Secret encrypted + select:false, frontend me kabhi nahi.
    gatewayProvider: { type: String, enum: ['none', 'paytm', 'razorpay'], default: 'none' },
    gatewayEnabled: { type: Boolean, default: false },
    gatewayMode: { type: String, enum: ['test', 'live'], default: 'test' },
    gatewayMerchantId: String,
    gatewayKeyId: String,
    gatewaySecretEnc: { type: String, select: false },
    updatedAt: Date,
}, { _id: false });
exports.Parlor = (0, mongoose_1.model)('Parlor', new mongoose_1.Schema({ name: req, description: String, images: [String], address: req, city: String, lat: { type: Number, required: true }, lng: { type: Number, required: true }, phone: String, openTime: { type: String, default: '10:00' }, closeTime: { type: String, default: '23:00' }, facilities: [String], rules: [String], cancellationPolicy: { type: String, default: 'Free cancellation up to 2 hours before start. 50% fee inside 2 hours.' }, cancelFreeHours: { type: Number, default: 2 }, payAtParlor: { type: Boolean, default: true }, walkinCode: { type: String, select: false }, upiId: String, upiName: String, paymentConfig: { type: paymentConfigSchema, default: () => ({}) }, wheelRate: { type: Number, default: 150 }, gta6Rate: { type: Number, default: 200 }, bookingHorizonDays: { type: Number, default: 30 }, slotMinutes: { type: Number, default: 60 }, status: { type: String, enum: ['active', 'inactive', 'maintenance', 'hidden'], default: 'active' }, rating: { type: Number, default: 4.8 } }, { timestamps: true }));
exports.Parlor.schema.index({ lat: 1, lng: 1 });
exports.ConsoleType = (0, mongoose_1.model)('ConsoleType', new mongoose_1.Schema({ name: req, slug: { type: String, unique: true }, description: String, image: String, pricePerHour: { type: Number, required: true }, features: [String], status: { type: String, default: 'active' } }, { timestamps: true }));
exports.GamingStation = (0, mongoose_1.model)('GamingStation', new mongoose_1.Schema({ parlorId: { type: mongoose_1.Types.ObjectId, ref: 'Parlor', required: true, index: true }, name: req, consoleTypeId: { type: mongoose_1.Types.ObjectId, ref: 'ConsoleType', required: true }, displaySpec: String, features: [String], image: String, capacity: { type: Number, default: 4 }, controllers: { type: Number, default: 2 }, equipment: [String], maintenance: { type: Boolean, default: false }, status: { type: String, enum: ['active', 'inactive', 'maintenance', 'hidden'], default: 'active' } }, { timestamps: true }));
exports.Game = (0, mongoose_1.model)('Game', new mongoose_1.Schema({ title: req, description: String, cover: String, genre: String, consoleSlugs: [String], multiplayer: String, minPlayers: { type: Number, default: 1 }, maxPlayers: { type: Number, default: 4 }, featured: { type: Boolean, default: false }, status: { type: String, default: 'active' } }, { timestamps: true }));
exports.BookingHold = (0, mongoose_1.model)('BookingHold', new mongoose_1.Schema({ userId: { type: mongoose_1.Types.ObjectId, ref: 'User', required: true }, stationId: { type: mongoose_1.Types.ObjectId, ref: 'GamingStation', required: true, index: true }, parlorId: { type: mongoose_1.Types.ObjectId, ref: 'Parlor' }, date: { type: String, required: true, index: true }, startMin: { type: Number, required: true }, endMin: { type: Number, required: true }, expiresAt: { type: Date, required: true, index: true }, experienceId: { type: mongoose_1.Types.ObjectId, ref: 'GamingExperience' }, experienceSlug: String, experienceName: String, experienceNameSnapshot: String, playerCount: { type: Number, default: 1 }, gameIds: [{ type: mongoose_1.Types.ObjectId, ref: 'Game' }], pricePerHourPerPersonPaise: Number, durationHours: Number, subtotalPaise: Number, discountPaise: { type: Number, default: 0 }, totalPaise: Number, couponCode: String, status: { type: String, enum: ['active', 'converted', 'expired', 'released'], default: 'active' } }, { timestamps: true }));
exports.BookingHold.schema.index({ stationId: 1, date: 1, startMin: 1, endMin: 1 });
exports.Booking = (0, mongoose_1.model)('Booking', new mongoose_1.Schema({ code: { type: String, unique: true, index: true }, userId: { type: mongoose_1.Types.ObjectId, ref: 'User', required: true, index: true }, parlorId: { type: mongoose_1.Types.ObjectId, ref: 'Parlor', required: true }, stationId: { type: mongoose_1.Types.ObjectId, ref: 'GamingStation', required: true }, consoleTypeId: { type: mongoose_1.Types.ObjectId, ref: 'ConsoleType' }, date: req, start: req, end: req, startMin: Number, endMin: Number, durationHours: Number, gameIds: [{ type: mongoose_1.Types.ObjectId, ref: 'Game' }], source: { type: String, enum: ['app', 'walkin', 'web'], default: 'app' }, paymentMethod: String, experienceId: { type: mongoose_1.Types.ObjectId, ref: 'GamingExperience' }, experienceSlug: String, experienceName: String, experienceNameSnapshot: String, playerCount: { type: Number, default: 1 }, pricePerHourPerPersonPaise: Number, subtotalPaise: Number, discountPaise: Number, totalPaise: Number, idempotencyKey: { type: String, unique: true, sparse: true, index: true }, subtotal: Number, tax: Number, discount: Number, total: Number, couponCode: String, paymentStatus: { type: String, enum: ['pending', 'paid', 'pay_at_parlor', 'upi_pending', 'failed', 'refunded', 'refund_pending'], default: 'pending' }, status: { type: String, enum: ['pending', 'confirmed', 'checked_in', 'completed', 'cancelled', 'expired', 'payment_failed'], default: 'pending' }, qrToken: { type: String, unique: true, index: true }, version: { type: Number, default: 1 }, checkedInAt: Date, actualEndAt: Date, extraDue: { type: Number, default: 0 }, extensions: [{ extraHours: Number, extraCharge: Number, at: Date }], paymentReference: String, paymentClaimedAt: Date, cancel: { reason: String, fee: Number, refundAmount: Number, refundStatus: String, at: Date }, rescheduleHistory: [{ fromDate: String, toDate: String, fromStart: String, toStart: String, at: Date }] }, { timestamps: true }));
exports.Booking.schema.index({ stationId: 1, date: 1, startMin: 1, endMin: 1 });
exports.Payment = (0, mongoose_1.model)('Payment', new mongoose_1.Schema({ bookingId: { type: mongoose_1.Types.ObjectId, ref: 'Booking', index: true }, userId: { type: mongoose_1.Types.ObjectId, ref: 'User' }, provider: { type: String, default: 'razorpay' }, providerOrderId: String, providerPaymentId: String, amount: Number, currency: { type: String, default: 'INR' }, status: { type: String, enum: ['created', 'paid', 'failed', 'pending'], default: 'created' }, method: String, kind: { type: String, enum: ['collection', 'refund'], default: 'collection' }, channel: String, transactionReference: { type: String, index: true }, occurredAt: Date, idempotencyKey: String, meta: Object }, { timestamps: true }));
// One UPI payment attempt per booking payment window (10 min). Amount and
// recipient are snapshotted at creation so a later admin config change never
// reprices or redirects an in-flight payment. Lifecycle:
// awaiting_payment -> verification_pending (UTR claimed) -> verified|rejected
// awaiting_payment -> expired (window passed, slot released)
// late claim after expiry -> reconciliation_required -> verified|refunded|rejected
// Gateway/evidence snapshot attached by the YouPI adapter + webhook layer.
// Evidence only: gateway state never marks a booking paid by itself.
const gatewayEvidenceSchema = new mongoose_1.Schema({
    event: String, utr: String, verificationTag: String, verificationLevel: Number,
    settlementState: String, observedAt: Date,
}, { _id: false });
exports.PaymentAttempt = (0, mongoose_1.model)('PaymentAttempt', new mongoose_1.Schema({
    bookingId: { type: mongoose_1.Types.ObjectId, ref: 'Booking', required: true, index: true },
    customerId: { type: mongoose_1.Types.ObjectId, ref: 'User', required: true, index: true },
    amountPaise: { type: Number, required: true },
    recipientVpaSnapshot: String,
    recipientNameSnapshot: String,
    paymentMode: { type: String, enum: ['manual_qr', 'merchant_intent'], default: 'manual_qr' },
    transactionReference: { type: String, index: true, sparse: true },
    providerTransactionId: String,
    status: { type: String, enum: ['awaiting_payment', 'verification_pending', 'verified', 'rejected', 'expired', 'reconciliation_required', 'refunded'], default: 'awaiting_payment', index: true },
    expiresAt: { type: Date, index: true },
    claimedAt: Date,
    verifiedAt: Date,
    verifiedBy: String,
    rejectionReason: String,
    // ── provider adapter layer (manual_upi default; youpi when enabled) ──
    paymentProvider: { type: String, enum: ['manual_upi', 'youpi'], default: 'manual_upi' },
    merchantId: { type: String, index: true, sparse: true },
    gatewayPaymentId: { type: String, unique: true, sparse: true, index: true },
    gatewayOrderId: { type: String, unique: true, sparse: true, index: true },
    gatewayCheckoutUrl: String,
    currency: { type: String, default: 'INR' },
    paymentMethod: { type: String, enum: ['MANUAL_UPI', 'UPI', 'COD', 'CASH_COUNTER', 'CARD_COUNTER'], default: 'MANUAL_UPI' },
    gatewayStatus: String,
    gatewayUpdatedAt: Date,
    gatewayEvidence: { type: gatewayEvidenceSchema, default: undefined },
    verificationStatus: { type: String, enum: ['unverified', 'evidence_observed', 'verification_pending', 'verified', 'rejected'], default: 'unverified', index: true },
    reconciliationStatus: { type: String, enum: ['none', 'pending', 'required', 'reconciled'], default: 'none', index: true },
    failureReason: String,
    idempotencyKey: { type: String, unique: true, sparse: true, index: true },
}, { timestamps: true }));
exports.PaymentAttempt.schema.index({ bookingId: 1, createdAt: -1 });
// One verified UTR per receiving VPA: the same bank reference cannot verify
// two attempts paid to the same recipient. Partial so unverified claims and
// attempts without a UTR/recipient never collide.
exports.PaymentAttempt.schema.index({ recipientVpaSnapshot: 1, transactionReference: 1 }, { unique: true, name: 'verified_utr_per_recipient',
    partialFilterExpression: { status: 'verified',
        transactionReference: { $type: 'string' },
        recipientVpaSnapshot: { $type: 'string' } } });
// Inbound gateway webhook deliveries, persisted for dedupe/replay safety.
// payloadHash binds a deliveryId to one exact body: same id + different hash
// is rejected, same id + same hash after processing is a duplicate ack.
exports.WebhookEvent = (0, mongoose_1.model)('WebhookEvent', new mongoose_1.Schema({
    provider: { type: String, default: 'youpi', index: true },
    deliveryId: { type: String, required: true, unique: true, index: true },
    event: { type: String, required: true, index: true },
    payloadHash: { type: String, required: true },
    merchantId: String,
    gatewayPaymentId: { type: String, index: true, sparse: true },
    gatewayOrderId: { type: String, index: true, sparse: true },
    attemptId: { type: mongoose_1.Types.ObjectId, ref: 'PaymentAttempt', index: true, sparse: true },
    amountPaise: Number,
    currency: String,
    status: { type: String, enum: ['received', 'processed', 'rejected', 'ignored'], default: 'received', index: true },
    reason: String,
    processedAt: Date,
}, { timestamps: true }));
exports.AdminSession = (0, mongoose_1.model)('AdminSession', new mongoose_1.Schema({ tokenHash: { type: String, unique: true, index: true }, csrfHash: String, credentialVersion: Number, expiresAt: { type: Date, index: true }, idleExpiresAt: Date, lastActivityAt: Date }, { timestamps: true }));
exports.Coupon = (0, mongoose_1.model)('Coupon', new mongoose_1.Schema({ kind: { type: String, enum: ['coupon', 'offer'], default: 'coupon' }, code: { type: String, unique: true, uppercase: true }, type: { type: String, enum: ['percent', 'flat'] }, value: Number, minAmount: { type: Number, default: 0 }, maxDiscount: Number, startsAt: Date, endsAt: Date, totalLimit: Number, perUserLimit: { type: Number, default: 1 }, usedCount: { type: Number, default: 0 }, usedBy: [{ type: mongoose_1.Types.ObjectId, ref: 'User' }], active: { type: Boolean, default: true }, title: String, description: String }, { timestamps: true }));
exports.Notification = (0, mongoose_1.model)('Notification', new mongoose_1.Schema({ userId: { type: mongoose_1.Types.ObjectId, ref: 'User', required: true, index: true }, type: String, title: req, body: req, bookingId: { type: mongoose_1.Types.ObjectId, ref: 'Booking' }, read: { type: Boolean, default: false } }, { timestamps: true }));
exports.Otp = (0, mongoose_1.model)('Otp', new mongoose_1.Schema({ phone: { type: String, index: true }, email: { type: String, index: true }, codeHash: String, expiresAt: Date, purpose: String }, { timestamps: true }));
exports.GamingExperience = (0, mongoose_1.model)('GamingExperience', new mongoose_1.Schema({ name: req, slug: { type: String, required: true, unique: true, index: true }, description: String, imageUrl: String, pricePerHourPerPersonPaise: { type: Number, required: true }, compatibleStationIds: [{ type: mongoose_1.Types.ObjectId, ref: 'GamingStation' }], compatibleGameIds: [{ type: mongoose_1.Types.ObjectId, ref: 'Game' }], minPlayers: { type: Number, default: 1 }, maxPlayers: { type: Number, default: 4 }, status: { type: String, enum: ['active', 'coming_soon', 'maintenance', 'hidden', 'inactive'], default: 'active' }, isActive: { type: Boolean, default: true }, sortOrder: { type: Number, default: 0 }, consoleSlug: { type: String, enum: ['ps4', 'ps5', 'any'], default: 'any' }, custom: { type: Boolean, default: false } }, { timestamps: true }));
// Web Push (admin PWA notifications). VAPID keys are auto-generated once and
// persisted here (PushConfig singleton) so subscriptions survive restarts /
// redeploys; privateKey is select:false so it never leaks via a stray query.
exports.PushConfig = (0, mongoose_1.model)('PushConfig', new mongoose_1.Schema({ key: { type: String, unique: true, index: true, default: 'vapid' }, publicKey: req, privateKey: { type: String, required: true, select: false } }, { timestamps: true }));
exports.PushSubscription = (0, mongoose_1.model)('PushSubscription', new mongoose_1.Schema({ endpoint: { type: String, required: true, unique: true, index: true }, keys: { p256dh: req, auth: req }, deviceId: String, lastSeenAt: Date }, { timestamps: true }));
