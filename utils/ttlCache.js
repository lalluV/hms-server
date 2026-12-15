/**
 * Tiny bounded in-memory TTL cache.
 * Used to avoid hitting MongoDB on every request for data that changes rarely
 * (hospital tenancy mode, entitlements, staff active flag).
 */
class TtlCache {
  constructor({ ttlMs = 30_000, maxEntries = 10_000 } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.map = new Map();
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key, value, ttlMs = this.ttlMs) {
    if (this.map.size >= this.maxEntries && !this.map.has(key)) {
      // Evict oldest insertion (Map preserves insertion order)
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  delete(key) {
    this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }
}

module.exports = { TtlCache };
