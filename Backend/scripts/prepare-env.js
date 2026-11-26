/**
 * Makes Backend/.env ready to run — no secrets typed by anyone but you.
 *  - creates .env from .env.example if it's missing
 *  - generates a strong JWT_SECRET if it's empty / still the example text
 *  - removes old ImageKit / Firebase lines (not used any more)
 *  - adds AUTO_IMAGES=on and other safe defaults when missing
 *  - with --local: localhost defaults; works on the live database (karupatti_coffee)
 * Exit code 2 = MONGODB_URI still needs to be pasted in.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const local = process.argv.includes("--local");
const dir = path.join(__dirname, "..");
const envPath = path.join(dir, ".env");
const examplePath = path.join(dir, ".env.example");

let fresh = false;
if (!fs.existsSync(envPath)) {
  fs.copyFileSync(examplePath, envPath);
  fresh = true;
  console.log("Created Backend/.env from .env.example");
}

let lines = fs.readFileSync(envPath, "utf8").replace(/\r\n/g, "\n").split("\n");
const removed = [];
lines = lines.filter((l) => {
  if (/^\s*(IMAGEKIT_[A-Z_]+|GOOGLE_SERVICE_ACCOUNT_JSON)\s*=/.test(l)) { removed.push(l.split("=")[0].trim()); return false; }
  if (/^\s*#\s*(ImageKit|Firebase Admin)/i.test(l)) return false;
  return true;
});

const get = (k) => {
  const l = lines.find((x) => new RegExp(`^\\s*${k}\\s*=`).test(x));
  return l === undefined ? undefined : l.slice(l.indexOf("=") + 1).trim();
};
const set = (k, v) => {
  const i = lines.findIndex((x) => new RegExp(`^\\s*${k}\\s*=`).test(x));
  if (i >= 0) lines[i] = `${k}=${v}`;
  else lines.push(`${k}=${v}`);
};

const changes = [];
const jwt = get("JWT_SECRET");
if (!jwt || /your_jwt_secret|change_this/i.test(jwt) || jwt.length < 32) {
  set("JWT_SECRET", crypto.randomBytes(48).toString("hex"));
  changes.push("JWT_SECRET generated");
}
if (!get("JWT_EXPIRES_IN")) set("JWT_EXPIRES_IN", "24h");
if (!get("PORT")) set("PORT", "5001");
if (!get("NODE_ENV")) set("NODE_ENV", local ? "development" : "production");
if (!get("FRONTEND_URL") && local) set("FRONTEND_URL", "http://localhost:3000");
if (get("AUTO_IMAGES") === undefined) { set("AUTO_IMAGES", "on"); changes.push("AUTO_IMAGES=on"); }
if (get("PIXABAY_API_KEY") === undefined) set("PIXABAY_API_KEY", "");
// One database only — the live one (a backup is taken before any work)
if (!get("MONGODB_DB_NAME") || get("MONGODB_DB_NAME") === "karupatti_test") { set("MONGODB_DB_NAME", "karupatti_coffee"); changes.push("MONGODB_DB_NAME=karupatti_coffee (live database)"); }
// Clear the example placeholder so it's obvious where to paste
if (/xxxxx|username:password/.test(get("MONGODB_URI") || "")) set("MONGODB_URI", "");

fs.writeFileSync(envPath, lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n");

if (removed.length) console.log(`Removed old settings: ${[...new Set(removed)].join(", ")}`);
if (changes.length) console.log(`Set: ${changes.join(", ")}`);

const uri = get("MONGODB_URI") || "";
if (!uri || /xxxxx|username:password|<|>/.test(uri) || !/^mongodb(\+srv)?:\/\//.test(uri)) {
  console.log("\n>>> MONGODB_URI is not filled in yet.");
  console.log(">>> Open Backend/.env, paste your MongoDB Atlas connection string after MONGODB_URI=, save the file.\n");
  process.exit(2);
}
console.log(`Backend/.env is ready (database: ${get("MONGODB_DB_NAME") || "karupatti_coffee"})`);
