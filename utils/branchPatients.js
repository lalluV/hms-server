const mongoose = require("mongoose");
const { getTenantScope } = require("./tenantContext");

/**
 * A patient is registered once for the whole hospital. `branchId` is where that
 * was, `branchIds` every branch they have been to. A branch's patient list
 * shows its own people; searching finds everyone.
 * Patients from before branches have neither and belong to the main branch.
 */
function branchPatientPlugin(schema) {
  schema.add({
    branchId: { type: mongoose.Schema.Types.ObjectId, ref: "Branch" },
    branchIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Branch" }], default: undefined },
  });
  schema.index({ hospitalId: 1, branchIds: 1 });
  schema.pre("save", function stampRegistration() {
    const scope = getTenantScope();
    if (!scope) return;
    if (this.isNew) {
      this.set("branchId", scope.branchId || undefined);
      this.set("branchIds", scope.branchId ? [scope.branchId] : undefined);
      return;
    }
    // A form sends the whole patient back; it never moves them.
    for (const path of ["branchId", "branchIds"]) if (this.isModified(path)) this.unmarkModified(path);
  });
}

/** Mongo condition: patients who have been to the branch of this request. */
function seenHere(req) {
  const rule = req.branchRule;
  if (!rule) return null;
  const ids = (rule.$in || [rule]).filter(Boolean);
  const here = { branchIds: { $in: ids } };
  if (!rule.$in?.includes(null)) return here;
  return { $or: [here, { branchIds: { $exists: false } }, { branchIds: { $size: 0 } }] };
}

/** After a new visit, stay, booking or bill: the patient now belongs to this branch's list too. */
async function noteVisit(db, record, scope) {
  if (!scope?.severalBranches || !scope.branchId || !db.models.Patient) return;
  const id = String(record.patientId || "");
  const who = [
    ...(mongoose.Types.ObjectId.isValid(id) ? [{ _id: new mongoose.Types.ObjectId(id) }] : []),
    ...[id, record.UMRNo].filter(Boolean).map((umr) => ({ UMRNo: String(umr) })),
  ];
  if (!who.length) return;
  const before = { $ifNull: ["$branchIds", []] };
  await db.models.Patient.collection.updateOne(
    { hospitalId: new mongoose.Types.ObjectId(String(scope.hospitalId)), $or: who, branchIds: { $ne: scope.branchId } },
    [{
      $set: {
        branchIds: {
          $setUnion: [{ $cond: [{ $gt: [{ $size: before }, 0] }, before, [scope.mainBranchId]] }, [scope.branchId]],
        },
      },
    }],
  );
}

module.exports = { branchPatientPlugin, noteVisit, seenHere };
