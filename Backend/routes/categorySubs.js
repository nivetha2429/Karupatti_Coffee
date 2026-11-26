/**
 * Subs under a category. A sub is the product's brand, scoped to one category:
 * Cool Drinks → Coca-Cola / Milky Mist / … Renaming or deleting a sub here only
 * touches products in THAT category.
 */
const express = require("express");
const router = express.Router();
const mongoose = require("mongoose");
const Product = require("../models/Product");
const Settings = require("../models/Settings");
const { verifyToken } = require("../middleware/auth");
const roleCheck = require("../middleware/roleCheck");
const asyncHandler = require("../middleware/asyncHandler");
const { logAudit } = require("../config/audit");

const clean = (v) => String(v ?? "").trim().replace(/\s+/g, " ");
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

async function load() {
  const settings = await Settings.getSettings();
  const cats = settings.productCategories || [];
  const subs = { ...(settings.categorySubs || {}) };
  return { settings, cats, subs };
}
async function save(settings, subs, extraBrand) {
  settings.categorySubs = subs;
  settings.markModified("categorySubs");
  if (extraBrand && !(settings.productBrands || []).some((b) => same(b, extraBrand))) {
    settings.productBrands = [...(settings.productBrands || []), extraBrand];
  }
  await settings.save();
}
function typeOf(cats, category) {
  const i = cats.findIndex((c) => same(c, category));
  if (i < 0) { const e = new Error("Category not found"); e.statusCode = 404; throw e; }
  return { type: i + 1, name: cats[i] };
}
const fail = (res, err) => res.status(err.statusCode || 400).json({ success: false, error: err.message });

// GET /api/products/category-subs → { [category]: [{ name, count }], ... , others: { [category]: n } }
router.get(
  "/",
  verifyToken,
  asyncHandler(async (req, res) => {
    const { cats, subs } = await load();
    const agg = await Product.aggregate([{ $group: { _id: { t: "$type", b: "$brand" }, n: { $sum: 1 } } }]);
    const out = {}, others = {};
    cats.forEach((c) => { out[c] = new Map(); others[c] = 0; });
    for (const r of agg) {
      const c = cats[(r._id.t || 1) - 1];
      if (!c) continue;
      const b = clean(r._id.b);
      if (!b) { others[c] += r.n; continue; }
      // Same sub written differently ("coca-cola", "Coca-Cola") counts as one
      const key = [...out[c].keys()].find((k) => same(k, b)) || b;
      out[c].set(key, (out[c].get(key) || 0) + r.n);
    }
    for (const [c, list] of Object.entries(subs)) {
      if (!out[c]) continue;
      for (const b of list || []) if (![...out[c].keys()].some((k) => same(k, b))) out[c].set(b, 0);
    }
    const data = {};
    for (const c of cats) data[c] = [...out[c].entries()].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
    res.json({ success: true, data: { subs: data, others } });
  })
);

// POST /api/products/category-subs — { category, name } add an empty sub
router.post(
  "/",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    try {
      const { settings, cats, subs } = await load();
      const { name: cat } = typeOf(cats, clean(req.body.category));
      const name = clean(req.body.name);
      if (!name) return res.status(400).json({ success: false, error: "Sub name is empty" });
      const list = subs[cat] || [];
      if (!list.some((b) => same(b, name))) subs[cat] = [...list, name];
      await save(settings, subs, name);
      await logAudit({ action: "sub-add", entity: "Settings", user: req.user, details: { category: cat, name } });
      res.status(201).json({ success: true });
    } catch (err) { fail(res, err); }
  })
);

// PUT /api/products/category-subs/rename — { category, from, to } (products in this category only)
router.put(
  "/rename",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    try {
      const { settings, cats, subs } = await load();
      const { type, name: cat } = typeOf(cats, clean(req.body.category));
      const from = clean(req.body.from), to = clean(req.body.to);
      if (!from || !to) return res.status(400).json({ success: false, error: "Name is empty" });
      const r = await Product.updateMany({ type, brand: new RegExp(`^\\s*${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i") }, { $set: { brand: to } });
      subs[cat] = [...new Set((subs[cat] || []).map((b) => (same(b, from) ? to : b)).concat(to))];
      await save(settings, subs, to);
      await logAudit({ action: "sub-rename", entity: "Product", user: req.user, details: { category: cat, from, to, products: r.modifiedCount } });
      res.json({ success: true, data: { updated: r.modifiedCount } });
    } catch (err) { fail(res, err); }
  })
);

// DELETE /api/products/category-subs — { category, name } its products go to "Others" (no brand)
router.delete(
  "/",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    try {
      const { settings, cats, subs } = await load();
      const { type, name: cat } = typeOf(cats, clean(req.body.category));
      const name = clean(req.body.name);
      const r = await Product.updateMany({ type, brand: new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i") }, { $set: { brand: "" } });
      subs[cat] = (subs[cat] || []).filter((b) => !same(b, name));
      await save(settings, subs);
      await logAudit({ action: "sub-delete", entity: "Product", user: req.user, details: { category: cat, name, products: r.modifiedCount } });
      res.json({ success: true, data: { updated: r.modifiedCount } });
    } catch (err) { fail(res, err); }
  })
);

// PUT /api/products/category-subs/assign — { productIds: [...], sub } ("" = Others)
router.put(
  "/assign",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    const ids = (Array.isArray(req.body.productIds) ? req.body.productIds : []).filter((id) => mongoose.isValidObjectId(id));
    if (!ids.length) return res.status(400).json({ success: false, error: "No products chosen" });
    const sub = clean(req.body.sub);
    const r = await Product.updateMany({ _id: { $in: ids } }, { $set: { brand: sub } });
    if (sub) {
      const settings = await Settings.getSettings();
      await save(settings, { ...(settings.categorySubs || {}) }, sub);
    }
    res.json({ success: true, data: { updated: r.modifiedCount } });
  })
);

module.exports = router;
