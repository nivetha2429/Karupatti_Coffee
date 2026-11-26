/**
 * First admin login for an empty database. Asks for a username and password
 * here in the console (nothing is stored except the hashed password in MongoDB).
 * Does nothing if an admin already exists.
 */
require("dotenv").config({ path: require("path").join(__dirname, "../.env") });
const mongoose = require("mongoose");
const readline = require("readline");
const Admin = require("../models/Admin");

const ask = (rl, q) => new Promise((r) => rl.question(q, (a) => r(a.trim())));

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB_NAME || "karupatti_coffee" });
  const n = await Admin.countDocuments();
  if (n > 0) {
    console.log(`Login users already exist (${n}) — skipping admin setup.`);
    return mongoose.disconnect();
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log("\nNo login user yet. Create the first ADMIN login for this database:");
  let username = "";
  while (!username) username = (await ask(rl, "  Admin username: ")).toLowerCase();
  let password = "";
  while (password.length < 6) {
    password = await ask(rl, "  Admin password (min 6 characters): ");
    if (password.length < 6) console.log("  Too short, try again.");
  }
  rl.close();
  await Admin.create({ username, passwordHash: password, role: "admin", displayName: username });
  console.log(`Admin "${username}" created. Use it to log in to the POS.\n`);
  await mongoose.disconnect();
})().catch(async (err) => { console.error("Admin setup failed:", err.message); await mongoose.disconnect().catch(() => {}); process.exit(1); });
