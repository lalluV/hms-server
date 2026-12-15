/**
 * Startup configuration validation. Fails fast in production when a required
 * secret is missing or obviously weak, instead of booting an insecure server.
 */

const isProduction = process.env.NODE_ENV === "production";

const REQUIRED = ["JWT_SECRET", "PRESCRIPTION_LINK_SECRET"];
const MIN_SECRET_LENGTH = 32;
const WEAK_VALUES = new Set(["secret", "changeme", "password", "your_jwt_secret", "jwtsecret"]);

function validateConfig() {
  const errors = [];
  const warnings = [];

  for (const key of REQUIRED) {
    const value = process.env[key];
    if (!value) {
      errors.push(`${key} is not set`);
    } else if (value.length < MIN_SECRET_LENGTH || WEAK_VALUES.has(value.toLowerCase())) {
      (isProduction ? errors : warnings).push(
        `${key} must be a random string of at least ${MIN_SECRET_LENGTH} characters`,
      );
    }
  }

  if (!process.env.MONGO_URI_SHARED && !process.env.MONGO_URI) {
    errors.push("MONGO_URI_SHARED (or MONGO_URI) is not set");
  }

  if (process.env.ADMIN_SECRET_KEY && process.env.ADMIN_SECRET_KEY.length < MIN_SECRET_LENGTH) {
    warnings.push(`ADMIN_SECRET_KEY should be at least ${MIN_SECRET_LENGTH} characters`);
  }

  for (const w of warnings) console.warn(`⚠️  Config: ${w}`);
  if (errors.length) {
    const message = `Invalid configuration:\n - ${errors.join("\n - ")}`;
    if (isProduction) {
      throw new Error(message);
    }
    console.warn(`⚠️  ${message}`);
  }
}

/**
 * Parse CORS_ORIGIN (comma-separated). Entries may use a leading wildcard
 * subdomain, e.g. "https://*.docmynd.com".
 */
function parseOriginList(raw) {
  return String(raw || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

function originMatcher(entry) {
  if (!entry.includes("*")) return (origin) => origin === entry;
  const escaped = entry
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace("*", "[a-z0-9-]+");
  const re = new RegExp(`^${escaped}$`, "i");
  return (origin) => re.test(origin);
}

module.exports = { validateConfig, parseOriginList, originMatcher, isProduction };
