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
exports.youpiWebhook = void 0;
const express_1 = __importStar(require("express"));
const youpi_webhook_service_1 = require("../services/youpi-webhook.service");
// YouPI webhook endpoint. Mounted in app.ts BEFORE the JSON body parser with
// a raw body parser: signature verification must run over the exact bytes
// received, not a re-serialized JSON object.
exports.youpiWebhook = (0, express_1.Router)();
exports.youpiWebhook.post('/youpi', express_1.default.raw({ type: '*/*', limit: '256kb' }), async (req, res) => {
    try {
        const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
        const { statusCode, body } = await (0, youpi_webhook_service_1.processYouPiWebhook)(raw, req.headers);
        res.status(statusCode).json(body);
    }
    catch (e) {
        // Honest 500: the gateway retries; the persisted delivery row is left
        // unprocessed so the retry reprocesses instead of being deduped away.
        console.error('YouPI webhook failed', e?.message || e);
        res.status(500).json({ error: 'WEBHOOK_PROCESSING_FAILED' });
    }
});
