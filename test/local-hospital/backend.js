// Local end-to-end backend: throwaway MongoDB on 127.0.0.1:27999, outbound network blocked, secrets dummied.
// Creates the synthetic hospital "lv-clinic-2919". Never uses port 27017 (that may be tunnelled to a live server).
process.env.AUDIT_MONGO = "mongodb://127.0.0.1:27999";
require("../flows/guard");
require("./mocks");
const { spawn } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net");
const SRV = path.resolve(__dirname, "../.."), DIR = process.env.E2E_DB_DIR || path.join(os.tmpdir(), "hms-e2e-db");
process.chdir(__dirname); // no .env here
fs.mkdirSync(DIR, { recursive: true });
const mongod = spawn(path.join(os.homedir(), ".cache/mongodb-binaries/mongod-x64-darwin-7.0.24"), ["--dbpath", DIR, "--port", "27999", "--bind_ip", "127.0.0.1", "--nounixsocket"], { stdio: "ignore" });
process.on("exit", () => mongod.kill("SIGTERM"));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(0));
(async () => {
  for (let i = 0; i < 300; i++) { if (await new Promise((r) => { const s = net.connect(27999, "127.0.0.1", () => { s.destroy(); r(true); }); s.on("error", () => r(false)); })) break; await new Promise((r) => setTimeout(r, 200)); }
  const app = require(path.join(SRV, "server.js"));
  const mongoose = require(path.join(SRV, "node_modules/mongoose")), bcrypt = require(path.join(SRV, "node_modules/bcryptjs"));
  const { initializeMasterDatabase, getSharedConnection } = require(path.join(SRV, "utils/tenantDb"));
  await initializeMasterDatabase();
  const Hospital = mongoose.model("Hospital");
  let h = await Hospital.findOne({ code: "lv-clinic-2919" });
  if (!h) h = await Hospital.create({ name: "LV Clinic (local test)", code: "lv-clinic-2919", tenancyMode: "shared", databaseStatus: "active", subscriptionPlan: "enterprise" });
  const db = await getSharedConnection(); const Staff = db.model("Staff");
  for (const type of ["Admin", "Doctor", "Nurse", "Receptionist", "Pharmacist", "LabTechnician", "RadiologyTechnician", "Phlebotomist", "Accountant", "HR Manager", "SuperAdmin", "MO", "PRO", "IT Support"]) {
    const key = type.replace(/\s/g, ""), userId = `e2e.${key}`.toLowerCase();
    if (!(await Staff.findOne({ userId, hospitalId: h._id }))) await Staff.create({ id: "e2e-" + key, userId, password: bcrypt.hashSync("Audit#12345", 4), name: type === "Doctor" ? "Dr Test Rao" : `Test ${type}`, type, hospitalId: h._id, active: true, email: `${key}@example.test`.toLowerCase(), phone: "9000000000" });
  }
  const AdminUser = mongoose.model("AdminUser");
  if (!(await AdminUser.exists({ username: "e2e.hmsadmin" }))) await AdminUser.create({ name: "Test HMS Admin", username: "e2e.hmsadmin", userId: "e2e.hmsadmin", email: "e2e.hmsadmin@example.test", password: bcrypt.hashSync("Audit#12345", 4) });
  const server = app.listen(3101, "127.0.0.1", () => console.log("E2E backend ready on 3101, hospital lv-clinic-2919"));
  server.on("request", (req, res) => res.on("finish", () => { if (req.method !== "OPTIONS" && (req.method !== "GET" || res.statusCode >= 400)) process.stdout.write(`REQ ${res.statusCode} ${req.method} ${req.originalUrl.split("?")[0]}\n`); }));
})();
