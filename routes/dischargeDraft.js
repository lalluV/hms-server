const { safeHtml } = require("../utils/safeHtml");
const express = require("express");
const { hospitalForBranch, hospitalStampFor, stayBranch } = require("../utils/hospitalDetails");
const { isAdmin, isSender, moveSummary, signRefusal, stayFor } = require("../utils/dischargeSign");
const { signatureOf, signedIn } = require("../utils/signers");
const { tellDoctor } = require("../utils/approvalMessage");
const mongoose = require("mongoose");
const { resolveAdmissionId } = require("../utils/summaryAdmission");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { resolveTenantConnection: getTenantConnection } = require("../utils/tenantRouter");
const Hospital = require("../models/Hospital");
const {
  createDischargeSummaryToken,
  verifyDischargeSummaryToken,
} = require("../utils/dischargeSummaryToken");
const {
  sendDischargeSummaryWhatsApp,
  mapWhatsAppHttpError,
} = require("../utils/whatsappCloud");
const { buildPublicViewUrl } = require("../utils/publicLinks");

const DISCHARGE_FIELDS = [
  "patientId",
  "admissionId",
  "ipNumber",
  "admissionDate",
  "dischargeDate",
  "dischargeTime",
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
  "documentSections",
  "sectionOverrides",
  "autofillMemory",
  "dischargeMedications",
  "repeatLabs",
  "procedures",
  "dischargeVitals",
  "dischargeConsultants",
  "reportImpressions",
  "summary",
  "summaryType",
  "dischargeSummaryStatus",
  "dischargeSummaryMeta",
  "savedBy",
];

const LEGACY_DRAFT_FIELDS = [
  "reviewDischargeFields",
  "chatHistory",
  "reviewMedicines",
  "reviewLabTests",
  "reviewProcedures",
  "reviewVitals",
  "reviewNoteText",
  "reviewEraManualExam",
  "reviewLabTestsToStop",
  "reviewMedicinesToRestart",
  "reviewMedicinesToStop",
  "chartCleared",
  "composeMode",
  "documentedLabTests",
  "documentedMedicines",
  "documentedProcedures",
  "extractedData",
  "inputText",
  "step1Text",
  "followUpMessages",
  "lastSavedChart",
  "mode",
  "noteFormat",
  "practiceSuggestion",
  "saveScope",
  "timestamp",
  "visitTextLoaded",
];

function clinicalDischargePayload(body = {}, { umrNo, hospitalId }) {
  const payload = {
    UMRNo: umrNo,
    hospitalId: hospitalId || undefined,
    lastSavedAt: new Date(),
  };
  for (const field of DISCHARGE_FIELDS) {
    if (body[field] !== undefined) payload[field] = body[field];
  }
  if (
    payload.patientId &&
    !mongoose.Types.ObjectId.isValid(payload.patientId)
  ) {
    delete payload.patientId;
  }
  if (
    payload.admissionId &&
    !mongoose.Types.ObjectId.isValid(payload.admissionId)
  ) {
    delete payload.admissionId;
  }
  return payload;
}

const DISCHARGE_STATUS_RANK = {
  draft: 0,
  changes_requested: 1,
  pending_approval: 2,
  approved: 3,
};

function dischargeStatusOf(record) {
  return (
    record?.dischargeSummaryMeta?.status || record?.dischargeSummaryStatus || ""
  );
}

function dischargeStatusRank(status) {
  return DISCHARGE_STATUS_RANK[status] ?? -1;
}

const ALLOWED_TRANSITIONS = {
  "": ["draft", "pending_approval", "approved"],
  draft: ["pending_approval", "approved"],
  changes_requested: ["draft", "pending_approval", "approved"],
  pending_approval: ["approved", "changes_requested", "draft"],
  approved: ["draft"],
};

function getModels(req) {
  if (req.tenantDb) {
    return {
      DischargeSummary:
        req.tenantDb.models.DischargeSummary ||
        req.tenantDb.model("DischargeSummary"),
      IPAdmission: req.tenantDb.model("IPAdmission"),
      Patient: req.tenantDb.model("Patient"),
    };
  }
  return {
    DischargeSummary: require("../models/DischargeSummary"),
    IPAdmission: require("../models/IPAdmission"),
    Patient: require("../models/Patient"),
  };
}

/** True when a save carries nothing that differs from what is stored. */
function sameContent(existing, payload) {
  const ignore = new Set(["hospitalId", "UMRNo", "admissionId", "savedBy", "dischargeSummaryStatus", "dischargeSummaryMeta", "lastSavedAt"]);
  const plain = (value) => JSON.stringify(value ?? null);
  return Object.entries(payload).every(
    ([key, value]) => ignore.has(key) || value === undefined || plain(existing[key]) === plain(value),
  );
}

/** A screen that sends no version may add entries but not drop them. */
function dropsEntries(existing, payload) {
  return ["dischargeMedications", "repeatLabs", "procedures", "summarySections"].some((key) => {
    if (payload[key] === undefined || !Array.isArray(existing?.[key])) return false;
    return payload[key].length < existing[key].length;
  });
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

/**
 * PUBLIC (no auth): view a discharge summary via a signed token.
 * Registered before tenant auth so patients can open the WhatsApp link.
 * GET /api/discharge-draft/public/:token
 */
function hasClinicalText(summary) {
  return Boolean(
    String(summary?.finalDiagnosis || "").trim() ||
      String(summary?.summary || "").trim() ||
      summary?.summarySections?.length ||
      summary?.dischargeMedications?.length,
  );
}

router.get("/public/:token", async (req, res) => {
  try {
    let decoded;
    try {
      decoded = verifyDischargeSummaryToken(req.params.token);
    } catch {
      return res.status(400).json({ message: "Invalid or expired link." });
    }

    const { hospitalId, umrNo, admissionId } = decoded;
    if (!mongoose.Types.ObjectId.isValid(hospitalId)) {
      return res.status(400).json({ message: "Invalid or expired link." });
    }

    const connection = await getTenantConnection(hospitalId);
    if (!connection) {
      return res
        .status(500)
        .json({ message: "Unable to load discharge summary." });
    }

    const DischargeSummary = connection.model("DischargeSummary");
    const Patient = connection.model("Patient");
    const hospitalObjectId = new mongoose.Types.ObjectId(hospitalId);
    const query = { UMRNo: umrNo, hospitalId: hospitalObjectId };
    if (admissionId && mongoose.Types.ObjectId.isValid(admissionId)) {
      query.admissionId = new mongoose.Types.ObjectId(admissionId);
    }

    const draft = await DischargeSummary.findOne(query)
      .sort({ updatedAt: -1 })
      .lean();
    const summaryHtml = safeHtml(draft?.summary || "");
    if (!draft || !summaryHtml.trim() || dischargeStatusOf(draft) !== "approved") {
      return res.status(404).json({ message: "Discharge summary not found." });
    }

    const patient = await Patient.findOne({
      UMRNo: umrNo,
      hospitalId: hospitalObjectId,
    })
      .select("name age gender UMRNo consultantDoctor")
      .lean();

    const hospital = await Hospital.findById(hospitalId).lean();
    const signer = draft.dischargeSummaryMeta?.approvedBy || {};
    const preparedBy = draft.dischargeSummaryMeta?.preparedBy;
    const approvedBy = signer.name || "";
    const branchId = await stayBranch(connection, draft);
    const [hospitalStamp, signatureUrl] = await Promise.all([
      hospitalStampFor(connection, hospitalObjectId, branchId),
      signatureOf(connection, hospitalObjectId, { staffId: signer.staffId || signer.userId }),
    ]);

    return res.json({
      hospital: buildPublicHospital(await hospitalForBranch(hospital, connection, branchId)),
      patient: {
        name: patient?.name || "Patient",
        age: patient?.age || "",
        gender: patient?.gender || "",
        UMRNo: patient?.UMRNo || umrNo,
        consultantDoctor: approvedBy || patient?.consultantDoctor || "",
      },
      summary: {
        html: summaryHtml,
        ipNumber: draft.ipNumber || "",
        admissionDate: draft.admissionDate || "",
        dischargeDate: draft.dischargeDate || "",
        dischargeTime: draft.dischargeTime || "",
        status: draft.dischargeSummaryStatus || "draft",
        condition: draft.dischargeCondition || "",
        approvedBy,
        forDoctor: signer.forDoctor || "",
        signedAt: signer.timestamp || "",
        signatureUrl,
        preparedBy: preparedBy?.name && preparedBy.name !== approvedBy ? preparedBy.name : "",
      },
      hospitalStamp,
    });
  } catch (error) {
    console.error("Public discharge summary error:", error);
    return res
      .status(500)
      .json({ message: "Unable to load discharge summary." });
  }
});

applyTenantEntitlements(router, { moduleKey: "core" });

/**
 * GET /api/discharge-draft/:umrNo
 * Fetch saved discharge summary / draft from database across any device.
 */
router.get("/:umrNo", async (req, res) => {
  try {
    const { DischargeSummary, IPAdmission, Patient } = getModels(req);
    const umrNo = req.params.umrNo;
    const hospitalId = req.hospitalId;
    const resolved = await resolveAdmissionId(IPAdmission, {
      umrNo,
      hospitalId,
      admissionId: String(req.query.admissionId || "").trim(),
    });
    if (resolved === undefined) {
      return res.status(404).json({
        success: false,
        error: "Admission not found for this patient",
      });
    }
    const admissionId = resolved || "";
    const admissionScope = resolved ? { admissionId: resolved } : {};

    const query = { UMRNo: umrNo, ...admissionScope };
    if (hospitalId) {
      query.hospitalId = hospitalId;
    }

    const draft = await DischargeSummary.findOne(query).sort({ updatedAt: -1 });

    // Signed state only ever comes from this admission's own summaries.
    const signedCandidates = await DischargeSummary.find(query)
      .sort({ updatedAt: -1 })
      .limit(20)
      .lean();

    const applySignedStatus = (draftData, patientRecord) => {
      const candidates = [...signedCandidates];
      // Legacy patient-level status is not tied to a stay; only trust it when unscoped.
      if (patientRecord && !resolved) candidates.push(patientRecord);
      let best = null;
      for (const candidate of candidates) {
        const rank = dischargeStatusRank(dischargeStatusOf(candidate));
        if (!best || rank > dischargeStatusRank(dischargeStatusOf(best))) {
          best = candidate;
        }
      }
      if (
        best &&
        dischargeStatusRank(dischargeStatusOf(best)) >
          dischargeStatusRank(dischargeStatusOf(draftData))
      ) {
        draftData.dischargeSummaryStatus = dischargeStatusOf(best);
        draftData.dischargeSummaryMeta =
          best.dischargeSummaryMeta || draftData.dischargeSummaryMeta || null;
        const signedSummary = best.summary || best.dischargeSummary || "";
        if (signedSummary) draftData.summary = signedSummary;
        if (best.summaryType || best.dischargeSummaryType) {
          draftData.summaryType = best.summaryType || best.dischargeSummaryType;
        }
      }
      return draftData;
    };

    if (!draft) {
      // Fallback: Check if there is an active or recent IPAdmission with existing discharge data
      const admission = await IPAdmission.findOne({
        UMRNo: umrNo,
        ...(mongoose.Types.ObjectId.isValid(admissionId)
          ? { _id: admissionId }
          : {}),
        ...(hospitalId ? { hospitalId } : {}),
      }).sort({ createdAt: -1 });

      if (admission) {
        const patientForStatus = await Patient.findOne({
          UMRNo: umrNo,
          ...(hospitalId ? { hospitalId } : {}),
        }).lean();
        return res.json({
          success: true,
          draft: applySignedStatus(
            {
              UMRNo: umrNo,
              admissionId: admission._id,
              ipNumber: admission.ipNumber,
              admissionDate: admission.admissionDate,
              dischargeDate: admission.dischargeDate || null,
              dischargeTime: admission.dischargeTime || null,
              dischargeCondition: admission.dischargeCondition || "Stable",
              dischargeDestination: admission.dischargeDestination || "Home",
              finalDiagnosis:
                admission.finalDiagnosis ||
                admission.provisionalDiagnosis ||
                "",
              hospitalCourse: admission.hospitalCourse || "",
              dischargeInstructions: admission.dischargeInstructions || "",
              followUpPlan: admission.followUpPlan || "",
              summary: admission.dischargeSummary || null,
              dischargeSummaryStatus:
                admission.dischargeSummaryStatus || "draft",
              dischargeSummaryMeta: admission.dischargeSummaryMeta || null,
              isFromAdmission: true,
            },
            patientForStatus,
          ),
        });
      }

      if (resolved) return res.json({ success: true, draft: null });

      // Check Patient record
      const patient = await Patient.findOne({
        UMRNo: umrNo,
        ...(hospitalId ? { hospitalId } : {}),
      });

      if (patient && (patient.dischargeSummary || patient.finalDiagnosis)) {
        return res.json({
          success: true,
          draft: applySignedStatus(
            {
              UMRNo: umrNo,
              finalDiagnosis:
                patient.finalDiagnosis || patient.provisionalDiagnosis || "",
              dischargeDate: patient.dischargeDate || null,
              dischargeCondition: patient.dischargeCondition || "Stable",
              dischargeDestination: patient.dischargeDestination || "Home",
              summary: patient.dischargeSummary || null,
              dischargeSummaryStatus: patient.dischargeSummaryStatus || "draft",
              dischargeSummaryMeta: patient.dischargeSummaryMeta || null,
              isFromPatient: true,
            },
            patient,
          ),
        });
      }

      return res.json({ success: true, draft: null });
    }

    const patient = await Patient.findOne({
      UMRNo: umrNo,
      ...(hospitalId ? { hospitalId } : {}),
    })
      .sort({ updatedAt: -1, createdAt: -1 })
      .lean();
    const draftData = draft.toObject ? draft.toObject() : { ...draft };
    // Older saves stored the same orders again on the AI worksheet.
    // Promote those into the clinical lists when the clinical lists are empty.
    if (
      (!Array.isArray(draftData.dischargeMedications) ||
        draftData.dischargeMedications.length === 0) &&
      Array.isArray(draftData.reviewMedicines) &&
      draftData.reviewMedicines.length > 0
    ) {
      draftData.dischargeMedications = draftData.reviewMedicines;
    }
    if (
      (!Array.isArray(draftData.repeatLabs) ||
        draftData.repeatLabs.length === 0) &&
      Array.isArray(draftData.reviewLabTests) &&
      draftData.reviewLabTests.length > 0
    ) {
      draftData.repeatLabs = draftData.reviewLabTests;
    }
    applySignedStatus(draftData, patient);

    return res.json({ success: true, draft: draftData });
  } catch (error) {
    console.error("Error fetching discharge draft:", error);
    return res.status(500).json({
      success: false,
      error: "Failed to fetch discharge draft",
      details: error.message,
    });
  }
});

/**
 * POST /api/discharge-draft/:umrNo
 * Save/Autosave discharge draft to MongoDB so it persists across devices.
 */
router.post("/:umrNo", async (req, res) => {
  try {
    const { DischargeSummary, IPAdmission } = getModels(req);
    const umrNo = req.params.umrNo;
    const hospitalId = req.hospitalId;
    const resolved = await resolveAdmissionId(IPAdmission, {
      umrNo,
      hospitalId,
      admissionId: String(req.body.admissionId || "").trim(),
    });
    if (resolved === undefined) {
      return res.status(404).json({
        success: false,
        error: "Admission not found for this patient",
      });
    }
    const admissionScope = resolved ? { admissionId: resolved } : {};

    const filter = { UMRNo: umrNo, ...admissionScope };
    if (hospitalId) {
      filter.hospitalId = hospitalId;
    }

    const payload = clinicalDischargePayload(req.body, { umrNo, hospitalId });
    if (resolved) payload.admissionId = resolved;
    const existing = await DischargeSummary.findOne(filter)
      .sort({ updatedAt: -1 })
      .lean();
    const fromStatus = dischargeStatusOf(existing);
    const requested = payload.dischargeSummaryStatus || fromStatus || "draft";
    const isTransition =
      Boolean(req.body.statusTransition) && requested !== fromStatus;
    let sendTo = null;

    if (isTransition) {
      if (!(ALLOWED_TRANSITIONS[fromStatus] || []).includes(requested)) {
        return res.status(409).json({
          success: false,
          error: `Cannot move discharge summary from ${fromStatus || "new"} to ${requested}`,
        });
      }
      const stay = await stayFor(req.tenantDb, hospitalId, { admissionId: resolved, umrNo });
      const choice = req.body.signer || {};
      const moved = await moveSummary({
        db: req.tenantDb, hospitalId, person: await signedIn(req), stay, existing,
        sent: payload.dischargeSummaryMeta || {}, from: fromStatus, to: requested, choice,
      });
      payload.dischargeSummaryMeta = moved.meta;
      sendTo = moved.doctor;
    } else if (fromStatus === "approved") {
      // Saving the signed text again (before sending it) changes nothing.
      if (sameContent(existing, payload)) {
        return res.json({ success: true, draft: existing });
      }
      return res.status(409).json({
        success: false,
        code: "SUMMARY_SIGNED",
        error:
          "This discharge summary is signed. Revise (unlock) it before editing.",
      });
    } else if (existing) {
      if (fromStatus === "pending_approval" && !sameContent(existing, payload)) {
        // While it waits, only the doctor who signs it may still correct it.
        const me = await signedIn(req);
        const stay = await stayFor(req.tenantDb, hospitalId, { admissionId: resolved, umrNo });
        if (!isAdmin(me) && signRefusal(me, stay, existing.dischargeSummaryMeta, fromStatus)) {
          return res.status(409).json({
            success: false,
            code: "SUMMARY_SENT",
            error: isSender(me, existing.dischargeSummaryMeta)
              ? "This summary was sent for approval. Take it back to change it."
              : "This summary is waiting for the doctor's approval and cannot be changed now.",
          });
        }
      }
      // Plain saves never change approval state.
      payload.dischargeSummaryStatus = fromStatus || "draft";
      payload.dischargeSummaryMeta =
        existing.dischargeSummaryMeta ?? payload.dischargeSummaryMeta;
    } else {
      payload.dischargeSummaryStatus = "draft";
    }
    const unset = Object.fromEntries(
      LEGACY_DRAFT_FIELDS.map((field) => [field, ""]),
    );

    delete payload.signedVersions;
    const conflict = {
      success: false,
      code: "SUMMARY_CHANGED",
      error:
        "This discharge summary was changed elsewhere. Reload it before saving.",
    };
    // The version the sender loaded; "" means they saw no saved summary.
    const seen = req.body.baseUpdatedAt ?? req.body.updatedAt;
    if (existing && seen !== undefined) {
      if (String(seen) !== new Date(existing.updatedAt).toISOString()) {
        return res.status(409).json(conflict);
      }
    } else if (
      existing &&
      (dropsEntries(existing, payload) ||
        (hasClinicalText(existing) && !hasClinicalText(payload)))
    ) {
      // An unversioned blank save comes from a screen that never loaded it.
      return res.status(409).json(conflict);
    }
    const update = { $set: payload, $unset: unset };
    if (fromStatus === "approved") {
      // Revising keeps the signed text exactly as it was signed.
      const { signedVersions: _earlier, ...signed } = existing;
      update.$push = {
        signedVersions: { ...signed, revisedAt: new Date().toISOString() },
      };
    }
    const options = {
      new: true,
      upsert: true,
      setDefaultsOnInsert: true,
      sort: { updatedAt: -1 },
      // Legacy worksheet fields are no longer on the schema. strict:false
      // lets this update remove them from documents saved before the change.
      strict: false,
    };
    // Write only onto the version read above, so a signature cannot be undone.
    const target = existing?.updatedAt
      ? { ...filter, _id: existing._id, updatedAt: existing.updatedAt }
      : filter;
    if (existing?.updatedAt) options.upsert = false;
    let draft;
    try {
      draft = await DischargeSummary.findOneAndUpdate(target, update, options);
    } catch (error) {
      if (error?.code !== 11000) throw error;
      // A concurrent save created the row first; update it instead.
      draft = await DischargeSummary.findOneAndUpdate(filter, update, {
        ...options,
        upsert: false,
      });
    }

    if (!draft) return res.status(409).json(conflict);

    const told = sendTo && resolved
      ? await tellDoctor({ db: req.tenantDb, hospitalId, doctor: sendTo, kind: "discharge", id: String(resolved), requestId: payload.dischargeSummaryMeta.requestId })
      : false;
    return res.json({ success: true, draft, told });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({ success: false, error: error.message, ...error.extra });
    }
    console.error("Error saving discharge draft:", error);
    return res.status(500).json({
      success: false,
      error: "Failed to save discharge draft",
      details: error.message,
    });
  }
});

/**
 * DELETE /api/discharge-draft/:umrNo
 * Deletes the draft when the user clicks Reset.
 */
router.delete("/:umrNo", async (req, res) => {
  try {
    const { DischargeSummary, IPAdmission } = getModels(req);
    const umrNo = req.params.umrNo;
    const hospitalId = req.hospitalId;
    const resolved = await resolveAdmissionId(IPAdmission, {
      umrNo,
      hospitalId,
      admissionId: String(req.query.admissionId || "").trim(),
    });
    if (!resolved) {
      return res.status(404).json({
        success: false,
        error: "Admission not found for this patient",
      });
    }

    const query = { UMRNo: umrNo, admissionId: resolved };
    if (hospitalId) {
      query.hospitalId = hospitalId;
    }

    const result = await DischargeSummary.deleteMany({
      ...query,
      dischargeSummaryStatus: { $ne: "approved" },
      "dischargeSummaryMeta.status": { $ne: "approved" },
    });
    const signedLeft = await DischargeSummary.exists(query);
    if (signedLeft && !result.deletedCount) {
      return res.status(409).json({
        success: false,
        code: "SUMMARY_SIGNED",
        error:
          "A signed discharge summary cannot be reset. Revise (unlock) it first.",
      });
    }

    return res.json({ success: true, message: "Draft cleared successfully" });
  } catch (error) {
    console.error("Error deleting discharge draft:", error);
    return res.status(500).json({
      success: false,
      error: "Failed to delete discharge draft",
      details: error.message,
    });
  }
});

/**
 * POST /api/discharge-draft/:umrNo/send-whatsapp
 * Send the saved discharge summary to the patient's mobile.
 * Body: { viewBaseUrl, admissionId? }
 */
router.post("/:umrNo/send-whatsapp", async (req, res) => {
  try {
    const { viewBaseUrl, admissionId: requestedAdmissionId } = req.body || {};
    if (!viewBaseUrl) {
      return res
        .status(400)
        .json({ message: "viewBaseUrl is required to build the view link." });
    }

    const { DischargeSummary, IPAdmission, Patient } = getModels(req);
    const umrNo = req.params.umrNo;
    const hospitalId = req.hospitalId;

    const patient = await Patient.findOne({
      UMRNo: umrNo,
      ...(hospitalId ? { hospitalId } : {}),
    }).lean();
    if (!patient) {
      return res.status(404).json({ message: "Patient not found." });
    }
    if (!patient.phone) {
      return res
        .status(400)
        .json({ message: "Patient does not have a mobile number on file." });
    }

    const resolved = await resolveAdmissionId(IPAdmission, {
      umrNo,
      hospitalId,
      admissionId: String(requestedAdmissionId || "").trim(),
    });
    const admissionId =
      resolved && mongoose.Types.ObjectId.isValid(resolved) ? resolved : "";
    const query = {
      UMRNo: umrNo,
      ...(hospitalId ? { hospitalId } : {}),
      ...(admissionId ? { admissionId } : {}),
    };
    const draft = await DischargeSummary.findOne(query)
      .sort({ updatedAt: -1 })
      .lean();
    if (!draft?.summary || !String(draft.summary).trim()) {
      return res.status(400).json({
        message: "Save the discharge summary before sending it on WhatsApp.",
      });
    }

    if (dischargeStatusOf(draft) !== "approved") {
      return res.status(400).json({
        message: "A doctor must sign the discharge summary before it is sent.",
      });
    }

    const hospital = await Hospital.findById(hospitalId).lean();
    const hospitalName = hospital?.name || "Hospital";
    const doctorName =
      draft.dischargeSummaryMeta?.approvedBy?.name ||
      patient.consultantDoctor ||
      "Consultant";

    const token = createDischargeSummaryToken({
      hospitalId: String(hospitalId),
      umrNo,
      admissionId,
    });
    const viewUrl = buildPublicViewUrl("discharge", token, viewBaseUrl);

    const result = await sendDischargeSummaryWhatsApp({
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
    console.error("Send discharge summary WhatsApp error:", error);
    const mapped = mapWhatsAppHttpError(error, res);
    if (mapped) return mapped;
    return res
      .status(500)
      .json({ message: "Failed to send discharge summary on WhatsApp." });
  }
});

module.exports = router;
