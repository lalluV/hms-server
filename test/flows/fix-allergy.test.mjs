// Fix check: a blank allergy field never prints as "no allergies" (F2-003)
import assert from "node:assert/strict";
const { dischargeAllergyText: t } = await import("../../../hms/src/helpers/dischargeDocumentSections.js");
for (const blank of ["", "  ", null, undefined]) assert.equal(t(blank), "Allergy status not recorded.");
for (const none of ["nil", "None", "NKDA", "nka."]) assert.equal(t(none), "No known drug allergies.");
assert.equal(t("Penicillin"), "Penicillin");
console.log("allergy: all checks passed");
