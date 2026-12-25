// Read-only look at the throwaway DB on 27999: node peek.js <collection> <json filter> <fields>
const { MongoClient } = require("../../node_modules/mongodb");
(async () => { const c = await MongoClient.connect("mongodb://127.0.0.1:27999", { serverSelectionTimeoutMS: 5000 });
  for (const d of (await c.db().admin().listDatabases()).databases) { if (["admin", "local", "config"].includes(d.name)) continue;
    const r = await c.db(d.name).collection(process.argv[2]).find(JSON.parse(process.argv[3] || "{}")).limit(8).toArray();
    if (r.length) console.log(d.name, JSON.stringify(r.map((x) => Object.fromEntries((process.argv[4] || "").split(",").map((k) => [k, x[k]]))))); }
  await c.close(); })();
