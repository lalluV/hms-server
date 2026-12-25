// Realistic synthetic pharmacy data for the throwaway DB on 27999 only.
const mongoose = require("../../node_modules/mongoose");
const URL = "mongodb://127.0.0.1:27999";
const MEDS = [
  ["DOLO650", "Paracetamol 650mg", "Dolo 650 Tablet", "15 tablets", "Micro Labs", "Tablet", "30049099"],
  ["AUGM625", "Amoxicillin 500mg + Clavulanic acid 125mg", "Augmentin 625 Duo Tablet", "10 tablets", "GSK", "Tablet", "30041030"],
  ["PAN40", "Pantoprazole 40mg", "Pan 40 Tablet", "15 tablets", "Alkem", "Tablet", "30049039"],
  ["AZITH500", "Azithromycin 500mg", "Azithral 500 Tablet", "5 tablets", "Alembic", "Tablet", "30042099"],
  ["GLYCO500", "Metformin 500mg SR", "Glycomet 500 SR Tablet", "20 tablets", "USV", "Tablet", "30049099"],
  ["TELMA40", "Telmisartan 40mg", "Telma 40 Tablet", "30 tablets", "Glenmark", "Tablet", "30049079"],
  ["ATORVA10", "Atorvastatin 10mg", "Atorva 10 Tablet", "15 tablets", "Zydus", "Tablet", "30049099"],
  ["MONTLC", "Montelukast 10mg + Levocetirizine 5mg", "Montair LC Tablet", "15 tablets", "Cipla", "Tablet", "30049099"],
  ["ORSELEC", "Oral rehydration salts", "Electral Powder Sachet 21.8g", "1 sachet", "FDC", "Sachet", "30049099"],
  ["CEFTR1G", "Ceftriaxone 1g", "Monocef 1g Injection", "1 vial", "Aristo", "Injection", "30042019"],
  ["INSMIX30", "Human insulin 30/70", "Human Mixtard 30/70 Injection 10ml", "1 vial", "Novo Nordisk", "Injection", "30043110"],
  ["ASCORILS", "Ambroxol + Levosalbutamol + Guaifenesin", "Ascoril LS Syrup 100ml", "1 bottle", "Glenmark", "Syrup", "30049099"],
];
(async () => {
  await mongoose.connect(`${URL}/audit_master`, { serverSelectionTimeoutMS: 5000 });
  const Master = require("../../models/MasterMedicine");
  for (const [item_code, generic_name, description, pack, manufacturer, type, hsn_code] of MEDS)
    await Master.updateOne({ item_code }, { $set: { item_code, generic_name, description, pack, manufacturer, type, hsn_code, active: true } }, { upsert: true });
  const db = mongoose.connection.useDb("hms_shared");
  const hospitalId = (await db.collection("pharmacyinventory").findOne()).hospitalId;
  const now = new Date();
  const vendor = (o) => ({ hospitalId, status: "active", createdAt: now, updatedAt: now, ...o });
  for (const v of [
    vendor({ vendorCode: "V-SLM", vendorName: "Sri Lakshmi Medical Agencies", mobile: "9000000101", GST: "37ABCDE1234F1Z5", DLNo: "AP/20B/2021/1001", address: "12-3 Main Road, Vijayawada, Andhra Pradesh" }),
    vendor({ vendorCode: "V-HYD", vendorName: "Deccan Pharma Distributors", mobile: "9000000102", GST: "36FGHIJ5678K1Z2", DLNo: "TS/21B/2020/2002", address: "Plot 9, Koti, Hyderabad, Telangana" }),
  ]) await db.collection("vendors").updateOne({ hospitalId, vendorCode: v.vendorCode }, { $setOnInsert: v }, { upsert: true });
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const mm = await Master.findOne({ item_code: "MONTLC" }).lean();
  // Expired and soon-to-expire batches cannot be typed in on the purchase form.
  await db.collection("pharmacyinventory").updateOne({ hospitalId, item_code: "MONTLC" }, { $setOnInsert: { hospitalId, medicineId: mm._id, item_code: "MONTLC", generic_name: mm.generic_name, description: mm.description, manufacturer: mm.manufacturer, pack: mm.pack, type: mm.type, active: true, orderingNumber: 0, createdAt: now, updatedAt: now,
    batches: [{ batch_no: "ML2301", expiry_date: day(-40), quantity: 30, pack_size: 15, mrp: 210, purchase_price: 147, gst_rate: 5 }, { batch_no: "ML2409", expiry_date: day(45), quantity: 45, pack_size: 15, mrp: 214.5, purchase_price: 150, gst_rate: 5 }] } }, { upsert: true });
  console.log("vendors", await db.collection("vendors").countDocuments(), "master", await Master.countDocuments());
  await mongoose.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
