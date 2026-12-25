/** Why a bill's amounts cannot be right, or null. Missing amounts are allowed. */
function amountProblem(bill = {}) {
  const below = (value) => value !== undefined && value !== null && Number(value) < 0;
  if (["totalAmount", "baseTotalAmount", "discount"].some((key) => below(bill[key]))) {
    return "Bill amounts cannot be negative";
  }
  for (const item of Array.isArray(bill.items) ? bill.items : []) {
    if (["rate", "charges", "price", "amount", "quantity"].some((key) => below(item?.[key]))) {
      return `The amount of ${item.name || "an item"} cannot be negative`;
    }
  }
  if (Object.values(bill.paymentSplit || {}).some(below)) return "Payments cannot be negative";
  return null;
}

/** What an edit may change: not the owner, who raised it, or money recorded by accounts,
 * or a cancellation. */
function editable({ _id, hospitalId, modifiedBy, payments, cancelledAt, cancellation, ...rest } = {}) {
  return rest;
}

module.exports = { amountProblem, editable };
