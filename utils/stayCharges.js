/**
 * What consultation, lab, service and procedure bills add to a patient's bill,
 * and the money already received for a stay or visit.
 * Keep in step with hms/src/helpers/stayCharges.js and pharmacyCharges.js.
 */
const dayjs = require("dayjs");
const { pharmacyNet, paidLater, round } = require("./billBalance");

const num = (v) => Number(v) || 0;
const items = (bill) => bill?.items || [];
const isReturn = (bill) => bill?.type === "lab-sale-return";

const LINE = {
  consultation: (item) => num(item.charges) * (num(item.quantity) || 1),
  action: (item) => num(item.rate) * (num(item.quantity) || 1),
  lab: (item) => num(item.price),
};

/** A cancelled bill charges nothing, and what was paid on it was given back. */
const gross = (kind, bill, keep = () => true) =>
  bill?.cancelledAt ? 0 : items(bill).filter(keep).reduce((sum, item) => sum + LINE[kind](item), 0);

/** The part of each line still charged once the bill's discount is shared over it. */
function chargedShare(kind, bill, bills = []) {
  const total = gross(kind, bill);
  if (total <= 0) return 1;
  if (isReturn(bill)) {
    // A paid test is returned at what was refunded; an unpaid or part-paid one
    // at its billed price.
    const original = bills.find(
      (b) => !isReturn(b) && b.receiptId === bill.originalReceiptId,
    );
    const partPaid = original?.payments?.length && original.paymentStatus !== "Paid";
    if (num(bill.refundAmount) > 0 && !partPaid) return num(bill.refundAmount) / total;
    return original ? chargedShare(kind, original) : 1;
  }
  const discount = Math.min(Math.max(num(bill.discount), 0), total);
  return (total - discount) / total;
}

/** Charges after discounts and returns. `keep` picks lines, e.g. only procedures. */
const chargesTotal = (kind, bills, keep) =>
  round(
    (bills || []).reduce(
      (sum, bill) => sum + (isReturn(bill) ? -1 : 1) * gross(kind, bill, keep) * chargedShare(kind, bill, bills),
      0,
    ),
  );

/** Money received for one bill; negative when a test was refunded. */
function moneyReceived(kind, bill, bills = []) {
  if (isReturn(bill)) return -round(num(bill.refundAmount));
  const status = bill?.paymentStatus;
  const collectedLater = Boolean(bill?.payments?.length);
  // A bill returned in full after it was paid is marked "Refunded".
  if (status !== "Paid" && (status !== "Refunded" || collectedLater)) {
    return round(paidLater(bill || {}));
  }
  return round(gross(kind, bill) * chargedShare(kind, bill, bills));
}

/** The same for a pharmacy bill, where a return may only reduce an unpaid bill. */
function pharmacyReceived(bill, bills = []) {
  if (bill.type === "pharmacy-sale-return") return -round(Math.max(pharmacyNet(bill) - num(bill.setOff), 0));
  if (bill.type !== "pharmacy-sale") return 0;
  if (bill.paymentStatus !== "Paid") return round(paidLater(bill));
  const setOff = bills
    .filter((b) => b.type === "pharmacy-sale-return" && b.originalReceiptId === bill.receiptId)
    .reduce((sum, b) => sum + num(b.setOff), 0);
  return round(Math.max(pharmacyNet(bill) - setOff, 0));
}

/** { advances, bills }: deposits, and money taken directly on bills, up to `endDate`. */
function receivedForStay({ consultations, actions, diagnostics, pharmacy, advances }, endDate = new Date()) {
  const end = dayjs(endDate);
  const inPeriod = (r) => dayjs(r.createdAt).isBefore(end) || dayjs(r.createdAt).isSame(end, "day");
  const deposits = (advances || []).filter(
    (r) => inPeriod(r) && String(r.paymentStatus || "Paid").toLowerCase() !== "due",
  );
  // The final bill settles every unpaid bill, so it already holds all money before it.
  const finalBill = deposits.find((r) => r.receiptType === "Final Bill");
  const counts = (r) => inPeriod(r) && (!finalBill || new Date(r.createdAt) > new Date(finalBill.createdAt));
  const add = (rows, amount) => (rows || []).filter(counts).reduce((sum, r) => sum + amount(r), 0);
  return {
    advances: round(
      add(deposits, (r) => num(r.advanceAmount)) +
        (finalBill ? num(finalBill.totalPaid) + num(finalBill.advanceAmount) : 0),
    ),
    bills: round(
      add(consultations, (r) => moneyReceived("consultation", r)) +
        add(actions, (r) => moneyReceived("action", r)) +
        add(diagnostics, (r) => moneyReceived("lab", r, diagnostics)) +
        add(pharmacy, (r) => pharmacyReceived(r, pharmacy)),
    ),
  };
}

module.exports = { chargedShare, chargesTotal, moneyReceived, receivedForStay };
