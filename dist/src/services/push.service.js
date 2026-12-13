"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getVapidKeys = getVapidKeys;
exports.getVapidPublicKey = getVapidPublicKey;
exports.sendAdminPush = sendAdminPush;
exports.notifyAdminPush = notifyAdminPush;
const models_1 = require("../models");
const env_1 = require("../config/env");
// Web Push (VAPID) for the admin PWA.
//
// - Keys: env VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY win when set; otherwise a
//   keypair is generated ONCE and persisted in MongoDB (PushConfig), so
//   existing browser subscriptions keep working across restarts/redeploys.
// - web-push is required lazily inside try/catch: the app must boot and
//   serve bookings even if the library misbehaves on a given runtime
//   (Cloudflare workerd nodejs_compat). Push failure never blocks a booking.
// - Payloads carry booking code/date/amount only — never phone or UTR.
let webpushCache = undefined;
function loadWebPush() {
    if (webpushCache !== undefined)
        return webpushCache;
    try {
        webpushCache = require('web-push');
    }
    catch (e) {
        console.error('web-push unavailable', e);
        webpushCache = null;
    }
    return webpushCache;
}
async function getVapidKeys() {
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY)
        return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
    const existing = await models_1.PushConfig.findOne({ key: 'vapid' }).select('+privateKey');
    if (existing?.publicKey && existing?.privateKey)
        return { publicKey: existing.publicKey, privateKey: existing.privateKey };
    const webpush = loadWebPush();
    if (!webpush)
        return null;
    const keys = webpush.generateVAPIDKeys();
    try {
        const doc = await models_1.PushConfig.create({ key: 'vapid', publicKey: keys.publicKey, privateKey: keys.privateKey });
        return { publicKey: doc.publicKey, privateKey: keys.privateKey };
    }
    catch (e) {
        // Lost a create race (unique key) — use the winner's keys.
        if (e?.code === 11000) {
            const winner = await models_1.PushConfig.findOne({ key: 'vapid' }).select('+privateKey');
            if (winner)
                return { publicKey: winner.publicKey, privateKey: winner.privateKey };
        }
        throw e;
    }
}
async function getVapidPublicKey() {
    const keys = await getVapidKeys().catch(() => null);
    return keys?.publicKey || null;
}
// Sends to every subscribed admin device. Never throws. Dead subscriptions
// (push service says 404/410 Gone) are pruned so the table stays clean.
async function sendAdminPush(push) {
    const out = { sent: 0, failed: 0, pruned: 0 };
    try {
        const webpush = loadWebPush();
        if (!webpush)
            return out;
        const subs = await models_1.PushSubscription.find({});
        if (!subs.length)
            return out;
        const keys = await getVapidKeys();
        if (!keys)
            return out;
        const subject = process.env.VAPID_SUBJECT || (env_1.env.siteUrl.startsWith('https://') ? env_1.env.siteUrl : 'mailto:admin@novyx.local');
        webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
        const payload = JSON.stringify({ title: push.title, body: push.body, url: push.url || '/admin/', tag: push.tag });
        const dead = [];
        await Promise.all(subs.map(async (s) => {
            try {
                await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } }, payload, { TTL: 3600, urgency: 'high' });
                out.sent++;
            }
            catch (e) {
                out.failed++;
                if (e?.statusCode === 404 || e?.statusCode === 410)
                    dead.push(s.endpoint);
                else
                    console.error('admin push failed', e?.statusCode || '', e?.message || e);
            }
        }));
        if (dead.length) {
            const r = await models_1.PushSubscription.deleteMany({ endpoint: { $in: dead } });
            out.pruned = r.deletedCount || 0;
        }
    }
    catch (e) {
        console.error('sendAdminPush failed', e);
    }
    return out;
}
// Fire-and-forget wrapper for request handlers: booking/payment flows must
// never wait on (or fail because of) a push notification.
function notifyAdminPush(push) {
    void sendAdminPush(push).catch(() => { });
}
