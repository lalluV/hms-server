// Read-only: pharmacy stock and return bills in the throwaway DB
const { MongoClient } = require("../../node_modules/mongodb");
(async () => { const c = await MongoClient.connect("mongodb://127.0.0.1:27999"); const d = c.db("hms_shared");
  for (const i of await d.collection("pharmacyinventory").find().toArray()) console.log(i.item_code, (i.batches || []).map((b) => b.batch_no + "=" + b.quantity).join(","));
  for (const r of await d.collection("pharmacyreceipts").find({ type: /sale/ }).toArray()) console.log(r.receiptId.slice(-4), r.type, r.originalReceiptId?.slice(-4) || "", JSON.stringify(r.returnedQty || ""));
  await c.close(); })();
