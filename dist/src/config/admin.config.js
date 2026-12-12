"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADMIN_SESSION_IDLE_MS = exports.ADMIN_SESSION_ABSOLUTE_MS = exports.ADMIN_CREDENTIAL_VERSION = exports.ADMIN_PASSWORD_HASH = exports.ADMIN_ID = void 0;
// ── FIXED ADMIN CREDENTIAL (owner rule) ─────────────────────────────────────
// One fixed Admin ID + Password for the admin app. No signup, no reset.
// To change it: edit ADMIN_ID / ADMIN_PASSWORD_HASH below and bump
// ADMIN_CREDENTIAL_VERSION by 1 (that logs out every existing admin session),
// then restart the server. Generate a new hash with:
//   node scripts/hash-password.js "YourNewPassword"
// Default login (change it in code when you want):
//   Admin ID: admin
//   Password: GamerParlor@123
exports.ADMIN_ID = 'admin';
exports.ADMIN_PASSWORD_HASH = 'pbkdf2$100000$8NeHuuGLY6qt9zFd7TS35w==$zGxlOMEEmSDOOk/GgMyyJMTn13FhvpOD3VbsfoY0lEQ=';
exports.ADMIN_CREDENTIAL_VERSION = 1;
exports.ADMIN_SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000; // 12 hours
exports.ADMIN_SESSION_IDLE_MS = 2 * 60 * 60 * 1000; // 2 hours idle
