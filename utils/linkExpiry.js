/** Public links stop working after LINK_TTL_DAYS (default 90). */
const TTL_DAYS = Number(process.env.LINK_TTL_DAYS || 90);

function assertFresh(iat) {
  if (!Number.isFinite(Number(iat)) || Date.now() - Number(iat) > TTL_DAYS * 86_400_000) {
    throw new Error("This link has expired.");
  }
}

module.exports = { assertFresh };
