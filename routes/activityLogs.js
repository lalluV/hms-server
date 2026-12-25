const express = require("express");
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { requirePermission } = require("../middleware/rolePermissions");

const router = express.Router();
applyTenantEntitlements(router, { moduleKey: "core", useAuth: "flexible" });

const text = (value, max) => String(value ?? "").trim().slice(0, max);
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

router.get("/", requirePermission("activity.read"), async (req, res) => {
  try {
    const ActivityLog = req.tenantDb.model("ActivityLog");
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = 50;
    const query = { hospitalId: req.hospitalId };
    if (req.query.umr) query.umr = text(req.query.umr, 40);
    if (req.query.area) query.area = text(req.query.area, 80);
    const search = text(req.query.search, 80);
    if (search) {
      const pattern = new RegExp(escapeRegex(search), "i");
      query.$or = [{ umr: pattern }, { patientName: pattern }, { "actor.name": pattern }, { detail: pattern }];
    }
    const range = {};
    for (const [key, op] of [["from", "$gte"], ["to", "$lte"]]) {
      const date = new Date(text(req.query[key], 40));
      if (req.query[key] && !Number.isNaN(date.getTime())) range[op] = date;
    }
    if (Object.keys(range).length) query.at = range;

    const [rows, total] = await Promise.all([
      ActivityLog.find(query)
        .sort({ at: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      ActivityLog.countDocuments(query),
    ]);
    return res.json({ rows, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
  } catch (error) {
    console.error("Error loading activity logs:", error);
    return res.status(500).json({ message: "Could not load the activity log" });
  }
});

module.exports = router;
