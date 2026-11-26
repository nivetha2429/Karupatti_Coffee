/**
 * Check that all data is in MongoDB.
 *
 *   npm run check-storage                 # report only
 *   npm run check-storage -- --clean      # also delete stored images nothing uses
 */
require("dotenv").config({ path: require("path").join(__dirname, "../.env") });
const mongoose = require("mongoose");
const { storageReport } = require("../config/storageReport");

(async () => {
  if (!process.env.MONGODB_URI) { console.error("MONGODB_URI missing in Backend/.env"); process.exit(1); }
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB_NAME || "karupatti_coffee" });
  const r = await storageReport({ deleteOrphans: process.argv.includes("--clean") });

  console.log(`\nDatabase: ${mongoose.connection.name} on ${mongoose.connection.host}\n`);
  console.log("Collections (documents):");
  for (const [name, n] of Object.entries(r.collections).sort()) console.log(`  ${name.padEnd(22)} ${n}`);

  const p = r.products;
  console.log(`\nProducts: ${p.total}`);
  console.log(`  photo in MongoDB      ${p.photoInMongo}`);
  console.log(`  photo on outside link ${p.photoOutside}${p.photoOutside ? "  " + JSON.stringify(p.outsideHosts) : ""}`);
  console.log(`  photo link broken     ${p.brokenPhotoLink}`);
  console.log(`  no photo yet          ${p.noPhoto}${p.noPhoto ? "  (server's photo search fills these)" : ""}`);
  console.log(`\nStored images: ${r.images.stored} (${r.images.totalMB} MB), unused ${r.images.unused}${r.images.unusedDeleted ? `, deleted ${r.images.unusedDeleted}` : ""}`);
  console.log(`Shop logo: ${r.logo}`);

  if (p.outsideList.length) { console.log("\nStill on outside links:"); p.outsideList.forEach((o) => console.log(`  - ${o.name}: ${o.url}`)); }
  if (p.brokenList.length) { console.log("\nBroken photo links:"); p.brokenList.forEach((n) => console.log(`  - ${n}`)); }

  console.log(r.allInMongo
    ? "\n✅ ALL DATA IS IN MONGODB — no product photo or logo points outside.\n"
    : "\n⚠️  Some photos are not in MongoDB yet. Restart the server (it copies them a minute after start) or run: npm run migrate-images\n");
  await mongoose.disconnect();
})().catch(async (err) => { console.error(err); await mongoose.disconnect().catch(() => {}); process.exit(1); });
