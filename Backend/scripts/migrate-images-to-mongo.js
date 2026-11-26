/**
 * Copy every product image that is still an outside link into MongoDB.
 * The server also does this by itself a minute after it starts — this script
 * is for running it by hand or checking first.
 *
 *   node scripts/migrate-images-to-mongo.js            # do it
 *   node scripts/migrate-images-to-mongo.js --dry-run  # just list what would move
 */
require("dotenv").config({ path: require("path").join(__dirname, "../.env") });
const mongoose = require("mongoose");
const { migrateExternalImages } = require("../config/imageMigration");

(async () => {
  if (!process.env.MONGODB_URI) { console.error("MONGODB_URI missing in Backend/.env"); process.exit(1); }
  const dryRun = process.argv.includes("--dry-run");
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB_NAME || "karupatti_coffee" });
  console.log(`Connected.${dryRun ? " (dry run — nothing will be written)" : ""}\n`);
  const r = await migrateExternalImages({ dryRun, log: (m) => console.log(m) });
  console.log(`\n${r.todo} outside MongoDB. Moved ${r.moved}, failed ${r.failed.length}.`);
  if (r.failed.length) {
    console.log("Failed items keep their old link — re-upload or use 'Find online' in Inventory:");
    r.failed.forEach((f) => console.log(`  - ${f.name}: ${f.error}`));
  }
  await mongoose.disconnect();
})().catch(async (err) => { console.error(err); await mongoose.disconnect().catch(() => {}); process.exit(1); });
