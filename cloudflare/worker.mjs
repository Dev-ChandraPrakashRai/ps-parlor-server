// NOVYX on Cloudflare Workers: one Worker + Workers Assets + one Durable
// Object instance hosting the existing Express + Mongoose app (dist/).
//
// Why a Durable Object: plain Workers cannot reuse TCP connections across
// requests (~300ms Mongo reconnect each time); the single DO instance keeps
// the Mongoose connection warm and also makes the in-memory per-station
// booking lock actually correct (single instance, unlike Netlify containers).
//
// Static files (server/public: user app at /, admin at /admin/) are served by
// Workers Assets; only /api/* and /health run the Worker first (wrangler.toml
// run_worker_first). SPA fallback mirrors netlify.toml redirects.
import { Readable } from 'node:stream';

// fetch Request -> Express (req,res) bridge (proven in cf-proof).
function bridge(app, request, bodyText) {
  return new Promise((resolve, reject) => {
    const url = new URL(request.url);
    const req = Readable.from(bodyText ? [Buffer.from(bodyText)] : []);
    req.method = request.method;
    req.url = url.pathname + url.search;
    req.headers = Object.fromEntries(request.headers);
    req.socket = { remoteAddress: request.headers.get('cf-connecting-ip') || '127.0.0.1', encrypted: true };
    req.connection = req.socket;
    req.ip = req.socket.remoteAddress;
    req.protocol = 'https';
    req.hostname = url.hostname;
    const chunks = [];
    const headers = new Headers();
    const res = {
      statusCode: 200, headersSent: false,
      setHeader(k, v) {
        // Set-Cookie must append, never overwrite (admin session + csrf).
        if (String(k).toLowerCase() === 'set-cookie') {
          (Array.isArray(v) ? v : [v]).forEach((c) => headers.append('set-cookie', c));
        } else headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
      },
      getHeader(k) { return headers.get(k) ?? undefined; },
      removeHeader(k) { headers.delete(k); },
      writeHead(code, h) {
        this.statusCode = code;
        if (h) for (const k in h) this.setHeader(k, h[k]);
        this.headersSent = true;
        return this;
      },
      write(c) { chunks.push(Buffer.from(c)); return true; },
      end(c) {
        if (c) chunks.push(Buffer.from(c));
        this.headersSent = true;
        resolve(new Response(Buffer.concat(chunks), { status: this.statusCode, headers }));
      },
      on() {}, once() {}, emit() {}, addListener() {}, removeListener() {},
    };
    req.res = res; res.req = req;
    // Never hang the client forever: if Express doesn't finish in 25s,
    // answer 503 — idempotent booking retry recovers the real booking.
    setTimeout(() => {
      if (!res.headersSent) {
        res.headersSent = true;
        resolve(Response.json({ error: { code: 'TIMEOUT', message: 'Server response me time lag raha hai. My Bookings check karo.' } }, { status: 503, headers }));
      }
    }, 25000);
    try { app(req, res); } catch (e) { reject(e); }
  });
}

export class NovyxServer {
  constructor(state, env) {
    this.env = env;
    // src/config/env.ts reads process.env at import time, so copy bindings
    // first and import the app lazily (below) — works whether or not
    // nodejs_compat pre-populates process.env from bindings/secrets.
    for (const [k, v] of Object.entries(env)) {
      if (typeof v === 'string') process.env[k] = v;
    }
    this.ready = null;
    this.app = null;
    this.expireHolds = null;
  }

  ensureReady() {
    if (!this.ready) {
      this.ready = (async () => {
        const [{ app }, { connectDB }, { seedIfEmpty }, { expireHolds }] = await Promise.all([
          import('../dist/src/app.js'),
          import('../dist/src/config/db.js'),
          import('../dist/src/seed/seedIfEmpty.js'),
          import('../dist/src/services/availability.service.js'),
        ]);
        this.app = app;
        this.expireHolds = expireHolds;
        await connectDB();
        await seedIfEmpty().catch((e) => console.error('Seed failed', e));
      })().catch((e) => { this.ready = null; throw e; });
    }
    return this.ready;
  }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      await this.ensureReady();
    } catch (e) {
      console.error('DB init failed', e);
      return Response.json({ error: 'DB_UNAVAILABLE' }, { status: 503 });
    }
    if (url.pathname === '/__cron/expire-holds') {
      const count = await this.expireHolds();
      return Response.json({ ok: true, expired: count });
    }
    const body = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text();
    return bridge(this.app, request, body);
  }
}

function doStub(env) {
  // v31: 2026-12-19 Razorpay test checkout band + UPI QR/intent fix ke liye
  // fresh instance (purana DO purana code chalata rehta hai).
  return env.NOVYX_SERVER.get(env.NOVYX_SERVER.idFromName('novyx-v54'));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
      return doStub(env).fetch(request);
    }
    // /admin (no slash) must open the ADMIN app, not user SPA fallback.
    if (url.pathname === '/admin') {
      return Response.redirect(new URL('/admin/', url), 308);
    }
    // Workers Assets serves real files; anything else is an SPA route.
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) {
      // Hashed build assets never change -> cache forever. Fonts/game
      // covers/icons change rarely. HTML always revalidates so new
      // deploys show immediately.
      const h = new Headers(asset.headers);
      if (/\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(js|css)$/.test(url.pathname)) {
        h.set('Cache-Control', 'public, max-age=31536000, immutable');
      } else if (/\.(woff2|jpg|jpeg|png|svg|webp)$/.test(url.pathname)) {
        h.set('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
      } else if (url.pathname.endsWith('.html') || url.pathname.endsWith('/')) {
        h.set('Cache-Control', 'no-cache');
      }
      return new Response(asset.body, { status: asset.status, headers: h });
    }
    const fallback = url.pathname.startsWith('/admin/')
      ? '/admin/index.html'
      : '/index.html';
    return env.ASSETS.fetch(new Request(new URL(fallback, url), request));
  },

  // Cron Trigger (every minute): replaces the local server's 30s
  // setInterval hold-expiry. Availability queries already filter by
  // expiresAt, so 1-minute granularity is user-invisible.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      doStub(env)
        .fetch('https://internal/__cron/expire-holds')
        .then(async (r) => console.log('hold expiry cron:', await r.text()))
        .catch((e) => console.error('hold expiry cron failed', e)),
    );
  },
};
