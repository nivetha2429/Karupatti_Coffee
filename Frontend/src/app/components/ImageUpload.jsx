"use client";

import { useRef, useState } from "react";
import { imagesAPI, imageSrc } from "@/app/lib/api";

const MAX_SIDE = 600;      // px — plenty for POS tiles and thumbnails
const QUALITY = 0.82;

/** Shrink a picked file in the browser so MongoDB stores ~30–80 KB, not multi-MB photos. */
function resizeToDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith("image/")) return reject(new Error("Pick an image file"));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the file"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Could not open this image"));
      img.onload = () => {
        const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff"; // transparent PNGs → white, not black, in JPEG fallback
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let out = canvas.toDataURL("image/webp", QUALITY);
        if (!out.startsWith("data:image/webp")) out = canvas.toDataURL("image/jpeg", QUALITY);
        resolve(out);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Product image picker — uploads straight into MongoDB via the API.
 * value: current imageUrl ("/api/images/<id>", or an old external URL)
 * onChange(url): called with the new URL, or "" when removed
 */
export default function ImageUpload({ value, onChange, compact = false, query = "" }) {
  const inputRef = useRef(null);
  const [finder, setFinder] = useState(null); // { q, hits, loading, error }
  const sessionUploads = useRef(new Set()); // uploads made here and not yet saved on a product
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const dropIfUnsaved = (url) => {
    if (url && sessionUploads.current.has(url)) {
      sessionUploads.current.delete(url);
      imagesAPI.remove(url); // server refuses if a product already uses it
    }
  };

  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      const dataUrl = await resizeToDataUrl(file);
      const res = await imagesAPI.upload(dataUrl);
      dropIfUnsaved(value);
      sessionUploads.current.add(res.url);
      onChange(res.url);
    } catch (err) {
      setError(err.message || "Upload failed");
    } finally {
      setBusy(false);
    }
  };

  const openFinder = async (q) => {
    const term = String(q ?? query ?? "").trim();
    setFinder({ q: term, hits: [], loading: !!term, error: "" });
    if (!term) return;
    try {
      const res = await imagesAPI.search(term);
      setFinder({ q: term, hits: res.hits || [], credit: res.credit, loading: false, error: res.hits?.length ? "" : "No photos found — try a simpler word (e.g. 'tea', 'samosa')" });
    } catch (err) {
      setFinder({ q: term, hits: [], loading: false, error: err.message });
    }
  };

  const choose = async (hit) => {
    setBusy(true);
    setError("");
    try {
      const res = await imagesAPI.fromWeb(hit);
      dropIfUnsaved(value);
      sessionUploads.current.add(res.url);
      onChange(res.url);
      setFinder(null);
    } catch (err) {
      setError(err.message || "Could not save that photo");
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    dropIfUnsaved(value);
    onChange("");
  };

  const src = imageSrc(value);
  const box = compact ? "w-9 h-9" : "w-20 h-20";

  return (
    <div>
      <div className="flex items-center gap-2">
        <div className={`${box} rounded-lg border border-gray-200 bg-gray-50 overflow-hidden flex-shrink-0 flex items-center justify-center`}>
          {src ? (
            <img src={src} alt="" className="w-full h-full object-cover" onError={(e) => { e.currentTarget.style.display = "none"; }} />
          ) : (
            <span className="text-[10px] text-gray-400">No image</span>
          )}
        </div>
        <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={pick} />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className={`${compact ? "h-9 px-3 text-xs" : "h-10 px-4 text-sm"} rounded-lg border-2 border-coffee/40 text-coffee font-bold hover:bg-coffee/5 disabled:opacity-50`}
        >
          {busy ? "Uploading…" : value ? "Change" : "Upload image"}
        </button>
        <button
          type="button"
          onClick={() => (finder ? setFinder(null) : openFinder())}
          disabled={busy}
          className={`${compact ? "h-9 px-3 text-xs" : "h-10 px-4 text-sm"} rounded-lg border-2 border-gray-200 text-gray-700 font-bold hover:border-coffee disabled:opacity-50`}
        >
          {finder ? "Close" : "Find online"}
        </button>
        {value && !busy && (
          <button
            type="button"
            onClick={remove}
            className={`${compact ? "h-9 px-2 text-xs" : "h-10 px-3 text-sm"} rounded-lg border-2 border-red-100 text-red-500 font-bold hover:bg-red-50`}
          >
            Remove
          </button>
        )}
      </div>
      {error && <p className="mt-1 text-[12px] text-red-600 font-semibold">{error}</p>}
      {finder && (
        <div className="mt-2 border-2 border-gray-200 rounded-lg p-2 bg-white">
          {/* Not a <form>: this sits inside the product form */}
          <div className="flex gap-2 mb-2">
            <input
              value={finder.q}
              onChange={(e) => setFinder({ ...finder, q: e.target.value })}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); openFinder(finder.q); } }}
              placeholder="Search photo, e.g. filter coffee"
              className="flex-1 h-9 px-3 border-2 border-gray-200 rounded-lg text-sm outline-none focus:border-coffee"
            />
            <button type="button" onClick={() => openFinder(finder.q)} className="h-9 px-3 rounded-lg bg-coffee text-white text-xs font-bold">Search</button>
          </div>
          {finder.loading && <p className="text-xs text-gray-500 py-3 text-center">Searching…</p>}
          {finder.error && <p className="text-xs text-amber-700 py-2">{finder.error}</p>}
          {finder.hits.length > 0 && (
            <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
              {finder.hits.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  disabled={busy}
                  onClick={() => choose(h)}
                  title={h.tags}
                  className="aspect-square rounded-md overflow-hidden border-2 border-transparent hover:border-coffee disabled:opacity-50"
                >
                  <img src={h.preview} alt={h.tags} className="w-full h-full object-cover" loading="lazy" />
                </button>
              ))}
            </div>
          )}
          <p className="mt-1.5 text-[10px] text-gray-400">
            {finder.credit || "Images from the web"} — the one you pick is saved in your database.
          </p>
        </div>
      )}
      {value && !value.startsWith("/api/images/") && !error && (
        <p className="mt-1 text-[11px] text-amber-700">Old external link — upload again to keep it in the database.</p>
      )}
    </div>
  );
}
