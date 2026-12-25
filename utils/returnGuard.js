/**
 * Stops the same bill being returned more than was on it.
 *
 * The running total per line is kept on the ORIGINAL bill and updated with a
 * version check, so two simultaneous returns cannot both pass.
 */

class ReturnError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

// Keys become object field names in MongoDB, so strip "." and a leading "$".
const lineKey = (code, batch) =>
  `${code ?? ""}|${batch ?? ""}`.replace(/[.$]/g, "_");

function addQty(map, code, batch, qty) {
  const n = Number(qty);
  if (!Number.isFinite(n) || n < 0) throw new ReturnError("Return quantity is invalid", 400);
  if (n === 0) return;
  const key = lineKey(code, batch);
  map[key] = (map[key] || 0) + n;
}

/** Pharmacy sale bills: items[].batches[].quantity */
function saleLines(items = []) {
  const map = {};
  for (const item of items) {
    for (const batch of item?.batches || []) {
      addQty(map, item.item_code, batch.batch_no, batch.quantity);
    }
  }
  return map;
}

/** Purchase bills (pharmacy and lab): items[].totalQty per batch */
function purchaseLines(items = []) {
  const map = {};
  for (const item of items) {
    addQty(map, item?.itemId, item?.batchNo, item?.totalQty ?? item?.quantity);
  }
  return map;
}

/** Lab sale bills: every listed test or package counts once. */
function testLines(items = []) {
  const map = {};
  for (const item of items) addQty(map, item?._id || item?.name, "", 1);
  return map;
}

/**
 * Reserves the quantities on the original bill. Returns an undo function to call
 * if the return bill itself then fails to save.
 */
async function claimReturn({ Model, hospitalId, originalReceiptId, originalType, items, toLines, amount = 0 }) {
  if (!originalReceiptId) {
    throw new ReturnError("Choose the original bill before returning items", 400);
  }
  const returning = toLines(items);
  if (!Object.keys(returning).length) throw new ReturnError("Nothing to return", 400);

  const filter = { hospitalId, receiptId: String(originalReceiptId), type: originalType };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const original = await Model.findOne(filter).lean();
    if (!original) throw new ReturnError("Original bill not found", 404);

    const sold = toLines(original.items);
    const returned = { ...(original.returnedQty || {}) };
    for (const [key, qty] of Object.entries(returning)) {
      const left = (sold[key] || 0) - (returned[key] || 0);
      if (qty > left + 1e-9) {
        const [code, batch] = key.split("|");
        throw new ReturnError(
          `Cannot return ${qty} of ${code}${batch ? ` (batch ${batch})` : ""}: only ${Math.max(left, 0)} left to return on this bill`,
        );
      }
      returned[key] = (returned[key] || 0) + qty;
    }

    const money = Math.max(Number(amount) || 0, 0);
    const refunded = (Number(original.returnedAmount) || 0) + money;
    const billed = Number(original.totalAmount);
    if (Number.isFinite(billed) && billed > 0 && refunded > billed + 1) {
      throw new ReturnError(`Refund is more than the bill: only ${Math.max(billed - refunded + money, 0)} left to refund`, 400);
    }

    const version = original.returnVersion || 0;
    const result = await Model.updateOne(
      { _id: original._id, returnVersion: version ? version : { $in: [null, 0] } },
      { $set: { returnedQty: returned, returnedAmount: refunded, returnVersion: version + 1 } },
    );
    if (result.modifiedCount === 1) {
      return async () => {
        const inc = {};
        for (const [key, qty] of Object.entries(returning)) inc[`returnedQty.${key}`] = -qty;
        await Model.updateOne(
          { _id: original._id },
          { $inc: { ...inc, returnedAmount: -money, returnVersion: 1 } },
        );
      };
    }
  }
  throw new ReturnError("This bill was changed by someone else. Try again");
}

module.exports = { claimReturn, saleLines, purchaseLines, testLines, ReturnError };
