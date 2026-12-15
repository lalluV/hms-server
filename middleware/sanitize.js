/**
 * NoSQL-injection guard.
 *
 * Removes object keys that start with "$" from req.body and req.params, so a
 * client cannot turn `{ "userId": "admin" }` into `{ "userId": { "$ne": null } }`
 * and match arbitrary documents. Keys containing "." are left alone because
 * some clinical payloads legitimately use them as labels.
 *
 * Express 5 parses query strings with the "simple" parser (no nested objects),
 * so req.query cannot carry operators and is left untouched.
 */

const MAX_DEPTH = 20;

function stripOperators(value, depth = 0) {
  if (depth > MAX_DEPTH || value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      value[i] = stripOperators(value[i], depth + 1);
    }
    return value;
  }
  // Only walk plain objects (not Buffers, Dates, etc.)
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;

  for (const key of Object.keys(value)) {
    if (key.startsWith("$") || key === "__proto__" || key === "constructor" || key === "prototype") {
      delete value[key];
      continue;
    }
    value[key] = stripOperators(value[key], depth + 1);
  }
  return value;
}

function sanitizeRequest(req, res, next) {
  if (req.body && typeof req.body === "object") {
    stripOperators(req.body);
  }
  if (req.params && typeof req.params === "object") {
    stripOperators(req.params);
  }
  next();
}

module.exports = { sanitizeRequest, stripOperators };
