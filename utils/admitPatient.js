const mongoose = require("mongoose");
const {
  pickPerson,
  assignPersonEdits,
  presentPatient,
  normalizeName,
} = require("./patientFields");

const { claimBed, releaseBed } = require("./bedAllocation");
const { isDay, localYmd, localHm } = require("./localDate");
const { acrossBranches } = require("./tenantContext");
const { otherBranchName } = require("./branchScope");
const { referralOnEntry } = require("../services/referralService");
const { applyEraSign, eraContent } = require("./eraSign");

const isDuplicateKey = (error) => error?.code === 11000;

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Exact ER note. Accepts ernote, or the form note field during the switch. */
function eraNoteFromBody(body) {
  if (!body || typeof body !== "object") return undefined;
  if (body.ernote !== undefined && body.ernote !== null) {
    return String(body.ernote);
  }
  if (body.chiefComplaintsPresentIllnessHistory !== undefined) {
    return String(body.chiefComplaintsPresentIllnessHistory || "");
  }
  return undefined;
}

const ERA_NOTE_UNSET = {
  chiefComplaintsPresentIllnessHistory: "",
  systemicExamination: "",
  provisionalDiagnosis: "",
};

function personalHistoryFromBody(body) {
  const source = body?.personalHistory || {};
  return {
    alcohol: Boolean(source.alcohol),
    smoking: Boolean(source.smoking),
    illicitDrugs: Boolean(source.illicitDrugs),
    habitsNil: Boolean(source.habitsNil),
    other: String(source.other || ""),
    maritalStatus: String(source.maritalStatus || ""),
    familyHistory: String(source.familyHistory || ""),
  };
}

/** Frozen ER meds snapshot from this ERA save. */
function casualtyTreatmentFromBody(body) {
  const casualty = Array.isArray(body?.casualtyTreatment)
    ? body.casualtyTreatment
    : [];
  if (casualty.length) return cloneJson(casualty);
  const treatment = Array.isArray(body?.treatment) ? body.treatment : [];
  return treatment.length ? cloneJson(treatment) : [];
}

/** Frozen ER investigations snapshot from this ERA save. */
function casualtyInvestigationsFromBody(body) {
  const casualty = Array.isArray(body?.casualtyInvestigations)
    ? body.casualtyInvestigations
    : [];
  if (casualty.length) return cloneJson(casualty);
  const labs = Array.isArray(body?.investigations) ? body.investigations : [];
  return labs.length ? cloneJson(labs) : [];
}

/** Sequential per-hospital, per-year IP number from the tenant Counter. */
async function nextIpNumber(tenantDb, IPAdmission, hospitalId) {
  const Counter = tenantDb.model("Counter");
  const year = localYmd().slice(0, 4);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const counter = await Counter.findByIdAndUpdate(
      { _id: `IP-${hospitalId}-${year}` },
      { $inc: { seq: 1 } },
      { new: true, upsert: true },
    );
    const ipNumber = `IP-${year}-${String(counter.seq).padStart(4, "0")}`;
    // Legacy random IP numbers share this range; skip any already taken.
    const exists = await acrossBranches(() => IPAdmission.exists({ hospitalId, ipNumber }));
    if (!exists) return ipNumber;
  }
  return `IP-${year}-${Date.now()}`;
}

/** Prefer staff-entered hospital IP when provided and unique; else auto. */
async function resolveIpNumber(tenantDb, IPAdmission, hospitalId, body) {
  const manual = String(body?.ipNumber || body?.IPNo || body?.ipNo || "").trim();
  if (!manual) return nextIpNumber(tenantDb, IPAdmission, hospitalId);
  const exists = await acrossBranches(() => IPAdmission.exists({ hospitalId, ipNumber: manual }));
  if (exists) {
    const err = new Error(`IP number ${manual} is already used.`);
    err.status = 409;
    err.code = "IP_NUMBER_TAKEN";
    throw err;
  }
  return manual;
}

function eraVitalFromBody(body) {
  const list = Array.isArray(body?.vitals) ? body.vitals : [];
  const entry = list.find((row) => row?.source === "era") || list[0];
  if (!entry || typeof entry !== "object") return null;
  const hasReading = [
    "temperature",
    "spo2",
    "heartRate",
    "respiratoryRate",
    "bloodPressure",
    "grbs",
    "urineOutput",
    "outputUrine",
  ].some((key) => String(entry[key] || "").trim());
  if (!hasReading) return null;
  return { ...entry, source: "era" };
}

function mergeEraVital(existing, entry) {
  if (!entry) return Array.isArray(existing) ? existing : [];
  const list = Array.isArray(existing) ? [...existing] : [];
  const index = list.findIndex((row) => row?.source === "era");
  if (index >= 0) list[index] = { ...list[index], ...entry, source: "era" };
  else list.unshift(entry);
  return list;
}

/** The ward's own daily charge, so a screen cannot send another one. */
async function wardFor(tenantDb, hospitalId, wardId) {
  if (!wardId) return null;
  return tenantDb.model("Ward").findOne({ hospitalId, wardId }).select("wardName price").lean();
}

/** Why an admission date cannot be used, or null. */
function admissionDateProblem(value) {
  if (!value) return null;
  const day = String(value).slice(0, 10);
  if (!isDay(day)) return "Enter a valid admission date";
  return day > localYmd() ? "Admission date cannot be in the future" : null;
}

function stayPayload(body, patient, hospitalId, ipNumber, ward) {
  const admissionDate = body.admissionDate || localYmd();
  const admissionTime = body.admissionTime || localHm();
  const status = body.patient_status || "Admitted";
  const wardId = body.wardId || "";
  const wardName = ward?.wardName || body.wardName || "";
  // The first ward is charged from the day of admission, even when entered late.
  const transfers =
    wardId || wardName
      ? [
          {
            wardId,
            wardName,
            price: Number(ward?.price ?? body.bedPrice ?? body.transfers?.[0]?.price) || 0,
            transferDate: admissionDate,
          },
        ]
      : [];

  const doc = {
    ipNumber,
    hospitalId,
    patientId: patient._id,
    UMRNo: patient.UMRNo,
    patientName: patient.name,
    admissionDate,
    admissionTime,
    mlcNo: body.mlcNo || "",
    patient_status: status,
    consultantDoctor: String(body.consultantDoctor || "").trim(),
    doctorId: String(body.doctorId || "").trim(),
    medicalOfficerName: body.medicalOfficerName || "",
    medicalOfficerId: body.medicalOfficerId || "",
    patientRepresentiveOfficer: body.patientRepresentiveOfficer || "",
    consultantHistory: Array.isArray(body.consultantHistory)
      ? body.consultantHistory
      : [],
    wardName,
    wardId,
    selectedBed: body.selectedBed || "",
    transfers,
    ernote: eraNoteFromBody(body) || "",
    consciousness: body.consciousness || "",
    gcs: body.gcs || "",
    pupils: body.pupils || "",
    height: body.height || "",
    weight: body.weight || "",
    personalHistory: personalHistoryFromBody(body),
    vitals: Array.isArray(body.vitals) ? body.vitals : [],
    eraVitalEntry: eraVitalFromBody(body),
    doctorNotes: Array.isArray(body.doctorNotes) ? body.doctorNotes : [],
    nurseNotes: Array.isArray(body.nurseNotes) ? body.nurseNotes : [],
    insulinChart: Array.isArray(body.insulinChart) ? body.insulinChart : [],
    procedures: Array.isArray(body.procedures) ? body.procedures : [],
    casualtyTreatment: casualtyTreatmentFromBody(body),
    casualtyInvestigations: casualtyInvestigationsFromBody(body),
    treatment: (() => {
      const ward = Array.isArray(body.treatment) ? body.treatment : [];
      if (ward.length) return ward;
      return cloneJson(casualtyTreatmentFromBody(body));
    })(),
    investigations: (() => {
      const ward = Array.isArray(body.investigations) ? body.investigations : [];
      if (ward.length) return ward;
      return cloneJson(casualtyInvestigationsFromBody(body));
    })(),
    counselling: body.counselling || "",
    dischargeOrders: body.dischargeOrders || "",
    paymentMethod: body.paymentMethod || "Personal",
    insurance_provider: body.insurance_provider || "",
    insurance_providerId: body.insurance_providerId || "",
    policy_number: body.policy_number || "",
    coPayPercentage: body.coPayPercentage ?? 0,
    coPayLimit: body.coPayLimit ?? 0,
    coPayType: body.coPayType || "percentage",
    coverage: body.coverage || "",
    expiry_date: body.expiry_date || "",
    claimNumber: body.claimNumber || "",
    preAuthAmount: body.preAuthAmount || 0,
  };

  if (status === "Refused Admission") {
    doc.dischargeTo = body.dischargeTo || "";
  }
  if (body.refusedAdmissionId) doc.refusedAdmissionId = String(body.refusedAdmissionId);
  return doc;
}

/** Why an admission cannot be made from this refused ER visit, or null. */
async function refusedVisitProblem(IPAdmission, hospitalId, patient, id) {
  if (!id) return null;
  const visit = mongoose.Types.ObjectId.isValid(id)
    ? await acrossBranches(() =>
        IPAdmission.findOne({ _id: id, hospitalId }).select("patientId patient_status dischargeTo").lean(),
      )
    : null;
  if (!visit || !patient || String(visit.patientId) !== String(patient._id)) {
    return "The earlier ER record belongs to another patient. Start a new ERA form.";
  }
  if (visit.patient_status !== "Refused Admission") {
    return "The earlier ER record is not a refused admission";
  }
  if (visit.dischargeTo === "Brought Dead") {
    return "The earlier ER record says Brought Dead, so it cannot be used to admit";
  }
  return null;
}

async function findPatient(Patient, hospitalId, body) {
  const patientId = body.patientId;
  if (patientId && mongoose.Types.ObjectId.isValid(patientId)) {
    const byId = await Patient.findOne({ _id: patientId, hospitalId });
    if (byId) return byId;
  }
  const umr = String(body.UMRNo || body.sourceUmr || "").trim();
  if (umr) {
    return Patient.findOne({ UMRNo: umr, hospitalId });
  }
  return null;
}

async function findNamePhoneMatches(Patient, hospitalId, body) {
  const phone = String(body.phone || "").replace(/\D/g, "");
  const name = normalizeName(body.name);
  if (!phone || !name) return [];
  const rows = await Patient.find({ hospitalId, phone }).limit(25);
  return rows.filter((row) => normalizeName(row.name) === name);
}

/**
 * Admit an existing person, or create the person and the stay together.
 * A second patient is never created for someone already on file.
 * An open stay is returned instead of inserting another admission.
 */
async function admitPatient({
  tenantDb,
  hospitalId,
  body,
  /** Clinical mode only: accept staff-entered hospital IP. */
  allowManualHospitalIds = false,
  /** The signed-in person, who signs the ERA form by saving it. */
  person = null,
}) {
  const Patient = tenantDb.model("Patient");
  const IPAdmission = tenantDb.model("IPAdmission");
  const payload = body || {};

  const doctorId = String(payload.doctorId || "").trim();
  const consultantDoctor = String(payload.consultantDoctor || "").trim();
  if (!doctorId || !consultantDoctor) {
    return {
      httpStatus: 400,
      payload: { message: "Consultant doctor is required" },
    };
  }

  const dateProblem = admissionDateProblem(payload.admissionDate);
  if (dateProblem) return { httpStatus: 400, payload: { message: dateProblem } };
  const ward = await wardFor(tenantDb, hospitalId, payload.wardId);

  let patient = await findPatient(Patient, hospitalId, payload);
  let createdPatient = false;
  const refusedProblem = await refusedVisitProblem(
    IPAdmission,
    hospitalId,
    patient,
    payload.refusedAdmissionId,
  );
  if (refusedProblem) return { httpStatus: 409, payload: { message: refusedProblem } };

  if (!patient) {
    const matches = await findNamePhoneMatches(Patient, hospitalId, payload);
    if (matches.length && payload.confirmNew !== true) {
      return {
        httpStatus: 409,
        payload: {
          code: "MATCHING_PATIENT",
          message: "A patient with this name and phone is already on file",
          matches: matches.map((row) => ({
            _id: row._id,
            UMRNo: row.UMRNo,
            name: row.name,
            age: row.age,
            gender: row.gender,
            phone: row.phone,
          })),
        },
      };
    }
    patient = new Patient(
      pickPerson(payload, {
        hospitalId,
        registration_date:
          payload.registration_date || new Date().toISOString(),
      }),
    );
    await patient.save();
    createdPatient = true;
  } else {
    // A record id carrying someone else's name and phone is a screen mix-up.
    // Correcting one of the two is still allowed.
    const digits = (value) => String(value || "").replace(/\D/g, "").slice(-10);
    const differs = (sent, stored, clean) =>
      Boolean(clean(sent) && clean(stored)) && clean(sent) !== clean(stored);
    if (
      differs(payload.name, patient.name, normalizeName) &&
      differs(payload.phone, patient.phone, digits)
    ) {
      return {
        httpStatus: 409,
        payload: {
          code: "IDENTITY_MISMATCH",
          message: `These details do not match ${patient.UMRNo || "the selected patient"}. Select the patient again, or choose New person.`,
        },
      };
    }
    assignPersonEdits(patient, payload);
    patient.hospitalId = patient.hospitalId || hospitalId;
    await patient.save();
  }

  // A person is in one bed at a time, whichever branch it is in.
  const findOpen = () =>
    acrossBranches(() =>
      IPAdmission.findOne({
        hospitalId,
        patientId: patient._id,
        patient_status: "Admitted",
      }),
    );
  const openResponse = async (open) => {
    const elsewhere = otherBranchName(open.branchId);
    if (elsewhere) {
      return {
        httpStatus: 409,
        payload: {
          code: "ADMITTED_ELSEWHERE",
          message: `${patient.name} is still admitted in ${elsewhere}. Discharge them there first.`,
        },
      };
    }
    if (patient.name && open.patientName !== patient.name) {
      open.patientName = patient.name;
      await open.save();
    }
    return {
      httpStatus: 200,
      payload: {
        message: "Patient already has an open admission",
        existingAdmission: true,
        createdPatient: false,
        admission: open,
        patient: presentPatient(patient, { admission: open }),
      },
    };
  };

  const open = await findOpen();
  if (open) return openResponse(open);

  const wantsBed =
    (payload.patient_status || "Admitted") === "Admitted" &&
    payload.wardId &&
    payload.selectedBed;
  let bedClaimed = false;
  if (wantsBed) {
    const claim = await claimBed(tenantDb, hospitalId, {
      wardId: payload.wardId,
      bed: payload.selectedBed,
      patient,
    });
    if (!claim.ok) {
      if (createdPatient) await Patient.deleteOne({ _id: patient._id, hospitalId });
      return {
        httpStatus: 409,
        payload: { code: "BED_UNAVAILABLE", message: claim.reason },
      };
    }
    bedClaimed = !claim.skipped;
  }

  try {
    let admission = null;
    const referrer = await referralOnEntry(tenantDb, hospitalId, payload, patient.UMRNo);
    const preferredIp = allowManualHospitalIds
      ? String(payload?.ipNumber || payload?.IPNo || payload?.ipNo || "").trim()
      : "";
    for (let attempt = 0; attempt < 3 && !admission; attempt += 1) {
      let ipNumber;
      try {
        ipNumber =
          preferredIp && attempt === 0
            ? await resolveIpNumber(tenantDb, IPAdmission, hospitalId, payload)
            : await nextIpNumber(tenantDb, IPAdmission, hospitalId);
      } catch (ipErr) {
        if (ipErr?.code === "IP_NUMBER_TAKEN") {
          if (bedClaimed) {
            await releaseBed(tenantDb, hospitalId, {
              wardId: payload.wardId,
              bed: payload.selectedBed,
              umr: patient.UMRNo,
            });
          }
          if (createdPatient) {
            await Patient.deleteOne({ _id: patient._id, hospitalId });
          }
          return {
            httpStatus: 409,
            payload: { code: "IP_NUMBER_TAKEN", message: ipErr.message },
          };
        }
        throw ipErr;
      }
      try {
        // A readmitted patient must not stay hidden by old discharge flags.
        await tenantDb.model("Patient").collection.updateOne(
          { _id: patient._id },
          { $unset: { active: "", patient_status: "" } },
        );
        admission = await IPAdmission.create(
          { ...applyEraSign(stayPayload(payload, patient, hospitalId, ipNumber, ward), { person }), ...referrer },
        );
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        if (preferredIp) {
          if (bedClaimed) {
            await releaseBed(tenantDb, hospitalId, {
              wardId: payload.wardId,
              bed: payload.selectedBed,
              umr: patient.UMRNo,
            });
          }
          if (createdPatient) {
            await Patient.deleteOne({ _id: patient._id, hospitalId });
          }
          return {
            httpStatus: 409,
            payload: {
              code: "IP_NUMBER_TAKEN",
              message: `IP number ${preferredIp} is already used.`,
            },
          };
        }
        // A concurrent request opened a stay for this patient first.
        const raced = await findOpen();
        if (raced) {
          if (
            bedClaimed &&
            (raced.wardId !== payload.wardId ||
              raced.selectedBed !== payload.selectedBed)
          ) {
            await releaseBed(tenantDb, hospitalId, {
              wardId: payload.wardId,
              bed: payload.selectedBed,
              umr: patient.UMRNo,
            });
          }
          return openResponse(raced);
        }
        // Otherwise the IP number collided; retry with the next one.
      }
    }
    if (!admission) throw new Error("Could not allocate a unique IP number");
    const presented = presentPatient(patient, {
      admission:
        admission.patient_status === "Admitted" ? admission : null,
    });
    return {
      httpStatus: 201,
      payload: {
        message: "Patient admitted",
        existingAdmission: false,
        createdPatient,
        admission,
        patient: presented,
        UMRNo: patient.UMRNo,
      },
    };
  } catch (error) {
    if (bedClaimed) {
      await releaseBed(tenantDb, hospitalId, {
        wardId: payload.wardId,
        bed: payload.selectedBed,
        umr: patient.UMRNo,
      }).catch(() => {});
    }
    if (createdPatient) {
      await Patient.deleteOne({ _id: patient._id, hospitalId });
    }
    throw error;
  }
}

const ERA_UPDATE_KEYS = [
  "mlcNo",
  "admissionDate",
  "admissionTime",
  "consultantDoctor",
  "doctorId",
  "medicalOfficerName",
  "medicalOfficerId",
  "ernote",
  "consciousness",
  "gcs",
  "pupils",
  "height",
  "weight",
  "personalHistory",
  "wardName",
  "wardId",
  "selectedBed",
  "patient_status",
  "dischargeTo",
  "counselling",
  "dischargeOrders",
  "consultantHistory",
];

const ERA_EDITABLE_STATUSES = ["Admitted", "Refused Admission"];

/**
 * Update the ER chart on an existing stay. Person fields go to the patient.
 * The live ward treatment and investigation lists are left in place.
 */
async function updateEraChart({ tenantDb, hospitalId, admissionId, body, person = null }) {
  const Patient = tenantDb.model("Patient");
  const IPAdmission = tenantDb.model("IPAdmission");
  const payload = body || {};
  const query = mongoose.Types.ObjectId.isValid(admissionId)
    ? { _id: admissionId, hospitalId }
    : { ipNumber: admissionId, hospitalId };
  const admission = await IPAdmission.findOne(query);
  if (!admission) {
    return { httpStatus: 404, payload: { message: "Admission record not found" } };
  }

  const patient = await Patient.findOne({
    _id: admission.patientId,
    hospitalId,
  });

  if (
    payload.patient_status !== undefined &&
    payload.patient_status !== admission.patient_status &&
    !ERA_EDITABLE_STATUSES.includes(payload.patient_status)
  ) {
    return {
      httpStatus: 400,
      payload: {
        message: `Status "${payload.patient_status}" must be set through the discharge flow`,
      },
    };
  }
  if (
    admission.patient_status !== "Admitted" &&
    admission.patient_status !== "Refused Admission" &&
    payload.patient_status !== undefined &&
    payload.patient_status !== admission.patient_status
  ) {
    return {
      httpStatus: 409,
      payload: { message: `Stay is already ${admission.patient_status}` },
    };
  }

  // A refusal stays on record; coming back is a new admission with its own date.
  if (
    admission.patient_status === "Refused Admission" &&
    payload.patient_status === "Admitted"
  ) {
    return {
      httpStatus: 409,
      payload: {
        message: "This refusal is kept on record. Use Admit now in IPD, Refused, to admit the patient",
      },
    };
  }

  const dateProblem = admissionDateProblem(payload.admissionDate);
  if (dateProblem) return { httpStatus: 400, payload: { message: dateProblem } };
  const nextMove = admission.transfers?.[1]?.transferDate;
  if (payload.admissionDate && nextMove && String(payload.admissionDate) > String(nextMove)) {
    return {
      httpStatus: 400,
      payload: { message: "Admission date is after this patient's first ward transfer" },
    };
  }

  const contentBefore = eraContent(admission.toObject());
  const prevDoctorId = String(admission.doctorId || "");
  const prevStatus = admission.patient_status;
  const prevWardId = admission.wardId || "";
  const prevBed = admission.selectedBed || "";
  const nextStatus = payload.patient_status ?? prevStatus;
  const nextWardId = payload.wardId ?? prevWardId;
  const nextBed = payload.selectedBed ?? prevBed;
  const heldBefore = prevStatus === "Admitted" && prevWardId && prevBed;
  const holdsAfter = nextStatus === "Admitted" && nextWardId && nextBed;
  const bedMoved =
    !heldBefore || !holdsAfter || prevWardId !== nextWardId || prevBed !== nextBed;

  if (holdsAfter && bedMoved) {
    const claim = await claimBed(tenantDb, hospitalId, {
      wardId: nextWardId,
      bed: nextBed,
      patient: patient || { UMRNo: admission.UMRNo, name: admission.patientName },
    });
    if (!claim.ok) {
      return {
        httpStatus: 409,
        payload: { code: "BED_UNAVAILABLE", message: claim.reason },
      };
    }
  }

  if (patient) {
    assignPersonEdits(patient, payload);
    await patient.save();
    if (patient.name) admission.patientName = patient.name;
  }

  for (const key of ERA_UPDATE_KEYS) {
    if (payload[key] === undefined) continue;
    if (key === "consultantHistory" && Array.isArray(payload[key])) {
      // Earlier consultants stay on record even when the form sends only one.
      const plain = JSON.parse(JSON.stringify(admission.consultantHistory || []));
      if (payload[key].length >= plain.length) {
        admission.consultantHistory = payload[key];
      } else {
        const id = (row) => String(row?.consultantId || row?.consultantName || "");
        const known = new Set(plain.map(id));
        admission.consultantHistory = [
          ...plain,
          ...payload[key].filter((row) => id(row) && !known.has(id(row))),
        ];
      }
      continue;
    }
    admission[key] = payload[key];
  }
  const rawNote = await IPAdmission.collection.findOne(
    { _id: admission._id },
    { projection: { ernote: 1, chiefComplaintsPresentIllnessHistory: 1 } },
  );
  const incomingNote = eraNoteFromBody(payload);
  if (incomingNote !== undefined) {
    admission.ernote = incomingNote;
  } else if (
    !String(admission.ernote || rawNote?.ernote || "").trim() &&
    String(rawNote?.chiefComplaintsPresentIllnessHistory || "").trim()
  ) {
    admission.ernote = String(rawNote.chiefComplaintsPresentIllnessHistory);
  }
  if (payload.personalHistory && typeof payload.personalHistory === "object") {
    admission.personalHistory = personalHistoryFromBody(payload);
    admission.markModified("personalHistory");
  }

  // Correcting the admission date also corrects the first ward's charges.
  if (payload.admissionDate && admission.transfers?.length) {
    admission.transfers[0].transferDate = payload.admissionDate;
  }
  if (holdsAfter && prevWardId !== nextWardId) {
    const ward = await wardFor(tenantDb, hospitalId, nextWardId);
    if (ward) admission.wardName = ward.wardName;
    admission.transfers.push({
      wardId: nextWardId,
      wardName: admission.wardName,
      price: Number(ward?.price ?? payload.bedPrice) || 0,
      transferDate: admission.transfers?.length ? localYmd() : admission.admissionDate,
    });
  }
  if (Array.isArray(payload.casualtyTreatment)) {
    admission.casualtyTreatment = payload.casualtyTreatment;
    admission.markModified("casualtyTreatment");
  }
  if (Array.isArray(payload.casualtyInvestigations)) {
    admission.casualtyInvestigations = payload.casualtyInvestigations;
    admission.markModified("casualtyInvestigations");
  }

  const eraVitalEntry = eraVitalFromBody(payload);
  if (eraVitalEntry) {
    admission.eraVitalEntry = eraVitalEntry;
    admission.vitals = mergeEraVital(admission.vitals, eraVitalEntry);
    admission.markModified("eraVitalEntry");
    admission.markModified("vitals");
  }

  applyEraSign(admission, {
    person,
    changed: eraContent(admission.toObject()) !== contentBefore,
    newConsultant: String(admission.doctorId || "") !== prevDoctorId,
  });
  await admission.save();
  await IPAdmission.collection.updateOne(
    { _id: admission._id },
    { $unset: ERA_NOTE_UNSET },
  );
  if (heldBefore && bedMoved) {
    await releaseBed(tenantDb, hospitalId, {
      wardId: prevWardId,
      bed: prevBed,
      umr: admission.UMRNo,
    }).catch((error) => console.error("ERA bed release failed:", error));
  }
  const presented = patient
    ? presentPatient(patient, {
        admission:
          admission.patient_status === "Admitted" ? admission : null,
      })
    : null;
  return {
    httpStatus: 200,
    payload: {
      message: "ER assessment updated",
      admission,
      patient: presented,
    },
  };
}

module.exports = { admitPatient, updateEraChart, wardFor };
