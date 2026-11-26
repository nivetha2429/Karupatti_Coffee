/**
 * Product codes (SKU): <CATEGORY PREFIX>-<3 digits>, e.g. TEA-001, CDR-014.
 * New products without a code get the next free number in their category.
 */
const Product = require("../models/Product");
const Settings = require("../models/Settings");

const KNOWN = {
  "tea": "TEA",
  "coffee": "COF",
  "dairy products": "MLK",
  "snacks": "SNK",
  "evening special": "EVE",
  "fresh juice": "JUI",
  "cool drinks": "CDR",
  "ice cream": "ICE",
  "karupatti ice cream": "KIC",
  "karupatti snacks": "KSN",
  "other snacks": "OSN",
  "biscuits & cakes": "BAK",
  "parcel": "PCL",
};

/** Category name → 3-letter prefix. Unknown names: initials, padded with letters. */
function prefixFor(categoryName) {
  const key = String(categoryName || "").trim().toLowerCase();
  if (KNOWN[key]) return KNOWN[key];
  const words = key.replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  if (!words.length) return "PRD";
  let p = words.length >= 3 ? words.slice(0, 3).map((w) => w[0]).join("")
    : words.length === 2 ? words[0][0] + words[1].slice(0, 2)
    : words[0].slice(0, 3);
  return p.toUpperCase().padEnd(3, "X");
}

const codeRe = (prefix) => new RegExp(`^${prefix}-(\\d+)$`, "i");

/** Highest number already used for a prefix. */
async function maxNumber(prefix) {
  const rows = await Product.find({ sku: codeRe(prefix) }).select("sku").lean();
  let max = 0;
  for (const r of rows) {
    const n = Number(String(r.sku).split("-").pop());
    if (n > max) max = n;
  }
  return max;
}

/** Next free code for a category index (1-based). */
async function nextCode(type, categories) {
  const cats = categories || (await Settings.getSettings()).productCategories || [];
  const prefix = prefixFor(cats[(Number(type) || 1) - 1]);
  const n = (await maxNumber(prefix)) + 1;
  return `${prefix}-${String(n).padStart(3, "0")}`;
}

/** Give every product without a SKU the next code in its category. Returns how many were coded. */
async function assignMissingCodes() {
  const cats = (await Settings.getSettings()).productCategories || [];
  const missing = await Product.find({ $or: [{ sku: "" }, { sku: null }, { sku: { $exists: false } }] })
    .sort({ type: 1, sortOrder: 1, name: 1 })
    .select("_id type");
  const counters = {};
  for (const p of missing) {
    const prefix = prefixFor(cats[(p.type || 1) - 1]);
    if (counters[prefix] === undefined) counters[prefix] = await maxNumber(prefix);
    counters[prefix] += 1;
    await Product.updateOne({ _id: p._id }, { $set: { sku: `${prefix}-${String(counters[prefix]).padStart(3, "0")}` } });
  }
  return missing.length;
}

module.exports = { prefixFor, nextCode, assignMissingCodes };
