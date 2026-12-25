/**
 * Income by department, doctor and test; collections by staff member; discounts,
 * refunds and visits. Income is counted by bill date with the dashboard's rules,
 * collections by the day the money moved, as in the day book.
 */
const { pharmacyNet, round } = require("./billBalance");
const { chargesTotal } = require("./stayCharges");
const { movements } = require("./accountsBook");
const { localYmd } = require("./localDate");

const num = (v) => Number(v) || 0;
const text = (v) => String(v ?? "").trim();
const dayOf = (v) => {
  const date = new Date(v);
  return text(v) && !Number.isNaN(date.getTime()) ? localYmd(date) : "";
};
const MONEY_SOURCES = new Set(["consultation", "action", "lab-sale", "lab-sale-return", "pharmacy-sale", "pharmacy-sale-return", "advance", "final-bill", "insurance"]);
const isReturn = (b) => /-sale-return$/.test(b.type);

function doctorOf(bill) {
  const name = text(bill.doctorData?.name || bill.doctorData?.doctorName || bill.doctorName).replace(/^dr\.?\s+/i, "");
  return !name || /^(not given|walk-?in|self|n\/a|-)$/i.test(name) ? "Not given" : `Dr. ${name}`;
}

/** Adds numbers up under a key and keeps the labels of the first row. */
function table() {
  const map = new Map();
  return {
    add(key, labels, values) {
      const row = map.get(key) || { ...labels };
      for (const [k, v] of Object.entries(values)) row[k] = round(num(row[k]) + v);
      map.set(key, row);
    },
    rows: (by) => [...map.values()].sort((a, b) => (typeof a[by] === "string" ? a[by].localeCompare(b[by]) : b[by] - a[by])),
  };
}

/** Price of each line before the bill's discount. */
const LINES = {
  consultation: (i) => num(i.charges) * (num(i.quantity) || 1),
  service: (i) => num(i.rate) * (num(i.quantity) || 1),
  lab: (i) => num(i.price),
};

function netOf(dept, bill) {
  if (dept === "pharmacy") return pharmacyNet(bill);
  if (dept === "lab") {
    return round(typeof bill.totalAmount === "number" ? bill.totalAmount : (bill.items || []).reduce((s, i) => s + LINES.lab(i), 0));
  }
  return chargesTotal(dept === "service" ? "action" : dept, [bill]);
}

/** Patient bills and returns dated between two days, leaving out cancelled ones. */
function billsBetween(book, start, end) {
  return [
    ...book.consultations.map((b) => ["consultation", b]),
    ...book.actions.map((b) => ["service", b]),
    ...book.labs.filter((b) => /^lab-sale/.test(b.type)).map((b) => ["lab", b]),
    ...book.pharmacy.filter((b) => /^pharmacy-sale/.test(b.type)).map((b) => ["pharmacy", b]),
  ].map(([dept, b]) => ({ dept, b, day: b._day || dayOf(b.createdAt) }))
    .filter((r) => r.day >= start && r.day <= end && !r.b.cancelledAt);
}

function buildHospitalReports(book, start, end, { patients = [], visits = [], admissions = [] } = {}) {
  const within = (day) => day >= start && day <= end;
  const bills = billsBetween(book, start, end);

  const departments = table(), doctors = table(), items = table();
  const discounts = [], refunds = [];
  const record = (dept, b, day) => ({
    day, department: dept, ref: b.billNumber || b.receiptId || "",
    party: text(b.patientName) || text(b.patientId) || "Walk-in", by: b.modifiedBy?.[0]?.user || "",
  });

  for (const [dept, b] of [...book.consultations.map((c) => ["consultation", c]), ...book.actions.map((a) => ["service", a])]) {
    const day = b.cancelledAt ? dayOf(b.cancelledAt) : "";
    if (num(b.cancellation?.refund) > 0 && within(day)) {
      refunds.push({ ...record(dept, b, day), by: b.cancellation.by || "", against: text(b.receiptId), amount: num(b.cancellation.refund) });
    }
  }
  for (const { dept, b, day } of bills) {
    const net = netOf(dept, b);
    if (isReturn(b)) {
      departments.add(dept, { department: dept }, { bills: 0, gross: 0, discount: 0, returned: net, net: -net });
      doctors.add(doctorOf(b), { doctor: doctorOf(b) }, { [dept]: -net, total: -net });
      refunds.push({ ...record(dept, b, day), against: text(b.originalReceiptId), amount: net });
    } else {
      const discount = Math.max(num(b.discount), 0);
      departments.add(dept, { department: dept }, { bills: 1, gross: net + discount, discount, returned: 0, net });
      doctors.add(doctorOf(b), { doctor: doctorOf(b) }, { [dept]: net, total: net });
      if (discount > 0) discounts.push({ ...record(dept, b, day), gross: round(net + discount), discount, net });
    }
    if (dept !== "lab" && dept !== "service") continue;
    const gross = (b.items || []).reduce((s, i) => s + LINES[dept](i), 0);
    const share = gross > 0 ? net / gross : 0;
    const sign = isReturn(b) ? -1 : 1;
    for (const i of b.items || []) {
      const name = text(i.name || i.testName || i.description) || "Not named";
      items.add(`${dept}|${name.toLowerCase()}`, { name, department: dept }, { count: sign * (num(i.quantity) || 1), net: sign * LINES[dept](i) * share });
    }
  }
  for (const b of book.advances) {
    const day = dayOf(b.createdAt);
    if (b.receiptType === "Final Bill" && num(b.discount) > 0 && within(day)) {
      discounts.push({ ...record("ward", b, day), gross: null, discount: num(b.discount), net: null });
    }
  }

  const staff = table();
  for (const m of movements(book, start, end)) {
    if (!MONEY_SOURCES.has(m.source)) continue;
    const back = m.dir === "out";
    const method = ["cash", "UPI", "card"].includes(m.method) ? m.method : "other";
    staff.add(m.by || "", { staff: m.by || "" }, {
      cash: 0, UPI: 0, card: 0, other: 0,
      ...(back ? {} : { [method]: m.amount }),
      refunds: back ? m.amount : 0,
      cashInHand: m.method === "cash" ? (back ? -m.amount : m.amount) : 0,
      total: back ? -m.amount : m.amount,
    });
  }

  const days = table();
  const count = (key, value) => {
    const day = dayOf(value);
    if (within(day)) days.add(day, { day }, { patients: 0, visits: 0, admissions: 0, discharges: 0, [key]: 1 });
  };
  for (const p of patients) count("patients", p.registration_date || p.createdAt);
  for (const v of visits) count("visits", v.date || v.createdAt);
  for (const a of admissions) {
    count("admissions", a.admissionDate);
    if (a.patient_status !== "Admitted") count("discharges", a.dischargeDate);
  }

  const fill = (row) => ({ consultation: 0, service: 0, lab: 0, pharmacy: 0, ...row });
  const byDay = (a, b) => a.day.localeCompare(b.day);
  return {
    departments: departments.rows("net"),
    doctors: doctors.rows("total").map(fill),
    items: items.rows("net"),
    staff: staff.rows("total"),
    discounts: discounts.sort(byDay),
    refunds: refunds.sort(byDay),
    days: days.rows("day"),
  };
}

/** One doctor's income by department, and the bills it came from, newest first. */
function buildDoctorIncome(book, start, end) {
  const income = { consultation: 0, service: 0, lab: 0, pharmacy: 0, total: 0 };
  const rows = billsBetween(book, start, end).map(({ dept, b, day }) => {
    const back = isReturn(b);
    const amount = back ? -netOf(dept, b) : netOf(dept, b);
    income[dept] = round(income[dept] + amount);
    income.total = round(income.total + amount);
    return {
      id: String(b._id), department: dept, day, at: b.createdAt, isReturn: back, amount,
      ref: b.billNumber || b.receiptId || "", umr: /^[0-9a-f]{24}$/i.test(text(b.patientId)) ? "" : text(b.patientId),
      patient: text(b.patientName) || "Walk-in", status: b.paymentStatus || "",
      items: (b.items || []).map((i) => text(i.name || i.testName || i.description || i.itemName)).filter(Boolean).slice(0, 20),
    };
  });
  return { income, bills: rows.sort((a, b) => b.day.localeCompare(a.day) || new Date(b.at) - new Date(a.at)) };
}

module.exports = { buildDoctorIncome, buildHospitalReports, dayOf };
