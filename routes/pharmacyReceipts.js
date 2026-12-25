const { byIdOr } = require("../utils/reference");
const { escapeRegex } = require("../utils/text");
const express = require("express");
const { writeAuditLog } = require("../utils/auditLog");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { applyBranchFilter, branchFilter, hasBranch, stockScope, followBranch } = require("../utils/branchScope");

const { claimReturn, saleLines, purchaseLines } = require("../utils/returnGuard");
const { moveStock, stockMovesFor } = require("../utils/pharmacyStock");
const MasterMedicine = require("../models/MasterMedicine");
const { outstanding, round } = require("../utils/billBalance");
const { rangeStart, rangeEnd } = require("../utils/localDate");
const { buildPharmacyReport } = require("../utils/pharmacyReport");
const { raisedBy, staffName } = require("../utils/staffName");
const { SERIES, saveNumbered } = require("../utils/pharmacyBillNo");
const { rejectClinicalBilling } = require("../utils/clinicalMode");

applyTenantEntitlements(router, { moduleKey: "pharmacy" });
router.use(rejectClinicalBilling);

// Get all pharmacy receipts with pagination support
router.get("/", async (req, res) => {
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");

    const {
      page = 1,
      limit = 20,
      search = "",
      type = "",
      status = "",
      patientId = "",
      startDate = "",
      endDate = "",
    } = req.query;

    // Build query
    const query = { hospitalId: req.hospitalId };
    // Patient-centric lookups stay hospital-wide; location lists follow the branch.
    if (!patientId) applyBranchFilter(req, query);

    // Filter by type (supports single type or comma-separated multiple types)
    if (type) {
      if (type.includes(",")) {
        // Multiple types - use $in operator
        query.type = { $in: type.split(",").map((t) => t.trim()) };
      } else {
        // Single type
        query.type = type;
      }
    }

    // Filter by status
    if (status) {
      query.status = status;
    }

    // Filter by patient ID
    if (patientId) {
      query.patientId = patientId;
    }

    if (req.query.doctorId) {
      query["doctorData.id"] = String(req.query.doctorId);
    }

    // Filter by date range
    if (startDate && endDate) {
      query.createdAt = {
        $gte: rangeStart(startDate),
        $lte: rangeEnd(endDate),
      };
    } else if (startDate) {
      query.createdAt = { $gte: rangeStart(startDate) };
    } else if (endDate) {
      query.createdAt = { $lte: rangeEnd(endDate) };
    }

    // Bills with money still owed
    if (req.query.unpaid === "true") {
      query.paymentStatus = { $nin: ["Paid", null] };
      query.type = { $in: ["pharmacy-sale", "pharmacy-purchase"].filter((t) => !type || type.split(",").includes(t)) };
    }

    // Search filter
    if (search && search.length >= 2) {
      query.$or = [
        { receiptId: { $regex: escapeRegex(search), $options: "i" } },
        { patientId: { $regex: escapeRegex(search), $options: "i" } },
        { patientName: { $regex: escapeRegex(search), $options: "i" } },
        { patientPhone: { $regex: escapeRegex(search), $options: "i" } },
        { "items.description": { $regex: escapeRegex(search), $options: "i" } },
        { "items.itemDesc": { $regex: escapeRegex(search), $options: "i" } },
        { "items.item_code": { $regex: escapeRegex(search), $options: "i" } },
        { "items.generic_name": { $regex: escapeRegex(search), $options: "i" } },
        // Purchase bill specific search fields
        { "vendorData.vendorName": { $regex: escapeRegex(search), $options: "i" } },
        { "vendorData.mobile": { $regex: escapeRegex(search), $options: "i" } },
        { "vendorData.invoiceNo": { $regex: escapeRegex(search), $options: "i" } },
        { "items.code": { $regex: escapeRegex(search), $options: "i" } },
        { "items.quantity": { $regex: escapeRegex(search), $options: "i" } },
      ];
    }

    // Calculate pagination
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    // Get total count
    const total = await PharmacyReceipt.countDocuments(query);

    // Get paginated receipts
    const receipts = await PharmacyReceipt.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    res.json({
      receipts: receipts,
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
    res.status(500).json({ message: error.message });
  }
});

/** Amounts and expiry dates a bill can never have. */
function billProblem(bill) {
  const negative = ["totalAmount", "baseTotalAmount", "discount"].some(
    (key) => bill[key] !== undefined && Number(bill[key]) < 0,
  );
  if (negative) return "Bill amounts cannot be negative";
  if (bill.type !== "pharmacy-sale") return null;
  if (Number(bill.discount) > Number(bill.baseTotalAmount ?? bill.totalAmount) + Number(bill.discount || 0)) {
    return "Discount is larger than the bill";
  }
  const now = Date.now();
  for (const item of bill.items || []) {
    for (const batch of item?.batches || []) {
      if (Number(batch.quantity) < 0) return "Quantity cannot be negative";
      const expiry = Date.parse(batch.expiry_date);
      if (Number.isFinite(expiry) && expiry + 86_400_000 < now) {
        return `Batch ${batch.batch_no || ""} of ${item.item_code || "this item"} has expired`;
      }
    }
  }
  return null;
}

/** The total must follow from the lines (selling and returning screens send both). */
function totalProblem(bill) {
  if (!["pharmacy-sale", "pharmacy-sale-return"].includes(bill.type)) return null;
  const lines = (bill.items || []).flatMap((i) => i.batches || []);
  const gross = lines.reduce((sum, b) => sum + (Number(b.bill_amount) || 0), 0);
  const wrongLine = lines.some(
    (b) => Math.abs((Number(b.mrp) || 0) * (Number(b.quantity) || 0) - (Number(b.bill_amount) || 0)) > 0.05,
  );
  const expected = gross - (Number(bill.discount) || 0);
  if (wrongLine || Math.abs(expected - Number(bill.totalAmount)) > 1) {
    return "The bill total does not match its items. Reload the page and try again";
  }
  return null;
}

/** New stock needs what a later sale depends on. */
function purchaseProblem(bill) {
  if (bill.type !== "pharmacy-purchase") return null;
  for (const i of bill.items || []) {
    const name = i.itemDesc || i.itemId || "an item";
    if (!i.itemId) return "Every line needs a medicine";
    if (!i.batchNo) return `Batch number is missing for ${name}`;
    if (!Number.isFinite(Date.parse(i.expiryDate))) return `Expiry date is missing for ${name}`;
    if (!(Number(i.totalQty) > 0)) return `Quantity is missing for ${name}`;
    if (!(Number(i.unitMRP) > 0)) return `MRP is missing for ${name}`;
  }
  return null;
}

// Create new pharmacy receipt
const RETURN_RULES = {
  "pharmacy-sale-return": { originalType: "pharmacy-sale", toLines: saleLines },
  "pharmacy-purchase-return": { originalType: "pharmacy-purchase", toLines: purchaseLines },
};

router.post("/", async (req, res) => {
  let undoClaim = null;
  let undoStock = null;
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");
    // Running totals and the bill date are server-owned; never accept them.
    const { returnedQty, returnVersion, returnedAmount, createdAt, updatedAt, payments, setOff, moveStock: movesStock, expense, requestId, ...body } = req.body;
    // The server numbers every bill raised on a billing screen; what the
    // screen sends only tells a repeated request from a new one.
    const numbered = Boolean(movesStock && SERIES[body.type]);
    if (numbered) {
      body.requestId = String(requestId || body.receiptId || "") || undefined;
      delete body.receiptId;
    }
    const problem = billProblem(body) || (movesStock ? totalProblem(body) || purchaseProblem(body) : null);
    if (problem) return res.status(400).json({ message: problem });
    body.modifiedBy = await raisedBy(req);
    if (
      body.requestId &&
      (await PharmacyReceipt.exists({ hospitalId: req.hospitalId, requestId: body.requestId }))
    ) {
      return res.status(409).json({ message: "This bill has already been saved." });
    }
    if (body.receiptId && (await PharmacyReceipt.exists({ hospitalId: req.hospitalId, receiptId: body.receiptId }))) {
      return res.status(409).json({ message: "This bill has already been saved." });
    }
    const supplierInvoice = String(body.vendorData?.invoiceNo || "").trim();
    if (
      body.type === "pharmacy-purchase" &&
      supplierInvoice &&
      (await PharmacyReceipt.exists({
        hospitalId: req.hospitalId,
        type: body.type,
        "vendorData.invoiceNo": supplierInvoice,
        "vendorData.vendorName": body.vendorData.vendorName,
      }))
    ) {
      return res.status(409).json({
        message: `Invoice ${supplierInvoice} from this vendor is already entered.`,
      });
    }
    const rule = RETURN_RULES[body.type];
    let returned = null;
    if (rule) {
      // Goods back on an unpaid bill reduce what is owed before any money moves.
      const original = await PharmacyReceipt.findOne({
        hospitalId: req.hospitalId, receiptId: String(body.originalReceiptId || ""), type: rule.originalType,
      }).lean();
      returned = original;
      followBranch(req, original);
      body.setOff = Math.min(outstanding(original), round(body.refundAmount ?? body.totalAmount ?? 0) || 0);
      undoClaim = await claimReturn({
        Model: PharmacyReceipt,
        hospitalId: req.hospitalId,
        originalReceiptId: body.originalReceiptId,
        items: body.items,
        amount: body.refundAmount ?? body.totalAmount,
        ...rule,
      });
    }
    // The bill and its stock change together, or neither does.
    if (movesStock) {
      const moves = stockMovesFor(body);
      if (!moves) return res.status(400).json({ message: "This bill type does not move stock" });
      if (body.type === "pharmacy-purchase") {
        // A medicine bought for the first time keeps its link to the catalogue.
        const known = await MasterMedicine.find({ item_code: { $in: moves.map((m) => m.item_code) } }).lean();
        for (const move of moves) {
          const m = known.find((k) => k.item_code === move.item_code);
          if (!m) continue;
          move.create = {
            ...move.create, medicineId: m._id, generic_name: m.generic_name, generic_name2: m.generic_name2,
            manufacturer: m.manufacturer, pack: m.pack, type: m.type, hsn_code: m.hsn_code,
            description: m.description || move.create.description,
          };
        }
      }
      const { filter, where } = await stockScope(req, hasBranch(req) ? null : returned);
      undoStock = await moveStock(
        req.tenantDb.model("PharmacyInventory"),
        filter,
        moves,
        where,
      );
    }
    const receipt = new PharmacyReceipt({
      ...body,
      hospitalId: req.hospitalId,
    });
    const newReceipt = numbered
      ? await saveNumbered(req.tenantDb, receipt)
      : await receipt.save();
    // Stock used up inside the hospital is a cost, at what was paid for it.
    if (movesStock && body.type === "internal-transfors-receipt" && expense) {
      const amount = (body.items || [])
        .flatMap((i) => i.batches || [])
        .reduce((sum, b) => sum + (Number(b.purchase_price) || 0) * (Number(b.quantity) || 0), 0);
      await req.tenantDb.model("Expense").create({
        hospitalId: req.hospitalId,
        category: String(expense.category || "supplies"),
        amount: Math.round(amount * 100) / 100,
        source: "stock",
        paymentStatus: "Paid",
        description: `Internal transfer — ${body.description || ""}`.trim(),
        remarks: String(expense.remarks || ""),
        createdAtOriginal: new Date().toISOString(),
        modifiedBy: body.modifiedBy,
      }).catch((e) => console.error("Transfer saved, but its expense was not:", e.message));
    }
    res.status(201).json(newReceipt);
  } catch (error) {
    for (const undo of [undoStock, undoClaim]) {
      if (undo) await undo().catch((e) => console.error("Undo after a failed bill did not finish:", e.message));
    }
    if (error.code === 11000) {
      return res.status(409).json({ message: "This bill has already been saved." });
    }
    res.status(error.status || 400).json({ message: error.message });
  }
});

// Sales, purchase, GST and profit figures for a period, plus stock as it is now
router.get("/reports/summary", async (req, res) => {
  try {
    const start = rangeStart(req.query.startDate);
    const end = rangeEnd(req.query.endDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
      return res.status(400).json({ message: "Choose a valid date range" });
    }
    const scope = () => applyBranchFilter(req, { hospitalId: req.hospitalId });
    const [receipts, stock] = await Promise.all([
      req.tenantDb.model("PharmacyReceipt").find({ ...scope(), createdAt: { $gte: start, $lte: end } }).lean(),
      req.tenantDb.model("PharmacyInventory").find({ ...scope(), active: { $ne: false } }).lean(),
    ]);
    res.json(buildPharmacyReport(receipts, stock));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get pharmacy receipts by type
router.get("/type/:type", async (req, res) => {
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");
    const receipts = await PharmacyReceipt.find(
      applyBranchFilter(req, {
        type: req.params.type,
        hospitalId: req.hospitalId,
      }),
    );
    res.json(receipts);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get pharmacy receipts by patient
router.get("/patient/:patientId", async (req, res) => {
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");
    const receipts = await PharmacyReceipt.find({
      patientId: req.params.patientId,
      hospitalId: req.hospitalId,
    });
    res.json(receipts);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get pharmacy receipts by date range
router.get("/date-range", async (req, res) => {
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");
    const { startDate, endDate } = req.query;
    if ([startDate, endDate].some((d) => Number.isNaN(Date.parse(d)))) {
      return res.status(400).json({ message: "Choose a valid start and end date" });
    }
    const receipts = await PharmacyReceipt.find(
      applyBranchFilter(req, {
        createdAt: {
          $gte: rangeStart(startDate),
          $lte: rangeEnd(endDate),
        },
        hospitalId: req.hospitalId,
      }),
    );
    res.json(receipts);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get pharmacy receipts by status
router.get("/status/:status", async (req, res) => {
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");
    const receipts = await PharmacyReceipt.find(
      applyBranchFilter(req, {
        status: req.params.status,
        hospitalId: req.hospitalId,
      }),
    );
    res.json(receipts);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

const PAYMENT_METHODS = ["cash", "UPI", "card", "bank_transfer", "cheque"];

// Record money received on an unpaid sale, or paid to a supplier
router.post("/:id/payments", async (req, res) => {
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");
    const amount = round(req.body.amount);
    if (!(amount > 0)) return res.status(400).json({ message: "Enter an amount above zero" });
    if (!PAYMENT_METHODS.includes(req.body.method)) return res.status(400).json({ message: "Choose how it was paid" });

    const bill = await PharmacyReceipt.findOne(
      applyBranchFilter(req, byIdOr("receiptId", req.params.id, req.hospitalId)),
    ).lean();
    if (!bill) return res.status(404).json({ message: "Pharmacy receipt not found" });
    const left = outstanding(bill);
    if (left <= 0) return res.status(409).json({ message: "Nothing is due on this bill" });
    if (amount > left) return res.status(400).json({ message: `Only ₹${left.toFixed(2)} is due on this bill` });

    // Matches only if no other payment or return got in first.
    const count = (bill.payments || []).length;
    const updated = await PharmacyReceipt.findOneAndUpdate(
      { _id: bill._id, [`payments.${count}`]: { $exists: false }, returnVersion: bill.returnVersion ?? null },
      {
        $push: {
          payments: {
            amount,
            method: req.body.method,
            reference: String(req.body.reference || "").slice(0, 100),
            paidAt: new Date(),
            by: await staffName(req),
          },
        },
        ...(amount >= left ? { $set: { paymentStatus: "Paid" } } : {}),
      },
      { new: true },
    );
    if (!updated) return res.status(409).json({ message: "This bill was just changed by someone else. Reload and try again" });
    res.status(201).json(updated);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Update pharmacy receipt status
router.patch("/:id/status", async (req, res) => {
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");
    const receipt = await PharmacyReceipt.findOneAndUpdate(
      { _id: req.params.id, hospitalId: req.hospitalId },
      { status: req.body.status },
      { new: true },
    );
    if (!receipt) {
      return res.status(404).json({ message: "Pharmacy receipt not found" });
    }
    res.json(receipt);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Get pharmacy receipt by ID (after the literal routes, so they are not shadowed)
router.get("/:id", async (req, res) => {
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");
    const receipt = await PharmacyReceipt.findOne(byIdOr("receiptId", req.params.id, req.hospitalId));
    if (!receipt) {
      return res.status(404).json({ message: "Pharmacy receipt not found" });
    }
    res.json(receipt);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");
    // Identity, dates, items and money are fixed once a bill is raised.
    const {
      hospitalId, _id, receiptId, requestId, type, createdAt, returnedQty, returnVersion, returnedAmount, originalReceiptId,
      items, totalAmount, baseTotalAmount, discount, paid, due, payments, setOff, ...changes
    } = req.body;
    const receipt = await PharmacyReceipt.findOneAndUpdate(
      byIdOr("receiptId", req.params.id, req.hospitalId),
      changes,
      { new: true, runValidators: true },
    );
    if (!receipt) {
      return res.status(404).json({ message: "Pharmacy receipt not found" });
    }
    res.json(receipt);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

router.delete("/:id", async (req, res) => {
  try {
    const PharmacyReceipt = req.tenantDb.model("PharmacyReceipt");
    const receipt = await PharmacyReceipt.findOneAndDelete(byIdOr("receiptId", req.params.id, req.hospitalId));
    if (!receipt) {
      return res.status(404).json({ message: "Pharmacy receipt not found" });
    }
    await writeAuditLog(req, "bill.deleted", null, {
      kind: "PharmacyReceipt",
      bill: receipt.toObject(),
    });
    res.json({ message: "Pharmacy receipt deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;

