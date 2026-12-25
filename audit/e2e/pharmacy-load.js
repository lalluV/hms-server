// Posts two more purchase bills to the LOCAL e2e server (3101) and checks refusals.
const http = require("http");
const HOST = "lv-clinic-2919.localhost:5273";
const call = (method, path, body, token) => new Promise((ok, no) => {
  const data = body ? JSON.stringify(body) : "";
  const r = http.request({ host: "127.0.0.1", port: 3101, path: `/api${path}`, method, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data), Origin: `http://${HOST}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) } }, (res) => {
    let t = ""; res.on("data", (d) => (t += d)); res.on("end", () => { let b; try { b = JSON.parse(t); } catch { b = t.slice(0, 200); } ok({ status: res.statusCode, body: b }); });
  }); r.on("error", no); r.end(data);
});
const line = (itemId, itemDesc, hsnCode, batchNo, expiryDate, packs, packSize, unitRate, unitMRP, gst = 5) => {
  const base = packs * unitRate, tax = (base * gst) / 100;
  return { itemId, itemDesc, hsnCode, batchNo, expiryDate, quantityApproved: packs, freeItems: 0, packSize, totalQty: packs * packSize, unitRate, unitMRP, discount: 0, purcTax: "ex", cgst: gst / 2, sgst: gst / 2, igst: 0, cgstAmount: tax / 2, sgstAmount: tax / 2, igstAmount: 0, purcTaxAmt: tax, afterDiscountAmount: base, discountAmount: 0, purcAmt: base + tax, purcRate: unitRate / packSize, saleRate: unitMRP / packSize };
};
module.exports = { call, line };
if (require.main === module) (async () => {
  const login = await call("POST", "/auth/login", { userId: "e2e.pharmacist", username: "e2e.pharmacist", password: "Audit#12345" });
  const token = login.body.token; if (!token) return console.log("login", login.status, JSON.stringify(login.body).slice(0, 200));
  const post = (b) => call("POST", "/pharmacy-receipts", { moveStock: true, pharmacy: "pharmacy1", ...b }, token);
  const vendorData = { vendorName: "Sri Lakshmi Medical Agencies", mobile: "9000000101", GST: "37ABCDE1234F1Z5", address: "12-3 Main Road, Vijayawada, Andhra Pradesh", invoiceNo: "SLM/2026/4502", receiptType: "Credit" };
  const items = [
    line("AZITH500", "Azithral 500 Tablet", "30042099", "AZ2210", "2027-09-30", 20, 5, 84, 119.5),
    line("GLYCO500", "Glycomet 500 SR Tablet", "30049099", "GM118", "2028-01-31", 15, 20, 36, 52),
    line("ATORVA10", "Atorva 10 Tablet", "30049099", "AT7", "2027-12-31", 10, 15, 72, 104),
    line("ORSELEC", "Electral Powder Sachet 21.8g", "30049099", "OR55", "2028-03-31", 60, 1, 15.5, 22.5),
    line("CEFTR1G", "Monocef 1g Injection", "30042019", "CF901", "2027-08-31", 25, 1, 41, 62),
    line("INSMIX30", "Human Mixtard 30/70 Injection 10ml", "30043110", "HM33", "2027-04-30", 6, 1, 118, 160),
    line("ASCORILS", "Ascoril LS Syrup 100ml", "30049099", "AS12", "2027-10-31", 12, 1, 88, 126),
  ];
  const total = items.reduce((s, i) => s + i.purcAmt, 0);
  const bill = { type: "pharmacy-purchase", receiptId: "RCPT-LOAD-4502", items, vendorData, totalAmount: total, paymentStatus: "Due", paymentType: "Credit", due: total.toFixed(2) };
  const show = (n, r) => console.log(n.padEnd(44), r.status, r.body.message || r.body.receiptId || "");
  show("purchase, 7 medicines", await post(bill));
  show("same bill number again", await post(bill));
  const bad = (o) => ({ ...bill, receiptId: `RCPT-BAD-${Math.random()}`, items: [{ ...items[0], ...o }] });
  show("purchase without batch", await post(bad({ batchNo: "" })));
  show("purchase without expiry", await post(bad({ expiryDate: "" })));
  show("purchase with zero MRP", await post(bad({ unitMRP: 0 })));
  const b = { batch_no: "DL24117", quantity: 10, mrp: 34 / 15, bill_amount: 22.67, gst_rate: 5, purchase_price: 1.6 };
  const sale = (batch, o = {}) => ({ type: "pharmacy-sale", receiptId: `RCPT-S-${Math.random()}`, items: [{ item_code: "DOLO650", description: "Dolo 650 Tablet", batches: [batch] }], totalAmount: batch.bill_amount, discount: 0, paymentStatus: "Paid", paymentType: "cash", ...o });
  show("sale more than stock", await post(sale({ ...b, quantity: 9999, bill_amount: 22664.4 })));
  show("sale with altered total", await post(sale(b, { totalAmount: 1 })));
  show("sale of expired batch", await post({ ...sale(b), items: [{ item_code: "MONTLC", batches: [{ batch_no: "ML2301", quantity: 1, mrp: 14, bill_amount: 14 }] }], totalAmount: 14 }));
  const race = await Promise.all(Array.from({ length: 6 }, () => post({ ...sale(b), items: [{ item_code: "INSMIX30", description: "Human Mixtard", batches: [{ batch_no: "HM33", quantity: 2, mrp: 160, bill_amount: 320, gst_rate: 5, purchase_price: 118 }] }], totalAmount: 320 })));
  console.log("6 buyers want 2 of 6 insulin at once".padEnd(44), race.map((r) => r.status).join(" "));
  const rep = await call("GET", `/pharmacy-receipts/reports/summary?startDate=2026-12-01&endDate=2026-12-31`, null, token);
  console.log("report", rep.status, JSON.stringify(rep.body.sales), JSON.stringify(rep.body.purchases));
})();
