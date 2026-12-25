const { isDeepStrictEqual } = require("util");
const { rangeStart, rangeEnd } = require("../utils/localDate");
const { byIdOr } = require("../utils/reference");
const { escapeRegex } = require("../utils/text");
const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { applyBranchFilter } = require("../utils/branchScope");
const { raisedBy } = require("../utils/staffName");
const { amountProblem } = require("../utils/billAmounts");
const {
  billLines, billMoney, claimOrders, finalBillFor, ordersToBill, releaseOrders, showBilled, stayFor,
} = require("../utils/serviceBills");
const { handle, refuse } = require("../utils/routeHelpers");
const { saveNumbered } = require("../utils/pharmacyBillNo");
const { cancelBill } = require("../utils/cancelBill");
const { recordPayment } = require("./accounts");

applyTenantEntitlements(router, { moduleKey: "clinical" });

/** Totals of every bill the filters match, not only the page on screen. */
async function totalsOf(Action, query) {
  const total = { $ifNull: ["$totalAmount", 0] };
  const later = { $sum: "$payments.amount" };
  const when = (condition, amount) => ({ $sum: { $cond: [condition, amount, 0] } });
  const live = { $eq: [{ $ifNull: ["$cancelledAt", null] }, null] };
  const paid = { $eq: ["$paymentStatus", "Paid"] };
  const onStay = { $gt: [{ $ifNull: ["$admissionId", ""] }, ""] };
  const owed = { $max: [{ $subtract: [total, later] }, 0] };
  const due = { $and: [live, { $eq: ["$paymentStatus", "Due"] }] };
  const [row] = await Action.aggregate([
    { $match: Action.find(query).cast(Action) },
    {
      $group: {
        _id: null,
        bills: when(live, 1),
        billed: when(live, total),
        received: when(live, { $cond: [paid, total, later] }),
        due: when({ $and: [due, { $not: [onStay] }] }, owed),
        onStay: when({ $and: [due, onStay] }, owed),
        insurance: when({ $and: [live, { $eq: ["$paymentStatus", "Pending Insurance Payment"] }] }, owed),
        cancelled: when({ $not: [live] }, 1),
      },
    },
  ]);
  const { _id, ...totals } = row || { bills: 0, billed: 0, received: 0, due: 0, onStay: 0, insurance: 0, cancelled: 0 };
  return totals;
}

const within = (value, low, high, otherwise) => {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) ? Math.min(Math.max(number, low), high) : otherwise;
};

// Get all actions with pagination support
router.get("/", async (req, res) => {
  try {
    const Action = req.tenantDb.model("Action");

    const {
      page = 1,
      limit = 20,
      search = "",
      type = "",
      status = "",
      patientId = "",
      doctorId = "",
      startDate = "",
      endDate = "",
    } = req.query;

    // Build query
    const query = { hospitalId: req.hospitalId };
    // One patient's bills are shown from every branch; lists follow the branch.
    if (!patientId) applyBranchFilter(req, query);

    // Filter by type
    if (type) {
      query.type = type;
    }

    if (status) {
      // A due bill of a stay is paid at discharge, not collected on its own.
      query.paymentStatus = status === "On stay bill" ? "Due" : status;
      if (status === "Due") query.admissionId = { $in: [null, ""] };
      if (status === "On stay bill") query.admissionId = { $nin: [null, ""] };
    }

    // Filter by patient ID
    if (patientId) {
      query.patientId = patientId;
    }

    // Filter by doctor ID
    if (doctorId) {
      query["doctorData.id"] = String(doctorId);
    }

    // Filter by date range
    if ([startDate, endDate].some((d) => d && Number.isNaN(rangeStart(d).getTime()))) {
      return res.status(400).json({ message: "Choose a valid start and end date" });
    }
    if (startDate || endDate) {
      query.createdAt = {
        ...(startDate ? { $gte: rangeStart(startDate) } : {}),
        ...(endDate ? { $lte: rangeEnd(endDate) } : {}),
      };
    }

    // Search filter
    const wanted = String(search).trim();
    if (wanted.length >= 2) {
      const like = { $regex: escapeRegex(wanted), $options: "i" };
      query.$or = ["receiptId", "patientId", "patientName", "patientPhone", "items.name", "doctorData.name"].map(
        (field) => ({ [field]: like }),
      );
    }

    // Calculate pagination
    const pageNum = within(page, 1, 1e6, 1);
    const limitNum = within(limit, 1, 1000, 20);
    const skip = (pageNum - 1) * limitNum;

    const [total, actions, totals] = await Promise.all([
      Action.countDocuments(query),
      Action.find(query).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limitNum),
      req.query.totals ? totalsOf(Action, query) : undefined,
    ]);

    res.json({
      actions: actions,
      totals,
      pagination: {
        currentPage: pageNum,
        totalPages: Math.ceil(total / limitNum),
        totalItems: total,
        itemsPerPage: limitNum,
        hasNextPage: pageNum < Math.ceil(total / limitNum),
        hasPrevPage: pageNum > 1,
      },
    });
  } catch (error) {
    console.error("Service bills:", error.message);
    res.status(500).json({ message: "The bills could not be loaded. Try again." });
  }
});

// Get actions by date range
router.get("/date-range", async (req, res) => {
  try {
    const Action = req.tenantDb.model("Action");
    const { startDate, endDate } = req.query;
    if ([startDate, endDate].some((d) => Number.isNaN(Date.parse(d)))) {
      return res.status(400).json({ message: "Choose a valid start and end date" });
    }
    const actions = await Action.find({
      date: {
        $gte: rangeStart(startDate),
        $lte: rangeEnd(endDate),
      },
      hospitalId: req.hospitalId,
    });
    res.json(actions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get action by ID
router.get("/:id", async (req, res) => {
  try {
    const Action = req.tenantDb.model("Action");
    const action = await Action.findOne(byIdOr("id", req.params.id, req.hospitalId));
    if (!action) {
      return res.status(404).json({ message: "Action not found" });
    }
    res.json(action);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

/** The doctor's orders for this patient that are on no bill yet, and the stay they belong to. */
router.get("/to-bill/:umr", handle("The doctor's orders could not be loaded.", async (req, res) => {
  const patient = await req.tenantDb.model("Patient").findOne({ UMRNo: req.params.umr, hospitalId: req.hospitalId }).lean();
  if (!patient) throw refuse(404, "Patient not found");
  const stay = await stayFor(req.tenantDb, req.hospitalId, patient);
  res.json({
    orders: await ordersToBill(req.tenantDb, req.hospitalId, stay?.procedures),
    stay: stay ? { _id: stay._id, ipNumber: stay.ipNumber, wardName: stay.wardName, bed: stay.selectedBed } : null,
  });
}));

/** The doctor a bill is for, as the staff list names them. */
async function billDoctor(req, sent) {
  const id = String(sent?.id || "").trim();
  const name = String(sent?.name || "").trim();
  if (!id) return name ? { name } : {};
  const doctor = await req.tenantDb.model("Staff").findOne({ id, hospitalId: req.hospitalId }).select("name specialization").lean();
  return { id, name: doctor?.name || name, ...(doctor?.specialization ? { specialization: doctor.specialization } : {}) };
}

// Create new action
router.post("/", handle("The bill could not be saved.", async (req, res) => {
  const db = req.tenantDb;
  const { hospitalId } = req;
  const body = req.body || {};
  const Action = db.model("Action");
  const requestId = body.requestId ? String(body.requestId).slice(0, 100) : undefined;
  const already = requestId && (await Action.findOne({ hospitalId, requestId }));
  // The same save sent twice, e.g. after the connection dropped, is one bill.
  if (already) return res.json(already);

  const problem = amountProblem(body);
  if (problem) throw refuse(400, problem);
  const patient = body.patientId
    ? await db.model("Patient").findOne({ UMRNo: String(body.patientId), hospitalId }).lean()
    : null;
  if (!patient) throw refuse(400, "Choose the patient again. This one was not found");
  const items = await billLines(db, hospitalId, body.items);
  const money = billMoney(body, items);
  const stay = await stayFor(db, hospitalId, patient, body.admissionId);
  if (stay && (await finalBillFor(db, hospitalId, stay))) {
    throw refuse(409, "The final bill of this stay is already made, so nothing can be added to it");
  }
  if (money.paymentType === "Insurance" && stay?.paymentMethod !== "Insurance") {
    throw refuse(400, "This patient has no insurance. Choose how the bill is paid");
  }

  const action = new Action({
    hospitalId, requestId, type: "action",
    patientId: patient.UMRNo, patientName: patient.name, patientPhone: patient.phone,
    visitType: stay ? "IP" : "OP",
    admissionId: stay ? String(stay._id) : null,
    prescriptionId: !stay && body.prescriptionId ? String(body.prescriptionId) : null,
    items, doctorData: await billDoctor(req, body.doctorData),
    baseTotalAmount: money.base, discount: money.discount, totalAmount: money.total,
    paymentType: money.paymentType, paymentStatus: money.paymentStatus, paymentSplit: money.paymentSplit,
    modifiedBy: await raisedBy(req),
  });
  let saved;
  try {
    await claimOrders(db, stay, action);
    saved = await saveNumbered(db, action, new Date(), { prefix: "SRV", counter: "service-bill" });
  } catch (error) {
    await releaseOrders(db, hospitalId, action._id);
    if (error.code === 11000 && requestId) {
      const other = await Action.findOne({ hospitalId, requestId });
      if (other) return res.json(other);
    }
    throw error;
  }
  if (items.some((item) => item.order)) {
    // The bill stands even if this mark fails; the claim above still blocks a second one.
    await showBilled(db, stay, saved, money.paymentStatus === "Paid" ? "Paid" : "Billed").catch((error) =>
      console.error("Bill saved, but its orders were not marked:", error.message),
    );
  }
  res.status(201).json(saved);
}));

const MONEY_FIELDS = ["items", "totalAmount", "baseTotalAmount", "discount", "paymentStatus", "paymentType", "paymentSplit", "patientId", "admissionId", "createdAt"];

// A saved bill keeps its services and amounts: a wrong one is cancelled and made again.
router.put("/:id", handle("The bill could not be changed.", async (req, res) => {
  const Action = req.tenantDb.model("Action");
  const bill = await Action.findOne({ ...byIdOr("receiptId", req.params.id, req.hospitalId), cancelledAt: null });
  if (!bill) throw refuse(404, "Bill not found");
  const now = JSON.parse(JSON.stringify(bill));
  if (MONEY_FIELDS.some((field) => req.body?.[field] !== undefined && !isDeepStrictEqual(req.body[field], now[field]))) {
    throw refuse(409, "A saved bill cannot be changed. Cancel it and make a new one");
  }
  if (req.body?.doctorData) {
    bill.doctorData = await billDoctor(req, req.body.doctorData);
    await bill.save();
  }
  res.json(bill);
}));

router.post("/:id/cancel", cancelBill("action"));

/** Balance of a due bill, collected at the front desk. */
router.post("/:id/payments", (req, res) => {
  req.body = { ...req.body, source: "action", id: req.params.id };
  return recordPayment(req, res);
});

// Delete action
router.delete("/:id", async (req, res) => {
  try {
    const Action = req.tenantDb.model("Action");
    const action = await Action.findOneAndDelete(byIdOr("id", req.params.id, req.hospitalId));
    if (!action) {
      return res.status(404).json({ message: "Action not found" });
    }
    res.json({ message: "Action deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get actions by patient ID
router.get("/patient/:patientId", async (req, res) => {
  try {
    const Action = req.tenantDb.model("Action");
    const actions = await Action.find({
      patientId: req.params.patientId,
      hospitalId: req.hospitalId,
    });
    res.json(actions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get actions by doctor ID
router.get("/doctor/:doctorId", async (req, res) => {
  try {
    const Action = req.tenantDb.model("Action");
    const actions = await Action.find({
      doctorId: req.params.doctorId,
      hospitalId: req.hospitalId,
    });
    res.json(actions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get actions by type
router.get("/type/:type", async (req, res) => {
  try {
    const Action = req.tenantDb.model("Action");
    const actions = await Action.find({
      type: req.params.type,
      hospitalId: req.hospitalId,
    });
    res.json(actions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get actions by status
router.get("/status/:status", async (req, res) => {
  try {
    const Action = req.tenantDb.model("Action");
    const actions = await Action.find({
      status: req.params.status,
      hospitalId: req.hospitalId,
    });
    res.json(actions);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
