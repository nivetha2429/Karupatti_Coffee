/**
 * Copies product photos that still live outside MongoDB (any old outside
 * link) into the productimages collection, and points the product at it.
 * Used by scripts/migrate-images-to-mongo.js and by the startup job in server.js.
 * Safe to run again — products already on /api/images are skipped.
 */
const fs = require("fs");
const path = require("path");
const Product = require("../models/Product");
const Settings = require("../models/Settings");
const { imageIdFromUrl, saveImage, urlForImage, parseDataUrl } = require("./images");
const ProductImage = require("../models/ProductImage");
const { storeFromUrl } = require("./remoteImage");

const PUBLIC_DIR = path.join(__dirname, "../../Frontend/public");
// Old photos are moved as they are, even if bigger than the 1.5 MB limit for new uploads
const MIGRATE_MAX = 12 * 1024 * 1024;
const MIME_BY_EXT = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" };

async function copyOne(rawUrl) {
  const url = String(rawUrl).replace(/[\r\n]+/g, "").trim();

  // Local file under Frontend/public (e.g. "/product/tea.png")
  if (url.startsWith("/") && !url.startsWith("/api/")) {
    const file = path.join(PUBLIC_DIR, decodeURIComponent(url));
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file)) throw new Error("local file not found");
    const type = MIME_BY_EXT[path.extname(file).toLowerCase()];
    if (!type) throw new Error("unsupported file type");
    const doc = await saveImage(fs.readFileSync(file), type, url, { maxBytes: MIGRATE_MAX });
    return urlForImage(doc._id);
  }
  // Photo saved as base64 text inside the product (old upload style) → its own image document
  if (/^data:image\//i.test(url)) {
    const parsed = parseDataUrl(url);
    if (!parsed) throw new Error("unreadable inline image");
    const doc = await saveImage(parsed.buffer, parsed.contentType, "inline (moved from product)", { maxBytes: MIGRATE_MAX });
    return urlForImage(doc._id);
  }

  if (!/^https?:\/\//i.test(url)) throw new Error("not a link");

  return storeFromUrl(url, url, { maxBytes: MIGRATE_MAX });
}

/**
 * opts: { dryRun, log } → { moved, failed: [{name,url,error}], todo }
 */
async function migrateExternalImages({ dryRun = false, log = () => {} } = {}) {
  const products = await Product.find({ imageUrl: { $nin: ["", null] } }).select("name imageUrl");
  const todo = products.filter((p) => !imageIdFromUrl(p.imageUrl));
  let moved = 0;
  const failed = [];

  for (const p of todo) {
    if (dryRun) { log(`  would move  ${p.name}  ←  ${p.imageUrl}`); continue; }
    try {
      const url = await copyOne(p.imageUrl);
      // Only switch if nobody changed the image meanwhile
      const r = await Product.updateOne({ _id: p._id, imageUrl: p.imageUrl }, { $set: { imageUrl: url } });
      if (r.modifiedCount) { moved++; log(`  ✓ ${p.name}`); }
    } catch (err) {
      failed.push({ name: p.name, url: p.imageUrl, error: err.message });
      log(`  ✗ ${p.name} — ${err.message}`);
      // Dead link (deleted on the old host) — clear it so the web photo search picks this product up
      if (/returned (404|410)/.test(err.message)) {
        await Product.updateOne({ _id: p._id, imageUrl: p.imageUrl }, { $set: { imageUrl: "" } });
      }
    }
  }

  // Links to an image id that no longer exists in MongoDB → clear, so the photo search refills them
  if (!dryRun) {
    const ours = await Product.find({ imageUrl: /^\/api\/images\// }).select("imageUrl").lean();
    const ids = [...new Set(ours.map((p) => imageIdFromUrl(p.imageUrl)).filter(Boolean))];
    const present = new Set((await ProductImage.find({ _id: { $in: ids } }).select("_id").lean()).map((d) => String(d._id)));
    const dead = ours.filter((p) => !present.has(imageIdFromUrl(p.imageUrl)));
    if (dead.length) {
      await Product.updateMany({ _id: { $in: dead.map((p) => p._id) } }, { $set: { imageUrl: "" } });
      log(`  cleared ${dead.length} broken photo link(s)`);
    }
  }

  // Shop logo, if it was set to an outside link
  const settings = await Settings.findOne();
  if (settings && settings.logoUrl && !imageIdFromUrl(settings.logoUrl)) {
    if (dryRun) log(`  would move  shop logo  ←  ${settings.logoUrl}`);
    else {
      try {
        settings.logoUrl = await copyOne(settings.logoUrl);
        await settings.save();
        log("  ✓ shop logo");
      } catch (err) {
        failed.push({ name: "shop logo", url: settings.logoUrl, error: err.message });
      }
    }
  }
  return { moved, failed, todo: todo.length };
}

module.exports = { migrateExternalImages };
