const express = require("express");
const mongoose = require("mongoose");
const Lead = require("../models/Lead");
const adminAuth = require("../middleware/adminAuth");
const { createRateLimiter } = require("../middleware/rateLimiter");
const { escapeRegex } = require("../utils/text");

const router = express.Router();
const { LEAD_STATUSES } = Lead;
const PAGE_SIZE = 25;
const REPEAT_WINDOW_MS = 10 * 60 * 1000;

const LIMITS = { name: 100, phone: 20, hospital: 150, city: 80, kind: 40, size: 60, start: 300, time: 40 };

const submitLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { message: "Too many requests. Please try again later." },
});

/** Keeps only the known fields, as trimmed text. Returns null when something is wrong. */
function readLead(body) {
  const lead = {};
  for (const [field, max] of Object.entries(LIMITS)) {
    const value = body?.[field] ?? "";
    if (typeof value !== "string" || value.length > max) return null;
    lead[field] = value.trim();
  }
  const digits = lead.phone.replace(/\D/g, "").length;
  if (!lead.name || !lead.hospital || digits < 10 || digits > 15) return null;
  return lead;
}

// @route   POST api/leads
// @desc    Save a trial request from the docmynd.com form
// @access  Public (rate limited)
router.post("/", submitLimiter, async (req, res) => {
  // "website" is a hidden field that only bots fill in.
  if (req.body?.website) return res.status(201).json({ ok: true });
  const lead = readLead(req.body);
  if (!lead) return res.status(400).json({ message: "Please check your name, phone and hospital." });
  try {
    // A second tap or a retry must not create a second lead.
    const repeat = await Lead.exists({
      phone: lead.phone,
      hospital: lead.hospital,
      createdAt: { $gt: new Date(Date.now() - REPEAT_WINDOW_MS) },
    });
    if (!repeat) await Lead.create(lead);
    return res.status(201).json({ ok: true });
  } catch (err) {
    console.error("lead save failed:", err.message);
    return res.status(500).json({ message: "Could not save the request." });
  }
});

router.use(adminAuth);

router.param("id", (req, res, next, id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) return res.status(404).json({ message: "Lead not found" });
  return next();
});

// @route   GET api/leads?status=&search=&page=
// @access  Platform admin
router.get("/", async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const query = {};
    if (LEAD_STATUSES.includes(req.query.status)) query.status = req.query.status;
    const search = String(req.query.search || "").trim().slice(0, 100);
    if (search) {
      const match = { $regex: escapeRegex(search), $options: "i" };
      query.$or = [{ name: match }, { phone: match }, { hospital: match }, { city: match }];
    }
    const [leads, total, groups] = await Promise.all([
      Lead.find(query).sort({ createdAt: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
      Lead.countDocuments(query),
      Lead.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    ]);
    const counts = Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0]));
    for (const g of groups) counts[g._id] = g.count;
    return res.json({ leads, counts, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), total });
  } catch (err) {
    console.error("lead list failed:", err.message);
    return res.status(500).json({ message: "Could not load leads." });
  }
});

// @route   PUT api/leads/:id  { status?, note? }
// @access  Platform admin
router.put("/:id", async (req, res) => {
  const { status, note } = req.body || {};
  const set = {};
  if (status !== undefined) {
    if (!LEAD_STATUSES.includes(status)) return res.status(400).json({ message: "Unknown status" });
    set.status = status;
  }
  if (note !== undefined) {
    if (typeof note !== "string" || note.length > 1000) return res.status(400).json({ message: "Note is too long" });
    set.note = note.trim();
  }
  try {
    const lead = await Lead.findByIdAndUpdate(req.params.id, { $set: set }, { new: true }).lean();
    if (!lead) return res.status(404).json({ message: "Lead not found" });
    return res.json(lead);
  } catch (err) {
    console.error("lead update failed:", err.message);
    return res.status(500).json({ message: "Could not save the lead." });
  }
});

// @route   DELETE api/leads/:id
// @access  Platform admin
router.delete("/:id", async (req, res) => {
  try {
    const lead = await Lead.findByIdAndDelete(req.params.id).lean();
    if (!lead) return res.status(404).json({ message: "Lead not found" });
    return res.json({ ok: true });
  } catch (err) {
    console.error("lead delete failed:", err.message);
    return res.status(500).json({ message: "Could not delete the lead." });
  }
});

module.exports = router;
