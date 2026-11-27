"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const http_1 = __importDefault(require("http"));
const socket_io_1 = require("socket.io");
const app_1 = require("./app");
const db_1 = require("./config/db");
const env_1 = require("./config/env");
const availability_service_1 = require("./services/availability.service");
const seedIfEmpty_1 = require("./seed/seedIfEmpty");
async function main() { await (0, db_1.connectDB)(); await (0, seedIfEmpty_1.seedIfEmpty)().catch(e => console.error('Seed failed', e)); const srv = http_1.default.createServer(app_1.app); const io = new socket_io_1.Server(srv, { cors: { origin: '*' } }); app_1.app.set('io', io); io.on('connection', s => { s.on('join:parlor', (id) => s.join(`parlor:${id}`)); }); setInterval(() => (0, availability_service_1.expireHolds)(io), 30000); srv.listen(env_1.env.port, () => console.log('Server on', env_1.env.port)); }
main().catch(e => { console.error(e); process.exit(1); });
