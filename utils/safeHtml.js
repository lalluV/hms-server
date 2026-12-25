/** Report text shown on public links: nothing in it may run as code. */
const PAIRED = /<(script|style|iframe|object|embed|svg|math|template|noscript)\b[\s\S]*?<\/\1\s*>/gi;
const SINGLE = /<\/?(script|style|iframe|object|embed|svg|math|template|noscript|base|meta|link|form|input|button|textarea)\b[^>]*>?/gi;
const HANDLER = /(?<=[\s/"'])on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const SCRIPT_URL = /(javascript|vbscript|data\s*:\s*text\/html)\s*:?/gi;

function safeHtml(html) {
  let out = typeof html === "string" ? html : "";
  // Removing one piece can join two others into a new tag, so repeat.
  for (let i = 0, before = null; before !== out && i < 10; i++) {
    before = out;
    out = out.replace(PAIRED, "").replace(SINGLE, "")
      .replace(/<[a-z][^>]*>/gi, (tag) => tag.replace(HANDLER, " ").replace(SCRIPT_URL, ""));
  }
  return out;
}

module.exports = { safeHtml };
