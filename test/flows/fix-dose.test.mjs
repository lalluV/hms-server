// Fix check: typed dose parsing (F9c-001)
import assert from "node:assert/strict";
import { parseDoseAmountInput as p, sanitizeDoseAmountDraft as c, formatDoseAmount as f } from "../../../hms/src/helpers/prescriptionDose.js";
const typed = (text) => { let draft = "", saved = null; for (const ch of text) { draft = c(draft + ch); const n = p(draft); if (n != null) saved = n; } return { draft, saved, onBlur: p(draft) }; };
for (const [t, v] of [["1/4", 0.25], ["3/4", 0.75], ["1/2", 0.5], ["1 1/2", 1.5], ["1½", 1.5], ["¼", 0.25], ["½", 0.5], ["1.5", 1.5], ["2,5", 2.5], ["10", 10], [".5", 0.5]]) assert.equal(typed(t).onBlur, v, t);
for (const t of ["1/", "1/0", "14/", "1 1", "0", "/4", "abc", "1.2.3"]) assert.equal(typed(t).onBlur, null, t);
assert.equal(f(0.25), "0.25"); assert.equal(f(1.5), "1.5");
console.log("dose: all checks passed");
