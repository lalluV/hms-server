/** Rules for lab and radiology bills raised on a billing screen. */
const { readyAgain } = require("./reportApproval");
const { StockError } = require("./pharmacyStock");
const { round } = require("./billBalance");

/** Each kind of lab bill has its own series, e.g. LB-2627-00001. */
const LAB_SERIES = {
  "lab-sale": "LB",
  "lab-sale-return": "LBR",
  "lab-purchase": "LP",
  "lab-purchase-return": "LPR",
};

/** The total must follow from the tests listed on the bill. */
function saleProblem(bill) {
  if (bill.type !== "lab-sale" || bill.billingSkipped) return null;
  if (!Array.isArray(bill.items) || !bill.items.length) return "Add at least one test";
  const listed = bill.items.reduce((sum, i) => sum + (Number(i.price) || 0), 0);
  const discount = Number(bill.discount) || 0;
  if (discount > listed + 0.01) return "Discount is larger than the bill";
  if (Math.abs(listed - discount - Number(bill.totalAmount)) > 1) {
    return "The bill total does not match its tests. Reload the page and try again";
  }
  return null;
}

function purchaseProblem(bill) {
  if (!["lab-purchase", "lab-purchase-return"].includes(bill.type)) return null;
  for (const i of bill.items || []) {
    const name = i.itemDesc || i.itemId || "an item";
    if (!i.itemId) return "Every line needs a lab item";
    if (bill.type === "lab-purchase-return") continue;
    if (!i.batchNo) return `Batch number is missing for ${name}`;
    if (!(Number(i.totalQty) > 0)) return `Quantity is missing for ${name}`;
  }
  return null;
}

/** The stock changes a lab purchase or its return stands for. */
function labStockMoves(bill) {
  const items = bill.items || [];
  if (bill.type === "lab-purchase") {
    return items.map((i) => ({
      item_code: i.itemId,
      name: i.itemDesc || i.itemId,
      batch_no: i.batchNo,
      quantity: Number(i.totalQty),
      updatePrices: true,
      batch: {
        expiry_date: i.expiryDate,
        pack_size: Number(i.packSize) || 1,
        purchase_price: Number(i.unitRate) || 0,
        mrp: Number(i.unitMRP) || 0,
        gst_rate: (Number(i.cgst) || 0) + (Number(i.sgst) || 0) + (Number(i.igst) || 0),
        ...(i.hsnCode ? { hsn_code: i.hsnCode } : {}),
      },
      create: { name: i.itemDesc || i.itemId, hsn_code: i.hsnCode, active: true },
    }));
  }
  if (bill.type === "lab-purchase-return") {
    return items.map((i) => ({
      item_code: i.itemId,
      name: i.itemDesc || i.itemId,
      batch_no: i.batchNo,
      quantity: -Number(i.totalQty),
      allowExpired: true,
    }));
  }
  return null;
}

const testKey = (item) => String(item?._id || item?.id || item?.code || item?.name || "");

/**
 * Reserves a ward request for this bill, so the same tests are never billed
 * twice. Tests left off the bill stay on the request. Returns an undo function.
 */
async function claimIndent({ IndentStore, hospitalId, indentId, patientId, items }) {
  const filter = { hospitalId, indentId: String(indentId), type: "lab-Indent" };
  const indent = await IndentStore.findOne(filter).lean();
  if (!indent) throw new StockError("Ward request not found", 404);
  if (!indent.active) throw new StockError("This ward request was already billed or closed");
  if (patientId && String(indent.patientId) !== String(patientId)) {
    throw new StockError("This ward request belongs to another patient");
  }
  const billed = new Set(items.map(testKey));
  const left = (indent.items || []).filter((i) => !billed.has(testKey(i)));
  if (left.length === (indent.items || []).length) {
    throw new StockError("None of these tests are on this ward request");
  }
  const done = await IndentStore.updateOne(
    { ...filter, active: true, updatedAt: indent.updatedAt },
    { $set: left.length ? { items: left } : { active: false } },
  );
  if (done.modifiedCount !== 1) {
    throw new StockError("This ward request was changed by someone else. Open it again");
  }
  return () => IndentStore.updateOne(filter, { $set: { active: true, items: indent.items } });
}

/** After a return is saved: mark the lines and the money on the original bill. */
async function markReturned(Model, hospitalId, returnBill) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const original = await Model.findOne({
      hospitalId, receiptId: String(returnBill.originalReceiptId), type: "lab-sale",
    }).lean();
    if (!original) return;
    const back = {};
    for (const i of returnBill.items || []) {
      const key = String(i._id || i.name || "");
      back[key] = (back[key] || 0) + 1;
    }
    const items = (original.items || []).map((i) => {
      const key = String(i._id || i.name || "");
      if (i.returned || !back[key]) return i;
      back[key] -= 1;
      return { ...i, returned: true };
    });
    const refunded = round((Number(original.refundAmount) || 0) + (Number(returnBill.refundAmount) || 0));
    const all = items.every((i) => i.returned);
    const saved = await Model.updateOne(
      { _id: original._id, updatedAt: original.updatedAt },
      {
        $set: {
          items,
          ...readyAgain(original.approvals, items),
          refundAmount: refunded,
          ...(all
            ? {
                overallStatus: "Cancelled",
                cancelledAt: new Date(),
                returnReceiptId: returnBill.receiptId,
                ...(refunded > 0 ? { paymentStatus: "Refunded" } : {}),
              }
            : {}),
        },
      },
    );
    if (saved.modifiedCount === 1) return;
  }
  throw new Error("The original bill could not be marked as returned");
}

module.exports = { LAB_SERIES, saleProblem, purchaseProblem, labStockMoves, claimIndent, markReturned };
