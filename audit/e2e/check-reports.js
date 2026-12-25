// Read-only: compares the pharmacy report with plain sums over the saved bills
const { MongoClient } = require("../../node_modules/mongodb");
const { call } = require("./pharmacy-load");
const r2 = (v) => Math.round(v * 100) / 100;
(async () => {
  const { body } = await call("POST", "/auth/login", { userId: "e2e.pharmacist", password: "Audit#12345" });
  const from = "2026-11-30T18:30:00.000Z", to = "2026-12-31T18:29:59.999Z";
  const { body: rep } = await call("GET", `/pharmacy-receipts/reports/summary?startDate=${from}&endDate=${to}`, undefined, body.token);
  const c = await MongoClient.connect("mongodb://127.0.0.1:27999"); const d = c.db("hms_shared");
  const bills = await d.collection("pharmacyreceipts").find({ createdAt: { $gte: new Date(from), $lte: new Date(to) } }).toArray();
  const of = (t) => bills.filter((b) => b.type === t);
  const sum = (l) => r2(l.reduce((s, b) => s + (Number(b.totalAmount) || 0), 0));
  const inv = await d.collection("pharmacyinventory").find({ active: { $ne: false } }).toArray();
  const cost = r2(inv.flatMap((i) => i.batches || []).reduce((s, b) => s + (b.quantity > 0 ? (b.quantity / (b.pack_size || 1)) * (b.purchase_price || 0) : 0), 0));
  const rows = [
    ["sale bills", rep.sales.bills, of("pharmacy-sale").length],
    ["sales", r2(rep.sales.gross - rep.sales.discount), sum(of("pharmacy-sale"))],
    ["sale returns", rep.sales.returnAmount, sum(of("pharmacy-sale-return"))],
    ["purchases", rep.purchases.amount, sum(of("pharmacy-purchase"))],
    ["purchase returns", rep.purchases.returnAmount, sum(of("pharmacy-purchase-return"))],
    ["supplier due", rep.purchases.due, r2(of("pharmacy-purchase").filter((b) => b.paymentStatus !== "Paid").reduce((s, b) => s + (b.due != null && b.due !== "" ? Number(b.due) : b.totalAmount) - (b.returnedAmount || 0) - (b.payments || []).reduce((x, p) => x + p.amount, 0), 0))],
    ["stock at cost", rep.stock.totals.costValue, cost],
    ["sales taxable+gst", r2(rep.sales.taxable + rep.sales.gst), rep.sales.net],
    ["by payment", r2(rep.byPayment.reduce((s, x) => s + x.amount, 0)), rep.sales.net],
    ["by hsn", r2(rep.gst.hsn.reduce((s, x) => s + x.net, 0)), rep.sales.net],
    ["by medicine", r2(rep.byMedicine.reduce((s, x) => s + x.net, 0)), rep.sales.net],
  ];
  for (const [n, a, b] of rows) console.log(Math.abs(a - b) < 0.06 ? "OK  " : "DIFF", n, a, b);
  for (const b of bills.filter((x) => /sale|purchase/.test(x.type))) if (process.argv[2]) console.log(b.type, b.receiptId, b.totalAmount, b.paymentStatus, b.returnedAmount);
  await c.close();
})();
