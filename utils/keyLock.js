const keyLocks = new Map();

/** Serialize work per key within this process. Resolves to a release function. */
async function acquireKeyLock(key) {
  const prev = keyLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  keyLocks.set(key, tail);
  await prev;
  return () => {
    release();
    if (keyLocks.get(key) === tail) keyLocks.delete(key);
  };
}

module.exports = { acquireKeyLock };
