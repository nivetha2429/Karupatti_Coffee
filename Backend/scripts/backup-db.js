/**
 * Full backup of the POS database — every collection, photos included —
 * to <project>/backups/<database>_<date-time>/ as one JSON-lines file per collection.
 *   node scripts/backup-db.js            → prints the backup folder
 * Restore with:  node scripts/restore-db.js <backup-folder> --yes
 */
const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
const mongoose = require("mongoose");
const { EJSON } = mongoose.mongo.BSON;

const KEEP = Number(process.env.BACKUP_KEEP || 20); // keep the newest N backups

(async () => {
  const dbName = process.env.MONGODB_DB_NAME || "karupatti_coffee";
  await mongoose.connect(process.env.MONGODB_URI, { dbName, serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;

  const stamp = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 19).replace("T", "_").replace(/:/g, "-"); // IST, to the second
  const root = process.env.BACKUP_DIR || path.join(__dirname, "../../backups");
  fs.mkdirSync(root, { recursive: true });
  // Never write into an existing backup — every run gets its own folder
  let dir = path.join(root, `${dbName}_${stamp}`);
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(root, `${dbName}_${stamp}_${i}`);
  fs.mkdirSync(dir);

  const manifest = { database: dbName, createdAt: new Date().toISOString(), collections: {} };
  for (const c of await db.listCollections({}, { nameOnly: true }).toArray()) {
    if (c.name.startsWith("system.")) continue;
    const out = fs.createWriteStream(path.join(dir, `${c.name}.jsonl`));
    let n = 0;
    for await (const doc of db.collection(c.name).find({})) {
      if (!out.write(EJSON.stringify(doc, { relaxed: false }) + "\n")) await new Promise((r) => out.once("drain", r));
      n++;
    }
    await new Promise((r) => out.end(r));
    manifest.collections[c.name] = n;
  }
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));

  const total = Object.values(manifest.collections).reduce((a, b) => a + b, 0);
  console.log(`Backup done: ${Object.keys(manifest.collections).length} collections, ${total} documents`);
  console.log(`  -> ${dir}`);

  // Rotate old backups of this database
  const mine = fs.readdirSync(root).filter((d) => d.startsWith(`${dbName}_`)).sort();
  for (const old of mine.slice(0, Math.max(0, mine.length - KEEP)).filter((d) => path.join(root, d) !== dir)) {
    fs.rmSync(path.join(root, old), { recursive: true, force: true });
  }
  await mongoose.disconnect();
})().catch(async (err) => {
  console.error("BACKUP FAILED:", err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
