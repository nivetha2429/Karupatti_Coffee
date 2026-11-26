const mongoose = require("mongoose");

/**
 * A bill put on hold at the counter. Stored in MongoDB so every counter sees it
 * and it survives a browser refresh / device change. Deleted when resumed or discarded.
 */
const heldBillSchema = new mongoose.Schema(
  {
    clientId: { type: String, required: true, unique: true }, // id made by the counter (works offline)
    items: { type: [mongoose.Schema.Types.Mixed], default: [] },
    tableNo: { type: String, default: "" },
    orderType: { type: String, default: "dine-in" },
    customer: { type: mongoose.Schema.Types.Mixed, default: null },
    discountAmount: { type: Number, default: 0 },
    discountCode: { type: String, default: "" },
    heldBy: { type: String, default: "" },
    heldAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

heldBillSchema.index({ heldAt: 1 });

module.exports = mongoose.model("HeldBill", heldBillSchema);
