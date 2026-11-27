// Netlify serverless entry: wraps the compiled Express app from dist/.
// DB connects lazily on the first request of each cold start; launch data
// (incl. the demo user) seeds itself on an empty database.
const express = require('express');
const serverless = require('serverless-http');
const { connectDB } = require('../../dist/src/config/db');
const { seedIfEmpty } = require('../../dist/src/seed/seedIfEmpty');
const { app } = require('../../dist/src/app');

// Strip the Netlify function path prefix so Express sees /api/... and /health.
const wrap = express();
wrap.use((req, _res, next) => {
  // Netlify's redirect consumed the original /api prefix into :splat, so the
  // function path maps back to /api/... (with /health living at the app root).
  req.url = req.url.replace(/^\/.netlify\/functions\/api/, '/api');
  if (req.url === '/api/health') req.url = '/health';
  next();
});
wrap.use(app);

let ready = null;
const handler = serverless(wrap);
module.exports.handler = async (event, context) => {
  if (!ready) {
    ready = connectDB()
      .then(() => seedIfEmpty().catch((e) => console.error('Seed failed', e)))
      .catch((e) => { ready = null; throw e; });
  }
  await ready;
  return handler(event, context);
};
