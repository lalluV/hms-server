const dayjs = require("dayjs");
const Certificate = require("../models/Certificate");
const IPAdmission = require("../models/IPAdmission");
const PharmacyReceipt = require("../models/PharmacyReceipt");
const DiagnosticsReceipt = require("../models/DiagnosticsReceipt");
const Hospital = require("../models/Hospital");
const { chargedShare } = require("../utils/stayCharges");
const { saleLines } = require("../utils/pharmacyReport");
const { sendWhatsAppTextMessage } = require("../utils/whatsappCloud");

/** Diagnosis text without the summary editor's formatting marks. */
function plainDiagnosis(value) {
  return String(value || "").replace(/\*\*|~~|__|\^\^|⟦[^⟧]*⟧/g, "").trim();
}

/**
 * Generate unique serial certificate number based on year and type
 */
async function generateCertificateNumber(hospitalId, type) {
  const currentYear = dayjs().year();
  const typePrefixMap = {
    essentiality_a: "ESA",
    essentiality_b: "ESB",
    medical_sick_leave: "MED",
    fitness: "FIT",
    referral: "REF",
    custom: "CRT",
  };
  const prefix = typePrefixMap[type] || "CRT";

  // Follow the highest number issued, so a deleted record cannot cause a clash.
  const [last] = await Certificate.find({
    hospitalId,
    certificateNumber: new RegExp(`^${prefix}-${currentYear}-\\d+$`),
  })
    .sort({ certificateNumber: -1 })
    .limit(1)
    .lean();
  const next = Number(last?.certificateNumber.split("-").pop() || 0) + 1;
  const serial = String(next).padStart(4, "0");
  return `${prefix}-${currentYear}-${serial}`;
}

/**
 * Auto-populate IP admission data for 1-click Essentiality Certificate Form B
 */
async function prefillIpdEssentialityData(hospitalId, admissionId, tenantDb) {
  // Stays and bills live in the hospital's own database.
  const from = (name, fallback) => (tenantDb ? tenantDb.model(name) : fallback);
  const Stay = from("IPAdmission", IPAdmission);
  const Sales = from("PharmacyReceipt", PharmacyReceipt);
  const Labs = from("DiagnosticsReceipt", DiagnosticsReceipt);
  const admission = await Stay.findOne({ _id: admissionId, hospitalId })
    .lean();

  if (!admission) {
    throw new Error("IP Admission record not found");
  }

  const patient =
    (await from("Patient", require("../models/Patient"))
      .findById(admission.patientId)
      .lean()) || {};
  const admissionDate = admission.admissionDate
    ? dayjs(admission.admissionDate).format("YYYY-MM-DD")
    : dayjs(admission.createdAt).format("YYYY-MM-DD");
  const dischargeDate = admission.dischargeDate
    ? dayjs(admission.dischargeDate).format("YYYY-MM-DD")
    : dayjs().format("YYYY-MM-DD");

  // Bills of this stay; older ones carry only the patient's number.
  const duringStay = {
    hospitalId,
    $or: [
      { admissionId: String(admission._id) },
      {
        patientId: admission.UMRNo,
        admissionId: { $in: [null, ""] },
        visitType: { $in: ["IP", "OPTOIP"] },
      },
    ],
    createdAt: {
      $gte: dayjs(admissionDate).startOf("day").toDate(),
      $lte: dayjs(dischargeDate).endOf("day").toDate(),
    },
  };
  const cents = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

  const pharmacyBills = await Sales.find({
    ...duringStay,
    type: { $in: ["pharmacy-sale", "pharmacy-sale-return"] },
  }).lean();

  // One line per medicine and batch: what was sold less what came back,
  // at the price paid after discount.
  const byBatch = new Map();
  for (const bill of pharmacyBills) {
    const sign = bill.type === "pharmacy-sale-return" ? -1 : 1;
    for (const line of saleLines(bill)) {
      const key = `${line.code}|${line.batch}`;
      const row = byBatch.get(key) || {
        name: line.name || "Medicine",
        batchNo: line.batch || "—",
        quantity: 0,
        price: 0,
        nonAvailabilityCertified: true,
      };
      row.quantity += sign * line.quantity;
      row.price += sign * line.net;
      byBatch.set(key, row);
    }
  }
  const medicines = [...byBatch.values()]
    .filter((row) => row.quantity > 0)
    .map((row) => ({ ...row, price: cents(row.price) }));
  const medicineTotal = medicines.reduce((sum, row) => sum + row.price, 0);

  const labBills = await Labs.find({
    ...duringStay,
    type: { $nin: ["lab-purchase", "lab-purchase-return", "lab-Indent", "lab-indent"] },
  }).lean();

  const labTests = [];
  let labTotal = 0;

  for (const bill of labBills) {
    const sign = bill.type === "lab-sale-return" ? -1 : 1;
    const share = chargedShare("lab", bill, labBills);
    for (const t of bill.items || []) {
      const price = cents(sign * share * (Number(t.price || t.rate) || 0));
      labTests.push({
        testName: `${t.testName || t.name || "Diagnostic Test"}${sign < 0 ? " (returned)" : ""}`,
        price,
        date: dayjs(bill.createdAt).format("YYYY-MM-DD"),
      });
      labTotal += price;
    }
  }

  const totalClaimAmount = Math.round((medicineTotal + labTotal) * 100) / 100;

  return {
    patientId: patient._id,
    patientName: patient.name || admission.patientName,
    UMRNo: admission.UMRNo || patient.UMRNo,
    phone: patient.phone,
    age: patient.age,
    gender: patient.gender,
    address: patient.street_address ? `${patient.street_address}, ${patient.city || ""}` : "",
    admissionId: admission._id.toString(),
    admissionDate,
    dischargeDate,
    doctorId: admission.doctorId,
    doctorName: admission.consultantDoctor || admission.doctorName || "Consultant Physician",
    department: admission.department || "General Medicine",
    diagnosis: admission.provisionalDiagnosis || plainDiagnosis(admission.finalDiagnosis) || "Inpatient Care",
    medicines,
    labTests,
    totalClaimAmount,
  };
}

/**
 * Build WhatsApp text message for certificate notification
 */
function buildCertificateWhatsAppMessage({
  hospitalName,
  hospitalPhone,
  certificate,
}) {
  const formattedDate = dayjs(certificate.issuedDate).format("DD MMM YYYY");
  const certTypeTitles = {
    essentiality_a: "Essentiality Certificate (Form A - OPD)",
    essentiality_b: "Essentiality Certificate (Form B - IPD Hospitalized)",
    medical_sick_leave: "Medical Certificate for Leave",
    fitness: "Physical Fitness Certificate",
    referral: "Medical Referral Letter",
    custom: "Hospital Medical Certificate",
  };

  const title = certTypeTitles[certificate.type] || certificate.title || "Medical Certificate";
  const contactText = hospitalPhone ? `\n📞 Helpline: ${hospitalPhone}` : "";

  let specificDetails = "";
  if (certificate.type === "medical_sick_leave") {
    specificDetails =
      `📋 *Leave Period:* ${certificate.leaveFrom} to ${certificate.leaveTo} (${certificate.totalDays || "—"} days)\n` +
      `🩺 *Diagnosis:* ${certificate.diagnosis || "Medical Illness"}\n` +
      `🏃 *Expected Return Date:* ${certificate.expectedFitDate || certificate.leaveTo}\n`;
  } else if (certificate.type === "fitness") {
    specificDetails =
      `💪 *Certified Fit From:* ${certificate.fitFrom || formattedDate}\n` +
      `🎯 *Purpose:* ${certificate.purpose || "Resuming duties / Physical fitness"}\n`;
  } else if (certificate.type.startsWith("essentiality")) {
    specificDetails =
      `💰 *Total Certified Claim:* ₹${Number(certificate.totalClaimAmount || 0).toFixed(2)}\n` +
      `💊 *Medicines Certified:* ${certificate.medicines?.length || 0} items\n` +
      `🧪 *Lab Tests Certified:* ${certificate.labTests?.length || 0} tests\n` +
      `📜 *Rule:* ${certificate.reimbursementRule || "CGHS / CS(MA)"}\n`;
  }

  return (
    `🏥 *${hospitalName || "Hospital"}*\n` +
    `*OFFICIAL MEDICAL CERTIFICATE ISSUED*\n\n` +
    `Dear *${certificate.patientName}* (UMR: ${certificate.UMRNo}),\n\n` +
    `Your *${title}* has been issued.\n\n` +
    `📄 *Certificate No:* ${certificate.certificateNumber}\n` +
    `📅 *Date of Issue:* ${formattedDate}\n` +
    `👨‍⚕️ *Attending Doctor:* Dr. ${certificate.doctorName}${certificate.doctorRegNo ? ` (Reg: ${certificate.doctorRegNo})` : ""}\n` +
    specificDetails +
    `\nA signed copy with hospital seal is available at the reception desk for your official records.${contactText}\n\n` +
    `_Wishing you complete health & wellness!_`
  );
}

/**
 * Dispatch certificate via WhatsApp to patient
 */
async function sendCertificateWhatsApp(certificateId, hospitalId) {
  const certificate = await Certificate.findOne({ _id: certificateId, hospitalId });
  if (!certificate) throw new Error("Certificate not found");

  const phone = certificate.phone;
  if (!phone) throw new Error("No phone number associated with this certificate");

  const hospital = await Hospital.findById(hospitalId).lean();
  const hospitalName = hospital?.name || "Hospital";
  const hospitalPhone =
    hospital?.phone || hospital?.emergencyContact || "";

  const message = buildCertificateWhatsAppMessage({
    hospitalName,
    hospitalPhone,
    certificate,
  });

  const result = await sendWhatsAppTextMessage({ phone, message });

  certificate.whatsappSent = true;
  certificate.whatsappSentAt = new Date();
  await certificate.save();

  return { success: true, result, message };
}

module.exports = {
  generateCertificateNumber,
  prefillIpdEssentialityData,
  buildCertificateWhatsAppMessage,
  sendCertificateWhatsApp,
};
