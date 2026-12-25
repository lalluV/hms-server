// Read-only: newest pharmacy bill(s) in the throwaway DB
const { MongoClient } = require("../../node_modules/mongodb");
(async () => { const c = await MongoClient.connect("mongodb://127.0.0.1:27999"); const d = c.db("hms_shared");
  for (const r of await d.collection(process.argv[3] || "pharmacyreceipts").find().sort({ _id: -1 }).limit(Number(process.argv[2]) || 1).toArray()) console.log(JSON.stringify(r, (k, v) => (["patientData", "logo", "hospitalId"].includes(k) ? undefined : v), 1));
  await c.close(); })();
