/**
 * Push a product Excel into the running POS (same as Inventory → Sync from Excel).
 *   node scripts/sync-excel.js ../Karupatti_Products.xlsx [--only-if-empty]
 * --only-if-empty: do nothing when the database already has products (safety for live data).
 */
require("dotenv").config({ path: require("path").join(__dirname, "../.env") });
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const Admin = require("../models/Admin");
const Product = require("../models/Product");

const file = process.argv[2];
const onlyIfEmpty = process.argv.includes("--only-if-empty");
const PORT = process.env.PORT || 5001;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!file || !fs.existsSync(file)) { console.error("Excel file not found:", file); process.exit(1); }
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB_NAME || "karupatti_coffee" });
  if (onlyIfEmpty && (await Product.estimatedDocumentCount()) > 0) {
    console.log("Database already has products — Excel not synced (use Inventory → Sync from Excel when you want).");
    return mongoose.disconnect();
  }
  const admin = await Admin.findOne({ role: "admin" }).lean();
  if (!admin) { console.error("No admin user — run create-admin first."); process.exit(1); }
  const token = jwt.sign({ id: admin._id, username: admin.username, role: "admin" }, process.env.JWT_SECRET, { expiresIn: "10m" });

  // Wait for the API to come up (up to 60 s)
  const base = `http://localhost:${PORT}`;
  for (let i = 0; i < 30; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {}
    await sleep(2000);
  }

  const data = fs.readFileSync(path.resolve(file)).toString("base64");
  const res = await fetch(`${base}/api/products/excel`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ data }),
  });
  const json = await res.json();
  if (!res.ok) { console.error("Sync failed:", json.error); process.exit(1); }
  const r = json.data;
  console.log(`Excel synced: ${r.created} added, ${r.updated} updated, ${r.unchanged} same, ${r.failed} skipped, ${r.codesAdded} codes given, photos queued ${r.imagesQueued}.`);
  if (r.failed) r.errors.slice(0, 25).forEach((e) => console.log(`  row ${e.row}: ${e.error}`));
  await mongoose.disconnect();
})().catch(async (err) => { console.error(err.message); await mongoose.disconnect().catch(() => {}); process.exit(1); });
