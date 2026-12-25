const { staffName } = require("../utils/staffName");
const { signedIn } = require("../utils/signers");
const { applyEraSign, eraContent } = require("../utils/eraSign");
const { normalizeRole } = require("../config/rolePermissions");
const { isStaleChart } = require("../utils/staleChart");
const express = require("express");
const { keepBilling } = require("../utils/serviceBills");
const mongoose = require("mongoose");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { applyBranchFilter, branchFilter, hasBranch } = require("../utils/branchScope");
const { admitPatient, updateEraChart, wardFor } = require("../utils/admitPatient");
const { billProblem, findFinalBill, saveReceipt, stayMoney } = require("../utils/finalBill");
const { claimBed, releaseBed } = require("../utils/bedAllocation");
const { isDay, localYmd, localHm } = require("../utils/localDate");
const { isClinicalMode } = require("../utils/clinicalMode");
const {
  normalizeId,
  assertIpAvailable,
  syncIpNumber,
} = require("../utils/syncHospitalIds");

applyTenantEntitlements(router, { moduleKey: "core" });

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Aggregate $match does not cast; always use ObjectId for hospitalId filters. */
function asObjectId(id) {
  if (!id) return id;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (mongoose.Types.ObjectId.isValid(String(id))) {
    return new mongoose.Types.ObjectId(String(id));
  }
  return id;
}

/** Match admissions by wardId and/or ward name. */
function buildWardAdmissionFilter(wardId, wardName) {
  const or = [];
  const id = wardId && String(wardId).trim();
  const name = wardName && String(wardName).trim();
  if (id) or.push({ wardId: id });
  if (name) {
    or.push({
      // Two wards may share a name; the name only decides for old stays without an id.
      ...(id ? { wardId: { $in: ["", null] } } : {}),
      wardName: { $regex: `^${escapeRegex(name)}$`, $options: "i" },
    });
  }
  if (!or.length) return null;
  return or.length === 1 ? or[0] : { $or: or };
}

function normalizeWardName(name) {
  return String(name || "")
    .trim()
    .toLowerCase();
}

function admissionRowMatchesWard(row, ward) {
  const rowId = row?.wardId && String(row.wardId).trim();
  const wardId = ward?.wardId && String(ward.wardId).trim();
  if (rowId && wardId) return rowId === wardId;
  const rowName = normalizeWardName(row?.wardName);
  const wardName = normalizeWardName(ward?.wardName);
  return Boolean(rowName && wardName && rowName === wardName);
}

async function buildStatusAdmissionCondition(status, hospitalId, Patient) {
  if (!status || status === "all") return null;
  if (status === "Admitted") {
    return { patient_status: "Admitted" };
  }
  if (status === "Discharged") {
    const dischargedPatients = await Patient.find({
      hospitalId,
      $or: [
        { patient_status: "Discharged" },
        {
          active: false,
          dischargeDate: { $exists: true, $nin: [null, ""] },
        },
      ],
    })
      .select("_id UMRNo")
      .lean();

    const patientIds = dischargedPatients.map((p) => p._id).filter(Boolean);
    const umrs = dischargedPatients.map((p) => p.UMRNo).filter(Boolean);

    const or = [{ patient_status: "Discharged" }];
    if (patientIds.length) {
      or.push({ patientId: { $in: patientIds } });
    }
    if (umrs.length) {
      or.push({ UMRNo: { $in: umrs } });
    }
    return { $or: or };
  }
  return { patient_status: status };
}

/** Active census count — excludes stale Admitted rows for discharged patients. */
async function countActiveCensusAdmissions(IPAdmission, Patient, filter) {
  const patientCollection = Patient.collection.name;
  const result = await IPAdmission.aggregate([
    { $match: filter },
    {
      $lookup: {
        from: patientCollection,
        localField: "patientId",
        foreignField: "_id",
        as: "_patientDoc",
      },
    },
    {
      $addFields: {
        _patient: { $arrayElemAt: ["$_patientDoc", 0] },
      },
    },
    {
      $match: {
        patient_status: "Admitted",
        $nor: [
          { "_patient.active": false },
          { "_patient.patient_status": "Discharged" },
        ],
      },
    },
    { $count: "total" },
  ]);
  return result[0]?.total ?? 0;
}

/** Stays that ended without a final bill (a doctor or nurse discharged them). */
async function unbilledStays(tenantDb, hospitalId) {
  const stays = await tenantDb
    .model("IPAdmission")
    .find({
      hospitalId,
      patient_status: "Discharged",
      paymentStatus: { $in: ["", "pending", null] },
    })
    .select("UMRNo createdAt")
    .lean();
  if (!stays.length) return [];
  const bills = await tenantDb
    .model("AdvanceReceipt")
    .find({
      hospitalId,
      receiptType: "Final Bill",
      patientId: { $in: stays.map((stay) => stay.UMRNo) },
    })
    .select("admissionId patientId createdAt")
    .lean();
  // Older bills did not keep the stay, so go by patient and date for those.
  return stays
    .filter(
      (stay) =>
        !bills.some((bill) =>
          bill.admissionId
            ? bill.admissionId === String(stay._id)
            : bill.patientId === stay.UMRNo && bill.createdAt >= stay.createdAt,
        ),
    )
    .map((stay) => stay._id);
}

/** For each refused visit, the patient's next stay after it (they came back). */
async function staysAfter(IPAdmission, hospitalId, visits) {
  const later = await IPAdmission.find({
    hospitalId,
    patientId: { $in: visits.map((visit) => visit.patientId) },
  })
    .select("patientId ipNumber patient_status admissionDate createdAt")
    .sort({ createdAt: 1 })
    .lean();
  return new Map(
    visits.map((visit) => [
      String(visit._id),
      later.find(
        (stay) =>
          String(stay.patientId) === String(visit.patientId) &&
          stay.createdAt > visit.createdAt,
      ) || null,
    ]),
  );
}

async function appendDoctorAdmissionScope(req, Patient, andConditions) {
  const {
    resolveRequestDoctorIds,
    isDoctorRole,
  } = require("../utils/doctorPatientAccess");
  if (!isDoctorRole(req)) return;
  const doctorIds = await resolveRequestDoctorIds(req);
  if (!doctorIds.length) return;
  const assignedPatients = await Patient.find({
    hospitalId: req.hospitalId,
    doctorId: { $in: doctorIds },
  })
    .select("_id")
    .lean();
  const assignedIds = assignedPatients.map((p) => p._id);
  andConditions.push({
    $or: [
      { doctorId: { $in: doctorIds } },
      ...(assignedIds.length ? [{ patientId: { $in: assignedIds } }] : []),
    ],
  });
}

/** Who is shown on the bed: name, age and gender from the patient's own record. */
async function bedPatient(req, admission) {
  const person = await req.tenantDb
    .model("Patient")
    .findOne({ _id: admission.patientId, hospitalId: req.hospitalId })
    .select("name age gender")
    .lean();
  return { name: admission.patientName, ...person, UMRNo: admission.UMRNo };
}

const canBill = (req) =>
  ["SuperAdmin", "Admin", "Accountant", "Receptionist", "PRO"].includes(
    normalizeRole(req.user?.type),
  );

/**
 * POST /api/ip-admissions
 * Admit a patient to Inpatient (Ward/Bed)
 */
router.post("/", async (req, res) => {
  try {
    const result = await admitPatient({
      tenantDb: req.tenantDb,
      hospitalId: req.hospitalId,
      body: req.body,
      allowManualHospitalIds: isClinicalMode(req.entitlements),
      person: await signedIn(req),
    });
    return res.status(result.httpStatus).json(result.payload);
  } catch (error) {
    console.error("Error creating IP admission:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * GET /api/ip-admissions
 * IPD roster — one row per IPAdmission stay, with optional patient enrichment.
 * Query: page, limit, search, fromDate, toDate,
 * status (Admitted|Discharged|Refused Admission|all),
 * bill=missing (with status=Discharged: only stays still without a final bill)
 */
router.get("/", async (req, res) => {
  try {
    const IPAdmission = req.tenantDb.model("IPAdmission");
    const Patient = req.tenantDb.model("Patient");
    const {
      page = 1,
      limit = 20,
      search = "",
      fromDate = "",
      toDate = "",
      status = "Admitted",
      wardId = "",
      wardName = "",
    } = req.query;

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const hospitalObjectId = asObjectId(req.hospitalId);
    const andConditions = [{ hospitalId: hospitalObjectId }];
    if (hasBranch(req)) andConditions.push(branchFilter(req));

    const statusCondition = await buildStatusAdmissionCondition(
      status,
      hospitalObjectId,
      Patient,
    );
    if (statusCondition) {
      andConditions.push(statusCondition);
    }

    if (req.query.bill === "missing") {
      andConditions.push({
        _id: { $in: await unbilledStays(req.tenantDb, hospitalObjectId) },
      });
    }

    const wardFilter = buildWardAdmissionFilter(wardId, wardName);
    if (wardFilter) {
      andConditions.push(wardFilter);
    }

    if (fromDate || toDate) {
      const start = fromDate ? String(fromDate).slice(0, 10) : null;
      const end = toDate ? String(toDate).slice(0, 10) : null;
      const dateRange = {};
      if (start) dateRange.$gte = start;
      if (end) dateRange.$lte = end;
      if (Object.keys(dateRange).length) {
        andConditions.push({ admissionDate: dateRange });
      }
    }

    if (search && String(search).trim().length >= 2) {
      const term = escapeRegex(String(search).trim());
      andConditions.push({
        $or: [
          { UMRNo: { $regex: term, $options: "i" } },
          { patientName: { $regex: term, $options: "i" } },
          { ipNumber: { $regex: term, $options: "i" } },
          { wardName: { $regex: term, $options: "i" } },
          { selectedBed: { $regex: term, $options: "i" } },
          { consultantDoctor: { $regex: term, $options: "i" } },
        ],
      });
    }

    await appendDoctorAdmissionScope(req, Patient, andConditions);

    const filter =
      andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const sort =
      status === "Discharged"
        ? {
            dischargeDate: -1,
            dischargedAt: -1,
            admissionDate: -1,
            createdAt: -1,
          }
        : { admissionDate: -1, createdAt: -1 };

    // Roster list: summary fields + med/test counts — never ship full clinical charts.
    const listProjection = {
      ipNumber: 1,
      UMRNo: 1,
      patientName: 1,
      patientId: 1,
      admissionDate: 1,
      admissionTime: 1,
      patient_status: 1,
      consultantDoctor: 1,
      doctorId: 1,
      wardName: 1,
      wardId: 1,
      selectedBed: 1,
      dischargeDate: 1,
      dischargedAt: 1,
      dischargeTo: 1,
      paymentMethod: 1,
      insurance_provider: 1,
      createdAt: 1,
      updatedAt: 1,
      medicineCount: {
        $size: {
          $filter: {
            input: { $ifNull: ["$treatment", []] },
            as: "med",
            cond: { $ne: ["$$med.isActive", false] },
          },
        },
      },
      testCount: { $size: { $ifNull: ["$investigations", []] } },
    };

    const sortStage = Object.fromEntries(
      Object.entries(sort).map(([key, dir]) => [key, dir]),
    );

    const admissionsPromise = IPAdmission.aggregate([
      { $match: filter },
      { $sort: sortStage },
      { $skip: skip },
      { $limit: limitNum },
      { $project: listProjection },
    ]);

    const totalPromise =
      status === "Admitted"
        ? countActiveCensusAdmissions(IPAdmission, Patient, filter)
        : IPAdmission.countDocuments(filter);

    const [total, admissions] = await Promise.all([
      totalPromise,
      admissionsPromise,
    ]);

    const patientIds = [
      ...new Set(
        admissions
          .map((a) => a.patientId)
          .filter(Boolean)
          .map((id) => String(id)),
      ),
    ]
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    const patients = patientIds.length
      ? await Patient.find({
          hospitalId: hospitalObjectId,
          _id: { $in: patientIds },
        })
          .select(
            "name age gender phone UMRNo allergiesHistory paymentMethod insurance_provider",
          )
          .lean()
      : [];
    const legacyFlags = patientIds.length
      ? await Patient.collection
          .find(
            { _id: { $in: patientIds } },
            { projection: { active: 1, patient_status: 1 } },
          )
          .toArray()
      : [];
    const legacyMap = new Map(legacyFlags.map((row) => [String(row._id), row]));

    const patientMap = new Map(patients.map((p) => [String(p._id), p]));
    const laterStays =
      status === "Refused Admission" && admissions.length
        ? await staysAfter(IPAdmission, hospitalObjectId, admissions)
        : new Map();

    const rows = admissions
      .map((admission) => {
        const patient =
          patientMap.get(String(admission.patientId || "")) || null;
        const legacy = legacyMap.get(String(admission.patientId || "")) || null;
        const legacyDischarged =
          legacy?.patient_status === "Discharged" || legacy?.active === false;
        const resolvedStatus =
          admission.patient_status === "Discharged" ||
          (admission.patient_status === "Admitted" && legacyDischarged)
            ? "Discharged"
            : admission.patient_status;

        return {
          ...admission,
          medicineCount: admission.medicineCount || 0,
          testCount: admission.testCount || 0,
          name: patient?.name || admission.patientName || "",
          age: patient?.age,
          gender: patient?.gender,
          phone: patient?.phone,
          allergiesHistory: patient?.allergiesHistory || "",
          paymentMethod: admission.paymentMethod || patient?.paymentMethod,
          insurance_provider:
            admission.insurance_provider || patient?.insurance_provider,
          patient_status: resolvedStatus,
          dischargedAt: admission.dischargedAt || "",
          active: resolvedStatus === "Admitted",
          patient_type: "IP",
          admissionId: admission._id,
          ...(laterStays.has(String(admission._id))
            ? { laterStay: laterStays.get(String(admission._id)) }
            : {}),
          _legacyDischarged: legacyDischarged,
        };
      })
      .filter((row) => {
        if (status === "Discharged") {
          if (row.patient_status === "Discharged") return true;
          return false;
        }
        if (status !== "Admitted") return true;
        if (row.patient_status !== "Admitted") return false;
        if (row._legacyDischarged) return false;
        return true;
      })
      .map(({ _legacyDischarged, ...row }) => row);

    res.json({
      admissions: rows,
      patients: rows,
      pagination: {
        currentPage: pageNum,
        totalPages: Math.max(1, Math.ceil(total / limitNum)),
        totalItems: total,
        itemsPerPage: limitNum,
        hasNextPage: pageNum * limitNum < total,
        hasPrevPage: pageNum > 1,
      },
    });
  } catch (error) {
    console.error("Error fetching IP admissions list:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * GET /api/ip-admissions/ward-patient-counts
 * Inpatient count per ward (IPAdmission rows only; matches roster filters).
 */
router.get("/ward-patient-counts", async (req, res) => {
  try {
    const IPAdmission = req.tenantDb.model("IPAdmission");
    const Patient = req.tenantDb.model("Patient");
    const Ward = req.tenantDb.model("Ward");
    const status = req.query.status || "Admitted";
    const hospitalObjectId = asObjectId(req.hospitalId);

    const andConditions = [{ hospitalId: hospitalObjectId }];
    if (hasBranch(req)) andConditions.push(branchFilter(req));
    const statusCondition = await buildStatusAdmissionCondition(
      status,
      hospitalObjectId,
      Patient,
    );
    if (statusCondition) {
      andConditions.push(statusCondition);
    }
    await appendDoctorAdmissionScope(req, Patient, andConditions);

    const filter =
      andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const admissionRows = await IPAdmission.find(filter)
      .select("wardId wardName patientId patient_status")
      .lean();

    let roster = [];
    if (admissionRows.length) {
      const patientIds = [
        ...new Set(
          admissionRows
            .map((a) => a.patientId)
            .filter(Boolean)
            .filter((pid) => mongoose.Types.ObjectId.isValid(String(pid)))
            .map((pid) => new mongoose.Types.ObjectId(String(pid))),
        ),
      ];
      const patients = patientIds.length
        ? await Patient.find({
            hospitalId: hospitalObjectId,
            _id: { $in: patientIds },
          })
            .select("_id active patient_status")
            .lean()
        : [];
      const patientById = new Map(patients.map((p) => [String(p._id), p]));

      roster = admissionRows
        .filter((row) => {
          if (status !== "Admitted") return true;
          if (row.patient_status !== "Admitted") return false;
          const patient = patientById.get(String(row.patientId || ""));
          if (patient?.active === false) return false;
          if (patient?.patient_status === "Discharged") return false;
          return true;
        })
        .map((row) => ({
          wardId: row.wardId,
          wardName: row.wardName,
        }));
    }

    const wards = await Ward.find(
      applyBranchFilter(req, {
        hospitalId: hospitalObjectId,
        status: { $ne: "inactive" },
      }),
    )
      .select("wardId wardName")
      .lean();

    const wardCounts = wards.map((ward) => ({
      wardId: ward.wardId,
      wardName: ward.wardName,
      count: roster.filter((row) => admissionRowMatchesWard(row, ward)).length,
    }));

    res.json({
      total: roster.length,
      wardCounts,
    });
  } catch (error) {
    console.error("Error fetching ward patient counts:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * GET /api/ip-admissions/active
 * Get all active Inpatient admissions (Live Bed Board)
 */
router.get("/active", async (req, res) => {
  try {
    const IPAdmission = req.tenantDb.model("IPAdmission");
    const admissions = await IPAdmission.find(
      applyBranchFilter(req, {
        hospitalId: req.hospitalId,
        patient_status: "Admitted",
      }),
    )
      .sort({ admissionDate: -1, createdAt: -1 })
      .lean();

    res.json(admissions);
  } catch (error) {
    console.error("Error fetching active admissions:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * GET /api/ip-admissions/patient/:patientId
 * Get complete admission history for a specific patient
 */
router.get("/patient/:patientId", async (req, res) => {
  try {
    const IPAdmission = req.tenantDb.model("IPAdmission");
    const Patient = req.tenantDb.model("Patient");
    const { patientId } = req.params;

    let patient = null;
    if (mongoose.Types.ObjectId.isValid(patientId)) {
      patient = await Patient.findOne({
        _id: patientId,
        hospitalId: req.hospitalId,
      }).lean();
    }
    if (!patient) {
      patient = await Patient.findOne({
        UMRNo: patientId,
        hospitalId: req.hospitalId,
      }).lean();
    }

    if (!patient) {
      const directList = await IPAdmission.find({
        hospitalId: req.hospitalId,
        $or: [
          ...(mongoose.Types.ObjectId.isValid(patientId)
            ? [{ _id: patientId }, { patientId }]
            : []),
          { ipNumber: patientId },
          { UMRNo: patientId },
        ],
      })
        .sort({ admissionDate: -1, createdAt: -1 })
        .lean();

      if (directList && directList.length > 0) {
        return res.json(directList);
      }

      return res.status(404).json({ message: "Patient not found" });
    }

    const admissions = await IPAdmission.find({
      hospitalId: req.hospitalId,
      $or: [{ patientId: patient._id }, { UMRNo: patient.UMRNo }],
    })
      .sort({ admissionDate: -1, createdAt: -1 })
      .lean();

    res.json(admissions);
  } catch (error) {
    console.error("Error fetching patient admission history:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * GET /api/ip-admissions/:id
 * Get single admission record with all charts and vitals
 */
router.get("/:id", async (req, res) => {
  try {
    const IPAdmission = req.tenantDb.model("IPAdmission");
    const { id } = req.params;

    const query = mongoose.Types.ObjectId.isValid(id)
      ? { $or: [{ _id: id }, { ipNumber: id }], hospitalId: req.hospitalId }
      : { ipNumber: id, hospitalId: req.hospitalId };

    const admission = await IPAdmission.findOne(query).lean();
    if (!admission) {
      return res.status(404).json({ message: "Admission record not found" });
    }

    res.json(admission);
  } catch (error) {
    console.error("Error fetching admission:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * PUT /api/ip-admissions/:id
 * Update clinical stay charts. Discharge fields and the ERA casualty
 * snapshots are not accepted here.
 */
const { stayEditRefusal } = require("../utils/recordAccess");

/**
 * Readings are only ever added, so two people charting at once keeps both.
 * Returns null when the sender brought nothing new (that would be a removal).
 */
function mergeObservations(key, stored, next) {
  if (key !== "vitals") return null;
  const plain = JSON.parse(JSON.stringify(stored || []));
  const seen = new Set(plain.map((row) => JSON.stringify(row)));
  const added = (next || []).filter((row) => !seen.has(JSON.stringify(row)));
  return added.length ? [...plain, ...added] : null;
}

const STAY_PATCH_KEYS = [
  "mlcNo",
  "consultantDoctor",
  "doctorId",
  "medicalOfficerName",
  "medicalOfficerId",
  "patientRepresentiveOfficer",
  "consultantHistory",
  "wardName",
  "wardId",
  "selectedBed",
  "ernote",
  "consciousness",
  "gcs",
  "pupils",
  "height",
  "weight",
  "vitals",
  "doctorNotes",
  "nurseNotes",
  "insulinChart",
  "investigations",
  "procedures",
  "treatment",
  "otNotes",
  "surgeryNotes",
  "outsideReports",
  "paymentMethod",
  "insurance_provider",
  "insurance_providerId",
  "policy_number",
  "coPayPercentage",
  "coPayLimit",
  "coPayType",
  "coverage",
  "expiry_date",
  "claimNumber",
  "preAuthAmount",
  "approvedAmount",
  "finalBillAmount",
  "discount",
  "insurance",
  "paymentStatus",
];

// Shared by several staff at once, so a save must not replace entries its
// sender never saw.
const SHARED_CHART_KEYS = [
  "vitals",
  "doctorNotes",
  "nurseNotes",
  "insulinChart",
  "treatment",
  "investigations",
  "procedures",
];

/**
 * PUT /api/ip-admissions/:id/era
 * Save an edited ER form onto this stay. Does not open a second admission.
 */
router.put("/:id/era", async (req, res) => {
  try {
    const result = await updateEraChart({
      tenantDb: req.tenantDb,
      hospitalId: req.hospitalId,
      admissionId: req.params.id,
      body: req.body,
      person: await signedIn(req),
    });
    res.status(result.httpStatus).json(result.payload);
  } catch (error) {
    console.error("Error updating ER assessment:", error);
    res.status(500).json({ message: error.message });
  }
});

router.put("/:id", async (req, res) => {
  try {
    const IPAdmission = req.tenantDb.model("IPAdmission");
    const { id } = req.params;
    const query = mongoose.Types.ObjectId.isValid(id)
      ? { $or: [{ _id: id }, { ipNumber: id }], hospitalId: req.hospitalId }
      : { ipNumber: id, hospitalId: req.hospitalId };
    const patch = {};
    for (const key of STAY_PATCH_KEYS) {
      if (req.body?.[key] !== undefined) patch[key] = req.body[key];
    }
    if (
      patch.ernote === undefined &&
      req.body?.chiefComplaintsPresentIllnessHistory !== undefined
    ) {
      patch.ernote = String(
        req.body.chiefComplaintsPresentIllnessHistory || "",
      );
    }
    const existing = await IPAdmission.findOne(query);
    if (!existing) {
      return res.status(404).json({ message: "Admission record not found" });
    }
    if (
      patch.ernote === undefined &&
      !String(existing?.ernote || "").trim() &&
      String(existing?.chiefComplaintsPresentIllnessHistory || "").trim()
    ) {
      patch.ernote = String(existing.chiefComplaintsPresentIllnessHistory);
    }

    if (!canBill(req)) {
      for (const key of ["finalBillAmount", "discount", "insurance", "paymentStatus"]) delete patch[key];
    }
    const refusal = stayEditRefusal(req, existing, patch);
    if (refusal) {
      return res.status(refusal.status).json({ message: refusal.message });
    }

    const clinical = isClinicalMode(req.entitlements);
    const ipProvided =
      clinical &&
      (req.body?.ipNumber !== undefined ||
        req.body?.IPNo !== undefined ||
        req.body?.ipNo !== undefined);
    const requestedIp = ipProvided
      ? normalizeId(
          req.body?.ipNumber !== undefined
            ? req.body.ipNumber
            : req.body?.IPNo !== undefined
              ? req.body.IPNo
              : req.body?.ipNo,
        )
      : "";
    let ipSync = null;

    if (ipProvided) {
      if (!requestedIp) {
        return res.status(400).json({ message: "IP number cannot be empty." });
      }
      if (requestedIp !== normalizeId(existing.ipNumber)) {
        const ipError = await assertIpAvailable(
          req.tenantDb,
          req.hospitalId,
          requestedIp,
          existing._id,
        );
        if (ipError) {
          return res.status(409).json({ message: ipError });
        }
        try {
          ipSync = await syncIpNumber(req.tenantDb, req.hospitalId, {
            admissionId: existing._id,
            oldIp: existing.ipNumber,
            newIp: requestedIp,
          });
        } catch (syncErr) {
          console.error("IP cascade failed:", syncErr?.message || syncErr);
          return res.status(500).json({
            message:
              "Could not update linked documents with the new IP number.",
          });
        }
      }
    }

    const chartKeys = SHARED_CHART_KEYS.filter((key) => patch[key] !== undefined);
    const conflict = {
      message:
        "Someone else updated this chart. Reload the patient and enter your change again.",
    };

    // A new ward or bed goes through the same claim as a transfer.
    const bedChange =
      existing.patient_status === "Admitted" &&
      ((patch.wardId !== undefined && patch.wardId !== existing.wardId) ||
        (patch.selectedBed !== undefined &&
          String(patch.selectedBed) !== String(existing.selectedBed)));
    const target = {
      wardId: patch.wardId ?? existing.wardId,
      bed: patch.selectedBed ?? existing.selectedBed,
    };
    // A new ward starts its own line on the bill, as a transfer does.
    const newWard =
      bedChange && patch.wardId && patch.wardId !== existing.wardId
        ? await wardFor(req.tenantDb, req.hospitalId, patch.wardId)
        : null;
    if (newWard) patch.wardName = newWard.wardName;
    if (bedChange) {
      const claim = await claimBed(req.tenantDb, req.hospitalId, {
        ...target,
        patient: await bedPatient(req, existing),
      });
      if (!claim.ok) {
        return res.status(409).json({ code: "BED_UNAVAILABLE", message: claim.reason });
      }
    }

    let updated = null;
    for (let attempt = 0; attempt < 5 && !updated; attempt += 1) {
      const current = attempt ? await IPAdmission.findOne(query) : existing;
      const stored = current.toObject();
      const changes = { ...patch };
      for (const key of chartKeys) {
        if (!isStaleChart(stored[key], patch[key], req.body?.base?.[key])) continue;
        const merged = req.body?.base
          ? null
          : mergeObservations(key, stored[key], patch[key]);
        if (!merged) return res.status(409).json(conflict);
        changes[key] = merged;
      }
      if (changes.procedures) {
        changes.procedures = keepBilling(stored.procedures, changes.procedures);
      }
      if (stored.eraSign) {
        // The ERA form shows these too: its signatures follow the change.
        const after = { ...stored, ...changes };
        const changed = eraContent(after) !== eraContent(stored);
        const newConsultant = String(after.doctorId || "") !== String(stored.doctorId || "");
        if (changed || newConsultant) {
          applyEraSign(after, { person: await signedIn(req), changed, newConsultant });
          Object.assign(changes, { eraSign: after.eraSign, eraWaiting: after.eraWaiting || null });
        }
      }
      updated = await IPAdmission.findOneAndUpdate(
        {
          _id: existing._id,
          hospitalId: req.hospitalId,
          // Refuses a save that landed between the check above and this write.
          ...(chartKeys.length && stored.updatedAt
            ? { updatedAt: stored.updatedAt }
            : {}),
        },
        {
          $set: changes,
          ...(newWard
            ? {
                $push: {
                  transfers: {
                    wardId: patch.wardId,
                    wardName: newWard.wardName,
                    price: Number(newWard.price) || 0,
                    transferDate: stored.transfers?.length ? localYmd() : stored.admissionDate,
                  },
                },
              }
            : {}),
          $unset: {
            repeatLabs: "",
            summarySections: "",
            dischargeMedications: "",
            chiefComplaintsPresentIllnessHistory: "",
            systemicExamination: "",
            provisionalDiagnosis: "",
          },
        },
        { new: true },
      );
    }

    if (!updated) {
      return res.status(409).json(conflict);
    }
    if (bedChange) {
      await releaseBed(req.tenantDb, req.hospitalId, {
        wardId: existing.wardId,
        bed: existing.selectedBed,
        umr: existing.UMRNo,
      });
    }

    res.json({
      ...(updated.toObject ? updated.toObject() : updated),
      ...(ipSync && !ipSync.skipped ? { ipSync: ipSync.updated } : {}),
    });
  } catch (error) {
    console.error("Error updating admission:", error);
    if (error?.code === 11000) {
      return res
        .status(409)
        .json({ message: "IP number is already used by another admission." });
    }
    res.status(500).json({ message: error.message });
  }
});

/**
 * POST /api/ip-admissions/:id/transfer-bed
 * Log bed/ward transfer
 */
router.post("/:id/transfer-bed", async (req, res) => {
  try {
    const IPAdmission = req.tenantDb.model("IPAdmission");
    const { id } = req.params;
    const { toWardId, toBed } = req.body;
    const transferDate = String(req.body.transferDate || localYmd()).slice(0, 10);

    const query = mongoose.Types.ObjectId.isValid(id)
      ? { $or: [{ _id: id }, { ipNumber: id }], hospitalId: req.hospitalId }
      : { ipNumber: id, hospitalId: req.hospitalId };

    if (!toWardId || !toBed) {
      return res
        .status(400)
        .json({ message: "toWardId and toBed are required" });
    }

    const admission = await IPAdmission.findOne(query);
    if (!admission) {
      return res.status(404).json({ message: "Admission record not found" });
    }
    if (admission.patient_status !== "Admitted") {
      return res
        .status(409)
        .json({
          message: `Cannot transfer a ${admission.patient_status} stay`,
        });
    }

    const ward = await wardFor(req.tenantDb, req.hospitalId, toWardId);
    if (!ward) return res.status(404).json({ message: "Ward not found" });
    const prevWardId = admission.wardId;
    const prevBed = admission.selectedBed;
    if (prevWardId !== toWardId) {
      const last = admission.transfers?.[admission.transfers.length - 1]?.transferDate;
      const earliest = [admission.admissionDate, last].filter(Boolean).map((d) => String(d).slice(0, 10)).sort().pop();
      if (!isDay(transferDate)) return res.status(400).json({ message: "Enter a valid transfer date" });
      if (transferDate > localYmd()) return res.status(400).json({ message: "Transfer date cannot be in the future" });
      if (earliest && transferDate < earliest) {
        return res.status(400).json({ message: "Transfer date is before the admission or the last transfer" });
      }
    }
    const sameBed = prevWardId === toWardId && prevBed === String(toBed);
    if (!sameBed) {
      const claim = await claimBed(req.tenantDb, req.hospitalId, {
        wardId: toWardId,
        bed: toBed,
        patient: await bedPatient(req, admission),
      });
      if (!claim.ok) {
        return res
          .status(409)
          .json({ code: "BED_UNAVAILABLE", message: claim.reason });
      }
    }

    // A bed change inside the same ward does not start a new billing segment.
    if (prevWardId !== toWardId) {
      admission.transfers.push({
        wardId: toWardId,
        wardName: ward.wardName,
        price: Number(ward.price) || 0,
        transferDate,
      });
    }
    admission.wardId = toWardId;
    admission.wardName = ward.wardName;
    admission.selectedBed = toBed;

    // Only move a stay that is still admitted and still in the bed we read.
    const moved = await IPAdmission.updateOne(
      {
        _id: admission._id,
        patient_status: "Admitted",
        wardId: prevWardId,
        selectedBed: prevBed,
      },
      {
        $set: {
          wardId: admission.wardId,
          wardName: admission.wardName,
          selectedBed: admission.selectedBed,
          transfers: admission.toObject().transfers,
        },
      },
    );
    if (!moved.matchedCount) {
      if (!sameBed) {
        const now = await IPAdmission.findById(admission._id).lean();
        if (now?.patient_status !== "Admitted" || now.wardId !== toWardId || now.selectedBed !== String(toBed)) {
          await releaseBed(req.tenantDb, req.hospitalId, { wardId: toWardId, bed: toBed, umr: admission.UMRNo });
        }
      }
      return res.status(409).json({ message: "This stay changed. Reload and try the transfer again." });
    }
    if (!sameBed) {
      await releaseBed(req.tenantDb, req.hospitalId, {
        wardId: prevWardId,
        bed: prevBed,
        umr: admission.UMRNo,
      }).catch((error) => console.error("Bed release failed:", error));
    }

    res.json(admission);
  } catch (error) {
    console.error("Error logging bed transfer:", error);
    res.status(500).json({ message: error.message });
  }
});

function billingFields(body, clinicalMode) {
  const out = {};
  // "not_applicable" from a clinical screen carries no bill to record.
  if (body.paymentStatus === "not_applicable" && !clinicalMode) return out;
  for (const key of ["finalBillAmount", "discount", "insurance"]) {
    if (body[key] !== undefined) out[key] = Number(body[key]) || 0;
  }
  if (body.paymentStatus !== undefined) out.paymentStatus = body.paymentStatus;
  return out;
}

/**
 * POST /api/ip-admissions/:id/discharge
 * Discharge patient, save discharge summary, finalize billing, and release bed
 */
router.post("/:id/discharge", async (req, res) => {
  try {
    const IPAdmission = req.tenantDb.model("IPAdmission");
    const Patient = req.tenantDb.model("Patient");
    const { id } = req.params;

    const body = { ...(req.body || {}) };
    if (isClinicalMode(req.entitlements)) {
      body.paymentStatus = "not_applicable";
      body.finalBillAmount = 0;
      body.discount = 0;
      body.insurance = 0;
    } else if (!canBill(req) && !body.finalBill) {
      // Doctors and nurses only discharge; the stay waits for the desk's bill.
      body.paymentStatus = "not_applicable";
    }
    const dischargeDate = body.dischargeDate || localYmd();
    const dischargeTime = body.dischargeTime || localHm();
    const dischargeCondition = body.dischargeCondition || "Stable";
    const dischargeTo = body.dischargeTo || "Home";

    const query = mongoose.Types.ObjectId.isValid(id)
      ? { $or: [{ _id: id }, { ipNumber: id }], hospitalId: req.hospitalId }
      : { ipNumber: id, hospitalId: req.hospitalId };

    const DischargeSummary = req.tenantDb.model("DischargeSummary");

    if (Number(body.discount || 0) < 0 || Number(body.insurance || 0) < 0) {
      return res.status(400).json({ message: "Discount and insurance must be zero or more" });
    }
    const dischargeDay = String(dischargeDate).slice(0, 10);
    if (!isDay(dischargeDay)) return res.status(400).json({ message: "Enter a valid discharge date" });
    if (dischargeDay > localYmd()) {
      return res.status(400).json({ message: "Discharge date cannot be in the future" });
    }
    const stay = await IPAdmission.findOne(query).lean();
    if (stay?.patient_status === "Refused Admission") {
      return res.status(409).json({
        message: "This patient was not admitted, so there is nothing to discharge",
      });
    }
    const admittedOn = stay?.admissionDate
      ? localYmd(new Date(stay.admissionDate))
      : "";
    if (admittedOn && String(dischargeDate).slice(0, 10) < admittedOn) {
      return res.status(400).json({ message: "Discharge date is before the admission date" });
    }
    const lastMove = stay?.transfers?.[stay.transfers.length - 1]?.transferDate;
    if (lastMove && stay.patient_status !== "Discharged" && dischargeDay < String(lastMove).slice(0, 10)) {
      return res.status(400).json({ message: "Discharge date is before the last ward transfer" });
    }

    // The final bill is checked before anything changes, so a patient is never
    // discharged on a bill that then cannot be saved.
    const bill = isClinicalMode(req.entitlements) ? null : body.finalBill;
    if (bill && stay) {
      if (!canBill(req)) {
        return res.status(403).json({ message: "Only billing staff can make the final bill" });
      }
      Object.assign(bill, {
        receiptType: "Final Bill",
        type: "advance",
        visitType: "IP",
        admissionId: String(stay._id),
        patientId: stay.UMRNo,
        dischargeDate: dischargeDay,
      });
      const problem = billProblem(bill);
      if (problem) return res.status(400).json({ message: problem });
      const settled = await findFinalBill(req.tenantDb, req.hospitalId, stay._id);
      if (!settled && body.confirmTotals !== true) {
        const money = await stayMoney({
          tenantDb: req.tenantDb,
          hospitalId: req.hospitalId,
          stay,
          dischargeDate: stay.patient_status === "Discharged" ? stay.dischargeDate || dischargeDay : dischargeDay,
        });
        if (
          Math.abs(money.total - Number(bill.totalBill || 0)) > 1 ||
          Math.abs(money.received - Number(bill.totalPaid || 0)) > 1
        ) {
          return res.status(409).json({
            code: "BILL_CHANGED",
            message: "A bill or payment was added after this page was opened. Check the new amounts and try again.",
          });
        }
      }
    }
    const saveFinalBill = async () =>
      bill
        ? (
            await saveReceipt({
              tenantDb: req.tenantDb,
              hospitalId: req.hospitalId,
              user: { ...req.user, name: await staffName(req) },
              body: bill,
            })
          ).receipt
        : undefined;

    // Atomic status flip so two concurrent discharge calls cannot both win.
    const admission = await IPAdmission.findOneAndUpdate(
      { ...query, patient_status: { $ne: "Discharged" } },
      {
        $set: {
          patient_status: "Discharged",
          dischargedAt: body.dischargedAt || new Date().toISOString(),
          dischargeDate,
          dischargeTime,
          dischargeCondition,
          dischargeTo,
          dischargeDestination: body.dischargeDestination || dischargeTo,
          ...billingFields(body, isClinicalMode(req.entitlements)),
        },
      },
      { new: true },
    );
    if (!admission) {
      const existing = await IPAdmission.findOne(query);
      if (!existing) {
        return res.status(404).json({ message: "Admission record not found" });
      }
      const unbilled = ["", "pending", "not_applicable"].includes(
        String(existing.paymentStatus || "").toLowerCase(),
      );
      const finalBill = await saveFinalBill();
      if (unbilled && (finalBill || Number(body.finalBillAmount) > 0) && canBill(req)) {
        Object.assign(existing, billingFields(body, isClinicalMode(req.entitlements)));
        await existing.save();
      }
      // Finish anything an earlier, failed attempt left undone.
      const reused = await IPAdmission.exists({
        hospitalId: req.hospitalId,
        wardId: existing.wardId,
        selectedBed: existing.selectedBed,
        patient_status: "Admitted",
      });
      if (!reused) {
        await releaseBed(req.tenantDb, req.hospitalId, {
          wardId: existing.wardId,
          bed: existing.selectedBed,
          umr: existing.UMRNo,
        }).catch((error) => console.error("Discharge bed release failed:", error));
      }
      const hasSummary = await DischargeSummary.exists({
        hospitalId: req.hospitalId,
        admissionId: existing._id,
      });
      if (!hasSummary) {
        await DischargeSummary.create({
          hospitalId: req.hospitalId,
          patientId: existing.patientId,
          admissionId: existing._id,
          ipNumber: existing.ipNumber,
          UMRNo: existing.UMRNo,
          admissionDate: existing.admissionDate,
          dischargeDate: existing.dischargeDate,
          dischargeTime: existing.dischargeTime,
          dischargeCondition: existing.dischargeCondition,
          finalDiagnosis: body.finalDiagnosis,
          hospitalCourse: body.hospitalCourse,
          dischargeInstructions: body.dischargeInstructions,
        });
      }
      return res.json({
        message: "Patient already discharged",
        alreadyDischarged: true,
        admission: existing,
        finalBill,
      });
    }

    await releaseBed(req.tenantDb, req.hospitalId, {
      wardId: admission.wardId,
      bed: admission.selectedBed,
      umr: admission.UMRNo,
    }).catch((error) => console.error("Discharge bed release failed:", error));

    const finalBill = await saveFinalBill();

    // Only write clinical fields the caller actually sent, so a billing-only
    // discharge never blanks or un-signs the doctor's summary.
    const summarySet = {
      hospitalId: req.hospitalId,
      patientId: admission.patientId,
      admissionId: admission._id,
      ipNumber: admission.ipNumber,
      UMRNo: admission.UMRNo,
      admissionDate: admission.admissionDate,
      dischargeDate,
      dischargeTime,
    };
    for (const key of [
      "lengthOfStay",
      "dischargeCondition",
      "dischargeDestination",
      "dischargeTo",
      "finalDiagnosis",
      "hospitalCourse",
      "dischargeInstructions",
      "dangerSigns",
      "followUpPlan",
      "counselling",
      "summarySections",
      "dischargeMedications",
      "repeatLabs",
      "procedures",
    ]) {
      if (body[key] !== undefined) summarySet[key] = body[key];
    }
    if (body.dischargeSummary !== undefined)
      summarySet.summary = body.dischargeSummary;
    if (body.dischargeSummaryType !== undefined)
      summarySet.summaryType = body.dischargeSummaryType;

    // A signed summary stays exactly as the doctor signed it.
    let summary = await DischargeSummary.findOne({
      hospitalId: req.hospitalId,
      admissionId: admission._id,
      dischargeSummaryStatus: "approved",
    });
    try {
      if (!summary)
      summary = await DischargeSummary.findOneAndUpdate(
        { hospitalId: req.hospitalId, admissionId: admission._id },
        { $set: summarySet },
        {
          upsert: true,
          new: true,
          setDefaultsOnInsert: true,
          sort: { updatedAt: -1 },
        },
      );
    } catch (error) {
      if (error?.code !== 11000) throw error;
      summary = await DischargeSummary.findOneAndUpdate(
        { hospitalId: req.hospitalId, admissionId: admission._id },
        { $set: summarySet },
        { new: true },
      );
    }

    const patient = await Patient.findById(admission.patientId);
    const { presentPatient } = require("../utils/patientFields");

    res.json({
      message: "Patient discharged successfully",
      admission,
      dischargeSummary: summary,
      finalBill,
      patient: patient
        ? presentPatient(patient, { roster: "discharged" })
        : null,
    });
  } catch (error) {
    console.error("Error discharging patient:", error);
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
