// Adds two master medicines to the throwaway DB on 27999 only.
const mongoose = require("../../node_modules/mongoose");
(async () => {
  await mongoose.connect("mongodb://127.0.0.1:27999/audit_master", { serverSelectionTimeoutMS: 5000 });
  const M = require("../../models/MasterMedicine"); const Model = M.modelName ? M : mongoose.model("MasterMedicine");
  for (const [item_code, generic_name] of [["E2E-MM1", "Cetirizine 10mg"], ["E2E-MM2", "Metformin 500mg"]])
    await Model.updateOne({ item_code }, { $set: { item_code, generic_name, description: `${generic_name} Tablet`, generic_name2: generic_name, pack: "10", manufacturer: "Acme", type: "Tablet", active: true } }, { upsert: true });
  console.log("seeded", await Model.countDocuments()); await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
