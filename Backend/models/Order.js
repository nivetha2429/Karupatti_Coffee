const mongoose = require("mongoose");

const orderItemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
    name: { type: String, required: true },
    price: { type: Number, required: true },
    amount: { type: Number, required: true },
    notes: { type: String, default: "" },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, unique: true },
    billNo: { type: String },
    order: [orderItemSchema],
    total: { type: Number, required: true },
    discount: { type: Number, default: 0 },
    grandTotal: { type: Number, required: true },
    paymentMethod: { type: String, required: true },
    tableNo: { type: String, default: "01" },
    date: { type: String },
    time: { type: String },
    status: { type: String, enum: ["completed", "cancelled"], default: "completed" },
    receiptPrinted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// Auto-generate order number
orderSchema.pre("save", async function (next) {
  if (!this.orderNumber) {
    const count = await mongoose.model("Order").countDocuments();
    this.orderNumber = `#${String(count + 1).padStart(4, "0")}`;
    this.billNo = this.orderNumber;
  }
  next();
});

module.exports = mongoose.model("Order", orderSchema);
