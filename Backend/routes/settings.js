const express = require("express");
const router = express.Router();
const { verifyToken } = require("../middleware/auth");
const roleCheck = require("../middleware/roleCheck");
const Settings = require("../models/Settings");
const asyncHandler = require("../middleware/asyncHandler");

// GET / - Get settings
router.get(
  "/",
  verifyToken,
  asyncHandler(async (req, res) => {
    const settings = await Settings.getSettings();
    res.json({ success: true, data: settings });
  })
);

/**
 * Fields the client is allowed to write.
 *
 * NOTE: shopTagline, shopCity, productCategories, expenseCategories and
 * productBrands used to be missing from this list. They exist on the model and
 * the UI sends them, so every save of those silently discarded the change —
 * which is why adding a category from the POS never stuck.
 */
const ALLOWED = [
  "shopName", "shopTagline", "shopAddress", "shopCity", "shopPhone", "shopEmail",
  "gstNumber", "fssaiNumber", "logoUrl",
  "taxEnabled", "cgstRate", "sgstRate", "inclusiveTax",
  "invoicePrefix", "roundOff",
  "receiptWidth", "receiptHeader", "receiptFooter",
  "autoPrintBill", "autoPrintKOT", "soundEnabled",
  "productCategories", "productBrands", "expenseCategories",
  "fixedDailyExpenses", "lowStockThreshold",
];

/** Trimmed, de-duplicated, empty-free list of names. */
function cleanNameList(arr) {
  if (!Array.isArray(arr)) return null;
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const name = String(raw ?? "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

// PUT / - Update settings
router.put(
  "/",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    let settings = await Settings.findOne();
    if (!settings) settings = await Settings.create({});

    // Snapshot before mutating — the category guard below compares against it
    const existingCats = [...(settings.productCategories || [])];

    for (const key of ALLOWED) {
      if (req.body[key] === undefined) continue;
      settings[key] = req.body[key];
    }

    // Name lists get normalised so the UI can't store blanks or duplicates
    for (const key of ["productCategories", "productBrands", "expenseCategories"]) {
      if (req.body[key] === undefined) continue;
      const cleaned = cleanNameList(req.body[key]);
      if (cleaned === null) {
        return res.status(400).json({ success: false, error: `${key} must be an array` });
      }
      settings[key] = cleaned;
    }

    // A category's position IS its product.type, so renaming, reordering or
    // removing one changes which products sit in it. Appending is safe and is
    // what the POS quick-add does; anything else must go through the category
    // manager (PUT /api/products/categories), which remaps products with it.
    if (req.body.productCategories !== undefined && !req.body.allowCategoryRemap) {
      const incoming = settings.productCategories || [];
      const changesExistingSlots =
        incoming.length < existingCats.length ||
        existingCats.some((name, i) => incoming[i] !== name);
      if (changesExistingSlots) {
        return res.status(409).json({
          success: false,
          error:
            "Renaming, reordering or removing a category changes which products sit in it. Use the category manager (PUT /api/products/categories) so products are remapped safely.",
        });
      }
    }

    await settings.save();
    res.json({ success: true, data: settings });
  })
);

module.exports = router;
