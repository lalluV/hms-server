/**
 * Cancelling a consultation or service bill. The bill stays on record with who
 * cancelled it and why; everything the patient paid on it is given back.
 */
const mongoose = require("mongoose");
const { PAYMENT_METHODS } = require("./accountsBook");
const { moneyReceived } = require("./stayCharges");
const { staffName } = require("./staffName");
const { releaseOrders } = require("./serviceBills");

const refuse = (status, message) => Object.assign(new Error(message), { status });
const text = (value) => String(value ?? "").trim();

/** The doctor has recorded nothing on this visit yet. */
const untouched = (visit) =>
  !visit.medicineData?.length &&
  !visit.diagnosticData?.length &&
  !text(visit.provisionalDiagnosis) &&
  !(visit.doctorNotes || []).some((note) => text(typeof note === "string" ? note : note?.content));

/** Takes a patient who will not be seen out of the doctor's queue. */
async function leaveQueue(req, bill) {
  if (!bill.prescriptionId) return false;
  const Prescription = req.tenantDb.model("Prescription");
  const mine = { hospitalId: req.hospitalId, prescriptionId: bill.prescriptionId };
  const [visit, otherBill] = await Promise.all([
    Prescription.findOne(mine).lean(),
    req.tenantDb.model("Consultation").exists({ ...mine, cancelledAt: null }),
  ]);
  if (!visit || otherBill || !untouched(visit)) return false;
  await Prescription.updateOne({ _id: visit._id }, { $set: { queueRemovedAt: new Date() } });
  return true;
}

/** Express handler. `kind` is "consultation" or "action". */
const cancelBill = (kind) => async (req, res) => {
  try {
    const Model = req.tenantDb.model(kind === "consultation" ? "Consultation" : "Action");
    const id = String(req.params.id);
    const reason = text(req.body?.reason).slice(0, 300);
    const bill = await Model.findOne({
      ...(mongoose.Types.ObjectId.isValid(id) ? { _id: id } : { receiptId: id }),
      hospitalId: req.hospitalId,
    }).lean();
    if (!bill) throw refuse(404, "Bill not found");
    if (bill.cancelledAt) throw refuse(409, "This bill is already cancelled");
    if (!reason) throw refuse(400, "Write why the bill is cancelled");
    if (/insurance/i.test(`${bill.paymentStatus} ${bill.paymentType}`)) {
      throw refuse(409, "This bill was sent to insurance. Settle it in Insurance first");
    }
    if (
      bill.admissionId &&
      (await req.tenantDb.model("AdvanceReceipt").exists({
        hospitalId: req.hospitalId, receiptType: "Final Bill", admissionId: String(bill.admissionId),
      }))
    ) {
      throw refuse(409, "This bill is already part of the patient's final bill");
    }
    const refund = moneyReceived(kind, bill);
    const method = req.body?.method;
    if (refund > 0 && !PAYMENT_METHODS.includes(method)) {
      throw refuse(400, "Choose how the money was given back");
    }

    const cancelledAt = new Date();
    // Matches only if nobody paid or cancelled it in the meantime.
    const updated = await Model.findOneAndUpdate(
      {
        _id: bill._id, cancelledAt: null, paymentStatus: bill.paymentStatus ?? null,
        [`payments.${(bill.payments || []).length}`]: { $exists: false },
      },
      {
        $set: {
          cancelledAt,
          paymentStatus: refund > 0 ? "Refunded" : "Cancelled",
          cancellation: {
            reason, refund, ...(refund > 0 ? { method } : {}),
            by: await staffName(req), statusBefore: bill.paymentStatus || "",
          },
        },
      },
      { new: true },
    ).lean();
    if (!updated) throw refuse(409, "This bill was just changed by someone else. Reload and try again");
    const removedFromQueue = kind === "consultation" ? await leaveQueue(req, bill) : false;
    if (kind === "action") await releaseOrders(req.tenantDb, req.hospitalId, bill._id);
    res.json({ bill: updated, refund, removedFromQueue });
  } catch (error) {
    if (!error.status) console.error("Cancel bill:", error.message);
    res.status(error.status || 500).json({ message: error.status ? error.message : "The bill could not be cancelled. Try again." });
  }
};

module.exports = { cancelBill };
