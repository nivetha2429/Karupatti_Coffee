/**
 * Checks the MongoDB login in Backend/.env and finds the live database.
 * If MONGODB_DB_NAME has no products but exactly one other database on the
 * cluster does, .env is switched to that one. Exit 1 = cannot log in.
 */
const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
const mongoose = require("mongoose");

const envPath = path.join(__dirname, "../.env");
const SKIP = new Set(["admin", "local", "config", "karupatti_test"]);

(async () => {
  const want = process.env.MONGODB_DB_NAME || "karupatti_coffee";
  try {
    await mongoose.connect(process.env.MONGODB_URI, { dbName: want, serverSelectionTimeoutMS: 15000 });
  } catch (err) {
    const m = err.message || "";
    if (/bad auth|authentication failed/i.test(m)) {
      console.log("\n>>> MongoDB login FAILED: the username or password in MONGODB_URI is wrong.");
      console.log(">>> Fix the password in Backend\\.env (an @ in the password must be written as %40), save, and run again.\n");
    } else if (/ENOTFOUND|querySrv/i.test(m)) {
      console.log("\n>>> Cannot find the cluster address — check the part after @ in MONGODB_URI, and your internet.\n");
    } else if (/timed out|Server selection/i.test(m)) {
      console.log("\n>>> MongoDB did not answer. In Atlas: Network Access -> Add IP Address -> Add Current IP Address, then run again.\n");
    } else {
      console.log("\n>>> MongoDB connection failed:", m, "\n");
    }
    process.exit(1);
  }

  const client = mongoose.connection.getClient();
  const count = async (db) => {
    try { return await client.db(db).collection("products").estimatedDocumentCount(); } catch { return 0; }
  };

  const here = await count(want);
  if (here > 0) {
    console.log(`MongoDB login OK — database "${want}" has ${here} products.`);
    return mongoose.disconnect();
  }

  // Look for the database that really holds the POS data
  let dbs = [];
  try { dbs = (await client.db("admin").admin().listDatabases({ nameOnly: true })).databases.map((d) => d.name); } catch {}
  const found = [];
  for (const name of dbs) {
    if (SKIP.has(name) || name === want) continue;
    const n = await count(name);
    if (n > 0) found.push({ name, n });
  }

  if (found.length === 1) {
    const lines = fs.readFileSync(envPath, "utf8").replace(/\r\n/g, "\n").split("\n");
    const i = lines.findIndex((l) => /^\s*MONGODB_DB_NAME\s*=/.test(l));
    if (i >= 0) lines[i] = `MONGODB_DB_NAME=${found[0].name}`; else lines.push(`MONGODB_DB_NAME=${found[0].name}`);
    fs.writeFileSync(envPath, lines.join("\n"));
    console.log(`MongoDB login OK — live data is in "${found[0].name}" (${found[0].n} products). Backend\\.env updated.`);
  } else if (found.length > 1) {
    console.log(`MongoDB login OK, but "${want}" has no products. Databases with products:`);
    found.forEach((f) => console.log(`  - ${f.name} (${f.n} products)`));
    console.log("Set MONGODB_DB_NAME in Backend\\.env to the right one and run again.");
    await mongoose.disconnect();
    process.exit(2);
  } else {
    console.log(`MongoDB login OK — "${want}" is empty (new database).`);
  }
  await mongoose.disconnect();
})();
