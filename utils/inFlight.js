/** Refuses a second identical request while the first is still being handled. */
const running = new Set();

function claim(res, key) {
  if (running.has(key)) return false;
  running.add(key);
  const release = () => running.delete(key);
  res.once("finish", release);
  res.once("close", release);
  return true;
}

module.exports = { claim };
