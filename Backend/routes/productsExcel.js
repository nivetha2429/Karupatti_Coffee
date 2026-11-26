const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const Product = require("../models/Product");
const Settings = require("../models/Settings");
const { verifyToken } = require("../middleware/auth");
const roleCheck = require("../middleware/roleCheck");
const asyncHandler = require("../middleware/asyncHandler");
const { logAudit } = require("../config/audit");
const { buildWorkbook, readWorkbook, textToVariants, UNITS } = require("../config/productExcel");
const autoImage = require("../config/autoImage");
const ProductImage = require("../models/ProductImage");
const { imageIdFromUrl, urlForImage, deleteImageByUrl } = require("../config/images");
const { storeFromUrl } = require("../config/remoteImage");
const { assignMissingCodes } = require("../config/productCodes");

/** Delete an old stored image only if no other product still points at it. */
async function dropIfUnused(url) {
  if (!imageIdFromUrl(url)) return;
  if (await Product.exists({ imageUrl: url })) return;
  await deleteImageByUrl(url);
}

/**
 * Excel "Image" cell → new imageUrl for the product, or null to leave it as is.
 * Empty cell never removes a photo.
 */
async function resolveImageCell(cell, current) {
  const raw = String(cell || "").trim();
  if (!raw) return null;
  const ourId = imageIdFromUrl(raw);
  if (ourId) {
    const url = urlForImage(ourId);
    if (url === current) return null;
    return (await ProductImage.exists({ _id: ourId })) ? url : null;
  }
  if (!/^https?:\/\//i.test(raw)) throw new Error("Image must be a link starting with http");
  if (raw === current) return null;
  const curId = imageIdFromUrl(current);
  if (curId) {
    // Already copied from this same link earlier (e.g. by the migration)
    const doc = await ProductImage.findById(curId).select("source").lean();
    if (doc && doc.source === raw) return null;
  }
  return storeFromUrl(raw);
}

const MAX_ROWS = 3000;

const num = (v) => {
  const n = Number(String(v ?? "").replace(/[₹,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
const isYes = (v, dflt) => {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return dflt;
  return ["yes", "y", "true", "1"].includes(s);
};

// GET /api/products/excel — download every product in the sync format
router.get(
  "/",
  verifyToken,
  asyncHandler(async (req, res) => {
    const settings = await Settings.getSettings();
    const products = await Product.find().sort({ type: 1, sortOrder: 1, name: 1 }).lean();
    const wb = await buildWorkbook({
      products,
      categories: settings.productCategories || [],
      brands: settings.productBrands || [],
      shopName: settings.shopName,
      imageBase: `${req.protocol}://${req.get("host")}`,
    });
    const buf = await wb.xlsx.writeBuffer();
    const stamp = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10); // IST date
    res.set({
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="karupatti-products-${stamp}.xlsx"`,
    });
    res.send(Buffer.from(buf));
  })
);

// POST /api/products/excel — body: { data: "<base64 xlsx>" } → adds new, updates existing
router.post(
  "/",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    const b64 = String(req.body?.data || "").replace(/^data:[^,]*,/, "");
    if (!b64) return res.status(400).json({ success: false, error: "No file received" });

    let rows;
    try {
      rows = await readWorkbook(Buffer.from(b64, "base64"));
    } catch (err) {
      return res.status(err.statusCode || 400).json({ success: false, error: err.statusCode ? err.message : "Could not read that Excel file (.xlsx only)" });
    }
    if (!rows.length) return res.status(400).json({ success: false, error: "No product rows found" });
    if (rows.length > MAX_ROWS) return res.status(400).json({ success: false, error: `Max ${MAX_ROWS} rows per sync` });

    const settings = await Settings.getSettings();
    const categories = [...(settings.productCategories || [])];
    const brands = [...(settings.productBrands || [])];
    const catIndex = (name) => categories.findIndex((c) => c.toLowerCase() === name.toLowerCase());

    // New categories / brands typed into the sheet are added at the end (never renumbers existing ones)
    const newCats = [];
    const newBrands = [];
    for (const r of rows) {
      const c = String(r.category || "").trim();
      if (c && !/^\d+$/.test(c) && catIndex(c) < 0) { categories.push(c); newCats.push(c); }
      const b = String(r.brand || "").trim();
      if (b && !brands.some((x) => x.toLowerCase() === b.toLowerCase())) { brands.push(b); newBrands.push(b); }
    }
    if (newCats.length || newBrands.length) {
      settings.productCategories = categories;
      settings.productBrands = brands;
      await settings.save();
    }

    let created = 0, updated = 0, unchanged = 0;
    const errors = [];
    const needImage = [];
    const claimed = new Set(); // products already matched by an earlier row in this file
    const warnings = [];
    let imagesSaved = 0;

    for (const r of rows) {
      const line = r.rowNumber;
      const name = String(r.name || "").trim();
      if (!name) { errors.push({ row: line, error: "Product Name is empty" }); continue; }
      const priceRaw = String(r.price ?? "").trim();
      if (priceRaw === "" || !Number.isFinite(Number(priceRaw.replace(/[₹,\s]/g, "")))) {
        errors.push({ row: line, error: `${name}: Sell Price missing` }); continue;
      }
      const catRaw = String(r.category || "").trim();
      let type = /^\d+$/.test(catRaw) ? Number(catRaw) : catIndex(catRaw) + 1;
      if (!type || type < 1 || type > categories.length) {
        errors.push({ row: line, error: `${name}: Category missing or wrong` }); continue;
      }

      const fields = {
        name,
        type,
        price: num(priceRaw),
        mrp: num(r.mrp),
        purchaseRate: num(r.purchaseRate),
        brand: String(r.brand || "").trim(),
        sku: String(r.sku || "").trim(),
        barcode: String(r.barcode || "").trim(),
        hsn: String(r.hsn || "").trim(),
        unit: UNITS.includes(String(r.unit || "").trim().toLowerCase()) ? String(r.unit).trim().toLowerCase() : "pcs",
        trackStock: isYes(r.trackStock, false),
        lowStockAlert: num(r.lowStockAlert),
        taxRate: num(r.taxRate),
        isAvailable: isYes(r.isAvailable, true),
        favorite: isYes(r.favorite, false),
        variants: textToVariants(r.variants),
        description: String(r.description || "").trim(),
        imageQuery: String(r.imageQuery || "").trim(),
      };

      // A column missing from the sheet must not wipe that field
      const COL_FOR = { trackStock: "trackStock", lowStockAlert: "lowStockAlert", taxRate: "taxRate", isAvailable: "isAvailable", favorite: "favorite" };
      for (const k of Object.keys(fields)) {
        if (["name", "type", "price"].includes(k)) continue;
        if (!rows.columns.has(COL_FOR[k] || k)) delete fields[k];
      }
      if (fields.unit === undefined && !rows.columns.has("unit")) delete fields.unit;

      // Match: Product ID → SKU → Barcode → Name
      let existing = null;
      const id = String(r.id || "").trim();
      if (id && mongoose.isValidObjectId(id)) existing = await Product.findById(id);
      if (!existing && fields.sku) existing = await Product.findOne({ sku: fields.sku });
      if (!existing && fields.barcode) existing = await Product.findOne({ barcode: fields.barcode });
      if (!existing) {
        // Name match only when it is unambiguous — two different products can share a name
        // (e.g. a single laddu and a laddu box). Those need the Product ID column.
        // Spaces are loose: "Coconata  Grapes" (two spaces) matches "Coconata Grapes"
        const pattern = name.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
        const sameName = await Product.find({ name: new RegExp(`^\\s*${pattern}\\s*$`, "i") });
        const free = sameName.filter((p) => !claimed.has(String(p._id)));
        if (sameName.length > 1) {
          errors.push({ row: line, error: `${name}: ${sameName.length} products have this name — use 'Download Excel' (it has Product IDs) and edit that file` });
          continue;
        }
        existing = free[0] || null;
      }
      if (existing && claimed.has(String(existing._id))) {
        errors.push({ row: line, error: `${name}: same product appears twice in the file` });
        continue;
      }
      if (existing) claimed.add(String(existing._id));

      try {
        if (existing) {
          // Stock is NOT overwritten — sales since the download would be lost. Stock moves go through the Stock screen.
          let changed = false;
          for (const [k, v] of Object.entries(fields)) {
            const cur = existing[k];
            const same = k === "variants"
              ? JSON.stringify((cur || []).map((x) => [x.name, x.price])) === JSON.stringify(v.map((x) => [x.name, x.price]))
              : String(cur ?? "") === String(v ?? "");
            if (!same) { existing[k] = v; changed = true; }
          }
          let newImage = null;
          try { newImage = await resolveImageCell(r.image, existing.imageUrl); }
          catch (err) { warnings.push({ row: line, error: `${name}: photo not saved — ${err.message}` }); }
          const oldImage = existing.imageUrl;
          if (newImage) { existing.imageUrl = newImage; changed = true; imagesSaved++; }
          if (changed) { await existing.save(); updated++; } else unchanged++;
          if (newImage && oldImage) await dropIfUnused(oldImage);
          if (!existing.imageUrl) needImage.push(existing._id);
        } else {
          let newImage = null;
          try { newImage = await resolveImageCell(r.image, ""); }
          catch (err) { warnings.push({ row: line, error: `${name}: photo not saved — ${err.message}` }); }
          const p = await Product.create({ ...fields, stock: num(r.stock), imageUrl: newImage || "" });
          if (newImage) imagesSaved++;
          claimed.add(String(p._id));
          created++;
          if (!p.imageUrl) needImage.push(p._id);
        }
      } catch (err) {
        errors.push({ row: line, error: `${name}: ${err.message}` });
      }
    }

    // Product codes for anything without one (TEA-019, CDR-055, …)
    const codesAdded = await assignMissingCodes();

    // Photos for anything without one — found on the web, stored in MongoDB, in the background
    let imagesQueued = 0;
    if (needImage.length && autoImage.enabled()) imagesQueued = autoImage.enqueue(needImage);

    await logAudit({
      action: "excel-sync", entity: "Product", user: req.user,
      details: { created, updated, unchanged, failed: errors.length, newCats, newBrands },
    });

    res.json({
      success: true,
      data: {
        created, updated, unchanged, failed: errors.length, errors: errors.slice(0, 100),
        newCategories: newCats, newBrands, codesAdded, imagesSaved,
        warnings: warnings.slice(0, 100),
        imagesQueued, imagesEnabled: autoImage.enabled(),
      },
    });
  })
);

module.exports = router;
