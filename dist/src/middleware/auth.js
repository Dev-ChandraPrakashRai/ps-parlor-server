"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.requireRole = void 0;
exports.requireAuth = requireAuth;
exports.errorHandler = errorHandler;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const env_1 = require("../config/env");
function requireAuth(req, res, next) { const h = req.headers.authorization; if (!h?.startsWith('Bearer '))
    return res.status(401).json({ error: 'SESSION_EXPIRED', message: 'Login required' }); try {
    req.user = jsonwebtoken_1.default.verify(h.slice(7), env_1.env.jwt);
    next();
}
catch {
    return res.status(401).json({ error: 'SESSION_EXPIRED', message: 'Session expired' });
} }
const requireRole = (r) => (req, res, next) => req.user?.role === r ? next() : res.status(403).json({ error: 'FORBIDDEN' });
exports.requireRole = requireRole;
function errorHandler(e, _req, res, _n) { console.error(e); res.status(e.status || 500).json({ error: e.code || 'SERVER_ERROR', message: e.message || 'Something went wrong' }); }
