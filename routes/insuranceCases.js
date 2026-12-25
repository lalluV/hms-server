const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { applyBranchFilter } = require("../utils/branchScope");
const { round } = require("../utils/billBalance");
const { isDay, localYmd } = require("../utils/localDate");
const { saveNumbered } = require("../utils/pharmacyBillNo");
const { staffName } = require("../utils/staffName");
const { openDues } = require("../services/accountsService");
const {
  claimState, dayOf, daysBetween, finalBillMoney, keyOf, moneyOfCases, visitBills,
} = require("../services/insuranceClaims");
const { DEFAULT_SETTINGS } = require("./insuranceSettings");

applyTenantEntitlements(router, { moduleKey: "insurance" });

const refuse = (status, message) => Object.assign(new Error(message), { status });
const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (!error.status) console.error("Insurance:", error.message);
    res.status(error.status || 500).json({ message: error.status ? error.message : "Insurance details could not be loaded. Try again." });
  }
};
const scopeOf = (req, more = {}) =>
  applyBranchFilter(req, { hospitalId: new mongoose.Types.ObjectId(String(req.hospitalId)), ...more });
const text = (v, max = 300) => String(v ?? "").trim().slice(0, max);

const COVER = "paymentMethod insurance_provider insurance_providerId policy_number coPayPercentage";
const STAY_FIELDS = `patientId UMRNo patientName ipNumber admissionDate dischargeDate wardName selectedBed patient_status consultantDoctor createdAt branchId ${COVER}`;
const VISIT_FIELDS = `patientId UMRNo prescriptionId date doctorName consultantDoctor createdAt branchId ${COVER}`;

/** An insured stay or visit, in one shape. */
function toCase(source, row) {
  const ip = source === "IP";
  const admitted = ip && row.patient_status === "Admitted";
  const day = ip
    ? String(row.admissionDate || "").slice(0, 10) || dayOf(row.createdAt)
    : String(row.date || "").slice(0, 10) || dayOf(row.createdAt);
  return {
    id: keyOf(source, ip ? row._id : row.prescriptionId),
    source,
    caseId: String(ip ? row._id : row.prescriptionId),
    admissionId: ip ? String(row._id) : "",
    prescriptionId: ip ? "" : String(row.prescriptionId || ""),
    patientRef: String(row.patientId || ""),
    UMRNo: row.UMRNo || "",
    name: row.patientName || "",
    ipNumber: row.ipNumber || "",
    wardName: row.wardName || "",
    selectedBed: row.selectedBed || "",
    day,
    dischargeDate: ip && !admitted ? row.dischargeDate || "" : "",
    admitted,
    daysAdmitted: admitted && isDay(day) ? Math.max(daysBetween(day, localYmd()), 0) : 0,
    consultantDoctor: row.consultantDoctor || row.doctorName || "",
    insurance_provider: row.insurance_provider || "",
    insurance_providerId: String(row.insurance_providerId || ""),
    policy_number: row.policy_number || "",
    branchId: row.branchId || null,
  };
}

/** Adds the patient, the insurer's current name, the money and the claim to each case. */
async function describe(req, cases) {
  const db = req.tenantDb, { hospitalId } = req;
  const ids = [...new Set(cases.map((c) => c.patientRef).filter((id) => mongoose.Types.ObjectId.isValid(id)))];
  const [people, companies, settings, claims, money] = await Promise.all([
    db.model("Patient").find({ _id: { $in: ids }, hospitalId }).select("name phone age gender UMRNo").lean(),
    db.model("InsuranceCompany").find({ hospitalId }).select("name processingTime").lean(),
    db.model("InsuranceSettings").findOne({ hospitalId }).lean(),
    db.model("InsuranceClaim").find({ hospitalId, caseId: { $in: cases.map((c) => c.caseId) } }).lean(),
    moneyOfCases(db, hospitalId, cases),
  ]);
  const by = (rows, key) => new Map(rows.map((row) => [key(row), row]));
  const person = by(people, (p) => String(p._id));
  const company = by(companies, (c) => String(c._id));
  const claimOf = by(claims, (c) => keyOf(c.source, c.caseId));
  return cases.map((row) => {
    const p = person.get(row.patientRef);
    const insurer = company.get(row.insurance_providerId);
    const claim = claimOf.get(row.id) || null;
    const sums = money.get(row.id);
    return {
      ...row,
      name: p?.name || row.name, phone: p?.phone || "", age: p?.age ?? "", gender: p?.gender || "", UMRNo: p?.UMRNo || row.UMRNo,
      insurance_provider: insurer?.name || row.insurance_provider,
      claim, money: sums,
      ...claimState(claim, sums, {
        source: row.source, admitted: row.admitted,
        processingTime: insurer?.processingTime || settings?.defaultProcessingTime || DEFAULT_SETTINGS.defaultProcessingTime,
      }),
    };
  });
}

async function insuredCases(req, source, more = {}) {
  const filter = { paymentMethod: "Insurance", ...more };
  const [stays, visits] = await Promise.all([
    source === "op" ? [] : req.tenantDb.model("IPAdmission").find(scopeOf(req, { ...filter })).select(STAY_FIELDS).lean(),
    source === "ip" ? [] : req.tenantDb.model("Prescription").find(scopeOf(req, { ...filter })).select(VISIT_FIELDS).lean(),
  ]);
  return [...stays.map((s) => toCase("IP", s)), ...visits.filter((v) => v.prescriptionId).map((v) => toCase("OP", v))];
}

/**
 * Insured visits and stays with their claims. `counts` and `totals` cover
 * everything found, before the status filter and the page.
 */
router.get("/", handle(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const search = text(req.query.search, 100).toLowerCase();
  const company = text(req.query.insuranceProviderId, 40);
  const show = text(req.query.show, 20);
  const minDays = parseInt(req.query.minDaysAdmitted, 10);
  const maxDays = parseInt(req.query.maxDaysAdmitted, 10);

  let rows = await insuredCases(
    req,
    String(req.query.source || "all").toLowerCase(),
    company ? { insurance_providerId: company } : {},
  );
  if (req.query.status === "admitted") rows = rows.filter((r) => r.admitted);
  rows = await describe(req, rows);
  if (search) {
    rows = rows.filter((r) =>
      [r.name, r.UMRNo, r.phone, r.ipNumber, r.prescriptionId, r.policy_number, r.claim?.claimNo, r.claim?.approvalNo]
        .some((v) => String(v || "").toLowerCase().includes(search)));
  }
  if (Number.isFinite(minDays)) rows = rows.filter((r) => r.daysAdmitted >= minDays);
  if (Number.isFinite(maxDays)) rows = rows.filter((r) => r.daysAdmitted <= maxDays);

  const counts = {}, totals = { billed: 0, received: 0, refused: 0, due: 0, longStay: 0, action: 0, approved: 0 };
  for (const row of rows) {
    counts[row.status] = (counts[row.status] || 0) + 1;
    for (const key of ["billed", "received", "refused", "due"]) totals[key] = round(totals[key] + row.money[key]);
    if (row.next) totals.action += 1;
    if (row.daysAdmitted > 30) totals.longStay += 1;
    if (row.status === "approved") totals.approved = round(totals.approved + row.claim.approvedAmount);
  }
  if (show === "action") rows = rows.filter((r) => r.next);
  else if (show) rows = rows.filter((r) => r.status === show);

  rows.sort((a, b) => b.day.localeCompare(a.day) || b.id.localeCompare(a.id));
  const total = rows.length;
  res.json({
    cases: rows.slice((page - 1) * limit, page * limit),
    counts, totals,
    pagination: {
      currentPage: page, totalPages: Math.max(1, Math.ceil(total / limit)), totalItems: total,
      itemsPerPage: limit, hasNextPage: page * limit < total, hasPrevPage: page > 1,
    },
  });
}));

/** What was billed to insurers in a period, and all that is still to come. */
router.get("/report", handle(async (req, res) => {
  const { startDate, endDate } = req.query;
  if (!isDay(startDate) || !isDay(endDate) || endDate < startDate) throw refuse(400, "Choose a valid date range");
  const db = req.tenantDb, { hospitalId } = req, scope = scopeOf(req);
  const [finals, visits, open, companies] = await Promise.all([
    db.model("AdvanceReceipt").find({ ...scope, receiptType: "Final Bill", insurance: { $gt: 0 } }).lean(),
    visitBills(db, scope),
    openDues(db, scope),
    db.model("InsuranceCompany").find({ hospitalId }).select("name").lean(),
  ]);
  const inPeriod = (day) => day >= startDate && day <= endDate;
  const bills = [
    ...finals.map((doc) => ({ ...finalBillMoney(doc), doc })),
    ...visits.map(([, doc, money]) => ({ ...money, doc })),
  ].filter((b) => b.billed > 0 && inPeriod(b.day));
  const waiting = open.filter((r) => r.group === "insurance" && !r.inHospital);

  const list = [...bills.map((b) => b.doc), ...waiting];
  const stayIds = [...new Set(list.map((d) => String(d.admissionId || "")).filter((id) => mongoose.Types.ObjectId.isValid(id)))];
  const visitIds = [...new Set(list.map((d) => String(d.prescriptionId || "")).filter(Boolean))];
  const [stays, rx, claims] = await Promise.all([
    db.model("IPAdmission").find({ hospitalId, _id: { $in: stayIds } }).select("insurance_providerId insurance_provider").lean(),
    db.model("Prescription").find({ hospitalId, prescriptionId: { $in: visitIds } }).select("prescriptionId insurance_providerId insurance_provider").lean(),
    db.model("InsuranceClaim").find({ hospitalId, caseId: { $in: [...stayIds, ...visitIds] } }).select("source caseId claimNo submittedOn companyId companyName").lean(),
  ]);
  const cover = new Map([
    ...stays.map((s) => [keyOf("IP", s._id), s]),
    ...rx.map((v) => [keyOf("OP", v.prescriptionId), v]),
  ]);
  const claimOf = new Map(claims.map((c) => [keyOf(c.source, c.caseId), c]));
  const names = new Map(companies.map((c) => [String(c._id), c.name]));
  const caseKey = (d) => (d.admissionId ? keyOf("IP", d.admissionId) : keyOf("OP", d.prescriptionId));
  const insurerOf = (d) => {
    const c = cover.get(caseKey(d)), claim = claimOf.get(caseKey(d));
    const id = String(c?.insurance_providerId || claim?.companyId || "");
    return names.get(id) || c?.insurance_provider || claim?.companyName || "Insurer not given";
  };

  const groups = new Map();
  const group = (company) => {
    if (!groups.has(company)) groups.set(company, { company, bills: 0, billed: 0, received: 0, refused: 0, due: 0, days: [] });
    return groups.get(company);
  };
  const rows = bills.map(({ doc, ...bill }) => {
    const company = insurerOf(doc);
    const claim = claimOf.get(caseKey(doc));
    const g = group(company);
    g.bills += 1;
    for (const key of ["billed", "received", "refused", "due"]) g[key] = round(g[key] + bill[key]);
    if (bill.due <= 0 && bill.paidOn) g.days.push(Math.max(daysBetween(claim?.submittedOn || bill.day, bill.paidOn), 0));
    return { ...bill, company, party: doc.patientName || doc.patientId, patientId: doc.patientId, claimNo: claim?.claimNo || "" };
  }).sort((a, b) => a.day.localeCompare(b.day));

  const today = localYmd();
  const AGES = [["d30", 30], ["d60", 60], ["d90", 90], ["older", Infinity]];
  const ageing = new Map();
  for (const row of waiting) {
    const company = insurerOf(row);
    if (!ageing.has(company)) ageing.set(company, { company, d30: 0, d60: 0, d90: 0, older: 0, total: 0 });
    const line = ageing.get(company);
    const [key] = AGES.find(([, max]) => daysBetween(row.day, today) <= max);
    line[key] = round(line[key] + row.due);
    line.total = round(line.total + row.due);
  }
  const most = (key) => (a, b) => b[key] - a[key] || a.company.localeCompare(b.company);
  res.json({
    companies: [...groups.values()].map(({ days, ...g }) => ({
      ...g, daysToPay: days.length ? Math.round(days.reduce((s, d) => s + d, 0) / days.length) : null,
    })).sort(most("billed")),
    ageing: [...ageing.values()].sort(most("total")),
    rows,
  });
}));

async function findCase(req) {
  const source = String(req.params.source).toUpperCase(), id = String(req.params.id);
  if (!["IP", "OP"].includes(source)) throw refuse(404, "This visit or stay was not found");
  const row = source === "IP"
    ? mongoose.Types.ObjectId.isValid(id) && (await req.tenantDb.model("IPAdmission").findOne(scopeOf(req, { _id: id })).select(STAY_FIELDS).lean())
    : await req.tenantDb.model("Prescription").findOne(scopeOf(req, { prescriptionId: id })).select(VISIT_FIELDS).lean();
  if (!row) throw refuse(404, "This visit or stay was not found");
  if (row.paymentMethod !== "Insurance") throw refuse(409, "This visit or stay is not marked as insured");
  const [full] = await describe(req, [toCase(source, row)]);
  const settings = { ...DEFAULT_SETTINGS, ...(await req.tenantDb.model("InsuranceSettings").findOne({ hospitalId: req.hospitalId }).lean()) };
  return { full, settings };
}

/** The papers the hospital asks for, and those already collected. */
function documentList(claim, settings) {
  const have = new Map((claim?.documents || []).map((d) => [d.name, d]));
  const named = [
    ...settings.requiredDocuments.map((name) => ({ name, required: true })),
    ...settings.optionalDocuments.map((name) => ({ name, required: false })),
  ];
  const extra = [...have.keys()].filter((name) => !named.some((d) => d.name === name)).map((name) => ({ name, required: false }));
  return [...named, ...extra].map((d) => ({ ...d, received: have.has(d.name), by: have.get(d.name)?.by || "", at: have.get(d.name)?.at || null }));
}

const present = ({ full, settings }) => ({
  ...full, documents: documentList(full.claim, settings), requirePolicyNumber: settings.requirePolicyNumber,
});

router.get("/:source/:id", handle(async (req, res) => res.json(present(await findCase(req)))));

const BEFORE_SENDING = ["", "requested", "approved", "query", "rejected", "cancelled"];

/** One step of a claim: which stages it may follow, and what it changes. */
const STEPS = {
  request: {
    from: BEFORE_SENDING, amount: "the amount asked for",
    set: ({ amount }) => ({ stage: "requested", requestedAmount: amount }),
  },
  approve: {
    from: ["", "requested", "approved", "query", "rejected"], amount: "the amount approved",
    set: ({ amount, reference }) => ({ stage: "approved", approvedAmount: amount, approvalNo: reference }),
  },
  query: { from: ["requested", "approved", "submitted"], note: "what the insurer asked", set: () => ({ stage: "query" }) },
  answer: {
    from: ["query"], note: "what was answered",
    set: (_, claim) => ({ stage: claim.submittedOn ? "submitted" : claim.approvedAmount > 0 ? "approved" : "requested" }),
  },
  reject: { from: ["requested", "approved", "query", "submitted"], note: "the reason given", set: () => ({ stage: "rejected", approvedAmount: 0 }) },
  submit: {
    from: [...BEFORE_SENDING, "submitted"].filter((s) => s !== "cancelled"),
    set: ({ day, reference }, claim, money) => ({ stage: "submitted", submittedOn: day, submissionRef: reference, submittedAmount: money.billed }),
  },
  cancel: { from: ["requested", "approved", "query", "rejected", "submitted"], note: "why it is cancelled", set: () => ({ stage: "cancelled", approvedAmount: 0, submittedOn: "", submissionRef: "", submittedAmount: 0 }) },
};

router.post("/:source/:id/claim", handle(async (req, res) => {
  const { action } = req.body || {};
  const step = Object.hasOwn(STEPS, String(action)) ? STEPS[action] : null;
  if (!step) throw refuse(400, "Choose what happened with the claim");
  const { full, settings } = await findCase(req);
  const { claim, money } = full;
  // Papers ticked before the claim was started come with its first step.
  const papers = documentList(claim, settings);
  const ticked = papers.filter((d) => !d.received && Array.isArray(req.body.documents) && req.body.documents.includes(d.name));
  const today = localYmd();
  const entry = {
    amount: round(Number(req.body.amount) || 0), reference: text(req.body.reference, 100),
    note: text(req.body.note), day: req.body.date || today,
  };
  if (!step.from.includes(claim?.stage || "")) throw refuse(409, "The claim has moved on. Reload to see where it stands");
  if (full.status === "settled") throw refuse(409, "This claim is already settled");
  if (step.amount && !(entry.amount > 0)) throw refuse(400, `Enter ${step.amount}`);
  if (step.note && !entry.note) throw refuse(400, `Write ${step.note}`);
  if (!isDay(entry.day) || entry.day > today) throw refuse(400, "The date cannot be in the future");
  if (["request", "approve", "submit"].includes(action)) {
    if (!full.insurance_providerId) throw refuse(400, "Choose the insurance company on the patient's profile first");
    if (settings.requirePolicyNumber && !full.policy_number) throw refuse(400, "Add the policy number on the patient's profile first");
  }
  if (action === "submit") {
    if (!(money.billed > 0)) {
      throw refuse(409, full.source === "IP"
        ? "Make the final bill first. The claim is sent for the amount on it"
        : "No bill of this visit is charged to the insurer yet");
    }
    if (entry.day < money.billedOn) throw refuse(400, "The date is before the bill");
    const missing = papers.filter((d) => d.required && !d.received && !ticked.includes(d)).map((d) => d.name);
    if (missing.length) throw refuse(409, `Still to collect: ${missing.join(", ")}`);
    entry.amount = money.billed;
  }
  if (action === "cancel" && money.received + money.refused > 0) throw refuse(409, "The insurer has already paid on this claim");

  const Claim = req.tenantDb.model("InsuranceClaim");
  const values = {
    ...step.set(entry, claim || {}, money),
    patientId: full.UMRNo, companyId: full.insurance_providerId, companyName: full.insurance_provider, policyNumber: full.policy_number,
  };
  const by = await staffName(req), at = new Date();
  if (ticked.length) values.documents = [...(claim?.documents || []), ...ticked.map((d) => ({ name: d.name, by, at }))];
  await save(req, Claim, full, claim, values, { action, ...entry, by, at });
  res.status(claim ? 200 : 201).json(present(await findCase(req)));
}));

/** Writes one step; two people cannot both take the same one. */
async function save(req, Claim, full, claim, values, history) {
  if (claim) {
    const done = await Claim.updateOne(
      { _id: claim._id, stage: claim.stage, [`history.${claim.history.length}`]: { $exists: false } },
      { $set: values, $push: { history } },
    );
    if (!done.modifiedCount) throw refuse(409, "Someone else just changed this claim. Reload and try again");
    return;
  }
  const fresh = new Claim({
    ...values, history: [history], hospitalId: req.hospitalId, source: full.source, caseId: full.caseId,
    ...(full.branchId ? { branchId: full.branchId } : {}),
  });
  try {
    await saveNumbered(req.tenantDb, fresh, new Date(), { prefix: "CLM", counter: "insurance-claim", field: "claimNo" });
  } catch (error) {
    if (error.code === 11000) throw refuse(409, "Someone else just started this claim. Reload and try again");
    throw error;
  }
}

/** Tick or untick a paper of a claim already started. */
router.put("/:source/:id/documents", handle(async (req, res) => {
  const { full, settings } = await findCase(req);
  const name = text(req.body?.name, 100);
  const known = documentList(full.claim, settings).find((d) => d.name === name);
  if (!known) throw refuse(400, "Choose a document from the list");
  if (!full.claim) throw refuse(409, "Start the claim first");
  const Claim = req.tenantDb.model("InsuranceClaim");
  if (req.body.received) {
    await Claim.updateOne(
      { _id: full.claim._id, "documents.name": { $ne: name } },
      { $push: { documents: { name, by: await staffName(req), at: new Date() } } },
    );
  } else {
    await Claim.updateOne({ _id: full.claim._id }, { $pull: { documents: { name } } });
  }
  res.json(present(await findCase(req)));
}));

module.exports = router;
