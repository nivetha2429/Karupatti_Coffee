/**
 * Export every product from the database into the sync-format Excel
 * (same file as Inventory → Download Excel).
 *   node scripts/export-excel.js [output.xlsx]
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
const mongoose = require("mongoose");
const Product = require("../models/Product");
const Settings = require("../models/Settings");
const { buildWorkbook } = require("../config/productExcel");

(async () => {
  const out = path.resolve(process.argv[2] || path.join(__dirname, "../../Karupatti_Products_LIVE.xlsx"));
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB_NAME || "karupatti_coffee", serverSelectionTimeoutMS: 15000 });
  const settings = await Settings.getSettings();
  const products = await Product.find().sort({ type: 1, sortOrder: 1, name: 1 }).lean();
  const wb = await buildWorkbook({
    products,
    categories: settings.productCategories || [],
    brands: settings.productBrands || [],
    shopName: settings.shopName,
    imageBase: `http://localhost:${process.env.PORT || 5001}`,
  });
  await wb.xlsx.writeFile(out);
  console.log(`Exported ${products.length} products -> ${out}`);
  await mongoose.disconnect();
})().catch(async (err) => { console.error("EXPORT FAILED:", err.message); await mongoose.disconnect().catch(() => {}); process.exit(1); });
