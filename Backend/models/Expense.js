const mongoose = require("mongoose");

const expenseSchema = new mongoose.Schema(
  {
    category: { type: String, required: true },
    amount: { type: Number, required: true },
    notes: { type: String, default: "" },
    type: { type: String, enum: ["in", "out"], default: "out" },
    method: { type: String, default: "Cash" },
    date: { type: String, required: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Expense", expenseSchema);
