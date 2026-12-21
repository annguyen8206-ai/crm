// First: pins the business time zone (Asia/Ho_Chi_Minh) before anything reads the clock.
import "./server/dates";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import path from "path";
import dotenv from "dotenv";
import { dbStore } from "./server/store";
import { checkDatabase, flushStore, initializeDatabase, persistStore } from "./server/database";
import { authConfigured, authStatus, authTableReady, initializeAuth, requireAuth } from "./server/auth";
import { emitChange } from "./server/events";
import { logIntegrationsStatus } from "./server/integrations";
import { initSettings } from "./server/settings";
import { ensureAuditSchema, recordAudit } from "./server/audit";
import { requestLogger, errorHandler, installProcessLogging } from "./server/logger";
import { registerPublicRoutes } from "./server/routes/public";
import { registerSystemRoutes } from "./server/routes/system";
import { registerInboxRoutes } from "./server/routes/inbox";
import { registerCollectionRoutes } from "./server/routes/collections";
import { registerCareRoutes } from "./server/routes/care";
import { registerSalesRoutes } from "./server/routes/sales";
import { registerNotificationRoutes } from "./server/routes/notifications";
import { registerReportRoutes, startDailyReportScheduler } from "./server/daily-report";
import { registerBulkMessagingRoutes } from "./server/routes/messaging-bulk";
import { registerFileRoutes } from "./server/routes/files";
import { registerCommerceRoutes } from "./server/routes/commerce";
import { registerPromotionRoutes } from "./server/routes/promotions";
import { registerExportRoutes } from "./server/routes/export";
import { registerInventoryRoutes } from "./server/routes/inventory";
import { registerOrderExtraRoutes } from "./server/routes/order-extras";

dotenv.config();

/**
 * Builds the Express application (all middleware + routes) WITHOUT binding a
 * port, initialising the database, or printing startup diagnostics — those live
 * in `startServer()`. Tests import this directly with `{ serveClient: false }`
 * so no Vite dev server / static handler is attached.
 *
 * Route handlers live in `server/routes/*` and are wired up here in order:
 * public (pre-auth) → `requireAuth` → audit → authenticated groups → client.
 */
export async function createApp(opts: { serveClient?: boolean } = {}): Promise<express.Express> {
  const serveClient = opts.serveClient !== false;
  const app = express();

  // Running behind nginx/one reverse proxy: use X-Forwarded-For so req.ip is the
  // real client (rate limiting + audit logs) instead of 127.0.0.1.
  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 1));

  // CSP: allows what the app actually uses (Google Fonts, VietQR/QR images,
  // same-origin API + SSE, Vite HMR ws in dev) and blocks the rest.
  const devCsp = process.env.NODE_ENV !== 'production';
  const servedOverHttps = /^https:\/\//i.test(process.env.APP_URL || '');
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", ...(devCsp ? ["'unsafe-eval'"] : [])],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        frameAncestors: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        // Only when the public URL is HTTPS: on plain http://IP it would make the
        // browser request every asset over https and the page loads blank.
        upgradeInsecureRequests: !devCsp && servedOverHttps ? [] : null,
      },
    },
    // HSTS likewise only makes sense behind TLS.
    strictTransportSecurity: servedOverHttps ? { maxAge: 15552000, includeSubDomains: false } : false,
    crossOriginEmbedderPolicy: false,
  }));
  app.use(rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 1200,
    standardHeaders: true,
    legacyHeaders: false,
    // The realtime stream is one long-lived connection that reconnects on drop —
    // don't let it burn the per-IP budget for the rest of the app.
    skip: (req) => req.path === '/api/stream',
  }));
  // Keep the raw body around so webhook HMAC signatures can be verified.
  app.use(express.json({ limit: '2mb', verify: (req: any, _res, buf) => { req.rawBody = buf; } }));

  // Structured access log (non-GET / errors / slow requests only).
  app.use(requestLogger);

  // API responses are per-user and change constantly: never let the browser (or a
  // proxy) cache them. Without this, Express ETags turn repeat GETs into 304s.
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.set('etag', false);

  // Persist every successful write request after handlers complete, and notify
  // connected CRM clients so their views refresh in real time.
  app.use((req, res, next) => {
    if (!req.path.startsWith('/api') || req.method === 'GET') return next();
    res.on('finish', () => {
      if (res.statusCode < 400) {
        void persistStore();
        emitChange({ type: 'store', path: req.path, method: req.method });
      }
    });
    next();
  });

  // Lightweight in-memory request log (headers only — spoofable, kept for the
  // legacy /api/system/audit-logs memory fallback).
  app.use((req, _res, next) => {
    if (req.path.startsWith("/api") && req.method !== "GET") {
      const userHeader = req.headers["x-user-id"] as string || "system";
      const userNameHeader = decodeURIComponent(req.headers["x-user-name"] as string || "Nhân viên");
      const roleHeader = decodeURIComponent(req.headers["x-user-role"] as string || "Staff");
      const safeBody = { ...req.body };
      for (const key of ['password', 'password_hash', 'token', 'accessToken', 'secret', 'apiKey']) delete safeBody[key];
      dbStore.addAuditLog(userHeader, userNameHeader, roleHeader, `${req.method} ${req.path}`, "API Gateway", `Payload: ${JSON.stringify(safeBody).slice(0, 100)}...`);
    }
    next();
  });

  // ---- Public routes (no staff bearer token) ----
  registerPublicRoutes(app);

  // ---- Everything below requires a valid staff session ----
  app.use('/api', requireAuth);

  // Persist every authenticated write to the append-only audit_log table, keyed
  // by the VERIFIED session user (not spoofable headers).
  app.use((req, _res, next) => {
    if (req.path.startsWith('/api') && req.method !== 'GET' && req.authUser) {
      const safeBody = { ...(req.body || {}) };
      for (const k of ['password', 'password_hash', 'token', 'accessToken', 'secret', 'apiKey', 'value', 'values']) delete safeBody[k];
      recordAudit({
        userId: req.authUser.id, userName: req.authUser.name, role: req.authUser.role,
        action: `${req.method} ${req.path}`, module: 'API',
        details: JSON.stringify(safeBody).slice(0, 300),
        ip: req.ip,
      });
    }
    next();
  });

  registerSystemRoutes(app);
  registerInboxRoutes(app);
  registerCollectionRoutes(app);
  registerCommerceRoutes(app);
  registerOrderExtraRoutes(app);
  registerPromotionRoutes(app);
  registerInventoryRoutes(app);
  registerExportRoutes(app);
  registerCareRoutes(app);
  registerSalesRoutes(app);
  registerNotificationRoutes(app);
  registerReportRoutes(app);
  registerBulkMessagingRoutes(app);
  registerFileRoutes(app);

  startDailyReportScheduler();

  // Unknown /api/* path → JSON 404 (not the SPA HTML fallback below).
  app.use('/api', (req, res) => {
    res.status(404).json({ error: `Không tìm thấy endpoint: ${req.method} ${req.originalUrl}` });
  });

  // ---- Vite dev middleware / static client ----
  if (serveClient && process.env.NODE_ENV !== "production") {
    // Imported lazily so production never loads Vite (memory + startup time).
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else if (serveClient) {
    const distPath = path.join(process.cwd(), "dist");
    // Hashed build assets never change → cache for a year. Everything else
    // (index.html, logo) is revalidated so a deploy shows up immediately.
    app.use("/assets", express.static(path.join(distPath, "assets"), { immutable: true, maxAge: "365d", index: false }));
    app.use(express.static(distPath, { index: false, maxAge: 0, setHeaders: res => res.setHeader("Cache-Control", "no-cache") }));
    app.get("*", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // Terminal error handler — must be last.
  app.use(errorHandler);

  return app;
}

/** Sample / weak values that must never reach production. Exported for tests. */
export function productionConfigProblems(env: NodeJS.ProcessEnv): string[] {
  const out: string[] = [];
  const jwt = env.JWT_SECRET || '';
  if (jwt.length < 32 || /generate-a-long|change-this/i.test(jwt)) {
    out.push('JWT_SECRET must be a random string of at least 32 characters (openssl rand -hex 32).');
  }
  const pw = env.AUTH_BOOTSTRAP_PASSWORD || '';
  if (pw === 'change-this-immediately' || pw.length < 10) {
    out.push('AUTH_BOOTSTRAP_PASSWORD is the sample value or shorter than 10 characters.');
  }
  if (/CHANGE_ME/.test(env.DATABASE_URL || '')) out.push('DATABASE_URL still contains the CHANGE_ME placeholder password.');
  return out;
}

async function startServer() {
  installProcessLogging();
  const PORT = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';
  const authState = authStatus();
  console.log('=======================================================');
  console.log('Pure CRM startup diagnostics');
  console.log(`  APP_URL               : ${process.env.APP_URL || '(unset)'}`);
  console.log(`  NODE_ENV              : ${process.env.NODE_ENV || 'development'}`);
  console.log(`  DATABASE_URL          : ${process.env.DATABASE_URL ? 'set' : 'MISSING'}`);
  console.log(`  DATABASE_SSL          : ${process.env.DATABASE_SSL || '(unset → no SSL)'}`);
  console.log(`  JWT_SECRET            : ${process.env.JWT_SECRET ? 'set' : 'MISSING'}`);
  console.log(`  AUTH_BOOTSTRAP_EMAIL  : ${process.env.AUTH_BOOTSTRAP_EMAIL ? 'set' : 'MISSING'}`);
  console.log(`  AUTH_BOOTSTRAP_PASSWORD: ${process.env.AUTH_BOOTSTRAP_PASSWORD ? 'set' : 'MISSING'}`);
  if (authState.missing.length) {
    console.log(`  ⚠ Missing for full auth : ${authState.missing.join(', ')}`);
  }
  console.log('=======================================================');

  if (isProd && authState.missing.length) {
    throw new Error(
      `Production requires these environment variables but they are missing: ${authState.missing.join(', ')}. ` +
      `Set them (e.g. in the VPS .env / systemd unit) and restart.`
    );
  }
  if (isProd) {
    const weak = productionConfigProblems(process.env);
    if (weak.length) throw new Error(`Refusing to start in production:\n  - ${weak.join('\n  - ')}`);
    if (process.env.SEED_DEMO_DATA === 'true') {
      console.warn('[startup] ⚠ SEED_DEMO_DATA=true in production — the store is loaded with DEMO data on every boot until real data is saved.');
    }
  }

  try {
    await initializeDatabase();
  } catch (error: any) {
    console.error('[startup] Database initialization failed:', error.message);
    console.error('[startup] Common causes: wrong DATABASE_URL credentials/host, or the database requires TLS — set DATABASE_SSL="true".');
    throw error;
  }
  try {
    await initializeAuth();
  } catch (error: any) {
    console.error('[startup] initializeAuth failed — auth_users / bootstrap admin NOT ready:', error.message);
    console.error('[startup] Fix the DB error above, or run `npm run init:auth` against the same DATABASE_URL, then restart.');
    throw error;
  }

  try {
    await initSettings();
  } catch (error: any) {
    console.error('[startup] initSettings failed (app_settings table) — using .env only:', error.message);
  }
  try {
    await ensureAuditSchema();
  } catch (error: any) {
    console.error('[startup] ensureAuditSchema failed — audit_log not persisted:', error.message);
  }

  const dbState = await checkDatabase();
  const tableReady = await authTableReady();
  console.log(`[startup] Database: configured=${dbState.configured} connected=${dbState.connected}${dbState.error ? ` error="${dbState.error}"` : ''}`);
  console.log(`[startup] Authentication: ${authConfigured ? 'ENABLED' : 'DISABLED (login will 503)'} | auth_users table: ${tableReady ? 'present' : 'MISSING'}`);
  console.log('=======================================================');
  logIntegrationsStatus();
  console.log('=======================================================');

  const app = await createApp();
  // Behind nginx set HOST=127.0.0.1 so the app port isn't reachable from outside.
  const HOST = process.env.HOST || "0.0.0.0";
  const server = app.listen(PORT, HOST, () => {
    console.log(`=======================================================`);
    console.log(`VitCRM server running on port ${PORT}`);
    console.log(`Health check: http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}/api/health`);
    console.log(`=======================================================`);
  });

  // Graceful shutdown: on PM2 reload / deploy, stop accepting connections and
  // make sure the last store write reaches Postgres before exiting.
  let shuttingDown = false;
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`[shutdown] ${sig} received — draining...`);
      // Hard-exit backstop if connections don't drain (keep-alive, slow client).
      const kill = setTimeout(() => { console.warn('[shutdown] forced exit'); process.exit(0); }, 8000);
      server.close(async () => {
        try { await flushStore(); } catch { /* logged in database.ts */ }
        clearTimeout(kill);
        process.exit(0);
      });
    });
  }
}

// Don't auto-boot when imported by the test runner (Vitest sets VITEST=true).
if (!process.env.VITEST) {
  startServer().catch(error => {
    console.error('VitCRM startup failed:', error);
    process.exit(1);
  });
}
