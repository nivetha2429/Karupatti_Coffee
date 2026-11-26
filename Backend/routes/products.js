const express = require("express");
const router = express.Router();
const Product = require("../models/Product");
const Settings = require("../models/Settings");
const { verifyToken } = require("../middleware/auth");
const roleCheck = require("../middleware/roleCheck");
const asyncHandler = require("../middleware/asyncHandler");
const { logAudit } = require("../config/audit");
const { deleteImageByUrl } = require("../config/images");
const autoImage = require("../config/autoImage");
const { nextCode } = require("../config/productCodes");

/** Everything a client may write on a product. */
const WRITABLE = [
  "name", "price", "mrp", "purchaseRate", "type", "brand",
  "sku", "barcode", "hsn", "unit", "description", "imageUrl", "imageQuery",
  "favorite", "isAvailable", "stock", "trackStock", "lowStockAlert",
  "taxRate", "sortOrder", "variants",
];

const NUMERIC = new Set(["price", "mrp", "purchaseRate", "type", "stock", "lowStockAlert", "taxRate", "sortOrder"]);
const BOOLEAN = new Set(["favorite", "isAvailable", "trackStock"]);

/** Pick + coerce writable fields out of a request body. */
function pickFields(body, { partial = true } = {}) {
  const out = {};
  for (const key of WRITABLE) {
    if (body[key] === undefined) {
      if (partial) continue;
      continue;
    }
    let v = body[key];
    if (NUMERIC.has(key)) {
      v = Number(v);
      if (!Number.isFinite(v)) continue;
      if (key !== "sortOrder" && v < 0) v = 0;
    } else if (BOOLEAN.has(key)) {
      v = Boolean(v);
    } else if (key === "variants") {
      if (!Array.isArray(v)) continue;
      v = v
        .map((x) => ({
          name: String(x?.name ?? "").trim(),
          price: Number(x?.price),
          sku: String(x?.sku ?? "").trim(),
          isAvailable: x?.isAvailable !== false,
        }))
        .filter((x) => x.name && Number.isFinite(x.price) && x.price >= 0);
    } else {
      v = String(v ?? "").trim();
    }
    out[key] = v;
  }
  return out;
}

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

/**
 * The category remap below parks rows on a negative `type` between the two
 * phases. If the process dies mid-way those rows would be invisible, so every
 * category operation heals any leftovers first.
 */
async function healParkedTypes() {
  const parked = await Product.find({ type: { $lt: 0 } }).select("_id type");
  if (!parked.length) return 0;
  await Product.bulkWrite(
    parked.map((p) => ({
      updateOne: { filter: { _id: p._id }, update: { $set: { type: Math.abs(p.type) } } },
    }))
  );
  return parked.length;
}

// ---------------------------------------------------------------------------
// Collection routes — these must stay ABOVE "/:id" or Express will treat
// "categories", "brands" etc. as an id.
// ---------------------------------------------------------------------------

// GET /api/products — list with search + filters
// Authenticated: all fields. Unauthenticated: hide purchaseRate.
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const { category, available, brand, search, stock } = req.query;
    const filter = {};
    if (category) filter.type = Number(category);
    if (available !== undefined) filter.isAvailable = available === "true";
    if (brand) filter.brand = brand;

    if (search) {
      const rx = new RegExp(String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [{ name: rx }, { sku: rx }, { barcode: rx }, { brand: rx }];
    }

    if (stock === "out") filter.$and = [{ trackStock: true }, { stock: { $lte: 0 } }];
    else if (stock === "in") filter.$and = [{ trackStock: true }, { stock: { $gt: 0 } }];

    // Check if authenticated (optional auth)
    let authenticated = false;
    try {
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        const jwt = require("jsonwebtoken");
        const { JWT_SECRET } = require("../config/jwt");
        jwt.verify(authHeader.split(" ")[1], JWT_SECRET);
        authenticated = true;
      }
    } catch {}

    const query = Product.find(filter).sort({ type: 1, sortOrder: 1, name: 1 });
    if (!authenticated) query.select("-purchaseRate");
    let products = await query;

    // "low" needs the shop threshold, so it is filtered after the fetch
    if (stock === "low") {
      const settings = await Settings.getSettings();
      const shopLimit = settings.lowStockThreshold ?? 10;
      products = products.filter((p) => {
        if (!p.trackStock) return false;
        const limit = p.lowStockAlert > 0 ? p.lowStockAlert : shopLimit;
        return (p.stock || 0) <= limit;
      });
    }

    res.json({ success: true, data: products });
  })
);

// GET /api/products/categories — list distinct categories in use
router.get(
  "/categories",
  asyncHandler(async (req, res) => {
    const categories = await Product.distinct("type");
    res.json({ success: true, data: categories.sort((a, b) => a - b) });
  })
);

// GET /api/products/stats — counts per category and per brand, plus orphans
router.get(
  "/stats",
  verifyToken,
  asyncHandler(async (req, res) => {
    const settings = await Settings.getSettings();
    const cats = settings.productCategories || [];
    const shopLimit = settings.lowStockThreshold ?? 10;

    const [byType, byBrand, all] = await Promise.all([
      Product.aggregate([{ $group: { _id: "$type", count: { $sum: 1 } } }]),
      Product.aggregate([{ $group: { _id: "$brand", count: { $sum: 1 } } }]),
      Product.find({}).select("stock trackStock lowStockAlert purchaseRate price type"),
    ]);

    const typeCounts = {};
    byType.forEach((r) => { typeCounts[r._id] = r.count; });

    const categories = cats.map((name, i) => ({
      name, type: i + 1, count: typeCounts[i + 1] || 0,
    }));

    // Products pointing at a category slot that no longer exists
    const orphanTypes = Object.keys(typeCounts)
      .map(Number)
      .filter((t) => t < 1 || t > cats.length);
    const orphanCount = orphanTypes.reduce((s, t) => s + typeCounts[t], 0);

    const tracked = all.filter((p) => p.trackStock);
    const lowStock = tracked.filter(
      (p) => (p.stock || 0) <= (p.lowStockAlert > 0 ? p.lowStockAlert : shopLimit)
    ).length;
    const outOfStock = tracked.filter((p) => (p.stock || 0) <= 0).length;
    const stockValue = tracked.reduce((s, p) => s + (p.stock || 0) * (p.purchaseRate || 0), 0);

    res.json({
      success: true,
      data: {
        totalProducts: all.length,
        categories,
        brands: byBrand
          .filter((b) => b._id)
          .map((b) => ({ name: b._id, count: b.count }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        uncategorisedBrandCount: (byBrand.find((b) => !b._id) || {}).count || 0,
        trackedProducts: tracked.length,
        lowStock,
        outOfStock,
        stockValue: Math.round(stockValue * 100) / 100,
        orphanCount,
        orphanTypes,
      },
    });
  })
);

/**
 * PUT /api/products/categories — rename / reorder / remove categories safely.
 *
 * A category's position in the list IS the product's `type`, so any change to
 * the order or length has to move products with it. Body:
 *   categories : the full new ordered list of names
 *   renames    : { "<old name>": "<new name>" }, applied before matching
 *   reassign   : { "<old name>": <0-based index in the new list> } for removals
 *
 * Removing a category that still holds products without a reassign target
 * returns 409 listing exactly what needs a decision — nothing is written.
 */
router.put(
  "/categories",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    await healParkedTypes();

    const { renames = {}, reassign = {} } = req.body;
    const newCats = cleanNameList(req.body.categories);
    if (!newCats || newCats.length === 0) {
      return res.status(400).json({ success: false, error: "categories must be a non-empty array of names" });
    }

    const settings = await Settings.getSettings();
    const oldCats = settings.productCategories || [];

    // Apply renames to the old names, then match by name to find each new slot
    const effectiveOld = oldCats.map((n) => {
      const renamed = renames[n];
      return renamed === undefined ? n : String(renamed).trim();
    });
    const lowerNew = newCats.map((n) => n.toLowerCase());

    const remap = new Map();       // oldType -> newType | null (no products, just dropped)
    const needsDecision = [];

    for (let i = 0; i < oldCats.length; i++) {
      const oldType = i + 1;
      const j = lowerNew.indexOf(effectiveOld[i].toLowerCase());
      if (j >= 0) { remap.set(oldType, j + 1); continue; }

      const count = await Product.countDocuments({ type: oldType });
      if (count === 0) { remap.set(oldType, null); continue; }

      const target = reassign[oldCats[i]];
      if (target === undefined || target === null || target === "") {
        needsDecision.push({ category: oldCats[i], type: oldType, productCount: count });
        continue;
      }
      const t = Number(target);
      if (!Number.isInteger(t) || t < 0 || t >= newCats.length) {
        return res.status(400).json({
          success: false,
          error: `reassign target for "${oldCats[i]}" must be an index between 0 and ${newCats.length - 1}`,
        });
      }
      remap.set(oldType, t + 1);
    }

    if (needsDecision.length) {
      return res.status(409).json({
        success: false,
        error: "Some categories still hold products. Choose where those products should go.",
        needsReassign: needsDecision,
      });
    }

    // Two phases in one ordered bulkWrite: park on a negative type, then land.
    // Without the parking step a swap (1→2 and 2→1) would merge both into one.
    const moves = [...remap.entries()].filter(([o, n]) => n !== null && o !== n);
    if (moves.length) {
      const ops = [];
      for (const [oldType] of moves) {
        ops.push({ updateMany: { filter: { type: oldType }, update: { $set: { type: -oldType } } } });
      }
      for (const [oldType, newType] of moves) {
        ops.push({ updateMany: { filter: { type: -oldType }, update: { $set: { type: newType } } } });
      }
      await Product.bulkWrite(ops, { ordered: true });
    }

    settings.productCategories = newCats;
    // Sub-lists follow their category: renamed → moved to the new name, removed → dropped
    const subs = { ...(settings.categorySubs || {}) };
    for (const [from, to] of Object.entries(renames || {})) {
      if (subs[from] && to && from !== to) { subs[to] = [...new Set([...(subs[to] || []), ...subs[from]])]; delete subs[from]; }
    }
    for (const k of Object.keys(subs)) if (!newCats.includes(k)) delete subs[k];
    settings.categorySubs = subs;
    settings.markModified("categorySubs");
    await settings.save();

    await logAudit({
      action: "categories-update", entity: "Settings", user: req.user,
      details: { from: oldCats, to: newCats, moved: moves.length },
    });

    res.json({ success: true, data: { categories: newCats, remapped: moves.length } });
  })
);

/**
 * PUT /api/products/brands — rename / remove brands.
 * Brands are stored by name on the product, so this is a straight relabel.
 * Body: { brands: [...], renames: { old: new }, reassign: { old: "<brand>"|"" } }
 */
router.put(
  "/brands",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    const { renames = {}, reassign = {} } = req.body;
    const newBrands = cleanNameList(req.body.brands);
    if (newBrands === null) {
      return res.status(400).json({ success: false, error: "brands must be an array of names" });
    }

    const settings = await Settings.getSettings();
    const oldBrands = settings.productBrands || [];
    const ops = [];

    for (const [from, toRaw] of Object.entries(renames)) {
      const to = String(toRaw ?? "").trim();
      if (!from || !to || from === to) continue;
      ops.push({ updateMany: { filter: { brand: from }, update: { $set: { brand: to } } } });
    }

    const lowerNew = newBrands.map((b) => b.toLowerCase());
    for (const name of oldBrands) {
      const renamed = renames[name];
      const effective = renamed === undefined ? name : String(renamed).trim();
      if (lowerNew.includes(effective.toLowerCase())) continue;
      // Removed — relabel its products to the chosen brand, or clear the field
      const target = String(reassign[name] ?? "").trim();
      ops.push({ updateMany: { filter: { brand: effective }, update: { $set: { brand: target } } } });
    }

    if (ops.length) await Product.bulkWrite(ops, { ordered: true });

    settings.productBrands = newBrands;
    await settings.save();

    await logAudit({ action: "brands-update", entity: "Settings", user: req.user, details: { to: newBrands } });
    res.json({ success: true, data: { brands: newBrands } });
  })
);

/**
 * POST /api/products/bulk-action — apply one change to many products at once.
 * Body: { ids: [...], action, value }
 * Actions: available | unavailable | category | brand | priceAdjust | delete |
 *          trackStock | untrackStock | lowStockAlert
 */
router.post(
  "/bulk-action",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    const { ids, action, value } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: "ids must be a non-empty array" });
    }
    const filter = { _id: { $in: ids } };
    let result;

    switch (action) {
      case "available":
        result = await Product.updateMany(filter, { $set: { isAvailable: true } });
        break;
      case "unavailable":
        result = await Product.updateMany(filter, { $set: { isAvailable: false } });
        break;
      case "trackStock":
        result = await Product.updateMany(filter, { $set: { trackStock: true } });
        break;
      case "untrackStock":
        result = await Product.updateMany(filter, { $set: { trackStock: false } });
        break;
      case "category": {
        const t = Number(value);
        const settings = await Settings.getSettings();
        if (!Number.isInteger(t) || t < 1 || t > (settings.productCategories || []).length) {
          return res.status(400).json({ success: false, error: "Invalid category" });
        }
        result = await Product.updateMany(filter, { $set: { type: t } });
        break;
      }
      case "brand":
        result = await Product.updateMany(filter, { $set: { brand: String(value ?? "").trim() } });
        break;
      case "lowStockAlert": {
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0) return res.status(400).json({ success: false, error: "Invalid alert level" });
        result = await Product.updateMany(filter, { $set: { lowStockAlert: n } });
        break;
      }
      case "priceAdjust": {
        // value is a percentage: +10 raises by 10%, -5 cuts by 5%
        const pct = Number(value);
        if (!Number.isFinite(pct) || pct <= -100) {
          return res.status(400).json({ success: false, error: "Invalid percentage" });
        }
        const items = await Product.find(filter).select("_id price");
        await Product.bulkWrite(
          items.map((p) => ({
            updateOne: {
              filter: { _id: p._id },
              update: { $set: { price: Math.max(0, Math.round(p.price * (1 + pct / 100) * 100) / 100) } },
            },
          }))
        );
        result = { modifiedCount: items.length };
        break;
      }
      case "delete": {
        const doomed = await Product.find(filter).select("imageUrl").lean();
        result = await Product.deleteMany(filter);
        await Promise.all(doomed.map((p) => deleteImageByUrl(p.imageUrl)));
        break;
      }
      default:
        return res.status(400).json({ success: false, error: `Unknown action "${action}"` });
    }

    await logAudit({
      action: `bulk-${action}`, entity: "Product", user: req.user,
      details: { count: ids.length, value },
    });

    res.json({
      success: true,
      data: { matched: ids.length, modified: result.modifiedCount ?? result.deletedCount ?? 0 },
    });
  })
);

/** POST /api/products/reorder — persist manual ordering inside a category. */
router.post(
  "/reorder",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    const { order } = req.body; // [{ id, sortOrder }]
    if (!Array.isArray(order)) {
      return res.status(400).json({ success: false, error: "order must be an array" });
    }
    const ops = order
      .filter((o) => o && o.id)
      .map((o) => ({
        updateOne: { filter: { _id: o.id }, update: { $set: { sortOrder: Number(o.sortOrder) || 0 } } },
      }));
    if (ops.length) await Product.bulkWrite(ops);
    res.json({ success: true, data: { updated: ops.length } });
  })
);

/** POST /api/products/import — upsert rows matched on sku, then barcode, then name. */
router.post(
  "/import",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    const { rows } = req.body;
    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ success: false, error: "rows must be a non-empty array" });
    }
    if (rows.length > 2000) {
      return res.status(400).json({ success: false, error: "Import is limited to 2000 rows at a time" });
    }

    const settings = await Settings.getSettings();
    const catCount = (settings.productCategories || []).length;

    let created = 0, updated = 0;
    const errors = [];

    for (let i = 0; i < rows.length; i++) {
      const fields = pickFields(rows[i]);
      if (!fields.name) { errors.push({ row: i + 1, error: "name is required" }); continue; }
      if (!Number.isFinite(fields.price)) { errors.push({ row: i + 1, error: "price is required" }); continue; }
      if (!Number.isInteger(fields.type) || fields.type < 1 || fields.type > catCount) {
        errors.push({ row: i + 1, error: `category must be 1..${catCount}` }); continue;
      }

      let existing = null;
      if (fields.sku) existing = await Product.findOne({ sku: fields.sku });
      if (!existing && fields.barcode) existing = await Product.findOne({ barcode: fields.barcode });
      if (!existing) existing = await Product.findOne({ name: fields.name });

      if (existing) {
        await Product.findByIdAndUpdate(existing._id, fields, { runValidators: true });
        updated++;
      } else {
        if (!fields.sku) fields.sku = await nextCode(fields.type, settings.productCategories);
        const p = await Product.create(fields);
        if (!p.imageUrl && autoImage.enabled()) autoImage.enqueue([p._id]);
        created++;
      }
    }

    await logAudit({ action: "import", entity: "Product", user: req.user, details: { created, updated, failed: errors.length } });
    res.json({ success: true, data: { created, updated, failed: errors.length, errors: errors.slice(0, 50) } });
  })
);

// GET /api/products/:id
router.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ success: false, error: "Product not found" });
    res.json({ success: true, data: product });
  })
);

// POST /api/products — add product (auth required)
router.post(
  "/",
  verifyToken,
  asyncHandler(async (req, res) => {
    const fields = pickFields(req.body);
    if (!fields.name || !Number.isFinite(fields.price) || fields.price < 0 || fields.type === undefined) {
      return res.status(400).json({ success: false, error: "Missing required fields: name, price (>= 0), type" });
    }

    const settings = await Settings.getSettings();
    const catCount = (settings.productCategories || []).length;
    if (!Number.isInteger(fields.type) || fields.type < 1 || fields.type > catCount) {
      return res.status(400).json({ success: false, error: `Category must be between 1 and ${catCount}` });
    }

    if (fields.sku) {
      const clash = await Product.findOne({ sku: fields.sku });
      if (clash) return res.status(409).json({ success: false, error: `SKU "${fields.sku}" is already used by ${clash.name}` });
    }
    if (fields.barcode) {
      const clash = await Product.findOne({ barcode: fields.barcode });
      if (clash) return res.status(409).json({ success: false, error: `Barcode "${fields.barcode}" is already used by ${clash.name}` });
    }

    if (!fields.sku) fields.sku = await nextCode(fields.type, settings.productCategories); // auto product code
    const product = await Product.create(fields);
    // No photo given — find one on the web and store it in MongoDB (background)
    if (!product.imageUrl && autoImage.enabled()) autoImage.enqueue([product._id]);
    await logAudit({ action: "create", entity: "Product", entityId: product._id, user: req.user, details: { name: product.name } });
    res.status(201).json({ success: true, data: product });
  })
);

// POST /api/products/bulk — bulk create products (auth required, unchanged contract)
router.post(
  "/bulk",
  verifyToken,
  asyncHandler(async (req, res) => {
    const { products } = req.body;
    if (!Array.isArray(products)) {
      return res.status(400).json({ success: false, error: "Products must be an array" });
    }
    const created = await Product.insertMany(products.map((p) => pickFields(p)));
    await logAudit({ action: "bulk-create", entity: "Product", user: req.user, details: { count: created.length } });
    res.status(201).json({ success: true, data: { count: created.length } });
  })
);

// PUT /api/products/:id — update product (auth required, whitelist fields)
router.put(
  "/:id",
  verifyToken,
  asyncHandler(async (req, res) => {
    const update = pickFields(req.body);

    if (update.type !== undefined) {
      const settings = await Settings.getSettings();
      const catCount = (settings.productCategories || []).length;
      if (!Number.isInteger(update.type) || update.type < 1 || update.type > catCount) {
        return res.status(400).json({ success: false, error: `Category must be between 1 and ${catCount}` });
      }
    }
    if (update.sku) {
      const clash = await Product.findOne({ sku: update.sku, _id: { $ne: req.params.id } });
      if (clash) return res.status(409).json({ success: false, error: `SKU "${update.sku}" is already used by ${clash.name}` });
    }
    if (update.barcode) {
      const clash = await Product.findOne({ barcode: update.barcode, _id: { $ne: req.params.id } });
      if (clash) return res.status(409).json({ success: false, error: `Barcode "${update.barcode}" is already used by ${clash.name}` });
    }

    // SKU cleared in the form → give the next free code in the category
    if (update.sku === "") {
      const cur = await Product.findById(req.params.id).select("type").lean();
      if (cur) update.sku = await nextCode(update.type ?? cur.type);
    }

    const before = update.imageUrl !== undefined ? await Product.findById(req.params.id).select("imageUrl").lean() : null;

    const product = await Product.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
    if (!product) return res.status(404).json({ success: false, error: "Product not found" });

    // Image replaced or removed — drop the old one from MongoDB
    if (before && before.imageUrl && before.imageUrl !== product.imageUrl) {
      await deleteImageByUrl(before.imageUrl);
    }

    await logAudit({ action: "update", entity: "Product", entityId: product._id, user: req.user });
    res.json({ success: true, data: product });
  })
);

// PATCH /api/products/:id/toggle — toggle availability (auth required)
router.patch(
  "/:id/toggle",
  verifyToken,
  asyncHandler(async (req, res) => {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ success: false, error: "Product not found" });

    product.isAvailable = !product.isAvailable;
    await product.save();
    res.json({ success: true, data: { isAvailable: product.isAvailable } });
  })
);

// DELETE /api/products/:id — delete product (auth required)
router.delete(
  "/:id",
  verifyToken,
  asyncHandler(async (req, res) => {
    const product = await Product.findByIdAndDelete(req.params.id);
    if (!product) return res.status(404).json({ success: false, error: "Product not found" });
    await deleteImageByUrl(product.imageUrl);

    await logAudit({ action: "delete", entity: "Product", entityId: product._id, user: req.user, details: { name: product.name } });
    res.json({ success: true, message: "Product deleted" });
  })
);

module.exports = router;
