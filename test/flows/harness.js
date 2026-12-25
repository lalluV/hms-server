// Isolated harness: starts a throwaway mongod + the real Express app on loopback, seeds synthetic tenants.
require("./guard");
const { spawn } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net");
const SRV = path.resolve(__dirname, "../..");
const BIN = path.join(os.homedir(), ".cache/mongodb-binaries/mongod-x64-darwin-7.0.24");
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const ROLES = ["SuperAdmin","Admin","Doctor","Nurse","MO","Pharmacist","LabTechnician","RadiologyTechnician","Phlebotomist","Receptionist","Accountant","HR Manager","IT Support","PRO"];

async function boot({ quiet = true, plan = "enterprise" } = {}) {
  process.chdir(__dirname); // no .env here, so dotenv loads nothing
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hms-audit-"));
  const port = await freePort();
  const mongod = spawn(BIN, ["--dbpath", dir, "--port", String(port), "--bind_ip", "127.0.0.1", "--nounixsocket"], { stdio: "ignore" });
  process.on("exit", () => mongod.kill("SIGKILL"));
  for (let i = 0; i < 300; i++) {
    const ok = await new Promise((r) => { const s = net.connect(port, "127.0.0.1", () => { s.destroy(); r(true); }); s.on("error", () => r(false)); });
    if (ok) break; await new Promise((r) => setTimeout(r, 200));
  }
  const M = `mongodb://127.0.0.1:${port}`;
  Object.assign(process.env, { MONGO_URI: M + "/audit_master", MONGO_URI_SHARED: M + "/audit_master", MONGO_URI_TENANT_BASE: M });
  const real = { log: console.log, warn: console.warn, error: console.error };
  const errors = [];
  if (quiet) { console.log = () => {}; console.warn = () => {}; console.error = (...a) => errors.push(a.map(String).join(" ").slice(0, 400)); }
  const app = require(path.join(SRV, "server.js"));
  const mongoose = require(path.join(SRV, "node_modules/mongoose"));
  const bcrypt = require(path.join(SRV, "node_modules/bcryptjs"));
  const { initializeMasterDatabase, getSharedConnection, getTenantConnection, closeAllDatabases } = require(path.join(SRV, "utils/tenantDb"));
  const { signToken } = require(path.join(SRV, "utils/jwt"));
  // Records a suite writes straight into the database belong to the branch under test.
  const seedBranch = {};
  if (process.env.TEST_BRANCH === "other") {
    const { getTenantScope } = require(path.join(SRV, "utils/tenantContext"));
    for (const name of fs.readdirSync(path.join(SRV, "models"))) {
      const schema = require(path.join(SRV, "models", name))?.schema;
      if (schema?.path("branchId")) schema.path("branchId").default(function () { return getTenantScope() ? undefined : seedBranch[String(this.hospitalId)]; });
    }
  }
  await initializeMasterDatabase();
  const Hospital = mongoose.model("Hospital");
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hash = bcrypt.hashSync("Audit#12345", 4);
  // Our own admin app: the only place that adds, closes and deletes branches.
  let hmsAdminToken;
  const hmsAdmin = (hospitalId) => async (method, url, body) => {
    if (!hmsAdminToken) {
      const AdminUser = mongoose.model("AdminUser");
      const user = await AdminUser.create({ name: "Synthetic HMS Admin", username: "harness-hms-admin", userId: "harness-hms-admin", email: "harness-hms-admin@example.test", password: "x".repeat(20), role: "SuperAdmin", type: "SuperAdmin" });
      hmsAdminToken = signToken({ adminUser: { id: user._id, email: user.email, role: "SuperAdmin", type: "SuperAdmin" } });
    }
    const r = await fetch(`${base}${url}${url.includes("?") ? "&" : "?"}hospitalId=${hospitalId}`, {
      method, headers: { "content-type": "application/json", "x-auth-token": hmsAdminToken }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  async function makeHospital(code, tenancyMode, extra = {}) {
    const h = await Hospital.create({ name: `Synthetic ${code}`, code, tenancyMode, databaseStatus: "active", subscriptionPlan: plan, ...extra });
    const db = tenancyMode === "shared" ? await getSharedConnection() : await getTenantConnection(String(h._id));
    await Promise.all(Object.values(db.models).map((m) => m.init().catch(() => {})));
    const Staff = db.model("Staff"); const staff = {}, tokens = {}; let branchHeader = {};
    for (const type of ROLES) {
      const key = type.replace(/\s/g, "");
      const s = await Staff.create({ id: `${code}-${key}`, userId: `${code}.${key}`.toLowerCase(), password: hash, name: `${key} ${code}`, type, hospitalId: h._id, active: true, email: `${key}.${code}@example.test`.toLowerCase(), phone: "9000000000" });
      staff[type] = s; tokens[type] = signToken({ user: { id: s._id, userId: s.userId, type, hospitalId: String(h._id) } });
    }
    // TEST_BRANCH=main|other runs any suite as a hospital with two branches, working in one of them.
    if (process.env.TEST_BRANCH) {
      const Branch = db.model("Branch");
      const [main, other] = await Branch.create([
        { hospitalId: h._id, name: "Main", code: "MAIN", isDefault: true, active: true },
        { hospitalId: h._id, name: "Second", code: "SECOND", active: true },
      ], { ordered: true });
      branchHeader = { "x-branch-id": String((process.env.TEST_BRANCH === "main" ? main : other)._id) };
      if (process.env.TEST_BRANCH === "other") {
        seedBranch[String(h._id)] = other._id;
        const { getTenantScope } = require(path.join(SRV, "utils/tenantContext"));
        const seeded = (doc) => (doc.branchId === undefined && seedBranch[String(doc.hospitalId)] ? { ...doc, branchId: seedBranch[String(doc.hospitalId)] } : doc);
        for (const model of Object.values(db.models)) {
          if (!model.schema.path("branchId") || model.collection.seedsBranch) continue;
          const { insertOne, insertMany } = model.collection;
          model.collection.seedsBranch = true;
          model.collection.insertOne = function (doc, ...rest) { return insertOne.call(this, getTenantScope() ? doc : seeded(doc), ...rest); };
          model.collection.insertMany = function (docs, ...rest) { return insertMany.call(this, getTenantScope() ? docs : docs.map(seeded), ...rest); };
        }
      }
    }
    const call = async (method, url, body, { role = "Admin", headers = {}, token, raw } = {}) => {
      const t = token === undefined ? tokens[role] : token;
      const r = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(t ? { "x-auth-token": t } : {}), ...branchHeader, ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
      const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = raw ? text : text.slice(0, 500); }
      return { status: r.status, body: json };
    };
    return { h, id: String(h._id), code, db, staff, tokens, call, hmsAdmin: hmsAdmin(String(h._id)), get: (u, o) => call("GET", u, undefined, o), post: (u, b, o) => call("POST", u, b, o), put: (u, b, o) => call("PUT", u, b, o), patch: (u, b, o) => call("PATCH", u, b, o), del: (u, o) => call("DELETE", u, undefined, o) };
  }
  const A = await makeHospital("hosp-a", "shared"), B = await makeHospital("hosp-b", "shared"), C = await makeHospital("clinic-c", "isolated");
  async function stop() { server.closeAllConnections(); await new Promise((r) => server.close(r)); await closeAllDatabases(); Object.assign(console, real); await new Promise((r) => { mongod.once("exit", r); mongod.kill("SIGTERM"); }); fs.rmSync(dir, { recursive: true, force: true }); }
  return { app, base, A, B, C, makeHospital, mongoose, Hospital, signToken, errors, log: real.log, stop, ROLES, blocked: () => global.__blockedHosts || [], PASSWORD: "Audit#12345" };
}
module.exports = { boot, ROLES, SRV };
