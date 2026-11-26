const mongoose = require("mongoose");

/**
 * Images live in MongoDB itself — no third-party storage.
 * Kept in their own collection so product lists stay light;
 * a product only stores the URL "/api/images/<id>".
 */
const productImageSchema = new mongoose.Schema(
  {
    data: { type: Buffer, required: true },
    contentType: { type: String, required: true },
    size: { type: Number, default: 0 },
    /** Where it came from (migration keeps the old URL here for reference). */
    source: { type: String, default: "" },
  },
  { timestamps: true }
);

module.exports = mongoose.model("ProductImage", productImageSchema);
