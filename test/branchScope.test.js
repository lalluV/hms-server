const test = require("node:test");
const assert = require("node:assert/strict");

// Must load before models so the global tenant plugin is applied.
const { runWithTenantScope } = require("../utils/tenantContext");
const mongoose = require("mongoose");
const {
  branchFieldPlugin,
  branchFilter,
  applyBranchFilter,
  normalizeBranchIdsInput,
  invalidateBranchCache,
  invalidateStaffBranches,
} = require("../utils/branchScope");
const branchContext = require("../middleware/branchContext");

const { ObjectId } = mongoose.Types;
const HID = new ObjectId().toString();
const MAIN = new ObjectId();
const NORTH = new ObjectId();
const CLOSED = new ObjectId();

function makeModel() {
  const conn = mongoose.createConnection(); // never opened
  conn.set("bufferCommands", false);
  const schema = new mongoose.Schema(
    {
      name: String,
      hospitalId: { type: mongoose.Schema.Types.ObjectId },
    },
    { bufferCommands: false, autoCreate: false, autoIndex: false },
  );
  schema.plugin(branchFieldPlugin);
  return { conn, Visit: conn.model("Visit", schema) };
}

async function runHooks(promiseLike) {
  try {
    await promiseLike;
  } catch {
    // expected: connection is not open
  }
}

test("branchFilter: no branch selected means no filtering", () => {
  assert.deepEqual(branchFilter({}), {});
  const filter = { hospitalId: HID };
  assert.deepEqual(applyBranchFilter({ branch: null }, filter), { hospitalId: HID });
});

test("branchFilter: main branch also matches legacy records without branchId", () => {
  const f = branchFilter({ branch: { _id: MAIN, isDefault: true } });
  assert.equal(String(f.branchId.$in[0]), String(MAIN));
  assert.equal(f.branchId.$in[1], null);
});

test("branchFilter: other branch matches exactly", () => {
  const filter = applyBranchFilter({ branch: { _id: NORTH, isDefault: false } }, { hospitalId: HID });
  assert.equal(String(filter.branchId), String(NORTH));
});

test("new records get the selected branch; body-supplied branchId is ignored", async () => {
  const { conn, Visit } = makeModel();
  await runWithTenantScope({ hospitalId: HID, connection: conn, branchId: NORTH }, async () => {
    const doc = new Visit({ name: "a", branchId: CLOSED });
    await runHooks(doc.save());
    assert.equal(String(doc.branchId), String(NORTH));
  });
  await runWithTenantScope({ hospitalId: HID, connection: conn }, async () => {
    const doc = new Visit({ name: "b", branchId: CLOSED });
    await runHooks(doc.save());
    assert.equal(doc.branchId, undefined, "no branch selected → main (no branchId)");
  });
});

test("outside a request (scripts) branchId is kept as provided", async () => {
  const { Visit } = makeModel();
  const doc = new Visit({ name: "c", branchId: NORTH });
  await runHooks(doc.save());
  assert.equal(String(doc.branchId), String(NORTH));
});

test("updates inside a request cannot move a record to another branch", async () => {
  const { conn, Visit } = makeModel();
  await runWithTenantScope({ hospitalId: HID, connection: conn, branchId: NORTH }, async () => {
    const q = Visit.updateOne({ _id: new ObjectId() }, { $set: { name: "x", branchId: CLOSED } });
    await runHooks(q.exec());
    assert.equal(q.getUpdate().$set.branchId, undefined);
    assert.equal(q.getUpdate().$set.name, "x");
  });
});

// ---------------------------------------------------------------------------
// middleware/branchContext
// ---------------------------------------------------------------------------

function fakeConn({ branches, staffBranchIds = [] }) {
  const lean = (value) => ({ select: () => ({ lean: async () => value }), lean: async () => value });
  return {
    models: {
      Branch: { find: () => lean(branches) },
    },
    model(name) {
      if (name === "Staff") return { findOne: () => lean({ branchIds: staffBranchIds }) };
      if (name === "Branch") return this.models.Branch;
      throw new Error(`unexpected model ${name}`);
    },
  };
}

const BRANCHES = [
  { _id: MAIN, name: "Main", code: "MAIN", active: true, isDefault: true },
  { _id: NORTH, name: "North", code: "NORTH", active: true, isDefault: false },
  { _id: CLOSED, name: "Closed", code: "CLOSED", active: false, isDefault: false },
];

async function runBranchContext({ header, staffBranchIds, isAdmin = false, type = "Receptionist", method = "GET" }) {
  invalidateBranchCache();
  invalidateStaffBranches();
  const req = {
    hospitalId: HID,
    tenantDb: fakeConn({ branches: BRANCHES, staffBranchIds }),
    isAdmin,
    user: isAdmin ? undefined : { id: new ObjectId().toString(), hospitalId: HID, type },
    method,
    baseUrl: "/api/actions",
    path: "/",
    query: {},
    get: (name) => (name.toLowerCase() === "x-branch-id" ? header : undefined),
  };
  const result = { status: 200, body: null, nextCalled: false };
  const res = {
    status(code) {
      result.status = code;
      return this;
    },
    json(body) {
      result.body = body;
      return this;
    },
  };
  await branchContext(req, res, () => {
    result.nextCalled = true;
  });
  return { req, result };
}

test("branchContext: no header → owners look at every branch", async () => {
  const { req, result } = await runBranchContext({ header: undefined, type: "Admin" });
  assert.equal(result.nextCalled, true);
  assert.equal(req.branch, null);
});

test("branchContext: no header → other staff read their first branch and must choose before saving", async () => {
  const { req, result } = await runBranchContext({ header: undefined });
  assert.equal(result.nextCalled, true);
  assert.equal(req.branchId, String(MAIN));
  for (const type of ["Admin", "Receptionist"]) {
    const saving = await runBranchContext({ header: "all", type, method: "POST" });
    assert.deepEqual([saving.result.status, saving.result.body.code, saving.result.nextCalled], [409, "CHOOSE_BRANCH", false], type);
  }
});

test("branchContext: valid header selects the branch", async () => {
  const { req, result } = await runBranchContext({ header: String(NORTH) });
  assert.equal(result.nextCalled, true);
  assert.equal(req.branchId, String(NORTH));
  assert.equal(req.branch.isDefault, false);
});

test("branchContext: malformed, unknown or inactive branch → 400", async () => {
  for (const header of ["not-an-id", String(new ObjectId()), String(CLOSED), "{$ne:1}"]) {
    const { result } = await runBranchContext({ header });
    assert.equal(result.status, 400, header);
    assert.equal(result.nextCalled, false);
  }
});

test("branchContext: staff restricted to a branch cannot select another (403)", async () => {
  const { result } = await runBranchContext({ header: String(MAIN), staffBranchIds: [NORTH] });
  assert.equal(result.status, 403);
  assert.equal(result.nextCalled, false);
});

test("branchContext: restricted staff without header default to their branch", async () => {
  const { req, result } = await runBranchContext({ header: undefined, staffBranchIds: [NORTH] });
  assert.equal(result.nextCalled, true);
  assert.equal(req.branchId, String(NORTH));
});

test("normalizeBranchIdsInput validates ownership", async () => {
  invalidateBranchCache();
  const conn = fakeConn({ branches: BRANCHES });
  assert.deepEqual(await normalizeBranchIdsInput(conn, HID, undefined), { ok: true, value: undefined });
  assert.deepEqual(await normalizeBranchIdsInput(conn, HID, null), { ok: true, value: [] });
  assert.equal((await normalizeBranchIdsInput(conn, HID, "x")).ok, false);
  assert.equal((await normalizeBranchIdsInput(conn, HID, ["bad"])).ok, false);
  assert.equal((await normalizeBranchIdsInput(conn, HID, [String(new ObjectId())])).ok, false);
  const ok = await normalizeBranchIdsInput(conn, HID, [String(NORTH), String(NORTH)]);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.length, 1);
});
