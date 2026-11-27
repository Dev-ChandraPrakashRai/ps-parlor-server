// Vercel serverless entry: reuses the compiled Express app from dist/.
// DB connects lazily on the first request of each cold start; the launch
// data seeds itself on an empty database (same as the standalone server).
const { connectDB } = require('../dist/src/config/db');
const { seedIfEmpty } = require('../dist/src/seed/seedIfEmpty');
const { app } = require('../dist/src/app');

let ready = null;
module.exports = async (req, res) => {
  if (!ready) {
    ready = connectDB()
      .then(() => seedIfEmpty().catch((e) => console.error('Seed failed', e)))
      .catch((e) => { ready = null; throw e; });
  }
  await ready;
  return app(req, res);
};
