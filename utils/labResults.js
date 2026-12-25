/**
 * Lab results are medical records: the server decides who entered them, when a
 * test is complete, and keeps every value that was later corrected.
 */
const { normalizeRole } = require("../config/rolePermissions");
const { sectionOf } = require("./reportDepartments");

const RESULT_ROLES = ["SuperAdmin", "Admin", "Doctor", "MO", "LabTechnician", "RadiologyTechnician", "Phlebotomist"];

class ResultError extends Error {
  constructor(message, status = 400, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const text = (value) => String(value ?? "").trim();
const filled = (param) => text(param?.result) !== "";
const rowKey = (row) => String(row?._id || row?.id || row?.code || row?.name || "");
const paramKey = (p) => String(p?.parameterId || p?.id || p?.name || "");

/** A plain number, "<5" or "1,200". Anything else (e.g. "14abc") is not a number. */
function toNumber(value) {
  const match = text(value).replace(/\s+/g, "").match(/^[<>≤≥]?=?(-?\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|-?\d*\.?\d+)%?$/);
  return match ? Number(match[1].replace(/,/g, "")) : NaN;
}

/** "low", "high" or null, from the critical limits kept with the parameter. */
function criticalSide(param) {
  const value = toNumber(param?.result);
  if (Number.isNaN(value)) return null;
  const low = toNumber(param?.critical_values?.low);
  const high = toNumber(param?.critical_values?.high);
  if (!Number.isNaN(low) && value <= low) return "low";
  if (!Number.isNaN(high) && value >= high) return "high";
  return null;
}

function statusOf(parameters) {
  // Saving any value finishes the test; the rest may be left blank or added later.
  return parameters.some(filled) ? "completed" : "pending";
}

const isPackage = (item) =>
  /^package$/i.test(item?.type || "") && Array.isArray(item?.includedTests) && item.includedTests.length > 0;

const hasOtherReport = (test) =>
  Boolean(test?.reportUrl || text(test?.textReport) || text(test?.reportContent) || test?.cultureReport);

/** One test: stamps changed values and lists corrections of finished ones. */
function stampTest(before, after, ctx) {
  const old = new Map((before?.parameters || []).map((p) => [paramKey(p), p]));
  const wasDone = before?.resultStatus === "completed" || Boolean(before?.completedAt);
  const name = after.name || before?.name || "Test";
  const parameters = (after.parameters || []).map((p) => {
    const prev = old.get(paramKey(p));
    if (text(prev?.result) === text(p.result)) {
      return {
        ...p,
        ...(prev ? { resultBy: prev.resultBy, resultDate: prev.resultDate, isCritical: prev.isCritical } : {}),
      };
    }
    ctx.changed = true;
    if (filled(prev)) {
      ctx.corrections.push({
        test: name, parameter: p.name || prev.name || "", from: text(prev.result), to: text(p.result), finished: wasDone,
      });
    }
    const side = criticalSide(p);
    if (side) ctx.critical = true;
    return {
      ...p,
      result: filled(p) ? p.result : null,
      resultStatus: filled(p) ? "completed" : "pending",
      isCritical: side || false,
      resultBy: filled(p) ? ctx.by : null,
      resultDate: filled(p) ? ctx.at : null,
    };
  });
  const next = { ...after, parameters };
  for (const field of ["textReport", "cultureReport"]) {
    if (after[field] === undefined) continue;
    const was = JSON.stringify(before?.[field] || "");
    if (was === JSON.stringify(after[field] || "")) continue;
    ctx.changed = true;
    if (before?.[field] && wasDone) {
      ctx.corrections.push({ test: name, parameter: "Report", from: before[field], to: "", finished: ctx.released });
    }
  }
  if (after.reportUrl && after.reportUrl !== before?.reportUrl) ctx.changed = true;
  if (parameters.length && !hasOtherReport(next)) {
    next.resultStatus = statusOf(parameters);
    next.completedAt = next.resultStatus === "completed" ? before?.completedAt || ctx.at : null;
  }
  if (next.resultStatus === "completed" && (ctx.changed || !next.completedBy)) next.completedBy = ctx.by;
  return next;
}

/**
 * Compares incoming items with the stored ones.
 * `released(section)`: the report was approved or sent, so a changed text needs a reason too.
 * Returns { items, changed, critical, corrections, sections }; sections are those that changed.
 */
function stampResults(stored = [], incoming = [], { by, role, reason, released = () => false, at = new Date().toISOString() }) {
  const total = { changed: false, critical: false, corrections: [], sections: new Set() };
  const old = new Map(stored.map((i) => [rowKey(i), i]));
  const items = incoming.map((item) => {
    const before = old.get(rowKey(item)) || (item.code ? stored.find((s) => s.code === item.code) : null);
    const run = (prev, next) => {
      const section = sectionOf(next.deptname || item.deptname);
      const ctx = { by, at, released: released(section), changed: false, critical: false, corrections: [] };
      const result = stampTest(prev, next, ctx);
      total.changed ||= ctx.changed;
      if (ctx.changed) total.sections.add(section);
      total.critical ||= ctx.critical;
      total.corrections.push(...ctx.corrections);
      return result;
    };
    if (!isPackage(item)) return run(before, item);
    const oldTests = new Map((before?.includedTests || []).map((t) => [rowKey(t), t]));
    const includedTests = item.includedTests.map((t) => run(oldTests.get(rowKey(t)), t));
    // The package repeats its tests' values; keep the two in step.
    const values = new Map(includedTests.flatMap((t) => t.parameters || []).map((p) => [paramKey(p), p]));
    const states = includedTests.map((t) => t.resultStatus || "pending");
    return {
      ...item,
      includedTests,
      parameters: (item.parameters || []).map((p) => ({ ...p, ...(values.get(paramKey(p)) || {}) })),
      resultStatus: states.every((s) => s === "completed")
        ? "completed"
        : states.some((s) => s !== "pending") ? "in-progress" : "pending",
    };
  });
  if (total.changed && !RESULT_ROLES.includes(normalizeRole(role))) {
    throw new ResultError("Only lab staff and doctors can enter or change results.", 403);
  }
  if (total.corrections.some((c) => c.finished) && !text(reason)) {
    throw new ResultError("Give a reason for changing a finished result.", 400, "REASON_REQUIRED");
  }
  total.corrections = total.corrections.map(({ finished, ...c }) => ({ ...c, reason: text(reason), by, at }));
  return { ...total, items };
}

/** Every open line of the bill has a result. */
function isFullyReported(items = []) {
  const open = items.filter((i) => !i.returned);
  return open.length > 0 && open.every((i) => i.resultStatus === "completed" || (hasOtherReport(i) && !isPackage(i)));
}

/** Tests that became complete with this save, for using up reagents once. */
const testsIn = (item) => (isPackage(item) ? item.includedTests : [item]);

module.exports = {
  stampResults, isFullyReported, criticalSide, toNumber, testsIn, filled,
};
