const mongoose = require("mongoose");
const ProductImage = require("../models/ProductImage");

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MAX_BYTES = 1.5 * 1024 * 1024; // 1.5 MB per image (client resizes well below this)

/** "/api/images/<id>" (absolute or relative) → id, else null. */
function imageIdFromUrl(url) {
  if (!url || typeof url !== "string") return null;
  const m = url.match(/\/api\/images\/([a-f0-9]{24})(?:[/?#]|$)/i);
  return m && mongoose.isValidObjectId(m[1]) ? m[1] : null;
}

function urlForImage(id) {
  return `/api/images/${id}`;
}

/** Store a buffer and return the saved doc. Throws a 400-style error on bad input. */
async function saveImage(buffer, contentType, source = "", { maxBytes = MAX_BYTES } = {}) {
  const type = String(contentType || "").toLowerCase().split(";")[0].trim();
  if (!ALLOWED_TYPES.has(type)) {
    const err = new Error("Only JPG, PNG, WEBP or GIF images are allowed");
    err.statusCode = 400;
    throw err;
  }
  if (!buffer || !buffer.length) {
    const err = new Error("Image is empty");
    err.statusCode = 400;
    throw err;
  }
  if (buffer.length > maxBytes) {
    const err = new Error(`Image is too large (max ${Math.round((maxBytes / 1048576) * 10) / 10} MB)`);
    err.statusCode = 400;
    throw err;
  }
  return ProductImage.create({ data: buffer, contentType: type, size: buffer.length, source });
}

/** Parse "data:image/png;base64,...." */
function parseDataUrl(dataUrl) {
  const m = String(dataUrl || "").replace(/\s+/g, "").match(/^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/);
  if (!m) return null;
  return { contentType: m[1], buffer: Buffer.from(m[2], "base64") };
}

/** Delete the stored image behind a URL, if it is one of ours. Never throws. */
async function deleteImageByUrl(url) {
  const id = imageIdFromUrl(url);
  if (!id) return;
  try {
    // Copies of a product can share one photo — keep it while anything still uses it
    const Product = require("../models/Product");
    if (await Product.exists({ imageUrl: url })) return;
    await ProductImage.findByIdAndDelete(id);
  } catch (err) {
    console.warn("Image cleanup failed:", err.message);
  }
}

module.exports = { imageIdFromUrl, urlForImage, saveImage, parseDataUrl, deleteImageByUrl, MAX_BYTES };
