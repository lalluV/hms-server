const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCertificateWhatsAppMessage } = require("../services/certificateService");

test("buildCertificateWhatsAppMessage formats medical sick leave certificate message", () => {
  const mockCert = {
    certificateNumber: "MED-2026-0012",
    patientName: "Anand Verma",
    UMRNo: "UMR-8821",
    type: "medical_sick_leave",
    issuedDate: "2026-09-09",
    doctorName: "Dr. Suresh Reddy",
    doctorRegNo: "TSMC/2014/99182",
    leaveFrom: "2026-09-09",
    leaveTo: "2026-09-15",
    totalDays: 7,
    expectedFitDate: "2026-09-16",
    diagnosis: "Acute Bronchitis with High Fever",
  };

  const msg = buildCertificateWhatsAppMessage({
    hospitalName: "Sri Chakra Multi-Speciality Hospital",
    hospitalPhone: "0870-2456789",
    certificate: mockCert,
  });

  assert.ok(msg.includes("OFFICIAL MEDICAL CERTIFICATE ISSUED"));
  assert.ok(msg.includes("Anand Verma"));
  assert.ok(msg.includes("MED-2026-0012"));
  assert.ok(msg.includes("Medical Certificate for Leave"));
  assert.ok(msg.includes("Dr. Suresh Reddy (Reg: TSMC/2014/99182)"));
  assert.ok(msg.includes("2026-09-09 to 2026-09-15 (7 days)"));
  assert.ok(msg.includes("Acute Bronchitis with High Fever"));
});

test("buildCertificateWhatsAppMessage formats Essentiality Certificate Form B with claims", () => {
  const mockCert = {
    certificateNumber: "ESB-2026-0005",
    patientName: "Kavitha R",
    UMRNo: "UMR-7712",
    type: "essentiality_b",
    issuedDate: "2026-09-09",
    doctorName: "Dr. Ananya Rao",
    totalClaimAmount: 18450.0,
    medicines: [
      { name: "Inj Meropenem 1g", quantity: 6, price: 7200 },
      { name: "Inj Pantoprazole 40mg", quantity: 4, price: 480 },
    ],
    labTests: [{ testName: "Complete Blood Picture", price: 350 }],
    reimbursementRule: "CGHS / State Govt",
  };

  const msg = buildCertificateWhatsAppMessage({
    hospitalName: "Sri Chakra Hospital",
    hospitalPhone: "9876543210",
    certificate: mockCert,
  });

  assert.ok(msg.includes("Essentiality Certificate (Form B - IPD Hospitalized)"));
  assert.ok(msg.includes("₹18450.00"));
  assert.ok(msg.includes("*Medicines Certified:* 2 items"));
  assert.ok(msg.includes("*Lab Tests Certified:* 1 tests"));
});

test("buildCertificateWhatsAppMessage formats Fitness Certificate", () => {
  const mockCert = {
    certificateNumber: "FIT-2026-0023",
    patientName: "Venkatesh Rao",
    UMRNo: "UMR-6045",
    type: "fitness",
    issuedDate: "2026-09-09",
    doctorName: "Dr. Suresh Reddy",
    fitFrom: "2026-09-10",
    purpose: "Resuming active government duty after typhoid recovery",
  };

  const msg = buildCertificateWhatsAppMessage({
    hospitalName: "Sri Chakra Hospital",
    hospitalPhone: "9876543210",
    certificate: mockCert,
  });

  assert.ok(msg.includes("Physical Fitness Certificate"));
  assert.ok(msg.includes("*Certified Fit From:* 2026-09-10"));
  assert.ok(msg.includes("Resuming active government duty after typhoid recovery"));
});
