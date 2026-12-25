require("dotenv").config();

// MUST load before any model is required: installs the shared-DB tenant
// isolation plugin (Mongoose only applies global plugins to later schemas).
require("./utils/tenantContext");

const crypto = require("crypto");
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");

const {
  validateConfig,
  parseOriginList,
  originMatcher,
  isProduction,
} = require("./utils/config");

validateConfig();

const {
  initializeMeilisearch,
  indexAllMasterData,
  getAllIndexStats,
  syncAllHospitalDiagnostics,
} = require("./utils/meilisearch");
const { initializeMasterDatabase, closeAllDatabases } = require("./utils/tenantDb");
const securityHeaders = require("./middleware/securityHeaders");
const { sanitizeRequest } = require("./middleware/sanitize");
const { createRateLimiter } = require("./middleware/rateLimiter");
const { startDigestScheduler } = require("./services/digestScheduler");

const app = express();

app.disable("x-powered-by");

// Only trust X-Forwarded-* from the proxies we actually sit behind.
// Default trusts loopback/private-network proxies (e.g. Nginx on the same host).
// Set TRUST_PROXY to a hop count (e.g. "2" for Cloudflare -> Nginx -> Node) or
// a comma-separated list of CIDRs to match your deployment.
const trustProxyRaw = process.env.TRUST_PROXY || "loopback, linklocal, uniquelocal";
app.set(
  "trust proxy",
  /^\d+$/.test(trustProxyRaw) ? Number(trustProxyRaw) : trustProxyRaw,
);

// ---------------------------------------------------------------------------
// CORS (first, so rate-limit and error responses still carry the headers)
// ---------------------------------------------------------------------------
const configuredOrigins = parseOriginList(process.env.CORS_ORIGIN).map(originMatcher);
const builtInOrigins = [
  originMatcher("https://docmynd.com"),
  originMatcher("https://www.docmynd.com"),
  originMatcher("https://*.docmynd.com"),
];
const devOrigin = /^http:\/\/([a-z0-9_-]+\.)?(localhost|127\.0\.0\.1)(:\d+)?$/i;

function isAllowedOrigin(origin) {
  if (builtInOrigins.some((m) => m(origin))) return true;
  if (configuredOrigins.some((m) => m(origin))) return true;
  if (!isProduction && devOrigin.test(origin)) return true;
  return false;
}

app.use(
  cors({
    origin(origin, callback) {
      // Requests without Origin (server-to-server, mobile apps, curl) are not
      // subject to CORS; authentication still applies to them.
      if (!origin) return callback(null, true);
      return callback(null, isAllowedOrigin(origin));
    },
    credentials: true,
    maxAge: 600,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  }),
);

app.use(securityHeaders);

// Request id for log correlation
app.use((req, res, next) => {
  const incoming = req.get("x-request-id");
  req.id = incoming && /^[\w-]{1,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader("X-Request-Id", req.id);
  next();
});

// In production, never send internal error text / stack traces to clients.
// Many handlers reply `{ message, error: err.message }` on 5xx; strip the
// internal fields here so DB hosts, query shapes and file paths don't leak.
if (isProduction) {
  app.use((req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = (body) => {
      if (
        res.statusCode >= 500 &&
        body &&
        typeof body === "object" &&
        !Array.isArray(body)
      ) {
        const { details, stack, ...rest } = body;
        if (rest.message !== undefined && rest.error !== undefined) {
          delete rest.error;
        }
        rest.requestId = req.id;
        return originalJson(rest);
      }
      return originalJson(body);
    };
    next();
  });
}

// ---------------------------------------------------------------------------
// Health checks (before rate limiting so load balancers are never throttled)
// ---------------------------------------------------------------------------
let shuttingDown = false;
app.get("/healthz", (req, res) => {
  res.status(shuttingDown ? 503 : 200).json({ status: shuttingDown ? "shutting_down" : "ok" });
});
app.get("/readyz", (req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  const ready = dbReady && !shuttingDown;
  res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "not_ready", db: dbReady });
});

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------
const generalLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: Number(process.env.RATE_LIMIT_PER_MIN || 600),
  message: { message: "Too many requests to API. Please slow down." },
});
app.use("/api/", generalLimiter);

// AI endpoints call paid LLM APIs: limit per session token (falls back to IP).
const tokenKey = (req) => {
  const token = req.get("x-auth-token") || req.get("authorization");
  return token
    ? `t:${crypto.createHash("sha256").update(token).digest("hex").slice(0, 32)}`
    : `ip:${req.ip}`;
};
const aiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: Number(process.env.AI_RATE_LIMIT_PER_MIN || 30),
  keyGenerator: tokenKey,
  message: { message: "Too many AI requests. Please wait a minute and try again." },
});
app.use(
  [
    "/api/opd-ai",
    "/api/ipd-ai",
    "/api/era-ai",
    "/api/discharge-ai",
    "/api/gemini-live",
    "/api/docmynd-agent",
    "/api/doctor-memory",
    "/api/discharge-summary/course-chat",
    "/api/pharmacy/ai-invoice-scan",
    "/api/pharmacy/process-invoice",
    "/api/upload/scan-lab-report",
    "/api/upload/extract-impression",
    "/api/upload/extract-impression-from-file",
    "/api/upload/extract-outside-reports-from-file",
    "/api/extract-impression",
    "/api/extract-impression-from-file",
    "/api/extract-outside-reports-from-file",
  ],
  aiLimiter,
);

// Public, unauthenticated endpoints that expose patient documents by token:
// throttle to blunt token guessing / scraping.
const publicLinkLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: Number(process.env.PUBLIC_LINK_RATE_LIMIT_PER_MIN || 60),
  message: { message: "Too many requests. Please try again shortly." },
});
app.use(
  [
    "/api/prescriptions/public",
    "/api/diagnostics-receipts/public",
    "/api/discharge-draft/public",
    "/api/patients/public",
  ],
  publicLinkLimiter,
);

// ---------------------------------------------------------------------------
// Body parsing + input sanitisation
// ---------------------------------------------------------------------------
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || "10mb" }));
app.use(express.urlencoded({ limit: process.env.FORM_BODY_LIMIT || "1mb", extended: true }));
app.use(sanitizeRequest);

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
app.use("/api/pharmacy", require("./routes/pharmacy"));
app.use("/api/auth", require("./routes/auth"));
app.use("/api/admin/auth", require("./routes/adminAuth"));
app.use("/api/patients", require("./routes/patients"));
app.use("/api/prescriptions", require("./routes/prescriptions"));
app.use("/api/ip-admissions", require("./routes/ipAdmissions"));
app.use("/api/appointments", require("./routes/appointments"));
app.use("/api/staff", require("./routes/staff"));
app.use("/api/branches", require("./routes/branches"));
app.use("/api/diagnostics", require("./routes/diagnostics"));
app.use("/api/expenses", require("./routes/expenses"));
app.use("/api/accounts", require("./routes/accounts"));
app.use("/api/adjustments", require("./routes/adjustments"));
app.use("/api/leaves", require("./routes/leaves"));
app.use("/api/holidays", require("./routes/holidays"));
app.use("/api/wards", require("./routes/wards"));
app.use("/api/departments", require("./routes/departments"));
app.use("/api/shifts", require("./routes/shifts"));
app.use("/api/nurse-desc", require("./routes/nurseDesc"));
app.use("/api/consultations", require("./routes/consultations"));
app.use("/api/actions", require("./routes/actions"));
app.use("/api/advance-receipts", require("./routes/advanceReceipts"));
app.use("/api/parameters", require("./routes/parameterRoutes"));
app.use("/api/vendors", require("./routes/vendorRoutes"));
app.use("/api/insurance-cases", require("./routes/insuranceCases"));
app.use("/api/insurance-companies", require("./routes/insuranceRoutes"));
app.use("/api/insurance-tariffs", require("./routes/insuranceTariffs"));
app.use("/api/insurance-exclusions", require("./routes/insuranceExclusions"));
app.use("/api/insurance-settings", require("./routes/insuranceSettings"));
app.use("/api/lab-inventory", require("./routes/labInventoryRoutes"));
app.use("/api/indent-store", require("./routes/indentStoreRoutes"));
app.use("/api/pharmacy-receipts", require("./routes/pharmacyReceipts"));
app.use("/api/diagnostics-receipts", require("./routes/diagnosticsReceipts"));
app.use("/api/discharge-summary", require("./routes/dischargeSummary"));
app.use("/api/discharge-draft", require("./routes/dischargeDraft"));
app.use("/api/approvals", require("./routes/approvals"));
app.use("/api/opd-ai", require("./routes/opdAi"));
app.use("/api/ipd-ai", require("./routes/ipdAi"));
app.use("/api/era-ai", require("./routes/ipdAi"));
app.use("/api/discharge-ai", require("./routes/dischargeAi"));
app.use("/api/gemini-live", require("./routes/geminiLive"));
app.use("/api/docmynd-agent", require("./routes/docmyndAgent"));
app.use("/api/consents", require("./routes/consentRoutes"));
app.use("/api/consent-templates", require("./routes/consentTemplateRoutes"));
app.use(
  "/api/clinical-order-packages",
  require("./routes/clinicalOrderPackageRoutes"),
);
app.use("/api/doctor-memory", require("./routes/doctorMemory"));
app.use("/api/stamps", require("./routes/stamps"));
app.use("/api/upload", require("./routes/upload"));
app.use("/api/diagnostics-users", require("./routes/diagnosticsUsers"));
app.use("/api/dashboard", require("./routes/dashboard"));
app.use("/api/certificates", require("./routes/certificates"));
app.use("/api/activity-logs", require("./routes/activityLogs"));
app.use("/api/commissions", require("./routes/commissions"));
app.use("/api/hospitals", require("./routes/hospitals"));
app.use("/api/leads", require("./routes/leads"));
app.use("/api/master-medicines", require("./routes/masterMedicines"));
app.use("/api/master-parameters", require("./routes/masterParameters"));
app.use("/api/master-diagnostics", require("./routes/masterDiagnostics"));
app.use("/api/master-lab-items", require("./routes/masterLabItems"));
// Legacy root-level upload paths (e.g. /api/upload-report). Mounted LAST:
// the upload router applies auth to everything it sees, so mounting it at
// "/api" earlier put an extra auth + DB lookup in front of every later route.
app.use("/api", require("./routes/upload"));

// Unknown API routes
app.use("/api", (req, res) => {
  res.status(404).json({ message: "Not found" });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------
const { dbErrorHandler } = require("./middleware/dbErrorHandler");

// Client errors from body parsing / uploads → 4xx without leaking internals
app.use((err, req, res, next) => {
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ message: "Request body too large" });
  }
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Malformed JSON body" });
  }
  if (err && err.name === "MulterError") {
    return res.status(400).json({ message: `Upload error: ${err.code}` });
  }
  return next(err);
});

app.use(dbErrorHandler);

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(`[${req.id}]`, err && err.stack ? err.stack : err);
  if (res.headersSent) return;
  res.status(500).json({ message: "Something went wrong!", requestId: req.id });
});

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

// Only one instance should run background jobs (WhatsApp digest, search
// indexing). Under PM2 cluster mode that is instance 0; elsewhere set
// RUN_BACKGROUND_JOBS=false on all but one replica.
const runBackgroundJobs =
  process.env.RUN_BACKGROUND_JOBS !== "false" &&
  (process.env.NODE_APP_INSTANCE === undefined || process.env.NODE_APP_INSTANCE === "0");

async function initSearchIndex() {
  try {
    const success = await initializeMeilisearch();
    if (!success) {
      console.log(
        "⚠️  Meilisearch initialization failed - master data search will use MongoDB fallback",
      );
      return;
    }
    console.log("✅ Meilisearch initialized successfully for master data");

    const indexStats = await getAllIndexStats();
    if (indexStats) {
      const totalIndexed =
        indexStats.master_medicines.documents +
        indexStats.master_diagnostics.documents +
        indexStats.master_parameters.documents +
        indexStats.master_lab_items.documents;

      if (totalIndexed === 0) {
        console.log("📝 No master data indexed, starting automatic indexing...");
        const result = await indexAllMasterData();
        if (result.success) {
          console.log(
            `✅ Automatic master data indexing completed: ${result.totalIndexed} documents indexed`,
          );
        } else {
          console.log("❌ Automatic master data indexing failed:", result.error);
        }
      } else {
        console.log(`✅ Meilisearch master data: ${totalIndexed} documents indexed`);
      }
    }

    const result = await syncAllHospitalDiagnostics();
    console.log(
      `✅ Hospital diagnostics search index: ${result.indexed} tests across ${result.hospitals} hospitals (${result.removed} stale removed)`,
    );
  } catch (error) {
    console.error("❌ Meilisearch initialization error:", error.message);
    console.log("⚠️  Master data search will use MongoDB fallback");
  }
}

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || "0.0.0.0";
let server;

async function start() {
  try {
    await initializeMasterDatabase();
  } catch (err) {
    console.error("❌ Master MongoDB connection error:", err.message);
    // Mongoose keeps retrying in the background; /readyz reports not ready
    // until it connects, so the process is not killed by a transient outage.
  }

  server = app.listen(PORT, HOST, () => {
    console.log(`🚀 Server running on port ${PORT} (${isProduction ? "production" : "development"})`);
    if (runBackgroundJobs) {
      startDigestScheduler();
      setTimeout(initSearchIndex, 2000).unref();
    } else {
      console.log("ℹ️  Background jobs disabled on this instance");
    }
  });

  // Keep-alive must outlive the load balancer's idle timeout (commonly 60s)
  server.keepAliveTimeout = Number(process.env.KEEP_ALIVE_TIMEOUT_MS || 65_000);
  server.headersTimeout = server.keepAliveTimeout + 5_000;
  // Long enough for AI streaming / large uploads, short enough to drop slowloris.
  server.requestTimeout = Number(process.env.REQUEST_TIMEOUT_MS || 300_000);
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`🛑 Received ${signal}, shutting down gracefully...`);

  const forceExit = setTimeout(() => {
    console.error("⏱️  Forced exit after shutdown timeout");
    process.exit(1);
  }, Number(process.env.SHUTDOWN_TIMEOUT_MS || 25_000));
  forceExit.unref();

  try {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      console.log("✅ HTTP server closed");
    }
    await closeAllDatabases();
  } catch (err) {
    console.error("Error during shutdown:", err);
  } finally {
    process.exit(0);
  }
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err);
  shutdown("uncaughtException");
});

if (require.main === module) {
  start();
}

module.exports = app;
