/**
 * Patient-facing public links.
 *
 * When PUBLIC_LINK_BASE_URL is set (e.g. https://go.docmynd.com) every link
 * is built on that single shared domain, matching the URL buttons of the
 * "go" WhatsApp templates:
 *
 *   report        → {base}/r/{token}
 *   prescription  → {base}/rx/{token}
 *   discharge     → {base}/d/{token}
 *
 * When it is not set we fall back to the old hospital-subdomain link
 * ({viewBaseUrl}/view/{kind}/{token}) so nothing breaks before the new
 * templates are approved and switched on.
 */

const PREFIX = {
  report: "r",
  prescription: "rx",
  discharge: "d",
};

function getPublicLinkBase() {
  return String(process.env.PUBLIC_LINK_BASE_URL || "")
    .trim()
    .replace(/\/+$/, "");
}

/**
 * @param {'report'|'prescription'|'discharge'} kind
 * @param {string} token
 * @param {string} [legacyBaseUrl] hospital frontend origin (fallback only)
 */
function buildPublicViewUrl(kind, token, legacyBaseUrl) {
  const prefix = PREFIX[kind];
  if (!prefix) throw new Error(`Unknown public link kind: "${kind}".`);

  const encoded = encodeURIComponent(token);
  const base = getPublicLinkBase();
  if (base) return `${base}/${prefix}/${encoded}`;

  const legacy = String(legacyBaseUrl || "").replace(/\/+$/, "");
  return `${legacy}/view/${kind}/${encoded}`;
}

module.exports = { buildPublicViewUrl, getPublicLinkBase, PREFIX };
