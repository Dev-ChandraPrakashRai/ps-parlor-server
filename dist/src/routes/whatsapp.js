"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.whatsapp = void 0;
const express_1 = require("express");
const env_1 = require("../config/env");
// WhatsApp Cloud API (Meta) — free tier. Owner setup (one time, in Meta
// for Developers): create app -> add WhatsApp -> get a test/business number,
// set env WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_VERIFY_TOKEN on
// the server, and point the webhook to https://<site>/api/whatsapp/webhook
// with that same verify token, subscribed to `messages`.
// Behaviour: ANY incoming message from a customer gets one reply — an
// interactive CTA-URL message with the parlor logo as header image, body
// text, and a single button "Book Your Slot Now" that opens the user webapp.
exports.whatsapp = (0, express_1.Router)();
exports.whatsapp.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'], token = req.query['hub.verify_token'], challenge = req.query['hub.challenge'];
    if (mode === 'subscribe' && env_1.env.whatsappVerify && token === env_1.env.whatsappVerify)
        return res.status(200).send(String(challenge || ''));
    return res.status(403).json({ error: 'VERIFY_FAILED' });
});
async function sendBookNow(to) {
    const url = `https://graph.facebook.com/v21.0/${env_1.env.whatsappPhoneId}/messages`;
    const body = {
        messaging_product: 'whatsapp', to, type: 'interactive',
        interactive: {
            type: 'cta_url',
            header: { type: 'image', image: { link: env_1.env.whatsappLogoUrl || 'https://images.unsplash.com/photo-1606813907291-d86efa9b94db?w=800' } },
            body: { text: 'Welcome to GamerParlor! 🎮 Book your PS5 / PS4 slot online in under a minute — choose your game, pick an available system, and pay at the counter or by UPI.' },
            footer: { text: 'GamerParlor — PlayStation Gaming Parlor' },
            action: { name: 'cta_url', parameters: { display_text: 'Book Your Slot Now', url: env_1.env.siteUrl } }
        }
    };
    const r = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${env_1.env.whatsappToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok)
        console.error('WhatsApp send failed', r.status, await r.text().catch(() => ''));
}
exports.whatsapp.post('/webhook', async (req, res) => {
    // Always 200 quickly so Meta does not retry/disable the webhook.
    res.json({ received: true });
    try {
        if (!env_1.env.whatsappToken || !env_1.env.whatsappPhoneId) {
            console.log('WhatsApp webhook: message received but WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID not configured — reply not sent.');
            return;
        }
        const entries = req.body?.entry || [];
        for (const e of entries)
            for (const ch of (e.changes || [])) {
                const msgs = ch.value?.messages || [];
                for (const m of msgs) {
                    if (m.from)
                        await sendBookNow(String(m.from));
                }
            }
    }
    catch (err) {
        console.error('WhatsApp webhook error', err);
    }
});
