/** A patient and a priced service, so a test can send a bill the server accepts. */
async function serviceReady(H, { patients = [], services = [] }) {
  for (const UMRNo of patients) {
    if (await H.db.model("Patient").exists({ hospitalId: H.h._id, UMRNo })) continue;
    await H.db.model("Patient").create({ hospitalId: H.h._id, UMRNo, name: `Synthetic ${UMRNo}`, phone: "9000000000", age: "30", gender: "Male" });
  }
  for (const [service_code, name, rate] of services) {
    if (await H.db.model("NurseDesc").exists({ hospitalId: H.h._id, service_code })) continue;
    await H.db.model("NurseDesc").create({ hospitalId: H.h._id, service_code, name, rate, category: "Services" });
  }
}
module.exports = { serviceReady };
