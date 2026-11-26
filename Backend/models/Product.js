const mongoose = require("mongoose");

/**
 * A product variant — "Half / Full", "Small / Medium / Large".
 * Price is absolute (not a delta), so a variant can be cheaper than the base.
 */
const variantSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    sku: { type: String, default: "", trim: true },
    isAvailable: { type: Boolean, default: true },
  },
  { _id: true }
);

const productSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    mrp: { type: Number, default: 0, min: 0 },
    purchaseRate: { type: Number, default: 0, min: 0 },

    // Category: 1-based index into Settings.productCategories (unchanged — existing data safe)
    type: { type: Number, required: true },

    // Brand is stored by name, so brands can be added without renumbering anything
    brand: { type: String, default: "", trim: true },

    // Identification — the POS search and barcode scanner read these
    sku: { type: String, default: "", trim: true },
    barcode: { type: String, default: "", trim: true },
    hsn: { type: String, default: "", trim: true },

    unit: {
      type: String,
      enum: ["pcs", "cup", "plate", "packet", "bottle", "kg", "g", "ltr", "ml"],
      default: "pcs",
    },

    description: { type: String, default: "" },
    imageUrl: { type: String, default: "" },
    /** English words used to find a photo online when there is no image (e.g. "jaggery tea"). */
    imageQuery: { type: String, default: "", trim: true },
    favorite: { type: Boolean, default: false },
    isAvailable: { type: Boolean, default: true },

    // Stock
    stock: { type: Number, default: 0, min: 0 },
    /** Prepared items (tea, coffee) don't carry stock; packaged goods do. */
    trackStock: { type: Boolean, default: false },
    /** Per-product reorder point; falls back to the shop-wide threshold when 0. */
    lowStockAlert: { type: Number, default: 0, min: 0 },

    /** Per-item GST override. 0 means "use the shop rate". */
    taxRate: { type: Number, default: 0, min: 0 },

    /** Manual ordering inside a category; lower shows first, ties break on name. */
    sortOrder: { type: Number, default: 0 },

    variants: { type: [variantSchema], default: [] },
  },
  { timestamps: true }
);

// Indexes for query performance
productSchema.index({ type: 1 });
productSchema.index({ isAvailable: 1 });
productSchema.index({ stock: 1 });
productSchema.index({ brand: 1 });
productSchema.index({ sku: 1 });
productSchema.index({ barcode: 1 });
productSchema.index({ type: 1, sortOrder: 1, name: 1 });

/** True when stock tracking is on and the product is at or below its reorder point. */
productSchema.methods.isLowStock = function (shopThreshold = 10) {
  if (!this.trackStock) return false;
  const limit = this.lowStockAlert > 0 ? this.lowStockAlert : shopThreshold;
  return (this.stock || 0) <= limit;
};

module.exports = mongoose.model("Product", productSchema);
