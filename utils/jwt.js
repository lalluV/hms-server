const jwt = require("jsonwebtoken");

/**
 * Centralised JWT helpers.
 *
 * - Algorithm is pinned to HS256 on both sign and verify, so a token can never
 *   be accepted with `alg: none` or an algorithm-confusion trick.
 * - Every token gets an expiry (JWT_EXPIRES_IN, default 12h).
 */

const ALGORITHM = "HS256";

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET is not configured");
  }
  return secret;
}

function defaultExpiry() {
  return process.env.JWT_EXPIRES_IN || "12h";
}

function signToken(payload, options = {}) {
  return jwt.sign(payload, getJwtSecret(), {
    algorithm: ALGORITHM,
    expiresIn: options.expiresIn || defaultExpiry(),
  });
}

function verifyToken(token) {
  return jwt.verify(token, getJwtSecret(), { algorithms: [ALGORITHM] });
}

/**
 * Read the bearer token from `x-auth-token` (legacy) or `Authorization: Bearer`.
 */
function readTokenFromRequest(req) {
  const legacy = req.header("x-auth-token");
  if (legacy) return String(legacy).trim();
  const authz = req.header("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authz);
  return match ? match[1].trim() : null;
}

module.exports = { signToken, verifyToken, readTokenFromRequest, ALGORITHM };
