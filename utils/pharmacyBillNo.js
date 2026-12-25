const { localYmd } = require("./localDate");
const { acrossBranches } = require("./tenantContext");

/** Each kind of bill has its own series, e.g. PH-2627-00001. */
const SERIES = {
  "pharmacy-sale": "PH",
  "pharmacy-sale-return": "PHR",
  "pharmacy-purchase": "PP",
  "pharmacy-purchase-return": "PPR",
  "internal-transfors-receipt": "PT",
};

/** GST year, 1 April to 31 March: "2627". */
function financialYear(date = new Date()) {
  const [year, month] = localYmd(date).split("-").map(Number);
  const start = month >= 4 ? year : year - 1;
  const two = (n) => String(n % 100).padStart(2, "0");
  return `${two(start)}${two(start + 1)}`;
}

async function take(Counter, _id) {
  const next = () =>
    Counter.findByIdAndUpdate(_id, { $inc: { seq: 1 } }, { new: true, upsert: true });
  try {
    return (await next()).seq;
  } catch (error) {
    // Two first bills of the year can both try to start the series.
    if (error.code !== 11000) throw error;
    return (await next()).seq;
  }
}

/**
 * Save a bill under the next number of its series. A number whose bill could
 * not be saved is handed back, so the series stays without gaps.
 */
async function saveNumbered(tenantDb, receipt, date = new Date(), series = {}) {
  const { prefix: letters = SERIES[receipt.type], counter = "pharmacy-bill", field = "receiptId" } = series;
  const Counter = tenantDb.model("Counter");
  const prefix = `${letters}-${financialYear(date)}-`;
  const _id = `${counter}:${receipt.hospitalId}:${prefix}`;
  for (let attempt = 0; ; attempt += 1) {
    const seq = await take(Counter, _id);
    receipt[field] = prefix + String(seq).padStart(5, "0");
    try {
      return await receipt.save();
    } catch (error) {
      if (error.code === 11000 && error.keyPattern?.[field] && attempt < 3) {
        // The counter is behind the bills (a restored database): catch up.
        const last = await acrossBranches(() => receipt.constructor
          .findOne({ hospitalId: receipt.hospitalId, [field]: { $regex: `^${prefix}\\d{5,}$` } })
          .sort({ [field]: -1 })
          // By value, so 100000 comes after 99999.
          .collation({ locale: "en", numericOrdering: true })
          .lean());
        const reached = Number(last?.[field].slice(prefix.length)) || 0;
        await Counter.updateOne({ _id }, { $max: { seq: reached } });
        continue;
      }
      await Counter.updateOne({ _id, seq }, { $inc: { seq: -1 } });
      throw error;
    }
  }
}

module.exports = { SERIES, financialYear, saveNumbered };
