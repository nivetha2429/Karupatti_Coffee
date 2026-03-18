const express = require("express");
const router = express.Router();
const Order = require("../models/Order");
const { verifyToken } = require("../middleware/auth");

// POST /api/orders — create order (no auth needed for POS)
router.post("/", async (req, res) => {
  try {
    const { order, total, discount, grandTotal, paymentMethod, tableNo } = req.body;

    if (!order || !Array.isArray(order) || order.length === 0) {
      return res.status(400).json({ error: "Order items required" });
    }
    if (!paymentMethod) {
      return res.status(400).json({ error: "Payment method required" });
    }

    const now = new Date();
    const newOrder = await Order.create({
      order,
      total: total || grandTotal,
      discount: discount || 0,
      grandTotal,
      paymentMethod,
      tableNo: tableNo || "01",
      date: now.toISOString().split("T")[0],
      time: now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true }),
    });

    res.status(201).json({
      status: "success",
      saved: true,
      id: newOrder._id,
      billNo: newOrder.billNo,
      orderNumber: newOrder.orderNumber,
    });
  } catch (err) {
    console.error("Failed to create order:", err);
    res.status(500).json({ error: "Failed to create order" });
  }
});

// GET /api/orders — list orders (auth required)
router.get("/", verifyToken, async (req, res) => {
  try {
    const { date, status, page = 1, limit = 50 } = req.query;
    const filter = {};
    if (date) filter.date = date;
    if (status) filter.status = status;

    const orders = await Order.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(Number(limit));

    const total = await Order.countDocuments(filter);
    res.json({ orders, total, page: Number(page), pages: Math.ceil(total / limit) });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch orders" });
  }
});

// GET /api/orders/today — today's orders summary (auth required)
router.get("/today", verifyToken, async (req, res) => {
  try {
    const today = new Date().toISOString().split("T")[0];
    const orders = await Order.find({ date: today, status: "completed" });

    const totalRevenue = orders.reduce((sum, o) => sum + o.grandTotal, 0);
    const totalOrders = orders.length;
    const totalItems = orders.reduce(
      (sum, o) => sum + o.order.reduce((s, i) => s + i.amount, 0), 0
    );

    res.json({ date: today, totalOrders, totalRevenue, totalItems, orders });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch today's orders" });
  }
});

// GET /api/orders/:id — get order by ID or order number (auth required)
router.get("/:id", verifyToken, async (req, res) => {
  try {
    let order;
    if (req.params.id.startsWith("#")) {
      order = await Order.findOne({ orderNumber: req.params.id });
    } else {
      order = await Order.findById(req.params.id);
    }
    if (!order) return res.status(404).json({ error: "Order not found" });
    res.json(order);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch order" });
  }
});

// PATCH /api/orders/:id/cancel — cancel order (auth required)
router.patch("/:id/cancel", verifyToken, async (req, res) => {
  try {
    const order = await Order.findByIdAndUpdate(
      req.params.id,
      { status: "cancelled" },
      { new: true }
    );
    if (!order) return res.status(404).json({ error: "Order not found" });
    res.json({ success: true, order });
  } catch (err) {
    res.status(500).json({ error: "Failed to cancel order" });
  }
});

// PATCH /api/orders/:id/receipt — mark receipt as printed (auth required)
router.patch("/:id/receipt", verifyToken, async (req, res) => {
  try {
    const order = await Order.findByIdAndUpdate(
      req.params.id,
      { receiptPrinted: true },
      { new: true }
    );
    if (!order) return res.status(404).json({ error: "Order not found" });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to update receipt status" });
  }
});

// PUT /api/orders/:id — update order (auth required)
router.put("/:id", verifyToken, async (req, res) => {
  try {
    const order = await Order.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!order) return res.status(404).json({ error: "Order not found" });
    res.json({ success: true, updated: true, order });
  } catch (err) {
    res.status(500).json({ error: "Failed to update order" });
  }
});

// DELETE /api/orders/:id — delete order (auth required)
router.delete("/:id", verifyToken, async (req, res) => {
  try {
    const order = await Order.findByIdAndDelete(req.params.id);
    if (!order) return res.status(404).json({ error: "Order not found" });
    res.json({ success: true, deleted: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete order" });
  }
});

module.exports = router;
