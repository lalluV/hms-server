// Preloaded in every audit process. Blocks all non-loopback network traffic and
// replaces every secret with a dummy value, so no real provider or DB is reachable.
const net = require("net");
const dns = require("dns");
const LOOP = new Set(["127.0.0.1", "::1", "localhost"]);
const orig = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const a = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof a === "object" && a ? a.host || (a.path ? "localhost" : "localhost") : typeof args[1] === "string" ? args[1] : "localhost";
  if (!LOOP.has(String(host))) {
    (global.__blockedHosts ||= []).push(String(host));
    process.nextTick(() => this.destroy(Object.assign(new Error("AUDIT_GUARD blocked " + host), { code: "ECONNREFUSED" })));
    return this;
  }
  return orig.apply(this, args);
};
const MONGO = process.env.AUDIT_MONGO || "mongodb://127.0.0.1:27999";
const blank = ["OPENAI_API_KEY","GEMINI_API_KEY","DEEPSEEK_API_KEY","WHATSAPP_ACCESS_TOKEN","WHATSAPP_PHONE_NUMBER_ID",
  "CLOUDFLARE_ACCOUNT_ID","R2_ACCESS_KEY_ID","R2_SECRET_ACCESS_KEY","R2_BUCKET_NAME","R2_PUBLIC_URL","MEILISEARCH_HOST","MEILISEARCH_API_KEY","ADMIN_SECRET_KEY"];
for (const k of blank) if (!(process.env[k] || "").startsWith("audit-")) process.env[k] = "";
Object.assign(process.env, {
  NODE_ENV: "test", MONGO_URI: MONGO + "/audit_master", MONGO_URI_SHARED: MONGO + "/audit_master",
  MONGO_URI_TENANT_BASE: MONGO, JWT_SECRET: "audit-" + "j".repeat(48), PRESCRIPTION_LINK_SECRET: "audit-" + "p".repeat(48),
  RUN_BACKGROUND_JOBS: "false", RATE_LIMIT_PER_MIN: process.env.RATE_LIMIT_PER_MIN || "1000000", AI_RATE_LIMIT_PER_MIN: "100000",
  BCRYPT_ROUNDS: "4", HOST: "127.0.0.1",
});
