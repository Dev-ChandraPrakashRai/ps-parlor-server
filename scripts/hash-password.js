// Usage: node scripts/hash-password.js "YourNewPassword"
// Prints a bcrypt hash to paste into src/config/admin.config.ts
const bcrypt = require('bcryptjs');
const pw = process.argv[2];
if (!pw) { console.error('Usage: node scripts/hash-password.js "YourNewPassword"'); process.exit(1); }
console.log(bcrypt.hashSync(pw, 12));
