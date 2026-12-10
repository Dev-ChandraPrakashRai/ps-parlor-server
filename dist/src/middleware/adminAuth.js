"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sha = void 0;
exports.parseCookies = parseCookies;
exports.loginBlocked = loginBlocked;
exports.loginFailed = loginFailed;
exports.loginSucceeded = loginSucceeded;
exports.adminLogin = adminLogin;
exports.adminSessionInfo = adminSessionInfo;
exports.adminActivity = adminActivity;
exports.adminLogout = adminLogout;
exports.requireAdmin = requireAdmin;
const crypto_1 = __importDefault(require("crypto"));
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const models_1 = require("../models");
const admin_config_1 = require("../config/admin.config");
const sha = (s) => crypto_1.default.createHash('sha256').update(s).digest('hex');
exports.sha = sha;
const cookieName = 'admin_session';
function parseCookies(req) { const out = {}; String(req.headers.cookie || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0)
    out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }); return out; }
function setCookie(req, res, value, maxAgeSec) {
    const https = req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', `${cookieName}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${https ? '; Secure' : ''}`);
}
// 5 failed attempts / 15 min per IP+ID (in-memory; single local server).
const fails = new Map();
function loginBlocked(key) { const f = fails.get(key); return !!(f && f.count >= 5 && f.until > Date.now()); }
function loginFailed(key) { const now = Date.now(); const f = fails.get(key); if (!f || f.until < now)
    fails.set(key, { count: 1, until: now + 15 * 60000 });
else {
    f.count++;
} }
function loginSucceeded(key) { fails.delete(key); }
async function adminLogin(req, res) {
    const { adminId, password } = req.body || {};
    const key = `${req.ip || ''}:${String(adminId || '')}`;
    if (loginBlocked(key))
        return res.status(429).json({ data: null, error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many failed attempts. Try again after 15 minutes.' } });
    const okId = String(adminId || '') === admin_config_1.ADMIN_ID;
    const okPw = okId && await bcryptjs_1.default.compare(String(password || ''), admin_config_1.ADMIN_PASSWORD_HASH);
    if (!okPw) {
        loginFailed(key);
        return res.status(401).json({ data: null, error: { code: 'INVALID_CREDENTIALS', message: 'Wrong Admin ID or password' } });
    }
    loginSucceeded(key);
    const token = crypto_1.default.randomBytes(32).toString('hex');
    const csrf = crypto_1.default.randomBytes(32).toString('hex');
    const now = Date.now();
    const sess = await models_1.AdminSession.create({ tokenHash: (0, exports.sha)(token), csrfHash: (0, exports.sha)(csrf), credentialVersion: admin_config_1.ADMIN_CREDENTIAL_VERSION, expiresAt: new Date(now + admin_config_1.ADMIN_SESSION_ABSOLUTE_MS), idleExpiresAt: new Date(now + admin_config_1.ADMIN_SESSION_IDLE_MS), lastActivityAt: new Date(now) });
    setCookie(req, res, token, Math.floor(admin_config_1.ADMIN_SESSION_ABSOLUTE_MS / 1000));
    res.json({ data: { admin: { id: admin_config_1.ADMIN_ID, role: 'admin' }, expiresAt: sess.expiresAt, csrfToken: csrf } });
}
async function loadSession(req) {
    const token = parseCookies(req)[cookieName];
    if (!token)
        return null;
    const sess = await models_1.AdminSession.findOne({ tokenHash: (0, exports.sha)(token) });
    if (!sess)
        return null;
    const now = new Date();
    if (sess.credentialVersion !== admin_config_1.ADMIN_CREDENTIAL_VERSION || sess.expiresAt < now || sess.idleExpiresAt < now) {
        await sess.deleteOne();
        return null;
    }
    return sess;
}
async function adminSessionInfo(req, res) {
    const sess = await loadSession(req);
    if (!sess)
        return res.status(401).json({ data: null, error: { code: 'UNAUTHORIZED', message: 'Admin login required' } });
    // Rotate CSRF on session read so a page refresh can recover it (memory-only on client).
    const csrf = crypto_1.default.randomBytes(32).toString('hex');
    sess.csrfHash = (0, exports.sha)(csrf);
    await sess.save();
    res.json({ data: { admin: { id: admin_config_1.ADMIN_ID, role: 'admin' }, expiresAt: sess.expiresAt, csrfToken: csrf } });
}
async function adminActivity(req, res) {
    const sess = await loadSession(req);
    if (!sess)
        return res.status(401).json({ data: null, error: { code: 'UNAUTHORIZED', message: 'Admin login required' } });
    sess.lastActivityAt = new Date();
    sess.idleExpiresAt = new Date(Date.now() + admin_config_1.ADMIN_SESSION_IDLE_MS);
    await sess.save();
    res.json({ data: { ok: true, idleExpiresAt: sess.idleExpiresAt } });
}
async function adminLogout(req, res) {
    const token = parseCookies(req)[cookieName];
    if (token)
        await models_1.AdminSession.deleteOne({ tokenHash: (0, exports.sha)(token) });
    setCookie(req, res, '', 0);
    res.json({ data: { loggedOut: true } });
}
// Guard for every /api/admin route except /auth/*.
async function requireAdmin(req, res, next) {
    try {
        const sess = await loadSession(req);
        if (!sess)
            return res.status(401).json({ data: null, error: { code: 'UNAUTHORIZED', message: 'Admin login required' } });
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
            const csrf = String(req.headers['x-csrf-token'] || '');
            if (!csrf || (0, exports.sha)(csrf) !== sess.csrfHash)
                return res.status(403).json({ data: null, error: { code: 'CSRF_FAILED', message: 'CSRF token missing or invalid. Refresh the admin page.' } });
        }
        req.adminSession = sess;
        next();
    }
    catch (e) {
        next(e);
    }
}
