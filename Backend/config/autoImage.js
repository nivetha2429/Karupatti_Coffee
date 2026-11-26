/**
 * Finds a product photo on the web and stores it in MongoDB.
 *
 * Providers, in order:
 *  - Pixabay, when PIXABAY_API_KEY is set (best food photos; free licence for
 *    commercial use; their API asks apps to download images to their own storage).
 *  - Openverse otherwise — no key needed. Only CC0 / public-domain images are
 *    used, so no attribution is required.
 * Either way the photo is copied once into the productimages collection.
 * Set AUTO_IMAGES=off in .env to disable all automatic photo work.
 */
const Product = require("../models/Product");
const Settings = require("../models/Settings");
const { saveImage, urlForImage } = require("./images");

const API = "https://pixabay.com/api/";
const OPENVERSE = "https://api.openverse.org/v1/images/";

function hasKey() {
  return Boolean(process.env.PIXABAY_API_KEY);
}
/** Automatic photos are on unless AUTO_IMAGES=off. */
function enabled() {
  return String(process.env.AUTO_IMAGES || "on").toLowerCase() !== "off";
}
function provider() {
  return hasKey() ? "pixabay" : "openverse";
}
// Pixabay allows 100/min; Openverse's anonymous limit is lower, so go slower there
const gapMs = () => (hasKey() ? 900 : 4000);

/** "Nattu sakkarai Tea 90ml" → "Nattu sakkarai Tea" */
function cleanName(name) {
  return String(name || "")
    .replace(/\(.*?\)/g, " ")
    .replace(/\b\d+(\.\d+)?\s*(ml|l|ltr|litre|g|gm|gms|kg|pcs|pc|nos|cup|inch)\b/gi, " ")
    .replace(/\b\d+\b/g, " ")
    .replace(/[^a-zA-Z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Tamil / local food words → what a stock photo site understands. */
const LOCAL_WORDS = {
  paal: "milk", pal: "milk", kaapi: "coffee", kapi: "coffee", sukku: "dry ginger", inji: "ginger",
  karupatti: "palm jaggery", panakarkandu: "rock sugar", panam: "palm", nattu: "", sakkarai: "jaggery",
  vellam: "jaggery", elaneer: "tender coconut", ilaneer: "tender coconut", mor: "buttermilk", moru: "buttermilk",
  sarbath: "sherbet", nannari: "sherbet", rose: "rose", badam: "almond", paruthi: "cotton seed",
  sundal: "chickpea salad", vadai: "vada", vada: "vada", bajji: "fritters", bonda: "fritters", pakoda: "pakora",
  murukku: "murukku snack", mixture: "indian snack mix", adhirasam: "indian sweet", laddu: "laddu", payasam: "kheer",
  kozhukattai: "dumplings", puttu: "puttu", kuzhi: "appam", paniyaram: "appam", kulfi: "kulfi", jigarthanda: "falooda",
  puffs: "puff pastry", samosa: "samosa", cutlet: "cutlet", biscuit: "biscuits", cake: "cake",
};

function translate(name) {
  const words = name.toLowerCase().split(" ").filter(Boolean);
  if (!words.some((w) => w in LOCAL_WORDS)) return "";
  return words.map((w) => (w in LOCAL_WORDS ? LOCAL_WORDS[w] : w)).filter(Boolean).join(" ").trim();
}

/** Most specific first, generic last. */
function queriesFor(product, categoryName) {
  const name = cleanName(product.name);
  const words = name.split(" ").filter(Boolean);
  const cat = cleanName(String(categoryName || "").replace(/karupatti/gi, ""));
  const list = [];
  if (product.imageQuery) list.push(String(product.imageQuery).trim());
  list.push(name);
  const english = translate(name);
  if (english) list.push(english);
  if (words.length > 2) list.push(words.slice(-2).join(" "));
  if (words.length > 1) list.push(words[words.length - 1]);
  if (cat) list.push(cat);
  return [...new Set(list.map((q) => q.toLowerCase()).filter((q) => q.length >= 3))];
}

class RateLimitError extends Error {
  constructor(msg, waitMs) { super(msg); this.rateLimited = true; this.waitMs = waitMs; }
}

async function searchPixabay(query, perPage) {
  const params = new URLSearchParams({
    key: process.env.PIXABAY_API_KEY,
    q: String(query).slice(0, 100),
    image_type: "photo",
    safesearch: "true",
    per_page: String(Math.min(Math.max(perPage, 3), 50)),
  });
  const res = await fetch(`${API}?${params}`, { signal: AbortSignal.timeout(15000) });
  if (res.status === 429) throw new RateLimitError("Pixabay rate limit hit — try again in a minute", 60000);
  if (!res.ok) throw new Error(`Pixabay error ${res.status}`);
  const json = await res.json();
  return (json.hits || []).map((h) => ({
    id: `px-${h.id}`, preview: h.previewURL, image: h.webformatURL, page: h.pageURL, tags: h.tags, user: h.user,
  }));
}

async function searchOpenverse(query, perPage) {
  const params = new URLSearchParams({
    q: String(query).slice(0, 100),
    license: "cc0,pdm", // public domain only — free to use, no credit needed
    page_size: String(Math.min(Math.max(perPage, 3), 20)),
    mature: "false",
  });
  const res = await fetch(`${OPENVERSE}?${params}`, {
    headers: { "User-Agent": "KarupattiCoffeePOS/1.0 (product photos)" },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 429) {
    const retry = Number(res.headers.get("retry-after")) || 900;
    throw new RateLimitError("Free photo search is busy — it will continue automatically", retry * 1000);
  }
  if (!res.ok) throw new Error(`Openverse error ${res.status}`);
  const json = await res.json();
  return (json.results || [])
    .filter((r) => r.id)
    .map((r) => ({
      id: `ov-${r.id}`,
      // Openverse's own resized copy (small, fast) rather than the full original
      preview: `${OPENVERSE}${r.id}/thumb/`,
      image: `${OPENVERSE}${r.id}/thumb/`,
      page: r.foreign_landing_url || r.url,
      tags: (r.tags || []).map((t) => t.name).slice(0, 5).join(", ") || r.title || "",
      user: r.creator || "",
    }));
}

async function search(query, perPage = 12) {
  return hasKey() ? searchPixabay(query, perPage) : searchOpenverse(query, perPage);
}

function credit() {
  return hasKey() ? "Images from Pixabay" : "Public-domain images via Openverse";
}

/** Only ever download from the photo providers' own hosts (no open proxy). */
function isPixabayUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    return u.hostname === "pixabay.com" || u.hostname.endsWith(".pixabay.com") || u.hostname === "api.openverse.org";
  } catch {
    return false;
  }
}

async function downloadAndStore(url, source) {
  if (!isPixabayUrl(url)) {
    const err = new Error("Only photo-search results can be imported here");
    err.statusCode = 400;
    throw err;
  }
  const res = await fetch(url, { headers: { "User-Agent": "KarupattiCoffeePOS/1.0 (product photos)" }, signal: AbortSignal.timeout(20000) });
  if (res.status === 429) throw new RateLimitError("Photo download is busy — will retry", 900000);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const contentType = (res.headers.get("content-type") || "image/jpeg").split(";")[0].trim();
  const buffer = Buffer.from(await res.arrayBuffer());
  const doc = await saveImage(buffer, contentType, source || url);
  return urlForImage(doc._id);
}

/** Find + store a photo for one product. Returns the new URL, or null if nothing matched. */
async function fillOne(product, categoryName) {
  for (const q of queriesFor(product, categoryName)) {
    const hits = await search(q, 3);
    await sleep(gapMs());
    if (!hits.length) continue;
    const url = await downloadAndStore(hits[0].image, hits[0].page);
    // Only set it if nobody uploaded an image meanwhile
    const r = await Product.updateOne(
      { _id: product._id, $or: [{ imageUrl: "" }, { imageUrl: null }, { imageUrl: { $exists: false } }] },
      { $set: { imageUrl: url } }
    );
    if (!r.modifiedCount) {
      const { deleteImageByUrl } = require("./images");
      await deleteImageByUrl(url);
    }
    return url;
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- background queue: one worker, one product at a time ---------- */
const state = { running: false, queue: [], total: 0, done: 0, found: 0, notFound: [], failed: [], lastError: "", waitingUntil: 0 };

function status() {
  return {
    running: state.running,
    total: state.total,
    done: state.done,
    found: state.found,
    pending: state.queue.length,
    notFound: state.notFound.slice(-50),
    failed: state.failed.slice(-50),
    lastError: state.lastError,
    waitingUntil: state.waitingUntil || null,
    enabled: enabled(),
    provider: provider(),
  };
}

/** Queue products (ids) that have no image yet. Returns how many were added. */
function enqueue(ids) {
  const known = new Set(state.queue.map(String));
  let added = 0;
  for (const id of ids) {
    if (known.has(String(id))) continue;
    state.queue.push(String(id));
    known.add(String(id));
    added++;
  }
  if (!state.running) {
    state.total = state.queue.length;
    state.done = 0;
    state.found = 0;
    state.notFound = [];
    state.failed = [];
    state.lastError = "";
  } else {
    state.total += added;
  }
  if (added && !state.running) run();
  return added;
}

async function run() {
  state.running = true;
  try {
    const settings = await Settings.getSettings();
    const cats = settings.productCategories || [];
    while (state.queue.length) {
      const id = state.queue.shift();
      try {
        const p = await Product.findById(id).select("name type imageUrl imageQuery");
        if (p && !p.imageUrl) {
          const url = await fillOne(p, cats[(p.type || 1) - 1]);
          if (url) state.found++;
          else state.notFound.push(p.name);
        }
      } catch (err) {
        state.lastError = err.message;
        if (err.rateLimited) {
          // Put it back and wait — the provider asked us to slow down
          state.queue.unshift(id);
          state.waitingUntil = Date.now() + err.waitMs;
          await sleep(err.waitMs);
          state.waitingUntil = 0;
          continue;
        }
        state.failed.push(String(id));
      }
      state.done++;
    }
  } finally {
    state.running = false;
  }
}

/** Queue every product without an image. */
async function enqueueAllMissing() {
  const missing = await Product.find({ $or: [{ imageUrl: "" }, { imageUrl: null }, { imageUrl: { $exists: false } }] })
    .select("_id")
    .lean();
  return enqueue(missing.map((p) => p._id));
}

module.exports = { hasKey, enabled, provider, credit, search, downloadAndStore, enqueue, enqueueAllMissing, status, cleanName, queriesFor };
