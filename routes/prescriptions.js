const express = require("express");
const { applyBranchFilter, branchFilter, hasBranch } = require("../utils/branchScope");
const mongoose = require("mongoose");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { localYmd } = require("../utils/localDate");
const { resolveTenantConnection: getTenantConnection } = require("../utils/tenantRouter");
const Hospital = require("../models/Hospital");
const {
  createPrescriptionToken,
  verifyPrescriptionToken,
} = require("../utils/prescriptionToken");
const {
  sendPrescriptionWhatsApp,
  mapWhatsAppHttpError,
} = require("../utils/whatsappCloud");
const { isClinicalMode } = require("../utils/clinicalMode");
const { buildPublicViewUrl } = require("../utils/publicLinks");
const {
  normalizeId,
  assertPrescriptionIdAvailable,
} = require("../utils/syncHospitalIds");

function slimDosage(dose = {}) {
  return {
    time: dose.time || "",
    amount: dose.amount,
    unit: dose.unit || "",
    beforeFood: Boolean(dose.beforeFood),
  };
}

function slimMedicine(med = {}) {
  return {
    lineId: med.lineId,
    item_code: med.item_code,
    name: med.name || med.medicine_name,
    medicine_name: med.medicine_name || med.name,
    description: med.description,
    correctedName: med.correctedName,
    type: med.type,
    generic_name: med.generic_name,
    dosage: med.dosage,
    timing: med.timing,
    frequency: med.frequency,
    duration: med.duration,
    durationText: med.durationText,
    quantity: med.quantity,
    dosages: Array.isArray(med.dosages) ? med.dosages.map(slimDosage) : [],
    patientDirections: med.patientDirections,
    directions: med.directions,
    instructions: med.instructions,
    route: med.route || "Oral",
    sequenceGroup: med.sequenceGroup,
    sequenceIndex: med.sequenceIndex,
    sequenceLabel: med.sequenceLabel,
  };
}

function cleanAndDeduplicateServerNote(text) {
  if (!text || !String(text).trim()) return "";
  const raw = String(text).trim();
  const SECTION_REGEX =
    /^(Complaints|History|Examination|Vitals|Diagnosis|Medicines?|Medications?|Rx|Investigations?|Labs?|Lab\s*Tests?|Procedures?|Advice|Past Medical History|Provisional Diagnosis)\s*:\s*(.*)$/i;

  const lines = raw.split(/\r?\n/);
  const hasSections = lines.some((l) => SECTION_REGEX.test(l.trim()));

  if (hasSections) {
    const sections = new Map();
    const preamble = [];
    let currentKey = null;

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const match = line.trim().match(SECTION_REGEX);
      if (match) {
        let key = match[1].trim();
        const lower = key.toLowerCase();
        if (lower === "provisional diagnosis") key = "Diagnosis";
        else if (lower === "past medical history") key = "History";
        else {
          key = key.charAt(0).toUpperCase() + key.slice(1);
        }

        if (!sections.has(key)) {
          sections.set(key, []);
        }
        currentKey = key;
        const inline = match[2]?.trim();
        if (inline) {
          const bullet = inline.replace(/^[-*•]\s*/, "").trim();
          if (bullet) sections.get(key).push(bullet);
        }
        continue;
      }

      if (!currentKey) {
        if (line.trim()) preamble.push(line.trim());
        continue;
      }

      const bullet = line
        .trim()
        .replace(/^[-*•]\s*/, "")
        .trim();
      if (bullet) sections.get(currentKey).push(bullet);
    }

    const parts = [];
    if (preamble.length > 0) {
      const uniquePreamble = [...new Set(preamble)];
      parts.push(uniquePreamble.map((p) => `• ${p}`).join("\n"));
    }

    const order = [
      "Complaints",
      "History",
      "Examination",
      "Diagnosis",
      "Advice",
      "Procedures",
    ];
    for (const k of sections.keys()) {
      if (!order.includes(k)) order.push(k);
    }

    for (const k of order) {
      const bullets = sections.get(k);
      if (!bullets || !bullets.length) continue;
      const seen = new Set();
      const unique = [];
      for (const b of bullets) {
        const bl = b.toLowerCase();
        if (!seen.has(bl)) {
          seen.add(bl);
          unique.push(`• ${b}`);
        }
      }
      if (unique.length > 0) {
        parts.push(`${k}:\n${unique.join("\n")}`);
      }
    }
    if (parts.length > 0) {
      return parts.join("\n\n").trim();
    }
  }

  const paragraphs = raw
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const seen = new Set();
  const uniqueParas = [];
  for (const p of paragraphs) {
    const lower = p.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      uniqueParas.push(p);
    }
  }
  return uniqueParas.join("\n\n");
}

function buildPublicPatient(patient) {
  return {
    name: patient.name,
    age: patient.age,
    gender: patient.gender,
    UMRNo: patient.UMRNo,
    phone: patient.phone,
    pastMedicalHistory: patient.pastMedicalHistory || "",
    allergiesHistory: patient.allergiesHistory || "",
  };
}

function sanitizeSummaryHtml(html) {
  if (!html || typeof html !== "string") return "";
  return html
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, "")
    .replace(/\son\w+\s*=\s*(['"]).*?\1/gi, "")
    .replace(/javascript:/gi, "");
}

async function buildPublicDischargeSummary(
  connection,
  { hospitalId, hospitalObjectId, umrNo, admissionId },
) {
  const DischargeSummary = connection.model("DischargeSummary");
  const Patient = connection.model("Patient");
  const query = { UMRNo: umrNo, hospitalId: hospitalObjectId };
  if (admissionId && mongoose.Types.ObjectId.isValid(admissionId)) {
    query.admissionId = new mongoose.Types.ObjectId(admissionId);
  }

  const draft = await DischargeSummary.findOne(query)
    .sort({ updatedAt: -1 })
    .lean();
  const summaryHtml = sanitizeSummaryHtml(draft?.summary || "");
  if (!draft || !summaryHtml.trim()) return null;

  const patient = await Patient.findOne({
    UMRNo: umrNo,
    hospitalId: hospitalObjectId,
  })
    .select("name age gender UMRNo phone consultantDoctor")
    .lean();

  const hospital = await Hospital.findById(hospitalId)
    .select("name address city state zipCode phone logoUrl")
    .lean();
  const doctorName =
    draft.dischargeSummaryMeta?.approvedBy?.name ||
    patient?.consultantDoctor ||
    "";

  return {
    documentType: "dischargeSummary",
    hospital: buildPublicHospital(hospital),
    doctor: doctorName ? { name: doctorName } : null,
    patient: {
      name: patient?.name || "Patient",
      age: patient?.age || "",
      gender: patient?.gender || "",
      UMRNo: patient?.UMRNo || umrNo,
      phone: patient?.phone || "",
    },
    summary: {
      html: summaryHtml,
      ipNumber: draft.ipNumber || "",
      admissionDate: draft.admissionDate || "",
      dischargeDate: draft.dischargeDate || "",
      dischargeTime: draft.dischargeTime || "",
      status: draft.dischargeSummaryStatus || "draft",
    },
  };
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

function buildPublicPrescription(prescription) {
  if (!prescription) return null;
  const vitals = Array.isArray(prescription.vitals)
    ? prescription.vitals.map((v) => ({
        time: v.time,
        temperature: v.temperature,
        heartRate: v.heartRate,
        bloodPressure: v.bloodPressure,
        spo2: v.spo2,
      }))
    : [];
  const doctorNotes = Array.isArray(prescription.doctorNotes)
    ? prescription.doctorNotes.map((n) => ({ content: n?.content || "" }))
    : [];
  const diagnosticData = Array.isArray(prescription.diagnosticData)
    ? prescription.diagnosticData.map((t) => ({ name: t?.name || "" }))
    : [];
  const medicineData = Array.isArray(prescription.medicineData)
    ? prescription.medicineData.map(slimMedicine)
    : [];

  return {
    prescriptionId: prescription.prescriptionId,
    date: prescription.date,
    doctorId: prescription.doctorId,
    symptoms: prescription.symptoms || "",
    pastMedicalHistory: prescription.pastMedicalHistory || "",
    allergiesHistory: prescription.allergiesHistory || "",
    provisionalDiagnosis: prescription.provisionalDiagnosis || "",
    weight: prescription.weight,
    height: prescription.height,
    vitals,
    doctorNotes,
    diagnosticData,
    medicineData,
  };
}

/**
 * PUBLIC (no auth): view a prescription via a signed token.
 * Defined BEFORE applyTenantEntitlements so the auth middleware does not apply.
 * GET /api/prescriptions/public/:token
 */
router.get("/public/:token", async (req, res) => {
  try {
    let decoded;
    try {
      decoded = verifyPrescriptionToken(req.params.token);
    } catch (err) {
      return res.status(400).json({ message: "Invalid or expired link." });
    }

    const { hospitalId, patientId, prescriptionId, kind, admissionId } =
      decoded;

    if (!mongoose.Types.ObjectId.isValid(hospitalId)) {
      return res.status(400).json({ message: "Invalid or expired link." });
    }
    const hospitalObjectId = new mongoose.Types.ObjectId(hospitalId);

    if (kind === "ds") {
      const connection = await getTenantConnection(hospitalId);
      if (!connection) {
        return res
          .status(500)
          .json({ message: "Unable to load discharge summary." });
      }
      const payload = await buildPublicDischargeSummary(connection, {
        hospitalId,
        hospitalObjectId,
        umrNo: patientId,
        admissionId: admissionId || prescriptionId,
      });
      if (!payload) {
        return res
          .status(404)
          .json({ message: "Discharge summary not found." });
      }
      return res.json(payload);
    }

    const connection = await getTenantConnection(hospitalId);
    if (!connection) {
      return res.status(500).json({ message: "Unable to load prescription." });
    }

    const Prescription = connection.model("Prescription");
    const Patient = connection.model("Patient");
    const Staff = connection.model("Staff");
    const rxId = String(prescriptionId);

    // 1. Try fetching directly from standalone Prescription collection
    let prescription = await Prescription.findOne({
      hospitalId: hospitalObjectId,
      prescriptionId: rxId,
    }).lean();

    let patientDoc = null;

    if (prescription) {
      patientDoc = await Patient.findById(prescription.patientId)
        .select(
          "name age gender UMRNo phone allergiesHistory pastMedicalHistory",
        )
        .lean();
    } else {
      // 2. Legacy fallback: query embedded array in Patient
      const [patientRow] = await Patient.aggregate([
        { $match: { UMRNo: patientId, hospitalId: hospitalObjectId } },
        {
          $project: {
            name: 1,
            age: 1,
            gender: 1,
            UMRNo: 1,
            phone: 1,
            allergiesHistory: 1,
            pastMedicalHistory: 1,
            prescriptionsMeta: {
              $map: {
                input: { $ifNull: ["$prescriptions", []] },
                as: "p",
                in: {
                  prescriptionId: "$$p.prescriptionId",
                  date: "$$p.date",
                },
              },
            },
            prescription: {
              $first: {
                $filter: {
                  input: { $ifNull: ["$prescriptions", []] },
                  as: "p",
                  cond: {
                    $eq: [{ $toString: "$$p.prescriptionId" }, rxId],
                  },
                },
              },
            },
          },
        },
      ]);

      if (patientRow && patientRow.prescription) {
        prescription = patientRow.prescription;
        patientDoc = patientRow;
      }
    }

    if (!prescription || !patientDoc) {
      return res.status(404).json({ message: "Prescription not found." });
    }

    const doctorPromise = prescription.doctorId
      ? Staff.findOne(
          { id: prescription.doctorId },
          {
            name: 1,
            qualification: 1,
            specialization: 1,
            id: 1,
            signatureUrl: 1,
          },
        )
          .lean()
          .catch(() => null)
      : Promise.resolve(null);

    const hospitalPromise = Hospital.findById(hospitalId)
      .select("name address city state zipCode phone logoUrl")
      .lean();

    const Stamp = connection.model("Stamp");
    const stampsPromise = Stamp.find({ isActive: true })
      .lean()
      .catch(() => []);

    const [doctorDoc, hospital, stamps] = await Promise.all([
      doctorPromise,
      hospitalPromise,
      stampsPromise,
    ]);

    const doctor = doctorDoc
      ? {
          name: doctorDoc.name,
          qualification: doctorDoc.qualification,
          specialization: doctorDoc.specialization,
          signatureUrl: doctorDoc.signatureUrl || null,
        }
      : null;

    const activeStamps = (stamps || []).filter((s) => s.isActive !== false);
    // StampManagement has no OPD/Consultation dept — use General when present
    const departmentStamp =
      activeStamps.find(
        (s) =>
          ["General", "OPD", "Consultation"].includes(s.department) &&
          s.category === "department",
      ) ||
      activeStamps.find((s) =>
        ["General", "OPD", "Consultation"].includes(s.department),
      ) ||
      null;

    const hospitalStamp =
      activeStamps.find((s) => s.category === "hospital") || null;

    return res.json({
      hospital: buildPublicHospital(hospital),
      doctor,
      patient: buildPublicPatient(patientDoc),
      prescription: buildPublicPrescription(prescription),
      departmentStamp: departmentStamp
        ? { imageUrl: departmentStamp.imageUrl, name: departmentStamp.name }
        : null,
      hospitalStamp: hospitalStamp
        ? { imageUrl: hospitalStamp.imageUrl, name: hospitalStamp.name }
        : null,
    });
  } catch (error) {
    console.error("Public prescription view error:", error);
    return res.status(500).json({ message: "Unable to load prescription." });
  }
});

// Everything below requires authentication + active subscription + tenant DB
applyTenantEntitlements(router, { moduleKey: "core" });

const {
  resolveRequestDoctorIds,
  isDoctorRole,
} = require("../utils/doctorPatientAccess");

function buildDateStringRange(fromDate, toDate) {
  const start = fromDate ? String(fromDate).slice(0, 10) : null;
  const end = toDate ? String(toDate).slice(0, 10) : null;
  if (!start && !end) return null;
  const range = {};
  if (start) range.$gte = start;
  // Covers both "yyyy-MM-dd" and full ISO timestamps for the end day
  if (end) range.$lte = `${end}T23:59:59.999Z`;
  return range;
}

function enrichQueueRow(rx, patientMap) {
  const patient =
    patientMap.get(String(rx.patientId || "")) ||
    patientMap.get(String(rx.UMRNo || "")) ||
    null;

  return {
    ...rx,
    patientId: rx.patientId,
    UMRNo: rx.UMRNo || patient?.UMRNo || "",
    name: patient?.name || rx.patientName || "",
    age: patient?.age,
    gender: patient?.gender,
    phone: patient?.phone,
    allergiesHistory: patient?.allergiesHistory || "",
    pastMedicalHistory: patient?.pastMedicalHistory || "",
    paymentMethod: rx.paymentMethod || "Personal",
    insurance_provider: rx.insurance_provider || "",
    patient_type: "OP",
    active: true,
    registration_date: patient?.registration_date,
    consultantDoctor: rx.consultantDoctor || rx.doctorName || "",
    visitDate: rx.date,
    prescriptionId: rx.prescriptionId,
  };
}

/**
 * GET /api/prescriptions/queue
 * OPD visit queue — one row per Prescription (visit), joined with patient master.
 * Query: page, limit, search, fromDate, toDate, doctorId
 */
router.get("/queue", async (req, res) => {
  try {
    const Prescription = req.tenantDb.model("Prescription");
    const Patient = req.tenantDb.model("Patient");
    const {
      page = 1,
      limit = 20,
      search = "",
      fromDate = "",
      toDate = "",
      doctorId = "",
    } = req.query;

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const andConditions = [{ hospitalId: req.hospitalId }];
    if (hasBranch(req)) andConditions.push(branchFilter(req));

    const dateRange = buildDateStringRange(fromDate, toDate);
    if (dateRange) {
      andConditions.push({ date: dateRange });
    }

    if (doctorId) {
      andConditions.push({ doctorId: String(doctorId) });
    } else if (isDoctorRole(req)) {
      const doctorIds = await resolveRequestDoctorIds(req);
      if (doctorIds.length) {
        andConditions.push({ doctorId: { $in: doctorIds } });
      }
    }

    if (search && String(search).trim().length >= 2) {
      const term = String(search).trim();
      const patientMatches = await Patient.find({
        hospitalId: req.hospitalId,
        $or: [
          { UMRNo: { $regex: term, $options: "i" } },
          { name: { $regex: term, $options: "i" } },
          { phone: { $regex: term, $options: "i" } },
        ],
      })
        .select("_id UMRNo")
        .lean();

      const patientIds = patientMatches.map((p) => p._id);
      const umrNos = patientMatches.map((p) => p.UMRNo).filter(Boolean);

      andConditions.push({
        $or: [
          { UMRNo: { $regex: term, $options: "i" } },
          { prescriptionId: { $regex: term, $options: "i" } },
          ...(patientIds.length ? [{ patientId: { $in: patientIds } }] : []),
          ...(umrNos.length ? [{ UMRNo: { $in: umrNos } }] : []),
        ],
      });
    }

    const filter =
      andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const [total, prescriptions] = await Promise.all([
      Prescription.countDocuments(filter),
      Prescription.find(filter)
        .sort({ date: -1, createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
    ]);

    const patientIdSet = new Set();
    const umrSet = new Set();
    for (const rx of prescriptions) {
      if (rx.patientId) patientIdSet.add(String(rx.patientId));
      if (rx.UMRNo) umrSet.add(String(rx.UMRNo));
    }

    const patients = await Patient.find({
      hospitalId: req.hospitalId,
      $or: [
        ...(patientIdSet.size
          ? [
              {
                _id: {
                  $in: [...patientIdSet]
                    .filter((id) => mongoose.Types.ObjectId.isValid(id))
                    .map((id) => new mongoose.Types.ObjectId(id)),
                },
              },
            ]
          : []),
        ...(umrSet.size ? [{ UMRNo: { $in: [...umrSet] } }] : []),
      ],
    })
      .select(
        "name age gender phone UMRNo allergiesHistory pastMedicalHistory paymentMethod insurance_provider patient_type active registration_date",
      )
      .lean();

    const patientMap = new Map();
    for (const p of patients) {
      patientMap.set(String(p._id), p);
      if (p.UMRNo) patientMap.set(String(p.UMRNo), p);
    }

    const rows = prescriptions.map((rx) => enrichQueueRow(rx, patientMap));

    res.json({
      visits: rows,
      prescriptions: rows,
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
    console.error("Error fetching OPD prescription queue:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * POST /api/prescriptions/check-in
 * Create today's OP visit for an existing patient (returning patient / front-desk check-in).
 * Idempotent for same patient+doctor+day when reuseToday=true (default).
 */
router.post("/check-in", async (req, res) => {
  try {
    const Prescription = req.tenantDb.model("Prescription");
    const Patient = req.tenantDb.model("Patient");
    const {
      patientId,
      UMRNo,
      doctorId,
      doctorName,
      consultantDoctor,
      reuseToday = true,
      duplicatePastRx = false,
      forceNew = false,
      prescriptionId: requestedPrescriptionId,
      opNumber,
      opNo,
    } = req.body || {};

    let patient = null;
    if (patientId && mongoose.Types.ObjectId.isValid(patientId)) {
      patient = await Patient.findOne({
        _id: patientId,
        hospitalId: req.hospitalId,
      });
    }
    if (!patient && UMRNo) {
      patient = await Patient.findOne({
        UMRNo,
        hospitalId: req.hospitalId,
      });
    }
    if (!patient) {
      return res.status(404).json({ message: "Patient not found" });
    }

    let resolvedDoctorId = doctorId || "";
    let resolvedDoctorName = consultantDoctor || doctorName || "";

    if (isDoctorRole(req) && !resolvedDoctorId) {
      const ids = await resolveRequestDoctorIds(req);
      resolvedDoctorId = ids[0] || req.user?.id || "";
      resolvedDoctorName = resolvedDoctorName || req.user?.name || "";
    }

    if (!resolvedDoctorId) {
      resolvedDoctorId = patient.doctorId || "";
      resolvedDoctorName = resolvedDoctorName || patient.consultantDoctor || "";
    }

    if (!resolvedDoctorId) {
      return res.status(400).json({
        message: "doctorId is required to check in an OP visit",
      });
    }

    const today = localYmd();
    const dateRange = buildDateStringRange(today, today);

    const releaseCheckin =
      reuseToday && !forceNew
        ? await acquireKeyLock(
            `${req.hospitalId}:${patient._id}:${resolvedDoctorId}:${today}`,
          )
        : () => {};
    try {
      if (reuseToday && !forceNew) {
        const existing = await Prescription.findOne({
          hospitalId: req.hospitalId,
          $or: [{ patientId: patient._id }, { UMRNo: patient.UMRNo }],
          doctorId: String(resolvedDoctorId),
          date: dateRange,
        })
          .sort({ createdAt: -1 })
          .lean();

        if (existing) {
          return res.json({
            message: "Today's visit already exists",
            created: false,
            prescription: existing,
            patient,
          });
        }
      }

      // Duplicate past visit Rx (entire prescription: medicines, tests, diagnosis, complaints, vitals)
      let pastMedicineData = [];
      let pastDiagnosticData = [];
      let pastDoctorNotes = [];
      let pastSymptoms = "";
      let pastProvisionalDiagnosis = "";
      let pastWeight = "";
      let pastHeight = "";

      const allowDuplicateRx = req.user?.type === "Doctor";
      if (
        allowDuplicateRx &&
        (duplicatePastRx === true || duplicatePastRx === "true")
      ) {
        const pastPrescription = await Prescription.findOne({
          hospitalId: req.hospitalId,
          $or: [{ patientId: patient._id }, { UMRNo: patient.UMRNo }],
        })
          .sort({ createdAt: -1 })
          .lean();

        if (pastPrescription) {
          if (
            Array.isArray(pastPrescription.medicineData) &&
            pastPrescription.medicineData.length > 0
          ) {
            pastMedicineData = pastPrescription.medicineData.map((m, idx) => ({
              ...m,
              lineId: `med_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
              pharmacyBilled: false,
              indentSent: false,
              billedQuantity: 0,
              dispensed: false,
              status: "active",
            }));
          }

          if (
            Array.isArray(pastPrescription.diagnosticData) &&
            pastPrescription.diagnosticData.length > 0
          ) {
            pastDiagnosticData = pastPrescription.diagnosticData.map(
              (t, idx) => ({
                ...t,
                lineId: `test_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
                labBilled: false,
                indentSent: false,
                billedQuantity: 0,
                status: "active",
              }),
            );
          }

          if (
            Array.isArray(pastPrescription.doctorNotes) &&
            pastPrescription.doctorNotes.length > 0
          ) {
            const rawJoined = pastPrescription.doctorNotes
              .map((n) => (n?.content || "").trim())
              .filter(Boolean)
              .join("\n\n");
            const cleanText = cleanAndDeduplicateServerNote(rawJoined);
            if (cleanText) {
              pastDoctorNotes = [
                {
                  content: cleanText,
                  doctorId: String(resolvedDoctorId || ""),
                  doctorName: resolvedDoctorName || "",
                  time: new Date().toISOString(),
                },
              ];
            }
          } else if (pastSymptoms || pastProvisionalDiagnosis) {
            const noteParts = [];
            if (pastSymptoms) noteParts.push(`Complaints:\n${pastSymptoms}`);
            if (pastPrescription.pastMedicalHistory) {
              noteParts.push(
                `Past Medical History:\n${pastPrescription.pastMedicalHistory}`,
              );
            }
            if (pastProvisionalDiagnosis) {
              noteParts.push(
                `Provisional Diagnosis:\n${pastProvisionalDiagnosis}`,
              );
            }
            if (noteParts.length > 0) {
              pastDoctorNotes = [
                {
                  content: noteParts.join("\n\n"),
                  time: new Date().toISOString(),
                  doctorId: String(resolvedDoctorId || ""),
                  doctorName: resolvedDoctorName || "",
                },
              ];
            }
          }

          pastSymptoms = pastPrescription.symptoms || "";
          pastProvisionalDiagnosis =
            pastPrescription.provisionalDiagnosis || "";
          pastWeight = pastPrescription.weight || "";
          pastHeight = pastPrescription.height || "";
        }
      }

      const clinical = isClinicalMode(req.entitlements);
      let prescriptionId = clinical
        ? normalizeId(requestedPrescriptionId || opNumber || opNo)
        : "";
      if (!prescriptionId) {
        prescriptionId = `RX-${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}`;
      } else {
        const opError = await assertPrescriptionIdAvailable(
          req.tenantDb,
          req.hospitalId,
          prescriptionId,
        );
        if (opError) {
          return res.status(409).json({ message: opError });
        }
      }
      const prescriptionDoc = new Prescription({
        prescriptionId,
        hospitalId: req.hospitalId,
        patientId: patient._id,
        UMRNo: patient.UMRNo,
        doctorId: String(resolvedDoctorId),
        doctorName: resolvedDoctorName,
        consultantDoctor: resolvedDoctorName,
        date: localYmd(),
        symptoms: pastSymptoms || "",
        provisionalDiagnosis: pastProvisionalDiagnosis || "",
        weight: pastWeight || "",
        height: pastHeight || "",
        vitals: [],
        doctorNotes: pastDoctorNotes,
        nurseNotes: [],
        diagnosticData: pastDiagnosticData,
        medicineData: pastMedicineData,
        paymentMethod: "Personal",
        insurance_provider: "",
        insurance_providerId: "",
        policy_number: "",
        pharmacyStatus: "pending",
      });
      await prescriptionDoc.save();

      const IPAdmission = req.tenantDb.model("IPAdmission");
      const { presentPatient } = require("../utils/patientFields");
      const open = await IPAdmission.findOne({
        hospitalId: req.hospitalId,
        patientId: patient._id,
        patient_status: "Admitted",
      }).lean();

      res.status(201).json({
        message: "Patient checked in for today's OP visit",
        created: true,
        prescription: prescriptionDoc.toObject(),
        patient: presentPatient(patient, { admission: open }),
      });
    } finally {
      releaseCheckin();
    }
  } catch (error) {
    console.error("Error checking in OP visit:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * GET /api/prescriptions
 * List prescriptions (e.g. for pharmacy queue, status filter)
 */
router.get("/", async (req, res) => {
  try {
    const Prescription = req.tenantDb.model("Prescription");
    const { status, doctorId, date, limit = 50, skip = 0 } = req.query;

    const filter = { hospitalId: req.hospitalId };
    applyBranchFilter(req, filter);
    if (status) filter.pharmacyStatus = status;
    if (doctorId) filter.doctorId = doctorId;
    if (date) filter.date = date;

    const prescriptions = await Prescription.find(filter)
      .sort({ createdAt: -1 })
      .skip(Number(skip))
      .limit(Number(limit))
      .lean();

    res.json(prescriptions);
  } catch (error) {
    console.error("Error fetching prescriptions:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * GET /api/prescriptions/patient/:patientId
 * Get all prescriptions for a specific patient (by UMRNo or _id)
 */
router.get("/patient/:patientId", async (req, res) => {
  try {
    const Prescription = req.tenantDb.model("Prescription");
    const Patient = req.tenantDb.model("Patient");
    const { patientId } = req.params;

    // Search by ObjectId or UMRNo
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

    // Build query clauses for patient
    const orClauses = [{ UMRNo: patientId }];
    if (mongoose.Types.ObjectId.isValid(patientId)) {
      orClauses.push({ patientId: new mongoose.Types.ObjectId(patientId) });
    }
    if (patient) {
      orClauses.push({ patientId: patient._id });
      if (patient.UMRNo) orClauses.push({ UMRNo: patient.UMRNo });
    }

    // 1. Fetch from standalone Prescription collection
    let prescriptions = await Prescription.find({
      hospitalId: req.hospitalId,
      $or: orClauses,
    })
      .sort({ createdAt: -1 })
      .lean();

    // 2. Include any legacy embedded prescriptions from Patient document if not already in standalone
    if (
      patient &&
      Array.isArray(patient.prescriptions) &&
      patient.prescriptions.length > 0
    ) {
      const existingIds = new Set(
        prescriptions.map((p) => String(p.prescriptionId || p._id || "")),
      );
      for (const embedded of patient.prescriptions) {
        const eid = String(embedded.prescriptionId || embedded._id || "");
        if (eid && !existingIds.has(eid)) {
          prescriptions.push(embedded);
        }
      }
    }

    res.json(prescriptions || []);
  } catch (error) {
    console.error("Error fetching patient prescriptions:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * GET /api/prescriptions/:id
 * Get single prescription by ID
 */
router.get("/:id", async (req, res) => {
  try {
    const Prescription = req.tenantDb.model("Prescription");
    const rawId = decodeURIComponent(String(req.params.id || "").trim());

    let prescription = null;
    if (mongoose.Types.ObjectId.isValid(rawId)) {
      if (req.hospitalId) {
        prescription = await Prescription.findOne({
          _id: rawId,
          hospitalId: req.hospitalId,
        }).lean();
      }
      if (!prescription) {
        prescription = await Prescription.findById(rawId).lean();
      }
    }
    if (!prescription) {
      if (req.hospitalId) {
        prescription = await Prescription.findOne({
          prescriptionId: rawId,
          hospitalId: req.hospitalId,
        }).lean();
      }
      if (!prescription) {
        prescription = await Prescription.findOne({
          prescriptionId: rawId,
        }).lean();
      }
    }

    if (!prescription) {
      return res.status(404).json({ message: "Prescription not found" });
    }

    res.json(prescription);
  } catch (error) {
    console.error("Error fetching prescription:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * POST /api/prescriptions
 * Create a new prescription in dedicated collection
 */
router.post("/", async (req, res) => {
  try {
    const Prescription = req.tenantDb.model("Prescription");
    const Patient = req.tenantDb.model("Patient");

    const {
      patientId,
      UMRNo,
      prescriptionId: rawPrescriptionId,
      opNumber,
      opNo,
      doctorId,
      doctorName,
      consultantDoctor,
      department,
      date = localYmd(),
      symptoms,
      provisionalDiagnosis,
      weight,
      height,
      vitals,
      doctorNotes,
      nurseNotes,
      diagnosticData,
      medicineData,
      paymentMethod,
      insurance_provider,
      insurance_providerId,
      policy_number,
      coPayPercentage,
      coPayLimit,
      coPayType,
      coverage,
      expiry_date,
      commissionEarnerType,
      commissionEarnerId,
      commissionEarnerName,
      commissionRates,
    } = req.body;

    if (!doctorId) {
      return res.status(400).json({ message: "doctorId is required" });
    }

    // Resolve patient record
    let patient = null;
    if (patientId && mongoose.Types.ObjectId.isValid(patientId)) {
      patient = await Patient.findOne({
        _id: patientId,
        hospitalId: req.hospitalId,
      });
    }
    if (!patient && UMRNo) {
      patient = await Patient.findOne({ UMRNo, hospitalId: req.hospitalId });
    }

    if (!patient) {
      return res
        .status(404)
        .json({ message: "Patient not found for prescription" });
    }

    const clinical = isClinicalMode(req.entitlements);
    let prescriptionId = clinical
      ? normalizeId(rawPrescriptionId || opNumber || opNo)
      : "";
    if (clinical && !prescriptionId) {
      return res.status(400).json({
        message: "OP number is required for clinical mode.",
      });
    }
    if (!prescriptionId) {
      prescriptionId = `RX-${Date.now()}-${Math.floor(Math.random() * 9000 + 1000)}`;
    } else {
      const opError = await assertPrescriptionIdAvailable(
        req.tenantDb,
        req.hospitalId,
        prescriptionId,
      );
      if (opError) {
        return res.status(409).json({ message: opError });
      }
    }

    const resolvedConsultant = consultantDoctor || doctorName || "";
    const resolvedDoctorName = doctorName || resolvedConsultant;

    const prescriptionDoc = new Prescription({
      prescriptionId,
      hospitalId: req.hospitalId,
      patientId: patient._id,
      UMRNo: patient.UMRNo || UMRNo,
      doctorId: String(doctorId),
      doctorName: resolvedDoctorName,
      consultantDoctor: resolvedConsultant || resolvedDoctorName,
      department,
      date,
      symptoms: symptoms ?? "",
      provisionalDiagnosis,
      weight,
      height,
      vitals: vitals || [],
      doctorNotes: doctorNotes || [],
      nurseNotes: nurseNotes || [],
      diagnosticData: diagnosticData || [],
      medicineData: medicineData || [],
      paymentMethod: paymentMethod || "Personal",
      insurance_provider: insurance_provider || "",
      insurance_providerId: insurance_providerId || "",
      policy_number: policy_number || "",
      coPayPercentage: coPayPercentage ?? 0,
      coPayLimit: coPayLimit ?? 0,
      coPayType: coPayType || "percentage",
      coverage: coverage || "",
      expiry_date: expiry_date || "",
      commissionEarnerType,
      commissionEarnerId,
      commissionEarnerName,
      commissionRates,
      pharmacyStatus: "pending",
    });
    await prescriptionDoc.save();

    res.status(201).json(prescriptionDoc.toObject());
  } catch (error) {
    console.error("Error creating prescription:", error);
    res.status(500).json({ message: error.message });
  }
});

const keyLocks = new Map();
/** Serialize work per key within this process. Resolves to a release function. */
async function acquireKeyLock(key) {
  const prev = keyLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  keyLocks.set(key, tail);
  await prev;
  return () => {
    release();
    if (keyLocks.get(key) === tail) keyLocks.delete(key);
  };
}

const normLineName = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
const medicineLineKey = (line) =>
  normLineName(line?.name || line?.description || line?.generic_name);
const testLineKey = (line) =>
  normLineName(line?.test_name || line?.name || line?.description);

function keepBilledFlags(incoming, stored, keyOf, flags) {
  const billedByKey = new Map();
  for (const line of Array.isArray(stored) ? stored : []) {
    const key = keyOf(line);
    if (!key) continue;
    const prev = billedByKey.get(key) || {};
    for (const flag of flags) if (line?.[flag]) prev[flag] = true;
    billedByKey.set(key, prev);
  }
  return incoming.map((line) => {
    const kept = billedByKey.get(keyOf(line));
    if (!kept || !line || typeof line !== "object") return line;
    const next = { ...line };
    for (const flag of flags) if (kept[flag]) next[flag] = true;
    return next;
  });
}

/**
 * PUT /api/prescriptions/:id
 * Update prescription / pharmacyStatus
 */
router.put("/:id", async (req, res) => {
  try {
    const Prescription = req.tenantDb.model("Prescription");
    const rawId = decodeURIComponent(String(req.params.id || "").trim());

    const orConditions = [{ prescriptionId: rawId }];
    if (mongoose.Types.ObjectId.isValid(rawId)) {
      orConditions.push({ _id: rawId });
    }

    const query = req.hospitalId
      ? { $or: orConditions, hospitalId: req.hospitalId }
      : { $or: orConditions };

    const body = { ...(req.body || {}) };
    // Master clinical history stays on Patient
    delete body.allergiesHistory;
    delete body.pastMedicalHistory;
    delete body.pastMedications;
    delete body.personalHistory;
    delete body._id;
    delete body.hospitalId;
    delete body.patientId;
    delete body.prescriptionId;
    delete body.UMRNo;

    // Billing flags are one-way: a stale client copy must never un-bill a line.
    if (
      Array.isArray(body.medicineData) ||
      Array.isArray(body.diagnosticData)
    ) {
      const current = await Prescription.findOne(query)
        .select("medicineData diagnosticData")
        .lean();
      if (current) {
        if (Array.isArray(body.medicineData)) {
          body.medicineData = keepBilledFlags(
            body.medicineData,
            current.medicineData,
            medicineLineKey,
            ["pharmacyBilled", "indentSent"],
          );
        }
        if (Array.isArray(body.diagnosticData)) {
          body.diagnosticData = keepBilledFlags(
            body.diagnosticData,
            current.diagnosticData,
            testLineKey,
            ["labBilled", "indentSent"],
          );
        }
      }
    }

    if (body.consultantDoctor && !body.doctorName) {
      body.doctorName = body.consultantDoctor;
    } else if (body.doctorName && !body.consultantDoctor) {
      body.consultantDoctor = body.doctorName;
    }

    let updated = await Prescription.findOneAndUpdate(
      query,
      { $set: body },
      { new: true, runValidators: true },
    );

    if (!updated && req.hospitalId) {
      updated = await Prescription.findOneAndUpdate(
        { $or: orConditions },
        { $set: body },
        { new: true, runValidators: true },
      );
    }

    if (!updated) {
      return res.status(404).json({ message: "Prescription not found" });
    }

    res.json(updated.toObject ? updated.toObject() : updated);
  } catch (error) {
    console.error("Error updating prescription:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * DELETE /api/prescriptions/:id
 * Remove a prescription visit (by Mongo _id or prescriptionId).
 */
router.delete("/:id", async (req, res) => {
  try {
    const Prescription = req.tenantDb.model("Prescription");
    const Patient = req.tenantDb.model("Patient");
    const rawId = decodeURIComponent(String(req.params.id || "").trim());

    const orConditions = [{ prescriptionId: rawId }];
    if (mongoose.Types.ObjectId.isValid(rawId)) {
      orConditions.push({ _id: rawId });
    }

    const query = req.hospitalId
      ? { $or: orConditions, hospitalId: req.hospitalId }
      : { $or: orConditions };

    let prescription = await Prescription.findOne(query).lean();
    if (!prescription && req.hospitalId) {
      prescription = await Prescription.findOne({ $or: orConditions }).lean();
    }
    if (!prescription) {
      return res.status(404).json({ message: "Prescription not found" });
    }

    await Prescription.deleteOne({ _id: prescription._id });

    res.json({
      message: "Prescription deleted",
      prescriptionId: prescription.prescriptionId,
    });
  } catch (error) {
    console.error("Error deleting prescription:", error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * POST /api/prescriptions/:patientId/:prescriptionId/send-whatsapp
 * Send prescription via WhatsApp (Meta Cloud API)
 */
router.post("/:patientId/:prescriptionId/send-whatsapp", async (req, res) => {
  try {
    const { patientId, prescriptionId } = req.params;
    const { viewBaseUrl } = req.body || {};

    if (!viewBaseUrl) {
      return res
        .status(400)
        .json({ message: "viewBaseUrl is required to build the view link." });
    }

    const Prescription = req.tenantDb.model("Prescription");
    const Patient = req.tenantDb.model("Patient");
    const Staff = req.tenantDb.model("Staff");

    let prescription = await Prescription.findOne({
      hospitalId: req.hospitalId,
      prescriptionId,
    }).lean();

    let patient = null;
    if (prescription) {
      patient = await Patient.findById(prescription.patientId).lean();
    } else {
      patient = await Patient.findOne({
        UMRNo: patientId,
        hospitalId: req.hospitalId,
      }).lean();
    }

    if (!patient) {
      return res.status(404).json({ message: "Patient not found." });
    }
    if (!prescription) {
      return res.status(404).json({ message: "Prescription not found." });
    }
    if (!patient.phone) {
      return res
        .status(400)
        .json({ message: "Patient does not have a mobile number on file." });
    }

    let doctorName = patient.consultantDoctor || prescription.doctorName || "";
    if (prescription.doctorId) {
      try {
        const doctorDoc = await Staff.findOne({
          id: prescription.doctorId,
        }).lean();
        if (doctorDoc?.name) doctorName = doctorDoc.name;
      } catch (err) {
        // best-effort
      }
    }

    const hospital = await Hospital.findById(req.hospitalId).lean();
    const hospitalName = hospital?.name || "Your Clinic";

    const token = createPrescriptionToken({
      hospitalId: String(req.hospitalId),
      patientId: patient.UMRNo,
      prescriptionId,
    });

    const viewUrl = buildPublicViewUrl("prescription", token, viewBaseUrl);

    const result = await sendPrescriptionWhatsApp({
      phone: patient.phone,
      patientName: patient.name,
      hospitalName,
      doctorName,
      token,
      viewUrl,
    });

    return res.json({
      success: true,
      viewUrl,
      destination: result.destination,
    });
  } catch (error) {
    console.error("Send prescription WhatsApp error:", error);

    const mapped = mapWhatsAppHttpError(error, res);
    if (mapped) return mapped;

    return res
      .status(500)
      .json({ message: "Failed to send prescription to patient." });
  }
});

module.exports = router;
