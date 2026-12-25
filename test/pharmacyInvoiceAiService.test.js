const test = require("node:test");
const assert = require("node:assert/strict");
const { processParsedInvoice } = require("../services/pharmacyInvoiceAiService");

test("processParsedInvoice maps raw Gemini extraction to purchase bill cart structure", async () => {
  const mockRawData = {
    vendor: {
      name: "MedPlus Distributors Hyderabad",
      gst: "36AABCM1234F1Z5",
      mobile: "9876543210",
      address: "Begumpet, Hyderabad",
      dlNo: "TG/HYD/2024/1234",
    },
    invoice: {
      invoiceNo: "INV-2026-8891",
      invoiceDate: "2026-09-08",
      dueDate: "2026-10-08",
      invoiceValue: 4250.0,
    },
    items: [
      {
        itemDesc: "Dolo 650mg Tablet",
        hsnCode: "300490",
        batchNo: "DL650B12",
        expiryDate: "2027-12-31",
        quantity: 20,
        freeQuantity: 2,
        packSize: 15,
        purcRate: 45.0,
        mrp: 65.0,
        gstPercent: 12,
        discount: 5,
      },
      {
        itemDesc: "Pantop 40mg Tablet",
        hsnCode: "300490",
        batchNo: "PN40X99",
        expiryDate: "2028-06-30",
        quantity: 10,
        freeQuantity: 0,
        packSize: 10,
        purcRate: 85.0,
        mrp: 120.0,
        gstPercent: 12,
        discount: 0,
      },
    ],
  };

  const result = await processParsedInvoice(mockRawData, "mock_hospital_id");

  assert.equal(result.invoiceData.vendorName, "MedPlus Distributors Hyderabad");
  assert.equal(result.invoiceData.invoiceNo, "INV-2026-8891");
  assert.equal(result.invoiceData.GST, "36AABCM1234F1Z5");
  assert.equal(result.itemsCount, 2);

  const item1 = result.items[0];
  assert.equal(item1.itemDesc, "Dolo 650mg Tablet");
  assert.equal(item1.batchNo, "DL650B12");
  assert.equal(item1.quantityApproved, 20);
  assert.equal(item1.freeItems, 2);
  assert.equal(item1.packSize, 15);
  assert.equal(item1.totalQty, (20 + 2) * 15); // 330 units
  assert.equal(item1.purcRate, 3); // per unit, as in manual entry
  assert.equal(item1.saleRate, 4.33);
  assert.equal(item1.purcTax, "12%");
  assert.equal(item1.cgst, 6);
  assert.equal(item1.sgst, 6);
  assert.equal(item1.unitRate, 45);
  assert.equal(item1.purcAmt, 957.6); // 900 less 5%, plus 12% GST
  assert.equal(item1.discountAmount, 900 * 0.05); // 45

  const item2 = result.items[1];
  assert.equal(item2.itemDesc, "Pantop 40mg Tablet");
  assert.equal(item2.totalQty, 10 * 10); // 100 units
  assert.equal(item2.purcAmt, 952); // 850 plus 12% GST
});
