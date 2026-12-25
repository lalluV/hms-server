// Read-only dump from the throwaway DB on 27999: node dump.js <collection> <json filter> [chars]
const { MongoClient } = require("../../node_modules/mongodb");
(async () => { const c = await MongoClient.connect("mongodb://127.0.0.1:27999");
  const r = await c.db("hms_shared").collection(process.argv[2]).find(JSON.parse(process.argv[3] || "{}")).sort({ _id: -1 }).limit(3).toArray();
  console.log(JSON.stringify(r).slice(0, +process.argv[4] || 900)); await c.close(); })();
