const { isDeepStrictEqual } = require("util");

const asJson = (value) => JSON.parse(JSON.stringify(value ?? []));

/**
 * `base` is the list the sender edited. If it still matches what is stored,
 * any change is fine; without it, only additions are accepted.
 */
function isStaleChart(stored, next, base) {
  const current = asJson(stored);
  if (base !== undefined) return !isDeepStrictEqual(current, asJson(base));
  const incoming = asJson(next);
  if (!Array.isArray(current)) return false;
  return !current.every((entry) =>
    incoming.some((other) => isDeepStrictEqual(entry, other)),
  );
}

module.exports = { isStaleChart };
