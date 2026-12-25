/** What is still owed on a pharmacy sale (by the customer) or purchase (to the supplier). */
const round = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

const paidLater = (bill) => (bill.payments || []).reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

function outstanding(bill) {
  if (!bill || !["pharmacy-sale", "pharmacy-purchase", "lab-purchase"].includes(bill.type)) return 0;
  if (!bill.paymentStatus || bill.paymentStatus === "Paid") return 0;
  // A purchase can be part paid when it is entered; `due` is what was left then.
  const hasDue = bill.type !== "pharmacy-sale" && bill.due !== undefined && bill.due !== null && bill.due !== "";
  const owed = Number(hasDue ? bill.due : bill.totalAmount) || 0;
  return Math.max(round(owed - (Number(bill.returnedAmount) || 0) - paidLater(bill)), 0);
}

/** A sale or return after its discount. Keep in step with hms/src/helpers/pharmacyCharges.js. */
function pharmacyNet(bill) {
  if (Number(bill?.totalAmount) > 0) return round(bill.totalAmount);
  const gross = (bill?.items || [])
    .flatMap((item) => item?.batches || [])
    .reduce((sum, b) => sum + (Number(b.bill_amount) || (Number(b.mrp) || 0) * (Number(b.quantity) || 0)), 0);
  return Math.max(round(gross - (Number(bill?.discount) || 0)), 0);
}

module.exports = { outstanding, paidLater, pharmacyNet, round };
