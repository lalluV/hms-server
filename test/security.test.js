const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = process.env.JWT_SECRET || "x".repeat(48);

// Must load before models so the global plugin is applied.
const { runWithTenantScope } = require("../utils/tenantContext");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { stripOperators } = require("../middleware/sanitize");
const { createRateLimiter } = require("../middleware/rateLimiter");
const { originMatcher } = require("../utils/config");
const { signToken, verifyToken } = require("../utils/jwt");

const HID_A = new mongoose.Types.ObjectId().toString();
const HID_B = new mongoose.Types.ObjectId().toString();

function makeModels() {
  const conn = mongoose.createConnection(); // never opened: queries fail after hooks run
  conn.set("bufferCommands", false);
  const schema = new mongoose.Schema({
    name: String,
    hospitalId: { type: mongoose.Schema.Types.ObjectId },
  });
  const Thing = conn.model("Thing", schema);
  const other = mongoose.createConnection();
  other.set("bufferCommands", false);
  const OtherThing = other.model("Thing", schema.clone());
  return { conn, Thing, OtherThing };
}

async function filterAfterHooks(query) {
  try {
    await query.exec();
  } catch {
    // expected: connection is not open
  }
  return query.getFilter();
}

test("tenant scope forces hospitalId on shared-DB queries", async () => {
  const { conn, Thing } = makeModels();
  await runWithTenantScope({ hospitalId: HID_A, connection: conn, enforce: true }, async () => {
    const f1 = await filterAfterHooks(Thing.findOne({ _id: new mongoose.Types.ObjectId() }));
    assert.equal(String(f1.hospitalId), HID_A);

    // Caller-supplied hospitalId for another tenant is overridden.
    const f2 = await filterAfterHooks(Thing.find({ hospitalId: HID_B }));
    assert.equal(String(f2.hospitalId), HID_A);

    const f3 = await filterAfterHooks(Thing.deleteMany({}));
    assert.equal(String(f3.hospitalId), HID_A);

    const q = Thing.updateOne({}, { $set: { hospitalId: HID_B, name: "x" } });
    const f4 = await filterAfterHooks(q);
    assert.equal(String(f4.hospitalId), HID_A);
    assert.equal(String(q.getUpdate().$set.hospitalId), HID_A);
  });
});

test("tenant scope adds $match to aggregates", async () => {
  const { conn, Thing } = makeModels();
  await runWithTenantScope({ hospitalId: HID_A, connection: conn, enforce: true }, async () => {
    const agg = Thing.aggregate([{ $group: { _id: "$name" } }]);
    try {
      await agg.exec();
    } catch {
      // not connected
    }
    const first = agg.pipeline()[0];
    assert.ok(first.$match, "first stage should be $match");
    assert.equal(String(first.$match.hospitalId), HID_A);
  });
});

test("tenant scope is not applied to isolated DBs or other connections", async () => {
  const { conn, Thing, OtherThing } = makeModels();
  await runWithTenantScope({ hospitalId: HID_A, connection: conn, enforce: false }, async () => {
    const f = await filterAfterHooks(Thing.find({}));
    assert.equal(f.hospitalId, undefined);
  });
  await runWithTenantScope({ hospitalId: HID_A, connection: conn, enforce: true }, async () => {
    const f = await filterAfterHooks(OtherThing.find({}));
    assert.equal(f.hospitalId, undefined);
  });
  // No request context (background jobs): untouched
  const f = await filterAfterHooks(Thing.find({}));
  assert.equal(f.hospitalId, undefined);
});

test("stripOperators removes $-keys and prototype keys, keeps data", () => {
  const body = JSON.parse(
    '{"userId":{"$ne":null},"a":{"b":[{"$gt":1,"ok":2}]},"__proto__":{"x":1},"k.dot":3}',
  );
  stripOperators(body);
  assert.deepEqual(body.userId, {});
  assert.deepEqual(body.a.b[0], { ok: 2 });
  assert.equal(body["k.dot"], 3);
  assert.equal({}.x, undefined);
});

test("rate limiter keys on req.ip, not spoofable X-Forwarded-For", () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2 });
  const statuses = [];
  for (let i = 0; i < 4; i += 1) {
    const req = { ip: "1.2.3.4", headers: { "x-forwarded-for": `9.9.9.${i}` }, socket: {} };
    const res = {
      setHeader() {},
      status(code) {
        statuses.push(code);
        return { json() {} };
      },
    };
    limiter(req, res, () => statuses.push(200));
  }
  assert.deepEqual(statuses, [200, 200, 429, 429]);
});

test("origin wildcard matcher only matches one subdomain label", () => {
  const m = originMatcher("https://*.docmynd.com");
  assert.equal(m("https://hs-1.docmynd.com"), true);
  assert.equal(m("https://evil.com"), false);
  assert.equal(m("https://a.b.docmynd.com"), false);
  assert.equal(m("https://docmynd.com.evil.com"), false);
});

test("JWT verify rejects alg=none and other secrets; tokens expire", () => {
  const good = signToken({ user: { id: "1" } });
  assert.equal(verifyToken(good).user.id, "1");
  assert.ok(jwt.decode(good).exp, "token must carry exp");

  const none = jwt.sign({ user: { id: "1" } }, null, { algorithm: "none" });
  assert.throws(() => verifyToken(none));

  const forged = jwt.sign({ user: { id: "1" } }, "other-secret");
  assert.throws(() => verifyToken(forged));
});

test("staff auth rejects patient-app tokens", async () => {
  const auth = require("../middleware/auth");
  const token = signToken({
    user: { id: new mongoose.Types.ObjectId().toString(), hospitalId: HID_A, userType: "diagnostics" },
  });
  const req = { header: (h) => (h === "x-auth-token" ? token : undefined) };
  let status;
  const res = { status: (c) => ((status = c), { json() {} }) };
  let called = false;
  await auth(req, res, () => (called = true));
  assert.equal(called, false);
  assert.equal(status, 403);
});
