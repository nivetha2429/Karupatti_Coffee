const express = require("express");
const router = express.Router();
const Expense = require("../models/Expense");
const { verifyToken } = require("../middleware/auth");

// GET /api/expenses — list expenses (auth required)
router.get("/", verifyToken, async (req, res) => {
  try {
    const { date, type } = req.query;
    const filter = {};
    if (date) filter.date = date;
    if (type) filter.type = type;

    const expenses = await Expense.find(filter).sort({ createdAt: -1 });
    res.json(expenses);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch expenses" });
  }
});

// GET /api/expenses/today — today's expenses (auth required)
router.get("/today", verifyToken, async (req, res) => {
  try {
    const today = new Date().toISOString().split("T")[0];
    const expenses = await Expense.find({ date: today });

    const totalIn = expenses
      .filter((e) => e.type === "in")
      .reduce((sum, e) => sum + e.amount, 0);
    const totalOut = expenses
      .filter((e) => e.type === "out")
      .reduce((sum, e) => sum + e.amount, 0);

    res.json({ date: today, expenses, totalIn, totalOut, balance: totalIn - totalOut });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch today's expenses" });
  }
});

// POST /api/expenses — add expense (auth required)
router.post("/", verifyToken, async (req, res) => {
  try {
    const { category, amount, notes, type, method, date } = req.body;
    if (!category || !amount || !date) {
      return res.status(400).json({ error: "Missing required fields: category, amount, date" });
    }

    const expense = await Expense.create({
      category,
      amount: parseFloat(amount),
      notes: notes || "",
      type: (type || "out").toLowerCase(),
      method: method || "Cash",
      date,
    });

    res.status(201).json({ success: true, expense });
  } catch (err) {
    res.status(500).json({ error: "Failed to add expense" });
  }
});

// PUT /api/expenses/:id — update expense (auth required)
router.put("/:id", verifyToken, async (req, res) => {
  try {
    const { type, ...rest } = req.body;
    const updateData = { ...rest };
    if (type) updateData.type = type.toLowerCase();

    const expense = await Expense.findByIdAndUpdate(req.params.id, updateData, { new: true });
    if (!expense) return res.status(404).json({ error: "Expense not found" });
    res.json({ success: true, expense });
  } catch (err) {
    res.status(500).json({ error: "Failed to update expense" });
  }
});

// DELETE /api/expenses/:id — delete expense (auth required)
router.delete("/:id", verifyToken, async (req, res) => {
  try {
    const expense = await Expense.findByIdAndDelete(req.params.id);
    if (!expense) return res.status(404).json({ error: "Expense not found" });
    res.json({ success: true, deleted: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete expense" });
  }
});

module.exports = router;
