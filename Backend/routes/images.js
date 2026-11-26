const express = require("express");
const mongoose = require("mongoose");
const ProductImage = require("../models/ProductImage");
const { verifyToken } = require("../middleware/auth");
const asyncHandler = require("../middleware/asyncHandler");
const roleCheck = require("../middleware/roleCheck");
const { saveImage, parseDataUrl, urlForImage, deleteImageByUrl } = require("../config/images");
const autoImage = require("../config/autoImage");

/**
 * Public read router — <img> tags can't send a JWT, so GET is open.
 * Mounted before the rate limiter: a POS screen loads every tile image at once.
 * Each upload gets a fresh id, so the response is cached forever.
 */
const publicRouter = express.Router();

publicRouter.get(
  "/:id",
  asyncHandler(async (req, res, next) => {
    const { id } = req.params;
    if (!/^[a-f0-9]{24}$/i.test(id)) return next(); // e.g. /search — handled by the auth router

    if (req.headers["if-none-match"] === `"${id}"`) return res.status(304).end();

    const img = await ProductImage.findById(id).select("data contentType").lean();
    if (!img) return res.status(404).end();

    res.set({
      "Content-Type": img.contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: `"${id}"`,
      // Frontend runs on a different origin in dev; helmet defaults this to same-origin.
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
    res.send(Buffer.from(img.data.buffer || img.data));
  })
);

/** Authenticated write router. */
const router = express.Router();

// POST /api/images — body: { data: "data:image/webp;base64,..." } → { url }
router.post(
  "/",
  verifyToken,
  asyncHandler(async (req, res) => {
    const parsed = parseDataUrl(req.body?.data);
    if (!parsed) return res.status(400).json({ success: false, error: "Send the image as a base64 data URL in 'data'" });

    try {
      const doc = await saveImage(parsed.buffer, parsed.contentType, "upload");
      res.status(201).json({ success: true, data: { id: doc._id, url: urlForImage(doc._id), size: doc.size } });
    } catch (err) {
      res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
  })
);

// GET /api/images/search?q=tea — Pixabay results for the picker (not stored until chosen)
router.get(
  "/search",
  verifyToken,
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || "").trim();
    if (!q) return res.status(400).json({ success: false, error: "Type something to search" });
    try {
      const hits = await autoImage.search(autoImage.cleanName(q) || q, 12);
      res.json({ success: true, data: { hits, credit: autoImage.credit() } });
    } catch (err) {
      res.status(err.statusCode || 502).json({ success: false, error: err.message });
    }
  })
);

// POST /api/images/from-web — body: { image, page } (a Pixabay result) → copies it into MongoDB
router.post(
  "/from-web",
  verifyToken,
  asyncHandler(async (req, res) => {
    try {
      const url = await autoImage.downloadAndStore(String(req.body?.image || ""), String(req.body?.page || ""));
      res.status(201).json({ success: true, data: { url } });
    } catch (err) {
      res.status(err.statusCode || 502).json({ success: false, error: err.message });
    }
  })
);

// POST /api/images/auto-fill — find photos for every product that has none (runs in background)
router.post(
  "/auto-fill",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    if (!autoImage.enabled()) {
      return res.status(400).json({ success: false, error: "Automatic photos are switched off (AUTO_IMAGES=off in Backend/.env)" });
    }
    const queued = await autoImage.enqueueAllMissing();
    res.json({ success: true, data: { queued, ...autoImage.status() } });
  })
);

// GET /api/images/auto-fill/status
router.get(
  "/auto-fill/status",
  verifyToken,
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: autoImage.status() });
  })
);

// GET /api/images/storage-report — is everything in MongoDB? (admin)
router.get(
  "/storage-report",
  verifyToken,
  roleCheck("admin", "manager"),
  asyncHandler(async (req, res) => {
    const { storageReport } = require("../config/storageReport");
    res.json({ success: true, data: await storageReport() });
  })
);

// DELETE /api/images/:id — drop an image that was uploaded but never saved on a product
router.delete(
  "/:id",
  verifyToken,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ success: false, error: "Not found" });
    const url = urlForImage(req.params.id);
    // Never delete an image a product or the shop settings still point at
    const Product = require("../models/Product");
    const Settings = require("../models/Settings");
    const [usedByProduct, usedBySettings] = await Promise.all([
      Product.exists({ imageUrl: url }),
      Settings.exists({ logoUrl: url }),
    ]);
    if (usedByProduct || usedBySettings) {
      return res.status(409).json({ success: false, error: "Image is still in use" });
    }
    await deleteImageByUrl(url);
    res.json({ success: true });
  })
);

module.exports = { publicRouter, router };
