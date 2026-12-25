// Two strengths taken together must not be printed as one after the other.
import assert from "node:assert/strict";
import { createRequire } from "module";
import { pathToFileURL } from "url";
import os from "os"; import path from "path"; import fs from "fs";
const HMS = path.resolve(import.meta.dirname, "../../../hms");
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "taper-")), "o.mjs");
await createRequire(import.meta.url)(HMS + "/node_modules/esbuild").build({ entryPoints: [HMS + "/src/helpers/prescriptionDose.js"], bundle: true, format: "esm", platform: "node", outfile: out, logLevel: "silent" });
const { annotateTaperGroups } = await import(pathToFileURL(out));
const row = (name, directions, extra = {}) => ({ name, type: "Tablet", directions, duration: "5 Days", dosages: [{ time: "Morning", dose: 1 }], ...extra });

const together = annotateTaperGroups([row("Wysolone 20", "1 in the morning"), row("Wysolone 10", "1 in the evening")]);
assert.deepEqual(together.map((m) => m.directions), ["1 in the morning", "1 in the evening"], "directions were rewritten");
assert.ok(together.every((m) => !m.sequenceGroup && !m.sequenceLabel), "shown as a taper: " + JSON.stringify(together));
const spoken = annotateTaperGroups([row("Wysolone 20", "1 in the morning for 5 days"), row("Wysolone 10", "then 1 in the morning for 5 days")]);
assert.ok(spoken.every((m) => m.sequenceGroup), "a spoken taper is no longer grouped");
const flagged = annotateTaperGroups([row("Wysolone 20", "", { scheduleKind: "sequential" }), row("Wysolone 10", "", { scheduleKind: "sequential" })]);
assert.ok(flagged.every((m) => m.sequenceGroup), "an explicit taper is no longer grouped");
console.log("taper: all checks passed");
