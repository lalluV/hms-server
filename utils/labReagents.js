/** Takes the reagents and tubes a finished test uses out of lab stock, once per test. */
const { stockScope } = require("./branchScope");
const { moveStock } = require("./pharmacyStock");
const { round } = require("./billBalance");
const { testsIn } = require("./labResults");

const usable = (batch) =>
  (Number(batch.quantity) || 0) > 0 &&
  !(batch.expiry_date && new Date(batch.expiry_date) < new Date(new Date().setHours(0, 0, 0, 0)));

/** First expiry first; a shortage is reported, never made negative. */
function planBatches(batches = [], needed) {
  let left = needed;
  const lines = [];
  const byExpiry = batches
    .filter(usable)
    .sort((a, b) => (Date.parse(a.expiry_date) || Infinity) - (Date.parse(b.expiry_date) || Infinity));
  for (const batch of byExpiry) {
    if (left <= 0) break;
    const take = Math.min(Number(batch.quantity), left);
    lines.push({ batch, take });
    left = round(left - take);
  }
  return { lines, short: Math.max(left, 0) };
}

async function useReagents(req, receipt) {
  const Receipt = req.tenantDb.model("DiagnosticsReceipt");
  const Stock = req.tenantDb.model("LabInventory");
  const done = (receipt.items || [])
    .filter((item) => !item.returned)
    .flatMap(testsIn)
    .filter((t) => t.resultStatus === "completed");
  if (!done.length) return;
  const ids = done.map((t) => String(t.id || t._id || "")).filter((id) => /^[a-f\d]{24}$/i.test(id));
  const codes = done.map((t) => t.code).filter(Boolean);
  const catalogue = await req.tenantDb.model("Diagnostic")
    .find({ hospitalId: req.hospitalId, $or: [{ code: { $in: codes } }, { _id: { $in: ids } }], "reagents.0": { $exists: true } })
    .select("code name reagents")
    .lean();
  // The branch the test was billed in, whichever branch the technician has chosen.
  const { filter: scope } = await stockScope(req, receipt);
  for (const test of catalogue) {
    // Whoever adds the test's name to the bill first uses the stock; a later correction does not.
    const key = String(test._id);
    const claim = await Receipt.updateOne(
      { _id: receipt._id, reagentsDone: { $ne: key } },
      { $addToSet: { reagentsDone: key } },
      { timestamps: false },
    );
    if (claim.modifiedCount !== 1) continue;
    const used = [];
    for (const reagent of test.reagents) {
      const needed = Number(reagent.quantity) || 0;
      if (!(needed > 0)) continue;
      const entry = { test: test.name, item_code: reagent.item_code, name: reagent.name, quantity: 0, short: needed, cost: 0, at: new Date() };
      const item = await Stock.findOne({ ...scope, item_code: reagent.item_code }).lean();
      const { lines, short } = planBatches(item?.batches, needed);
      if (lines.length) {
        try {
          await moveStock(Stock, scope, lines.map(({ batch, take }) => ({
            item_code: reagent.item_code, name: reagent.name, batch_no: batch.batch_no, quantity: -take,
          })));
          entry.quantity = round(needed - short);
          entry.short = short;
          entry.cost = round(lines.reduce(
            (sum, { batch, take }) => sum + (take * (Number(batch.purchase_price) || 0)) / (Number(batch.pack_size) || 1), 0,
          ));
        } catch (error) {
          console.error("Reagent not deducted:", reagent.item_code, error.message);
        }
      }
      used.push(entry);
    }
    if (used.length) {
      await Receipt.updateOne({ _id: receipt._id }, { $push: { reagentUsage: { $each: used } } }, { timestamps: false });
    }
  }
}

module.exports = { useReagents, planBatches };
