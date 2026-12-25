const { escapeRegex } = require("../utils/text");
const express = require("express");
const router = express.Router();
const MasterLabItem = require("../models/MasterLabItem");
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { applyBranchFilter, branchFilter, hasBranch } = require("../utils/branchScope");

const { staffName } = require("../utils/staffName");
const { saveNumbered } = require("../utils/pharmacyBillNo");
const { stockSummary } = require("../utils/labReport");

applyTenantEntitlements(router, { moduleKey: "lab" });

const DETAILS = ["name", "category", "description", "manufacturer", "type", "unit", "hsn_code", "reorderLevel", "active"];

/** What may be typed about an item. Stock itself only moves by purchase or correction. */
function itemDetails(body = {}) {
  const out = {};
  for (const key of DETAILS) {
    if (body[key] === undefined) continue;
    out[key] = typeof body[key] === "string" ? body[key].trim() : body[key];
  }
  return out;
}

function detailsProblem(details, creating) {
  if ((creating || details.name !== undefined) && !details.name) return "Item name is required";
  if (details.reorderLevel !== undefined && !(Number(details.reorderLevel) >= 0)) {
    return "Low stock level must be zero or more";
  }
  return null;
}

// Get lab inventory items (supports optional pagination & search)
router.get("/", async (req, res) => {
  try {
    const LabInventory = req.tenantDb.model("LabInventory");

    const { search, page, limit } = req.query;

    // If no pagination/search params, preserve legacy behaviour (return all items as array)
    if (!search && !page && !limit) {
      const items = await LabInventory.find(
        applyBranchFilter(req, { hospitalId: req.hospitalId }),
      );
      return res.json(items);
    }

    const pageNum = parseInt(page || 1, 10);

    // Use different limits based on whether search is active (similar to diagnostics)
    const defaultLimit = search ? 10 : 50;
    const actualLimit = parseInt(limit || defaultLimit, 10);

    // Build search query
    let searchQuery = applyBranchFilter(req, { hospitalId: req.hospitalId });
    if (search) {
      const regex = { $regex: escapeRegex(search), $options: "i" };
      searchQuery.$or = [
        { name: regex },
        { manufacturer: regex },
        { item_code: regex },
        { description: regex },
        { hsn_code: regex },
        { category: regex },
        { status: regex },
        { "batches.batch_no": regex },
      ];
    }

    const skip = (pageNum - 1) * actualLimit;

    const totalItems = await LabInventory.countDocuments(searchQuery);

    // Populate master lab item if exists
    const items = await LabInventory.find(searchQuery)
      .populate(
        "labItemId",
        "item_code name category manufacturer type unit description hsn_code"
      )
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(actualLimit);

    const totalPages = Math.ceil(totalItems / actualLimit) || 1;
    const hasNextPage = pageNum < totalPages;
    const hasPrevPage = pageNum > 1;

    return res.json({
      items,
      pagination: {
        currentPage: pageNum,
        totalPages,
        totalItems,
        hasNextPage,
        hasPrevPage,
        limit: actualLimit,
        isSearchActive: !!search,
        searchTerm: search || null,
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Stock corrections, newest first
router.get("/adjustments", async (req, res) => {
  try {
    const list = await req.tenantDb.model("Adjustment")
      .find({ hospitalId: req.hospitalId, module: "lab" })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    res.json(list);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Value, low stock and expiry for the overview
router.get("/summary", async (req, res) => {
  try {
    const items = await req.tenantDb.model("LabInventory")
      .find(applyBranchFilter(req, { hospitalId: req.hospitalId, active: { $ne: false } }))
      .lean();
    res.json(stockSummary(items));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Correct one batch to what was counted. The reason and both figures are kept.
router.post("/:id/adjust", async (req, res) => {
  try {
    const { batch_no, expiry_date } = req.body || {};
    const counted = Number(req.body?.quantity);
    const reason = String(req.body?.reason || "").trim();
    if (!(counted >= 0)) return res.status(400).json({ message: "Enter the counted quantity" });
    if (!reason) return res.status(400).json({ message: "Give a reason for the correction" });
    if (expiry_date && Number.isNaN(Date.parse(expiry_date))) {
      return res.status(400).json({ message: "Enter a valid expiry date" });
    }
    const LabInventory = req.tenantDb.model("LabInventory");
    const same = (b) => String(b.batch_no ?? "") === String(batch_no ?? "");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const item = await LabInventory.findOne(
        applyBranchFilter(req, { _id: req.params.id, hospitalId: req.hospitalId }),
      ).lean();
      if (!item) return res.status(404).json({ message: "Lab inventory item not found" });
      const batches = item.batches || [];
      const at = batches.findIndex(same);
      if (at < 0 && !String(batch_no || "").trim()) return res.status(400).json({ message: "Enter a batch number" });
      const before = at < 0 ? 0 : Number(batches[at].quantity) || 0;
      const next = { ...(at < 0 ? { batch_no: String(batch_no).trim() } : batches[at]), quantity: counted };
      if (expiry_date) next.expiry_date = expiry_date;
      const saved = await LabInventory.findOneAndUpdate(
        { _id: item._id, batches },
        { $set: { batches: at < 0 ? [...batches, next] : batches.map((b, i) => (i === at ? next : b)) } },
        { new: true },
      );
      if (!saved) continue;
      const Adjustment = req.tenantDb.model("Adjustment");
      await saveNumbered(
        req.tenantDb,
        new Adjustment({
          hospitalId: req.hospitalId, module: "lab", reason, totalItems: 1, createdBy: await staffName(req),
          items: [{ item_code: item.item_code, name: item.name, batch_no: next.batch_no, from: before, to: counted, ...(expiry_date ? { expiry_date } : {}) }],
        }),
        new Date(),
        { prefix: "LA", counter: "lab-adjustment", field: "reference" },
      );
      return res.json(saved);
    }
    return res.status(409).json({ message: "Stock changed while saving. Try again" });
  } catch (error) {
    res.status(error.status || 400).json({ message: error.message });
  }
});

// Get lab inventory item by ID (supports both _id and item_code)
router.get("/:id", async (req, res) => {
  try {
    const LabInventory = req.tenantDb.model("LabInventory");
    const mongoose = require("mongoose");
    let query = { hospitalId: req.hospitalId };

    // Check if it's a valid ObjectId
    if (mongoose.Types.ObjectId.isValid(req.params.id)) {
      // If valid ObjectId, try both _id and item_code
      query.$or = [{ _id: req.params.id }, { item_code: req.params.id }];
    } else {
      // If not valid ObjectId, it must be an item_code
      query.item_code = req.params.id;
    }

    const item = await LabInventory.findOne(query).populate(
      "labItemId",
      "item_code name category manufacturer type unit description hsn_code"
    );

    if (!item) {
      return res.status(404).json({ message: "Lab inventory item not found" });
    }
    res.json(item);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Create lab inventory item from master lab item
router.post("/from-master/:masterId", async (req, res) => {
  try {
    const LabInventory = req.tenantDb.model("LabInventory");
    const masterLabItem = await MasterLabItem.findById(req.params.masterId);
    if (!masterLabItem) {
      return res.status(404).json({ message: "Master lab item not found" });
    }

    // Check if hospital already has this item
    // Stock is kept per branch: the same master item may exist once per branch.
    const existing = await LabInventory.findOne(
      applyBranchFilter(req, {
        hospitalId: req.hospitalId,
        labItemId: masterLabItem._id,
      }),
    );

    if (existing) {
      return res.status(400).json({
        message: "Lab item already exists from this master",
        item: existing,
      });
    }

    // Create hospital lab inventory from master with defaults
    const inventoryData = {
      hospitalId: req.hospitalId,
      labItemId: masterLabItem._id,
      // Populate legacy fields from master if not provided
      item_code: req.body.item_code || masterLabItem.item_code,
      name: req.body.name || masterLabItem.name,
      category: req.body.category || masterLabItem.category,
      manufacturer: req.body.manufacturer || masterLabItem.manufacturer,
      type: req.body.type || masterLabItem.type,
      unit: req.body.unit || masterLabItem.unit,
      description: req.body.description || masterLabItem.description,
      // Hospital-specific inventory data
      active: true,
      batches: req.body.batches || [], // mrp and rate should be in batches, not here
    };

    const newItem = new LabInventory(inventoryData);
    const savedItem = await newItem.save();

    // Populate master lab item before returning
    await savedItem.populate(
      "labItemId",
      "item_code name category manufacturer type unit description hsn_code"
    );

    res.status(201).json(savedItem);
  } catch (error) {
    console.error("Error creating lab inventory from master:", error);
    res.status(400).json({ message: error.message });
  }
});

// Create lab inventory item (supports both custom and from master)
router.post("/", async (req, res) => {
  try {
    const LabInventory = req.tenantDb.model("LabInventory");
    // If labItemId is provided, verify it exists and populate legacy fields
    const details = itemDetails(req.body);
    const problem = req.body.labItemId ? null : detailsProblem(details, true);
    if (problem) return res.status(400).json({ message: problem });
    let inventoryData = {
      ...details,
      item_code: String(req.body.item_code || "").trim().replace(/\s+/g, ""),
      ...(req.body.labItemId ? { labItemId: req.body.labItemId } : {}),
      batches: [],
      hospitalId: req.hospitalId,
    };

    if (req.body.labItemId) {
      const masterItem = await MasterLabItem.findById(req.body.labItemId);
      if (!masterItem) {
        return res.status(404).json({ message: "Master lab item not found" });
      }

      // Populate legacy fields from master if not provided
      if (!inventoryData.item_code)
        inventoryData.item_code = masterItem.item_code;
      if (!inventoryData.name) inventoryData.name = masterItem.name;
      if (!inventoryData.category) inventoryData.category = masterItem.category;
      if (!inventoryData.manufacturer)
        inventoryData.manufacturer = masterItem.manufacturer;
      if (!inventoryData.type) inventoryData.type = masterItem.type;
      if (!inventoryData.unit) inventoryData.unit = masterItem.unit;
      if (!inventoryData.description)
        inventoryData.description = masterItem.description;
    }

    if (!inventoryData.item_code) return res.status(400).json({ message: "Item code is required" });
    if (await LabInventory.exists(applyBranchFilter(req, { hospitalId: req.hospitalId, item_code: inventoryData.item_code }))) {
      return res.status(409).json({ message: `Item code ${inventoryData.item_code} is already in use` });
    }
    const item = new LabInventory(inventoryData);
    const newItem = await item.save();

    // Populate master lab item if exists
    if (newItem.labItemId) {
      await newItem.populate(
        "labItemId",
        "item_code name category manufacturer type unit description hsn_code"
      );
    }

    res.status(201).json(newItem);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Update lab inventory item (supports both _id and item_code)
router.put("/:id", async (req, res) => {
  try {
    const LabInventory = req.tenantDb.model("LabInventory");
    const mongoose = require("mongoose");
    let query = { hospitalId: req.hospitalId };

    // Check if it's a valid ObjectId
    if (mongoose.Types.ObjectId.isValid(req.params.id)) {
      // If valid ObjectId, try both _id and item_code
      query.$or = [{ _id: req.params.id }, { item_code: req.params.id }];
    } else {
      // If not valid ObjectId, it must be an item_code
      query.item_code = req.params.id;
    }

    const details = itemDetails(req.body);
    const problem = detailsProblem(details, false);
    if (problem) return res.status(400).json({ message: problem });
    const item = await LabInventory.findOneAndUpdate(query, { $set: details }, {
      new: true,
    }).populate(
      "labItemId",
      "item_code name category manufacturer type unit description hsn_code"
    );

    if (!item) {
      return res.status(404).json({ message: "Lab inventory item not found" });
    }
    res.json(item);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// Delete lab inventory item (supports both _id and item_code)
router.delete("/:id", async (req, res) => {
  try {
    const LabInventory = req.tenantDb.model("LabInventory");
    const mongoose = require("mongoose");
    let query = { hospitalId: req.hospitalId };

    // Check if it's a valid ObjectId
    if (mongoose.Types.ObjectId.isValid(req.params.id)) {
      // If valid ObjectId, try both _id and item_code
      query.$or = [{ _id: req.params.id }, { item_code: req.params.id }];
    } else {
      // If not valid ObjectId, it must be an item_code
      query.item_code = req.params.id;
    }

    const existing = await LabInventory.findOne(query).lean();
    const left = (existing?.batches || []).reduce((sum, b) => sum + (Number(b.quantity) || 0), 0);
    if (left > 0) {
      return res.status(409).json({
        message: `${left} still in stock. Correct the stock to zero first.`,
      });
    }
    const item = await LabInventory.findOneAndDelete(query);
    if (!item) {
      return res.status(404).json({ message: "Lab inventory item not found" });
    }
    res.json({ message: "Lab inventory item deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get lab inventory items by category
router.get("/category/:category", async (req, res) => {
  try {
    const LabInventory = req.tenantDb.model("LabInventory");
    const items = await LabInventory.find(
      applyBranchFilter(req, {
        category: req.params.category,
        hospitalId: req.hospitalId,
      }),
    );
    res.json(items);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get lab inventory items by status
router.get("/status/:status", async (req, res) => {
  try {
    const LabInventory = req.tenantDb.model("LabInventory");
    const items = await LabInventory.find(
      applyBranchFilter(req, {
        status: req.params.status,
        hospitalId: req.hospitalId,
      }),
    );
    res.json(items);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get low stock items
router.get("/stock/low", async (req, res) => {
  try {
    const LabInventory = req.tenantDb.model("LabInventory");
    const items = stockSummary(
      await LabInventory.find(
        applyBranchFilter(req, { hospitalId: req.hospitalId, active: { $ne: false } }),
      ).lean(),
    ).low;
    res.json(items);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
