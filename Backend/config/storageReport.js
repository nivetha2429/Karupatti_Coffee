/**
 * Where is the data? Checks that everything lives in MongoDB:
 * every collection's count, and every product photo / shop logo pointing at
 * /api/images/<id> with the image really present in the productimages collection.
 */
const mongoose = require("mongoose");
const Product = require("../models/Product");
const ProductImage = require("../models/ProductImage");
const Settings = require("../models/Settings");
const { imageIdFromUrl } = require("./images");

async function storageReport({ deleteOrphans = false } = {}) {
  const db = mongoose.connection.db;
  const collections = {};
  for (const c of await db.listCollections().toArray()) {
    collections[c.name] = await db.collection(c.name).estimatedDocumentCount();
  }

  const products = await Product.find().select("name imageUrl").lean();
  const imageIds = new Set((await ProductImage.find().select("_id").lean()).map((d) => String(d._id)));
  const sizeAgg = await ProductImage.aggregate([{ $group: { _id: null, bytes: { $sum: "$size" } } }]);

  const inMongo = [], outside = [], none = [], broken = [];
  const used = new Set();
  for (const p of products) {
    const url = (p.imageUrl || "").trim();
    if (!url) { none.push(p.name); continue; }
    const id = imageIdFromUrl(url);
    if (!id) { outside.push({ name: p.name, url }); continue; }
    used.add(id);
    if (imageIds.has(id)) inMongo.push(p.name);
    else broken.push(p.name);
  }

  const settings = await Settings.findOne().select("logoUrl").lean();
  const logo = (settings?.logoUrl || "").trim();
  const logoId = imageIdFromUrl(logo);
  if (logoId) used.add(logoId);
  const logoStatus = !logo ? "none" : logoId ? (imageIds.has(logoId) ? "mongodb" : "broken") : "outside";

  const orphans = [...imageIds].filter((id) => !used.has(id));
  let orphansDeleted = 0;
  if (deleteOrphans && orphans.length) {
    orphansDeleted = (await ProductImage.deleteMany({ _id: { $in: orphans } })).deletedCount;
  }

  const outsideHosts = {};
  for (const o of outside) {
    let h = "other";
    if (/^data:image\//i.test(o.url)) h = "inline in product (base64)";
    else { try { h = new URL(o.url).hostname; } catch { h = o.url.startsWith("/") ? "local file" : "other"; } }
    outsideHosts[h] = (outsideHosts[h] || 0) + 1;
  }

  return {
    allInMongo: outside.length === 0 && broken.length === 0 && logoStatus !== "outside" && logoStatus !== "broken",
    collections,
    products: {
      total: products.length,
      photoInMongo: inMongo.length,
      photoOutside: outside.length,
      outsideHosts,
      noPhoto: none.length,
      brokenPhotoLink: broken.length,
      outsideList: outside.slice(0, 50).map((o) => ({ name: o.name, url: o.url.length > 100 ? `${o.url.slice(0, 60)}… (${Math.round(o.url.length / 1024)} KB)` : o.url })),
      brokenList: broken.slice(0, 50),
      noPhotoList: none.slice(0, 50),
    },
    images: { stored: imageIds.size, totalMB: Math.round(((sizeAgg[0]?.bytes || 0) / 1048576) * 100) / 100, unused: orphans.length, unusedDeleted: orphansDeleted },
    logo: logoStatus,
  };
}

module.exports = { storageReport };
