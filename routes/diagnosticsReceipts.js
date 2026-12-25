const { safeHtml } = require("../utils/safeHtml");
const express = require("express");
const { reportSigner, signerName } = require("../utils/reportSigner");
const { hospitalForBranch, hospitalStampFor } = require("../utils/hospitalDetails");
const { writeAuditLog } = require("../utils/auditLog");
const { REPORT_DEPT_REGEX, sectionOf } = require("../utils/reportDepartments");
const router = express.Router();
const {
  claimReturn,
  testLines,
  purchaseLines,
} = require("../utils/returnGuard");
const mongoose = require("mongoose");
const { outstanding, round } = require("../utils/billBalance");
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { applyBranchFilter, hasBranch, stockScope, followBranch } = require("../utils/branchScope");
const { raisedBy, staffName } = require("../utils/staffName");
const { escapeRegex } = require("../utils/text");
const { saveNumbered } = require("../utils/pharmacyBillNo");
const { moveStock } = require("../utils/pharmacyStock");
const { rangeStart, rangeEnd, localYmd } = require("../utils/localDate");
const { buildLabReport } = require("../utils/labReport");
const { useReagents } = require("../utils/labReagents");
const {
  LAB_SERIES, saleProblem, purchaseProblem, labStockMoves, claimIndent, markReturned,
} = require("../utils/labBills");
const { recordPayment } = require("./accounts");
const { stampResults, isFullyReported } = require("../utils/labResults");
const { approvalSettings, approvalsAfterSave, awaitingSections, itemsOf, SECTIONS } = require("../utils/reportApproval");
const { signedIn } = require("../utils/signers");
const { normalizeRole } = require("../config/rolePermissions");
const { amountProblem } = require("../utils/billAmounts");
const { resolveTenantConnection: getTenantConnection } = require("../utils/tenantRouter");
const Hospital = require("../models/Hospital");
const {
  sendLabReportWhatsApp,
  mapWhatsAppHttpError,
} = require("../utils/whatsappCloud");
const {
  createLabReportToken,
  verifyLabReportToken,
} = require("../utils/labReportToken");
const {
  hydrateReceipts,
  normalizeReceiptItemsForStorage,
} = require("../utils/hydrateDiagnosticParameters");
const { prepareClinicalDiagnosticsBody } = require("../utils/clinicalMode");
const { buildPublicViewUrl } = require("../utils/publicLinks");

async function resolveReceiptPatientPhone(req, receipt) {
  if (!receipt) return null;

  // Live patient record is source of truth (same as prescription WhatsApp).
  if (receipt.patientId) {
    try {
      const Patient = req.tenantDb.model("Patient");
      const patient = await Patient.findOne({
        UMRNo: receipt.patientId,
        hospitalId: req.hospitalId,
      })
        .select("phone")
        .lean();
      if (patient?.phone) {
        return patient.phone;
      }
    } catch (err) {
      console.warn("Could not load patient phone for lab WhatsApp:", err);
    }
  }

  if (receipt.patientPhone) {
    return receipt.patientPhone;
  }

  if (receipt.patientData?.phone) {
    return receipt.patientData.phone;
  }

  return null;
}

function buildPublicHospital(hospital) {
  if (!hospital) return null;
  return {
    name: hospital.name,
    address: hospital.address,
    city: hospital.city,
    state: hospital.state,
    zipCode: hospital.zipCode,
    phone: hospital.phone,
    logoUrl: hospital.logoUrl,
  };
}

function hasResultValue(value) {
  if (value == null) return false;
  if (typeof value === "string" && !value.trim()) return false;
  return true;
}

function isRadiologyItem(item) {
  return REPORT_DEPT_REGEX.test(String(item?.deptname || "").trim());
}

function buildPublicReceipt(receipt) {
  if (!receipt) return null;

  const allItems = Array.isArray(receipt.items) ? receipt.items : [];
  const radiologyReports = allItems
    .filter(isRadiologyItem)
    .map((item) => {
      const reportHtml = safeHtml(
        item.textReport || item.reportContent || "",
      );
      const reportText = reportHtml
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const reportUrl = item.reportUrl || "";
      if (!reportText && !reportUrl) return null;
      return {
        name: item.name,
        code: item.code,
        deptname: item.deptname,
        reportHtml: reportText ? reportHtml : "",
        reportUrl,
        completedAt: item.reportGeneratedAt || item.completedAt || null,
      };
    })
    .filter(Boolean);

  const cultures = allItems
    .flatMap((item) => [item, ...(item.includedTests || [])])
    .filter((test) => {
      const r = test?.cultureReport;
      return (
        r &&
        (r.noGrowth ||
          r.organism ||
          r.cultureResult ||
          (r.sensitivity || []).some((row) => row?.antibiotic))
      );
    })
    .map((test) => ({
      name: test.name,
      code: test.code,
      deptname: test.deptname,
      reportHtml: "",
      reportUrl: "",
      cultureReport: test.cultureReport,
      completedAt: test.completedAt || null,
    }));

  const items = allItems
    .filter((item) => !isRadiologyItem(item))
    .map((item) => ({
      name: item.name,
      code: item.code,
      deptname: item.deptname,
      resultStatus: item.resultStatus,
      completedAt: item.completedAt,
      // Values left blank are not shown to the patient.
      parameters: (item.parameters || [])
        .filter((param) => hasResultValue(param.result))
        .map((param) => ({
          name: param.name,
          result: param.result,
          units: param.units,
          normal_range: param.normal_range,
          isAbnormal: param.isAbnormal,
          isCritical: param.isCritical || false,
          remarks: param.remarks,
        })),
    }))
    .filter((item) => item.parameters.length > 0);

  return {
    receiptId: receipt.receiptId,
    patientName: receipt.patientName,
    patientPhone: receipt.patientPhone,
    // What a valid report needs: who it is for and who ordered it.
    patientId: receipt.patientId,
    UMRNo: receipt.patientId,
    patientGender: receipt.patientGender,
    patientAge: receipt.patientAge,
    ipNumber: receipt.ipNumber,
    doctorName: receipt.doctorData?.name || "",
    createdAt: receipt.createdAt,
    items,
    radiologyReports: [...radiologyReports, ...cultures],
  };
}

/**
 * Sections of this bill that still need a doctor's approval. Reports entered
 * before the hospital switched approval on are never held back.
 */
async function sectionsHeldBack(hospitalId, receipt) {
  if (!receipt.approvals) return [];
  return awaitingSections(receipt, (await approvalSettings(hospitalId)).on);
}
/** The items without the held-back sections. A package loses only those tests. */
const withoutSections = (items, held) =>
  held.length ? ["lab", "radiology", "cardiology"].filter((s) => !held.includes(s)).flatMap((s) => itemsOf(items, s)) : items;

/**
 * PUBLIC (no auth): view a lab report via a signed token.
 * GET /api/diagnostics-receipts/public/:token
 */
router.get("/public/:token", async (req, res) => {
  try {
    let decoded;
    try {
      decoded = verifyLabReportToken(req.params.token);
    } catch {
      return res.status(400).json({ message: "Invalid or expired link." });
    }

    const { hospitalId, receiptId } = decoded;
    if (!mongoose.Types.ObjectId.isValid(hospitalId)) {
      return res.status(400).json({ message: "Invalid or expired link." });
    }

    const hospitalObjectId = new mongoose.Types.ObjectId(hospitalId);
    const connection = await getTenantConnection(hospitalId);
    if (!connection) {
      return res.status(500).json({ message: "Unable to load lab report." });
    }

    const DiagnosticsReceipt = connection.model("DiagnosticsReceipt");
    const Parameter = connection.model("Parameter");

    let receipt = null;
    if (mongoose.Types.ObjectId.isValid(String(receiptId))) {
      receipt = await DiagnosticsReceipt.findOne({
        _id: receiptId,
        hospitalId: hospitalObjectId,
      }).lean();
    }
    if (!receipt) {
      receipt = await DiagnosticsReceipt.findOne({
        receiptId: String(receiptId),
        hospitalId: hospitalObjectId,
      }).lean();
    }

    if (!receipt) {
      return res.status(404).json({ message: "Lab report not found." });
    }

    if (receipt.cancelledAt) {
      return res.status(404).json({ message: "This bill was cancelled." });
    }
    const held = await sectionsHeldBack(hospitalId, receipt);
    const [hydrated] = await hydrateReceipts(Parameter, hospitalObjectId, [
      { ...receipt, items: withoutSections((receipt.items || []).filter((item) => !item.returned), held) },
    ]);
    await fillAgeAndSex(connection, hospitalObjectId, [hydrated]);
    const publicReceipt = buildPublicReceipt(hydrated);
    const hasLabResults = publicReceipt?.items?.length > 0;
    const hasRadiologyReports = publicReceipt?.radiologyReports?.length > 0;
    if (!hasLabResults && !hasRadiologyReports) {
      return res
        .status(404)
        .json({ message: held.length ? "This report is being checked. Please try again later." : "No results are available for this report yet." });
    }

    const hospitalPromise = Hospital.findById(hospitalId)
      .select("name address city state zipCode phone logoUrl")
      .lean();

    const radiologyOnly = hasRadiologyReports && !hasLabResults;
    const reportItems = (hydrated?.items || []).filter((item) => isRadiologyItem(item) === radiologyOnly);
    const signerPromise = reportSigner(
      connection, hospitalObjectId, receipt, reportItems, radiologyOnly ? "Radiology Technician" : "Lab Incharge",
    );
    // Blood tests, X-rays and heart tests on one bill are signed by different people.
    const signersPromise = Promise.all(
      SECTIONS.map((section) => itemsOf(hydrated?.items, section)).filter((items) => items.length && signerName(receipt, items))
        .map((items) => reportSigner(connection, hospitalObjectId, receipt, items, "")),
    );

    const [hospital, hospitalStamp, signer, signers] = await Promise.all([
      hospitalPromise.then((row) => hospitalForBranch(row, connection, receipt.branchId)),
      hospitalStampFor(connection, hospitalObjectId, receipt.branchId),
      signerPromise,
      signersPromise,
    ]);

    return res.json({
      hospital: buildPublicHospital(hospital),
      receipt: publicReceipt,
      hospitalStamp,
      // When the results on this report were finished, not when the bill was made.
      reportedAt: (hydrated?.items || []).map((item) => item.completedAt || item.reportGeneratedAt)
        .filter(Boolean).map((at) => new Date(at)).sort((a, b) => b - a)[0] || receipt.createdAt,
      ...signer,
      signers: [...new Map(signers.map((s) => [
        `${s.signatureLabel} ${s.signerName}`, { label: s.signatureLabel, name: s.signerName, url: s.signatureUrl },
      ])).values()],
    });
  } catch (error) {
    console.error("Public lab report view error:", error);
    return res.status(500).json({ message: "Unable to load lab report." });
  }
});

applyTenantEntitlements(router, { moduleKey: "lab" });

async function withLiveParameters(req, receipts) {
  const Parameter = req.tenantDb.model("Parameter");
  const hydrated = await hydrateReceipts(Parameter, req.hospitalId, receipts);
  await fillAgeAndSex(req.tenantDb, req.hospitalId, Array.isArray(hydrated) ? hydrated : [hydrated]);
  return hydrated;
}

/** Old bills have no age or sex. Normal ranges depend on them, so they come from the patient. */
async function fillAgeAndSex(db, hospitalId, receipts) {
  const missing = receipts.filter((r) => r?.patientId && String(r.type || "lab-sale").startsWith("lab-sale") && (!r.patientAge || !r.patientGender));
  if (!missing.length) return;
  const patients = await db.model("Patient")
    .find({ hospitalId, UMRNo: { $in: [...new Set(missing.map((r) => String(r.patientId)))] } })
    .select("UMRNo age gender").lean();
  const byUmr = new Map(patients.map((p) => [p.UMRNo, p]));
  for (const receipt of missing) {
    const patient = byUmr.get(String(receipt.patientId));
    receipt.patientAge = receipt.patientAge || (patient?.age != null ? String(patient.age) : "");
    receipt.patientGender = receipt.patientGender || patient?.gender || "";
  }
}

async function findReceiptByIdOrNumber(DiagnosticsReceipt, hospitalId, id) {
  if (id && mongoose.Types.ObjectId.isValid(String(id))) {
    const byOid = await DiagnosticsReceipt.findOne({
      _id: id,
      hospitalId,
    });
    if (byOid) return byOid;
  }
  return DiagnosticsReceipt.findOne({ receiptId: id, hospitalId });
}

// Get all diagnostics receipts with pagination support
router.get("/", async (req, res) => {
  try {
    const DiagnosticsReceipt = req.tenantDb.model("DiagnosticsReceipt");

    const {
      page = 1,
      limit = 20,
      search = "",
      type = "",
      status = "",
      patientId = "",
      startDate = "",
      endDate = "",
      visitType = "",
      deptScope = "",
    } = req.query;

    const andConditions = [{ hospitalId: req.hospitalId }];

    if (type) {
      if (type.includes(",")) {
        andConditions.push({
          type: { $in: type.split(",").map((t) => t.trim()) },
        });
      } else {
        andConditions.push({ type });
      }
    }

    if (status) {
      andConditions.push({
        $or: [{ overallStatus: status }, { status: status }],
      });
    }

    if (patientId) {
      andConditions.push({
        $or: [
          { patientId: patientId },
          { UMRNo: patientId },
          { "patientData.UMRNo": patientId },
        ],
      });
    }

    if (visitType === "IP") {
      andConditions.push({
        $or: [
          { visitType: { $regex: /^IP$/i } },
          { admissionId: { $exists: true, $nin: [null, ""] } },
          { "patientData.patient_type": { $in: ["IP", "OPtoIP", "OPTOIP"] } },
        ],
      });
    } else if (visitType === "OP") {
      andConditions.push({
        $or: [
          { visitType: { $regex: /^OP$/i } },
          { visitType: null },
          { visitType: "" },
          { visitType: { $exists: false } },
          {
            visitType: {
              $in: ["Center", "Home Visit", "Direct", "OP", "op"],
            },
          },
        ],
        admissionId: { $in: [null, ""] },
        "patientData.patient_type": { $nin: ["IP", "OPtoIP", "OPTOIP"] },
      });
    }

    if (startDate && endDate) {
      andConditions.push({
        createdAt: {
          $gte: new Date(startDate),
          $lte: new Date(endDate),
        },
      });
    } else if (startDate) {
      andConditions.push({ createdAt: { $gte: new Date(startDate) } });
    } else if (endDate) {
      andConditions.push({ createdAt: { $lte: new Date(endDate) } });
    }

    if (deptScope === "radiology") {
      andConditions.push({
        items: { $elemMatch: { deptname: { $regex: REPORT_DEPT_REGEX } } },
      });
    } else if (deptScope === "lab") {
      andConditions.push({
        items: {
          $elemMatch: {
            $or: [
              { deptname: { $exists: false } },
              { deptname: null },
              { deptname: "" },
              { deptname: { $not: REPORT_DEPT_REGEX } },
            ],
          },
        },
      });
    }

    if (req.query.payment === "due") {
      andConditions.push({ paymentStatus: { $nin: ["Paid", "Refunded", "Not billed", null] }, cancelledAt: null });
    } else if (req.query.payment === "paid") {
      andConditions.push({ paymentStatus: "Paid", cancelledAt: null });
    }
    const results = String(req.query.results || "");
    if (results === "pending") {
      andConditions.push({
        type: "lab-sale", cancelledAt: null,
        overallStatus: { $nin: ["Reports Uploaded", "completed", "Cancelled"] },
      });
    } else if (results === "ready") {
      andConditions.push({ overallStatus: { $in: ["Reports Uploaded", "completed"] } });
    } else if (results === "approval") {
      andConditions.push({ type: "lab-sale", overallStatus: "Reports Uploaded", approvalWaiting: true, cancelledAt: null });
    } else if (results === "critical") {
      const isCritical = { $in: ["low", "high"] };
      andConditions.push({
        cancelledAt: null,
        $or: [{ "items.parameters.isCritical": isCritical }, { "items.includedTests.parameters.isCritical": isCritical }],
      });
    }

    if (search && search.trim()) {
      const s = escapeRegex(search.trim());
      andConditions.push({
        $or: [
          { receiptId: { $regex: s, $options: "i" } },
          { patientId: { $regex: s, $options: "i" } },
          { UMRNo: { $regex: s, $options: "i" } },
          { patientName: { $regex: s, $options: "i" } },
          { patientPhone: { $regex: s, $options: "i" } },
          { "patientData.name": { $regex: s, $options: "i" } },
          { "patientData.phone": { $regex: s, $options: "i" } },
          { "patientData.UMRNo": { $regex: s, $options: "i" } },
          { "doctorData.name": { $regex: s, $options: "i" } },
          { "items.name": { $regex: s, $options: "i" } },
          { "items.code": { $regex: s, $options: "i" } },
          { "items.itemDesc": { $regex: s, $options: "i" } },
          { "vendorData.vendorName": { $regex: s, $options: "i" } },
          { "vendorData.invoiceNo": { $regex: s, $options: "i" } },
          { sampleNo: { $regex: s, $options: "i" } },
        ],
      });
    }

    const query =
      andConditions.length > 1 ? { $and: andConditions } : andConditions[0];

    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    const total = await DiagnosticsReceipt.countDocuments(query);

    const receipts = await DiagnosticsReceipt.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    const hydrated = await withLiveParameters(req, receipts);

    res.json({
      receipts: hydrated,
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

// Tests, income, waiting results, turnaround and critical values for a period
router.get("/reports/summary", async (req, res) => {
  try {
    const start = rangeStart(req.query.startDate);
    const end = rangeEnd(req.query.endDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
      return res.status(400).json({ message: "Choose a valid date range" });
    }
    const scope = () => applyBranchFilter(req, { hospitalId: req.hospitalId });
    const Model = req.tenantDb.model("DiagnosticsReceipt");
    const [receipts, waiting, stock] = await Promise.all([
      Model.find({ ...scope(), createdAt: { $gte: start, $lte: end } }).lean(),
      Model.find({
        ...scope(), type: "lab-sale", cancelledAt: null,
        overallStatus: { $nin: ["Reports Uploaded", "completed", "Cancelled"] },
      }).sort({ createdAt: 1 }).limit(500).lean(),
      req.tenantDb.model("LabInventory").find({ ...scope(), active: { $ne: false } }).lean(),
    ]);
    res.json(buildLabReport({ receipts, waiting, stock }));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get diagnostics receipt by ID
router.get("/:id", async (req, res) => {
  try {
    const DiagnosticsReceipt = req.tenantDb.model("DiagnosticsReceipt");
    const receipt = await findReceiptByIdOrNumber(
      DiagnosticsReceipt,
      req.hospitalId,
      req.params.id,
    );
    if (!receipt) {
      return res.status(404).json({ message: "Diagnostics receipt not found" });
    }
    const hydrated = await withLiveParameters(req, receipt);
    res.json(hydrated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

/** Set by the server only; whatever a screen sends for these is dropped. */
const SERVER_FIELDS = [
  "returnedQty", "returnVersion", "returnedAmount", "payments", "setOff", "hospitalId", "requestId", "indentId",
  "approvals", "approvalWaiting", "reportSentAt", "resultHistory", "criticalNotices", "sampleNo", "sampleRejections", "reagentUsage", "reagentsDone",
];

const RETURN_RULES = {
  "lab-sale-return": { originalType: "lab-sale", toLines: testLines },
  "lab-purchase-return": { originalType: "lab-purchase", toLines: purchaseLines },
};

// Create new diagnostics receipt
router.post("/", async (req, res) => {
  let undoClaim = null;
  let undoStock = null;
  let undoIndent = null;
  try {
    const DiagnosticsReceipt = req.tenantDb.model("DiagnosticsReceipt");
    const { requestId, indentId, ...sent } = req.body || {};
    const body = prepareClinicalDiagnosticsBody(req.entitlements, sent, { creating: true });
    if (Array.isArray(body.items)) {
      body.items = normalizeReceiptItemsForStorage(body.items);
    }
    // Server-owned; never accept them from the client.
    for (const field of SERVER_FIELDS) delete body[field];
    delete body.createdAt;
    delete body.updatedAt;
    // A billing screen sends a request id: the server then numbers the bill and
    // moves the stock, and the same request can never be saved twice.
    const numbered = Boolean(requestId && LAB_SERIES[body.type]);
    if (numbered) {
      body.requestId = String(requestId);
      delete body.receiptId;
    }
    const problem =
      amountProblem(body) || purchaseProblem(body) || (numbered ? saleProblem(body) : null);
    if (problem) return res.status(400).json({ message: problem });
    if (
      numbered &&
      (await DiagnosticsReceipt.exists({ hospitalId: req.hospitalId, requestId: body.requestId }))
    ) {
      return res.status(409).json({ message: "This bill has already been saved." });
    }
    const supplierInvoice = String(body.vendorData?.invoiceNo || "").trim();
    if (
      numbered && body.type === "lab-purchase" && supplierInvoice &&
      (await DiagnosticsReceipt.exists({
        hospitalId: req.hospitalId,
        type: body.type,
        "vendorData.invoiceNo": supplierInvoice,
        "vendorData.vendorName": body.vendorData.vendorName,
      }))
    ) {
      return res.status(409).json({ message: `Invoice ${supplierInvoice} from this vendor is already entered.` });
    }
    const rule = RETURN_RULES[body.type];
    let returned = null;
    if (rule) {
      returned = await DiagnosticsReceipt.findOne({
        hospitalId: req.hospitalId, receiptId: String(body.originalReceiptId || ""), type: rule.originalType,
      }).lean();
      followBranch(req, returned);
      if (numbered && body.type === "lab-sale-return" && !String(body.returnReason || "").trim()) {
        return res.status(400).json({ message: "Give a reason for the return" });
      }
      if (body.type === "lab-purchase-return") {
        // Goods back on an unpaid bill reduce what is owed before any money moves.
        body.setOff = Math.min(outstanding(returned), round(body.totalAmount ?? 0) || 0);
      }
      undoClaim = await claimReturn({
        Model: DiagnosticsReceipt,
        hospitalId: req.hospitalId,
        originalReceiptId: body.originalReceiptId,
        items: body.items,
        amount: body.refundAmount ?? body.totalAmount,
        ...rule,
      });
    }
    if (indentId) {
      undoIndent = await claimIndent({
        IndentStore: req.tenantDb.model("IndentStore"),
        hospitalId: req.hospitalId,
        indentId,
        patientId: body.patientId,
        items: body.items || [],
      });
      body.indentId = String(indentId);
    }
    const moves = numbered ? labStockMoves(body) : null;
    if (moves) {
      const { filter, where } = await stockScope(req, hasBranch(req) ? null : returned);
      undoStock = await moveStock(
        req.tenantDb.model("LabInventory"),
        filter,
        moves,
        where,
      );
    }
    const receipt = new DiagnosticsReceipt({
      ...body,
      modifiedBy: await raisedBy(req),
      hospitalId: req.hospitalId,
    });
    const newReceipt = numbered
      ? await saveNumbered(req.tenantDb, receipt, new Date(), {
          prefix: LAB_SERIES[body.type], counter: "lab-bill",
        })
      : await receipt.save();
    undoClaim = null;
    undoStock = null;
    undoIndent = null;
    if (numbered && body.type === "lab-sale-return") {
      // The return stands even if this mark fails; the guard above still blocks a second one.
      await markReturned(DiagnosticsReceipt, req.hospitalId, newReceipt).catch((e) =>
        console.error("Return saved, but its bill was not marked:", e.message),
      );
    }
    const hydrated = await withLiveParameters(req, newReceipt);
    res.status(201).json(hydrated);
  } catch (error) {
    for (const undo of [undoStock, undoIndent, undoClaim]) {
      if (undo) await undo().catch((e) => console.error("Undo after a failed bill did not finish:", e.message));
    }
    if (error.code === 11000) {
      return res.status(409).json({ message: "This bill has already been saved." });
    }
    res.status(error.status || 400).json({
      message: error.message,
      code: error.code,
    });
  }
});

// Update diagnostics receipt
/** Fields the sender left out of a test or parameter keep their stored value. */
function keepStoredResults(stored = [], incoming = []) {
  const key = (row) => String(row?.code || row?._id || row?.name || "");
  const merge = (before, after) => {
    const old = new Map((before || []).filter((r) => key(r)).map((r) => [key(r), r]));
    return (after || []).map((row) => ({ ...old.get(key(row)), ...row }));
  };
  const byKey = new Map(stored.filter((r) => key(r)).map((r) => [key(r), r]));
  return merge(stored, incoming).map((item) => {
    const before = byKey.get(key(item));
    return Array.isArray(item.parameters) && before?.parameters
      ? { ...item, parameters: merge(before.parameters, item.parameters) }
      : item;
  });
}

router.put("/:id", async (req, res) => {
  try {
    const DiagnosticsReceipt = req.tenantDb.model("DiagnosticsReceipt");
    const body = prepareClinicalDiagnosticsBody(req.entitlements, {
      ...req.body,
    });
    if (Array.isArray(body.items)) {
      body.items = normalizeReceiptItemsForStorage(body.items);
    }
    // Optional: refuse if the receipt changed since the sender read it.
    const { expectedUpdatedAt, correctionReason, modifiedBy, lastModifiedBy, updatedAt, createdAt, ...changes } = body;
    const match = { _id: req.params.id, hospitalId: req.hospitalId };
    for (const field of SERVER_FIELDS) delete changes[field];
    // Whose bill it is and its number never change.
    delete changes.receiptId;
    delete changes.type;
    const problem = amountProblem(changes);
    if (problem) return res.status(400).json({ message: problem });
    const by = await staffName(req);
    const now = new Date();
    // The screen names the action; the server says who did it and when.
    const action = Array.isArray(modifiedBy) ? modifiedBy.at(-1)?.action : undefined;
    let receipt = null;
    let finishedNow = false;
    // Merge onto what is stored, so results another technician saved survive.
    for (let attempt = 0; attempt < 5 && !receipt; attempt += 1) {
      const stored = await DiagnosticsReceipt.findOne(match).lean();
      if (!stored) break;
      if (expectedUpdatedAt && +new Date(stored.updatedAt) !== +new Date(expectedUpdatedAt)) break;
      const set = { ...changes };
      const push = {};
      let done = action;
      if (changes.items) {
        const stamped = stampResults(stored.items, keepStoredResults(stored.items, changes.items), {
          by, role: req.user?.type, reason: correctionReason, at: now.toISOString(),
          released: (section) => Boolean(stored.approvals?.[section]?.at || stored.reportSentAt),
        });
        set.items = stamped.items;
        if (stamped.changed) {
          if (stored.cancelledAt) throw Object.assign(new Error("This bill was cancelled."), { status: 409 });
          const all = isFullyReported(stamped.items);
          finishedNow = true;
          if (all) {
            set.overallStatus = "Reports Uploaded";
          } else if (/reports uploaded|completed/i.test(stored.overallStatus || "")) {
            set.overallStatus = stored.sampleCollectedAt ? "Sample Collected" : "pending";
          } else {
            delete set.overallStatus;
          }
          // A changed report needs approving again.
          Object.assign(set, await approvalsAfterSave({
            db: req.tenantDb, hospitalId: req.hospitalId, stored, items: stamped.items, sections: stamped.sections, me: await signedIn(req), at: now.toISOString(),
          }));
          done = stamped.corrections.length ? "Results corrected" : all ? "Reports Uploaded" : "Results entered";
          if (stamped.corrections.length) push.resultHistory = { $each: stamped.corrections };
        }
      }
      if (done) push.modifiedBy = { user: by, type: req.user?.type, modifiedTime: now.toISOString(), action: done };
      receipt = await DiagnosticsReceipt.findOneAndUpdate(
        { ...match, updatedAt: stored.updatedAt },
        { $set: set, ...(Object.keys(push).length ? { $push: push } : {}) },
        { new: true },
      );
    }
    if (receipt && finishedNow) {
      await useReagents(req, receipt).catch((e) => console.error("Reagents not deducted:", e.message));
    }
    if (!receipt && expectedUpdatedAt && (await DiagnosticsReceipt.exists(match))) {
      return res.status(409).json({ message: "Receipt changed. Try again." });
    }
    if (!receipt) {
      return res.status(404).json({ message: "Diagnostics receipt not found" });
    }
    const hydrated = await withLiveParameters(req, receipt);
    res.json(hydrated);
  } catch (error) {
    res.status(error.status || 400).json({
      message: error.message,
      code: error.code,
    });
  }
});

/**
 * AUTHENTICATED: notify patient that lab reports are ready via WhatsApp.
 * POST /api/diagnostics-receipts/:id/send-whatsapp
 * Body: { viewBaseUrl: string }
 */
router.post("/:id/send-whatsapp", async (req, res) => {
  try {
    const { viewBaseUrl } = req.body || {};
    if (!viewBaseUrl) {
      return res
        .status(400)
        .json({ message: "viewBaseUrl is required to build the view link." });
    }

    const DiagnosticsReceipt = req.tenantDb.model("DiagnosticsReceipt");
    const receipt = await DiagnosticsReceipt.findOne({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    }).lean();

    if (!receipt) {
      return res.status(404).json({ message: "Diagnostics receipt not found" });
    }

    if (receipt.cancelledAt) return res.status(409).json({ message: "This bill was cancelled." });

    const phone = await resolveReceiptPatientPhone(req, receipt);
    if (!phone) {
      return res
        .status(400)
        .json({ message: "Patient does not have a mobile number on file." });
    }

    const radiologyOnly = req.body?.scope === "radiology";
    const held = await sectionsHeldBack(req.hospitalId, receipt);
    const asked = (receipt.items || []).filter((item) => !item.returned && (!radiologyOnly || isRadiologyItem(item)));
    const items = withoutSections(asked, held);
    // A blood report never waits for the X-ray on the same bill, and the other way round.
    const labHeld = !radiologyOnly && held.includes("lab") && asked.some((item) => sectionOf(item.deptname) === "lab");
    if (labHeld || (held.length && !items.length)) {
      return res.status(409).json({ message: "Approve this report before sending it." });
    }
    const summaryItems = radiologyOnly
      ? items.filter(
          (item) =>
            isRadiologyItem(item) &&
            (item.reportUrl ||
              String(item.textReport || item.reportContent || "").trim()),
        )
      : items;
    if (radiologyOnly && summaryItems.length === 0) {
      return res.status(400).json({
        message: "Save the radiology report before sending it on WhatsApp.",
      });
    }
    const testsSummary =
      summaryItems
        .map((item) => item.testName || item.name || item.description)
        .filter(Boolean)
        .slice(0, 5)
        .join(", ") ||
      (radiologyOnly ? "your radiology study" : "your lab tests");

    const hospital = await Hospital.findById(req.hospitalId).lean();
    const hospitalName = hospital?.name || "Your Clinic";

    const token = createLabReportToken({
      hospitalId: String(req.hospitalId),
      receiptId: String(receipt._id),
    });

    const viewUrl = buildPublicViewUrl("report", token, viewBaseUrl);

    const result = await sendLabReportWhatsApp({
      phone,
      patientName: receipt.patientName,
      hospitalName,
      testsSummary,
      token,
    });
    await DiagnosticsReceipt.updateOne(
      { _id: receipt._id }, { $set: { reportSentAt: new Date() } }, { timestamps: false },
    ).catch((e) => console.error("Report sent time not saved:", e.message));

    return res.json({
      success: true,
      viewUrl,
      destination: result.destination,
      testsSummary,
    });
  } catch (error) {
    console.error("Send lab report WhatsApp error:", error);
    const mapped = mapWhatsAppHttpError(error, res);
    if (mapped) return mapped;
    return res
      .status(500)
      .json({ message: "Failed to send lab report WhatsApp message." });
  }
});

/** Balance of a due lab bill, collected at the lab counter. */
router.post("/:id/payments", (req, res) => {
  req.body = { ...req.body, source: "lab-sale", id: req.params.id };
  return recordPayment(req, res);
});

const LAB_ROLES = ["SuperAdmin", "Admin", "LabTechnician", "RadiologyTechnician", "Phlebotomist", "Doctor", "MO", "Nurse"];

/** Small, single-purpose changes. Each one records who made it. */
function labAction(roles, build) {
  return async (req, res) => {
    try {
      if (!roles.includes(normalizeRole(req.user?.type))) {
        return res.status(403).json({ message: "Your role does not allow this action." });
      }
      const Model = req.tenantDb.model("DiagnosticsReceipt");
      const stored = await Model.findOne({ _id: req.params.id, hospitalId: req.hospitalId, type: "lab-sale" }).lean();
      if (!stored) return res.status(404).json({ message: "Diagnostics receipt not found" });
      if (stored.cancelledAt) return res.status(409).json({ message: "This bill was cancelled." });
      const by = await staffName(req);
      const { error, action, set = {}, push = {} } = await build({ req, stored, by, now: new Date() });
      if (error) return res.status(400).json({ message: error });
      const receipt = await Model.findOneAndUpdate(
        { _id: stored._id, updatedAt: stored.updatedAt },
        {
          $set: set,
          $push: { ...push, modifiedBy: { user: by, type: req.user?.type, modifiedTime: new Date().toISOString(), action } },
        },
        { new: true },
      );
      if (!receipt) return res.status(409).json({ message: "Receipt changed. Try again." });
      res.json(await withLiveParameters(req, receipt));
    } catch (error) {
      res.status(error.status || 400).json({ message: error.message });
    }
  };
}

async function nextSampleNo(req) {
  const day = localYmd().slice(2).replace(/-/g, "");
  const counter = await req.tenantDb.model("Counter").findByIdAndUpdate(
    `lab-sample:${req.hospitalId}:${day}`, { $inc: { seq: 1 } }, { new: true, upsert: true },
  );
  return `${day}-${String(counter.seq).padStart(4, "0")}`;
}

// Sample taken: gives it the number that is printed on the tube
router.post("/:id/sample", labAction(LAB_ROLES, async ({ req, stored, by, now }) => {
  if (stored.sampleCollectedAt) return { error: "This sample was already collected" };
  return {
    action: "Sample Collected",
    set: {
      overallStatus: /reports uploaded|completed/i.test(stored.overallStatus || "") ? stored.overallStatus : "Sample Collected",
      sampleCollectedAt: now,
      sampleCollectedBy: by,
      sampleNo: await nextSampleNo(req),
    },
  };
}));

// Sample not usable: a new one is needed
router.post("/:id/sample/reject", labAction(LAB_ROLES, async ({ req, stored, by, now }) => {
  const reason = String(req.body?.reason || "").trim();
  if (!reason) return { error: "Give a reason for rejecting the sample" };
  if (!stored.sampleCollectedAt) return { error: "No sample has been collected yet" };
  if (/reports uploaded|completed/i.test(stored.overallStatus || "")) return { error: "This report is already finished" };
  return {
    action: "Sample Rejected",
    set: { overallStatus: "Sample rejected", sampleCollectedAt: null, sampleCollectedBy: "", sampleNo: null },
    push: { sampleRejections: { reason, by, at: now, sampleNo: stored.sampleNo || "" } },
  };
}));

// Who was told about a critical value
router.post("/:id/critical-informed", labAction(LAB_ROLES, async ({ req, by, now }) => {
  const informed = String(req.body?.informed || "").trim();
  if (!informed) return { error: "Enter who was informed" };
  return {
    action: "Critical value informed",
    push: { criticalNotices: { informed, note: String(req.body?.note || "").trim(), by, at: now } },
  };
}));

// Delete diagnostics receipt
router.delete("/:id", async (req, res) => {
  try {
    const DiagnosticsReceipt = req.tenantDb.model("DiagnosticsReceipt");
    const receipt = await DiagnosticsReceipt.findOneAndDelete({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!receipt) {
      return res.status(404).json({ message: "Diagnostics receipt not found" });
    }
    await writeAuditLog(req, "bill.deleted", null, {
      kind: "DiagnosticsReceipt",
      bill: receipt.toObject(),
    });
    res.json({ message: "Diagnostics receipt deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get diagnostics receipts by patient
router.get("/patient/:patientId", async (req, res) => {
  try {
    const DiagnosticsReceipt = req.tenantDb.model("DiagnosticsReceipt");
    const receipts = await DiagnosticsReceipt.find({
      patientId: req.params.patientId,
      hospitalId: req.hospitalId,
    });
    const hydrated = await withLiveParameters(req, receipts);
    res.json(hydrated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get diagnostics receipts by type
router.get("/type/:type", async (req, res) => {
  try {
    const DiagnosticsReceipt = req.tenantDb.model("DiagnosticsReceipt");
    const receipts = await DiagnosticsReceipt.find(
      applyBranchFilter(req, {
        type: req.params.type,
        hospitalId: req.hospitalId,
      }),
    );
    const hydrated = await withLiveParameters(req, receipts);
    res.json(hydrated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get diagnostics receipts by status
router.get("/status/:status", async (req, res) => {
  try {
    const DiagnosticsReceipt = req.tenantDb.model("DiagnosticsReceipt");
    const receipts = await DiagnosticsReceipt.find(
      applyBranchFilter(req, {
        status: req.params.status,
        hospitalId: req.hospitalId,
      }),
    );
    const hydrated = await withLiveParameters(req, receipts);
    res.json(hydrated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get diagnostics receipts by account phone (for mobile app)
router.get("/account/:accountPhone", async (req, res) => {
  try {
    const DiagnosticsReceipt = req.tenantDb.model("DiagnosticsReceipt");
    const Patient = req.tenantDb.model("Patient");
    const accountPhone = req.params.accountPhone;

    const patients = await Patient.find({
      phone: accountPhone,
      hospitalId: req.hospitalId,
    });
    const patientIds = patients
      .map((p) => p.UMRNo || p.patientId)
      .filter(Boolean);

    const query = {
      hospitalId: req.hospitalId,
      $or: [{ patientPhone: accountPhone }],
    };
    if (patientIds.length > 0) {
      query.$or.push({ patientId: { $in: patientIds } });
    }

    const receipts = await DiagnosticsReceipt.find(query).sort({
      createdAt: -1,
    });
    const hydrated = await withLiveParameters(req, receipts);
    res.json(hydrated);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
