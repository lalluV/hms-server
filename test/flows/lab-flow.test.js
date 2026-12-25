// Lab end to end over the API: billing, ward requests, returns, results, samples, stock, reports
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./harness");
let env, A, n = 0;
test.before(async () => { env = await boot(); A = env.A; });
test.after(async () => { await env.stop(); });

const L = { role: "LabTechnician" }, R = { role: "Receptionist" };
const RC = "/api/diagnostics-receipts", INV = "/api/lab-inventory";
const post = (b, o = R) => A.post(RC, { requestId: `rq-${++n}`, ...b }, o);
const oid = () => new env.mongoose.Types.ObjectId().toString();
const HB = { name: "Haemoglobin", normal_range: { adult_male: "13-17" }, critical_values: { low: "7", high: "20" } };
const PLT = { name: "Platelets", normal_range: { adult_male: "150000-410000" } };
const cbc = (o = {}) => ({ _id: oid(), code: `CBC${++n}`, name: "CBC", deptname: "Hematology", price: 350, parameters: [{ ...HB, id: "hb" }, { ...PLT, id: "plt" }], ...o });
const sale = (items = [cbc()], o = {}) => {
  const sum = items.reduce((s, i) => s + i.price, 0);
  return { type: "lab-sale", patientId: "UMR1", patientName: "Syn Patient", items, baseTotalAmount: sum, totalAmount: sum - (o.discount || 0), discount: 0, paymentStatus: "Paid", paymentType: "cash", overallStatus: "pending", ...o };
};
const fill = (bill, values) => ({ items: bill.items.map((i) => ({ ...i, parameters: i.parameters.map((p) => (values[p.name] === undefined ? p : { ...p, result: values[p.name] })) })) });
const enter = (bill, values, extra = {}, o = L) => A.put(`${RC}/${bill._id}`, { ...fill(bill, values), ...extra }, o);

test("bills are numbered by the server, in order, once per request", async () => {
  const a = await post(sale()); const b = await post(sale());
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.match(a.body.receiptId, /^LB-\d{4}-\d{5}$/);
  assert.equal(Number(b.body.receiptId.slice(-5)), Number(a.body.receiptId.slice(-5)) + 1);
  const same = await Promise.all([1, 2, 3, 4].map(() => A.post(RC, { requestId: "twice", ...sale() }, R)));
  assert.deepEqual(same.map((r) => r.status).sort(), [201, 409, 409, 409]);
});

test("the total must match the tests; a free bill stays free", async () => {
  assert.equal((await post(sale(undefined, { totalAmount: 10 }))).status, 400);
  assert.equal((await post(sale(undefined, { discount: 400 }))).status, 400);
  assert.equal((await post(sale([]))).status, 400);
  const free = await post(sale(undefined, { discount: 350 }));
  assert.equal(free.status, 201); assert.equal(free.body.totalAmount, 0);
  const back = await post({ type: "lab-sale-return", originalReceiptId: free.body.receiptId, items: free.body.items, totalAmount: 0, refundAmount: 0, returnReason: "Cancelled" });
  assert.equal(back.status, 201, JSON.stringify(back.body)); assert.equal(back.body.refundAmount, 0);
});

test("a ward request is billed once, for its own patient; tests left off stay open", async () => {
  const [x, y] = [cbc({ name: "CBC" }), cbc({ name: "LFT", price: 600 })];
  const ask = (indentId, items) => A.post("/api/indent-store", { indentId, type: "lab-Indent", patientId: "UMR1", items, active: true }, { role: "Nurse" });
  assert.equal((await ask("W1", [x, y])).status, 201);
  assert.equal((await post({ ...sale([x]), indentId: "W1", patientId: "OTHER" })).status, 409);
  assert.equal((await post({ ...sale([x]), indentId: "W1" })).status, 201);
  const get = async (i) => (await A.get("/api/indent-store")).body.find((r) => r.indentId === i);
  assert.deepEqual((await get("W1")).items.map((i) => i.name), ["LFT"]);
  assert.equal((await post({ ...sale([x]), indentId: "W1" })).status, 409);
  const both = await Promise.all([1, 2].map(() => post({ ...sale([y]), indentId: "W1" })));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await get("W1")).active, false);
  await ask("W2", [x]);
  assert.equal((await post({ ...sale([x]), indentId: "W2", totalAmount: 1 })).status, 400);
  assert.equal((await get("W2")).active, true, "a refused bill leaves the request open");
});

test("a return needs a reason, marks the bill, and cannot repeat", async () => {
  const items = [cbc(), cbc({ name: "LFT", price: 600 })];
  const bill = (await post(sale(items, { discount: 95 }))).body;
  const back = (rows, refund, o = {}) => post({ type: "lab-sale-return", originalReceiptId: bill.receiptId, items: rows, totalAmount: refund, refundAmount: refund, paymentType: "UPI", returnReason: "Not needed", ...o });
  assert.equal((await back([bill.items[0]], 315, { returnReason: " " })).status, 400);
  const one = await back([bill.items[0]], 315);
  assert.equal(one.status, 201); assert.match(one.body.receiptId, /^LBR-/); assert.equal(one.body.returnReason, "Not needed");
  let now = (await A.get(`${RC}/${bill._id}`)).body;
  assert.equal(now.items[0].returned, true); assert.equal(now.refundAmount, 315); assert.notEqual(now.overallStatus, "Cancelled");
  assert.equal((await back([bill.items[0]], 315)).status, 409);
  assert.equal((await back([bill.items[1]], 9999)).status, 400);
  assert.equal((await back([bill.items[1]], 540)).status, 201);
  now = (await A.get(`${RC}/${bill._id}`)).body;
  assert.equal(now.overallStatus, "Cancelled"); assert.equal(now.refundAmount, 855);
  assert.equal((await enter(now, { Haemoglobin: "14" })).status, 409, "no results on a cancelled bill");
});

test("saving any value finishes the test, the rest can be added later without a reason, and the server names who did it", async () => {
  let bill = (await post(sale())).body;
  let r = await enter(bill, { Haemoglobin: "5.0" }, { items: undefined, ...fill(bill, { Haemoglobin: "5.0" }), overallStatus: "Reports Uploaded", modifiedBy: [{ user: "Forged", action: "x" }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const item = r.body.items[0];
  assert.equal(item.resultStatus, "completed"); assert.equal(r.body.overallStatus, "Reports Uploaded");
  assert.equal(item.parameters[0].resultBy, "LabTechnician hosp-a"); assert.equal(item.parameters[0].isCritical, "low");
  assert.ok(!r.body.modifiedBy.some((m) => m.user === "Forged"));
  r = await enter(r.body, { Platelets: "200000" });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((r.body.resultHistory || []).length, 0);
  assert.equal(r.body.items[0].parameters[1].result, "200000");
  assert.equal(r.body.items[0].resultStatus, "completed"); assert.equal(r.body.overallStatus, "Reports Uploaded");
});

test("a finished result needs a reason to change, and the old value is kept", async () => {
  let bill = (await post(sale())).body;
  bill = (await enter(bill, { Haemoglobin: "5.0", Platelets: "200000" })).body;
  const no = await enter(bill, { Haemoglobin: "14" });
  assert.equal(no.status, 400); assert.equal(no.body.code, "REASON_REQUIRED");
  const yes = await enter(bill, { Haemoglobin: "14" }, { correctionReason: "Typing mistake" });
  assert.equal(yes.status, 200);
  const [h] = yes.body.resultHistory;
  assert.deepEqual([h.from, h.to, h.reason, h.by], ["5.0", "14", "Typing mistake", "LabTechnician hosp-a"]);
  assert.equal(yes.body.items[0].parameters[0].isCritical, false);
  const wipe = await A.put(`${RC}/${bill._id}`, { resultHistory: [], approvals: { lab: { at: new Date() } }, items: yes.body.items }, L);
  assert.equal(wipe.body.resultHistory.length, 1); assert.ok(!wipe.body.approvals?.lab?.at);
});

test("only lab staff and doctors enter results", async () => {
  const bill = (await post(sale())).body;
  for (const role of ["Receptionist", "Pharmacist", "Accountant", "PRO"]) assert.equal((await enter(bill, { Haemoglobin: "9" }, {}, { role })).status, 403, role);
  assert.equal((await A.put(`${RC}/${bill._id}`, { phlebotomist: "P", phlebotomistId: "1", overallStatus: "Phlebotomist assigned" }, R)).status, 200);
  assert.equal((await enter(bill, { Haemoglobin: "9" }, {}, { role: "Doctor" })).status, 200);
});

test("a package is complete only when all its tests are", async () => {
  const p = (id) => ({ ...HB, id, name: `Hb ${id}` });
  const pack = { _id: oid(), code: "PK", name: "Pack", type: "Package", deptname: "Hematology", price: 500, parameters: [p("a"), p("b")], includedTests: [{ id: "t1", code: "T1", name: "One", parameters: [p("a")] }, { id: "t2", code: "T2", name: "Two", parameters: [p("b")] }] };
  const bill = (await post(sale([pack]))).body;
  const set = (b, i, v) => ({ items: b.items.map((it) => ({ ...it, includedTests: it.includedTests.map((t, k) => (k === i ? { ...t, parameters: t.parameters.map((q) => ({ ...q, result: v })) } : t)) })) });
  let r = await A.put(`${RC}/${bill._id}`, set(bill, 0, "14"), L);
  assert.equal(r.body.items[0].resultStatus, "in-progress"); assert.equal(r.body.items[0].parameters[0].result, "14");
  r = await A.put(`${RC}/${bill._id}`, set(r.body, 1, "3"), L);
  assert.equal(r.body.items[0].resultStatus, "completed"); assert.equal(r.body.overallStatus, "Reports Uploaded");
  assert.equal(r.body.items[0].includedTests[1].parameters[0].isCritical, "low");
});

test("samples get a number, can be rejected with a reason, and taken again", async () => {
  const bill = (await post(sale())).body; const u = `${RC}/${bill._id}`;
  assert.equal((await A.post(`${u}/sample`, {}, R)).status, 403);
  assert.equal((await A.post(`${u}/sample/reject`, { reason: "x" }, L)).status, 400);
  const s = await A.post(`${u}/sample`, {}, { role: "Phlebotomist" });
  assert.equal(s.status, 200, JSON.stringify(s.body)); assert.match(s.body.sampleNo, /^\d{6}-\d{4}$/); assert.equal(s.body.overallStatus, "Sample Collected");
  assert.equal((await A.post(`${u}/sample`, {}, L)).status, 400);
  assert.equal((await A.post(`${u}/sample/reject`, {}, L)).status, 400);
  const rej = await A.post(`${u}/sample/reject`, { reason: "Clotted" }, L);
  assert.equal(rej.body.overallStatus, "Sample rejected"); assert.equal(rej.body.sampleRejections[0].sampleNo, s.body.sampleNo);
  assert.notEqual((await A.post(`${u}/sample`, {}, L)).body.sampleNo, s.body.sampleNo);
});

test("a written report is free to edit until approved, then a change needs a reason", async () => {
  const bill = (await post(sale())).body; const u = `${RC}/${bill._id}`;
  const write = (d, textReport, o = {}) => A.put(u, { items: d.items.map((i) => ({ ...i, textReport, resultStatus: "completed" })), ...o }, L);
  await env.Hospital.updateOne({ _id: A.h._id }, { $set: { "settings.labApproval": true } });
  const first = (await write(bill, "Normal")).body;
  const draft = await write(first, "Normal study"); assert.equal(draft.status, 200);
  assert.equal((await A.post(`/api/approvals/lab/${bill._id}/approve`, {}, { role: "Doctor" })).status, 200);
  await env.Hospital.updateOne({ _id: A.h._id }, { $set: { "settings.labApproval": false } });
  const no = await write(draft.body, "Enlarged"); assert.equal(no.body.code, "REASON_REQUIRED");
  const yes = await write(draft.body, "Enlarged", { correctionReason: "Typing mistake" });
  assert.equal(yes.body.resultHistory.at(-1).reason, "Typing mistake"); assert.equal(yes.body.resultHistory.at(-1).from, "Normal study");
  assert.ok(!yes.body.approvals.lab.at);
});

test("approval: only finished reports, cleared by a later change, and it holds back WhatsApp", async () => {
  let bill = (await post(sale(undefined, { patientPhone: "9000000001" }))).body; const u = `${RC}/${bill._id}`;
  const approve = (o) => A.post(`/api/approvals/lab/${bill._id}/approve`, {}, o);
  assert.equal((await approve({ role: "Doctor" })).status, 409, "nothing to approve while it is switched off");
  const earlier = (await enter((await post(sale(undefined, { patientPhone: "" }))).body, { Haemoglobin: "14", Platelets: "200000" })).body;
  await env.Hospital.updateOne({ _id: A.h._id }, { $set: { "settings.labApproval": true } });
  // A report finished before approval was switched on is not held back (it only lacks a phone here).
  const old = await A.post(`${RC}/${earlier._id}/send-whatsapp`, { viewBaseUrl: "http://localhost" }, L);
  assert.equal(old.status, 400); assert.doesNotMatch(old.body.message, /Approve/);
  bill = (await enter(bill, { Haemoglobin: "14", Platelets: "200000" })).body;
  assert.equal(bill.approvals.lab.needed, true); assert.equal(bill.approvalWaiting, true);
  const held = await A.post(`${u}/send-whatsapp`, { viewBaseUrl: "http://localhost" }, L);
  assert.equal(held.status, 409); assert.match(held.body.message, /Approve/);
  for (const role of [L, R, { role: "Admin" }]) assert.equal((await approve(role)).status, 403, "only a doctor approves");
  const ok = await approve({ role: "Doctor" });
  assert.equal(ok.body.approvals.lab.by.name, "Doctor hosp-a");
  const changed = await enter((await A.get(u)).body, { Haemoglobin: "15" }, { correctionReason: "Recheck" });
  assert.ok(!changed.body.approvals.lab.at);
  await env.Hospital.updateOne({ _id: A.h._id }, { $set: { "settings.labApproval": false } });
  const told = await A.post(`${u}/critical-informed`, { informed: "Dr Rao" }, L);
  assert.equal(told.body.criticalNotices[0].informed, "Dr Rao");
});

const line = (code, q, o = {}) => ({ itemId: code, itemDesc: `${code} tubes`, hsnCode: "3822", batchNo: "B1", expiryDate: "2031-01-31", packSize: 10, totalQty: q, quantityApproved: q / 10, unitRate: 100, unitMRP: 150, cgst: 6, sgst: 6, igst: 0, purcAmt: q * 11.2, ...o });
const buy = (items, inv, o = {}) => post({ type: "lab-purchase", items, totalAmount: items.reduce((s, i) => s + i.purcAmt, 0), vendorData: { vendorName: "Syn Supplier", invoiceNo: inv }, paymentStatus: "Due", paymentType: "Credit", ...o }, L);
const stock = async (code) => (await A.get(`${INV}/${code}`)).body;

test("purchases and returns move stock on the server, per batch", async () => {
  assert.equal((await A.post(INV, { name: "EDTA tubes", item_code: "ED TA", batches: [{ batch_no: "X", quantity: 999 }] }, L)).status, 201);
  const p = await buy([line("EDTA", 100), line("EDTA", 50, { batchNo: "B2" })], "I-1");
  assert.equal(p.status, 201, JSON.stringify(p.body)); assert.match(p.body.receiptId, /^LP-/);
  let s = await stock("EDTA");
  assert.equal(s.name, "EDTA tubes"); assert.deepEqual(s.batches.map((b) => [b.batch_no, b.quantity]), [["B1", 100], ["B2", 50]]); assert.equal(s.batches[0].gst_rate, 12);
  assert.equal((await buy([line("EDTA", 10)], "I-1")).status, 409, "same supplier invoice");
  assert.equal((await stock("EDTA")).batches[0].quantity, 100);
  const back = (q, batchNo) => post({ type: "lab-purchase-return", originalReceiptId: p.body.receiptId, items: [line("EDTA", q, { batchNo })], totalAmount: q * 11.2, vendorData: p.body.vendorData, paymentStatus: "Refunded" }, L);
  assert.equal((await back(20, "B2")).status, 201);
  assert.equal((await back(40, "B2")).status, 409);
  s = await stock("EDTA"); assert.deepEqual(s.batches.map((b) => b.quantity), [100, 30]);
});

test("stock is corrected with a reason, never typed over; items with stock are not deleted", async () => {
  const s = await stock("EDTA"); const u = `${INV}/${s._id}`;
  await A.put(u, { reorderLevel: 200, batches: [], hospitalId: env.B.id, name: "EDTA Tube" }, L);
  let now = await stock("EDTA"); assert.equal(now.batches.length, 2); assert.equal(now.name, "EDTA Tube");
  assert.equal((await A.post(`${u}/adjust`, { batch_no: "B1", quantity: 90 }, L)).status, 400);
  assert.equal((await A.post(`${u}/adjust`, { batch_no: "B1", quantity: -1, reason: "x" }, L)).status, 400);
  assert.equal((await A.post(`${u}/adjust`, { batch_no: "B1", quantity: 90, reason: "Broken" }, L)).status, 200);
  const [log] = (await A.get(`${INV}/adjustments`, L)).body;
  assert.deepEqual([log.items[0].from, log.items[0].to, log.reason, log.createdBy], [100, 90, "Broken", "LabTechnician hosp-a"]);
  assert.equal((await A.get("/api/adjustments", { role: "Pharmacist" })).body.length, 0, "not in the pharmacy list");
  assert.equal((await A.del(u, L)).status, 409);
  assert.equal((await env.B.post(`${INV}/${s._id}/adjust`, { batch_no: "B1", quantity: 1, reason: "x" }, L)).status, 404);
  assert.equal((await A.get(`${INV}/stock/low`, L)).body[0].item_code, "EDTA");
  assert.equal((await A.get(`${INV}?search=${encodeURIComponent("edta tube")}&page=1`, L)).body.items.length, 1);
});

test("a finished test uses its reagents once, and never below zero", async () => {
  const d = (await A.post("/api/diagnostics", { name: "Reagent test", deptname: "Hematology", price: 100, reagents: [{ item_code: "EDTA", name: "EDTA Tube", quantity: 2 }] }, L)).body;
  assert.ok(d.code, "a test always gets a code");
  let bill = (await post(sale([cbc({ _id: d._id, code: d.code, name: d.name, price: 100 })]))).body;
  bill = (await enter(bill, { Haemoglobin: "14" })).body;
  assert.equal((await stock("EDTA")).batches[0].quantity, 88, "used at the first save");
  bill = (await enter(bill, { Platelets: "200000" })).body;
  assert.equal((await stock("EDTA")).batches[0].quantity, 88, "adding the rest uses nothing more");
  await enter(bill, { Platelets: "210000" }, { correctionReason: "Recheck" });
  assert.equal((await stock("EDTA")).batches[0].quantity, 88, "a correction uses nothing");
  await A.put(`/api/diagnostics/${d._id}`, { reagents: [{ item_code: "EDTA", name: "EDTA Tube", quantity: 500 }] }, L);
  bill = (await post(sale([cbc({ _id: d._id, code: d.code, name: d.name, price: 100 })]))).body;
  bill = (await enter(bill, { Haemoglobin: "14", Platelets: "200000" })).body;
  assert.equal(bill.overallStatus, "Reports Uploaded");
  assert.deepEqual((await stock("EDTA")).batches.map((b) => b.quantity), [0, 0]);
  const use = (await A.get(`${RC}/${bill._id}`)).body.reagentUsage[0];
  assert.equal(use.quantity + use.short, 500); assert.ok(use.short > 0);
});

test("setup refuses impossible ranges, silent duplicates and deleting a test in a package", async () => {
  const P = (b) => A.post("/api/parameters", { failIfExists: true, ...b }, L);
  assert.equal((await P({ name: "Bad", normal_range: { adult_male: "17-13" } })).status, 400);
  assert.equal((await P({ name: "Bad", critical_values: { low: "20", high: "7" } })).status, 400);
  assert.equal((await P({ name: "Bad", critical_values: { low: "abc" } })).status, 400);
  for (const range of ["13 - 17", "<200", "Negative", "1,50,000-4,10,000", "Up to 5"]) assert.equal((await P({ name: `P ${range}`, normal_range: { adult_male: range } })).status, 201, range);
  assert.equal((await P({ name: "p negative" })).status, 409);
  const t = (await A.post("/api/diagnostics", { name: "Child", price: 1 }, L)).body;
  await A.post("/api/diagnostics", { name: "Pack", type: "Package", price: 1, includedTests: [{ id: t._id, code: t.code, name: t.name }] }, L);
  const del = await A.del(`/api/diagnostics/${t._id}`, L);
  assert.equal(del.status, 409); assert.match(del.body.message, /Pack/);
});

test("history finds names with brackets and filters by payment and results", async () => {
  await post(sale([cbc({ name: "Complete Blood Count (CBC)" })], { paymentStatus: "Due" }));
  const find = async (q) => (await A.get(`${RC}?limit=100&${q}`, L)).body.receipts;
  assert.equal((await find(`search=${encodeURIComponent("Complete Blood Count (CBC)")}`)).length, 1);
  assert.ok((await find("payment=due&type=lab-sale")).every((b) => b.paymentStatus === "Due"));
  assert.ok((await find("results=pending")).every((b) => b.overallStatus !== "Reports Uploaded"));
  assert.ok((await find("results=critical")).length >= 1);
});

test("the lab report adds up and stays inside the hospital", async () => {
  const get = (H, o = L) => H.get(`${RC}/reports/summary?startDate=2020-01-01&endDate=2099-12-31`, o);
  const { status, body } = await get(A); assert.equal(status, 200, JSON.stringify(body));
  const bills = (await A.get(`${RC}?limit=500&type=lab-sale`)).body.receipts, back = (await A.get(`${RC}?limit=500&type=lab-sale-return`)).body.receipts;
  const sum = (l, k) => l.reduce((s, b) => s + b[k], 0);
  assert.equal(body.totals.net, sum(bills, "totalAmount") - sum(back, "refundAmount"));
  assert.ok(Math.abs(body.tests.reduce((s, t) => s + t.amount, 0) - body.totals.net) < 0.5);
  assert.ok(body.pending.length && body.critical.length && body.corrections.length && body.reagents.length);
  assert.equal(body.totals.rejectedSamples, 1);
  assert.equal((await get(env.B)).body.totals.bills, 0);
  for (const role of ["Pharmacist", "Receptionist", "HR Manager"]) assert.equal((await get(A, { role })).status, 403);
  assert.equal((await get(A, { role: "Accountant" })).status, 200);
});

test("lab and desk staff collect a due lab bill; the balance and approval setting are kept", async () => {
  const bill = (await post(sale(undefined, { paymentStatus: "Pending", paymentType: "" }))).body;
  const pay = (amount, o = R) => A.post(`${RC}/${bill._id}/payments`, { amount, method: "cash", source: "pharmacy-sale", id: "x" }, o);
  assert.equal((await pay(900)).status, 400, "more than the bill is refused");
  assert.equal((await pay(100, { role: "Nurse" })).status, 403);
  const first = await pay(100, L);
  assert.ok(first.status < 300, JSON.stringify(first.body));
  assert.ok((await A.get(`${RC}?payment=due`)).body.receipts.some((r) => r._id === bill._id));
  assert.ok((await pay(250)).status < 300);
  assert.equal((await A.get(`${RC}/${bill._id}`)).body.paymentStatus, "Paid");
  const saved = await A.put("/api/auth/hospital-profile", { settings: { labApproval: true } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.settings.labApproval, true);
  await A.put("/api/auth/hospital-profile", { settings: { labApproval: false } });
});
