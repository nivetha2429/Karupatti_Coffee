/**
 * Download an image from any public link (pasted in the Excel "Image" column)
 * and store it in MongoDB. Refuses private/internal addresses so the server
 * can't be used to reach things on its own network.
 */
const dns = require("dns").promises;
const net = require("net");
const { saveImage, urlForImage, MAX_BYTES } = require("./images");

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivateIp(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
}

async function assertPublic(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error("Not a valid link"); }
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("Link must start with http(s)://");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error("That link points to a private address");
  return u;
}

/** Fetch with manual redirects (each hop re-checked). */
async function fetchImage(url, maxBytes = MAX_BYTES) {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(current);
    const res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(20000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location"), current).toString();
      continue;
    }
    if (!res.ok) throw new Error(`Link returned ${res.status}`);
    const len = Number(res.headers.get("content-length") || 0);
    if (len > maxBytes) throw new Error(`Image is larger than ${Math.round((maxBytes / 1048576) * 10) / 10} MB`);
    const contentType = (res.headers.get("content-type") || "").split(";")[0].trim();
    if (!contentType.startsWith("image/")) throw new Error("Link is not an image");
    const buffer = Buffer.from(await res.arrayBuffer());
    return { buffer, contentType };
  }
  throw new Error("Too many redirects");
}

/** → "/api/images/<id>". source = what to remember as the original link. */
async function storeFromUrl(url, source, { maxBytes = MAX_BYTES } = {}) {
  const { buffer, contentType } = await fetchImage(url, maxBytes);
  const doc = await saveImage(buffer, contentType, source || url, { maxBytes });
  return urlForImage(doc._id);
}

module.exports = { storeFromUrl, isPrivateIp };
