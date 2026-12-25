const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeCulture, normalizeParameters } = require("../services/labReportScanService");

test("culture scan keeps only clear S/I/R results", () => {
  const out = normalizeCulture({
    specimen: "Urine", collectedDate: "2026-12-10", reportedDate: "2026-13-40", noGrowth: true,
    organism: "Escherichia coli",
    sensitivity: [
      { antibiotic: "Amikacin", result: "Sensitive" },
      { antibiotic: "Ceftriaxone", result: "R" },
      { antibiotic: "Ceftriaxone", result: "S" },
      { antibiotic: "Meropenem", result: "?" },
    ],
  });
  assert.deepEqual(out.report.sensitivity, [{ antibiotic: "Amikacin", result: "S" }, { antibiotic: "Ceftriaxone", result: "R" }]);
  assert.equal(out.report.noGrowth, false);
  assert.equal(out.report.reportedDate, "");
  assert.deepEqual(out.unreadable, ["Ceftriaxone (two results)", "Meropenem"]);
});

test("parameter scan fills matches and lists the rest", () => {
  const parameters = [
    { key: "hb", name: "Haemoglobin", unit: "g/dL" },
    { key: "wbc", name: "WBC", unit: "cells/cumm" },
  ];
  const out = normalizeParameters({
    values: [
      { index: 0, printedName: "Hb", value: "11.2", unit: "G/DL" },
      { index: 1, printedName: "TLC", value: "8.1", unit: "10^3/uL" },
      { index: 9, printedName: "ESR", value: "20", unit: "mm" },
    ],
    unmatched: [{ printedName: "MCV", value: "88", unit: "fL" }],
  }, parameters);
  assert.deepEqual(out.values, [{ key: "hb", name: "Haemoglobin", value: "11.2" }]);
  assert.deepEqual(out.unmatched, ["TLC 8.1 10^3/uL (unit differs from cells/cumm)", "ESR 20 mm", "MCV 88 fL"]);
});

test("culture scan keeps the result line, overall sensitivity, guide and extra results", () => {
  const { report } = normalizeCulture({
    organism: "Klebsiella pneumoniae", cultureResult: "growth of one or more bacteria", sensitivitySummary: "Susceptible",
    interpretation: "No growth: N/A\nGrowth: Staphylococcus aureus", comments: "Repeat if needed",
    otherResults: [{ name: "Gram stain", value: "Gram negative bacilli" }, { name: "", value: "x" }],
  });
  assert.equal(report.cultureResult, "growth of one or more bacteria");
  assert.equal(report.sensitivitySummary, "Susceptible");
  assert.equal(report.interpretation, "No growth: N/A\nGrowth: Staphylococcus aureus");
  assert.equal(report.comments, "Repeat if needed\nGram stain: Gram negative bacilli");
  assert.deepEqual(report.sensitivity, []);
});

test("interpretation antibiotics fill the tables only when the patient has none of their own", () => {
  const guide = { antibiotic: "Ampicillin", result: "Resistant", source: "interpretation", organism: "Staphylococcus aureus" };
  const only = normalizeCulture({ organism: "Klebsiella", sensitivity: [guide] });
  assert.deepEqual(only.report.sensitivity, [{ antibiotic: "Ampicillin", result: "R" }]);
  assert.equal(only.sensitivityFromGuide, true);
  assert.equal(only.guideOrganism, "Staphylococcus aureus");
  const own = normalizeCulture({ sensitivity: [guide, { antibiotic: "Amikacin", result: "S", source: "result" }] });
  assert.deepEqual(own.report.sensitivity, [{ antibiotic: "Amikacin", result: "S" }]);
  assert.equal(own.sensitivityFromGuide, false);
});
