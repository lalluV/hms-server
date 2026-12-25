const { staffName } = require("../utils/staffName");
const { rangeStart, rangeEnd } = require("../utils/localDate");
const { byIdOr } = require("../utils/reference");
const { escapeRegex } = require("../utils/text");
const express = require("express");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { applyBranchFilter, branchFilter, hasBranch } = require("../utils/branchScope");

const { rejectClinicalBilling } = require("../utils/clinicalMode");
const { billProblem, saveReceipt } = require("../utils/finalBill");

applyTenantEntitlements(router, { moduleKey: "ipd" });
router.use(rejectClinicalBilling);

// Get all advance receipts with pagination support
router.get("/", async (req, res) => {
  try {
    const AdvanceReceipt = req.tenantDb.model("AdvanceReceipt");

    const {
      page = 1,
      limit = 20,
      search = "",
      status = "",
      patientId = "",
      startDate = "",
      endDate = "",
    } = req.query;

    // Build query
    const query = { hospitalId: req.hospitalId };
    // Patient-centric lookups stay hospital-wide; location lists follow the branch.
    if (!patientId) applyBranchFilter(req, query);

    // Filter by status
    if (status) {
      query.status = status;
    }

    // Filter by patient ID
    if (patientId) {
      query.patientId = patientId;
    }

    // Filter by date range; receipts without a payment date fall back to creation.
    if (startDate || endDate) {
      const range = {};
      if (startDate) range.$gte = new Date(startDate);
      if (endDate) range.$lte = new Date(endDate);
      query.$and = [{ $or: [{ date: range }, { date: null, createdAt: range }] }];
    }

    // Search filter
    if (search && search.length >= 2) {
      query.$or = [
        { receiptId: { $regex: escapeRegex(search), $options: "i" } },
        { patientId: { $regex: escapeRegex(search), $options: "i" } },
        { patientName: { $regex: escapeRegex(search), $options: "i" } },
      ];
    }

    // Calculate pagination
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    // Get total count
    const total = await AdvanceReceipt.countDocuments(query);

    // Get paginated receipts
    const receipts = await AdvanceReceipt.find(query)
      .sort({ date: -1 })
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


// Create new advance receipt
router.post("/", async (req, res) => {
  try {
    const problem = billProblem(req.body || {});
    if (problem) return res.status(400).json({ message: problem });
    const { receipt, existing } = await saveReceipt({
      tenantDb: req.tenantDb,
      hospitalId: req.hospitalId,
      user: { ...req.user, name: await staffName(req) },
      body: req.body,
    });
    res.status(existing ? 200 : 201).json(receipt);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Update advance receipt
router.put("/:id", async (req, res) => {
  try {
    const AdvanceReceipt = req.tenantDb.model("AdvanceReceipt");
    const receipt = await AdvanceReceipt.findOneAndUpdate(
      byIdOr("receiptId", req.params.id, req.hospitalId),
      (({ billNumber, insurancePayments, ...rest }) => rest)(req.body),
      { new: true },
    );
    if (!receipt) {
      return res.status(404).json({ message: "Advance receipt not found" });
    }
    res.json(receipt);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Delete advance receipt
router.delete("/:id", async (req, res) => {
  try {
    const AdvanceReceipt = req.tenantDb.model("AdvanceReceipt");
    const receipt = await AdvanceReceipt.findOneAndDelete(byIdOr("receiptId", req.params.id, req.hospitalId));
    if (!receipt) {
      return res.status(404).json({ message: "Advance receipt not found" });
    }
    res.json({ message: "Advance receipt deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get advance receipts by patient ID
router.get("/patient/:patientId", async (req, res) => {
  try {
    const AdvanceReceipt = req.tenantDb.model("AdvanceReceipt");
    const receipts = await AdvanceReceipt.find({
      patientId: req.params.patientId,
      hospitalId: req.hospitalId,
    });
    res.json(receipts);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get advance receipts by status
router.get("/status/:status", async (req, res) => {
  try {
    const AdvanceReceipt = req.tenantDb.model("AdvanceReceipt");
    const receipts = await AdvanceReceipt.find(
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

// Get advance receipts by date range
router.get("/date-range", async (req, res) => {
  try {
    const AdvanceReceipt = req.tenantDb.model("AdvanceReceipt");
    const { startDate, endDate } = req.query;
    if ([startDate, endDate].some((d) => Number.isNaN(Date.parse(d)))) {
      return res.status(400).json({ message: "Choose a valid start and end date" });
    }
    const receipts = await AdvanceReceipt.find(
      applyBranchFilter(req, {
        date: {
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

// Get advance receipt by ID
router.get("/:id", async (req, res) => {
  try {
    const AdvanceReceipt = req.tenantDb.model("AdvanceReceipt");
    const receipt = await AdvanceReceipt.findOne(byIdOr("receiptId", req.params.id, req.hospitalId));
    if (!receipt) {
      return res.status(404).json({ message: "Advance receipt not found" });
    }
    res.json(receipt);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
