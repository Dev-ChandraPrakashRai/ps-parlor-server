"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.bookingCode = exports.qrToken = exports.verifyRefresh = exports.refreshToken = exports.accessToken = void 0;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const crypto_1 = __importDefault(require("crypto"));
const env_1 = require("../config/env");
const accessToken = (id, role) => jsonwebtoken_1.default.sign({ id, role }, env_1.env.jwt, { expiresIn: '15m' });
exports.accessToken = accessToken;
const refreshToken = (id) => jsonwebtoken_1.default.sign({ id }, env_1.env.refresh, { expiresIn: '30d' });
exports.refreshToken = refreshToken;
const verifyRefresh = (t) => jsonwebtoken_1.default.verify(t, env_1.env.refresh);
exports.verifyRefresh = verifyRefresh;
const qrToken = () => crypto_1.default.randomBytes(32).toString('hex');
exports.qrToken = qrToken;
const bookingCode = () => 'PSB' + Math.floor(100000 + Math.random() * 900000);
exports.bookingCode = bookingCode;
