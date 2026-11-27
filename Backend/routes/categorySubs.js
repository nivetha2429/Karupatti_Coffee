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
    // sub null/undefined (with a category) = keep each product's sub as it is
    const keepSub = req.body.sub === undefined || req.body.sub === null;
    const sub = keepSub ? "" : clean(req.body.sub);
    const set = keepSub ? {} : { brand: sub };
    if (keepSub && !req.body.category) return res.status(400).json({ success: false, error: "Nothing to change" });
    const { settings, cats, subs } = await load();
    // Optional category: also moves the products into that category
    let catName = null;
    if (req.body.category) {
      try { const t = typeOf(cats, clean(req.body.category)); set.type = t.type; catName = t.name; }
      catch (err) { return fail(res, err); }
    }
    const r = await Product.updateMany({ _id: { $in: ids } }, { $set: set });
    if (sub) {
      if (catName) {
        const list = subs[catName] || [];
        if (!list.some((x) => same(x, sub))) subs[catName] = [...list, sub];
      }
      await save(settings, subs, sub);
    }
    res.json({ success: true, data: { updated: r.modifiedCount } });
  })
);

// POST /api/products/category-subs/merge — { from, into, sub }
// Turns a whole category into a sub of another one: its products move into
// `into` with sub `sub` (default: the old category name), and `from` is removed.
router.post(
  "/merge",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    const { settings, cats, subs } = await load();
    let from, into;
    try { from = typeOf(cats, clean(req.body.from)); into = typeOf(cats, clean(req.body.into)); }
    catch (err) { return fail(res, err); }
    if (from.type === into.type) return res.status(400).json({ success: false, error: "Pick a different category to move into" });
    const sub = clean(req.body.sub) || from.name;

    // 1. Products of `from` → `into`, all under the new sub
    const moved = await Product.updateMany({ type: from.type }, { $set: { type: into.type, brand: sub } });

    // 2. Drop `from` from the list: every category after it moves up one slot.
    //    Ascending order is safe — the slot just below is always empty by then.
    const ops = [];
    for (let t = from.type + 1; t <= cats.length; t++) {
      ops.push({ updateMany: { filter: { type: t }, update: { $set: { type: t - 1 } } } });
    }
    if (ops.length) await Product.bulkWrite(ops, { ordered: true });

    settings.productCategories = cats.filter((_, i) => i !== from.type - 1);
    const list = subs[into.name] || [];
    if (!list.some((x) => same(x, sub))) subs[into.name] = [...list, sub];
    delete subs[from.name];
    await save(settings, subs, sub);

    await logAudit({
      action: "category-merge", entity: "Settings", user: req.user,
      details: { from: from.name, into: into.name, sub, products: moved.modifiedCount },
    }).catch(() => {});

    res.json({ success: true, data: { moved: moved.modifiedCount, categories: settings.productCategories } });
  })
);

module.exports = router;
