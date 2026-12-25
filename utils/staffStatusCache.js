const { TtlCache } = require("./ttlCache");

/** hospitalId:staffId -> { active, type }. Cleared whenever staff records change. */
const cache = new TtlCache({
  ttlMs: Number(process.env.STAFF_STATUS_CACHE_MS || 60_000),
  maxEntries: 50_000,
});

// A changed or removed account must lose its cached role straight away.
const HOOKS = ["save", "updateOne", "updateMany", "findOneAndUpdate", "findOneAndDelete", "deleteOne", "deleteMany"];
cache.watch = (schema) => {
  for (const hook of HOOKS) schema.post(hook, () => cache.clear());
};

module.exports = cache;
