/**
 * In-memory fixed-window rate limiter.
 *
 * - Keys on `req.ip`, which Express derives from X-Forwarded-For ONLY for the
 *   proxy hops allowed by `app.set("trust proxy", ...)`. Reading the header
 *   directly (as before) let any client spoof a fresh IP per request and walk
 *   straight past brute-force protection.
 * - Optional `keyGenerator` lets a route limit per user / per hospital.
 * - Memory is bounded (`maxKeys`) so a flood of distinct IPs cannot exhaust RAM.
 *
 * Limits are per Node process. When running several instances behind a load
 * balancer, effective limits are multiplied by the instance count; put an edge
 * limiter (Nginx `limit_req`, Cloudflare rate-limiting) in front for hard caps.
 */

function defaultKey(req) {
  return req.ip || req.socket?.remoteAddress || "unknown_ip";
}

function createRateLimiter(options = {}) {
  const {
    windowMs = 15 * 60 * 1000,
    max = 20,
    message = { message: "Too many requests. Please try again later." },
    statusCode = 429,
    keyGenerator = defaultKey,
    maxKeys = 100_000,
    skip = null,
    skipSuccessfulRequests = false,
  } = options;

  // key -> { count, resetAt }
  const hits = new Map();

  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, Math.min(windowMs, 60 * 1000));
  if (cleanupInterval.unref) cleanupInterval.unref();

  return function rateLimiter(req, res, next) {
    if (skip && skip(req)) return next();

    const key = String(keyGenerator(req) || defaultKey(req));
    const now = Date.now();
    let entry = hits.get(key);

    if (!entry || entry.resetAt <= now) {
      if (!entry && hits.size >= maxKeys) {
        // Drop the oldest key to stay within the memory budget.
        hits.delete(hits.keys().next().value);
      }
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;
    if (skipSuccessfulRequests) {
      res.on?.("finish", () => {
        if (res.statusCode < 400 && entry.count > 0) entry.count -= 1;
      });
    }
    const remaining = Math.max(0, max - entry.count);
    res.setHeader("RateLimit-Limit", max);
    res.setHeader("RateLimit-Remaining", remaining);
    res.setHeader("RateLimit-Reset", Math.ceil((entry.resetAt - now) / 1000));

    if (entry.count > max) {
      res.setHeader("Retry-After", Math.ceil((entry.resetAt - now) / 1000));
      return res.status(statusCode).json(message);
    }
    return next();
  };
}

/** Key by authenticated principal when available, falling back to IP. */
function userOrIpKey(req) {
  if (req.user && req.user.id) return `u:${req.user.id}`;
  if (req.adminUser && req.adminUser.id) return `a:${req.adminUser.id}`;
  return `ip:${defaultKey(req)}`;
}

module.exports = { createRateLimiter, userOrIpKey };
