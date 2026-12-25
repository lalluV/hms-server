// A ward indent, sent the way the ward screen sends it (LOCAL e2e server only)
const { call } = require("./pharmacy-load");
(async () => {
  for (const u of ["e2e.nurse", "e2e.doctor"]) {
    const { body } = await call("POST", "/auth/login", { userId: u, password: "Audit#12345" });
    if (!body.token) { console.log(u, body.message); continue; }
    const id = `RCPT-${Date.now()}-7001`;
    const r = await call("POST", "/indent-store", { indentId: id, patientId: "UMR00000001", patientName: "Test Ramesh", patientPhone: "9000011111", type: "pharmacy-Indent", active: true, totalAmount: 0, doctorData: { id: "e2e-Doctor", name: "Dr Test Rao" },
      items: [["PAN40", "Pan 40 Tablet", 10], ["ASCORILS", "Ascoril LS Syrup 100ml", 1], ["INSMIX30", "Human Mixtard 30/70 Injection 10ml", 2]].map(([item_code, description, quantity]) => ({ item_code, description, generic_name: description, quantity })) }, body.token);
    return console.log(u, r.status, r.body.indentId || r.body.message);
  }
})();
