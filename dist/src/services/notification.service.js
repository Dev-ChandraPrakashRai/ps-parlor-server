"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.notify = notify;
const models_1 = require("../models");
async function notify(userId, type, title, body, bookingId) {
    const n = await models_1.Notification.create({ userId, type, title, body, bookingId }); // Expo Push is sent when EXPO_ACCESS_TOKEN is configured; in-app record is always the source of truth.
    if (process.env.EXPO_ACCESS_TOKEN) {
        try {
            await fetch('https://exp.host/--/api/v2/push/send', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` }, body: JSON.stringify({ to: undefined, title, body, data: { bookingId } }) });
        }
        catch { }
    }
    return n;
}
