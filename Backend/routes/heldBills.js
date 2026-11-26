const express = require("express");
const router = express.Router();
const HeldBill = require("../models/HeldBill");
const { verifyToken } = require("../middleware/auth");
const asyncHandler = require("../middleware/asyncHandler");

const toClient = (b) => ({
  id: b.clientId,
  items: b.items || [],
  tableNo: b.tableNo,
  orderType: b.orderType,
  customer: b.customer,
  discountAmount: b.discountAmount,
  discountCode: b.discountCode,
  heldBy: b.heldBy,
  createdAt: b.heldAt,
  synced: true,
});

// GET /api/held-bills — every bill on hold, oldest first
router.get(
  "/",
  verifyToken,
  asyncHandler(async (req, res) => {
    const bills = await HeldBill.find().sort({ heldAt: 1 }).lean();
    res.json({ success: true, data: bills.map(toClient) });
  })
);

// POST /api/held-bills — save (or re-save) a held bill by its counter id
router.post(
  "/",
  verifyToken,
  asyncHandler(async (req, res) => {
    const b = req.body || {};
    const clientId = String(b.id || "").trim();
    if (!clientId) return res.status(400).json({ success: false, error: "id is required" });
    if (!Array.isArray(b.items) || b.items.length === 0) {
      return res.status(400).json({ success: false, error: "A held bill needs at least one item" });
    }
    const doc = await HeldBill.findOneAndUpdate(
      { clientId },
      {
        $set: {
          items: b.items.slice(0, 500),
          tableNo: String(b.tableNo || ""),
          orderType: String(b.orderType || "dine-in"),
          customer: b.customer || null,
          discountAmount: Number(b.discountAmount) || 0,
          discountCode: String(b.discountCode || ""),
          heldBy: req.user?.username || "",
          heldAt: b.createdAt ? new Date(b.createdAt) : new Date(),
        },
      },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    ).lean();
    res.status(201).json({ success: true, data: toClient(doc) });
  })
);

// DELETE /api/held-bills/:id — resumed or discarded. 404 = another counter already took it.
router.delete(
  "/:id",
  verifyToken,
  asyncHandler(async (req, res) => {
    const r = await HeldBill.deleteOne({ clientId: String(req.params.id) });
    if (!r.deletedCount) return res.status(404).json({ success: false, error: "Already resumed on another counter" });
    res.json({ success: true });
  })
);

module.exports = router;
