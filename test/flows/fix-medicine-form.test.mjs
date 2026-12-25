// "Inj ..." saved as Tablet must not print as a tablet; insulin is always in units.
import assert from "node:assert/strict";
import {
  formatMedicinePrintName as title, getMedicineHowToTake as how, getMedicineForm as form,
  isInsulinMedicine as insulin, withMedicineName, withMedicineType, getQuantityWord as word, needsInjectionUnit as asks, dosagesFromEditedLine as edited,
} from "../../../hms/src/helpers/prescriptionDose.js";
const night = (amount, extra = {}) => [{ time: "Night", amount, ...extra }];
const med = (name, type, amount, extra = {}) => ({ name, type, dosages: night(amount), duration: "5 days", ...extra });

for (const type of ["Tablet", "", undefined, "Injection", "Other"]) {
  assert.equal(title(med("Inj Lantus", type, 14)), "Inj Lantus", String(type));
  assert.equal(how(med("Inj Lantus", type, 14)), "Inject 14 units at night after food for 5 days", String(type));
}
assert.equal(title(med("Lantus", "Tablet", 14)), "Inj Lantus");
assert.equal(how(med("Mixtard 30/70", "Injection", 2)), "Inject 2 units at night after food for 5 days");
assert.equal(how(med("Lantus", "Injection", 1)), "Inject 1 unit at night after food for 5 days");
assert.equal(how({ ...med("Lantus", "Injection", 10), dosages: night(10, { unit: "IU" }) }), "Inject 10 units at night after food for 5 days");
assert.equal(how(med("Inj Monocef", "Tablet", 1)), "Inject 1 injection at night after food for 5 days");
assert.equal(title(med("Syp Ascoril", "Tablet", 5)), "Syp Ascoril");

// Everything else reads as before.
assert.equal(how(med("Metformin 500", "Tablet", 1)), "Take 1 tablet at night after food for 5 days");
assert.equal(title(med("Captopril", "Tablet", 1)), "Tab Captopril");
assert.equal(title(med("Tab Dolo", "Tablet", 1)), "Tab Dolo");
assert.equal(form({ name: "Tab Dolo", type: "Syrup" }), "Syrup", "a chosen type is kept");
for (const n of ["Insulin Syringe 1ml", "Insulin pen needle", "L-Ornithine L-Aspartate", "Tamsulosin"]) assert.equal(insulin({ name: n }), false, n);

// Lines the app wrote and saved earlier are corrected; the doctor's words are not.
const saved = (text) => med("Inj Lantus", "Tablet", 14, { patientDirections: text });
assert.equal(how(saved("Take 14 tablets at night after food for 1 month")), "Inject 14 units at night after food for 1 month");
assert.equal(how(saved("Take 14 tablets at night after food")), "Inject 14 units at night after food");
for (const own of ["14 units at bedtime, skip if sugar below 100", "As told by doctor"]) assert.equal(how(saved(own)), own);

// Typing a name letter by letter sets the type, and takes it back when the name changes.
const type = (text, start = { type: "Tablet" }) => { let m = start; for (let i = 1; i <= text.length; i++) m = withMedicineName(m, text.slice(0, i)); return m; };
assert.equal(type("Inj Monocef 1g").type, "Injection");
assert.equal(type("Captopril 25").type, "Tablet");
assert.equal(type("Syp Ascoril").type, "Syrup");
assert.equal(type("Dolo", { ...type("Inj Monocef") }).type, "Tablet");
assert.equal(type("Dolo 650", { type: "Syrup" }).type, "Syrup", "a chosen type is kept while typing");
const line = { type: "Tablet", dosages: night(14), patientDirections: "Take 14 tablets at night after food for 5 days" };
assert.equal(withMedicineName(line, "Inj Lantus").patientDirections, "Inject 14 units at night after food for 5 days");
assert.equal(withMedicineType({ ...line, name: "Abc" }, "Capsules").patientDirections, "Take 14 capsules at night after food for 5 days");
assert.equal(withMedicineType({ ...line, name: "Abc", patientDirections: "my words" }, "Capsules").patientDirections, "my words");
assert.equal(word(med("Inj Lantus", "Tablet", 14, { quantity: "70" })), "units", "added-up units are not 70 injections");
assert.equal(word(med("Inj Lantus", "Injection", 14, { quantity: "1" })), "Injection");
assert.equal(word(med("Metformin", "Tablet", 1, { quantity: "5" })), "Tablet");
assert.equal(word(med("Metformin", "", 1, { quantity: "5" })), "");
const enox = (extra = {}) => med("Inj Enoxaparin", "Injection", 40, extra);
assert.equal(how(enox()), "Inject 40 at night after food for 5 days", "a unit was guessed");
assert.equal(how({ ...enox(), dosages: night(40, { unit: "mg" }) }), "Inject 40 mg at night after food for 5 days");
assert.equal(asks(enox()), true);
assert.equal(asks({ ...enox(), dosages: night(40, { unit: "mg" }) }), false);
assert.equal(asks(enox({ patientDirections: "Inject 40 mg at night after food for 5 days" })), false);
assert.equal(asks(med("Inj Lantus", "Injection", 14)), false);
assert.equal(asks(med("Inj Monocef", "Injection", 1)), false);
assert.equal(asks(med("Metformin", "Tablet", 5)), false);
const box = (text, now) => edited(text, "", now).map((d) => [d.time, d.amount, d.beforeFood]);
assert.deepEqual(box("Inject 40 mg at night after food for 5 days", night(40)), [["Night", 40, false]], "writing the unit reset the dose");
assert.deepEqual(box("Take ½ tablet at night", night(0.5, { beforeFood: true })), [["Night", 0.5, true]]);
assert.deepEqual(box("Inject 4 mg at night after food for 5 days", night(40)), [["Night", 1, false]]);
console.log("medicine form: all checks passed");
