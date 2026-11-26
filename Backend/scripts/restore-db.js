/**
 * Put a backup back into the database (replaces the collections in the backup).
 * A fresh safety backup of the current data is taken first.
 *   node scripts/restore-db.js ../backups/karupatti_coffee_2026-11-26_17-30 --yes
 */
const path = require("path");
const fs = require("fs");
const readline = require("readline");
const { execFileSync } = require("child_process");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
const mongoose = require("mongoose");
const { EJSON } = mongoose.mongo.BSON;

(async () => {
  const dir = path.resolve(process.argv[2] || "");
  if (!process.argv[2] || !fs.existsSync(path.join(dir, "manifest.json"))) {
    console.error("Give a backup folder (it must contain manifest.json)."); process.exit(1);
  }
  if (!process.argv.includes("--yes")) {
    console.error("This REPLACES the current data with the backup. Add --yes to confirm."); process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const dbName = process.env.MONGODB_DB_NAME || "karupatti_coffee";

  // Read the chosen backup's manifest path now; the safety backup below always goes to a NEW folder
  console.log("Taking a safety backup of the current data first...");
  execFileSync(process.execPath, [path.join(__dirname, "backup-db.js")], { stdio: "inherit" });

  await mongoose.connect(process.env.MONGODB_URI, { dbName });
  const db = mongoose.connection.db;
  for (const name of Object.keys(manifest.collections)) {
    const file = path.join(dir, `${name}.jsonl`);
    if (!fs.existsSync(file)) continue;
    await db.collection(name).deleteMany({});
    let batch = [], n = 0;
    const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.trim()) continue;
      batch.push(EJSON.parse(line, { relaxed: false }));
      if (batch.length === 500) { await db.collection(name).insertMany(batch, { ordered: false }); n += batch.length; batch = []; }
    }
    if (batch.length) { await db.collection(name).insertMany(batch, { ordered: false }); n += batch.length; }
    console.log(`  ${name}: ${n}`);
  }
  console.log(`Restored "${dbName}" from ${dir}`);
  await mongoose.disconnect();
})().catch(async (err) => { console.error("RESTORE FAILED:", err.message); await mongoose.disconnect().catch(() => {}); process.exit(1); });
