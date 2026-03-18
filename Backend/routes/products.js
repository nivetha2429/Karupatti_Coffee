const express = require("express");
const router = express.Router();
const Product = require("../models/Product");
const { verifyToken } = require("../middleware/auth");

// GET /api/products — list all products
router.get("/", async (req, res) => {
  try {
    const { category, available } = req.query;
    const filter = {};
    if (category) filter.type = Number(category);
    if (available !== undefined) filter.isAvailable = available === "true";

    const products = await Product.find(filter).sort({ type: 1, name: 1 });
    res.json(products);
  } catch (err) {
    console.error("Failed to fetch products:", err);
    res.status(500).json({ error: "Failed to fetch products" });
  }
});

// GET /api/products/categories — list distinct categories
router.get("/categories", async (req, res) => {
  try {
    const categories = await Product.distinct("type");
    res.json(categories.sort((a, b) => a - b));
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch categories" });
  }
});

// GET /api/products/:id
router.get("/:id", async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ error: "Product not found" });
    res.json(product);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch product" });
  }
});

// POST /api/products — add product (auth required)
router.post("/", verifyToken, async (req, res) => {
  try {
    const { name, price, mrp, purchaseRate, type, description, imageUrl } = req.body;
    if (!name || typeof price !== "number" || !type) {
      return res.status(400).json({ error: "Missing required fields: name, price, type" });
    }

    const product = await Product.create({
      name, price, mrp, purchaseRate, type, description, imageUrl,
    });
    res.status(201).json({ success: true, item: product });
  } catch (err) {
    console.error("Failed to add product:", err);
    res.status(500).json({ error: "Failed to add product" });
  }
});

// POST /api/products/bulk — bulk create products (auth required)
router.post("/bulk", verifyToken, async (req, res) => {
  try {
    const { products } = req.body;
    if (!Array.isArray(products)) {
      return res.status(400).json({ error: "Products must be an array" });
    }
    const created = await Product.insertMany(products);
    res.status(201).json({ success: true, count: created.length });
  } catch (err) {
    res.status(500).json({ error: "Failed to bulk create products" });
  }
});

// PUT /api/products/:id — update product (auth required)
router.put("/:id", verifyToken, async (req, res) => {
  try {
    const product = await Product.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!product) return res.status(404).json({ error: "Product not found" });
    res.json({ success: true, item: product });
  } catch (err) {
    res.status(500).json({ error: "Failed to update product" });
  }
});

// PATCH /api/products/:id/toggle — toggle availability (auth required)
router.patch("/:id/toggle", verifyToken, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ error: "Product not found" });

    product.isAvailable = !product.isAvailable;
    await product.save();
    res.json({ success: true, isAvailable: product.isAvailable });
  } catch (err) {
    res.status(500).json({ error: "Failed to toggle availability" });
  }
});

// DELETE /api/products/:id — delete product (auth required)
router.delete("/:id", verifyToken, async (req, res) => {
  try {
    const product = await Product.findByIdAndDelete(req.params.id);
    if (!product) return res.status(404).json({ error: "Product not found" });
    res.json({ success: true, deleted: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete product" });
  }
});

module.exports = router;
