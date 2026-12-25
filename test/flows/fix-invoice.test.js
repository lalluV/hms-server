// A scanned line must carry the same figures the manual purchase form would.
const test = require("node:test"); const assert = require("node:assert/strict"); require("./guard"); const path = require("path");
const SRV = path.resolve(__dirname, "../.."); process.env.OPENAI_API_KEY = "audit-mock"; delete process.env.GEMINI_API_KEY;
const axios = require(path.join(SRV, "node_modules/axios/dist/node/axios.cjs"));
axios.post = async () => ({ data: { choices: [{ message: { content: JSON.stringify({ invoice: { invoiceNo: "T1", invoiceDate: "2026-12-01" }, items: [{ itemDesc: "Testpill 500 Tab", batchNo: "B1", expiryDate: "2028-01-31", quantity: 2, freeQuantity: 1, packSize: 10, purcRate: 100, mrp: 150, gstPercent: 12, discount: 10 }] }) } }] } });
test("per-pack and per-piece prices, and GST in the line amount", async () => {
  const { scanPharmacyInvoice } = require(path.join(SRV, "services/pharmacyInvoiceAiService"));
  const r = await scanPharmacyInvoice({ buffer: Buffer.from("x"), mimeType: "image/png", hospitalId: "x" });
  const i = r.items[0];
  assert.deepEqual([i.unitRate, i.unitMRP, i.purcRate, i.saleRate, i.totalQty], [100, 150, 10, 15, 30]);
  assert.deepEqual([i.discountAmount, i.afterDiscountAmount, i.purcTaxAmt, i.purcAmt], [20, 180, 21.6, 201.6]);
  assert.deepEqual([i.saleAmt, i.marginAmount, i.purchaseUnitRate, i.unitPurcValue], [450, 248.4, 100.8, 6.72]);
  assert.equal(r.invoiceData.invoiceValue, 202);
});
