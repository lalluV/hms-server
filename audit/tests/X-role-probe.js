// Probes every endpoint with no token, each role, a patient token, and an expired subscription. Throwaway DB only.
const { boot, SRV } = require("./harness"); const { endpoints } = require("./endpoints"); const fs = require("fs"), path = require("path");
(async () => {
  const S = await boot(); const eps = endpoints(SRV); const A = S.A; const rows = [];
  const E = await S.makeHospital("expired-e", "shared", { subscriptionStatus: "expired" });
  const D = await S.makeHospital("inactive-d", "shared", { active: false });
  const patientTok = S.signToken({ user: { id: String(new S.mongoose.Types.ObjectId()), hospitalId: A.id, userType: "diagnostics" } });
  const roles = S.ROLES;
  for (const ep of eps) {
    const url = ep.url.replace(/:(\w+)\??/g, (_, n) => (/umr/i.test(n) ? "UMR99999999" : "64b000000000000000000001")).replace(/\*\w+/g, "x");
    const body = ["GET", "DELETE"].includes(ep.method) ? undefined : {};
    const one = async (H, opt) => { try { const ctl = AbortSignal.timeout(8000); const t = opt.token; const r = await fetch(S.base + url, { signal: ctl, method: ep.method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(t ? { "x-auth-token": t } : {}) }, body: body ? "{}" : undefined }); const tx = (await r.text()).slice(0, 300); let c = ""; try { c = JSON.parse(tx).code || ""; } catch {} return { s: r.status, c, tx }; } catch (e) { return { s: "ERR:" + e.name, c: "", tx: "" }; } };
    const r = { ...ep, anon: await one(A, {}), patient: await one(A, { token: patientTok }), expired: await one(E, { token: E.tokens.Admin }), inactive: await one(D, { token: D.tokens.Admin }), roles: {} };
    for (const role of roles) r.roles[role] = await one(A, { token: A.tokens[role] });
    rows.push(r);
  }
  fs.writeFileSync(path.join(SRV, "audit/notes/role-probe.json"), JSON.stringify(rows));
  S.log("endpoints", rows.length, "blocked outbound:", [...new Set(S.blocked())].join(","));
  await S.stop(); process.exit(0);
})().catch((e) => { process.stderr.write(String(e.stack)); process.exit(1); });
