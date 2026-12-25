/**
 * Saving advance receipts and the final bill of a stay. Used both by the
 * advance receipts route and by discharge, so the same checks always apply.
 */
const { calculateBillBreakdown } = require("./insuranceCalculation");
const { receivedForStay } = require("./stayCharges");
const { filterReceiptsForEvent } = require("./visitReceiptScope");

const num = (v) => Number(v) || 0;
const round = (v) => Math.round(v * 100) / 100;
const isFinalBill = (body) => body?.receiptType === "Final Bill";

/** Why a receipt cannot be saved, or null. A negative final bill is a refund. */
function billProblem(body) {
  const discount = Number(body.discount || 0);
  const insurance = Number(body.insurance || 0);
  const total = Number(body.totalBill || 0);
  const amount = Number(body.advanceAmount);
  if (!(discount >= 0) || !(insurance >= 0)) {
    return "Discount and insurance must be zero or more";
  }
  if ((total > 0 || isFinalBill(body)) && discount + insurance > total + 1) {
    return "Discount and insurance are more than the bill";
  }
  if (!Number.isFinite(amount)) return "Enter a valid amount";
  if (!isFinalBill(body)) return amount > 0 ? null : "Enter an amount more than zero";
  if (amount < 0) {
    const overpaid = num(body.totalPaid) - (total - discount - insurance);
    if (-amount > overpaid + 1) return "The refund is more than the patient has paid extra";
  }
  return null;
}

/** The final bill already saved for a stay, if any. */
const findFinalBill = (tenantDb, hospitalId, admissionId) =>
  tenantDb.model("AdvanceReceipt").findOne({
    hospitalId,
    receiptType: "Final Bill",
    admissionId: String(admissionId),
  });

/** Save an advance or final bill. Returns the existing final bill if a stay has one. */
async function saveReceipt({ tenantDb, hospitalId, user, body: sent }) {
  const AdvanceReceipt = tenantDb.model("AdvanceReceipt");
  const body = { ...sent };
  delete body.billNumber;
  delete body.insurancePayments;

  // The cashier is whoever is signed in, not whatever the screen sent.
  if (user) {
    body.modifiedBy = [
      {
        user: user.name || user.username || String(user.userId || ""),
        type: user.type,
        modifiedTime: new Date().toISOString(),
      },
    ];
  }

  const isFinal = isFinalBill(body);
  if (isFinal && body.admissionId) {
    const saved = await findFinalBill(tenantDb, hospitalId, body.admissionId);
    if (saved) return { receipt: saved, existing: true };
    // One number per stay, so two people billing together cannot both save.
    body.receiptId = `FINAL-${body.admissionId}`;
  }
  // A retry of a receipt that did save must not use up another number.
  const sentBefore =
    body.receiptId && (await AdvanceReceipt.findOne({ hospitalId, receiptId: body.receiptId }));
  if (sentBefore) return { receipt: sentBefore, existing: true };

  const year = new Date().getFullYear();
  const counter = await tenantDb.model("Counter").findByIdAndUpdate(
    `${isFinal ? "bill" : "advance"}:${hospitalId}:${year}`,
    { $inc: { seq: 1 } },
    { new: true, upsert: true },
  );
  body.billNumber = `${isFinal ? "BILL" : "ADV"}-${year}-${String(counter.seq).padStart(5, "0")}`;

  let receipt;
  try {
    receipt = await new AdvanceReceipt({ ...body, hospitalId }).save();
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const saved = await AdvanceReceipt.findOne({ hospitalId, receiptId: body.receiptId });
    if (!saved) throw error;
    return { receipt: saved, existing: true };
  }

  // The final bill collects what was still due on this stay.
  if (isFinal && body.admissionId) {
    for (const [name, type] of [
      ["DiagnosticsReceipt", "lab-sale"],
      ["PharmacyReceipt", "pharmacy-sale"],
    ]) {
      await tenantDb.model(name).updateMany(
        {
          hospitalId,
          admissionId: String(body.admissionId),
          type,
          // Bills of an insured stay wait for the insurer until now.
          paymentStatus: { $in: ["Due", "Pending Insurance Payment"] },
        },
        { $set: { paymentStatus: "Paid" } },
      );
    }
  }
  return { receipt, existing: false };
}

/** What a stay costs and what has been received for it, if it ends on `dischargeDate`. */
async function stayMoney({ tenantDb, hospitalId, stay, dischargeDate }) {
  const own = { hospitalId, patientId: stay.UMRNo };
  const [consultations, actions, diagnostics, pharmacy, advances] = await Promise.all(
    ["Consultation", "Action", "DiagnosticsReceipt", "PharmacyReceipt", "AdvanceReceipt"].map(
      async (name) => filterReceiptsForEvent(await tenantDb.model(name).find(own).lean(), stay),
    ),
  );
  const parts = calculateBillBreakdown(
    { UMRNo: stay.UMRNo, transfers: stay.transfers || [], active: false, patient_status: "Discharged", dischargeDate },
    consultations,
    actions,
    diagnostics,
    pharmacy,
  );
  const received = receivedForStay({ consultations, actions, diagnostics, pharmacy, advances });
  return {
    total: round(Object.values(parts).reduce((sum, v) => sum + num(v), 0)),
    received: round(received.advances + received.bills),
  };
}

module.exports = { billProblem, findFinalBill, saveReceipt, stayMoney };
