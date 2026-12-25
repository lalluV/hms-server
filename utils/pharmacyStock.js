/**
 * Takes sold units out of pharmacy stock, batch by batch, on the server.
 * Only the named batches change; every other batch is left exactly as it was.
 */

class StockError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

const MAX_TRIES = 25;

/** Counters selling the same medicine at once take turns instead of failing. */
const pause = (attempt) =>
  attempt ? new Promise((done) => setTimeout(done, Math.random() * Math.min(10 * attempt, 100))) : null;

function isExpired(expiry) {
  if (!expiry) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return new Date(expiry) < today;
}

/** Returns a new batch list with `lines` removed, or throws. */
function takeFromBatches(batches, lines, label) {
  const next = batches.map((b) => ({ ...b }));
  for (const line of lines) {
    let remaining = Number(line.quantity);
    if (!Number.isFinite(remaining) || remaining < 0) {
      throw new StockError(`Invalid quantity for ${label}`, 400);
    }
    for (const batch of next) {
      if (!remaining) break;
      if (batch.batch_no !== line.batch_no || isExpired(batch.expiry_date)) continue;
      const take = Math.min(Number(batch.quantity) || 0, remaining);
      if (take <= 0) continue;
      batch.quantity = Number(batch.quantity) - take;
      remaining -= take;
    }
    if (remaining > 0) {
      throw new StockError(`Not enough stock of ${label} in batch ${line.batch_no}`);
    }
  }
  return next;
}

async function changeItem(Model, scope, itemCode, change) {
  for (let attempt = 0; attempt < MAX_TRIES; attempt += 1) {
    await pause(attempt);
    const doc = await Model.findOne({ ...scope, item_code: itemCode }).lean();
    if (!doc) throw new StockError(`Item not found: ${itemCode}`, 404);
    const batches = change(doc.batches || []);
    // Matches only if nobody else changed the stock since it was read.
    const result = await Model.updateOne({ _id: doc._id, batches: doc.batches }, { $set: { batches } });
    if (result.matchedCount === 1) return { ...doc, batches };
  }
  throw new StockError("Stock changed while saving. Try again");
}

/** All items succeed or none do. `scope` is the hospital and branch filter. `items`: [{ item_code, batches: [{ batch_no, quantity }] }] */
async function deductStock(Model, scope, items) {
  if (!Array.isArray(items) || !items.length) throw new StockError("Nothing to deduct", 400);
  const done = [];
  try {
    const updated = [];
    for (const item of items) {
      const lines = item.batches || [];
      updated.push(
        await changeItem(Model, scope, item.item_code, (batches) =>
          takeFromBatches(batches, lines, item.item_code),
        ),
      );
      done.push(item);
    }
    return updated;
  } catch (error) {
    for (const item of done) {
      await changeItem(Model, scope, item.item_code, (batches) => {
        const next = batches.map((b) => ({ ...b }));
        for (const line of item.batches || []) {
          const batch = next.find((b) => b.batch_no === line.batch_no && !isExpired(b.expiry_date));
          if (batch) batch.quantity = Number(batch.quantity) + Number(line.quantity);
        }
        return next;
      });
    }
    throw error;
  }
}

const EPS = 1e-9;

/** Applies one signed change to a batch list. Adding to an unknown batch creates it. */
function moveInBatches(batches, move) {
  const next = batches.map((b) => ({ ...b }));
  const label = move.name || move.item_code;
  const change = Number(move.quantity);
  if (!Number.isFinite(change)) throw new StockError(`Invalid quantity for ${label}`, 400);
  const same = (b) => String(b.batch_no ?? "") === String(move.batch_no ?? "");

  if (change >= 0) {
    const batch = next.find(same);
    if (batch) {
      batch.quantity = (Number(batch.quantity) || 0) + change;
      // A new purchase of the same batch brings its latest prices.
      if (move.updatePrices) Object.assign(batch, move.batch);
    } else {
      if (!move.batch) throw new StockError(`Batch ${move.batch_no || "(blank)"} of ${label} not found`, 404);
      next.push({ ...move.batch, batch_no: move.batch_no, quantity: change });
    }
    return next;
  }

  let remaining = -change;
  let available = 0;
  for (const batch of next.filter(same)) {
    if (!move.allowExpired && isExpired(batch.expiry_date)) {
      throw new StockError(`Batch ${move.batch_no} of ${label} has expired`);
    }
    const have = Math.max(Number(batch.quantity) || 0, 0);
    available += have;
    const take = Math.min(have, remaining);
    batch.quantity = have - take;
    remaining -= take;
  }
  if (remaining > EPS) {
    throw new StockError(`Only ${available} of ${label} (batch ${move.batch_no || "-"}) left in stock`);
  }
  return next;
}

/**
 * Moves stock for a whole bill: every line succeeds or nothing changes.
 * `scope` is the hospital (and branch) filter, `where` is added to "not enough stock" answers.
 * Returns an undo function.
 * moves: [{ item_code, name, batch_no, quantity (+/-), allowExpired, updatePrices, batch, create }]
 */
async function moveStock(Model, scope, moves, where = "") {
  const lines = moves.filter((m) => Number(m.quantity) !== 0);
  if (!lines.length) throw new StockError("Enter a quantity for at least one item", 400);

  const apply = async (move) => {
    for (let attempt = 0; attempt < MAX_TRIES; attempt += 1) {
      await pause(attempt);
      const doc = await Model.findOne({ ...scope, item_code: move.item_code }).lean();
      if (!doc) {
        if (!(move.create && move.quantity > 0)) {
          throw new StockError(`Item not found: ${move.name || move.item_code}`, 404);
        }
        await Model.create({ ...move.create, hospitalId: scope.hospitalId, item_code: move.item_code, batches: [] });
        continue;
      }
      const batches = moveInBatches(doc.batches || [], move);
      // Matches only if nobody else changed the stock since it was read.
      const result = await Model.updateOne(
        { _id: doc._id, batches: doc.batches || [] },
        { $set: { batches, ...(doc.active === false && move.quantity > 0 ? { active: true } : {}) } },
      );
      if (result.matchedCount === 1) return;
    }
    throw new StockError("Stock changed while saving. Try again");
  };

  const done = [];
  const undo = async () => {
    for (const move of done.splice(0).reverse()) {
      await apply({ ...move, quantity: -Number(move.quantity), allowExpired: true, updatePrices: false });
    }
  };
  try {
    for (const move of lines) {
      await apply(move);
      done.push(move);
    }
  } catch (error) {
    await undo();
    if (where && error instanceof StockError && /not found|left in stock/i.test(error.message)) error.message += where;
    throw error;
  }
  return undo;
}

/** The stock changes a saved bill stands for. */
function stockMovesFor(bill) {
  const items = bill.items || [];
  const perBatch = (sign, extra = {}) =>
    items.flatMap((item) =>
      (item.batches || []).map((b) => ({
        item_code: item.item_code,
        name: item.description || item.item_code,
        batch_no: b.batch_no,
        quantity: sign * Number(b.quantity),
        ...extra,
      })),
    );

  switch (bill.type) {
    case "pharmacy-sale":
      return perBatch(-1);
    case "internal-transfors-receipt":
      return perBatch(-1, { allowExpired: true });
    case "pharmacy-sale-return":
      return items.flatMap((item) =>
        (item.batches || []).map((b) => {
          const pack = Number(b.pack_size) || 1;
          return {
            item_code: item.item_code,
            name: item.description || item.item_code,
            batch_no: b.batch_no,
            quantity: Number(b.quantity),
            // Bills hold prices per unit; stock holds them per pack.
            batch: {
              expiry_date: b.expiry_date,
              pack_size: pack,
              mrp: (Number(b.mrp) || 0) * pack,
              purchase_price: (Number(b.purchase_price) || 0) * pack,
              ...(b.gst_rate !== undefined ? { gst_rate: b.gst_rate } : {}),
            },
          };
        }),
      );
    case "pharmacy-purchase":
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
        },
        create: { generic_name: i.itemDesc, description: i.itemDesc, hsn_code: i.hsnCode, active: true },
      }));
    case "pharmacy-purchase-return":
      return items.map((i) => ({
        item_code: i.itemId,
        name: i.itemDesc || i.itemId,
        batch_no: i.batchNo,
        quantity: -Number(i.totalQty),
        allowExpired: true,
      }));
    default:
      return null;
  }
}

module.exports = { deductStock, takeFromBatches, moveStock, stockMovesFor, StockError };
