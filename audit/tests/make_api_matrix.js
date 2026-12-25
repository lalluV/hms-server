// Static AST extraction of every frontend API call, matched to the live endpoint table.
require("./guard"); process.chdir(__dirname);
const fs = require("fs"), path = require("path"); const SRV = path.resolve(__dirname, "../.."), FE = path.resolve(SRV, "../hms");
const P = require(FE + "/node_modules/@babel/parser"), T = require(FE + "/node_modules/@babel/traverse").default;
const probe = JSON.parse(fs.readFileSync(SRV + "/audit/notes/role-probe.json")); const { endpoints } = require("./endpoints"); const eps = endpoints(SRV);
const HELP = { mongoGetData: ["GET", 0], mongoGetDataById: ["GET", 1], mongoCreateData: ["POST", 0], mongoUpdateData: ["PUT", 1], mongoDeleteData: ["DELETE", 1], mongoGetDataByQuery: ["GET", 0] };
const files = []; (function w(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = d + "/" + e.name; e.isDirectory() ? w(p) : /\.(js|jsx)$/.test(p) && files.push(p); } })(FE + "/src");
const asts = new Map(), consts = new Map();
const str = (n, loc) => { if (!n) return ":?"; switch (n.type) {
  case "StringLiteral": return n.value;
  case "TemplateLiteral": return n.quasis.map((q, i) => q.value.cooked + (i < n.expressions.length ? str(n.expressions[i], loc) : "")).join("");
  case "BinaryExpression": return str(n.left, loc) + str(n.right, loc);
  case "Identifier": return loc.get(n.name) ?? consts.get(n.name) ?? ":" + n.name;
  case "ConditionalExpression": { const a = str(n.consequent, loc), b = str(n.alternate, loc); return a === "" || /^\?/.test(a) ? b || "" : a; }
  case "LogicalExpression": return str(n.right, loc);
  case "CallExpression": { const c = n.callee; const nm = c.property?.name || c.name; if (nm === "getApiUrl") return "/api" + str(n.arguments[0], loc); if (nm === "getUrl") return str(n.arguments[0], loc); if (nm === "encodeURIComponent" || nm === "String") return ":id"; return ":" + (nm || "x"); }
  case "MemberExpression": { const nm = n.property.name; if (nm === "BASE_URL") return ""; if (n.object.property?.name === "ENDPOINTS") { const m = new RegExp(`${nm}: '([^']+)'`).exec(fs.readFileSync(FE + "/src/config/api.js", "utf8")); return m ? m[1] : ":" + nm; } return ":" + nm; }
  default: return ":x"; } };
for (const f of files) { let a; try { a = P.parse(fs.readFileSync(f, "utf8"), { sourceType: "module", plugins: ["jsx"] }); } catch (e) { console.log("PARSE FAIL", f, e.message); continue; } const loc = new Map(); if (/config\/api/.test(f)) { loc.set("API_BASE_URL", "/api"); }
  T(a, { VariableDeclarator(p) { const i = p.node.init; if (p.node.id.type === "Identifier" && i && ["StringLiteral", "TemplateLiteral", "BinaryExpression", "CallExpression", "MemberExpression","ConditionalExpression"].includes(i.type)) { if (p.node.id.name === "API_BASE_URL" || /MONGO_API_BASE/.test(p.node.id.name)) { loc.set(p.node.id.name, "/api"); return; } const v = str(i, loc); if (/\//.test(v)) loc.set(p.node.id.name, v); } } }); loc.set("API_BASE_URL", "/api"); loc.set("API_ORIGIN", ""); asts.set(f, { a, loc }); }
const norm = (u) => { u = u.split("?")[0].replace(/\/+/g, "/").replace(/\/$/, ""); if (!u.startsWith("/api")) u = "/api" + (u.startsWith("/") ? "" : "/") + u; return u; };
const match = (m, u) => { const s = u.split("/"); let best = null; for (const e of eps) { if (e.method !== m) continue; const t = e.url.split("/"); if (t.length !== s.length) continue; let sc = 0, ok = true; for (let i = 0; i < t.length; i++) { if (t[i].startsWith(":")) { if (!s[i].startsWith(":")) sc += 0; else sc += 1; } else if (t[i] === s[i]) sc += 2; else { ok = false; break; } } if (ok && (!best || sc > best.sc)) best = { e, sc }; } return best?.e; };
const calls = [];
for (const [f, { a, loc }] of asts) T(a, { CallExpression(p) { const n = p.node, c = n.callee; let m, u; const ln = n.loc.start.line;
  if (c.type === "Identifier" && HELP[c.name]) { const [mm, idArg] = HELP[c.name]; m = mm; u = str(n.arguments[0], loc) + (idArg ? "/:id" : ""); }
  else if (c.type === "MemberExpression" && /^(mongoApi|mongoAuth|publicApi|api|axios|adminApi)$/.test(c.object.name || "") && /^(get|post|put|patch|delete)$/.test(c.property.name)) { m = c.property.name.toUpperCase(); u = str(n.arguments[0], loc); if (c.object.name === "mongoAuth" && !/auth/.test(u)) u = "/auth" + u; }
  else if (c.name === "fetch") { const o = n.arguments[1]; const mp = o?.properties?.find?.((x) => x.key?.name === "method"); m = mp ? (mp.value.value || "POST") : "GET"; u = str(n.arguments[0], loc); } else return;
  const fn = p.getFunctionParent(); const name = fn?.node.id?.name || fn?.parent.id?.name || fn?.parent.key?.name || "-"; if (/mongoApi\.js$/.test(f)) return;
  const url = norm(u.replace(/^:\w+(?=\/api)/, "")); calls.push({ f: path.relative(FE, f), name, ln, m, url, e: match(m, url) }); } });
const csv = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"'; const used = new Set(); const all = files.map((f) => [f, fs.readFileSync(f, "utf8")]);
const H = ["module","frontend_file","frontend_function","frontend_line","method","requested_url","backend_route","backend_route_file","backend_line","middleware","required_role","unauthenticated_status","admin_probe_status","frontend_consumers","verification_status"]; const rows = [];
for (const c of calls) { const e = c.e; const pr = e && probe.find((r) => r.method === e.method && r.url === e.url); if (e) used.add(e.method + e.url); const cons = c.name === "-" ? "?" : all.filter(([g, t]) => !g.endsWith(c.f) && new RegExp("\\b" + c.name + "\\b").test(t)).length; c.cons = cons;
  const denied = pr ? Object.entries(pr.roles).filter(([, v]) => v.s === 403).map(([k]) => k) : []; rows.push([c.url.split("/")[2], c.f, c.name, c.ln, c.m, c.url, e?.url, e?.file, e?.line, e?.middleware.join(" > "), e ? (denied.length ? "denied: " + denied.join("|") : "any signed-in role / public") : "", pr?.anon.s, pr?.roles.Admin.s, cons, e ? "route exists (URL+method verified); payload see findings" : "NO MATCHING BACKEND ROUTE"]); }
for (const e of eps) if (!used.has(e.method + e.url)) { const pr = probe.find((r) => r.method === e.method && r.url === e.url); rows.push([e.url.split("/")[2], "-", "-", "-", "-", "-", e.url, e.file, e.line, e.middleware.join(" > "), "", pr?.anon.s, pr?.roles.Admin.s, 0, "backend route with no static frontend (hms) caller"]); }
fs.writeFileSync(SRV + "/audit/05-api-connection-matrix.csv", [H, ...rows].map((r) => r.map(csv).join(",")).join("\n"));
console.log("files", files.length, "calls", calls.length, "matched", calls.filter((c) => c.e).length, "endpoints used", used.size, "/", eps.length);
console.log("UNMATCHED"); for (const c of calls.filter((c) => !c.e)) console.log(c.m, c.url, c.f + ":" + c.ln, c.name, "consumers", c.cons);
