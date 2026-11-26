const express = require("express");
const router = express.Router();
const { verifyToken } = require("../middleware/auth");
const roleCheck = require("../middleware/roleCheck");
const Product = require("../models/Product");
const StockLog = require("../models/StockLog");
const Settings = require("../models/Settings");
const asyncHandler = require("../middleware/asyncHandler");
const { logAudit } = require("../config/audit");

/** Reorder point for a product: its own setting, else the shop-wide one. */
const limitFor = (p, shopLimit) => (p.lowStockAlert > 0 ? p.lowStockAlert : shopLimit);

// POST /adjust - Adjust product stock (admin/manager only)
router.post(
  "/adjust",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    const { productId, quantity, type, reason, reference } = req.body;

    if (!productId || quantity === undefined || !type) {
      return res.status(400).json({
        success: false,
        error: "Product ID, quantity, and type required",
      });
    }

    if (typeof quantity !== "number" || !Number.isFinite(quantity)) {
      return res.status(400).json({ success: false, error: "Quantity must be a number" });
    }

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ success: false, error: "Product not found" });
    }

    const previousStock = product.stock || 0;
    const newStock = Math.max(0, previousStock + quantity);

    // Taking more out than exists is a counting mistake worth surfacing rather
    // than silently clamping to zero.
    if (quantity < 0 && previousStock + quantity < 0) {
      return res.status(400).json({
        success: false,
        error: `Only ${previousStock} ${product.unit || "pcs"} in stock — cannot remove ${Math.abs(quantity)}.`,
      });
    }

    // Atomic update to prevent race conditions. Adjusting stock at all means
    // this product is stock-tracked, so turn the flag on in the same write.
    await Product.findByIdAndUpdate(productId, { $set: { stock: newStock, trackStock: true } });

    const log = await StockLog.create({
      productId,
      type,
      quantity,
      previousStock,
      newStock,
      reason: reason || "",
      reference: reference || "",
      userId: req.user.id,
    });

    await logAudit({ action: "stock-adjust", entity: "Product", entityId: productId, user: req.user, details: { type, quantity, previousStock, newStock } });

    const updatedProduct = await Product.findById(productId);
    res.json({
      success: true,
      data: { product: updatedProduct, log },
    });
  })
);

/**
 * POST /bulk-adjust — one stock movement across many products (a delivery, a
 * stock-take). Body: { entries: [{ productId, quantity }], type, reason }
 * Entries are validated first so a bad row doesn't leave a half-applied batch.
 */
router.post(
  "/bulk-adjust",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    const { entries, type, reason, reference } = req.body;
    if (!Array.isArray(entries) || entries.length === 0) {
      return res.status(400).json({ success: false, error: "entries must be a non-empty array" });
    }
    if (!type) return res.status(400).json({ success: false, error: "type required" });

    const ids = entries.map((e) => e.productId);
    const products = await Product.find({ _id: { $in: ids } });
    const byId = new Map(products.map((p) => [String(p._id), p]));

    const problems = [];
    for (const e of entries) {
      const p = byId.get(String(e.productId));
      if (!p) { problems.push({ productId: e.productId, error: "Product not found" }); continue; }
      const q = Number(e.quantity);
      if (!Number.isFinite(q) || q === 0) { problems.push({ productId: e.productId, name: p.name, error: "Quantity must be a non-zero number" }); continue; }
      if (q < 0 && (p.stock || 0) + q < 0) {
        problems.push({ productId: e.productId, name: p.name, error: `Only ${p.stock || 0} in stock` });
      }
    }
    if (problems.length) {
      return res.status(400).json({ success: false, error: "Nothing was applied — fix these rows first", problems });
    }

    const logs = [];
    const ops = [];
    for (const e of entries) {
      const p = byId.get(String(e.productId));
      const q = Number(e.quantity);
      const previousStock = p.stock || 0;
      const newStock = Math.max(0, previousStock + q);
      ops.push({ updateOne: { filter: { _id: p._id }, update: { $set: { stock: newStock, trackStock: true } } } });
      logs.push({
        productId: p._id, type, quantity: q, previousStock, newStock,
        reason: reason || "", reference: reference || "", userId: req.user.id,
      });
    }

    await Product.bulkWrite(ops, { ordered: true });
    await StockLog.insertMany(logs);
    await logAudit({ action: "stock-bulk-adjust", entity: "Product", user: req.user, details: { count: logs.length, type } });

    res.json({ success: true, data: { applied: logs.length } });
  })
);

// GET /low - Products at or below their reorder point
router.get(
  "/low",
  verifyToken,
  asyncHandler(async (req, res) => {
    const settings = await Settings.getSettings();
    const shopLimit = Number(req.query.threshold) || settings.lowStockThreshold || 10;

    // Only stock-tracked products can be "low" — a cup of tea is made to order
    const tracked = await Product.find({ trackStock: true }).sort({ stock: 1 });
    const products = tracked.filter((p) => (p.stock || 0) <= limitFor(p, shopLimit));

    res.json({ success: true, data: products });
  })
);

// GET /log - Get stock log
router.get(
  "/log",
  verifyToken,
  asyncHandler(async (req, res) => {
    const { productId, type, limit, skip, from, to } = req.query;

    const filter = {};
    if (productId) filter.productId = productId;
    if (type) filter.type = String(type);
    if (from || to) {
      filter.createdAt = {};
      if (from) filter.createdAt.$gte = new Date(from);
      if (to) filter.createdAt.$lte = new Date(to);
    }

    const queryLimit = Math.min(parseInt(limit) || 100, 1000);
    const querySkip = parseInt(skip) || 0;

    const [logs, total] = await Promise.all([
      StockLog.find(filter)
        .populate("productId", "name unit")
        .populate("userId", "username")
        .sort({ createdAt: -1 })
        .limit(queryLimit)
        .skip(querySkip),
      StockLog.countDocuments(filter),
    ]);

    res.json({ success: true, data: logs, total });
  })
);

// GET /summary - Get stock summary (tracked products only)
router.get(
  "/summary",
  verifyToken,
  asyncHandler(async (req, res) => {
    const settings = await Settings.getSettings();
    const shopLimit = settings.lowStockThreshold || 10;

    const [total, tracked] = await Promise.all([
      Product.countDocuments({}),
      Product.find({ trackStock: true }).select("stock lowStockAlert purchaseRate"),
    ]);

    const totalStock = tracked.reduce((s, p) => s + (p.stock || 0), 0);
    const stockValue = tracked.reduce((s, p) => s + (p.stock || 0) * (p.purchaseRate || 0), 0);
    const outOfStock = tracked.filter((p) => (p.stock || 0) <= 0).length;
    const lowStockCount = tracked.filter(
      (p) => (p.stock || 0) > 0 && (p.stock || 0) <= limitFor(p, shopLimit)
    ).length;

    res.json({
      success: true,
      data: {
        totalProducts: total,
        trackedProducts: tracked.length,
        totalStock,
        stockValue: Math.round(stockValue * 100) / 100,
        lowStockCount,
        outOfStock,
        threshold: shopLimit,
      },
    });
  })
);

module.exports = router;
