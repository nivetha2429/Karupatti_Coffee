const express = require("express");
const router = express.Router();
const Voucher = require("../models/Voucher");
const { verifyToken } = require("../middleware/auth");

// POST /api/vouchers/validate — validate a voucher code (no auth)
router.post("/validate", async (req, res) => {
  try {
    const { code, orderAmount } = req.body;
    if (!code) return res.status(400).json({ error: "Voucher code required" });

    const voucher = await Voucher.findOne({ code: code.toUpperCase(), isActive: true });
    if (!voucher) return res.status(404).json({ error: "Invalid or expired voucher code" });

    // Check expiry
    if (voucher.expiresAt && new Date() > voucher.expiresAt) {
      return res.status(400).json({ error: "Voucher has expired" });
    }

    // Check usage limit
    if (voucher.usageLimit && voucher.usedCount >= voucher.usageLimit) {
      return res.status(400).json({ error: "Voucher usage limit reached" });
    }

    // Check minimum order
    if (orderAmount && orderAmount < voucher.minOrderAmount) {
      return res.status(400).json({
        error: `Minimum order amount is ₹${voucher.minOrderAmount}`,
      });
    }

    // Calculate discount
    let discount = 0;
    if (voucher.discountType === "percentage") {
      discount = ((orderAmount || 0) * voucher.discountValue) / 100;
      if (voucher.maxDiscount) discount = Math.min(discount, voucher.maxDiscount);
    } else {
      discount = voucher.discountValue;
    }

    // Increment usage
    voucher.usedCount += 1;
    await voucher.save();

    res.json({
      valid: true,
      code: voucher.code,
      discountType: voucher.discountType,
      discountValue: voucher.discountValue,
      discount: Math.round(discount * 100) / 100,
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to validate voucher" });
  }
});

// GET /api/vouchers — list all vouchers (auth required)
router.get("/", verifyToken, async (req, res) => {
  try {
    const vouchers = await Voucher.find().sort({ createdAt: -1 });
    res.json(vouchers);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch vouchers" });
  }
});

// POST /api/vouchers — create voucher (auth required)
router.post("/", verifyToken, async (req, res) => {
  try {
    const { code, discountType, discountValue, minOrderAmount, maxDiscount, usageLimit, expiresAt } = req.body;
    if (!code || !discountValue) {
      return res.status(400).json({ error: "Code and discount value required" });
    }

    const exists = await Voucher.findOne({ code: code.toUpperCase() });
    if (exists) return res.status(400).json({ error: "Voucher code already exists" });

    const voucher = await Voucher.create({
      code, discountType, discountValue, minOrderAmount, maxDiscount, usageLimit, expiresAt,
    });
    res.status(201).json({ success: true, voucher });
  } catch (err) {
    res.status(500).json({ error: "Failed to create voucher" });
  }
});

// PUT /api/vouchers/:id — update voucher (auth required)
router.put("/:id", verifyToken, async (req, res) => {
  try {
    const voucher = await Voucher.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!voucher) return res.status(404).json({ error: "Voucher not found" });
    res.json({ success: true, voucher });
  } catch (err) {
    res.status(500).json({ error: "Failed to update voucher" });
  }
});

// DELETE /api/vouchers/:id — delete voucher (auth required)
router.delete("/:id", verifyToken, async (req, res) => {
  try {
    const voucher = await Voucher.findByIdAndDelete(req.params.id);
    if (!voucher) return res.status(404).json({ error: "Voucher not found" });
    res.json({ success: true, deleted: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete voucher" });
  }
});

module.exports = router;
