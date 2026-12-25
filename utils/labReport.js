/** Lab figures for a period, plus results still waiting and stock as it is now. */
const { REPORT_DEPT_REGEX } = require("./reportDepartments");
const { round } = require("./billBalance");
const { testsIn, criticalSide } = require("./labResults");

const num = (v) => Number(v) || 0;
const HOUR = 3_600_000;
const finished = (bill) => /reports uploaded|completed/i.test(bill.overallStatus || "");

function add(map, key, change) {
  const row = map.get(key) || { name: key, tests: 0, returned: 0, amount: 0 };
  for (const [field, value] of Object.entries(change)) row[field] = round(row[field] + value);
  map.set(key, row);
}
const rows = (map) => [...map.values()].sort((a, b) => b.amount - a.amount || b.tests - a.tests);

function stockSummary(stock) {
  const now = Date.now();
  const soon = now + 60 * 24 * HOUR;
  let value = 0;
  const low = [];
  const expiring = [];
  for (const item of stock) {
    let quantity = 0;
    for (const b of item.batches || []) {
      const q = num(b.quantity);
      quantity += q;
      value += (Math.max(q, 0) * num(b.purchase_price)) / (num(b.pack_size) || 1);
      const expiry = Date.parse(b.expiry_date);
      if (q > 0 && Number.isFinite(expiry) && expiry <= soon) {
        expiring.push({ name: item.name, item_code: item.item_code, batch_no: b.batch_no, quantity: q, expiry_date: b.expiry_date, expired: expiry < now - 24 * HOUR });
      }
    }
    const level = num(item.reorderLevel);
    if (quantity <= level) low.push({ name: item.name, item_code: item.item_code, quantity: round(quantity), reorderLevel: level });
  }
  expiring.sort((a, b) => Date.parse(a.expiry_date) - Date.parse(b.expiry_date));
  return { items: stock.length, value: round(value), low, expiring };
}

function buildLabReport({ receipts = [], waiting = [], stock = [] }) {
  const tests = new Map();
  const departments = new Map();
  const doctors = new Map();
  const totals = { bills: 0, tests: 0, billed: 0, discount: 0, refunds: 0, returnedTests: 0, due: 0, purchases: 0, reagentCost: 0, corrections: 0, rejectedSamples: 0 };
  const hours = [];
  const critical = [];
  const corrections = [];
  const reagents = new Map();

  for (const bill of receipts) {
    if (bill.type === "lab-purchase") totals.purchases = round(totals.purchases + num(bill.totalAmount));
    if (bill.type === "lab-purchase-return") totals.purchases = round(totals.purchases - num(bill.totalAmount));
    if (!["lab-sale", "lab-sale-return"].includes(bill.type)) continue;
    const isReturn = bill.type === "lab-sale-return";
    const items = bill.items || [];
    const listed = items.reduce((sum, i) => sum + num(i.price), 0);
    const net = isReturn ? num(bill.refundAmount ?? bill.totalAmount) : num(bill.totalAmount);
    // Each test carries its share of the bill's discount.
    const share = (price) => (listed > 0 ? (num(price) / listed) * net : net / (items.length || 1));
    const sign = isReturn ? -1 : 1;
    for (const item of items) {
      const amount = sign * share(item.price);
      const change = isReturn ? { returned: 1, amount } : { tests: 1, amount };
      add(tests, item.name || item.code || "Unnamed test", change);
      add(departments, item.deptname || "Other", change);
      if (bill.doctorData?.name) add(doctors, bill.doctorData.name, change);
    }
    if (isReturn) {
      totals.refunds = round(totals.refunds + net);
      totals.returnedTests += items.length;
      continue;
    }
    totals.bills += 1;
    totals.tests += items.length;
    totals.billed = round(totals.billed + net);
    totals.discount = round(totals.discount + num(bill.discount));
    if (!bill.cancelledAt && !["Paid", "Refunded", "Not billed", undefined, null].includes(bill.paymentStatus)) {
      const paid = (bill.payments || []).reduce((sum, p) => sum + num(p.amount), 0);
      totals.due = round(totals.due + Math.max(net - paid - num(bill.refundAmount), 0));
    }
    totals.rejectedSamples += (bill.sampleRejections || []).length;
    for (const c of bill.resultHistory || []) {
      totals.corrections += 1;
      corrections.push({ ...c, receiptId: bill.receiptId, patientName: bill.patientName,
        from: c.parameter === "Report" ? "Earlier report" : c.from, to: c.parameter === "Report" ? "New report" : c.to });
    }
    for (const u of bill.reagentUsage || []) {
      const row = reagents.get(u.item_code) || { name: u.name, item_code: u.item_code, quantity: 0, short: 0, cost: 0 };
      row.quantity = round(row.quantity + num(u.quantity));
      row.short = round(row.short + num(u.short));
      row.cost = round(row.cost + num(u.cost));
      reagents.set(u.item_code, row);
      totals.reagentCost = round(totals.reagentCost + num(u.cost));
    }
    if (bill.cancelledAt) continue;
    for (const test of items.filter((i) => !i.returned).flatMap(testsIn)) {
      const from = Date.parse(bill.sampleCollectedAt || bill.createdAt);
      const to = Date.parse(test.completedAt || (finished(bill) ? test.reportGeneratedAt : ""));
      if (test.resultStatus === "completed" && to >= from) hours.push((to - from) / HOUR);
      for (const p of test.parameters || []) {
        const side = criticalSide(p);
        if (!side) continue;
        critical.push({
          _id: bill._id, receiptId: bill.receiptId, patientName: bill.patientName, patientPhone: bill.patientPhone,
          doctor: bill.doctorData?.name || "", test: test.name, parameter: p.name, result: p.result, units: p.units || "", side,
          at: p.resultDate || bill.createdAt, informed: (bill.criticalNotices || []).at(-1)?.informed || "",
        });
      }
    }
  }

  hours.sort((a, b) => a - b);
  const pending = waiting.map((bill) => {
    const open = (bill.items || []).filter((i) => !i.returned).flatMap(testsIn).filter((t) => t.resultStatus !== "completed");
    return {
      _id: bill._id, receiptId: bill.receiptId, patientName: bill.patientName, patientPhone: bill.patientPhone,
      sampleNo: bill.sampleNo || "", status: bill.overallStatus || "pending", createdAt: bill.createdAt,
      radiology: open.length > 0 && open.every((t) => REPORT_DEPT_REGEX.test(String(t.deptname || "").trim())),
      tests: open.map((t) => t.name).filter(Boolean),
    };
  }).filter((b) => b.tests.length);

  return {
    totals: { ...totals, net: round(totals.billed - totals.refunds) },
    turnaround: {
      tests: hours.length,
      average: hours.length ? round(hours.reduce((a, b) => a + b, 0) / hours.length) : null,
      median: hours.length ? round(hours[Math.floor((hours.length - 1) / 2)]) : null,
      longest: hours.length ? round(hours.at(-1)) : null,
    },
    tests: rows(tests),
    departments: rows(departments),
    doctors: rows(doctors),
    pending,
    critical: critical.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    corrections: corrections.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    reagents: [...reagents.values()].sort((a, b) => b.cost - a.cost),
    stock: stockSummary(stock),
  };
}

module.exports = { buildLabReport, stockSummary };
