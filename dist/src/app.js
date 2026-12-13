"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.app = void 0;
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const helmet_1 = __importDefault(require("helmet"));
const express_rate_limit_1 = __importDefault(require("express-rate-limit"));
const api_1 = require("./routes/api");
const admin_1 = require("./routes/admin");
const whatsapp_1 = require("./routes/whatsapp");
const youpi_webhook_1 = require("./routes/youpi-webhook");
const gateway_webhook_1 = require("./routes/gateway-webhook");
const connect_1 = require("./routes/connect");
const auth_1 = require("./middleware/auth");
exports.app = (0, express_1.default)();
exports.app.use((0, helmet_1.default)());
exports.app.use((0, cors_1.default)({ origin: process.env.CORS_ORIGIN || '*' }));
// YouPI webhook BEFORE the JSON parser: it verifies an HMAC over the raw
// request bytes (route applies express.raw itself). 503 when disabled.
exports.app.use('/api/webhooks', youpi_webhook_1.youpiWebhook);
exports.app.use('/api/webhooks', gateway_webhook_1.gatewayWebhook);
// rawBody: exact bytes for Navi Connect device signature verification.
exports.app.use(express_1.default.json({ limit: '2mb', verify: (req, _res, buf) => { req.rawBody = Buffer.from(buf); } }));
exports.app.use('/api/auth', (0, express_rate_limit_1.default)({ windowMs: 900000, max: 60, validate: { ip: false } }));
exports.app.get('/health', (_r, res) => res.json({ ok: true, service: 'ps-parlor' }));
exports.app.use('/api/admin/connect', connect_1.connectAdmin);
exports.app.use('/api/connect', connect_1.connectDevice);
exports.app.use('/api/admin', admin_1.admin);
exports.app.use('/api/whatsapp', whatsapp_1.whatsapp);
exports.app.use('/api', api_1.api);
exports.app.use(auth_1.errorHandler);
