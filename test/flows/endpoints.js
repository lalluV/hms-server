// Extracts the live endpoint table from server.js mounts + each router's stack.
const fs = require("fs"), path = require("path");
function mounts(SRV) {
  const src = fs.readFileSync(path.join(SRV, "server.js"), "utf8"); const out = [];
  const re = /app\.use\(\s*"(\/api[^"]*)",\s*require\("(\.\/routes\/[^"]+)"\),?\s*\)/g; let m;
  while ((m = re.exec(src))) out.push({ prefix: m[1], file: m[2].slice(2) + ".js" });
  return out;
}
function lineOf(text, method, p) {
  const esc = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`router\\s*\\.${method}\\(\\s*["'\`]${esc}["'\`]`).exec(text) || new RegExp(`["'\`]${esc}["'\`]`).exec(text);
  return m ? text.slice(0, m.index).split("\n").length : "?";
}
function endpoints(SRV) {
  const out = [];
  for (const { prefix, file } of mounts(SRV)) {
    const router = require(path.join(SRV, file)); const text = fs.readFileSync(path.join(SRV, file), "utf8"); const pre = [];
    for (const l of router.stack) {
      if (!l.route) { pre.push(l.handle.name || "anon"); continue; }
      for (const p of [].concat(l.route.path)) for (const method of Object.keys(l.route.methods)) {
        const mws = [...pre, ...l.route.stack.map((s) => s.handle.name || "anon")];
        out.push({ method: method.toUpperCase(), url: (prefix + (p === "/" ? "" : p)), file, line: lineOf(text, method, p), middleware: mws });
      }
    }
  }
  return out;
}
module.exports = { endpoints, mounts };
